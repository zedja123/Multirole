#ifndef ENDPOINT_PASS_HPP
#define ENDPOINT_PASS_HPP
#include <optional>
#include <string>
#include <string_view>

namespace Ignis::Multirole::Endpoint
{

// Who a player is, as the accounts service says. See docs/matches.md.
struct Pass
{
	std::string name;
	std::string photo; // Key of the photo in the service, can be empty.
};

// Reads a pass signed with the key. Gives nothing if it is not valid or it is
// over.
std::optional<Pass> ReadPass(std::string_view key, std::string_view text) noexcept;

} // namespace Ignis::Multirole::Endpoint

#endif // ENDPOINT_PASS_HPP
