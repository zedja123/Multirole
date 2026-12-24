#ifndef ROOM_CONTEXT_HPP
#define ROOM_CONTEXT_HPP
#include <map>
#include <optional>
#include <set>
#include <shared_mutex>

#include "DuelistData.hpp"
#include "Event.hpp"
#include "ScriptLogger.hpp"
#include "State.hpp"
#include "../Service.hpp"
#include "../STOCMsgFactory.hpp"
#include "../RNG/Xoshiro256.hpp"
#include "../YGOPro/CoreUtils.hpp"

namespace YGOPro
{

class Banlist;
using BanlistPtr = std::shared_ptr<Banlist>;
class CardDatabase;

} // namespace YGOPro

namespace Ignis::Multirole
{

class RoomLogger;

namespace Room
{

class Match;
class TimerAggregator;

class Context : public STOCMsgFactory
{
public:
	// Data passed on the ctor.
	struct CreateInfo
	{
		Service& svc;
		TimerAggregator& tagg;
		uint32_t id;
		RNG::Xoshiro256StarStar::StateType seed;
		YGOPro::BanlistPtr banlist;
		YGOPro::HostInfo hostInfo;
		bool isPrivate;
		const std::string& notes;
		Match* match; // nullptr if it is not one.
	};

	struct DuelFinishReason
	{
		enum class Reason : uint8_t
		{
			REASON_DUEL_WON,
			REASON_SURRENDERED,
			REASON_TIMED_OUT,
			REASON_WRONG_RESPONSE,
			REASON_CONNECTION_LOST,
			REASON_CORE_CRASHED,
		} reason;
		static constexpr uint8_t DRAW = UINT8_MAX;
		uint8_t winner; // Team, or DRAW
	};

	Context(CreateInfo&& info) noexcept;
	~Context() noexcept;

	const YGOPro::HostInfo& HostInfo() const noexcept;
	bool IsStarted() const noexcept;
	bool IsPrivate() const noexcept;
	DuelistsMap GetDuelistsNames() const noexcept;

	struct FittedDeck
	{
		std::vector<uint32_t> main;
		std::vector<uint32_t> side;
	};

	// Takes out the cards that this room does not allow. For those of the Main
	// Deck, spares take their place, in order. Nothing if the deck would be
	// another one after that. Only reads what never changes, so any thread
	// can call it.
	std::optional<FittedDeck> FitDeck(FittedDeck deck, const std::vector<uint32_t>& spares) const noexcept;

	// Whether there is a banlist, and not that of the Domain format.
	bool HasUsualBanlist() const noexcept;

	/*** STATE AND EVENT HANDLERS ***/
	// State/ChoosingTurn.cpp
	StateOpt operator()(State::ChoosingTurn& s) noexcept;
	StateOpt operator()(State::ChoosingTurn& s, const Event::ChooseTurn& e) noexcept;
	StateOpt operator()(State::ChoosingTurn&, const Event::ConnectionLost& e) noexcept;
	StateOpt operator()(State::ChoosingTurn&, const Event::Join& e) noexcept;
	StateOpt operator()(State::ChoosingTurn& s, const Event::TimerExpired& e) noexcept;
	// State/Closing.cpp
	StateOpt operator()(State::Closing&) noexcept;
	StateOpt operator()(State::Closing&, const Event::Join& e) noexcept;
	// State/Dueling.cpp
	StateOpt operator()(State::Dueling& s) noexcept;
	StateOpt operator()(State::Dueling& s, const Event::ConnectionLost& e) noexcept;
	StateOpt operator()(State::Dueling& s, const Event::Join& e) noexcept;
	StateOpt operator()(State::Dueling& s, const Event::Response& e) noexcept;
	StateOpt operator()(State::Dueling& s, const Event::Surrender& e) noexcept;
	StateOpt operator()(State::Dueling& s, const Event::TimerExpired& e) noexcept;
	// State/Rematching.cpp
	StateOpt operator()(State::Rematching&) noexcept;
	StateOpt operator()(State::Rematching&, const Event::ConnectionLost& e) noexcept;
	StateOpt operator()(State::Rematching& s, const Event::Rematch& e) noexcept;
	StateOpt operator()(State::Rematching&, const Event::Join& e) noexcept;
	// State/RockPaperScissor.cpp
	StateOpt operator()(State::RockPaperScissor&) noexcept;
	StateOpt operator()(State::RockPaperScissor& s, const Event::ChooseRPS& e) noexcept;
	StateOpt operator()(State::RockPaperScissor&, const Event::ConnectionLost& e) noexcept;
	StateOpt operator()(State::RockPaperScissor&, const Event::Join& e) noexcept;
	StateOpt operator()(State::RockPaperScissor& s, const Event::TimerExpired& e) noexcept;
	// State/Sidedecking.cpp
	StateOpt operator()(State::Sidedecking&) noexcept;
	StateOpt operator()(State::Sidedecking&, const Event::ConnectionLost& e) noexcept;
	StateOpt operator()(State::Sidedecking& s, const Event::UpdateDeck& e) noexcept;
	StateOpt operator()(State::Sidedecking&, const Event::Join& e) noexcept;
	StateOpt operator()(State::Sidedecking& s, const Event::TimerExpired& e) noexcept;
	// State/Waiting.cpp
	StateOpt operator()(State::Waiting&, const Event::Close&) noexcept;
	StateOpt operator()(State::Waiting& s, const Event::ConnectionLost& e) noexcept;
	StateOpt operator()(State::Waiting& s, const Event::Join& e) noexcept;
	StateOpt operator()(State::Waiting& s, const Event::ToDuelist& e) noexcept;
	StateOpt operator()(State::Waiting& s, const Event::ToObserver& e) noexcept;
	StateOpt operator()(State::Waiting&, const Event::Ready& e) noexcept;
	StateOpt operator()(State::Waiting& s, const Event::TryKick& e) noexcept;
	StateOpt operator()(State::Waiting& s, const Event::TryStart& e) noexcept;
	StateOpt operator()(State::Waiting&, const Event::TimerExpired& e) noexcept;
	StateOpt operator()(State::Waiting&, const Event::UpdateDeck& e) noexcept;

