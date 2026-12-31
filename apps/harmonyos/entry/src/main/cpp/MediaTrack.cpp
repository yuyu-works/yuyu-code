#include "MediaTrack.h"
#include "MediaReceiver.h"
#include <algorithm>
#include <chrono>
#include <utility>

namespace yuyu::rd {
namespace {

double Now()
{
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

} // namespace

MediaTrack::MediaTrack(uint32_t ssrc, uint16_t sequence, Send send, Deliver deliver)
    : rtp_(ssrc, sequence), send_(std::move(send)), deliver_(std::move(deliver)) {}

MediaTrack::~MediaTrack()
{
    Stop();
    Join();
}

bool MediaTrack::Open()
{
    std::lock_guard lock(mutex_);
    if (stopped_ || open_) return false;
    open_ = true;
    worker_ = std::thread([this] { Run(); });
    return true;
}

bool MediaTrack::Enqueue(bool outgoing, const uint8_t* data, size_t size)
{
    std::lock_guard lock(mutex_);
    // Treat overload as datagram loss. Never block an ICE callback on recovery.
    if (stopped_ || !open_ || queue_.size() >= 1024) return false;
    queue_.push_back({outgoing, {data, data + size}});
    ready_.notify_one();
    return true;
}

void MediaTrack::Receive(const uint8_t* packet, size_t size)
{
    if (MediaRtp::Valid(packet, size)) Enqueue(false, packet + MediaRtp::Header, size - MediaRtp::Header);
}

bool MediaTrack::SendSide(const uint8_t* data, size_t size)
{
    return data && size && size < MediaRtp::Mtu && Enqueue(true, data, size);
}

void MediaTrack::Stop()
{
    std::lock_guard lock(mutex_);
    stopped_ = true;
    ready_.notify_one();
}

void MediaTrack::Join()
{
    if (worker_.joinable()) worker_.join();
}

// Only this worker touches the receiver, its timers and the RTP sequence.
// Neither the RTC callbacks nor ArkUI wait for sends, feedback or repair.
void MediaTrack::Run()
{
    auto send = [this](std::vector<uint8_t> data) {
        auto packet = rtp_.Wrap(data, Now());
        // The C API returns an error for a broken track. A single congested
        // datagram is already handled inside libdatachannel.
        if (!packet.empty() && !send_(packet)) {
            Stop();
            deliver_("failed", {});
        }
    };
    MediaReceiver receiver(send, [this](std::vector<uint8_t> picture) {
        deliver_("picture", std::move(picture));
    });
    double due = Now();
    MediaTimers timers(due);
    for (;;) {
        std::unique_lock lock(mutex_);
        ready_.wait_for(lock, std::chrono::duration<double, std::milli>(due - Now()), [&] {
            return stopped_ || !queue_.empty();
        });
        if (stopped_) return;
        const double now = Now();
        if (now >= due) {
            lock.unlock();
            if (auto reason = timers.Back(now, receiver.LastReceived(), receiver.WaitingSince())) {
                deliver_(reason, {});
                Stop();
                return;
            }
            receiver.Tick(now);
            due = now + timers.Next(now, receiver.WaitingSince().has_value());
            continue;
        }
        if (queue_.empty()) continue;
        auto item = std::move(queue_.front());
        queue_.pop_front();
        lock.unlock();
        if (item.outgoing) {
            item.bytes.insert(item.bytes.begin(), MediaRtp::Side);
            send(std::move(item.bytes));
        } else if (item.bytes.front() == MediaRtp::Side) {
            if (item.bytes.size() > 1) deliver_("side", {item.bytes.begin() + 1, item.bytes.end()});
        } else {
            receiver.Receive(item.bytes.data(), item.bytes.size(), now);
            if (item.bytes.size() > 40 || receiver.WaitingSince()) {
                timers.Wake(now);
                due = std::min(due, now + 8);
            }
        }
    }
}

} // namespace yuyu::rd
