#include "RoomHosting.hpp"

#include <chrono>

#include <boost/asio/bind_executor.hpp>
#include <boost/asio/dispatch.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/read.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/asio/strand.hpp>
#include <boost/asio/write.hpp>

#include "Pass.hpp"
#include "RoomOptions.hpp"
#include "../I18N.hpp"
#include "../Lobby.hpp"
#include "../STOCMsgFactory.hpp"
#include "../Workaround.hpp"
#include "../Room/Client.hpp"
#include "../Room/Instance.hpp"
#include "../Room/Match.hpp"
#include "../Service/BanlistProvider.hpp"
#include "../YGOPro/Config.hpp"
#include "../YGOPro/CTOSMsg.hpp"
#include "../YGOPro/StringUtils.hpp"

namespace Ignis::Multirole::Endpoint
{

constexpr bool operator!=(
	const YGOPro::ClientVersion& v1,
	const YGOPro::ClientVersion& v2)
{
	return std::tie(
		v1.client.major,
		v1.client.minor,
		v1.core.major,
		v1.core.minor)
		!=
		std::tie(
		v2.client.major,
		v2.client.minor,
		v2.core.major,
		v2.core.minor);
}

template<typename Buffer>
inline std::string Utf16BufferToStr(const Buffer& buffer)
{
	using namespace YGOPro;
	return UTF16ToUTF8(BufferToUTF16(buffer, sizeof(Buffer)));
}

// Time to enter a room, or to leave after an error. A connection that stays
// without doing either would keep the server from ending.
constexpr auto TIMEOUT = std::chrono::seconds(30);

class RoomHosting::Connection final : public std::enable_shared_from_this<Connection>
{
public:
	Connection(const RoomHosting& roomHosting,
		boost::asio::ip::tcp::socket socket) noexcept
		:
		roomHosting(roomHosting),
		socket(std::move(socket)),
		strand(boost::asio::make_strand(roomHosting.ioCtx)),
		timer(strand)
	{}

	void Start() noexcept
	{
		boost::asio::dispatch(strand, [this, self = shared_from_this()]()
		{
			timer.expires_after(TIMEOUT);
			timer.async_wait([weak = weak_from_this()](boost::system::error_code ec)
			{
				boost::system::error_code ignore;
				if(auto self = weak.lock(); self && !ec)
					self->socket.close(ignore);
			});
			DoReadHeader();
		});
	}
private:
	enum class Status
	{
		STATUS_CONTINUE,
		STATUS_MOVED,
		STATUS_ERROR,
	};

	const RoomHosting& roomHosting;
	boost::asio::ip::tcp::socket socket;
	boost::asio::strand<boost::asio::io_context::executor_type> strand;
	boost::asio::steady_timer timer;
	std::string ip;
	std::string name;
	std::optional<Pass> account;
	YGOPro::CTOSMsg incoming;
	std::queue<YGOPro::STOCMsg> outgoing;

	void DoReadHeader() noexcept
	{
		auto self(shared_from_this());
		auto buffer = boost::asio::buffer(incoming.Data(), YGOPro::CTOSMsg::HEADER_LENGTH);
		boost::asio::async_read(socket, buffer, boost::asio::bind_executor(strand,
		[this, self](boost::system::error_code ec, std::size_t /*unused*/)
		{
			if(!ec && incoming.IsHeaderValid())
				DoReadBody();
		}));
	}

	void DoReadBody() noexcept
	{
		auto self(shared_from_this());
		auto buffer = boost::asio::buffer(incoming.Body(), incoming.GetLength());
		boost::asio::async_read(socket, buffer, boost::asio::bind_executor(strand,
		[this, self](boost::system::error_code ec, std::size_t /*unused*/)
		{
			if(ec)
				return;
			if(const auto status = HandleMsg(); status == Status::STATUS_CONTINUE)
			{
				DoReadHeader();
			}
			else if(status == Status::STATUS_ERROR)
			{
				DoReadEnd();
				DoWrite();
			}
		}));
	}

	void DoWrite() noexcept
	{
		assert(!outgoing.empty());
		auto self(shared_from_this());
		const auto& front = outgoing.front();
		boost::asio::async_write(socket, boost::asio::buffer(front.Data(), front.Length()), boost::asio::bind_executor(strand,
		[this, self](boost::system::error_code ec, std::size_t /*unused*/)
		{
			if(ec)
				return;
			outgoing.pop();
			if(!outgoing.empty())
				DoWrite();
			else
				socket.shutdown(boost::asio::ip::tcp::socket::shutdown_both, ec);
		}));
	}

