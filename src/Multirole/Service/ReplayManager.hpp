#ifndef SERVICE_REPLAYMANAGER_HPP
#define SERVICE_REPLAYMANAGER_HPP
#include "../IGitRepoObserver.hpp"
#include "../Service.hpp"

#include <filesystem>
#include <map>
#include <mutex>
#include <string>
#include <string_view>

#include <boost/interprocess/sync/file_lock.hpp>
#include <boost/json/object.hpp>

namespace YGOPro
{

class Replay;

} // namespace YGOPro

namespace Ignis::Multirole
{

class Service::ReplayManager final : public IGitRepoObserver
{
public:
	ReplayManager(Service::LogHandler& lh, bool save, const std::filesystem::path& dir);

	void Save(uint64_t id, const YGOPro::Replay& replay) const noexcept;

	// Keeps a second copy of a duel against a bot (MASQPro), with what the
	// replay does not say. See docs/bots.md.
	void SaveBotDuel(uint64_t id, const YGOPro::Replay& replay, const boost::json::object& about) const noexcept;

	uint64_t NewId() noexcept;

	// The commit of each observed repository, by the name of its folder: a
	// replay can only be repeated with the same cards and scripts.
	boost::json::object Commits() const;

	// IGitRepoObserver overrides
	void OnAdd(const std::filesystem::path& path, const PathVector& fileList) override;
	void OnDiff(const std::filesystem::path& path, const GitDiff& diff) override;
private:
	Service::LogHandler& lh;
	const bool save;
	const std::filesystem::path dir;
	const std::filesystem::path lastId;
	const std::filesystem::path lastIdLock;
	std::mutex mLastId; // guarantees thread-safety
	boost::interprocess::file_lock lLastId; // guarantees process-safety
	std::map<std::string, std::string> commits;
	mutable std::mutex mCommits;

	void Write(const std::filesystem::path& path, const void* data, std::size_t size) const noexcept;
	void ReadCommit(const std::filesystem::path& path) noexcept;
};

} // namespace Ignis::Multirole

#endif // SERVICE_REPLAYMANAGER_HPP
