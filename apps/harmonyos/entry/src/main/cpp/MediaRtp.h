#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <vector>

namespace yuyu::rd {

// This track transports our own datagrams. Do not attach an H.264 packetizer.
class MediaRtp {
public:
    static constexpr size_t Header = 12;
    static constexpr size_t Mtu = 1100;
    static constexpr uint8_t Side = 4;
    static constexpr uint8_t PayloadType = 96;

    // Leave headroom for initial loss before the first SRTP rollover.
    MediaRtp(uint32_t ssrc, uint16_t sequence) : ssrc_(ssrc), sequence_(sequence & 0x7fff) {}

    static std::vector<uint8_t> EncodeSide(std::vector<uint8_t> bytes)
    {
        if (bytes.size() >= Mtu) return {};
        bytes.insert(bytes.begin(), Side);
        return bytes;
    }

    static bool Valid(const uint8_t* packet, size_t size)
    {
        return packet && size > Header && size <= Header + Mtu && packet[0] == 0x80 && packet[1] == PayloadType;
    }

    std::vector<uint8_t> Wrap(const std::vector<uint8_t>& data, double nowMs)
    {
        if (data.empty() || data.size() > Mtu) return {};
        std::vector<uint8_t> wire;
        wire.reserve(Header + data.size());
        auto put = [&](uint32_t word) {
            for (int shift = 24; shift >= 0; shift -= 8) wire.push_back(static_cast<uint8_t>(word >> shift));
        };
        put(0x80000000u | (PayloadType << 16) | sequence_++);
        put(static_cast<uint32_t>(static_cast<uint64_t>(nowMs * 90)));
        put(ssrc_);
        wire.insert(wire.end(), data.begin(), data.end());
        return wire;
    }

private:
    uint32_t ssrc_;
    uint16_t sequence_;
};

class MediaTimers {
public:
    explicit MediaTimers(double opened) : opened_(opened), busyUntil_(opened + 500) {}
    void Wake(double now) { busyUntil_ = now + 500; }
    int Next(double now, bool waiting) const { return waiting || now < busyUntil_ ? 8 : 50; }

    const char* Back(double now, std::optional<double> last, std::optional<double> missing) const
    {
        if (now - last.value_or(opened_) >= 4000) return "silent";
        if (missing && now - *missing >= 5000) return "stuck";
        return nullptr;
    }

private:
    double opened_;
    double busyUntil_;
};

} // namespace yuyu::rd