	void DoReadEnd() noexcept
	{
		auto self(shared_from_this());
		auto buffer = boost::asio::buffer(incoming.Data(), YGOPro::CTOSMsg::MSG_MAX_LENGTH);
		socket.async_read_some(buffer, boost::asio::bind_executor(strand,
		[this, self](boost::system::error_code ec, std::size_t /*unused*/)
		{
			if(!ec)
				DoReadEnd();
		}));
	}

	Status HandleMsg() noexcept
	{
		auto PushToWriteQueue = [&](PrebuiltMsgId id)
		{
			assert(id >= PrebuiltMsgId::PREBUILT_MSG_VERSION_MISMATCH);
			assert(id < PrebuiltMsgId::PREBUILT_MSG_COUNT);
			outgoing.push(roomHosting.prebuiltMsgs[static_cast<std::size_t>(id)]);
		};
		switch(incoming.GetType())
		{
		case YGOPro::CTOSMsg::MsgType::PLAYER_INFO:
		{
			boost::system::error_code ec;
			const auto endpoint = socket.remote_endpoint(ec);
			if(ec) // Cant figure out the address, drop connection.
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_CANNOT_RESOLVE_IP);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			ip = endpoint.address().to_string();
			if(roomHosting.lobby.HasMaxConnections(ip))
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_MAX_CONNECTION_REACHED);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			if(const auto text = incoming.GetPass(); text && !roomHosting.passKey.empty())
			{
				account = ReadPass(roomHosting.passKey, *text);
				if(!account)
				{
					PushToWriteQueue(PrebuiltMsgId::PREBUILT_SIGN_IN_INVALID);
					PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
					return Status::STATUS_ERROR;
				}
				name = account->name;
				return Status::STATUS_CONTINUE;
			}
			const auto p = incoming.GetPlayerInfo();
			if(!p || (name = Utf16BufferToStr(p->name)).empty())
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_INVALID_NAME);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			return Status::STATUS_CONTINUE;
		}
		case YGOPro::CTOSMsg::MsgType::CREATE_GAME:
		{
			// NOTE: Implicitly checks that we already received and processed
			// CTOS PLAYER_INFO successfully.
			if(ip.empty() || name.empty())
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_INVALID_NAME);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			auto p = incoming.GetCreateGame();
			if(!p || p->hostInfo.handshake != YGOPro::SERVER_HANDSHAKE ||
			    p->hostInfo.version != YGOPro::SERVER_VERSION)
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_MSG_VERSION_MISMATCH);
				return Status::STATUS_ERROR;
			}
			if(roomHosting.passRequired && !account)
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_SIGN_IN_REQUIRED);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_SIGN_IN_ERROR);
				return Status::STATUS_ERROR;
			}
			*std::rbegin(p->notes) = '\0'; // Guarantee null-terminated string.
			// All the info required to construct a working room is set here.
			Room::Instance::CreateInfo info
			{
				roomHosting.ioCtx,
				std::string(p->notes),
				Utf16BufferToStr(p->pass),
				roomHosting.svc,
				0U, // NOTE: id, set by lobby.
				{{}}, // NOTE: seed, set by lobby.
				roomHosting.svc.banlistProvider.GetBanlistByHash(p->hostInfo.banlistHash),
				p->hostInfo,
				nullptr,
				account ? account->name : std::string()
			};
			if(!FixRoomOptions(info.hostInfo, info.banlist.get(), roomHosting.svc))
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_MULTIPLAYER_UNAVAILABLE);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			// Let the lobby make the room so we can list it later.
			auto room = roomHosting.lobby.MakeRoom(info);
			// Add the client to the newly created room.
			std::make_shared<Room::Client>(
				roomHosting.lobby,
				std::move(room),
				std::move(socket),
				std::move(ip),
				std::move(name),
				std::move(account))->Start();
			return Status::STATUS_MOVED;
		}
		case YGOPro::CTOSMsg::MsgType::JOIN_GAME:
		{
			// NOTE: Implicitly checks that we already received and processed
			// CTOS PLAYER_INFO successfully.
			if(ip.empty() || name.empty())
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_INVALID_NAME);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			const auto p = incoming.GetJoinGame();
			if(!p || p->version != YGOPro::SERVER_VERSION)
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_MSG_VERSION_MISMATCH);
				return Status::STATUS_ERROR;
			}
			auto room = roomHosting.lobby.GetRoomById(p->id);
			if(!room)
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_ROOM_NOT_FOUND);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			if(room->HostInfo().IsMultiplayer() && !incoming.KnowsMultiplayer())
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_MULTIPLAYER_OLD_CLIENT);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			if(auto* match = room->GetMatch(); match != nullptr)
			{
				const auto seat = match->TakeSeat(Utf16BufferToStr(p->pass));
				if(!seat)
				{
					PushToWriteQueue(PrebuiltMsgId::PREBUILT_ROOM_WRONG_PASS);
					return Status::STATUS_ERROR;
				}
				name = match->Name(*seat);
				std::make_shared<Room::Client>(
					roomHosting.lobby,
					std::move(room),
					std::move(socket),
					std::move(ip),
					std::move(name),
					std::move(account),
					Room::Client::PosType{*seat, uint8_t(0U)})->Start();
				return Status::STATUS_MOVED;
			}
			if(auto bot = room->TakeBotInvite(Utf16BufferToStr(p->pass)); bot)
			{
				std::make_shared<Room::Client>(
					roomHosting.lobby,
					std::move(room),
					std::move(socket),
					std::move(ip),
					std::move(bot->name),
					std::nullopt,
					Room::Client::POSITION_SPECTATOR,
					bot->boss ? Room::Client::Kind::BOSS : Room::Client::Kind::BOT)->Start();
				return Status::STATUS_MOVED;
			}
			if(roomHosting.passRequired && !account)
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_SIGN_IN_REQUIRED);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_SIGN_IN_ERROR);
				return Status::STATUS_ERROR;
			}
			if(!room->CheckPassword(Utf16BufferToStr(p->pass)))
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_ROOM_WRONG_PASS);
				return Status::STATUS_ERROR;
			}
			if(room->CheckKicked(ip))
			{
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_KICKED_BEFORE);
				PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
				return Status::STATUS_ERROR;
			}
			std::make_shared<Room::Client>(
				roomHosting.lobby,
				std::move(room),
				std::move(socket),
				std::move(ip),
				std::move(name),
				std::move(account))->Start();
			return Status::STATUS_MOVED;
		}
		default:
		{
			PushToWriteQueue(PrebuiltMsgId::PREBUILT_INVALID_MSG);
			PushToWriteQueue(PrebuiltMsgId::PREBUILT_GENERIC_JOIN_ERROR);
			return Status::STATUS_ERROR;
		}
		}
	}
};