	// Chat handling is the same for all states.
	template<typename State>
	inline StateOpt operator()(State&, const Event::Chat& e) noexcept
	{
		MakeAndSendChat(e.client, e.msg);
		return std::nullopt;
	}

	// Ignore rest of state entries.
	template<typename S>
	inline StateOpt operator()(S&) noexcept
	{
		return std::nullopt;
	}

	// Ignore rest of state and event combinations.
	template<typename S, typename E>
	inline StateOpt operator()(S&, E&) noexcept
	{
		return std::nullopt;
	}
private:
	// Creation options and resources.
	Service& svc;
	TimerAggregator& tagg;
	Match* const match;
	const uint32_t id;
	const YGOPro::BanlistPtr banlist;
	const YGOPro::HostInfo hostInfo;
	const std::shared_ptr<YGOPro::CardDatabase> cdb;
	const int32_t neededWins;
	const YGOPro::STOCMsg joinMsg;
	const bool isPrivate;
	bool isStarted;
	std::unique_ptr<RoomLogger> rl;
	ScriptLogger scriptLogger;
	RNG::Xoshiro256StarStar rng;

	// Client management variables.
	std::map<Client::PosType, Client*> duelists;
	mutable std::shared_mutex mDuelists;
	std::set<Client*> spectators;

	// Additional data used by room states.
	int duelsHad{};
	uint8_t isTeam1GoingFirst{};
	std::array<int32_t, 2U> wins{};
	// Players of the core in turn order. With 3-4 players, seatTeams has the
	// room position (team) of each one, drawn at random before every duel.
	YGOPro::CoreUtils::Seats seats{0U, 1U};
	std::vector<uint8_t> seatTeams;
	// Domain with 3-4 players: names of those who disconnected mid-duel.
	std::map<Client::PosType, std::string> goneNames;
	// In a match: until when both have to be ready, how many duels the core
	// did not finish, and who chose the turn last.
	std::optional<std::chrono::system_clock::time_point> readyLimit;
	int crashes{};
	Client* lastTurnChooser{};

	// Get if tiebreaker mode is enabled (match last until there is a winner).
	bool IsTiebreaking() const noexcept;

	// Get correctly swapped teams based on team1 going first or not. With 3-4
	// players: the core's number for the player of that team.
	uint8_t GetSwappedTeam(uint8_t team) const noexcept;

	// The other way around: which team is a player of the core. Returns
	// UINT8_MAX if there is no such player.
	uint8_t GetTeamOfSeat(uint8_t seat) const noexcept;

	// Get the number of duelists on each team.
	std::array<uint8_t, 2U> GetTeamCounts() const noexcept;

