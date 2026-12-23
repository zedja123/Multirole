#include "MatchReports.hpp"

#include <algorithm>
#include <fstream>
#include <iterator>
#include <stdexcept>

#include <boost/json/array.hpp>
#include <boost/json/parse.hpp>
#include <boost/json/serialize.hpp>

#include "I18N.hpp"

namespace Ignis::Multirole
{

namespace
{

constexpr const char* EXTENSION = ".json";

} // namespace

// public

MatchReports::MatchReports(const std::filesystem::path& dir) :
	dir(dir)
{
	std::filesystem::create_directories(dir);
	if(!std::filesystem::is_directory(dir))
		throw std::runtime_error(I18N::MATCH_REPORTS_NOT_A_DIR);
	for(const auto& entry : std::filesystem::directory_iterator(dir))
	{
		if(entry.path().extension() != EXTENSION)
			continue;
		std::ifstream f(entry.path(), std::ios_base::binary);
		const std::string text(std::istreambuf_iterator<char>(f), {});
		boost::json::error_code ec;
		auto value = boost::json::parse(text, ec);
		if(!ec && value.is_object())
			results.emplace(entry.path().stem().string(), std::move(value.as_object()));
	}
}

bool MatchReports::IsValidId(std::string_view id) noexcept
{
	constexpr std::size_t MAX_LENGTH = 64U;
	return !id.empty() && id.size() <= MAX_LENGTH &&
		std::all_of(id.begin(), id.end(), [](char c)
		{
			return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') ||
			       (c >= 'A' && c <= 'Z') || c == '-' || c == '_';
		});
}

bool MatchReports::Begin(const std::string& id)
{
	std::scoped_lock lock(mutex);
	return results.count(id) == 0U && playing.insert(id).second;
}

void MatchReports::Finish(const std::string& id, boost::json::object result) noexcept
{
	std::scoped_lock lock(mutex);
	// Written to another file first, so that there is never half a result. If
	// the disk fails, the result is still here while the server runs.
	const auto path = dir / (id + EXTENSION);
	const auto tmp = dir / (id + ".tmp");
	std::ofstream f(tmp, std::ios_base::binary);
	f << boost::json::serialize(result);
	f.close();
	std::error_code ec;
	if(f)
		std::filesystem::rename(tmp, path, ec);
	results.insert_or_assign(id, std::move(result));
	playing.erase(id);
}

bool MatchReports::Confirm(const std::string& id) noexcept
{
	std::scoped_lock lock(mutex);
	if(results.erase(id) == 0U)
		return false;
	std::error_code ec;
	std::filesystem::remove(dir / (id + EXTENSION), ec);
	return true;
}

boost::json::object MatchReports::State() const
{
	std::scoped_lock lock(mutex);
	boost::json::array p;
	for(const auto& id : playing)
		p.emplace_back(id);
	boost::json::array r;
	for(const auto& kv : results)
		r.emplace_back(kv.second);
	return {{"playing", std::move(p)}, {"results", std::move(r)}};
}

} // namespace Ignis::Multirole
