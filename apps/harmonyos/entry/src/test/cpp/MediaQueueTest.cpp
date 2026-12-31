#include "../../main/cpp/MediaQueue.h"
#include "../../main/cpp/VideoDecoderQueue.h"

#include <cassert>
#include <utility>

namespace {

using yuyu::rd::MediaQueue;
using yuyu::rd::DecoderStatus;
using yuyu::rd::FrameKind;
using yuyu::rd::Packet;
using yuyu::rd::SubmitResult;
using yuyu::rd::VideoDecoderQueue;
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
    for (int i = 0; i < 64; ++i) p.Post(Picture(12));
    p.Post({"side", PeerId, {}, {}, {1}});
    assert(!p.queue.Failed() && p.wakes == 66);
    p.Post(Picture(1));
    // The very next wake reports failure, even if it originally belonged to
    // a different event. No stale picture or extra wake is needed.
    assert(p.wakes == 66);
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
    for (int i = 0; i < 64; ++i) p.Post(Picture(4096, i));
    for (int i = 0; i < 60; ++i) {
        assert(p.queue.Take(event) && event.data.front() == i);
        p.Post(Picture(4096, i + 64));
    }
    for (int i = 60; i < 124; ++i) assert(p.queue.Take(event) && event.data.front() == i);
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

Packet Video(FrameKind kind, size_t size, std::optional<uint32_t> seq = std::nullopt)
{
    return {kind, 640, 480, 0, std::vector<uint8_t>(size), seq};
}

void DecoderLimits()
{
    for (bool bytes : {false, true}) {
        VideoDecoderQueue queue;
        DecoderStatus status;
        assert(queue.Submit(Video(FrameKind::Config, 32), status) == SubmitResult::Accepted);
        const uint32_t count = bytes ? 2 : 64;
        const size_t size = bytes ? 4 * MiB : 1;
        for (uint32_t id = 0; id < count; ++id) {
            auto kind = id == 0 ? FrameKind::Key : FrameKind::Delta;
            assert(queue.Submit(Video(kind, size, id), status) == SubmitResult::Accepted);
        }
        assert(queue.Take().kind == FrameKind::Config);
        // Taking an input does not mean the codec has produced its output yet.
        assert(queue.Take().sampleSeq == 0);
        assert(queue.Submit(Video(FrameKind::Delta, 1, count), status) == SubmitResult::Overflow);
        assert(queue.Empty() && !status.needsKeyframe);
        assert(queue.Submit(Video(FrameKind::Key, 1, count + 1), status) == SubmitResult::Rejected);
        queue.Complete(1);
        assert(queue.Submit(Video(FrameKind::Config, 32), status) == SubmitResult::Accepted);
        assert(queue.Submit(Video(FrameKind::Key, 1), status) == SubmitResult::Accepted);
    }

    VideoDecoderQueue queue;
    DecoderStatus status;
    for (uint32_t id = 0; id < 128; ++id) {
        if (id >= 64) {
            assert(queue.Take().sampleSeq == id - 64);
            queue.Complete(1);
        }
        auto kind = id == 0 ? FrameKind::Key : FrameKind::Delta;
        assert(queue.Submit(Video(kind, 128 * 1024, id), status) == SubmitResult::Accepted);
    }
    assert(!status.needsKeyframe);
}

void ReliableLimits()
{
    for (bool bytes : {false, true}) {
        VideoDecoderQueue queue;
        DecoderStatus status;
        const int count = bytes ? 3 : 6;
        for (int i = 0; i < count; ++i) {
            auto kind = i == 0 ? FrameKind::Key : FrameKind::Delta;
            assert(queue.Submit(Video(kind, bytes ? 4 * MiB : 1), status) == SubmitResult::Accepted);
        }
        assert(queue.Submit(Video(FrameKind::Delta, 1), status) == SubmitResult::Rejected);
        assert(status.needsKeyframe && queue.Empty());
        assert(queue.Submit(Video(FrameKind::Key, 1), status) == SubmitResult::Accepted);
        assert(!status.needsKeyframe);
    }
}

} // namespace

int main()
{
    FrameLimit();
    ByteLimit();
    StillAndJitter();
    WakeFailures();
    RetiredPeers();
    DecoderLimits();
    ReliableLimits();
}
