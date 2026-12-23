#include "Pass.hpp"

#include <array>
#include <charconv>
#include <chrono>

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>

#include "../YGOPro/STOCMsg.hpp"
#include "../YGOPro/StringUtils.hpp"

namespace Ignis::Multirole::Endpoint
{

namespace
{

constexpr std::size_t MAX_NAME = 19U; // UTF-16 units.

// base64url, without padding.
std::optional<std::string> Decode(std::string_view text)
{
	std::string out;
	uint32_t bits = 0U;
	int count = 0;
	for(const char c : text)
	{
		uint32_t v{};
		if(c >= 'A' && c <= 'Z')
			v = c - 'A';
		else if(c >= 'a' && c <= 'z')
			v = c - 'a' + 26U;
		else if(c >= '0' && c <= '9')
			v = c - '0' + 52U;
		else if(c == '-')
			v = 62U;
		else if(c == '_')
			v = 63U;
		else
			return std::nullopt;
		bits = (bits << 6U) | v;
		count += 6;
		if(count >= 8)
		{
			count -= 8;
			out.push_back(static_cast<char>((bits >> count) & 0xFFU));
		}
	}
	return out;
}

} // namespace

std::optional<Pass> ReadPass(std::string_view key, std::string_view text) noexcept
{
	// Anybody could sign with an empty key.
	const auto dot = text.find('.');
	if(key.empty() || dot == std::string_view::npos)
		return std::nullopt;
	const auto encoded = text.substr(0U, dot);
	const auto signature = Decode(text.substr(dot + 1U));
	const auto contents = Decode(encoded);
	if(!signature || !contents)
		return std::nullopt;
	std::string payload("pass:");
	payload += encoded;
	std::array<unsigned char, EVP_MAX_MD_SIZE> expected{};
	unsigned int size = 0U;
	if(HMAC(EVP_sha256(), key.data(), static_cast<int>(key.size()),
		reinterpret_cast<const unsigned char*>(payload.data()), payload.size(),
		expected.data(), &size) == nullptr)
		return std::nullopt;
	if(signature->size() != size || CRYPTO_memcmp(signature->data(), expected.data(), size) != 0)
		return std::nullopt;
	// <end>\n<photo>\n<name>
	const std::string_view c(*contents);
	const auto first = c.find('\n');
	const auto second = first == std::string_view::npos ? first : c.find('\n', first + 1U);
	if(second == std::string_view::npos)
		return std::nullopt;
	int64_t end{};
	const auto [ptr, ec] = std::from_chars(c.data(), c.data() + first, end);
	const auto now = std::chrono::duration_cast<std::chrono::seconds>(
		std::chrono::system_clock::now().time_since_epoch()).count();
	if(ec != std::errc() || ptr != c.data() + first || end < now)
		return std::nullopt;
	Pass pass{std::string(c.substr(second + 1U)), std::string(c.substr(first + 1U, second - first - 1U))};
	const auto units = YGOPro::UTF8ToUTF16(pass.name).size();
	if(units == 0U || units > MAX_NAME)
		return std::nullopt;
	if(pass.photo.size() != sizeof(YGOPro::STOCMsg::PlayerPhoto::key))
		pass.photo.clear();
	return pass;
}

} // namespace Ignis::Multirole::Endpoint
