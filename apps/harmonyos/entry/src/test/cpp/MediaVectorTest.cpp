#include "../../main/cpp/MediaReceiver.h"
#include "../../main/cpp/MediaRtp.h"

#include <algorithm>
#include <iomanip>
#include <iostream>
#include <string>

namespace {

using namespace yuyu::rd;
using Bytes = std::vector<uint8_t>;

void Write(const Bytes& bytes)
{
    constexpr char digits[] = "0123456789abcdef";
    for (auto byte : bytes) std::cout << digits[byte >> 4] << digits[byte & 15];
}

// Replace the worker's wall clock and socket with a deterministic event stream.
// Viewer actions run after all timers due at the same instant, as in testing.ts.
struct Playback {
    double now = 0;
    double due = 0;
    double visibleSince = 0;
    bool hidden = false;
    bool closed = false;
    MediaTimers timers{0};
    MediaReceiver receiver{
        [this](Bytes bytes) {
            std::cout << now << " send ";
            Write(bytes);
            std::cout << '\n';
        },
        [this](Bytes bytes, double captured) {
            std::cout << now << " show ";
            Write(bytes);
            std::cout << ' ' << captured << '\n';
        }};

    void Trace(double at, bool hide, const Bytes* packet)
    {
        now = at;
        if (packet) receiver.Receive(packet->data(), packet->size(), now);
        else receiver.Tick(now, hide);
        std::cout << now << " state " << receiver.WaitingSince().value_or(-1) << ' '
                  << receiver.LastReceived().value_or(-1) << '\n';
    }

    void Advance(double at)
    {
        while (!closed && due <= at) {
            now = due;
            auto pending = receiver.WaitingSince();
            if (hidden) pending.reset();
            if (pending) pending = std::max(*pending, visibleSince);
            if (auto reason = timers.Back(now, receiver.LastReceived(), pending)) {
                std::cout << now << " back " << reason << '\n';
                closed = true;
                break;
            }
            receiver.Tick(now, hidden);
            due = now + timers.Next(now, pending.has_value());
        }
        now = at;
    }

    void Wake()
    {
        timers.Wake(now);
        due = std::min(due, now + timers.Next(now, true));
    }

    void Viewer(double at, int visibility, const Bytes* packet)
    {
        Advance(at);
        std::cout << now << " action\n";
        if (closed) return;
        if (hidden && visibility == 0) {
            visibleSince = now;
            if (receiver.WaitingSince()) Wake();
        }
        if (visibility >= 0) hidden = visibility != 0;
        if (!packet) return;
        receiver.Receive(packet->data(), packet->size(), now);
        if (packet->size() > 40 || (!hidden && receiver.WaitingSince())) Wake();
    }
};

} // namespace

// One invocation per trace or viewer. Each step has a time, hidden flag,
// packet length and decimal bytes. A -1 flag or length means no such input.
int main(int argc, char** argv)
{
    if (argc != 2) return 1;
    const std::string mode = argv[1];
    if (mode != "trace" && mode != "viewer") return 1;
    std::cout << std::setprecision(17);
    Playback playback;
    double at;
    int hidden, length;
    while (std::cin >> at >> hidden >> length) {
        if (at < playback.now || length < -1 || length > 65535) return 1;
        Bytes packet;
        for (int i = 0; i < length; ++i) {
            int value;
            if (!(std::cin >> value) || value < 0 || value > 255) return 1;
            packet.push_back(static_cast<uint8_t>(value));
        }
        const auto* input = length < 0 ? nullptr : &packet;
        if (mode == "trace") playback.Trace(at, hidden == 1, input);
        else playback.Viewer(at, hidden, input);
    }
    return std::cin.eof() ? 0 : 1;
}
