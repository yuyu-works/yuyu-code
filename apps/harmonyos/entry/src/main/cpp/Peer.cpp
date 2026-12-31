#include "Peer.h"
#include "PeerIce.h"
#include "MediaQueue.h"
#include "MediaTrack.h"

#include <rtc/rtc.h>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <string>
#include <thread>
#include <vector>

namespace yuyu::rd {
namespace {

constexpr int MaxFrame = 65535;
constexpr int LowWater = 256 * 1024;
constexpr napi_type_tag PeerTag{0xf2afc8001ab549d3ULL, 0xa76e551ebc3cc067ULL};

// libdatachannel can wait for running callbacks when deleting a handle. Never
// do that on its own callback thread or on the ArkUI event loop.
class Teardown {
public:
    static void Enqueue(std::function<void()> task)
    {
        static Teardown queue;
        std::lock_guard lock(queue.mutex_);
        queue.tasks_.push_back(std::move(task));
        queue.changed_.notify_one();
    }

private:
    Teardown() : worker_([this] {
        std::unique_lock lock(mutex_);
        for (;;) {
            changed_.wait(lock, [this] { return stopping_ || !tasks_.empty(); });
            if (tasks_.empty()) return;
            auto task = std::move(tasks_.front());
            tasks_.pop_front();
            lock.unlock();
            task();
            lock.lock();
        }
    }) {}

    ~Teardown()
    {
        {
            std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        changed_.notify_one();
        worker_.join();
    }

    std::mutex mutex_;
    std::condition_variable changed_;
    std::deque<std::function<void()>> tasks_;
    bool stopping_ = false;
    std::thread worker_;
};

class Peer;
using Owner = std::shared_ptr<Peer>;

// The C API uses a single monotonically increasing ID space. A callback
// looks up a live owner instead of dereferencing a possibly stale user pointer.
std::mutex ownersMutex;
std::map<int, std::weak_ptr<Peer>> owners;

Owner Find(int id)
{
    std::lock_guard lock(ownersMutex);
    auto it = owners.find(id);
    return it == owners.end() ? nullptr : it->second.lock();
}

void Forget(int id)
{
    std::lock_guard lock(ownersMutex);
    owners.erase(id);
}

void DeleteChannel(int dc)
{
    rtcClose(dc);
    rtcDeleteDataChannel(dc);
}

using Event = MediaQueue::Event;
char mediaWake;

napi_value String(napi_env env, const std::string& s)
{
    napi_value value = nullptr;
    napi_create_string_utf8(env, s.c_str(), s.size(), &value);
    return value;
}

napi_value Number(napi_env env, int n)
{
    napi_value value = nullptr;
    napi_create_int32(env, n, &value);
    return value;
}

napi_value Boolean(napi_env env, bool b)
{
    napi_value value = nullptr;
    napi_get_boolean(env, b, &value);
    return value;
}

napi_value Error(napi_env env)
{
    napi_throw_error(env, nullptr, "Invalid or unavailable peer");
    return nullptr;
}

class Peer final : public std::enable_shared_from_this<Peer> {
public:
    explicit Peer(int pc) : id(pc) {}
    const int id;

    bool Start(napi_env env, napi_value callback)
    {
        auto owner = std::make_unique<Owner>(shared_from_this());
        auto finalize = [](napi_env, void* ptr, void*) {
            std::unique_ptr<Owner> ref(static_cast<Owner*>(ptr));
            (*ref)->Stop(false);
        };
        if (napi_create_threadsafe_function(env, callback, nullptr, String(env, "YuyuPeer"),
                0, 1, owner.get(), finalize, owner.get(), Dispatch, &events_) != napi_ok) return false;
        owner.release();
        {
            std::lock_guard lock(ownersMutex);
            owners[id] = shared_from_this();
        }
        return rtcSetLocalDescriptionCallback(id, [](int pc, const char* sdp, const char* type, void*) {
            if (auto peer = Find(pc); peer && sdp && type && !std::strcmp(type, "offer"))
                peer->Post({"offer", pc, sdp});
        }) == 0 && rtcSetLocalCandidateCallback(id, [](int pc, const char* line, const char* mid, void*) {
            if (auto peer = Find(pc); peer && line && mid) peer->Post({"candidate", pc, line, mid});
        }) == 0 && rtcSetStateChangeCallback(id, [](int pc, rtcState state, void*) {
            if (state == RTC_FAILED || state == RTC_DISCONNECTED || state == RTC_CLOSED)
                Notify({"failed", pc, state == RTC_CLOSED ? "closed" : "ice_failed"});
        }) == 0 && rtcSetIceStateChangeCallback(id, [](int pc, rtcIceState state, void*) {
            if (state == RTC_ICE_FAILED) Notify({"failed", pc, "ice_failed"});
        }) == 0 && rtcSetDataChannelCallback(id, [](int pc, int dc, void*) {
            auto peer = Find(pc);
            if (peer) peer->Bind(dc, true);
            else Teardown::Enqueue([dc] { DeleteChannel(dc); });
        }) == 0;
    }

