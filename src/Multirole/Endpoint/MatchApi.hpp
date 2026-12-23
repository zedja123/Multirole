#ifndef ENDPOINT_MATCHAPI_HPP
#define ENDPOINT_MATCHAPI_HPP
#include <string>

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
	boost::asio::ip::tcp::acceptor acceptor;

	void DoAccept();

	// Creates the room of a match. Throws if the request is not valid.
	boost::json::object CreateMatch(const boost::json::object& request);
};

} // namespace Endpoint

} // namespace Ignis::Multirole

#endif // ENDPOINT_MATCHAPI_HPP
