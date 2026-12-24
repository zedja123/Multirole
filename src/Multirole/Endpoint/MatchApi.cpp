#include "MatchApi.hpp"

#include <charconv>
#include <limits>
#include <optional>
#include <random>
#include <stdexcept>

#include <boost/asio/ip/address.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/strand.hpp>
#include <boost/beast/core/flat_buffer.hpp>
#include <boost/beast/core/tcp_stream.hpp>
#include <boost/beast/http.hpp>
#include <boost/json/parse.hpp>
#include <boost/json/serialize.hpp>
#include <fmt/format.h>
#include <openssl/crypto.h>

#include "RoomOptions.hpp"
#include "../Lobby.hpp"
#include "../MatchReports.hpp"
#include "../Workaround.hpp"
#include "../Room/Instance.hpp"
#include "../Room/Match.hpp"
#include "../Service/BanlistProvider.hpp"
#include "../YGOPro/Config.hpp"
#include "../YGOPro/StringUtils.hpp"

namespace Ignis::Multirole::Endpoint
{

namespace
{

namespace http = boost::beast::http;
namespace json = boost::json;

constexpr auto TIMEOUT = std::chrono::seconds(10);
constexpr std::size_t MAX_BODY = 64U * 1024U;
constexpr std::string_view MATCHES = "/v1/matches";
constexpr std::string_view ROOMS = "/v1/rooms/";
constexpr std::size_t MAX_TEXT = 19U; // UTF-16 units of a name or password.
constexpr std::size_t MIN_TICKET = 16U;

// An answer other than the usual one.
struct Refusal
{
	http::status status;
	std::string error;
};

[[noreturn]] void Refuse(http::status status, std::string error)
{
	throw Refusal{status, std::move(error)};
}

std::string RandomBoot()
{
	std::random_device rd;
	return fmt::format("{:08x}{:08x}", rd(), rd());
}

// Optional number of the request, refused if it is out of bounds.
template<typename T>
T Number(const json::object& o, std::string_view name, T def,
         T max = std::numeric_limits<T>::max(), T min = T{0})
{
	const auto* v = o.if_contains(name);
	if(v == nullptr)
		return def;
	json::error_code ec;
	const auto n = v->to_number<T>(ec);
	if(ec || n < min || n > max)
		Refuse(http::status::bad_request, fmt::format("invalid {}", name));
	return n;
}

bool Flag(const json::object& o, std::string_view name, bool def)
{
	const auto* v = o.if_contains(name);
	return v == nullptr ? def : v->as_bool();
}

// Refuses what does not fit in the messages of the client.
void CheckSeat(std::string_view name, std::string_view ticket)
{
	const auto units = YGOPro::UTF8ToUTF16(name).size();
	if(units == 0U || units > MAX_TEXT)
		Refuse(http::status::bad_request, "invalid name");
	if(ticket.size() < MIN_TICKET || ticket.size() > MAX_TEXT || !MatchReports::IsValidId(std::string(ticket)))
		Refuse(http::status::bad_request, "invalid ticket");
}

std::vector<uint32_t> Codes(const json::object& deck, std::string_view name)
{
	std::vector<uint32_t> codes;
	for(const auto& code : deck.at(name).as_array())
		codes.push_back(code.to_number<uint32_t>());
	return codes;
}

YGOPro::DeckLimits::Boundary Limits(const json::object& o, std::string_view name, YGOPro::DeckLimits::Boundary def)
{
	const auto* v = o.if_contains(name);
	if(v == nullptr)
		return def;
	const auto& a = v->as_array();
	return {a.at(0U).to_number<uint16_t>(), a.at(1U).to_number<uint16_t>()};
}

} // namespace

class MatchApi::Connection final : public std::enable_shared_from_this<Connection>
{
public:
	Connection(MatchApi& api, boost::asio::ip::tcp::socket socket) :
		api(api),
		stream(std::move(socket))
	{}

	void DoRead()
	{
		parser.emplace();
		parser->body_limit(MAX_BODY);
		stream.expires_after(TIMEOUT);
		http::async_read(stream, buffer, *parser,
		[this, self = shared_from_this()](boost::system::error_code ec, std::size_t /*unused*/)
		{
			if(!ec)
				DoWrite();
		});
	}
private:
	MatchApi& api;
	boost::beast::tcp_stream stream;
	boost::beast::flat_buffer buffer;
	std::optional<http::request_parser<http::string_body>> parser;
	http::response<http::string_body> response;