    bool Bind(int dc, bool incoming)
    {
        if (dc < 0) return false;
        rtcReliability reliability{};
        char label[65]{};
        int length = rtcGetDataChannelLabel(dc, label, sizeof(label));
        bool valid = length > 1 && length == static_cast<int>(std::strlen(label) + 1) &&
            rtcGetDataChannelReliability(dc, &reliability) == 0 && !reliability.unordered && !reliability.unreliable;
        {
            std::lock_guard lock(mutex_);
            if (!valid || stopped_ || media_ || channels_.size() >= 2) {
                Teardown::Enqueue([dc] { DeleteChannel(dc); });
                return false;
            }
            channels_[dc] = false;
            std::lock_guard registry(ownersMutex);
            owners[dc] = shared_from_this();
        }
        // Installing a message callback can synchronously drain early frames.
        if (incoming) Post({"channel", dc, label});
        bool installed = rtcSetClosedCallback(dc, [](int dc, void*) { Notify({"closed", dc}); }) == 0 &&
            rtcSetErrorCallback(dc, [](int dc, const char*, void*) { Notify({"closed", dc}); }) == 0 &&
            rtcSetBufferedAmountLowThreshold(dc, LowWater) == 0 &&
            rtcSetBufferedAmountLowCallback(dc, [](int dc, void*) { Notify({"low", dc}); }) == 0 &&
            rtcSetOpenCallback(dc, [](int dc, void*) { Notify({"open", dc}); }) == 0 &&
            rtcSetMessageCallback(dc, [](int dc, const char* data, int size, void*) {
                if (!data || size <= 0 || size > MaxFrame) {
                    Notify({"closed", dc});
                    return;
                }
                Event event{"message", dc};
                event.data.assign(data, data + size);
                Notify(std::move(event));
            }) == 0;
        if (!installed || rtcIsClosed(dc)) {
            Post({"closed", dc});
            CloseChannel(dc);
            return false;
        }
        if (rtcIsOpen(dc)) Post({"open", dc});
        return true;
    }

    bool OpenMedia()
    {
        std::random_device random;
        rtcTrackInit init{};
        init.direction = RTC_DIRECTION_SENDRECV;
        init.codec = RTC_CODEC_H264;
        init.payloadType = MediaRtp::PayloadType;
        init.ssrc = random();
        if (!init.ssrc) init.ssrc = 1;
        init.mid = "v";
        init.name = "v";
        const int track = rtcAddTrackEx(id, &init);
        if (track < 0) return false;
        {
            std::lock_guard lock(mutex_);
            if (stopped_ || media_ || !channels_.empty()) {
                Teardown::Enqueue([track] { rtcDeleteTrack(track); });
                return false;
            }
            track_ = track;
            mediaQueue_.emplace();
            media_ = std::make_shared<MediaTrack>(init.ssrc, random(),
                [track](const std::vector<uint8_t>& bytes) {
                    return rtcSendMessage(track, reinterpret_cast<const char*>(bytes.data()),
                        static_cast<int>(bytes.size())) == 0;
                }, [pc = id](const char* kind, std::vector<uint8_t> bytes) {
                    if (bytes.empty()) Notify({"failed", pc, kind});
                    else Notify({kind, pc, {}, {}, std::move(bytes)});
                });
            std::lock_guard registry(ownersMutex);
            owners[track] = shared_from_this();
        }
        auto opened = [](int tr, void*) {
            if (auto peer = Find(tr)) {
                if (auto media = peer->Media(); media && media->Open()) peer->Post({"mediaOpen", peer->id});
            }
        };
        if (rtcSetClosedCallback(track, [](int tr, void*) {
            if (auto peer = Find(tr)) peer->Post({"failed", peer->id, "closed"});
        }) || rtcSetErrorCallback(track, [](int tr, const char*, void*) {
            if (auto peer = Find(tr)) peer->Post({"failed", peer->id, "failed"});
        }) || rtcSetOpenCallback(track, opened) ||
            rtcSetMessageCallback(track, [](int tr, const char* data, int size, void*) {
                if (auto peer = Find(tr); peer && size > 0) {
                    if (auto media = peer->Media()) media->Receive(reinterpret_cast<const uint8_t*>(data), size);
                }
            }) || rtcIsClosed(track)) return false;
        if (rtcIsOpen(track)) opened(track, nullptr);
        return true;
    }

