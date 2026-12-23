#ifndef ROOM_MATCH_HPP
#define ROOM_MATCH_HPP
#include <array>
#include <chrono>
#include <cstdint>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>

#include <boost/json/array.hpp>

namespace YGOPro
{

class Deck;

} // namespace YGOPro

namespace Ignis::Multirole
{

class MatchReports;

namespace Room
{

// A match between two given players that the match service asked for (MASQPro):
// each one enters with their own ticket, the room has no host nor spectators,
// starts by itself and reports how the match ended.
class Match final
{
public:
	static constexpr std::size_t PLAYERS = 2U;

	// Time that players have for each thing.
	static constexpr std::chrono::seconds READY_TIME{180}; // Choosing a deck, once both are in.
	static constexpr std::chrono::seconds RETURN_TIME{60}; // Coming back before the start.
	static constexpr std::chrono::seconds CHOICE_TIME{30}; // Rock-paper-scissors, and who starts.
	static constexpr std::chrono::seconds SIDE_DECK_TIME{185};

	struct Player
	{
		std::string name;
		std::string ticket;
	};

	struct CreateInfo
	{
		std::string id;
		std::array<Player, PLAYERS> players;
		bool prerelease; // Whether pre-release cards can be used.
	};

	enum class End : uint8_t
	{
		// These have a winner, or are a draw.
		DUELS,
		CONNECTION_LOST,
		SIDE_DECK_TIMEOUT,
		// These do not count.
		NOT_READY,
		CORE_CRASHED,
		SERVER_STOPPED,
	};

	// The match must have been registered in the reports before.
	Match(MatchReports& reports, CreateInfo&& info) noexcept;
	~Match() noexcept;
	Match(const Match&) = delete;
	Match& operator=(const Match&) = delete;

	const std::string& Name(uint8_t seat) const noexcept;
	bool AllowsPrerelease() const noexcept;

	// Gives the seat of a ticket, unless it is wrong or someone is using it.
	std::optional<uint8_t> TakeSeat(std::string_view ticket) noexcept;
	// The player left before the match started, their ticket works again.
	void LeaveSeat(uint8_t seat) noexcept;

	void AddDeck(const YGOPro::Deck& deck) noexcept;
	void AddDuel(std::optional<uint8_t> winner, std::string_view reason, uint64_t replayId, uint32_t turns) noexcept;

	// Reports the result. Only the first call does something. Absent tells who
	// did not join or was not ready.
	void Finish(End end, std::optional<uint8_t> winner = std::nullopt, std::array<bool, PLAYERS> absent = {}) noexcept;
private:
	MatchReports& reports;
	const CreateInfo info;
	std::array<bool, PLAYERS> taken{};
	std::mutex mTaken;
	boost::json::array decks;
	boost::json::array duels;
	bool finished{};
};

} // namespace Room

} // namespace Ignis::Multirole

#endif // ROOM_MATCH_HPP
