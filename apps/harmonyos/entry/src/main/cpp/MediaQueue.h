#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <string>
#include <utility>
#include <vector>

namespace yuyu::rd {

// One queue per media peer, serialized by the peer mutex. The event loop
// receives wakeups, never ownership of pictures it might need to discard.
class MediaQueue {
public:
    struct Event {
        std::string type;
        int id = 0;
        std::string text{};
        std::string mid{};
        std::vector<uint8_t> data{};
    };

    enum class Wake { Scheduled, Retry, Closed };

    bool Failed() const { return failed_; }

    // Repairing one gap can release the whole 64-picture reorder window at once.
    static bool WouldOverflow(size_t pictures, size_t bytes, size_t next)
    {
        return pictures >= 64 || next > 8 * 1024 * 1024 - bytes;
    }

    // False means even a terminal event cannot reach the event loop.
    template<class Schedule>
    bool Post(Event event, Schedule schedule)
    {
        if (failed_) return true;
        const bool pending = !events_.empty();
        const int id = event.id;
        if (event.type == "failed") {
            Fail(id, std::move(event.text));
        } else if (event.type == "picture" && WouldOverflow(pictures_, bytes_, event.data.size())) {
            Fail(id, "overflow");
        } else if (events_.size() >= 512) {
            Fail(id, "failed");
        } else {
            if (event.type == "picture") {
                ++pictures_;
                bytes_ += event.data.size();
            }
            events_.push_back(std::move(event));
        }

        // Reuse the first pending wake for failure. All later wakes become no-ops.
        if (failed_ && pending) return true;
        auto status = schedule();
        if (status == Wake::Scheduled) return true;
        if (status == Wake::Retry) {
            if (!failed_) Fail(id, "failed");
            if (pending || schedule() == Wake::Scheduled) return true;
        }
        failed_ = true;
        events_.clear();
        return false;
    }

    bool Take(Event& event)
    {
        if (events_.empty()) return false;
        event = std::move(events_.front());
        events_.pop_front();
        if (event.type == "picture") {
            --pictures_;
            bytes_ -= event.data.size();
        }
        return true;
    }

private:
    void Fail(int id, std::string reason)
    {
        failed_ = true;
        events_.clear();
        events_.push_back({"failed", id, std::move(reason)});
    }

    std::deque<Event> events_;
    size_t pictures_ = 0;
    size_t bytes_ = 0;
    bool failed_ = false;
};

} // namespace yuyu::rd
