#include "../Context.hpp"

#include "../Match.hpp"
#include "../TimerAggregator.hpp"

namespace Ignis::Multirole::Room
{

StateOpt Context::operator()(State::Closing& /*unused*/) noexcept
{
	if(match != nullptr)
	{
		// Does nothing if the result is already known.
		match->Finish(Match::End::SERVER_STOPPED);
		tagg.Cancel(TimerAggregator::ROOM_TIMER);
	}
	{
		std::scoped_lock lock(mDuelists);
		for(const auto& kv : duelists)
			kv.second->Disconnect();
		duelists.clear();
	}
	for(const auto& c : spectators)
		c->Disconnect();
	spectators.clear();
	return std::nullopt;
}

StateOpt Context::operator()(State::Closing& /*unused*/, const Event::Join& e) noexcept
{
	e.client.Disconnect();
	return std::nullopt;
}

} // namespace Ignis::Multirole::Room
