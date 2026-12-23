#ifndef MATCHREPORTS_HPP
#define MATCHREPORTS_HPP
#include <filesystem>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <string_view>

#include <boost/json/object.hpp>

namespace Ignis::Multirole
{

// Results of the matches that the match service asked for (MASQPro). Each one
// is kept in a file until the service confirms that it has it, so that a
// restart of either side loses nothing.
class MatchReports final
{
public:
	MatchReports(const std::filesystem::path& dir);

	// Only letters, digits, '-' and '_', as ids are also file names.
	static bool IsValidId(std::string_view id) noexcept;

	// Registers a match as being played. Returns false if the id was used.
	bool Begin(const std::string& id);

	// Stores the result of a match, which stops being played.
	void Finish(const std::string& id, boost::json::object result) noexcept;

	// Forgets a result. Returns false if there is no such result.
	bool Confirm(const std::string& id) noexcept;

	// Matches being played and results that were not confirmed yet. A match
	// that is in neither was lost, and will never have a result.
	boost::json::object State() const;
private:
	const std::filesystem::path dir;
	std::set<std::string> playing;
	std::map<std::string, boost::json::object> results;
	mutable std::mutex mutex;
};

} // namespace Ignis::Multirole

#endif // MATCHREPORTS_HPP