    std::shared_ptr<MediaTrack> Media()
    {
        std::lock_guard lock(mutex_);
        return media_;
    }

    bool Owns(int dc)
    {
        std::lock_guard lock(mutex_);
        return channels_.count(dc) != 0;
    }

    void CloseChannel(int dc)
    {
        std::lock_guard lock(mutex_);
        if (!channels_.erase(dc)) return;
        Forget(dc);
        Teardown::Enqueue([dc] { DeleteChannel(dc); });
    }

    void Stop(bool release = true)
    {
        napi_threadsafe_function events;
        {
            std::lock_guard lock(mutex_);
            if (stopped_) return;
            stopped_ = true;
            events = events_;
            Forget(id);
            for (auto& channel : channels_) Forget(channel.first);
            if (media_) {
                Forget(track_);
                media_->Stop();
                mediaQueue_.reset();
            }
            Teardown::Enqueue([pc = id, channels = std::move(channels_), track = track_, media = std::move(media_)] {
                if (media) {
                    media->Join();
                    rtcClose(track);
                    rtcDeleteTrack(track);
                }
                for (const auto& channel : channels) DeleteChannel(channel.first);
                rtcClosePeerConnection(pc);
                rtcDeletePeerConnection(pc);
            });
        }
        if (events && release) napi_release_threadsafe_function(events, napi_tsfn_release);
    }

private:
    static void Notify(Event event)
    {
        if (auto owner = Find(event.id)) owner->Post(std::move(event));
    }

    void Post(Event event)
    {
        std::unique_lock lock(mutex_);
        if (stopped_ || failed_) return;
        if (event.id != id) {
            auto it = channels_.find(event.id);
            if (it == channels_.end()) return;
            if (event.type == "open") {
                if (it->second) return;
                it->second = true;
            }
        }
        if (media_) {
            // Pass only a wakeup token. Keep the media events here so
            // overload can retire all waiting frames before the next callback.
            napi_status status = napi_ok;
            const bool scheduled = mediaQueue_->Post(std::move(event), [&] {
                status = napi_call_threadsafe_function(events_, &mediaWake, napi_tsfn_nonblocking);
                if (status == napi_ok) return MediaQueue::Wake::Scheduled;
                if (status == napi_queue_full || status == napi_generic_failure) return MediaQueue::Wake::Retry;
                return MediaQueue::Wake::Closed;
            });
            if (mediaQueue_->Failed()) {
                failed_ = true;
                media_->Stop();
            }
            if (!scheduled) {
                if (status == napi_closing) events_ = nullptr;
                lock.unlock();
                Stop();
            }
            return;
        }
        // Reserve the last notification for failure. Dropping one encrypted
        // frame while continuing the channel would desynchronize both ends.
        if (queued_ >= 512 || bytes_ + event.data.size() > 8 * 1024 * 1024)
            event = {"failed", id, "closed"};
        if (event.type == "failed") failed_ = true;
        auto size = event.data.size();
        // Dispatch owns the allocation as soon as enqueue succeeds, including during shutdown.
        auto* pending = new Event(std::move(event));
        auto status = napi_call_threadsafe_function(events_, pending, napi_tsfn_nonblocking);
        if (status == napi_queue_full || status == napi_generic_failure) {
            // A failed enqueue leaves ownership here. Attempt a terminal event
            // instead of continuing past a lost frame or a lost drain signal.
            failed_ = true;
            *pending = {"failed", id, "closed"};
            size = 0;
            status = napi_call_threadsafe_function(events_, pending, napi_tsfn_nonblocking);
        }
        if (status != napi_ok) {
            delete pending;
            failed_ = true;
            if (status == napi_closing) events_ = nullptr;
            lock.unlock();
            Stop();
            return;
        }
        ++queued_;
        bytes_ += size;
    }

