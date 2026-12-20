#include "Avc.h"

#include <algorithm>
#include <cstring>
#include <utility>

namespace yuyu::rd {
namespace {

constexpr size_t kMaxBytes = 4 * 1024 * 1024;
constexpr uint8_t kStartCode[] = {0, 0, 0, 1};

bool ValidWidth(uint8_t width)
{
    return width == 1 || width == 2 || width == 4;
}

// Consume the length prefix and leave pos at the NAL header.
size_t ReadNalSize(const std::vector<uint8_t>& bytes, size_t& pos, uint8_t width)
{
    if (bytes.size() - pos < width) {
        return 0;
    }
    size_t size = 0;
    for (uint8_t i = 0; i < width; ++i) {
        size = (size << 8) | bytes[pos++];
    }
    if (size == 0 || size > bytes.size() - pos || (bytes[pos] & 0x80) != 0) {
        return 0;
    }
    const auto type = bytes[pos] & 0x1f;
    return type > 0 && type < 24 ? size : 0;
}

size_t Convert(const std::vector<uint8_t>& payload, uint8_t width, uint8_t* dst, size_t limit)
{
    size_t written = 0;
    size_t pos = 0;
    while (pos < payload.size()) {
        const size_t size = ReadNalSize(payload, pos, width);
        if (size == 0 || size + sizeof(kStartCode) > limit - written) {
            return 0;
        }
        if (dst) {
            std::memcpy(dst + written, kStartCode, sizeof(kStartCode));
            std::memcpy(dst + written + sizeof(kStartCode), payload.data() + pos, size);
        }
        pos += size;
        written += sizeof(kStartCode) + size;
    }
    return written;
}

} // namespace

bool ParseAvcConfig(const std::vector<uint8_t>& avcc, AvcConfig& out)
{
    if (avcc.size() < 7 || avcc.size() > kMaxBytes || avcc[0] != 1) {
        return false;
    }
    AvcConfig config;
    config.lengthSize = static_cast<uint8_t>((avcc[4] & 3) + 1);
    if (!ValidWidth(config.lengthSize)) {
        return false;
    }

    // Parameter sets always use two-byte lengths, regardless of the access unit format.
    size_t pos = 6;
    auto appendSets = [&](size_t count, int type) {
        for (size_t i = 0; i < count; ++i) {
            const size_t size = ReadNalSize(avcc, pos, 2);
            if (size == 0 || (avcc[pos] & 0x1f) != type ||
                size + sizeof(kStartCode) > kMaxBytes - config.annexB.size()) {
                return false;
            }
            config.annexB.insert(config.annexB.end(), kStartCode, kStartCode + sizeof(kStartCode));
            config.annexB.insert(config.annexB.end(), avcc.data() + pos, avcc.data() + pos + size);
            pos += size;
        }
        return true;
    };

    const size_t spsCount = avcc[5] & 0x1f;
    if (spsCount == 0 || !appendSets(spsCount, 7) || pos == avcc.size()) {
        return false;
    }
    const auto ppsCount = avcc[pos++];
    if (ppsCount == 0 || !appendSets(ppsCount, 8)) {
        return false;
    }
    if (pos < avcc.size()) {
        // High profiles can carry chroma, bit depth and optional SPS extensions.
        const auto profile = avcc[1];
        if ((profile != 100 && profile != 110 && profile != 122 && profile != 144 && profile != 244) ||
            avcc.size() - pos < 4 || (avcc[pos] & 0xfc) != 0xfc ||
            (avcc[pos + 1] & 0xf8) != 0xf8 || (avcc[pos + 2] & 0xf8) != 0xf8) {
            return false;
        }
        pos += 3;
        const auto extCount = avcc[pos++];
        if (!appendSets(extCount, 13) || pos != avcc.size()) {
            return false;
        }
    }
    out = std::move(config);
    return true;
}

size_t WriteAnnexB(const std::vector<uint8_t>& payload, uint8_t lengthSize, uint8_t* dst, size_t capacity)
{
    if (!dst || payload.empty() || payload.size() > kMaxBytes || !ValidWidth(lengthSize)) {
        return 0;
    }
    // Preflight the entire access unit before touching the decoder's input buffer.
    const size_t size = Convert(payload, lengthSize, nullptr, std::min(capacity, kMaxBytes));
    return size == 0 ? 0 : Convert(payload, lengthSize, dst, size);
}

int64_t NextPts(int64_t previous, int64_t incoming)
{
    // Match Android's microsecond timestamps and 60 Hz fallback for missing timestamps.
    const int64_t step = incoming > 0 ? 1 : 16667;
    if (previous > INT64_MAX - step) {
        return INT64_MAX;
    }
    return std::max(previous + step, incoming);
}

} // namespace yuyu::rd
