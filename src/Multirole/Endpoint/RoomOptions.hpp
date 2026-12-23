#ifndef ENDPOINT_ROOMOPTIONS_HPP
#define ENDPOINT_ROOMOPTIONS_HPP

namespace YGOPro
{

class Banlist;
struct HostInfo;

} // namespace YGOPro

namespace Ignis::Multirole
{

struct Service;

namespace Endpoint
{

// Fixes the options of a new room back into values that make sense, and applies
// the rules of the formats of MASQPro. Returns false if the room is for 3 or 4
// players and this server does not have the scripts for it.
bool FixRoomOptions(YGOPro::HostInfo& hi, const YGOPro::Banlist* banlist, const Service& svc) noexcept;

} // namespace Endpoint

} // namespace Ignis::Multirole

#endif // ENDPOINT_ROOMOPTIONS_HPP
