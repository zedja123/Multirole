#include "../Context.hpp"

#include <algorithm>

#include "../Match.hpp"
#include "../TimerAggregator.hpp"
#include "../../YGOPro/Constants.hpp"

namespace Ignis::Multirole::Room
{

StateOpt Context::operator()(State::ChoosingTurn& s) noexcept
{
	s.turnChooser->Send(MakeAskIfGoingFirst());
	lastTurnChooser = s.turnChooser;
	if(match != nullptr)
		tagg.ExpiresAfter(TimerAggregator::ROOM_TIMER, Match::CHOICE_TIME);
	return std::nullopt;
}

StateOpt Context::operator()(State::ChoosingTurn& s, const Event::ChooseTurn& e) noexcept
{
	if(s.turnChooser != &e.client)
		return std::nullopt;
	return StartDuel(
		(e.client.Position().first == 0U && !e.goingFirst) ||
		(e.client.Position().first == 1U && e.goingFirst));
}

StateOpt Context::operator()(State::ChoosingTurn& /*unused*/, const Event::TimerExpired& e) noexcept
{
	if(!IsRoomTimeOver(e))
		return std::nullopt;
	return StartDuel((rng() & 1U) != 0U);
}

StateVariant Context::StartDuel(bool team1GoesFirst) noexcept
{
	if(match != nullptr)
		tagg.Cancel(TimerAggregator::ROOM_TIMER);
	isTeam1GoingFirst = static_cast<uint8_t>(team1GoesFirst);
	auto DecidePlayerOrder = [&]() -> decltype(State::Dueling::currentPos)
	{
		if((hostInfo.duelFlagsLow & DUEL_RELAY) == 0U)
		{
			const auto teamCount = GetTeamCounts();
			const auto it1gf = static_cast<bool>(isTeam1GoingFirst);
			return
			{
				static_cast<uint8_t>(it1gf ? teamCount[0U] - 1U : 0U),
				static_cast<uint8_t>(it1gf ? 0U : teamCount[1U] - 1U)
			};
		}
		return {uint8_t(0U), uint8_t(0U)};
	};
	return MakeDueling(DecidePlayerOrder());
}

bool Context::HasBoss() const noexcept
{
	return std::any_of(duelists.begin(), duelists.end(), [](const auto& kv){ return kv.second->IsBoss(); });
}

StateVariant Context::StartBossDuel() noexcept
{
	const auto it = duelists.find({uint8_t(0U), uint8_t(0U)});
	lastTurnChooser = duelists.begin()->second;
	return StartDuel(it != duelists.end() && it->second->IsBoss());
}

StateOpt Context::operator()(State::ChoosingTurn& /*unused*/, const Event::ConnectionLost& e) noexcept
{
	const auto p = e.client.Position();
	if(p == Client::POSITION_SPECTATOR)
	{
		spectators.erase(&e.client);
		return std::nullopt;
	}
	uint8_t winner = 1U - GetSwappedTeam(p.first);
	ReportConnectionLost(e.client);
	SendToAll(MakeGameMsg({MSG_WIN, winner, WIN_REASON_CONNECTION_LOST}));
	SendToAll(MakeDuelEnd());
	return State::Closing{};
}

StateOpt Context::operator()(State::ChoosingTurn& /*unused*/, const Event::Join& e) noexcept
{
	SetupAsSpectator(e.client);
	e.client.Send(MakeDuelStart());
	return std::nullopt;
}

} // namespace Ignis::Multirole::Room