    static void Dispatch(napi_env env, napi_value callback, void* context, void* data)
    {
        std::unique_ptr<Event> pending(data == &mediaWake ? nullptr : static_cast<Event*>(data));
        if (!env || !callback || !data) return;
        auto& peer = **static_cast<Owner*>(context);
        std::optional<Event> mediaEvent;
        auto* event = pending ? pending.get() : &mediaEvent.emplace();
        {
            std::lock_guard lock(peer.mutex_);
            if (peer.stopped_) return;
            if (pending) {
                --peer.queued_;
                peer.bytes_ -= event->data.size();
            } else if (!peer.mediaQueue_ || !peer.mediaQueue_->Take(*event)) return;
        }
        auto fail = [&] {
            if (!pending && event->type != "failed") peer.Post({"failed", peer.id, "failed"});
            else peer.Stop();
        };
        napi_value value, receiver;
        if (napi_create_object(env, &value) != napi_ok || napi_get_undefined(env, &receiver) != napi_ok) {
            fail();
            return;
        }
        napi_set_named_property(env, value, "id", Number(env, event->id));
        napi_set_named_property(env, value, "type", String(env, event->type));
        napi_set_named_property(env, value, "text", String(env, event->text));
        napi_set_named_property(env, value, "mid", String(env, event->mid));
        if (!event->data.empty()) {
            napi_value buffer, array;
            void* target = nullptr;
            auto size = event->data.size();
            if (event->type == "picture") {
                // Keep the assembled frame alive through decoder submission without copying it.
                auto frame = std::make_unique<std::vector<uint8_t>>(std::move(event->data));
                auto release = [](napi_env, void*, void* hint) { delete static_cast<std::vector<uint8_t>*>(hint); };
                if (napi_create_external_arraybuffer(env, frame->data(), size, release, frame.get(), &buffer) != napi_ok) {
                    fail();
                    return;
                }
                frame.release();
            } else {
                if (napi_create_arraybuffer(env, size, &target, &buffer) != napi_ok || !target) {
                    fail();
                    return;
                }
                std::memcpy(target, event->data.data(), size);
            }
            if (napi_create_typedarray(env, napi_uint8_array, size, buffer, 0, &array) != napi_ok) {
                fail();
                return;
            }
            if (napi_set_named_property(env, value, "data", array) != napi_ok && !pending) {
                fail();
                return;
            }
        }
        if (!pending && event->type != "failed") {
            // The worker may have retired this generation during array creation.
            std::lock_guard lock(peer.mutex_);
            if (peer.stopped_ || peer.failed_) return;
        }
        if (napi_call_function(env, receiver, callback, 1, &value, nullptr) != napi_ok) fail();
    }

