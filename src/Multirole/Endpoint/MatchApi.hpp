#ifndef ENDPOINT_MATCHAPI_HPP
#define ENDPOINT_MATCHAPI_HPP
#include <atomic>
#include <string>
#include <string_view>

#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/json/object.hpp>

#include "../Service.hpp"

namespace Ignis::Multirole
{

class Lobby;
class MatchReports;

namespace Endpoint
{

// HTTP endpoint for the match service (MASQPro), see docs/matches.md. It must
// not be reachable from the internet.
class MatchApi final
{
public:
	MatchApi(
		boost::asio::io_context& ioCtx,
		Service& svc,
		Lobby& lobby,
		MatchReports& reports,
		const std::string& address,
		unsigned short port,
		std::string key);
	void Stop() noexcept;
private:
	class Connection;
	friend class Connection;

	boost::asio::io_context& ioCtx;
	Service& svc;
	Lobby& lobby;
	MatchReports& reports;
	const std::string authorization; // Expected value of the header.
	const std::string boot; // Different each time that the server starts.
	std::atomic_bool stopping;
	boost::asio::ip::tcp::acceptor acceptor; // Has a strand of its own.

	void DoAccept();

	// Creates the room of a match. Throws if the request is not valid.
	boost::json::object CreateMatch(const boost::json::object& request);

	// Bots in the rooms of players, see docs/bots.md. The path is what comes
	// after /v1/rooms/.
	boost::json::object HandleRoom(std::string_view path, const boost::json::object& request);
};

} // namespace Endpoint

} // namespace Ignis::Multirole

#endif // ENDPOINT_MATCHAPI_HPP
