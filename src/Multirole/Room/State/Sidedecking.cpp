#include "../Context.hpp"

#include <algorithm> // std::max

#include "../Match.hpp"
#include "../TimerAggregator.hpp"
#include "../../I18N.hpp"
#include "../../YGOPro/CardDatabase.hpp"
#include "../../YGOPro/Constants.hpp"

namespace Ignis::Multirole::Room
{

StateOpt Context::operator()(State::Sidedecking& /*unused*/) noexcept
{
	const auto msg = MakeAskSidedeck();
	SendToTeam(0U, msg);
	SendToTeam(1U, msg);
	SendToSpectators(MakeSidedeckWait());
	if(match != nullptr)
	{
		SendToAll(MakeChat(CHAT_MSG_TYPE_INFO, I18N::CLIENT_MATCH_SIDE_DECK_TIME));
		tagg.ExpiresAfter(TimerAggregator::ROOM_TIMER, Match::SIDE_DECK_TIME);
	}
	return std::nullopt;
}

StateOpt Context::operator()(State::Sidedecking& s, const Event::TimerExpired& e) noexcept
{
	if(!IsRoomTimeOver(e))
		return std::nullopt;
	std::array<bool, 2U> done{};
	for(const auto& kv : duelists)
		done[kv.first.first] = s.sidedecked.count(kv.second) != 0U;
	// Whoever is late loses. If both are, the duels already played count.
	std::optional<uint8_t> winner;
	if(done[0U] != done[1U])
		winner = done[1U];
	else if(wins[0U] != wins[1U])
		winner = wins[1U] > wins[0U];
	match->Finish(Match::End::SIDE_DECK_TIMEOUT, winner);
	SendToAll(MakeDuelStart());
	SendToAll(MakeChat(CHAT_MSG_TYPE_INFO, I18N::CLIENT_MATCH_SIDE_DECK_TIMEOUT));
	if(winner)
		SendToAll(MakeGameMsg({MSG_WIN, GetSwappedTeam(*winner), WIN_REASON_TIMED_OUT}));
	SendToAll(MakeDuelEnd());
	return State::Closing{};
}

StateOpt Context::operator()(State::Sidedecking& /*unused*/, const Event::ConnectionLost& e) noexcept
{
	const auto p = e.client.Position();
	if(p == Client::POSITION_SPECTATOR)
	{
		spectators.erase(&e.client);
		return std::nullopt;
	}
	SendToAll(MakeDuelStart());
	uint8_t winner = 1U - GetSwappedTeam(p.first);
	ReportConnectionLost(e.client);
	SendToAll(MakeGameMsg({MSG_WIN, winner, WIN_REASON_CONNECTION_LOST}));
	SendToAll(MakeDuelEnd());
	return State::Closing{};
}

StateOpt Context::operator()(State::Sidedecking& /*unused*/, const Event::Join& e) noexcept
{
	SetupAsSpectator(e.client);
	e.client.Send(MakeDuelStart());
	e.client.Send(MakeSidedeckWait());
	return std::nullopt;
}

StateOpt Context::operator()(State::Sidedecking& s, const Event::UpdateDeck& e) noexcept
{
	if(e.client.Position() == Client::POSITION_SPECTATOR)
		return std::nullopt;
	if(s.sidedecked.count(&e.client) == 0U)
	{
		auto CountSkills = [this](const auto& map)
		{
			std::size_t count = 0;
			for(const auto code : map)
				count += (cdb->DataFromCode(code).type & TYPE_SKILL) != 0;
			return count;
		};
		auto CountLegends = [this](const auto& deck)
		{
			std::size_t monsterCount = 0;
			std::size_t spellCount = 0;
			std::size_t trapCount = 0;
			auto Count = [&](const auto& main_or_extra) {
				for(const auto code : main_or_extra) {
					if((cdb->ExtraFromCode(code).scope & SCOPE_LEGEND) == 0)
						continue;
					const auto cardType = cdb->DataFromCode(code).type;
					monsterCount += (cardType & TYPE_MONSTER) != 0;
					spellCount += (cardType & TYPE_SPELL) != 0;
					trapCount += (cardType & TYPE_TRAP) != 0;
				}
			};
			Count(deck->Main());
			Count(deck->Extra());
			return std::tuple{ monsterCount, spellCount, trapCount };
		};
		auto SidedeckingError = [&]()
		{
			e.client.Send(MakeSideError());
			return std::nullopt;
		};
		// NOTE: Assuming client original deck is always valid here.
		const auto* ogDeck = e.client.OriginalDeck();
		auto sideDeck = LoadDeck(e.main, e.side, e.master);
		const auto [oldMonsterLegends, oldSpellLegends, oldTrapLegends] = CountLegends(ogDeck);
		const auto [newMonsterLegends, newSpellLegends, newTrapLegends] = CountLegends(sideDeck);
		// Ideally the check should be only newSkills/Legends > 1, but a player
		// might host with "don't check deck" and have more than 1 skill/LEGEND.
		// This check ensures that the sided deck will always be valid in such
		// case and prevent softlocking.
		if(newMonsterLegends > std::max<std::size_t>(oldMonsterLegends, 1U))
			return SidedeckingError();
		if(newSpellLegends > std::max<std::size_t>(oldSpellLegends, 1U))
			return SidedeckingError();
		if(newTrapLegends > std::max<std::size_t>(oldTrapLegends, 1U))
			return SidedeckingError();
		const auto oldSkills = CountSkills(ogDeck->Main());
		const auto newSkills = CountSkills(sideDeck->Main());
		if(newSkills > std::max<std::size_t>(oldSkills, 1U))
			return SidedeckingError();
		// A full side deck is considered valid in respect to the
		// original full deck if:
		//	the number of cards in each deck is equal to the original's
		//	both contain the same cards, with the same number of copies
		if((ogDeck->Main().size() - oldSkills) != (sideDeck->Main().size() - newSkills))
			return SidedeckingError();
		if(ogDeck->Extra().size() != sideDeck->Extra().size())
			return SidedeckingError();
		if(ogDeck->GetCodeMap() != sideDeck->GetCodeMap())
			return SidedeckingError();
		// Domain format: the Deck Master cannot be changed between duels, and
		// it must be sent again with the sided deck.
		if(IsDomain() && sideDeck->Master() != ogDeck->Master())
			return SidedeckingError();
		e.client.SetCurrentDeck(std::move(sideDeck));
		s.sidedecked.insert(&e.client);
		e.client.Send(MakeDuelStart());
		if(s.sidedecked.size() == duelists.size())
		{
			SendToSpectators(MakeDuelStart());
			if(HasBoss())
				return StartBossDuel();
			return State::ChoosingTurn{s.turnChooser};
		}
	}
	return std::nullopt;
}

} // namespace Ignis::Multirole::Room