	void DoWrite()
	{
		const auto& request = parser->get();
		response = {};
		response.version(request.version());
		response.keep_alive(request.keep_alive());
		response.set(http::field::content_type, "application/json");
		json::object body;
		try
		{
			response.result(http::status::ok);
			body = Handle(request);
		}
		catch(const Refusal& e)
		{
			response.result(e.status);
			body = {{"error", e.error}};
		}
		catch(const std::exception& e)
		{
			response.result(http::status::bad_request);
			body = {{"error", "invalid request"}};
		}
		response.body() = json::serialize(body);
		response.prepare_payload();
		stream.expires_after(TIMEOUT);
		http::async_write(stream, response,
		[this, self = shared_from_this()](boost::system::error_code ec, std::size_t /*unused*/)
		{
			if(ec)
				return;
			if(response.keep_alive() && !api.stopping)
				DoRead();
			else
				stream.socket().shutdown(boost::asio::ip::tcp::socket::shutdown_send, ec);
		});
	}

	json::object Handle(const http::request<http::string_body>& request)
	{
		const std::string_view given(request[http::field::authorization].data(), request[http::field::authorization].size());
		const auto& expected = api.authorization;
		if(given.size() != expected.size() || CRYPTO_memcmp(given.data(), expected.data(), expected.size()) != 0)
			Refuse(http::status::unauthorized, "wrong key");
		const std::string_view target(request.target().data(), request.target().size());
		if(target == MATCHES)
		{
			if(request.method() == http::verb::get)
			{
				auto state = api.reports.State();
				state["boot"] = api.boot;
				return state;
			}
			if(request.method() == http::verb::post)
				return api.CreateMatch(json::parse(request.body()).as_object());
			Refuse(http::status::method_not_allowed, "use GET or POST");
		}
		if(target.substr(0U, MATCHES.size()) == MATCHES && target.size() > MATCHES.size() && target[MATCHES.size()] == '/')
		{
			if(request.method() != http::verb::delete_)
				Refuse(http::status::method_not_allowed, "use DELETE");
			if(!api.reports.Confirm(std::string(target.substr(MATCHES.size() + 1U))))
				Refuse(http::status::not_found, "there is no such result");
			return {};
		}
		if(target.substr(0U, ROOMS.size()) == ROOMS)
		{
			if(request.method() != http::verb::post)
				Refuse(http::status::method_not_allowed, "use POST");
			return api.HandleRoom(target.substr(ROOMS.size()), json::parse(request.body()).as_object());
		}
		Refuse(http::status::not_found, "there is nothing here");
	}
};

// public

MatchApi::MatchApi(
	boost::asio::io_context& ioCtx,
	Service& svc,
	Lobby& lobby,
	MatchReports& reports,
	const std::string& address,
	unsigned short port,
	std::string key)
	:
	ioCtx(ioCtx),
	svc(svc),
	lobby(lobby),
	reports(reports),
	authorization("Bearer " + std::move(key)),
	boot(RandomBoot()),
	stopping(false),
	acceptor(boost::asio::make_strand(ioCtx), boost::asio::ip::tcp::endpoint(boost::asio::ip::make_address(address), port))
{
	Workaround::SetCloseOnExec(acceptor.native_handle());
	DoAccept();
}

void MatchApi::Stop() noexcept
{
	stopping = true;
	// On its strand: closed while another thread accepts, it crashes the server.
	boost::asio::post(acceptor.get_executor(), [this]()
	{
		boost::system::error_code ignore;
		acceptor.close(ignore);
	});
}

// private

void MatchApi::DoAccept()
{
	acceptor.async_accept(boost::asio::make_strand(ioCtx),
	[this](boost::system::error_code ec, boost::asio::ip::tcp::socket socket)
	{
		if(!acceptor.is_open())
			return;
		if(!ec)
		{
			Workaround::SetCloseOnExec(socket.native_handle());
			std::make_shared<Connection>(*this, std::move(socket))->DoRead();
		}
		DoAccept();
	});
}

boost::json::object MatchApi::CreateMatch(const boost::json::object& request)
{
	const std::string id(request.at("id").as_string());
	if(!MatchReports::IsValidId(id))
		Refuse(http::status::bad_request, "invalid id");
	Room::Match::CreateInfo match{id, {}, false};
	const auto& players = request.at("players").as_array();
	if(players.size() != match.players.size())
		Refuse(http::status::bad_request, "a match is for two players");
	for(std::size_t i = 0U; i < players.size(); i++)
	{
		auto& p = match.players[i];
		p.name = players[i].at("name").as_string();
		p.ticket = players[i].at("ticket").as_string();
		CheckSeat(p.name, p.ticket);
	}
	if(match.players[0U].ticket == match.players[1U].ticket)
		Refuse(http::status::bad_request, "the tickets must be different");
	const std::chrono::seconds hold(Number<uint32_t>(request, "holdSeconds", 90U, 3600U, 1U));

	const auto& o = request.at("options").as_object();
	match.prerelease = Flag(o, "prerelease", false);
	YGOPro::HostInfo hi{};
	YGOPro::BanlistPtr banlist;
	// Never play with other rules than the ones asked for.
	if(const auto* name = o.if_contains("banlist"); name != nullptr && !name->is_null())
	{
		std::tie(hi.banlistHash, banlist) = svc.banlistProvider.GetBanlistByName(std::string(name->as_string()));
		if(banlist == nullptr)
			Refuse(http::status::unprocessable_entity, "unknown ban list");
	}
	constexpr uint64_t DUEL_MODE_MR5 = 0x2E800U;
	const auto flags = Number<uint64_t>(o, "duelFlags", DUEL_MODE_MR5) &
		~(YGOPro::HostInfo::DUEL_MULTIPLAYER | YGOPro::HostInfo::DUEL_BOSS);
	hi.duelFlagsLow = static_cast<uint32_t>(flags);
	hi.duelFlagsHigh = static_cast<uint32_t>(flags >> 32U);
	hi.allowed = Number<uint8_t>(o, "allowed", YGOPro::ALLOWED_CARDS_OCG_TCG, YGOPro::ALLOWED_CARDS_PRERELEASE_CUSTOM);
	hi.startingLP = Number<uint32_t>(o, "startingLP", 8000U, 1000000U, 1U);
	hi.startingDrawCount = Number<uint8_t>(o, "startingHand", 5U, 40U);
	hi.drawCountPerTurn = Number<uint8_t>(o, "drawPerTurn", 1U, 40U);
	hi.timeLimitInSeconds = Number<uint16_t>(o, "timeLimit", 180U, 999U, 30U);
	hi.bestOf = Number<int32_t>(o, "bestOf", 3, 9, 1);
	hi.forb = Number<int32_t>(o, "forbiddenTypes", 0);
	hi.extraRules = Number<uint16_t>(o, "extraRules", 0U);
	hi.limits.main = Limits(o, "main", {40U, 60U});
	hi.limits.extra = Limits(o, "extra", {0U, 15U});
	hi.limits.side = Limits(o, "side", {0U, 15U});
	hi.t0Count = 1;
	hi.t1Count = 1;
	hi.handshake = YGOPro::SERVER_HANDSHAKE;
	hi.version = YGOPro::SERVER_VERSION;
	FixRoomOptions(hi, banlist.get(), svc);

	if(!reports.Begin(id))
		Refuse(http::status::conflict, "this id was used");
	Room::Instance::CreateInfo info
	{
		ioCtx,
		{},
		{},
		svc,
		0U, // NOTE: id, set by lobby.
		{{}}, // NOTE: seed, set by lobby.
		std::move(banlist),
		hi,
		std::make_unique<Room::Match>(reports, std::move(match))
	};
	const auto room = lobby.MakeRoom(info);
	room->Hold(hold);
	return {{"room", info.id}};
}

boost::json::object MatchApi::HandleRoom(std::string_view path, const boost::json::object& request)
{
	uint32_t id{};
	const auto [ptr, ec] = std::from_chars(path.data(), path.data() + path.size(), id);
	const auto what = path.substr(static_cast<std::size_t>(ptr - path.data()));
	const auto room = ec == std::errc() ? lobby.GetRoomById(id) : nullptr;
	// Who is not the host does not learn whether the room exists.
	if(room == nullptr || !room->IsHost(std::string(request.at("host").as_string())))
		Refuse(http::status::not_found, "not_host");
	if(!room->SuitsBots() && !room->SuitsBoss())
		Refuse(http::status::conflict, "no_bots_here");
	if(what == "/decks")
	{
		boost::json::array decks;
		const auto spares = Codes(request, "spares");
		for(const auto& deck : request.at("decks").as_array())
		{
			auto& fitted = decks.emplace_back(nullptr);
			if(Flag(deck.as_object(), "boss", false))
			{
				// A boss plays its own deck or none.
				if(room->SuitsBoss())
					fitted = boost::json::object{{"main", deck.at("main")}, {"side", deck.at("side")}};
				continue;
			}
			if(!room->SuitsBots())
				continue;
			if(const auto d = room->FitDeck({Codes(deck.as_object(), "main"), Codes(deck.as_object(), "side")}, spares); d)
				fitted = boost::json::object{{"main", boost::json::array(d->main.begin(), d->main.end())}, {"side", boost::json::array(d->side.begin(), d->side.end())}};
		}
		return {{"decks", std::move(decks)}};
	}
	if(what == "/bot")
	{
		std::string name(request.at("name").as_string());
		std::string ticket(request.at("ticket").as_string());
		CheckSeat(name, ticket);
		const bool boss = Flag(request, "boss", false);
		if(!(boss ? room->SuitsBoss() : room->SuitsBots()))
			Refuse(http::status::conflict, "no_bots_here");
		if(!room->HasPlaceForBot())
			Refuse(http::status::conflict, "room_full");
		room->InviteBot({std::move(name), boss}, std::move(ticket));
		return {};
	}
	Refuse(http::status::not_found, "there is nothing here");
}

} // namespace Ignis::Multirole::Endpoint
