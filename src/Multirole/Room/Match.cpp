#include "Match.hpp"

#include <chrono>

#include <boost/json/object.hpp>
#include <boost/json/value_from.hpp>

#include "../MatchReports.hpp"
#include "../YGOPro/Deck.hpp"

namespace Ignis::Multirole::Room
{

namespace
{

constexpr const char* EndName(Match::End end) noexcept
{
	switch(end)
	{
	case Match::End::DUELS: return "duels";
	case Match::End::CONNECTION_LOST: return "connection_lost";
	case Match::End::SIDE_DECK_TIMEOUT: return "side_deck_timeout";
	case Match::End::NOT_READY: return "not_ready";
	case Match::End::CORE_CRASHED: return "core_crashed";
	default: return "server_stopped";
	}
}

boost::json::value WinnerValue(std::optional<uint8_t> winner)
{
	if(winner)
		return *winner;
	return nullptr;
}

} // namespace

Match::Match(MatchReports& reports, CreateInfo&& info) noexcept :
	reports(reports),
	info(std::move(info))
{}

Match::~Match() noexcept
{
	Finish(End::SERVER_STOPPED);
}

const std::string& Match::Name(uint8_t seat) const noexcept
{
	return info.players[seat].name;
}

bool Match::AllowsPrerelease() const noexcept
{
	return info.prerelease;
}

std::optional<uint8_t> Match::TakeSeat(std::string_view ticket) noexcept
{
	std::scoped_lock lock(mTaken);
	for(uint8_t seat = 0U; seat < PLAYERS; seat++)
	{
		if(info.players[seat].ticket != ticket || taken[seat])
			continue;
		taken[seat] = true;
		return seat;
	}
	return std::nullopt;
}

void Match::LeaveSeat(uint8_t seat) noexcept
{
	std::scoped_lock lock(mTaken);
	taken[seat] = false;
}

void Match::AddDeck(const YGOPro::Deck& deck) noexcept
{
	decks.push_back(boost::json::object
	{
		{"main", boost::json::value_from(deck.Main())},
		{"extra", boost::json::value_from(deck.Extra())},
		{"side", boost::json::value_from(deck.Side())},
		{"master", deck.Master()},
	});
}

void Match::AddDuel(std::optional<uint8_t> winner, std::string_view reason, uint64_t replayId, uint32_t turns) noexcept
{
	duels.push_back(boost::json::object
	{
		{"winner", WinnerValue(winner)},
		{"reason", reason},
		{"replay", replayId},
		{"turns", turns},
	});
}

void Match::Finish(End end, std::optional<uint8_t> winner, std::array<bool, PLAYERS> absent) noexcept
{
	if(finished)
		return;
	finished = true;
	using namespace std::chrono;
	reports.Finish(info.id,
	{
		{"id", info.id},
		{"end", EndName(end)},
		{"counts", end <= End::SIDE_DECK_TIMEOUT},
		{"winner", WinnerValue(winner)},
		{"absent", boost::json::array{absent[0U], absent[1U]}},
		{"decks", std::move(decks)},
		{"duels", std::move(duels)},
		{"time", duration_cast<seconds>(system_clock::now().time_since_epoch()).count()},
	});
}

} // namespace Ignis::Multirole::Room
