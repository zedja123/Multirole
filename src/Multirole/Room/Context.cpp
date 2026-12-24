#include "Context.hpp"

#include <algorithm> // std::find

#include "DeckCheck.hpp"
#include "Match.hpp"
#include "TimerAggregator.hpp"
#include "../I18N.hpp"
#include "../STOCMsgFactory.hpp"
#include "../Service/DataProvider.hpp"
#include "../Service/LogHandler.hpp"
#include "../YGOPro/Banlist.hpp"
#include "../YGOPro/CardDatabase.hpp"
#include "../YGOPro/Constants.hpp"
#include "../YGOPro/Deck.hpp"

namespace Ignis::Multirole::Room
{

Context::Context(CreateInfo&& info) noexcept
	:
	STOCMsgFactory(info.hostInfo.IsMultiplayer() ? 1 : info.hostInfo.t0Count),
	svc(info.svc),
	tagg(info.tagg),
	match(info.match),
	id(info.id),
	banlist(std::move(info.banlist)),
	hostInfo(info.hostInfo),
	cdb(svc.dataProvider.GetDatabase()),
	neededWins((hostInfo.bestOf / 2) + (hostInfo.bestOf & 1)),
	joinMsg(YGOPro::STOCMsg::JoinGame{hostInfo}),
	isPrivate(info.isPrivate),
	isStarted(false),
	rl(svc.logHandler.MakeRoomLogger(id)),
	scriptLogger(svc.logHandler, hostInfo),
	rng(info.seed)
{
	if(rl)
		rl->Log(I18N::ROOM_LOGGER_ROOM_NOTES, info.notes);
}

Context::~Context() noexcept = default;

const YGOPro::HostInfo& Context::HostInfo() const noexcept
{
	return hostInfo;
}

bool Context::IsStarted() const noexcept
{
	return isStarted;
}

bool Context::IsPrivate() const noexcept
{
	return isPrivate;
}

DuelistsMap Context::GetDuelistsNames() const noexcept
{
	DuelistsMap ret{0U, {}};
	std::shared_lock lock(mDuelists);
	for(const auto& kv : duelists)
	{
		if(ret.usedCount >= ret.pairs.size())
			break; // We can't store the rest of names.
		const auto& strName = kv.second->Name();
		auto& duelist = ret.pairs[ret.usedCount];
		duelist.pos = EncodePosition(kv.first);
		duelist.nameLength = std::min(duelist.name.size(), strName.size());
		std::copy_n(strName.cbegin(), duelist.nameLength, duelist.name.begin());
		duelist.name.back() = '\0'; // NOTE: Let's be extra safe.
		ret.usedCount++;
	}
	return ret;
}

std::optional<Context::FittedDeck> Context::FitDeck(FittedDeck deck, const std::vector<uint32_t>& spares) const noexcept
{
	constexpr std::size_t MOST_REPLACED = 12U;
	auto EraseLast = [](std::vector<uint32_t>& from, uint32_t code) -> std::optional<std::size_t>
	{
		const auto it = std::find(from.rbegin(), from.rend(), code);
		if(it == from.rend())
			return std::nullopt;
		const auto position = static_cast<std::size_t>(from.rend() - it) - 1U;
		from.erase(from.begin() + static_cast<std::ptrdiff_t>(position));
		return position;
	};
	std::size_t replaced = 0U;
	std::size_t own = deck.main.size(); // The spares come after these.
	auto spare = spares.begin();
	for(;;)
	{
		const auto loaded = LoadDeck(deck.main, deck.side, 0U);
		uint32_t culprit = 0U;
		if(CheckDeck(*loaded, &culprit) == nullptr)
			return deck;
		if(culprit == 0U)
			return std::nullopt;
		if(EraseLast(deck.side, culprit))
			continue;
		const auto& extra = loaded->Extra();
		const bool inExtra = std::find(extra.begin(), extra.end(), culprit) != extra.end();
		const auto position = EraseLast(deck.main, culprit);
		if(!position)
			return std::nullopt;
		if(*position < own)
		{
			own--;
			if(!inExtra)
				replaced++;
		}
		if(inExtra)
			continue;
		if(replaced > MOST_REPLACED || spare == spares.end())
			return std::nullopt;
		deck.main.push_back(*spare++);
	}
}

bool Context::HasUsualBanlist() const noexcept
{
	return banlist != nullptr && !IsDomain();
}

// private

bool Context::IsTiebreaking() const noexcept
{
	// FIXME: Actually read hostInfo when client is updated to handle it.
	return true;
}

bool Context::IsRoomTimeOver(const Event::TimerExpired& e) const noexcept
{
	return match != nullptr && e.team == TimerAggregator::ROOM_TIMER &&
		std::chrono::system_clock::now() >= tagg.Expiry(e.team);
}

void Context::ReportConnectionLost(const Client& client) noexcept
{
	if(match != nullptr)
		match->Finish(Match::End::CONNECTION_LOST, static_cast<uint8_t>(1U - client.Position().first));
}

uint8_t Context::GetSwappedTeam(uint8_t team) const noexcept
{
	if(hostInfo.IsMultiplayer())
	{
		const auto it = std::find(seatTeams.begin(), seatTeams.end(), team);
		assert(it != seatTeams.end());
		return seats[static_cast<std::size_t>(it - seatTeams.begin())];
	}
	assert(team <= 1U);
	return isTeam1GoingFirst ^ team;
}

uint8_t Context::GetTeamOfSeat(uint8_t seat) const noexcept
{
	const auto it = std::find(seats.begin(), seats.end(), seat);
	if(it == seats.end())
		return UINT8_MAX;
	if(hostInfo.IsMultiplayer())
		return seatTeams[static_cast<std::size_t>(it - seats.begin())];
	return isTeam1GoingFirst ^ seat;
}

std::array<uint8_t, 2U> Context::GetTeamCounts() const noexcept
{
	std::array<uint8_t, 2U> ret{};
	for(const auto& kv : duelists)
		ret[kv.first.first]++;
	return ret;
}

void Context::SendToTeam(uint8_t team, const YGOPro::STOCMsg& msg) noexcept
{
	for(const auto& kv : duelists)
	{
		if(kv.first.first != team)
			continue;
		kv.second->Send(msg);
	}
}

void Context::SendToOtherTeams(uint8_t team, const YGOPro::STOCMsg& msg) noexcept
{
	for(const auto& kv : duelists)
	{
		if(kv.first.first == team)
			continue;
		kv.second->Send(msg);
	}
}

void Context::SendToSpectators(const YGOPro::STOCMsg& msg) noexcept
{
	for(const auto& c : spectators)
		c->Send(msg);
}

void Context::SendToAll(const YGOPro::STOCMsg& msg) noexcept
{
	for(const auto& kv : duelists)
		kv.second->Send(msg);
	SendToSpectators(msg);
}

void Context::SendToAllExcept(const Client* client, const YGOPro::STOCMsg& msg) noexcept
{
	for(const auto& kv : duelists)
	{
		if(kv.second == client)
			continue;
		kv.second->Send(msg);
	}
	SendToSpectators(msg);
}

void Context::SendPhoto(Client& to, const Client& of) noexcept
{
	if(to.Account() && of.Account() && !of.Account()->photo.empty())
		to.Send(MakePlayerPhoto(of));
}

void Context::SendPhotoToAll(const Client& of) noexcept
{
	for(const auto& kv : duelists)
		SendPhoto(*kv.second, of);
	for(auto* c : spectators)
		SendPhoto(*c, of);
}

void Context::SendDuelistsInfo(Client& client) noexcept
{
	for(const auto& kv : duelists)
	{
		if(kv.second == &client)
			continue; // Skip itself
		client.Send(MakePlayerEnter(*kv.second));
		SendPhoto(client, *kv.second);
		client.Send(MakePlayerChange(*kv.second));
	}
	for(const auto& kv : goneNames)
		client.Send(MakePlayerEnter(kv.first, kv.second));
}

void Context::SetupAsSpectator(Client& client, bool sendJoin) noexcept
{
	if(client.IsBot()) // Someone else took the place, and bots do not watch.
	{
		client.Disconnect();
		return;
	}
	spectators.insert(&client);
	client.SetPosition(Client::POSITION_SPECTATOR);
	if(sendJoin)
		client.Send(joinMsg);
	client.Send(MakeTypeChange(client, false));
	SendDuelistsInfo(client);
}

void Context::MakeAndSendChat(Client& client, std::string_view msg) noexcept
{
	if(auto p = client.Position(); p == Client::POSITION_SPECTATOR)
	{
		SendToAll(MakeChat(client, false, msg));
	}
	else
	{
		SendToTeam(client.Position().first, MakeChat(client, true, msg));
		const auto stocMsg = MakeChat(client, false, msg);
		SendToOtherTeams(client.Position().first, stocMsg);
		SendToSpectators(stocMsg);
	}
	if(!isPrivate && rl)
		rl->Log(I18N::ROOM_LOGGER_CHAT, client.Name(), client.Ip(), msg);
}

std::unique_ptr<YGOPro::Deck> Context::LoadDeck(
	const std::vector<uint32_t>& main,
	const std::vector<uint32_t>& side,
	uint32_t master) const noexcept
{
	const uint64_t DUEL_EXTRA_DECK_RITUAL = 0x800000000ULL;
	const uint64_t duelFlags = YGOPro::HostInfo::OrDuelFlags(hostInfo.duelFlagsHigh, hostInfo.duelFlagsLow);
	
	auto IsExtraDeckCardType = [&](uint32_t type) constexpr -> bool
	{
		if((type & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ)) != 0U)
			return true;
		// NOTE: Link Spells exist.
		if(((type & TYPE_LINK) != 0U) && ((type & TYPE_MONSTER) != 0U))
			return true;
		// In Rush, Ritual Monsters are placed in the Extra Deck
		if ((type & TYPE_RITUAL) != 0U && (type & TYPE_MONSTER) != 0U && (duelFlags & DUEL_EXTRA_DECK_RITUAL) != 0U)
			return true;

		return false;
	};
	YGOPro::CodeVector m;
	YGOPro::CodeVector e;
	YGOPro::CodeVector s;
	uint32_t err = 0U;
	for(const auto code : main)
	{
		const auto& data = cdb->DataFromCode(code);
		if(data.code == 0U)
		{
			err = code;
			continue;
		}
		if((data.type & TYPE_TOKEN) != 0U)
			continue;
		if(IsExtraDeckCardType(data.type))
			e.push_back(code);
		else
			m.push_back(code);
	}
	for(const auto code : side)
	{
		const auto& data = cdb->DataFromCode(code);
		if(data.code == 0U)
		{
			err = code;
			continue;
		}
		if((data.type & TYPE_TOKEN) != 0U)
			continue;
		s.push_back(code);
	}
	return std::make_unique<YGOPro::Deck>(
		std::move(m),
		std::move(e),
		std::move(s),
		err,
		master);
}

