#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

namespace yuyu::rd {

enum class FrameKind { Config = 1, Key = 2, Delta = 3 };

struct Packet {
    FrameKind kind;
    int width;
    int height;
    int64_t timestampUs;
    std::vector<uint8_t> payload;
};

struct DecoderStatus {
    size_t depth = 0;
    int width = 0;
    int height = 0;
    uint32_t rendered = 0;
    uint32_t completed = 0;
    bool needsKeyframe = false;
    bool unavailable = false;
};

enum class DecoderInput { DesktopAvcc, DeviceAvc, DeviceHevc };

class VideoDecoder {
public:
    explicit VideoDecoder(uint64_t surfaceId, DecoderInput input = DecoderInput::DesktopAvcc);
    ~VideoDecoder();
    VideoDecoder(const VideoDecoder&) = delete;
    VideoDecoder& operator=(const VideoDecoder&) = delete;

    bool Submit(Packet packet);
    DecoderStatus Poll();
    void Close();

private:
    struct State;
    std::shared_ptr<State> state_;
};

} // namespace yuyu::rd
