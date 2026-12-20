#pragma once

#include <algorithm>
#include <charconv>
#include <string_view>

namespace yuyu::rd {

// libdatachannel 0.25 has no secure STUN support. Do not downgrade stuns:.
inline bool PlainStun(std::string_view url)
{
    if (url.substr(0, 5) != "stun:") return false;
    url.remove_prefix(5);
    if (url.empty()) return false;
    size_t end = 0;
    if (url.front() == '[') {
        end = url.find(']');
        if (end == url.npos || end < 3 || url.substr(1, end - 1).find(':') == url.npos ||
            url.substr(1, end - 1).find_first_not_of("0123456789abcdefABCDEF:.") != url.npos) return false;
        ++end;
    } else {
        end = std::min(url.find(':'), url.size());
        auto host = url.substr(0, end);
        if (host.empty() || host.front() == '.' || host.back() == '.' || host.find("..") != host.npos ||
            host.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-") != host.npos)
            return false;
    }
    if (end == url.size()) return true;
    if (url[end] != ':') return false;
    unsigned port = 0;
    auto last = url.data() + url.size();
    auto parsed = std::from_chars(url.data() + end + 1, last, port);
    return parsed.ptr == last && parsed.ec == std::errc{} && port > 0 && port <= 65535;
}

} // namespace yuyu::rd
