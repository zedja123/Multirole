#ifndef ROOM_STATE_HPP
#define ROOM_STATE_HPP
#include <array>
#include <chrono>
#include <deque>
#include <optional>
#include <set>
#include <variant>

#include <boost/json/object.hpp>

#include "../YGOPro/Replay.hpp"
#include "../YGOPro/STOCMsg.hpp"

namespace Ignis::Multirole
{

namespace Core
{

class IWrapper;

} // namespace Core

namespace Room
{

class Client;

namespace State
{

struct ChoosingTurn
{
	Client* turnChooser;
};

struct Closing
{};

struct Dueling
{
	std::shared_ptr<Core::IWrapper> core;
	void* duelPtr;
	uint64_t replayId;
	uint32_t turnCounter;
	std::unique_ptr<YGOPro::Replay> replay;
	std::array<uint8_t, 2U> currentPos;
	std::array<uint8_t, 5U> retryCount;
	std::vector<uint8_t> lastHint;
	std::vector<uint8_t> lastRequest;
	Client* replier;
	std::optional<uint32_t> matchKillReason;
	std::deque<YGOPro::STOCMsg> spectatorCache;
	std::array<std::chrono::milliseconds, 5U> timeRemaining;
	// Domain with 3-4 players: who already lost, surrendered or left, and the
	// team the core is waiting for (UINT8_MAX: none).
	std::array<bool, 5U> out;
	// Players the core took out of the duel. One who left counts as out before that.
	std::array<bool, 5U> eliminated;
	uint8_t asked;
	// What is kept with the replay if someone is a bot, see docs/bots.md.
	boost::json::object botDuel;
};

struct Rematching
{
	Client* turnChooser;
	std::set<Client*> answered;
};

struct RockPaperScissor
{
	std::array<uint8_t, 2U> choices;
};

struct Sidedecking
{
	Client* turnChooser;
	std::set<Client*> sidedecked;
};

struct Waiting
{
	Client* host;
};

} // namespace State

using StateVariant = std::variant<
	State::ChoosingTurn,     // 0
	State::Closing,          // 1
	State::Dueling,          // 2
	State::Rematching,       // 3
	State::RockPaperScissor, // 4
	State::Sidedecking,      // 5
	State::Waiting>;         // 6

using StateOpt = std::optional<StateVariant>;

} // namespace Room

} // namespace Ignis::Multirole

#endif // ROOM_STATE_HPP
