#pragma once

#include "MediaQueue.h"
#include "VideoDecoder.h"

#include <deque>
#include <utility>

namespace yuyu::rd {

// Accessed under the decoder mutex. Keep media credit until output or discard.
class VideoDecoderQueue {
public:
    bool Empty() const { return packets_.empty(); }
    size_t Size() const { return packets_.size(); }

    SubmitResult Submit(Packet packet, DecoderStatus& status)
    {
        if (packet.kind == FrameKind::Config) {
            Clear();
            overflowed_ = false;
            waitingForKey_ = true;
        } else if (packet.sampleSeq) {
            if (overflowed_) return SubmitResult::Rejected;
            if (MediaQueue::WouldOverflow(pictures_, mediaBytes_, packet.payload.size())) {
                Clear();
                overflowed_ = true;
                waitingForKey_ = true;
                status.needsKeyframe = false;
                return SubmitResult::Overflow;
            }
        } else if (packets_.size() >= 6 || packet.payload.size() > 12 * 1024 * 1024 - bytes_) {
            DropPictures(status);
        }
        if (packet.kind == FrameKind::Delta && waitingForKey_) return SubmitResult::Rejected;
        if (packet.kind == FrameKind::Key) {
            waitingForKey_ = false;
            status.needsKeyframe = false;
        }
        if (packet.kind != FrameKind::Config && packet.sampleSeq) {
            ++pictures_;
            mediaBytes_ += packet.payload.size();
        }
        bytes_ += packet.payload.size();
        packets_.push_back(std::move(packet));
        return SubmitResult::Accepted;
    }

    Packet Take()
    {
        Packet packet = std::move(packets_.front());
        packets_.pop_front();
        bytes_ -= packet.payload.size();
        // A reliable picture can still precede the first media picture in the codec.
        if (packet.kind != FrameKind::Config) inFlight_.push_back(MediaSize(packet));
        return packet;
    }

    void Complete(size_t count)
    {
        while (count && !inFlight_.empty()) {
            Release(inFlight_.front());
            inFlight_.pop_front();
            --count;
        }
    }

    void DiscardInFlight() { Complete(inFlight_.size()); }

    // A lost delta invalidates subsequent deltas. Retain the latest queued config.
    void DropPictures(DecoderStatus& status)
    {
        while (!packets_.empty() && packets_.back().kind != FrameKind::Config) {
            Release(MediaSize(packets_.back()));
            bytes_ -= packets_.back().payload.size();
            packets_.pop_back();
        }
        waitingForKey_ = true;
        status.needsKeyframe = true;
    }

    void Clear()
    {
        for (const auto& packet : packets_) Release(MediaSize(packet));
        packets_.clear();
        bytes_ = 0;
    }

private:
    static size_t MediaSize(const Packet& packet)
    {
        return packet.sampleSeq && packet.kind != FrameKind::Config ? packet.payload.size() : 0;
    }

    void Release(size_t size)
    {
        if (!size) return;
        --pictures_;
        mediaBytes_ -= size;
    }

    std::deque<Packet> packets_;
    std::deque<size_t> inFlight_;
    size_t bytes_ = 0;
    size_t pictures_ = 0;
    size_t mediaBytes_ = 0;
    bool waitingForKey_ = true;
    bool overflowed_ = false;
};

} // namespace yuyu::rd
