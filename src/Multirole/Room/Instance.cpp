#include "Instance.hpp"

#include <algorithm>

#include "../YGOPro/Constants.hpp"

namespace Ignis::Multirole::Room
{

Instance::Instance(CreateInfo& info) noexcept
	:
	strand(info.ioCtx),
	tagg(*this),
	notes(std::move(info.notes)),
	pass(std::move(info.pass)),
	match(std::move(info.match)),
	hostAccount(std::move(info.hostAccount)),
	ctx({
		info.svc,
		tagg,
		info.id,
		info.seed,
		std::move(info.banlist),
		info.hostInfo,
		!pass.empty(),
		notes,
		match.get()}),
	state(State::Waiting{nullptr})
{}

bool Instance::IsPrivate() const noexcept
{
	return ctx.IsPrivate();
}

bool Instance::Started() const noexcept
{
	return ctx.IsStarted();
}

Match* Instance::GetMatch() const noexcept
{
	return match.get();
}

bool Instance::IsHost(std::string_view account) const noexcept
{
	return !hostAccount.empty() && hostAccount == account;
}

bool Instance::SuitsBots() const noexcept
{
	const auto& hi = HostInfo();
	return match == nullptr && !hi.IsMultiplayer() && hi.t0Count == 1 && hi.t1Count == 1 &&
		hi.extraRules == 0U && (hi.duelFlagsLow & (DUEL_RELAY | DUEL_3_COLUMNS_FIELD)) == 0U;
}

bool Instance::HasPlaceForBot() const noexcept
{
	if(Started())
		return false;
	const auto names = DuelistNames();
	const auto& hi = HostInfo();
	if(!hi.IsTeamAgainstBoss())
		return names.usedCount < 2U;
	return std::none_of(names.pairs.begin(), names.pairs.begin() + names.usedCount,
		[&](const auto& d){ return d.pos == hi.t0Count - 1; });
}

bool Instance::SuitsBoss() const noexcept
{
	constexpr uint32_t DUEL_MODE_MR5 = 0x2E800U;
	const auto& hi = HostInfo();
	if(hi.IsTeamAgainstBoss())
		return true; // See FixRoomOptions.
	return SuitsBots() && ctx.HasUsualBanlist() && hi.duelFlagsLow == DUEL_MODE_MR5 &&
		hi.allowed <= YGOPro::ALLOWED_CARDS_OCG_TCG && hi.dontCheckDeckContent == 0U &&
		hi.startingLP == 8000U && hi.startingDrawCount == 5U && hi.drawCountPerTurn == 1U;
}

std::optional<Context::FittedDeck> Instance::FitDeck(Context::FittedDeck deck, const std::vector<uint32_t>& spares) const noexcept
{
	return ctx.FitDeck(std::move(deck), spares);
}

void Instance::InviteBot(BotInfo bot, std::string ticket) noexcept
{
	std::scoped_lock lock(mBotInvite);
	botInvite.emplace(std::move(ticket), std::move(bot));
}

std::optional<Instance::BotInfo> Instance::TakeBotInvite(std::string_view ticket) noexcept
{
	std::scoped_lock lock(mBotInvite);
	if(!botInvite || botInvite->first != ticket || Started())
		return std::nullopt;
	auto bot = std::move(botInvite->second);
	botInvite.reset();
	return bot;
}

void Instance::Hold(std::chrono::seconds time) noexcept
{
	tagg.ExpiresAfter(TimerAggregator::ROOM_TIMER, time);
}

const std::string& Instance::Notes() const noexcept
{
	return notes;
}

const YGOPro::HostInfo& Instance::HostInfo() const noexcept
{
	return ctx.HostInfo();
}

DuelistsMap Instance::DuelistNames() const noexcept
{
	return ctx.GetDuelistsNames();
}

bool Instance::CheckPassword(std::string_view str) const noexcept
{
	return !IsPrivate() || pass == str;
}

bool Instance::CheckKicked(std::string_view ip) const noexcept
{
	std::scoped_lock lock(mKicked);
	return kicked.count(ip.data()) > 0U;
}

bool Instance::TryClose() noexcept
{
	if(Started())
		return false;
	auto self(shared_from_this());
	boost::asio::post(strand,
	[this, self]()
	{
		Dispatch(Event::Close{});
	});
	return true;
}

void Instance::AddKicked(std::string_view ip) noexcept
{
	std::scoped_lock lock(mKicked);
	kicked.insert(ip.data());
}

boost::asio::io_context::strand& Instance::Strand() noexcept
{
	return strand;
}

void Instance::Dispatch(const EventVariant& e) noexcept
{
	std::scoped_lock lock(mState);
	for(StateOpt newState = std::visit(ctx, state, e); newState;)
	{
		state = std::move(*newState);
		newState = std::visit(ctx, state);
	}
}

} // namespace Ignis::Multirole::Room