bool Context::IsDomain() const noexcept
{
	return banlist != nullptr && banlist->IsDomain();
}

std::unique_ptr<YGOPro::STOCMsg> Context::CheckDeck(const YGOPro::Deck& deck, uint32_t* culprit) const noexcept
{
	using namespace Error;
	using namespace YGOPro;
	// Handy shortcuts.
	auto Blame = [culprit](uint32_t code)
	{
		if(culprit != nullptr)
			*culprit = code;
	};
	auto MakeErrorPtr = [&Blame](DeckOrCard type, uint32_t value)
	{
		Blame(value);
		return std::make_unique<STOCMsg>(MakeDeckError(type, value));
	};
	auto MakeErrorLimitsPtr = [](DeckOrCard type, std::size_t got, const auto& lim)
	{
		return std::make_unique<STOCMsg>(
			MakeDeckError(type, got, lim.min, lim.max));
	};
	auto MakeFailurePtr = [](const DeckCheck::Failure& f)
	{
		return std::make_unique<STOCMsg>(MakeDeckError(f.type, f.code));
	};
	// Domain format: the Deck Master is checked first, even when the deck
	// content is not checked, as it is added to the duel as is.
	if(IsDomain())
	{
		const bool checkContent = hostInfo.dontCheckDeckContent == 0U;
		if(const auto f = DeckCheck::CheckDeckMaster(deck, *banlist, *cdb, checkContent); f)
			return MakeFailurePtr(*f);
	}
	// Check if the deck had any error while loading.
	if(const auto error = deck.Error(); error != 0U)
		return MakeErrorPtr(CARD_UNKNOWN, error);
	// Check if the deck obeys the size limits.
	auto const& limits = hostInfo.limits;
	auto OutOfBound = [](const auto& lim, const CodeVector& vector, std::size_t toIgnore = 0) -> auto
	{
		std::pair<std::size_t, bool> p{vector.size() - toIgnore, false};
		return (p.second = p.first < lim.min || p.first > lim.max), p;
	};
	// Get the total amount of skill cards in the main deck as they should not
	// be counted for the total main deck size.
	// NOTE: We need the card count of the unaliased card to have the same
	// behaviour as legends. For skills its unimportant as they aren't currently
	// aliased but for legend handling it is.
	const auto skillsCount = [&mainDeck=deck.Main(), this]()
	{
		std::size_t count = 0;
		for(const auto code : mainDeck)
			count += (cdb->DataFromCode(code).type & TYPE_SKILL) != 0;
		return count;
	}();
	if(const auto p = OutOfBound(limits.main, deck.Main(), skillsCount); p.second)
		return MakeErrorLimitsPtr(DECK_BAD_MAIN_COUNT, p.first, limits.main);
	if(const auto p = OutOfBound(limits.extra, deck.Extra()); p.second)
		return MakeErrorLimitsPtr(DECK_BAD_EXTRA_COUNT, p.first, limits.extra);
	if(const auto p = OutOfBound(limits.side, deck.Side()); p.second)
		return MakeErrorLimitsPtr(DECK_BAD_SIDE_COUNT, p.first, limits.side);

	// If only the deck sizes have to be checked, stop here.
	if(hostInfo.dontCheckDeckContent != 0U)
		return nullptr;

	// Domain format: singleton and domain rules instead of the usual ones.
	if(IsDomain())
	{
		if(const auto f = DeckCheck::CheckContent(deck, *banlist, *cdb, hostInfo.forb, hostInfo.allowed); f)
			return MakeFailurePtr(*f);
		return nullptr;
	}

	// Check if the deck had any error while loading.
	if(const auto error = deck.Error(); error != 0U)
		return MakeErrorPtr(CARD_UNKNOWN, error);
	// Check that there is no more than 1 skill on the deck.
	if(skillsCount > 1)
		return MakeErrorPtr(DECK_TOO_MANY_SKILLS, 0);
	// Check that there is only 1 Legend amongst both Main and Extra deck. We
	// use unaliased card codes to accomplish this as aliased codes could be
	// wrongly counted for Legend count, when they are not Legend.
	{
		uint32_t currentLegends = 0;
		auto CheckLegends = [&](const auto& deckPile) -> std::unique_ptr<YGOPro::STOCMsg>
		{
			for(const auto code : deckPile)
			{
				const auto cardScope = cdb->ExtraFromCode(code).scope;
				if((cardScope & SCOPE_LEGEND) == 0)
					continue;
				const auto cardType = cdb->DataFromCode(code).type & (TYPE_MONSTER | TYPE_SPELL | TYPE_TRAP);
				if((cardType & currentLegends) != 0)
					return MakeErrorPtr(DECK_TOO_MANY_LEGENDS, 0);
				currentLegends |= cardType;
			}
			return nullptr;
		};
		if(auto error = CheckLegends(deck.Main()); error)
			return error;
		if(auto error = CheckLegends(deck.Extra()); error)
			return error;
	}
	// Check per-code properties.
	// un-aliased map that will be updated a bit later...
	auto aliased = deck.GetCodeMap();
	// Make copy of "un-aliased" card codes.
	const auto codes = [&aliased]()
	{
		std::set<uint32_t> ret;
		for(const auto& kv : aliased)
			ret.insert(kv.first);
		return ret;
	}();
	// Check for forbidden types before aliasing.
	for(const auto [code, count] : aliased)
	{
		if(cdb->DataFromCode(code).type & hostInfo.forb)
		{
			auto error = MakeErrorPtr(CARD_FORBIDDEN_TYPE, 0);
			Blame(code);
			return error;
		}
	}
	// Save alias mapping while updating map to only store aliased counts.
	const auto aliases = [&]()
	{
		std::map<uint32_t, uint32_t> ret;
		for(auto it = aliased.begin(), last = aliased.end(); it != last;)
		{
			uint32_t code = it->first;
			if(uint32_t alias = cdb->DataFromCode(code).alias; alias != 0U)
			{
				ret[code] = alias;
				aliased[alias] = aliased[alias] + it->second;
				it = aliased.erase(it);
			}
			else
			{
				++it;
			}
		}
		return ret;
	}();
	// Fetch actual count of particular card even if aliased.
	auto GetTotalCount = [&aliased, &aliases](uint32_t code) -> std::size_t
	{
		if(auto search = aliases.find(code); search != aliases.end())
			return aliased[search->second];
		return aliased[code];
	};
	// Custom predicates...
	//	true if card code and its count is banlisted.
	auto CheckBanlist = [&](uint32_t code, std::size_t count, const Banlist& bl) -> bool
	{
		auto IsInArtworkRange = [code](uint32_t alias)
		{
			constexpr uint32_t ID_MAX_DISTANCE_HALF = 10U;
			if(alias == 0)
				return false;
			return (alias - code < ID_MAX_DISTANCE_HALF) ||
			       (code - alias < ID_MAX_DISTANCE_HALF);
		};
		const auto& d = bl.Dict();
		const auto eit = d.end();
		auto it = d.find(code);
		if(it == eit)
			if(auto search = aliases.find(code); search != aliases.end())
				if(!bl.IsWhitelist() || IsInArtworkRange(search->second))
					it = d.find(search->second);
		return ((it != eit) && static_cast<int32_t>(count) > it->second) ||
		       ((it == eit) && bl.IsWhitelist());
	};

	for(const auto code : codes)
	{
		const uint32_t totalCount = GetTotalCount(code);
		if(totalCount > 3U)
			return MakeErrorPtr(CARD_MORE_THAN_3, code);
		const auto& ced = cdb->ExtraFromCode(code);
		if(const auto error = DeckCheck::ScopeError(ced.scope, hostInfo.allowed); error)
			return MakeErrorPtr(*error, code);
		if(match != nullptr && !match->AllowsPrerelease() && (ced.scope & SCOPE_PRERELEASE) != 0U)
			return MakeErrorPtr(CARD_UNOFFICIAL, code);
		if((banlist != nullptr) && CheckBanlist(code, totalCount, *banlist))
			return MakeErrorPtr(CARD_BANLISTED, code);
	}
	// Genesys format: no Link or Pendulum Monsters, and the points of the
	// Main, Extra and Side Deck combined must not exceed the list's cap.
	if(banlist != nullptr && banlist->IsGenesys())
	{
		for(const auto code : codes)
		{
			const auto type = cdb->DataFromCode(code).type;
			if((type & TYPE_MONSTER) != 0U && (type & (TYPE_LINK | TYPE_PENDULUM)) != 0U)
			{
				auto error = MakeErrorPtr(CARD_FORBIDDEN_TYPE, 0);
				Blame(code);
				return error;
			}
		}
		const auto& points = banlist->Points();
		auto PointsOf = [&](uint32_t code) -> uint32_t
		{
			if(auto it = points.find(code); it != points.end())
				return it->second;
			// Points follow alternate artworks only, not "always treated as"
			// cards, which are different cards with their own point value.
			const uint32_t alias = cdb->DataFromCode(code).alias;
			if(alias == 0U)
				return 0U;
			constexpr uint32_t ID_MAX_DISTANCE_HALF = 10U;
			const bool inArtworkRange = (alias - code < ID_MAX_DISTANCE_HALF) ||
			                            (code - alias < ID_MAX_DISTANCE_HALF);
			if(!inArtworkRange)
				return 0U;
			if(auto it = points.find(alias); it != points.end())
				return it->second;
			return 0U;
		};
		std::size_t total = 0U;
		for(const auto* pile : {&deck.Main(), &deck.Extra(), &deck.Side()})
			for(const auto code : *pile)
				total += PointsOf(code);
		if(total > banlist->GenesysCap())
		{
			Blame(*std::max_element(codes.begin(), codes.end(),
				[&PointsOf](uint32_t a, uint32_t b){return PointsOf(a) < PointsOf(b);}));
			return std::make_unique<STOCMsg>(MakeDeckError(
				GENESYS_POINTS, total, 0U, banlist->GenesysCap()));
		}
	}
	return nullptr;
}

} // namespace Ignis::Multirole::Room
