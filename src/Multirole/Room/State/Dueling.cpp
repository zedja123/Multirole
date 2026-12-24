#include "../Context.hpp"

#include <algorithm>
#include <cstdlib>

#include <boost/json/array.hpp>
#include <boost/json/value_from.hpp>
#include <fmt/format.h>

#include "../Match.hpp"
#include "../TimerAggregator.hpp"
#include "../../I18N.hpp"
#include "../../Core/IWrapper.hpp"
#include "../../Service/LogHandler.hpp"
#define LOG_INFO(...) svc.logHandler.Log(ErrorCategory::CORE, s.replayId, s.turnCounter, __VA_ARGS__)
#define LOG_ERROR(...) svc.logHandler.Log(ErrorCategory::CORE, s.replayId, s.turnCounter, __VA_ARGS__)
#include "../../Service/CoreProvider.hpp"
#include "../../Service/ReplayManager.hpp"
#include "../../Service/ScriptProvider.hpp"
#include "../../YGOPro/CardDatabase.hpp"
#include "../../YGOPro/Constants.hpp"
#include "../../YGOPro/CoreUtils.hpp"

namespace Ignis::Multirole::Room
{

namespace
{

constexpr auto GRACE_PERIOD = std::chrono::seconds(5);

inline void ResetTimers(State::Dueling& s, uint32_t limitInSeconds) noexcept
{
	using namespace std::chrono;
	const auto secs = seconds(limitInSeconds) + GRACE_PERIOD;
	const auto time = duration_cast<milliseconds>(secs);
	s.timeRemaining.fill(time);
};

constexpr auto DRAW = Context::DuelFinishReason::DRAW;

constexpr uint8_t WinReason(Context::DuelFinishReason::Reason reason) noexcept
{
	using Reason = Context::DuelFinishReason::Reason;
	switch(reason)
	{
	case Reason::REASON_TIMED_OUT: return WIN_REASON_TIMED_OUT;
	case Reason::REASON_WRONG_RESPONSE: return WIN_REASON_WRONG_RESPONSE;
	case Reason::REASON_CONNECTION_LOST: return WIN_REASON_CONNECTION_LOST;
	case Reason::REASON_CORE_CRASHED: return WIN_REASON_INTERNAL_ERROR;
	default: return WIN_REASON_SURRENDERED;
	}
}

constexpr const char* ReasonName(Context::DuelFinishReason::Reason reason) noexcept
{
	using Reason = Context::DuelFinishReason::Reason;
	switch(reason)
	{
	case Reason::REASON_DUEL_WON: return "won";
	case Reason::REASON_SURRENDERED: return "surrendered";
	case Reason::REASON_TIMED_OUT: return "timed_out";
	case Reason::REASON_WRONG_RESPONSE: return "wrong_response";
	case Reason::REASON_CONNECTION_LOST: return "connection_lost";
	default: return "core_crashed";
	}
}

constexpr auto CORE_EXC_REASON = Context::DuelFinishReason
{
	Context::DuelFinishReason::Reason::REASON_CORE_CRASHED,
	DRAW
};

} // namespace

StateOpt Context::operator()(State::Dueling& s) noexcept
{
	using namespace YGOPro;
	const auto seed = Core::IWrapper::DuelOptions::SeedType
	{{
		rng(),
		rng(),
		rng(),
		rng(),
	}};
	// Enable extra rules for the duel.
	// These are controlled simply by adding custom cards
	// with the rulesets to the game as playable cards, they will
	// trigger immediately after the duel starts.
	std::vector<uint32_t> extraCards;
#define X(f, c) if(hostInfo.extraRules & (f)) extraCards.push_back(c)
	// NOTE: no lint used because we dont want clang-tidy to complain
	// about magic numbers we already know.
	X(EXTRA_RULE_SEALED_DUEL,        511005092U); // NOLINT
	X(EXTRA_RULE_BOOSTER_DUEL,       511005093U); // NOLINT
	X(EXTRA_RULE_DESTINY_DRAW,       511004000U); // NOLINT
	X(EXTRA_RULE_CONCENTRATION_DUEL, 511004322U); // NOLINT
	X(EXTRA_RULE_BOSS_DUEL,          95000000U);  // NOLINT
	X(EXTRA_RULE_BATTLE_CITY,        511004014U); // NOLINT
	X(EXTRA_RULE_DUELIST_KINGDOM,    511002621U); // NOLINT
	X(EXTRA_RULE_DIMENSION_DUEL,     511600002U); // NOLINT
	X(EXTRA_RULE_TURBO_DUEL,         110000000U); // NOLINT
	X(EXTRA_RULE_RULE_OF_THE_DAY,    777777777U); // NOLINT
	X(EXTRA_RULE_COMMAND_DUEL,       95200000U);  // NOLINT
	X(EXTRA_RULE_DECK_MASTER,        153999999U); // NOLINT
	X(EXTRA_RULE_ACTION_DUEL,        151999999U); // NOLINT
#undef X
	// Construct replay.
	scriptLogger.SetReplayID(s.replayId = svc.replayManager.NewId());
	auto CurrentTime = []()
	{
		using namespace std::chrono;
		return system_clock::to_time_t(system_clock::now());
	};
	const auto startTime = CurrentTime();
	s.replay = std::make_unique<YGOPro::Replay>
	(
		static_cast<uint32_t>(startTime),
		seed,
		hostInfo,
		extraCards
	);
	StartBotDuel(s, startTime);
	// Create core duel with room's options.
	const OCG_Player popt =
	{
		hostInfo.startingLP,
		hostInfo.startingDrawCount,
		hostInfo.drawCountPerTurn
	};
	// The LP of the boss grow with the team.
	OCG_Player second = popt;
	if(hostInfo.IsTeamAgainstBoss())
		second.startingLP *= static_cast<uint32_t>(seats.size()) - 1U;
	const Core::IWrapper::DuelOptions dopts =
	{
		*cdb,
		svc.scriptProvider,
		&scriptLogger,
		seed,
		HostInfo::OrDuelFlags(hostInfo.duelFlagsHigh, hostInfo.duelFlagsLow),
		popt,
		second,
		static_cast<uint32_t>(seats.size())
	};
	try
	{
		s.duelPtr = s.core->CreateDuel(dopts);
		auto LoadScript = [&](std::string_view file)
		{
			const auto script = svc.scriptProvider.ScriptFromFilePath(file);
			if(const char* const data = Core::IScriptSupplier::GetData(script); data != nullptr)
				s.core->LoadScript(s.duelPtr, file, {data, Core::IScriptSupplier::GetSize(script)});
		};
		LoadScript("constant.lua");
		LoadScript("utility.lua");
	}
	catch(Core::Exception& e)
	{
		LOG_ERROR(I18N::ROOM_DUELING_CORE_EXCEPT_CREATION, e.what());
		return Finish(s, CORE_EXC_REASON);
	}
	OCG_NewCardInfo nci{};
	try
	{
		nci.pos = POS_FACEDOWN_DEFENSE;
		for(auto code : extraCards)
		{
			nci.code = code;
			s.core->AddCard(s.duelPtr, nci);
		}
	}
	catch(Core::Exception& e)
	{
		LOG_ERROR(I18N::ROOM_DUELING_CORE_EXCEPT_EXTRA_CARDS, e.what());
		return Finish(s, CORE_EXC_REASON);
	}
	// Add main and extra deck cards for all players.
	auto ReversedOrShuffled = [&](CodeVector deck) // NOTE: Copy is intentional.
	{
		if(hostInfo.dontShuffleDeck != 0U)
			std::reverse(deck.begin(), deck.end());
		else
			std::shuffle(deck.begin(), deck.end(), rng);
		return deck;
	};
	try
	{
		const bool multiplayer = hostInfo.IsMultiplayer();
		// With 3-4 players the cards are added in turn order, like the
		// readers of the replay do.
		std::vector<std::pair<Client::PosType, Client*>> inOrder(duelists.begin(), duelists.end());
		if(multiplayer)
			for(std::size_t i = 0U; i < seats.size(); i++)
				inOrder[i] = *duelists.find({seatTeams[i], uint8_t(0U)});
		const auto teamCount = multiplayer ? std::array<uint8_t, 2U>{} : GetTeamCounts();
		uint8_t place = 0U; // In turn order, with 3-4 players.
		for(const auto& kv : inOrder)
		{
			const uint8_t t = kv.first.first;
			const auto& deck = *kv.second->CurrentDeck();
			nci.team = nci.con = GetSwappedTeam(t);
			nci.duelist = multiplayer ? 0U : (kv.first.second + !!s.currentPos[t]) % teamCount[t];
			nci.loc = LOCATION_DECK;
			auto finalMainDeck = ReversedOrShuffled(deck.Main());
			for(auto code : finalMainDeck)
			{
				nci.code = code;
				s.core->AddCard(s.duelPtr, nci);
			}
			nci.loc = LOCATION_EXTRA;
			for(auto code : deck.Extra())
			{
				nci.code = code;
				s.core->AddCard(s.duelPtr, nci);
			}
			// Domain format: the Deck Master goes into the Deck Master Zone
			// right after its duelist's Extra Deck (the replay readers
			// re-create the duel in this same order).
			CodeVector master;
			if(IsDomain() && deck.Master() != 0U)
			{
				OCG_NewCardInfo dmci = nci;
				dmci.duelist = 0U;
				dmci.code = deck.Master();
				dmci.loc = LOCATION_DECK_MASTER;
				dmci.seq = 0U;
				dmci.pos = POS_FACEDOWN;
				s.core->AddCard(s.duelPtr, dmci);
				master.push_back(dmci.code);
			}
			s.replay->AddDuelist(
				multiplayer ? 0U : nci.team,
				multiplayer ? place++ : nci.duelist,
			{
				duelists[{t, nci.duelist}]->Name(),
				std::move(finalMainDeck),
				deck.Extra(),
				std::move(master),
				kv.second->IsBot()
			});
		}
		s.core->Start(s.duelPtr);
		// Create and send MSG_START message to clients.
		if(multiplayer)
		{
			std::vector<CoreUtils::SeatStartInfo> info;
			for(const auto seat : seats)
			{
				info.push_back(
				{
					seat,
					static_cast<uint8_t>(info.size()),
					seat == HostInfo::BOSS_SEAT ? second.startingLP : hostInfo.startingLP,
					s.core->QueryCount(s.duelPtr, seat, LOCATION_DECK),
					s.core->QueryCount(s.duelPtr, seat, LOCATION_EXTRA),
				});
			}
			// The names in the replay are in turn order, the ones in the
			// room by position.
			s.replay->RecordMsg(CoreUtils::MakeMultiplayerStartMsg(info));
			for(auto& i : info)
				i.pos = seatTeams[i.pos];
			auto msgStart = CoreUtils::MakeMultiplayerStartMsg(info);
			for(const auto& i : info)
			{
				msgStart[1U] = i.seat;
				SendToTeam(i.pos, MakeGameMsg(msgStart));
			}
			msgStart[1U] = 0xF0U;
			SendToSpectators(SaveToSpectatorCache(s, MakeGameMsg(msgStart)));
		}
		else
		{
			auto msgStart = CoreUtils::MakeStartMsg(
				{
					hostInfo.startingLP,
					s.core->QueryCount(s.duelPtr, 0U, LOCATION_DECK),
					s.core->QueryCount(s.duelPtr, 0U, LOCATION_EXTRA),
					s.core->QueryCount(s.duelPtr, 1U, LOCATION_DECK),
					s.core->QueryCount(s.duelPtr, 1U, LOCATION_EXTRA),
				});
			s.replay->RecordMsg(msgStart);
			SendToTeam(GetSwappedTeam(0U), MakeGameMsg(msgStart));
			msgStart[1] = 1U;
			SendToTeam(GetSwappedTeam(1U), MakeGameMsg(msgStart));
			msgStart[1] = 0xF0 | isTeam1GoingFirst;
			SendToSpectators(SaveToSpectatorCache(s, MakeGameMsg(msgStart)));
		}
		// Record queries for deck data.
		auto RecordDecks = [&](uint8_t team)
		{
			const Core::IWrapper::QueryInfo qInfo =
			{
				0x1181FFF,
				team,
				LOCATION_DECK,
				0U,
				0U
			};
			using namespace YGOPro::CoreUtils;
			const auto buffer = s.core->QueryLocation(s.duelPtr, qInfo);
			s.replay->RecordMsg(MakeUpdateDataMsg(qInfo.con, qInfo.loc, buffer));
		};
		for(const auto seat : seats)
			RecordDecks(seat);
		// Send extra deck queries.
		auto SendExtraDecks = [&](uint8_t team)
		{
			const Core::IWrapper::QueryInfo qInfo =
			{
				0x381FFF,
				team,
				LOCATION_EXTRA,
				0U,
				0U
			};
			using namespace YGOPro::CoreUtils;
			const auto buffer = s.core->QueryLocation(s.duelPtr, qInfo);
			const auto msg = MakeUpdateDataMsg(qInfo.con, qInfo.loc, buffer);
			s.replay->RecordMsg(msg);
			SendToTeam(GetTeamOfSeat(qInfo.con), MakeGameMsg(msg));
		};
		for(const auto seat : seats)
			SendExtraDecks(seat);
	}
	catch(Core::Exception& e)
	{
		LOG_ERROR(I18N::ROOM_DUELING_CORE_EXCEPT_STARTING, e.what());
		return Finish(s, CORE_EXC_REASON);
	}
	// Start processing the duel.
	ResetTimers(s, hostInfo.timeLimitInSeconds);
	if(const auto dfrOpt = Process(s); dfrOpt)
		return Finish(s, *dfrOpt);
	return std::nullopt;
}

StateOpt Context::operator()(State::Dueling& s, const Event::ConnectionLost& e) noexcept
{
	using Reason = DuelFinishReason::Reason;
	const auto p = e.client.Position();
	if(p == Client::POSITION_SPECTATOR)
	{
		spectators.erase(&e.client);
		return std::nullopt;
	}
	if(hostInfo.IsMultiplayer())
	{
		{
			std::scoped_lock lock(mDuelists);
			duelists.erase(p);
		}
		goneNames.insert_or_assign(p, e.client.Name());
		if(const auto dfrOpt = RemoveDuelist(s, p.first, Reason::REASON_CONNECTION_LOST, e.client.Name()); dfrOpt)
			return Finish(s, *dfrOpt);
		return std::nullopt;
	}
	uint8_t winner = 1U - p.first;
	return Finish(s, DuelFinishReason{Reason::REASON_CONNECTION_LOST, winner});
}

StateOpt Context::operator()(State::Dueling& s, const Event::Join& e) noexcept
{
	SetupAsSpectator(e.client);
	e.client.Send(MakeDuelStart());
	e.client.Send(MakeCatchUp(true));
	for(const auto& msg : s.spectatorCache)
		e.client.Send(msg);
	e.client.Send(MakeCatchUp(false));
	return std::nullopt;
}

StateOpt Context::operator()(State::Dueling& s, const Event::Response& e) noexcept
{
	if(s.replier != &e.client)
		return std::nullopt;
	if(hostInfo.timeLimitInSeconds != 0U)
	{
		using namespace std::chrono;
		uint8_t team = e.client.Position().first;
		auto delta = tagg.Expiry(team) - system_clock::now();
		s.timeRemaining[team] = duration_cast<milliseconds>(ceil<seconds>(delta));
		tagg.Cancel(team);
	}
	if(hostInfo.IsMultiplayer())
	{
		s.replier = nullptr; // Until the next question.
		s.asked = UINT8_MAX;
	}
	s.replay->RecordResponse(e.data);
	try
	{
		s.core->SetResponse(s.duelPtr, e.data);
	}
	catch(Core::Exception& e)
	{
		LOG_ERROR(I18N::ROOM_DUELING_CORE_EXCEPT_RESPONSE, e.what());
		return Finish(s, CORE_EXC_REASON);
	}
	if(const auto dfrOpt = Process(s); dfrOpt)
		return Finish(s, *dfrOpt);
	return std::nullopt;
}

StateOpt Context::operator()(State::Dueling& s, const Event::Surrender& e) noexcept
{
	using Reason = DuelFinishReason::Reason;
	const auto p = e.client.Position();
	if(p == Client::POSITION_SPECTATOR)
	{
		e.client.Disconnect();
		spectators.erase(&e.client);
		return std::nullopt;
	}
	if(hostInfo.IsMultiplayer())
	{
		if(const auto dfrOpt = RemoveDuelist(s, p.first, Reason::REASON_SURRENDERED, e.client.Name()); dfrOpt)
			return Finish(s, *dfrOpt);
		return std::nullopt;
	}
	uint8_t winner = 1U - p.first;
	return Finish(s, DuelFinishReason{Reason::REASON_SURRENDERED, winner});
}

StateOpt Context::operator()(State::Dueling& s, const Event::TimerExpired& e) noexcept
{
	using Reason = DuelFinishReason::Reason;
	if(hostInfo.IsMultiplayer())
	{
		// It may have answered while this event was on its way.
		if(s.replier == nullptr || s.asked != e.team)
			return std::nullopt;
		if(const auto dfrOpt = RemoveDuelist(s, e.team, Reason::REASON_TIMED_OUT, s.replier->Name()); dfrOpt)
			return Finish(s, *dfrOpt);
		return std::nullopt;
	}
	if(e.team > 1U)
		return std::nullopt; // Not the time of a player.
	uint8_t winner = 1U - e.team;
	return Finish(s, DuelFinishReason{Reason::REASON_TIMED_OUT, winner});
}

// private

State::Dueling Context::MakeDueling(const std::array<uint8_t, 2U>& currentPos) const
{
	return State::Dueling
	{
		svc.coreProvider.GetCore(),
		nullptr,
		0U,
		0U,
		nullptr,
		currentPos,
		{},
		{},
		{},
		nullptr,
		std::nullopt,
		{},
		{},
		{},
		{},
		UINT8_MAX,
		{}
	};
}

void Context::StartBotDuel(State::Dueling& s, int64_t time) const
{
	if(std::none_of(duelists.begin(), duelists.end(), [](const auto& kv){ return kv.second->IsBot(); }))
		return;
	boost::json::array players;
	for(const auto& [pos, client] : duelists)
	{
		players.push_back(boost::json::object
		{
			{"seat", GetSwappedTeam(pos.first)},
			{"bot", client->IsBot() ? boost::json::value(client->Name()) : boost::json::value(nullptr)},
			{"wins", hostInfo.IsMultiplayer() ? 0 : wins[pos.first]},
			// The replay has the other cards.
			{"side", boost::json::value_from(client->CurrentDeck()->Side())},
		});
	}
	const char* const version = std::getenv("MASQPRO_IMAGE");
	s.botDuel =
	{
		{"replay", s.replayId},
		{"time", time},
		{"room", id},
		{"duel", duelsHad + 1},
		{"bestOf", hostInfo.bestOf},
		{"banlist", hostInfo.banlistHash},
		{"timeLimit", hostInfo.timeLimitInSeconds},
		{"players", std::move(players)},
		{"server", version != nullptr ? version : ""},
		{"commits", svc.replayManager.Commits()},
	};
}

void Context::SaveBotDuel(State::Dueling& s, const DuelFinishReason& dfr) const noexcept
{
	if(s.botDuel.empty())
		return;
	s.botDuel["winner"] = dfr.winner != DRAW ? boost::json::value(GetSwappedTeam(dfr.winner)) : boost::json::value(nullptr);
	s.botDuel["reason"] = ReasonName(dfr.reason);
	s.botDuel["turns"] = s.turnCounter;
	s.replay->HideNames();
	s.replay->Serialize();
	svc.replayManager.SaveBotDuel(s.replayId, *s.replay, s.botDuel);
}

StateVariant Context::StartMultiplayerDuel()
{
	// With fewer players nobody is in the last seats. The fifth one is only
	// for a team of 4 against a boss.
	seats = {uint8_t(0U), uint8_t(1U), uint8_t(6U), uint8_t(7U), uint8_t(8U)};
	seats.resize(static_cast<std::size_t>(hostInfo.t0Count));
	seatTeams.clear();
	for(const auto& kv : duelists)
		seatTeams.push_back(kv.first.first);
	if(hostInfo.IsTeamAgainstBoss())
	{
		// The boss has the last position. A player goes first.
		std::shuffle(seatTeams.begin(), seatTeams.end() - 1, rng);
		std::rotate(seatTeams.begin() + 1, seatTeams.end() - 1, seatTeams.end());
		return MakeDueling({});
	}
	std::shuffle(seatTeams.begin(), seatTeams.end(), rng);
	return MakeDueling({});
}

Client* Context::GetCurrentTeamClient(State::Dueling& s, uint8_t team) noexcept
{
	if(team == UINT8_MAX)
		return nullptr;
	const uint8_t pos = hostInfo.IsMultiplayer() ? uint8_t(0U) : s.currentPos[team];
	const auto it = duelists.find({team, pos});
	return it != duelists.end() ? it->second : nullptr;
}

std::optional<Context::DuelFinishReason> Context::RemoveDuelist(
	State::Dueling& s,
	uint8_t team,
	DuelFinishReason::Reason reason,
	std::string_view name) noexcept
{
	if(s.out[team])
		return std::nullopt; // Only watching since they lost.
	s.out[team] = true;
	tagg.Cancel(team);
	const char* const text = [&]()
	{
		using Reason = DuelFinishReason::Reason;
		switch(reason)
		{
		case Reason::REASON_TIMED_OUT: return I18N::CLIENT_ROOM_DUELIST_TIMED_OUT;
		case Reason::REASON_CONNECTION_LOST: return I18N::CLIENT_ROOM_DUELIST_CONNECTION_LOST;
		case Reason::REASON_WRONG_RESPONSE: return I18N::CLIENT_ROOM_DUELIST_WRONG_RESPONSE;
		default: return I18N::CLIENT_ROOM_DUELIST_SURRENDERED;
		}
	}();
	SendToAll(SaveToSpectatorCache(s, MakeChat(CHAT_MSG_TYPE_INFO, fmt::format(fmt::runtime(text), name))));
	const uint8_t seat = GetSwappedTeam(team);
	s.replay->RecordPlayerLeft(seat, WinReason(reason));
	try
	{
		s.core->RemovePlayer(s.duelPtr, seat, WinReason(reason));
	}
	catch(Core::Exception& e)
	{
		LOG_ERROR(I18N::ROOM_DUELING_CORE_EXCEPT_PROCESSING, e.what());
		return CORE_EXC_REASON;
	}
	std::vector<uint8_t> left;
	for(const auto t : seatTeams)
		if(!s.out[t])
			left.push_back(t);
	if(hostInfo.IsTeamAgainstBoss())
	{
		// The first seat stands for the whole team, as in the core.
		const uint8_t boss = GetTeamOfSeat(YGOPro::HostInfo::BOSS_SEAT);
		if(s.out[boss])
			return DuelFinishReason{reason, GetTeamOfSeat(0U)};
		if(left.size() == 1U)
			return DuelFinishReason{reason, boss};
	}
	if(left.size() == 1U)
		return DuelFinishReason{reason, left[0U]};
	if(left.empty())
		return DuelFinishReason{reason, DRAW};
	// The core goes on by itself if it was waiting for them. Otherwise it is
	// still waiting for someone else.
	if(s.asked != team)
		return std::nullopt;
	s.replier = nullptr;
	s.asked = UINT8_MAX;
	return Process(s);
}

std::optional<Context::DuelFinishReason> Context::Process(State::Dueling& s) noexcept
{
	using namespace YGOPro::CoreUtils;
	const bool multiplayer = hostInfo.IsMultiplayer();
	auto StartTimer = [&](uint8_t team)
	{
		if(hostInfo.timeLimitInSeconds == 0U)
			return;
		using namespace std::chrono;
		// Time remaining in seconds.
		const auto tr = duration_cast<seconds>(s.timeRemaining[team]);
		// Apparent time remaining (time that is sent to clients).
		const auto atr = tr - GRACE_PERIOD;
		// Tick value (seconds as integer) clamped to 0.
		const auto ticks = uint16_t(std::max(atr.count(), {}));
		tagg.ExpiresAfter(team, tr);
		SendToAll(MakeTimeLimit(GetSwappedTeam(team), ticks));
	};
	auto PreAnalyzeMsg = [&](const Msg& msg) -> bool
	{
		uint8_t msgType = GetMessageType(msg);
		if(msgType == MSG_RETRY)
		{
			// The question is the same one, and from the same player.
			if(multiplayer)
			{
				s.asked = GetTeamOfSeat(GetMessageReceivingTeam(s.lastRequest));
				s.replier = GetCurrentTeamClient(s, s.asked);
				if(s.replier == nullptr)
					return true;
			}
			if(s.retryCount[s.replier->Position().first]++ < 1)
			{
				s.replier->Send(MakeChat(CHAT_MSG_TYPE_ERROR, I18N::CLIENT_ROOM_MSG_RETRY_ERROR));
				if(!s.lastHint.empty())
					s.replier->Send(MakeGameMsg(s.lastHint));
				s.replier->Send(MakeGameMsg(s.lastRequest));
				s.replay->PopBackResponse();
				// With 3-4 players nobody should be able to stop the others.
				if(multiplayer)
					StartTimer(s.asked);
				return false;
			}
		}
		else if(msgType == MSG_HINT && msg[1U] == 3U) // NOLINT: HINT_SELECTMSG
		{
			s.lastHint = msg;
		}
		else if(msgType == MSG_TAG_SWAP)
		{
			uint8_t team = GetTeamOfSeat(msg[1U]);
			s.currentPos[team] = (s.currentPos[team] + 1U) %
				((team == 0U) ? hostInfo.t0Count : hostInfo.t1Count);
		}
		else if(msgType == MSG_MATCH_KILL)
		{
			// So lazy can't create separate function.
			uint32_t reason{};
			std::memcpy(&reason, &msg[1U], sizeof(decltype(reason)));
			s.matchKillReason = reason;
		}
		else if(msgType == MSG_NEW_TURN)
		{
			ResetTimers(s, hostInfo.timeLimitInSeconds);
			scriptLogger.SetTurnCounter(++s.turnCounter);
		}
		else if(multiplayer && msgType == MSG_ELIMINATED)
		{
			if(const uint8_t team = GetTeamOfSeat(msg[1U]); team != UINT8_MAX)
			{
				s.out[team] = true;
				s.eliminated[team] = true;
				tagg.Cancel(team);
			}
		}
		else if(DoesMessageRequireAnswer(msgType))
		{
			uint8_t team = GetTeamOfSeat(GetMessageReceivingTeam(msg));
			s.replier = GetCurrentTeamClient(s, team);
			if(s.replier == nullptr)
				throw Core::Exception("Question for a player who is not in the duel");
			if(multiplayer)
				s.asked = team;
			s.lastRequest = msg;
		}
		return true;
	};
	auto ProcessQueryRequests = [&](const std::vector<QueryRequest>& qreqs)
	{
		for(const auto& reqVar : qreqs)
		{
			if(std::holds_alternative<QuerySingleRequest>(reqVar))
			{
				const auto& req = std::get<QuerySingleRequest>(reqVar);
				auto MakeMsg = [&](const QueryBuffer& qb) -> YGOPro::STOCMsg
				{
					return MakeGameMsg(MakeUpdateCardMsg(req.con, req.loc, req.seq, qb));
				};
				const Core::IWrapper::QueryInfo qInfo =
				{
					req.flags,
					req.con,
					req.loc,
					req.seq,
					0U
				};
				const auto fullBuffer = s.core->Query(s.duelPtr, qInfo);
				const auto query = DeserializeSingleQueryBuffer(fullBuffer);
				const auto ownerBuffer = SerializeSingleQuery(query, false);
				const auto strippedBuffer = SerializeSingleQuery(query, true);
				s.replay->RecordMsg(MakeUpdateCardMsg(req.con, req.loc, req.seq, fullBuffer));
				auto strippedMsg = MakeMsg(strippedBuffer);
				uint8_t team = GetTeamOfSeat(req.con);
				SendToTeam(team, MakeMsg(ownerBuffer));
				SendToOtherTeams(team, strippedMsg);
				SendToSpectators(SaveToSpectatorCache(s, std::move(strippedMsg)));
			}
			else /*if(std::holds_alternative<QueryLocationRequest>(reqVar))*/
			{
				const auto& req = std::get<QueryLocationRequest>(reqVar);
				auto MakeMsg = [&](const QueryBuffer& qb) -> YGOPro::STOCMsg
				{
					return MakeGameMsg(MakeUpdateDataMsg(req.con, req.loc, qb));
				};
				const Core::IWrapper::QueryInfo qInfo =
				{
					req.flags,
					req.con,
					req.loc,
					0U,
					0U
				};
				uint8_t team = GetTeamOfSeat(req.con);
				const auto fullBuffer = s.core->QueryLocation(s.duelPtr, qInfo);
				s.replay->RecordMsg(MakeUpdateDataMsg(req.con, req.loc, fullBuffer));
				if(req.loc == LOCATION_DECK)
					continue;
				if(req.loc == LOCATION_EXTRA)
				{
					SendToTeam(team, MakeMsg(fullBuffer));
					continue;
				}
				const auto query = DeserializeLocationQueryBuffer(fullBuffer);
				const auto ownerBuffer = SerializeLocationQuery(query, false);
				const auto strippedBuffer = SerializeLocationQuery(query, true);
				auto strippedMsg = MakeMsg(strippedBuffer);
				SendToTeam(team, MakeMsg(ownerBuffer));
				SendToOtherTeams(team, strippedMsg);
				SendToSpectators(SaveToSpectatorCache(s, std::move(strippedMsg)));
			}
		}
	};
	// With 3-4 players the core shows cards to each player with a message of
	// their own: a card that only one player looks at stays hidden from the
	// others, one shown to every opponent is public.
	Msg lastConfirm;
	std::vector<uint8_t> lastViewers;
	auto DistributeConfirmCards = [&](const Msg& msg) -> bool
	{
		constexpr std::size_t VIEWER = 1U;
		constexpr std::size_t FIRST_CARD_CONTROLLER = 10U;
		if(GetMessageType(msg) != MSG_CONFIRM_CARDS)
		{
			lastViewers.clear();
			return false;
		}
		if(GetMessageDistributionType(msg) != MsgDistType::MSG_DIST_TYPE_EVERYONE ||
		   msg.size() <= FIRST_CARD_CONTROLLER || msg[VIEWER] == msg[FIRST_CARD_CONTROLLER])
			return false;
		// In a team against a boss, the cards of the players are public: the
		// boss is their opponent, and an ally may know them too.
		if(hostInfo.IsTeamAgainstBoss() && msg[FIRST_CARD_CONTROLLER] != YGOPro::HostInfo::BOSS_SEAT)
		{
			const bool again = !lastViewers.empty() && lastConfirm.size() == msg.size() &&
				std::equal(msg.begin() + VIEWER + 1U, msg.end(), lastConfirm.begin() + VIEWER + 1U) &&
				std::find(lastViewers.begin(), lastViewers.end(), msg[VIEWER]) == lastViewers.end();
			if(!again)
			{
				lastViewers.clear();
				SendToAll(SaveToSpectatorCache(s, MakeGameMsg(msg)));
			}
			lastConfirm = msg;
			lastViewers.push_back(msg[VIEWER]);
			return true;
		}
		if(lastViewers.empty() || lastConfirm.size() != msg.size() ||
		   !std::equal(msg.begin() + VIEWER + 1U, msg.end(), lastConfirm.begin() + VIEWER + 1U))
			lastViewers.clear();
		lastConfirm = msg;
		lastViewers.push_back(msg[VIEWER]);
		SendToTeam(GetTeamOfSeat(msg[VIEWER]), MakeGameMsg(msg));
		// Eliminated players are not shown anything by the core.
		const auto playing = static_cast<std::size_t>(std::count_if(seatTeams.begin(), seatTeams.end(),
			[&](uint8_t team){return !s.eliminated[team];}));
		if(lastViewers.size() + 1U < playing)
			return true;
		for(const auto seat : seats)
			if(std::find(lastViewers.begin(), lastViewers.end(), seat) == lastViewers.end())
				SendToTeam(GetTeamOfSeat(seat), MakeGameMsg(msg));
		SendToSpectators(SaveToSpectatorCache(s, MakeGameMsg(msg)));
		lastViewers.clear();
		return true;
	};
	auto DistributeMsg = [&](const Msg& msg)
	{
		// The player who can't answer leaves (PostAnalyzeMsg), the duel goes on:
		// clients and replays would stop at this message.
		if(multiplayer && GetMessageType(msg) == MSG_RETRY)
			return;
		s.replay->RecordMsg(msg);
		if(multiplayer && DistributeConfirmCards(msg))
			return;
		switch(GetMessageDistributionType(msg))
		{
		case MsgDistType::MSG_DIST_TYPE_SPECIFIC_TEAM_DUELIST_STRIPPED:
		{
			uint8_t team = GetMessageReceivingTeam(msg);
			const auto sMsg = StripMessageForTeam(team, msg);
			if(auto* client = GetCurrentTeamClient(s, GetTeamOfSeat(team)); client != nullptr)
				client->Send(MakeGameMsg(sMsg));
			break;
		}
		case MsgDistType::MSG_DIST_TYPE_SPECIFIC_TEAM_DUELIST:
		{
			uint8_t team = GetMessageReceivingTeam(msg);
			if(auto* client = GetCurrentTeamClient(s, GetTeamOfSeat(team)); client != nullptr)
				client->Send(MakeGameMsg(msg));
			break;
		}
		case MsgDistType::MSG_DIST_TYPE_SPECIFIC_TEAM:
		{
			uint8_t team = GetMessageReceivingTeam(msg);
			SendToTeam(GetTeamOfSeat(team), MakeGameMsg(msg));
			break;
		}
		case MsgDistType::MSG_DIST_TYPE_EVERYONE_EXCEPT_TEAM_DUELIST:
		{
			uint8_t team = GetMessageReceivingTeam(msg);
			SendToAllExcept(
				GetCurrentTeamClient(s, GetTeamOfSeat(team)),
				SaveToSpectatorCache(s, MakeGameMsg(msg)));
			break;
		}
		case MsgDistType::MSG_DIST_TYPE_EVERYONE_STRIPPED:
		{
			// Each one sees their own cards, spectators nobody's.
			for(const auto seat : seats)
				SendToTeam(GetTeamOfSeat(seat), MakeGameMsg(StripMessageForTeam(seat, msg)));
			SendToSpectators(
				SaveToSpectatorCache(s,
					MakeGameMsg(StripMessageForTeam(UINT8_MAX, msg))));
			break;
		}
		case MsgDistType::MSG_DIST_TYPE_EVERYONE:
		{
			SendToAll(SaveToSpectatorCache(s, MakeGameMsg(msg)));
			break;
		}
		}
	};
	auto PostAnalyzeMsg = [&](const Msg& msg) -> std::optional<DuelFinishReason>
	{
		using Reason = DuelFinishReason::Reason;
		uint8_t msgType = GetMessageType(msg);
		if(msgType == MSG_RETRY)
		{
			LOG_ERROR(I18N::ROOM_DUELING_MSG_RETRY_RECEIVED);
			if(multiplayer)
			{
				s.replay->PopBackResponse();
				if(s.replier == nullptr)
					return CORE_EXC_REASON;
				return RemoveDuelist(s, s.asked, Reason::REASON_WRONG_RESPONSE, s.replier->Name());
			}
			uint8_t winner = 1U - s.replier->Position().first;
			return DuelFinishReason{Reason::REASON_WRONG_RESPONSE, winner};
		}
		if(msgType == MSG_WIN)
		{
			const uint8_t winner = GetTeamOfSeat(msg[1U]); // DRAW if there is none.
			return DuelFinishReason{Reason::REASON_DUEL_WON, winner};
		}
		if(DoesMessageRequireAnswer(msgType))
		{
			SendToAllExcept(s.replier, MakeGameMsg({MSG_WAITING}));
			StartTimer(GetTeamOfSeat(GetMessageReceivingTeam(msg)));
		}
		return std::nullopt;
	};
	auto ProcessSingleMsg = [&](const Msg& msg) -> std::optional<DuelFinishReason>
	{
		if(!PreAnalyzeMsg(msg))
			return std::nullopt;
		ProcessQueryRequests(GetPreDistQueryRequests(msg, seats));
		DistributeMsg(msg);
		ProcessQueryRequests(GetPostDistQueryRequests(msg, seats));
		return PostAnalyzeMsg(msg);
	};
	try
	{
		for(;;)
		{
			Core::IWrapper::DuelStatus status = s.core->Process(s.duelPtr);
			for(const auto& msg : SplitToMsgs(s.core->GetMessages(s.duelPtr)))
				if(auto dfrOpt = ProcessSingleMsg(msg); dfrOpt)
					return dfrOpt;
			if(status != Core::IWrapper::DuelStatus::DUEL_STATUS_CONTINUE)
				break;
		}
	}
	catch(Core::Exception& e)
	{
		LOG_ERROR(I18N::ROOM_DUELING_CORE_EXCEPT_PROCESSING, e.what());
		return CORE_EXC_REASON;
	}
	return std::nullopt;
}

StateVariant Context::Finish(State::Dueling& s, const DuelFinishReason& dfr) noexcept
{
	using Reason = DuelFinishReason::Reason;
	if(dfr.reason != Reason::REASON_CORE_CRASHED)
	{
		// NOTE: if the core crashes here, it'll be handled on next duel
		// creation. Or if the room lifetime ended, it wouldn't matter anyway
		// as the crash frees all the memory for us.
		try
		{
			s.core->DestroyDuel(s.duelPtr);
		}
		catch(Core::Exception& e)
		{
			LOG_INFO(I18N::ROOM_DUELING_CORE_EXCEPT_DESTRUCTOR, e.what());
		}
	}
	for(uint8_t team = 0U; team < s.timeRemaining.size(); team++)
		tagg.Cancel(team);
	auto SendWinMsg = [&](uint8_t reason)
	{
		const std::vector<uint8_t> winMsg =
		{
			MSG_WIN,
			(dfr.winner != DRAW) ? GetSwappedTeam(dfr.winner) : uint8_t(2U),
			reason
		};
		s.replay->RecordMsg(winMsg);
		SendToAll(MakeGameMsg(winMsg));
	};
	auto SendReplay = [&]()
	{
		s.replay->Serialize();
		svc.replayManager.Save(s.replayId, *s.replay);
		if(s.replay->Bytes().size() > YGOPro::STOCMsg::MAX_PAYLOAD_SIZE)
			SendToAll(MakeChat(CHAT_MSG_TYPE_ERROR, I18N::CLIENT_ROOM_REPLAY_TOO_BIG));
		else
			SendToAll(MakeSendReplay(s.replay->Bytes()));
		SendToAll(MakeOpenReplayPrompt());
		SaveBotDuel(s, dfr);
	};
	if(hostInfo.IsMultiplayer())
	{
		if(dfr.reason == Reason::REASON_CORE_CRASHED)
			SendToAll(MakeChat(CHAT_MSG_TYPE_ERROR, I18N::CLIENT_ROOM_CORE_EXCEPT));
		if(dfr.reason != Reason::REASON_DUEL_WON)
			SendWinMsg(WinReason(dfr.reason));
		SendReplay();
		if(duelists.size() == seats.size())
			return State::Rematching{nullptr, {}};
		SendToAll(MakeDuelEnd());
		return State::Closing{};
	}
	if(match != nullptr)
	{
		if(dfr.reason == Reason::REASON_CORE_CRASHED)
			SendToAll(MakeChat(CHAT_MSG_TYPE_ERROR, I18N::CLIENT_ROOM_CORE_EXCEPT));
		if(dfr.reason != Reason::REASON_DUEL_WON)
			SendWinMsg(WinReason(dfr.reason));
		SendReplay();
		return FinishInMatch(s, dfr);
	}
	auto* turnDecider = [&]() -> Client*
	{
		if(dfr.winner != DRAW)
			return duelists[{1U - dfr.winner, 0U}];
		return duelists[{0U, 0U}];
	}();
	switch(dfr.reason)
	{
	case Reason::REASON_DUEL_WON:
	case Reason::REASON_SURRENDERED:
	case Reason::REASON_TIMED_OUT:
	case Reason::REASON_WRONG_RESPONSE:
	{
		// Send corresponding game finishing messages
		if(dfr.reason == Reason::REASON_SURRENDERED)
			SendWinMsg(WIN_REASON_SURRENDERED);
		else if(dfr.reason == Reason::REASON_TIMED_OUT)
			SendWinMsg(WIN_REASON_TIMED_OUT);
		else if(dfr.reason == Reason::REASON_WRONG_RESPONSE)
			SendWinMsg(WIN_REASON_WRONG_RESPONSE);
		SendReplay();
		if(hostInfo.bestOf <= 1) // Single.
			return State::Rematching{turnDecider, {}};
		// Match.
		duelsHad++;
		if(dfr.winner != DRAW)
		{
			wins[dfr.winner] += (s.matchKillReason.has_value()) ? neededWins : 1U;
			if(wins[dfr.winner] >= neededWins)
			{
				SendToAll(MakeDuelEnd());
				return State::Closing{};
			}
		}
		else if(!IsTiebreaking() && duelsHad >= hostInfo.bestOf)
		{
			SendToAll(MakeDuelEnd());
			return State::Closing{};
		}
		return State::Sidedecking{turnDecider, {}};
	}
	case Reason::REASON_CORE_CRASHED:
	{
		SendToAll(MakeChat(CHAT_MSG_TYPE_ERROR, I18N::CLIENT_ROOM_CORE_EXCEPT));
		SendWinMsg(WIN_REASON_INTERNAL_ERROR);
		SendReplay();
		if(hostInfo.bestOf <= 1)
			return State::Rematching{turnDecider, {}};
		return State::Sidedecking{turnDecider, {}};
	}
	case Reason::REASON_CONNECTION_LOST:
	{
		SendWinMsg(WIN_REASON_CONNECTION_LOST);
		[[fallthrough]];
	}
	default:
	{
		SendReplay();
		SendToAll(MakeDuelEnd());
		return State::Closing{};
	}
	}
}

StateVariant Context::FinishInMatch(State::Dueling& s, const DuelFinishReason& dfr) noexcept
{
	using Reason = DuelFinishReason::Reason;
	constexpr int MAX_CRASHES = 2;
	constexpr int EXTRA_DUELS = 2; // Draws that a match can have, more or less.
	const auto winner = dfr.winner != DRAW ? std::optional<uint8_t>(dfr.winner) : std::nullopt;
	match->AddDuel(winner, ReasonName(dfr.reason), s.replayId, s.turnCounter);
	auto End = [&](Match::End end, std::optional<uint8_t> matchWinner) -> StateVariant
	{
		match->Finish(end, matchWinner);
		SendToAll(MakeDuelEnd());
		return State::Closing{};
	};
	if(dfr.reason == Reason::REASON_CONNECTION_LOST)
		return End(Match::End::CONNECTION_LOST, winner);
	if(dfr.reason == Reason::REASON_CORE_CRASHED)
	{
		if(++crashes >= MAX_CRASHES)
			return End(Match::End::CORE_CRASHED, std::nullopt);
		// The same duel again, as it was.
		SendToAll(MakeDuelStart());
		return State::ChoosingTurn{lastTurnChooser};
	}
	duelsHad++;
	if(winner)
		wins[*winner] += s.matchKillReason.has_value() ? neededWins : 1;
	if(winner && wins[*winner] >= neededWins)
		return End(Match::End::DUELS, winner);
	const int maxDuels = hostInfo.bestOf <= 1 ? 1 : hostInfo.bestOf + EXTRA_DUELS;
	if(duelsHad >= maxDuels)
	{
		if(wins[0U] == wins[1U])
			return End(Match::End::DUELS, std::nullopt);
		return End(Match::End::DUELS, static_cast<uint8_t>(wins[1U] > wins[0U]));
	}
	// The loser chooses. After a draw, the same player as before.
	auto* const chooser = winner ? duelists[{static_cast<uint8_t>(1U - *winner), uint8_t(0U)}] : lastTurnChooser;
	return State::Sidedecking{chooser, {}};
}

const YGOPro::STOCMsg& Context::SaveToSpectatorCache(
	State::Dueling& s,
	YGOPro::STOCMsg&& msg) noexcept
{
	s.spectatorCache.emplace_back(msg);
	return s.spectatorCache.back();
}

} // namespace Ignis::Multirole::Room
