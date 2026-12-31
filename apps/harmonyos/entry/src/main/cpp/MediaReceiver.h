#pragma once

#include <stddef.h>
#include <stdint.h>
#include <functional>
#include <memory>
#include <optional>
#include <vector>

namespace yuyu::rd {

// One receiver per media line. Its caller serializes all access on the media
// worker and supplies monotonic milliseconds, independent of the sender clock.
class MediaReceiver {
public:
    using Output = std::function<void(std::vector<uint8_t>)>;

    using Picture = std::function<void(std::vector<uint8_t>, double capturedMs)>;
    MediaReceiver(Output send, Output show);
    MediaReceiver(Output send, Picture show);
    ~MediaReceiver();

    // Both Receive and send use the payload after the RTP header. A picture
    // delivered to show may include a matching config before a key frame.
    void Receive(const uint8_t* bytes, size_t length, double nowMs);
    void Tick(double nowMs, bool hidden = false);
    std::optional<double> LastReceived() const;
    std::optional<double> WaitingSince() const;

    static bool ValidShard(const uint8_t* bytes, size_t length);
    // Invalid, key (true), or delta (false).
    static std::optional<bool> PictureKey(const uint8_t* bytes, size_t length);

private:
    struct State;
    std::unique_ptr<State> state;
};

} // namespace yuyu::rd
