#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <vector>

namespace yuyu::rd {

enum class FrameKind { Config = 1, Key = 2, Delta = 3 };

struct Packet {
    FrameKind kind;
    int width;
    int height;
    int64_t timestampUs;
    std::vector<uint8_t> payload;
    std::optional<uint32_t> sampleSeq;
};

struct DecoderStatus {
    size_t depth = 0;
    int width = 0;
    int height = 0;
    uint32_t rendered = 0;
    uint32_t completed = 0;
    std::optional<uint32_t> decodedSeq;
    uint32_t decodeMs = 0;
    bool needsKeyframe = false;
    bool unavailable = false;
};

enum class DecoderInput { DesktopAvcc, DeviceAvc, DeviceHevc };
enum class SubmitResult { Accepted, Rejected, Overflow };

class VideoDecoder {
public:
    explicit VideoDecoder(uint64_t surfaceId, DecoderInput input = DecoderInput::DesktopAvcc);
    ~VideoDecoder();
    VideoDecoder(const VideoDecoder&) = delete;
    VideoDecoder& operator=(const VideoDecoder&) = delete;

    SubmitResult Submit(Packet packet);
    DecoderStatus Poll();
    void Close();

private:
    struct State;
    std::shared_ptr<State> state_;
};

} // namespace yuyu::rd