inline YGOPro::STOCMsg SrvMsg(const char* const str)
{
	return STOCMsgFactory::MakeChat(CHAT_MSG_TYPE_ERROR, str);
}

// public

RoomHosting::RoomHosting(boost::asio::io_context& ioCtx, Service& svc, Lobby& lobby, unsigned short port)
	:
	prebuiltMsgs({
		STOCMsgFactory::MakeVersionError(YGOPro::SERVER_VERSION),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_INVALID_NAME),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_NOT_FOUND),
		STOCMsgFactory::MakeJoinError(Error::JOIN_WRONG_PASS),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_INVALID_MSG),
		STOCMsgFactory::MakeJoinError(Error::JOIN_NOT_FOUND),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_KICKED_BEFORE),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_CANNOT_RESOLVE_IP),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_MAX_CONNECTION_REACHED),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_NO_PLAYER_INFO_SENT),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_MULTIPLAYER_OLD_CLIENT),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_MULTIPLAYER_UNAVAILABLE),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_SIGN_IN_REQUIRED),
		SrvMsg(I18N::CLIENT_ROOM_HOSTING_SIGN_IN_INVALID),
		STOCMsgFactory::MakeJoinError(Error::JOIN_SIGN_IN),
	}),
	ioCtx(ioCtx),
	svc(svc),
	lobby(lobby),
	acceptor(boost::asio::make_strand(ioCtx), boost::asio::ip::tcp::endpoint(boost::asio::ip::tcp::v6(), port))
{
	Workaround::SetCloseOnExec(acceptor.native_handle());
	acceptor.set_option(boost::asio::socket_base::keep_alive(true));
	DoAccept();
}

void RoomHosting::UsePasses(std::string key, bool required) noexcept
{
	passKey = std::move(key);
	passRequired = required;
}

void RoomHosting::Stop() noexcept
{
	// On its strand: closed while another thread accepts, it crashes the server.
	boost::asio::post(acceptor.get_executor(), [this]()
	{
		boost::system::error_code ignore;
		acceptor.close(ignore);
	});
}

// private

void RoomHosting::DoAccept()
{
	acceptor.async_accept(ioCtx,
	[this](const boost::system::error_code& ec, boost::asio::ip::tcp::socket socket)
	{
		if(!acceptor.is_open())
			return;
		if(!ec)
		{
			Workaround::SetCloseOnExec(socket.native_handle());
			std::make_shared<Connection>(*this, std::move(socket))->Start();
		}
		DoAccept();
	});
}

} // namespace Ignis::Multirole::Endpoint
