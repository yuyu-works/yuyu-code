#include "../../main/cpp/MediaQueue.h"

#include <cassert>
#include <utility>

namespace {

using yuyu::rd::MediaQueue;
using Event = MediaQueue::Event;
using Wake = MediaQueue::Wake;
constexpr int PeerId = 17;
constexpr size_t MiB = 1024 * 1024;

Event Picture(size_t size, uint8_t value = 0)
{
    return {"picture", PeerId, {}, {}, std::vector<uint8_t>(size, value)};
}

struct Pending {
    MediaQueue queue;
    int wakes = 0;

    void Post(Event event)
    {
        assert(queue.Post(std::move(event), [&] {
            ++wakes;
            return Wake::Scheduled;
        }));
    }

    void ExpectFailure(const char* reason)
    {
        assert(queue.Failed() && wakes > 0);
        Event event;
        assert(queue.Take(event));
        assert(event.type == "failed" && event.id == PeerId && event.text == reason && event.data.empty());
        for (int i = 1; i < wakes; ++i) assert(!queue.Take(event));
        const int before = wakes;
        Post(Picture(1));
        Post({"failed", PeerId, "closed"});
        assert(wakes == before && !queue.Take(event));
    }
};

void FrameLimit()
{
    Pending p;
    p.Post({"mediaOpen", PeerId});
    for (int i = 0; i < 12; ++i) p.Post(Picture(12));
    p.Post({"side", PeerId, {}, {}, {1}});
    assert(!p.queue.Failed() && p.wakes == 14);
    p.Post(Picture(1));
    // The very next wake reports failure, even if it originally belonged to
    // a different event. No stale picture or extra wake is needed.
    assert(p.wakes == 14);
    p.ExpectFailure("overflow");
}

void ByteLimit()
{
    Pending p;
    p.Post(Picture(4 * MiB));
    p.Post({"side", PeerId, {}, {}, {1, 2, 3}});
    p.Post(Picture(4 * MiB));
    assert(!p.queue.Failed());
    p.Post(Picture(1));
    p.ExpectFailure("overflow");
}

void StillAndJitter()
{
    Pending p;
    Event event;
    auto first = Picture(4 * MiB);
    const auto* original = first.data.data();
    p.Post(std::move(first));
    // One picture can wait indefinitely on a still desktop.
    for (int i = 0; i < 100; ++i) p.Post({"side", PeerId, {}, {}, {3}});
    assert(p.queue.Take(event) && event.type == "picture" && event.data.data() == original);
    for (int i = 0; i < 100; ++i) assert(p.queue.Take(event) && event.type == "side");
    // Equal-sized frames can repeatedly reach both limits without exceeding either.
    for (int i = 0; i < 12; ++i) p.Post(Picture(4096, i));
    for (int i = 0; i < 60; ++i) {
        assert(p.queue.Take(event) && event.data.front() == i);
        p.Post(Picture(4096, i + 12));
    }
    for (int i = 60; i < 72; ++i) assert(p.queue.Take(event) && event.data.front() == i);
    p.Post(Picture(4 * MiB));
    for (int i = 0; i < 4; ++i) {
        p.Post(Picture(4 * MiB));
        assert(p.queue.Take(event) && event.type == "picture");
    }
    assert(p.queue.Take(event) && !p.queue.Take(event) && !p.queue.Failed());
}

void WakeFailures()
{
    Pending p;
    p.Post(Picture(100));
    assert(p.queue.Post(Picture(200), [] { return Wake::Retry; }));
    p.ExpectFailure("failed");

    Pending empty;
    int attempts = 0;
    assert(empty.queue.Post(Picture(100), [&] {
        if (++attempts == 1) return Wake::Retry;
        ++empty.wakes;
        return Wake::Scheduled;
    }));
    assert(attempts == 2);
    empty.ExpectFailure("failed");

    for (auto status : {Wake::Retry, Wake::Closed}) {
        MediaQueue unavailable;
        attempts = 0;
        assert(!unavailable.Post(Picture(100), [&] {
            ++attempts;
            return status;
        }));
        assert(attempts == (status == Wake::Retry ? 2 : 1));
        Event event;
        assert(unavailable.Failed() && !unavailable.Take(event));
    }

    Pending closing;
    closing.Post(Picture(10));
    assert(!closing.queue.Post(Picture(10), [] { return Wake::Closed; }));
    Event event;
    assert(!closing.queue.Take(event));
}

void RetiredPeers()
{
    Pending old, current;
    old.Post(Picture(90));
    current.Post(Picture(90));
    old.Post({"failed", PeerId, "silent"});
    old.ExpectFailure("silent");
    Event event;
    assert(current.queue.Take(event) && event.type == "picture" && event.data.size() == 90);
    assert(!current.queue.Failed());
}

} // namespace

int main()
{
    FrameLimit();
    ByteLimit();
    StillAndJitter();
    WakeFailures();
    RetiredPeers();
}