    std::mutex mutex_;
    std::map<int, bool> channels_;
    int track_ = -1;
    std::shared_ptr<MediaTrack> media_;
    std::optional<MediaQueue> mediaQueue_;
    napi_threadsafe_function events_ = nullptr;
    size_t queued_ = 0;
    size_t bytes_ = 0;
    bool failed_ = false;
    bool stopped_ = false;
};

bool ReadString(napi_env env, napi_value value, size_t maximum, std::string& result)
{
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || !size || size > maximum) return false;
    result.resize(size);
    return napi_get_value_string_utf8(env, value, result.data(), size + 1, &size) == napi_ok &&
        size == result.size() && result.find('\0') == std::string::npos;
}

enum class Method { Channel, Media, Side, Offer, Answer, Candidate, Send, Buffered, CloseChannel, Close };

template<Method method, size_t count>
napi_value Invoke(napi_env env, napi_callback_info info)
{
    napi_value receiver, args[3]{};
    size_t argc = 3;
    bool tagged = false;
    void* pointer = nullptr;
    if (napi_get_cb_info(env, info, &argc, args, &receiver, nullptr) != napi_ok || argc != count ||
        napi_check_object_type_tag(env, receiver, &PeerTag, &tagged) != napi_ok || !tagged ||
        napi_unwrap(env, receiver, &pointer) != napi_ok || !pointer) return Error(env);
    const Owner& peer = *static_cast<Owner*>(pointer);
    napi_value none;
    napi_get_undefined(env, &none);
    if (method == Method::Close) {
        peer->Stop();
        return none;
    }
    if (Find(peer->id) != peer) return Error(env);
    std::string text, mid;
    switch (method) {
        case Method::Channel: {
            if (!ReadString(env, args[0], 64, text)) return Error(env);
            int dc = rtcCreateDataChannel(peer->id, text.c_str());
            return Number(env, peer->Bind(dc, false) ? dc : -1);
        }
        case Method::Media:
            return Boolean(env, peer->OpenMedia());
        case Method::Side: {
            auto media = peer->Media();
            napi_typedarray_type type;
            void* data = nullptr;
            size_t size = 0;
            return Boolean(env, media &&
                napi_get_typedarray_info(env, args[0], &type, &size, &data, nullptr, nullptr) == napi_ok &&
                type == napi_uint8_array && media->SendSide(static_cast<uint8_t*>(data), size));
        }
        case Method::Offer:
            return Boolean(env, rtcSetLocalDescription(peer->id, "offer") == 0);
        case Method::Answer:
            return Boolean(env, ReadString(env, args[0], 16384, text) &&
                rtcSetRemoteDescription(peer->id, text.c_str(), "answer") == 0);
        case Method::Candidate:
            return Boolean(env, ReadString(env, args[0], 512, text) && ReadString(env, args[1], 64, mid) &&
                rtcAddRemoteCandidate(peer->id, text.c_str(), mid.c_str()) == 0);
        default:
            break;
    }
    int32_t dc = -1;
    double raw = -1;
    if (napi_get_value_int32(env, args[0], &dc) != napi_ok ||
        napi_get_value_double(env, args[0], &raw) != napi_ok || dc != raw) return Error(env);
    if (method == Method::CloseChannel) {
        peer->CloseChannel(dc);
        return none;
    }
    if (method == Method::Buffered) return Number(env, peer->Owns(dc) ? rtcGetBufferedAmount(dc) : -1);
    size_t size = 0;
    napi_typedarray_type type;
    void* data = nullptr;
    return Boolean(env, peer->Owns(dc) && rtcIsOpen(dc) &&
        napi_get_typedarray_info(env, args[1], &type, &size, &data, nullptr, nullptr) == napi_ok &&
        type == napi_uint8_array && data && size > 0 && size <= MaxFrame &&
        rtcSendMessage(dc, static_cast<const char*>(data), static_cast<int>(size)) == 0);
}

} // namespace

napi_value CreatePeer(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3]{};
    uint32_t count = 0;
    napi_valuetype type;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        napi_get_array_length(env, args[0], &count) != napi_ok || count > 3 ||
        napi_typeof(env, args[1], &type) != napi_ok || type != napi_function) return Error(env);
    std::vector<std::string> urls(count);
    std::vector<const char*> servers;
    for (uint32_t i = 0; i < count; ++i) {
        napi_value item;
        if (napi_get_element(env, args[0], i, &item) != napi_ok || !ReadString(env, item, 256, urls[i]) ||
            !PlainStun(urls[i])) return Error(env);
        servers.push_back(urls[i].c_str());
    }
    rtcConfiguration config{};
    config.iceServers = servers.data();
    config.iceServersCount = static_cast<int>(count);
    config.disableAutoNegotiation = true;
    config.maxMessageSize = 262144;
    const int id = rtcCreatePeerConnection(&config);
    if (id < 0) return Error(env);
    auto peer = std::make_unique<Owner>(std::make_shared<Peer>(id));
    napi_property_descriptor methods[] = {
        {"createChannel", nullptr, Invoke<Method::Channel, 1>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"openMedia", nullptr, Invoke<Method::Media, 0>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sendSide", nullptr, Invoke<Method::Side, 1>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"offer", nullptr, Invoke<Method::Offer, 0>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"answer", nullptr, Invoke<Method::Answer, 1>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"candidate", nullptr, Invoke<Method::Candidate, 2>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"send", nullptr, Invoke<Method::Send, 2>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"bufferedAmount", nullptr, Invoke<Method::Buffered, 1>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"closeChannel", nullptr, Invoke<Method::CloseChannel, 1>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Invoke<Method::Close, 0>, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    auto finalize = [](napi_env, void* pointer, void*) {
        std::unique_ptr<Owner> owner(static_cast<Owner*>(pointer));
        (*owner)->Stop();
    };
    napi_value result;
    if (!(*peer)->Start(env, args[1]) || napi_create_object(env, &result) != napi_ok ||
        napi_type_tag_object(env, result, &PeerTag) != napi_ok ||
        napi_define_properties(env, result, std::size(methods), methods) != napi_ok ||
        napi_wrap(env, result, peer.get(), finalize, nullptr, nullptr) != napi_ok) {
        (*peer)->Stop();
        return Error(env);
    }
    peer.release();
    return result;
}

} // namespace yuyu::rd