	// Utilities to send a message to multiple clients.
	void SendToTeam(uint8_t team, const YGOPro::STOCMsg& msg) noexcept;
	void SendToOtherTeams(uint8_t team, const YGOPro::STOCMsg& msg) noexcept;
	void SendToSpectators(const YGOPro::STOCMsg& msg) noexcept;
	void SendToAll(const YGOPro::STOCMsg& msg) noexcept;
	void SendToAllExcept(const Client* client, const YGOPro::STOCMsg& msg) noexcept;

	// Between players who are signed in.
	void SendPhoto(Client& to, const Client& of) noexcept;
	void SendPhotoToAll(const Client& of) noexcept;

	// Creates the PlayerEnter and TypeChange messages for each duelist
	// and sends that information to the given client.
	void SendDuelistsInfo(Client& client) noexcept;

	// Adds given client to the spectators set, sends the join message as
	// well as duelists information.
	void SetupAsSpectator(Client& client, bool sendJoin = true) noexcept;

	// Creates and sends to all a chat message from a client.
	void MakeAndSendChat(Client& client, std::string_view msg) noexcept;

	// Creates a YGOPro::Deck from the given vectors, making sure
	// that the deck is only composed of non-zero card codes, also,
	// sets its internal error to whatever was the lastest unknown card.
	// The Domain Deck Master (0 if none) is stored as is, CheckDeck
	// validates it.
	std::unique_ptr<YGOPro::Deck> LoadDeck(
		const std::vector<uint32_t>& main,
		const std::vector<uint32_t>& side,
		uint32_t master) const noexcept;

	// Whether the room plays the Domain format (MASQPro), which follows the
	// banlist only (see Endpoint/RoomHosting.cpp).
	bool IsDomain() const noexcept;

	// Check if a given deck is valid on the current room options.
	std::unique_ptr<YGOPro::STOCMsg> CheckDeck(const YGOPro::Deck& deck, uint32_t* culprit = nullptr) const noexcept;

	// Whether the time that a match gave its players really is over: the event
	// may have been on its way while the time was set again.
	bool IsRoomTimeOver(const Event::TimerExpired& e) const noexcept;

	// In a match, someone left: the other one wins.
	void ReportConnectionLost(const Client& client) noexcept;

	/*** STATE SPECIFIC FUNCTIONS ***/
	// State/ChoosingTurn.cpp
	StateVariant StartDuel(bool team1GoesFirst) noexcept;
	// Whether one of the duelists is a boss (MASQPro), see docs/bots.md.
	bool HasBoss() const noexcept;
	// The player goes first, without rock, paper, scissors.
	StateVariant StartBossDuel() noexcept;
	// State/Dueling.cpp
	State::Dueling MakeDueling(const std::array<uint8_t, 2U>& currentPos) const;
	// Keeps the duel for later study if a bot is in it, see docs/bots.md.
	void StartBotDuel(State::Dueling& s, int64_t time) const;
	void SaveBotDuel(State::Dueling& s, const DuelFinishReason& dfr) const noexcept;
	// Domain with 3-4 players: draws the seats and who goes first.
	StateVariant StartMultiplayerDuel();
	// Returns nullptr if there is no such client (anymore).
	Client* GetCurrentTeamClient(State::Dueling& s, uint8_t team) noexcept;
	// Domain with 3-4 players: takes someone out of the duel, the others go on.
	std::optional<DuelFinishReason> RemoveDuelist(
		State::Dueling& s,
		uint8_t team,
		DuelFinishReason::Reason reason,
		std::string_view name) noexcept;
	std::optional<DuelFinishReason> Process(State::Dueling& s) noexcept;
	StateVariant Finish(State::Dueling& s, const DuelFinishReason& dfr) noexcept;
	StateVariant FinishInMatch(State::Dueling& s, const DuelFinishReason& dfr) noexcept;
	static const YGOPro::STOCMsg& SaveToSpectatorCache(
		State::Dueling& s,
		YGOPro::STOCMsg&& msg) noexcept;
	// State/RockPaperScissor.cpp
	void SendRPS() noexcept;
	StateVariant ResolveRPS(const State::RockPaperScissor& s) noexcept;
	// State/Waiting.cpp
	void JoinMatch(Client& client) noexcept;
	void WaitForMatchPlayers() noexcept;
	bool TryEmplaceDuelist(Client& client, Client::PosType hint = {}) noexcept;
};

} // namespace Room

} // namespace Ignis::Multirole

#endif // ROOM_CONTEXT_HPP
