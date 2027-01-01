#pragma once

#include "MediaRtp.h"
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>

namespace yuyu::rd {

class MediaTrack {
public:
    using Send = std::function<bool(const std::vector<uint8_t>&)>;
    using Deliver = std::function<void(const char*, std::vector<uint8_t>)>;

    MediaTrack(uint32_t ssrc, uint16_t sequence, Send send, Deliver deliver);
    ~MediaTrack();
    bool Open();
    void Receive(const uint8_t* packet, size_t size);
    bool SendSide(const uint8_t* data, size_t size);
    void Stop();
    void Join();

private:
    struct Item {
        bool outgoing;
        std::vector<uint8_t> bytes;
    };
    void Run();
    bool Enqueue(bool outgoing, const uint8_t* data, size_t size);

    MediaRtp rtp_;
    Send send_;
    Deliver deliver_;
    std::mutex mutex_;
    std::condition_variable ready_;
    std::deque<Item> queue_;
    bool stopped_ = false;
    bool open_ = false;
    std::thread worker_;
};

} // namespace yuyu::rd
