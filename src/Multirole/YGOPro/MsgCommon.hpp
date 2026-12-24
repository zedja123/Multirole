#ifndef MSGCOMMON_HPP
#define MSGCOMMON_HPP
#include <cstdint>

namespace YGOPro
{

enum AllowedCards
{
	ALLOWED_CARDS_OCG_ONLY,
	ALLOWED_CARDS_TCG_ONLY,
	ALLOWED_CARDS_OCG_TCG,
	ALLOWED_CARDS_WITH_PRERELEASE,
	ALLOWED_CARDS_ANY,
	// MASQPro additions. Values are sent by the client and must stay in sync
	// with DuelAllowedCards in MASQPro's gframe/deck_manager.h.
	ALLOWED_CARDS_OCG_CUSTOM,
	ALLOWED_CARDS_TCG_CUSTOM,
	ALLOWED_CARDS_OCG_TCG_CUSTOM,
	ALLOWED_CARDS_PRERELEASE_CUSTOM,
};

// Domain (MASQPro) is played with official cards only: returns the same
// setting without custom or other unofficial cards.
constexpr uint8_t OfficialCardsOnly(uint8_t allowed) noexcept
{
	switch(allowed)
	{
	case ALLOWED_CARDS_OCG_ONLY:
	case ALLOWED_CARDS_OCG_CUSTOM:
		return ALLOWED_CARDS_OCG_ONLY;
	case ALLOWED_CARDS_TCG_ONLY:
	case ALLOWED_CARDS_TCG_CUSTOM:
		return ALLOWED_CARDS_TCG_ONLY;
	case ALLOWED_CARDS_OCG_TCG:
	case ALLOWED_CARDS_OCG_TCG_CUSTOM:
		return ALLOWED_CARDS_OCG_TCG;
	default:
		return ALLOWED_CARDS_WITH_PRERELEASE;
	}
}

enum ExtraRule
{
	EXTRA_RULE_SEALED_DUEL         = 0x1,
	EXTRA_RULE_BOOSTER_DUEL        = 0x2,
	EXTRA_RULE_DESTINY_DRAW        = 0x4,
	EXTRA_RULE_CONCENTRATION_DUEL  = 0x8,
	EXTRA_RULE_BOSS_DUEL           = 0x10,
	EXTRA_RULE_BATTLE_CITY         = 0x20,
	EXTRA_RULE_DUELIST_KINGDOM     = 0x40,
	EXTRA_RULE_DIMENSION_DUEL      = 0x80,
	EXTRA_RULE_TURBO_DUEL          = 0x100,
	EXTRA_RULE_RULE_OF_THE_DAY     = 0x200,
	EXTRA_RULE_COMMAND_DUEL        = 0x400,
	EXTRA_RULE_DECK_MASTER         = 0x800,
	EXTRA_RULE_ACTION_DUEL         = 0x1000,
};

struct ClientVersion
{
	struct
	{
		uint8_t major;
		uint8_t minor;
	} client, core;
};

struct DeckLimits
{
	struct Boundary
	{
		uint16_t min, max;
	}main, extra, side;
};

struct HostInfo
{
	uint32_t banlistHash;
	uint8_t allowed; // OCG/TCG, etc
	uint8_t mode; // NOTE: UNUSED
	uint8_t duelRule; // NOTE: UNUSED
	uint8_t dontCheckDeckContent;
	uint8_t dontShuffleDeck;
	uint32_t startingLP;
	uint8_t startingDrawCount;
	uint8_t drawCountPerTurn;
	uint16_t timeLimitInSeconds;
	uint32_t duelFlagsHigh; // OR'd with duelFlagsLow
	uint32_t handshake;
	ClientVersion version;
	int32_t t0Count;
	int32_t t1Count;
	int32_t bestOf;
	uint32_t duelFlagsLow; // OR'd with duelFlagsHigh
	int32_t forb; // Forbidden types
	uint16_t extraRules; // Double deck, Speed duel, etc
	DeckLimits limits;

	// Domain with 3-4 players (MASQPro): every player for themselves. t0Count
	// is the number of players, t1Count is 0, and the position of a player in
	// the room goes from 0 to 3 (to 4 against a boss).
	static constexpr uint64_t DUEL_MULTIPLAYER = 0x4000000000U;

	// With DUEL_MULTIPLAYER: a team of 2 to 4 players against a boss, who is
	// in the last position of the room and in the second seat (BOSS_SEAT).
	static constexpr uint64_t DUEL_BOSS = 0x8000000000U;
	static constexpr uint8_t BOSS_SEAT = 1U;

	constexpr bool IsMultiplayer() const noexcept
	{
		return (OrDuelFlags(duelFlagsHigh, duelFlagsLow) & DUEL_MULTIPLAYER) != 0U;
	}

	constexpr bool IsTeamAgainstBoss() const noexcept
	{
		constexpr uint64_t FLAGS = DUEL_MULTIPLAYER | DUEL_BOSS;
		return (OrDuelFlags(duelFlagsHigh, duelFlagsLow) & FLAGS) == FLAGS;
	}

	static constexpr uint64_t OrDuelFlags(uint32_t high, uint32_t low) noexcept
	{
		return low | (static_cast<uint64_t>(high) << 32U);
	}
};

} // namespace YGOPro

#endif // MSGCOMMON_HPP
