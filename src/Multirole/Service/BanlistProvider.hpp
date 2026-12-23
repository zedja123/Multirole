#ifndef SERVICE_BANLISTPROVIDER_HPP
#define SERVICE_BANLISTPROVIDER_HPP
#include "../Service.hpp"

#include <regex>
#include <shared_mutex>

#include "../IGitRepoObserver.hpp"
#include "../YGOPro/BanlistParser.hpp"

namespace Ignis::Multirole
{

class Service::BanlistProvider final : public IGitRepoObserver
{
public:
	BanlistProvider(Service::LogHandler& lh, std::string_view fnRegexStr);

	YGOPro::BanlistPtr GetBanlistByHash(YGOPro::BanlistHash hash) const noexcept;

	// The list with this title. If there is none, the one with all these words
	// in its title, as titles have the date or the version of the list: "TCG"
	// is "2026.10 TCG". The pointer is null if there is none either.
	std::pair<YGOPro::BanlistHash, YGOPro::BanlistPtr> GetBanlistByName(const std::string& name) const noexcept;

	// IGitRepoObserver overrides
	void OnAdd(const std::filesystem::path& path, const PathVector& fileList) override;
	void OnDiff(const std::filesystem::path& path, const GitDiff& diff) override;
private:
	Service::LogHandler& lh;
	const std::regex fnRegex;
	YGOPro::BanlistMap banlists;
	YGOPro::BanlistNames names;
	mutable std::shared_mutex mBanlists;

	void LoadBanlists(const std::filesystem::path& path, const PathVector& fileList) noexcept;
};

} // namespace Ignis::Multirole

#endif // SERVICE_BANLISTPROVIDER_HPP
