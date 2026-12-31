#include "MediaRtp.h"
#include "MediaTrack.h"
#include <cassert>
#include <condition_variable>
#include <mutex>
#include <string>

using namespace yuyu::rd;

int main()
{
    const std::vector<uint8_t> side{4, 11, 22};
    MediaRtp rtp(0x01020304, 0xffff);
    auto packet = rtp.Wrap(side, 10.0);
    assert((packet == std::vector<uint8_t>{0x80, 96, 0x7f, 0xff, 0, 0, 3, 132, 1, 2, 3, 4, 4, 11, 22}));
    assert(MediaRtp::Valid(packet.data(), packet.size()));
    assert(!MediaRtp::Valid(packet.data(), 12));
    assert(!MediaRtp::Valid(packet.data(), 1113));
    packet[1] |= 0x80;
    assert(!MediaRtp::Valid(packet.data(), packet.size()));
    packet[1] = 96;
    packet[0] |= 0x10;
    assert(!MediaRtp::Valid(packet.data(), packet.size()));
    assert(rtp.Wrap({}, 10).empty());
    assert(rtp.Wrap(std::vector<uint8_t>(1101), 10).empty());
    for (int i = 0; i < 32768; ++i) rtp.Wrap(side, i);
    packet = rtp.Wrap(side, 11.5);
    assert(packet[2] == 0 && packet[3] == 0);
    MediaTimers timers(20);
    assert(timers.Next(519, false) == 8);
    assert(timers.Next(520, false) == 50);
    assert(timers.Next(520, true) == 8);
    assert(!timers.Back(4019, {}, {}));
    assert(timers.Back(4020, {}, {}) == std::string("silent"));
    assert(timers.Back(6019, 6000, 1020) == nullptr);
    assert(timers.Back(6020, 6000, 1020) == std::string("stuck"));

    std::mutex lock;
    std::condition_variable received;
    int feedback = 0, copies = 0, cursors = 0;
    MediaTrack track(47, 0, [&](const std::vector<uint8_t>& wire) {
        assert(MediaRtp::Valid(wire.data(), wire.size()));
        std::lock_guard guard(lock);
        if (wire[12] == 4) {
            assert(wire[13] == 42);
            ++copies;
        } else ++feedback;
        received.notify_one();
        return true;
    }, [&](const char* kind, std::vector<uint8_t> data) {
        assert(std::string(kind) == "side" && data == std::vector<uint8_t>({11, 22}));
        std::lock_guard guard(lock);
        ++cursors;
        received.notify_one();
    });
    uint8_t key = 42;
    assert(!track.SendSide(&key, 1));
    track.Receive(packet.data(), packet.size());
    track.Open();
    track.Open();
    assert(!track.SendSide(&key, 1100));
    assert(track.SendSide(&key, 1));
    track.Receive(packet.data(), packet.size());
    {
        std::unique_lock guard(lock);
        assert(received.wait_for(guard, std::chrono::seconds(2), [&] {
            return feedback && copies && cursors;
        }));
    }
    track.Stop();
    track.Join();
    assert(cursors == 1 && copies == 1);
    // The C API reports a send error only when the track cannot send.
    int failures = 0;
    MediaTrack broken(8, 1, [](const std::vector<uint8_t>&) { return false; },
        [&](const char* kind, std::vector<uint8_t>) {
            assert(std::string(kind) == "failed");
            std::lock_guard guard(lock);
            ++failures;
            received.notify_one();
        });
    broken.Open();
    {
        std::unique_lock guard(lock);
        assert(received.wait_for(guard, std::chrono::seconds(2), [&] { return failures > 0; }));
    }
    broken.Join();
    assert(failures == 1 && !broken.SendSide(&key, 1));
    assert(!track.SendSide(&key, 1));
}
