#include "../Context.hpp"

#include <algorithm>

#include <fmt/format.h>

#include "../Match.hpp"
#include "../TimerAggregator.hpp"
#include "../../I18N.hpp"
#include "../../Service/LogHandler.hpp"
#include "../../YGOPro/Constants.hpp"

namespace Ignis::Multirole::Room
{

StateOpt Context::operator()(State::Waiting&, const Event::Close&) noexcept
{
	return State::Closing{};
}

StateOpt Context::operator()(State::Waiting& s, const Event::ConnectionLost& e) noexcept
{
	if(s.host == &e.client)
		return State::Closing{};
	if(const auto p = e.client.Position(); p != Client::POSITION_SPECTATOR)
	{
		{
			std::scoped_lock lock(mDuelists);
			duelists.erase(p);
		}
		SendToAll(MakePlayerChange(e.client, PCHANGE_TYPE_LEAVE));
		if(match != nullptr)
		{
			match->LeaveSeat(p.first);
			WaitForMatchPlayers();
		}
	}
	else
	{
		spectators.erase(&e.client);
		SendToAll(MakeWatchChange(spectators.size()));
	}
	return std::nullopt;
}

StateOpt Context::operator()(State::Waiting& s, const Event::Join& e) noexcept
{
	if(match != nullptr)
	{
		JoinMatch(e.client);
		return std::nullopt;
	}
	if(s.host == nullptr)
	{
		using namespace YGOPro;
		e.client.Send(STOCMsg(STOCMsg::CreateGame{id}));
		s.host = &e.client;
		if(rl)
		{
			using namespace I18N;
			rl->Log(ROOM_LOGGER_ROOM_HOST, s.host->Name(), s.host->Ip());
			if(isPrivate)
			{
				rl->Log(ROOM_LOGGER_IS_PRIVATE);
				rl.reset(); // Done logging, relinquish memory to system...
			}
		}
	}
	e.client.Send(joinMsg);
	std::scoped_lock lock(mDuelists);
	if(TryEmplaceDuelist(e.client))
	{
		SendToAll(MakePlayerEnter(e.client));
		SendPhotoToAll(e.client);
		SendToAll(MakePlayerChange(e.client));
		e.client.Send(MakeTypeChange(e.client, s.host == &e.client));
		if(const auto specSize = spectators.size(); specSize > 0U)
			e.client.Send(MakeWatchChange(specSize));
		SendDuelistsInfo(e.client);
	}
	else
	{
		SetupAsSpectator(e.client, false);
		SendToAll(MakeWatchChange(spectators.size()));
	}
	return std::nullopt;
}

StateOpt Context::operator()(State::Waiting& s, const Event::ToDuelist& e) noexcept
{
	if(match != nullptr)
		return std::nullopt;
	const auto p = e.client.Position();
	std::scoped_lock lock(mDuelists);
	if(p == Client::POSITION_SPECTATOR)
	{
		// NOTE: ifs intentionally not short-circuited
		if(TryEmplaceDuelist(e.client))
		{
			spectators.erase(&e.client);
			SendToAll(MakePlayerEnter(e.client));
			SendPhotoToAll(e.client);
			SendToAll(MakePlayerChange(e.client));
			SendToAll(MakeWatchChange(spectators.size()));
			e.client.Send(MakeTypeChange(e.client, s.host == &e.client));
		}
	}
	else
	{
		duelists.erase(p);
		auto nextPos = p;
		if(hostInfo.IsMultiplayer())
			nextPos.first++;
		else
			nextPos.second++;
		if(TryEmplaceDuelist(e.client, nextPos) && e.client.Position() != p)
		{
			e.client.SetReady(false);
			SendToAll(MakePlayerChange(p, e.client.Position()));
			SendToAll(MakePlayerChange(e.client));
			e.client.Send(MakeTypeChange(e.client, s.host == &e.client));
		}
	}
	return std::nullopt;
}

StateOpt Context::operator()(State::Waiting& s, const Event::ToObserver& e) noexcept
{
	if(match != nullptr)
		return std::nullopt;
	const auto p = e.client.Position();
	if(p == Client::POSITION_SPECTATOR)
		return std::nullopt;
	{
		std::scoped_lock lock(mDuelists);
		duelists.erase(p);
	}
	spectators.insert(&e.client);
	SendToAll(MakePlayerChange(e.client, PCHANGE_TYPE_SPECTATE));
	e.client.SetPosition(Client::POSITION_SPECTATOR);
	e.client.SetReady(false);
	e.client.Send(MakeTypeChange(e.client, s.host == &e.client));
	return std::nullopt;
}

StateOpt Context::operator()(State::Waiting& /*unused*/, const Event::Ready& e) noexcept
{
	if(e.client.Position() == Client::POSITION_SPECTATOR ||
	   e.client.Ready() == e.value)
		return std::nullopt;
	bool value = e.value;
	if(e.client.OriginalDeck() == nullptr)
		value = false;
	if(value)
	{
		// The rules for decks are not for a boss, but its cards must exist.
		const auto& deck = *e.client.OriginalDeck();
		const bool exempt = e.client.IsBoss() && deck.Error() == 0U;
		if(auto error = exempt ? nullptr : CheckDeck(deck); error)
		{
			e.client.Send(*error);
			value = false;
		}
	}
	e.client.SetReady(value);
	SendToAll(MakePlayerChange(e.client));
	if(match == nullptr || duelists.size() != Match::PLAYERS)
		return std::nullopt;
	// A match has no host: it starts when both are ready.
	for(const auto& kv : duelists)
		if(!kv.second->Ready())
			return std::nullopt;
	for(const auto& kv : duelists)
		match->AddDeck(*kv.second->OriginalDeck());
	isStarted = true;
	SendToAll(MakeDuelStart());
	return State::RockPaperScissor{};
}

StateOpt Context::operator()(State::Waiting& /*unused*/, const Event::TimerExpired& e) noexcept
{
	if(!IsRoomTimeOver(e))
		return std::nullopt;
	std::array<bool, Match::PLAYERS> absent{};
	for(uint8_t seat = 0U; seat < Match::PLAYERS; seat++)
	{
		const auto it = duelists.find({seat, uint8_t(0U)});
		// Who came is not to blame for not being ready if the other did not.
		absent[seat] = it == duelists.end() ||
			(duelists.size() == Match::PLAYERS && !it->second->Ready());
	}
	match->Finish(Match::End::NOT_READY, std::nullopt, absent);
	SendToAll(MakeChat(CHAT_MSG_TYPE_ERROR, I18N::CLIENT_MATCH_NOT_READY));
	return State::Closing{};
}

StateOpt Context::operator()(State::Waiting& s, const Event::TryKick& e) noexcept
{
	if(s.host != &e.client)
		return std::nullopt;
	Client::PosType p;
	if(hostInfo.IsMultiplayer())
	{
		p = {e.pos, uint8_t(0U)};
	}
	else
	{
		p.first = static_cast<uint8_t>(e.pos >= hostInfo.t0Count);
		p.second = p.first != 0U ? e.pos - hostInfo.t0Count : e.pos;
	}
	if(duelists.count(p) == 0U || duelists[p] == s.host)
		return std::nullopt;
	Client* kicked = duelists[p];
	kicked->MarkKicked();
	{
		std::scoped_lock lock(mDuelists);
		kicked->Disconnect();
		duelists.erase(p);
	}
	SendToAll(MakePlayerChange(*kicked, PCHANGE_TYPE_LEAVE));
	// Someone else may have their place when the connection ends.
	kicked->SetPosition(Client::POSITION_SPECTATOR);
	const auto kickedStr = fmt::format(I18N::CLIENT_ROOM_KICKED, kicked->Name());
	SendToAll(MakeChat(CHAT_MSG_TYPE_INFO, kickedStr));
	return std::nullopt;
}

StateOpt Context::operator()(State::Waiting& s, const Event::TryStart& e) noexcept
{
	auto ValidateDuelistsSetup = [&]() -> bool
	{
		if((hostInfo.duelFlagsLow & DUEL_RELAY) == 0U)
			return int32_t(duelists.size()) == hostInfo.t0Count + hostInfo.t1Count;
		const auto teamCount = GetTeamCounts();
		if(teamCount[0U] == 0U || teamCount[1U] == 0U)
			return false;
		// At this point it has been decided that this relay setup is
		// valid, however we need to move the duelists to their first
		// positions that are available rather than having them scrambled.
		auto TightenTeam = [&](uint8_t team)
		{
			using Pos = Client::PosType;
			const auto max = teamCount[team];
			for(uint8_t i = 0U; i < max; i++)
			{
				// Find an empty position
				auto newPos = [&]() -> std::optional<Pos>
				{
					for(Pos p = {team, 0U}; p.second < max; p.second++)
					{
						if(duelists.count(p) == 0U)
							return p;
					}
					return std::nullopt;
				}();
				if(!newPos) // No more empty positions.
					return;
				// Find nearest duelist to found position
				auto it = [&]() -> decltype(duelists)::const_iterator
				{
					for(Pos p = *newPos;;p.second++)
					{
						assert(p.second <= 3U); // NOLINT: max server limit
						if(auto it = duelists.find(p); it != duelists.end())
							return it;
					}
				}();
				assert(it != duelists.end());
				// Actually update and move duelist
				auto nh = duelists.extract(it);
				auto oldPos = nh.key();
				auto& client = *nh.mapped();
				client.SetPosition(nh.key() = *newPos);
				duelists.insert(std::move(nh));
				SendToAll(MakePlayerChange(oldPos, *newPos));
				client.Send(MakeTypeChange(client, s.host == &client));
			}
		};
		std::scoped_lock lock(mDuelists);
		TightenTeam(0U);
		TightenTeam(1U);
		return true;
	};
	if(s.host != &e.client)
		return std::nullopt;
	for(const auto& kv : duelists)
		if(!kv.second->Ready())
			return std::nullopt;
	if(!ValidateDuelistsSetup())
		return std::nullopt;
	isStarted = true;
	SendToAll(MakeDuelStart());
	if(hostInfo.IsMultiplayer())
		return StartMultiplayerDuel();
	if(HasBoss())
		return StartBossDuel();
	return State::RockPaperScissor{};
}

StateOpt Context::operator()(State::Waiting& /*unused*/, const Event::UpdateDeck& e) noexcept
{
	if(e.client.Position() == Client::POSITION_SPECTATOR)
		return std::nullopt;
	e.client.SetOriginalDeck(LoadDeck(e.main, e.side, e.master));
	// The deck is only checked when getting ready, so a ready duelist that
	// changes their deck has to get ready (and be checked) again.
	if(e.client.Ready())
	{
		e.client.SetReady(false);
		SendToAll(MakePlayerChange(e.client));
	}
	return std::nullopt;
}

// private

void Context::JoinMatch(Client& client) noexcept
{
	client.Send(joinMsg);
	{
		// The seat comes with the ticket.
		std::scoped_lock lock(mDuelists);
		duelists.insert_or_assign(client.Position(), &client);
	}
	SendToAll(MakePlayerEnter(client));
	SendPhotoToAll(client);
	SendToAll(MakePlayerChange(client));
	client.Send(MakeTypeChange(client, false));
	SendDuelistsInfo(client);
	WaitForMatchPlayers();
}

void Context::WaitForMatchPlayers() noexcept
{
	using namespace std::chrono;
	const bool full = duelists.size() == Match::PLAYERS;
	if(full && !readyLimit)
		readyLimit = system_clock::now() + Match::READY_TIME;
	if(!readyLimit)
		return; // The other one can still come, see Instance::Hold.
	// Who leaves has some time to come back, but the limit does not change.
	auto left = duration_cast<milliseconds>(*readyLimit - system_clock::now());
	if(!full)
		left = std::min<milliseconds>(left, Match::RETURN_TIME);
	tagg.ExpiresAfter(TimerAggregator::ROOM_TIMER, std::max(left, milliseconds(1)));
}

bool Context::TryEmplaceDuelist(Client& client, Client::PosType hint) noexcept
{
	if(hostInfo.IsMultiplayer())
	{
		// One player per position; start looking from the hinted one.
		auto count = static_cast<uint8_t>(hostInfo.t0Count);
		if(hostInfo.IsTeamAgainstBoss())
		{
			// The last position is for the boss, and only for the boss.
			count--;
			if(client.IsBot())
			{
				const Client::PosType p = {count, uint8_t(0U)};
				if(!client.IsBoss() || !duelists.emplace(p, &client).second)
					return false;
				client.SetPosition(p);
				return true;
			}
		}
		for(uint8_t i = 0U; i < count; i++)
		{
			const Client::PosType p = {(hint.first + i) % count, uint8_t(0U)};
			if(!duelists.emplace(p, &client).second)
				continue;
			client.SetPosition(p);
			return true;
		}
		return false;
	}
	auto EmplaceLoop = [&](Client::PosType p, uint8_t max) -> bool
	{
		for(; p.second < max; p.second++)
		{
			if(duelists.count(p) == 0U && duelists.emplace(p, &client).second)
			{
				client.SetPosition(p);
				return true;
			}
		}
		return false;
	};
	if(hint.first == 0U)
		if(EmplaceLoop(hint, hostInfo.t0Count))
			return true;
	auto p = hint;
	if(hint.first != 1U)
		p.second = 0U;
	p.first = 1U;
	if(EmplaceLoop(p, hostInfo.t1Count))
		return true;
	if(hint != Client::PosType{})
		return TryEmplaceDuelist(client);
	return false;
}

} // namespace Ignis::Multirole::Room
