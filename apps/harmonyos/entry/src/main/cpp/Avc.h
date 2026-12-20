#pragma once

#include <stddef.h>
#include <stdint.h>
#include <vector>

namespace yuyu::rd {

struct AvcConfig {
    uint8_t lengthSize = 0;
    std::vector<uint8_t> annexB;
};

// Invalid configuration records leave the previous configuration intact.
bool ParseAvcConfig(const std::vector<uint8_t>& avcc, AvcConfig& out);

// The destination must not overlap the payload. Returns zero without writing on failure.
size_t WriteAnnexB(const std::vector<uint8_t>& payload, uint8_t lengthSize, uint8_t* dst, size_t capacity);

int64_t NextPts(int64_t previous, int64_t incoming);

} // namespace yuyu::rd
