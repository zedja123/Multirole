#ifndef GITREPO_HPP
#define GITREPO_HPP
#include <chrono>
#include <string>
#include <vector>

#include <boost/asio/steady_timer.hpp>
#include <boost/json/fwd.hpp>

#include "IGitRepoObserver.hpp"
#include "Service.hpp"
#include "Endpoint/Webhook.hpp"

struct git_repository;

namespace Ignis::Multirole
{

class GitRepo final : public Endpoint::Webhook
{
public:
	using Credentials = std::pair<std::string, std::string>;

	GitRepo(Service::LogHandler& lh, boost::asio::io_context& ioCtx, const boost::json::value& opts);
	~GitRepo();

	// Remove copy and move operations.
	GitRepo(const GitRepo&) = delete;
	GitRepo(GitRepo&&) = delete;
	GitRepo& operator=(const GitRepo&) = delete;
	GitRepo& operator=(GitRepo&&) = delete;

	void AddObserver(IGitRepoObserver& obs);
private:
	Service::LogHandler& lh;
	const std::string token;
	const std::string remote;
	const std::filesystem::path path;
	std::unique_ptr<Credentials> credPtr;
	git_repository* repo;
	std::vector<IGitRepoObserver*> observers;
	const std::chrono::minutes updateInterval; // 0: only the webhook updates
	boost::asio::steady_timer updateTimer;

	// Endpoint::Webhook override
	void Callback(std::string_view payload) override;

	bool Update();
	void WaitForUpdate();

	bool CheckIfRepoExists() const;
	void Clone();
	void Fetch();
	void ResetToFetchHead();

	GitDiff GetFilesDiff() const;
	std::vector<std::filesystem::path> GetTrackedFiles() const;
};

} // namespace Ignis::Multirole

#endif // GITREPO_HPP
