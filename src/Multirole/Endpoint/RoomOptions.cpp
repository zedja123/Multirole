#include "RoomOptions.hpp"

#include <algorithm>

#include "../Service/ScriptProvider.hpp"
#include "../YGOPro/Banlist.hpp"
#include "../YGOPro/MsgCommon.hpp"

namespace Ignis::Multirole::Endpoint
{

bool FixRoomOptions(YGOPro::HostInfo& hi, const YGOPro::Banlist* banlist, const Service& svc) noexcept
{
	// Fix some of the options back into expected values in case of
	// exceptions.
	if(banlist == nullptr)
		hi.banlistHash = 0U;
	const bool multiplayer = hi.IsMultiplayer();
	const auto players = std::clamp(hi.t0Count, 3, hi.IsTeamAgainstBoss() ? 5 : 4);
	const bool team = hi.IsTeamAgainstBoss() && banlist != nullptr &&
		!banlist->IsDomain() && !banlist->IsGenesys();
	hi.t0Count = std::clamp(hi.t0Count, 1, 3);
	hi.t1Count = std::clamp(hi.t1Count, 1, 3);
	hi.bestOf = std::max(hi.bestOf, 1);
	// Cap limits due to resource contrains.
	auto FixLimit = [](auto& lim)
	{
		// Maximum limit is arbitrarily limited due to packet size.
		lim.max = std::min(lim.max, uint16_t{999});
		// Minimum limit should never be greater than max.
		lim.min = std::min(lim.min, lim.max);
	};
	FixLimit(hi.limits.main);
	FixLimit(hi.limits.extra);
	FixLimit(hi.limits.side);
	// Domain (MASQPro): official cards only.
	if(banlist != nullptr && banlist->IsDomain())
		hi.allowed = YGOPro::OfficialCardsOnly(hi.allowed);
	// Genesys rule (MASQPro): original field layout without Pendulum
	// Zones or Extra Monster Zones, and no Link or Pendulum Monsters,
	// whatever rule the host picked. The TCG and the OCG have a Genesys of
	// their own, each with points for its own cards only.
	if(banlist != nullptr && banlist->IsGenesys())
	{
		constexpr uint32_t DUEL_PZONE = 0x800;
		constexpr uint32_t DUEL_SEPARATE_PZONE = 0x1000;
		constexpr uint32_t DUEL_EMZONE = 0x2000;
		constexpr int32_t TYPE_PENDULUM = 0x1000000;
		constexpr int32_t TYPE_LINK = 0x4000000;
		hi.duelFlagsLow &= ~(DUEL_PZONE | DUEL_SEPARATE_PZONE | DUEL_EMZONE);
		hi.forb |= TYPE_PENDULUM | TYPE_LINK;
		hi.allowed = banlist->IsGenesysOcg() ?
			YGOPro::ALLOWED_CARDS_OCG_ONLY : YGOPro::ALLOWED_CARDS_TCG_ONLY;
	}
	// Domain format (MASQPro) follows the banlist only: a Domain list
	// forces the Domain rule (Master Rule 5 with the Deck Master Zone,
	// 1 vs 1, its deck sizes, no extra rules), any other list or no
	// list clears it.
	{
		constexpr uint64_t DUEL_MODE_MR5 = 0x2E800U;
		constexpr uint64_t DUEL_TCG_SEGOC_NONPUBLIC = 0x100000000U;
		constexpr uint64_t DUEL_DOMAIN = 0x2000000000U;
		constexpr uint64_t DUEL_MODE_DOMAIN = DUEL_MODE_MR5 | DUEL_DOMAIN;
		constexpr int32_t DUEL_MODE_DOMAIN_FORB = 0;
		constexpr auto High = [](uint64_t flags) constexpr
		{
			return static_cast<uint32_t>(flags >> 32U);
		};
		if(banlist != nullptr && banlist->IsDomain())
		{
			// Only the TCG chain building option is kept.
			const uint32_t tcg = hi.duelFlagsHigh & High(DUEL_TCG_SEGOC_NONPUBLIC);
			hi.duelFlagsLow = static_cast<uint32_t>(DUEL_MODE_DOMAIN);
			hi.duelFlagsHigh = High(DUEL_MODE_DOMAIN) | tcg;
			hi.forb = DUEL_MODE_DOMAIN_FORB;
			hi.t0Count = 1;
			hi.t1Count = 1;
			hi.extraRules = 0U;
			hi.limits.main = {60U, 60U};
			hi.limits.extra = {0U, 15U};
			hi.limits.side = {0U, 0U};
			// 3-4 players, every one for themselves: single duels.
			if(multiplayer)
			{
				const auto HasScript = [&](std::string_view name)
				{
					return svc.scriptProvider.ScriptFromFilePath(name) != nullptr;
				};
				if(!HasScript("seats.lua") || !HasScript("seat_rules.lua"))
					return false;
				hi.duelFlagsHigh |= High(YGOPro::HostInfo::DUEL_MULTIPLAYER);
				hi.t0Count = players;
				hi.t1Count = 0;
				hi.bestOf = 1;
			}
		}
		else
		{
			hi.duelFlagsHigh &= ~High(DUEL_DOMAIN | YGOPro::HostInfo::DUEL_MULTIPLAYER | YGOPro::HostInfo::DUEL_BOSS);
			if(multiplayer)
				hi.t0Count = hi.t1Count = 1;
		}
	}
	// 2 to 4 players against a boss: the rules that suit a boss, whatever the
	// host picked, with any other banlist.
	if(team)
	{
		if(svc.scriptProvider.ScriptFromFilePath("seats.lua") == nullptr)
			return false;
		constexpr uint64_t FLAGS = YGOPro::HostInfo::DUEL_MULTIPLAYER | YGOPro::HostInfo::DUEL_BOSS;
		constexpr uint32_t DUEL_MODE_MR5 = 0x2E800U;
		hi.duelFlagsHigh |= static_cast<uint32_t>(FLAGS >> 32U);
		hi.duelFlagsLow = DUEL_MODE_MR5;
		hi.allowed = std::min<uint8_t>(YGOPro::OfficialCardsOnly(hi.allowed),
			YGOPro::ALLOWED_CARDS_OCG_TCG);
		hi.dontCheckDeckContent = 0U;
		hi.extraRules = 0U;
		hi.startingLP = 8000U;
		hi.startingDrawCount = 5U;
		hi.drawCountPerTurn = 1U;
		hi.t0Count = players;
		hi.t1Count = 0;
		hi.bestOf = 1;
	}
	// Remove Relay flag if its 1v1.
	constexpr uint32_t DUEL_RELAY = 0x80;
	bool isRelay = (hi.duelFlagsLow & DUEL_RELAY) != 0U;
	if(isRelay && hi.t0Count == 1U && hi.t1Count == 1U)
	{
		isRelay = false;
		hi.duelFlagsLow &= ~DUEL_RELAY;
	}
	// Deduce LP if its set to 0.
	if(hi.startingLP == 0U)
	{
		if((hi.t0Count == 1U && hi.t1Count == 1U) || isRelay || hi.IsMultiplayer())
		{
			hi.startingLP = 8000U;
		}
		else // Tag mode.
		{
			hi.startingLP = std::max(hi.t0Count, hi.t1Count) * 8000U;
		}
	}
	// Add flag that client should be setting.
	// NOLINTNEXTLINE: DUEL_PSEUDO_SHUFFLE
	hi.duelFlagsLow |= (!hi.dontShuffleDeck) ? 0x0 : 0x10;
	return true;
}

} // namespace Ignis::Multirole::Endpoint
