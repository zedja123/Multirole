#include "BanlistProvider.hpp"

#include <algorithm>
#include <fstream>
#include <iterator>
#include <mutex>
#include <set>
#include <sstream>

#include "LogHandler.hpp"
#define LOG_INFO(...) lh.Log(ServiceType::BANLIST_PROVIDER, Level::INFO, __VA_ARGS__)
#define LOG_ERROR(...) lh.Log(ServiceType::BANLIST_PROVIDER, Level::ERROR, __VA_ARGS__)
#include "../I18N.hpp"
#define YGOPRO_BANLIST_PARSER_IMPLEMENTATION
#include "../YGOPro/BanlistParser.hpp"

namespace Ignis::Multirole
{

Service::BanlistProvider::BanlistProvider(Service::LogHandler& lh, std::string_view fnRegexStr) :
	lh(lh),
	fnRegex(fnRegexStr.data())
{}

YGOPro::BanlistPtr Service::BanlistProvider::GetBanlistByHash(YGOPro::BanlistHash hash) const noexcept
{
	std::shared_lock lock(mBanlists);
	if(auto search = banlists.find(hash); search != banlists.end())
		return search->second;
	return nullptr;
}

std::pair<YGOPro::BanlistHash, YGOPro::BanlistPtr> Service::BanlistProvider::GetBanlistByName(const std::string& name) const noexcept
{
	std::shared_lock lock(mBanlists);
	auto best = names.find(name);
	if(best == names.end())
	{
		auto Words = [](const std::string& text)
		{
			std::istringstream ss(text);
			return std::set<std::string>(std::istream_iterator<std::string>(ss), {});
		};
		const auto wanted = Words(name);
		if(wanted.empty())
			return {0U, nullptr};
		// The title with the fewest other words, not counting dates and
		// versions, and the newest of them.
		auto OtherWords = [&](const std::string& title)
		{
			const auto words = Words(title);
			return std::count_if(words.begin(), words.end(), [&](const std::string& word)
			{
				return wanted.count(word) == 0U && (word.front() < '0' || word.front() > '9');
			});
		};
		auto Better = [&](const auto& a, const auto& b)
		{
			const auto oa = OtherWords(a.first);
			const auto ob = OtherWords(b.first);
			return oa != ob ? oa < ob : a.first > b.first;
		};
		for(auto it = names.begin(); it != names.end(); ++it)
		{
			const auto words = Words(it->first);
			if(std::includes(words.begin(), words.end(), wanted.begin(), wanted.end()) &&
			   (best == names.end() || Better(*it, *best)))
				best = it;
		}
		if(best == names.end())
			return {0U, nullptr};
	}
	return {best->second, banlists.at(best->second)};
}

void Service::BanlistProvider::OnAdd(const std::filesystem::path& path, const PathVector& fileList)
{
	LoadBanlists(path, fileList);
}

void Service::BanlistProvider::OnDiff(const std::filesystem::path& path, const GitDiff& diff)
{
	LoadBanlists(path, diff.added);
}

// private

void Service::BanlistProvider::LoadBanlists(const std::filesystem::path& path, const PathVector& fileList) noexcept
{
	YGOPro::BanlistMap tmp;
	YGOPro::BanlistNames tmpNames;
	for(const auto& fn : fileList)
	{
		if(!std::regex_match(fn.string(), fnRegex))
			continue;
		auto fullPath = (path / fn).lexically_normal();
		LOG_INFO(I18N::BANLIST_PROVIDER_LOADING_ONE, fullPath.string());
		try
		{
			std::ifstream f(fullPath);
			YGOPro::ParseForBanlists(f, tmp, &tmpNames);
		}
		catch(const std::exception& e)
		{
			LOG_ERROR(I18N::BANLIST_PROVIDER_COULD_NOT_LOAD_ONE, e.what());
		}
	}
	std::scoped_lock lock(mBanlists);
	// Delete banlists that have the same hash (`merge` does not replace them)
	for(const auto& kv : tmp)
		banlists.erase(kv.first);
	banlists.merge(tmp);
	for(auto& kv : tmpNames)
		names.insert_or_assign(kv.first, kv.second);
}

} // namespace Ignis::Multirole
