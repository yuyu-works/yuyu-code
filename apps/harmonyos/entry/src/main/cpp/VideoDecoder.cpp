#include "VideoDecoder.h"
#include "Avc.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <mutex>
#include <pthread.h>
#include <unordered_set>
#include <utility>

#include <multimedia/player_framework/native_avbuffer.h>
#include <multimedia/player_framework/native_avcapability.h>
#include <multimedia/player_framework/native_avcodec_videodecoder.h>
#include <multimedia/player_framework/native_avformat.h>
#include <native_window/external_window.h>

namespace yuyu::rd {
namespace {

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

constexpr size_t kMaxPackets = 6;
constexpr size_t kMaxBytes = 12 * 1024 * 1024;
constexpr auto kOutputTimeout = 2s;

// Only workers touch the window API. A closing codec keeps its surface
// until the driver has released both the codec and the native window.
std::mutex windowMutex;
std::condition_variable windowReleased;
std::unordered_set<uint64_t> activeSurfaces;

int PictureSize(OH_AVFormat* format, const char* size, const char* start, const char* end, int fallback)
{
    int32_t value = 0, first = 0, last = 0;
    if (OH_AVFormat_GetIntValue(format, start, &first) && OH_AVFormat_GetIntValue(format, end, &last) &&
        first >= 0 && last > first && last < 8192) {
        return last - first + 1;
    }
    return OH_AVFormat_GetIntValue(format, size, &value) && value > 0 && value <= 8192 ? value : fallback;
}

} // namespace

// Only the worker touches the window, codec and its buffers. The JS thread
// exchanges owned packets and snapshots, never callbacks from a codec thread.
struct VideoDecoder::State {
    std::mutex mutex;
    std::condition_variable wake;
    std::atomic<bool> stopping{false};
    bool stopped = false;
    std::deque<Packet> queue;
    size_t bytes = 0;
    bool waitingForKey = true;
    DecoderStatus status;

    uint64_t surfaceId;
    OHNativeWindow* window = nullptr;
    OH_AVCodec* codec = nullptr;
    AvcConfig config;
    int width = 1280;
    int height = 720;
    int failures = 0;
    bool codecOpened = false;
    int64_t pts = 0;
    size_t outstanding = 0;
    Clock::time_point outputDeadline{};
    // Use the decoder's existing completion count. Only one timed picture
    // can be outstanding and only the media viewer requests these samples.
    struct Sample {
        uint32_t seq;
        size_t remaining;
        Clock::time_point start;
    };
    std::optional<Sample> sample;
    Clock::time_point nextSample{};

    const DecoderInput input;

    State(uint64_t id, DecoderInput mode) : surfaceId(id), input(mode) {}

    const char* Mime() const
    {
        return input == DecoderInput::DeviceHevc ? OH_AVCODEC_MIMETYPE_VIDEO_HEVC : OH_AVCODEC_MIMETYPE_VIDEO_AVC;
    }

    bool AcquireWindow()
    {
        std::unique_lock lock(windowMutex);
        // When reusing the same surface, wait here instead of blocking the UI in Close.
        if (!windowReleased.wait_for(lock, 300ms, [&] {
                return stopping || !activeSurfaces.count(surfaceId);
            }) || stopping) return false;
        if (OH_NativeWindow_CreateNativeWindowFromSurfaceId(surfaceId, &window) != 0 || !window) return false;
        activeSurfaces.insert(surfaceId);
        return true;
    }

    void ResetCodec()
    {
        if (codec) {
            OH_VideoDecoder_Stop(codec);
            OH_VideoDecoder_Destroy(codec);
            codec = nullptr;
        }
        outstanding = 0;
        sample.reset();
    }

    bool Start(const char* name, bool lowLatency)
    {
        if (stopping) return false;
        const char* mime = Mime();
        auto* candidate = name ? OH_VideoDecoder_CreateByName(name) : OH_VideoDecoder_CreateByMime(mime);
        if (!candidate) return false;

        auto* format = OH_AVFormat_CreateVideoFormat(mime, width, height);
        bool configured = format && OH_AVFormat_SetIntValue(format, OH_MD_KEY_ENABLE_SYNC_MODE, 1) &&
            (!lowLatency || OH_AVFormat_SetIntValue(format, OH_MD_KEY_VIDEO_ENABLE_LOW_LATENCY, 1)) &&
            OH_VideoDecoder_Configure(candidate, format) == AV_ERR_OK;
        if (format) OH_AVFormat_Destroy(format);
        if (!configured || stopping || OH_VideoDecoder_SetSurface(candidate, window) != AV_ERR_OK ||
            OH_VideoDecoder_Prepare(candidate) != AV_ERR_OK || OH_VideoDecoder_Start(candidate) != AV_ERR_OK) {
            OH_VideoDecoder_Destroy(candidate);
            return false;
        }
        codec = candidate;
        codecOpened = true;
        return true;
    }

    bool Open()
    {
        const char* mime = Mime();
        if (failures < 2) {
            auto* hw = OH_AVCodec_GetCapabilityByCategory(mime, false, HARDWARE);
            const char* name = hw ? OH_AVCapability_GetName(hw) : nullptr;
            if (name && OH_AVCapability_IsVideoSizeSupported(hw, width, height)) {
                if (failures == 0 && OH_AVCapability_IsFeatureSupported(hw, VIDEO_LOW_LATENCY) &&
                    Start(name, true)) return true;
                if (Start(name, false)) return true;
            }
        }
        auto* sw = OH_AVCodec_GetCapabilityByCategory(mime, false, SOFTWARE);
        const char* name = sw ? OH_AVCapability_GetName(sw) : nullptr;
        return (name && Start(name, false)) || Start(nullptr, false);
    }

    void SizeChanged()
    {
        auto* format = OH_VideoDecoder_GetOutputDescription(codec);
        if (!format) return;
        int w = PictureSize(format, OH_MD_KEY_VIDEO_PIC_WIDTH, OH_MD_KEY_VIDEO_CROP_LEFT,
                            OH_MD_KEY_VIDEO_CROP_RIGHT, width);
        int h = PictureSize(format, OH_MD_KEY_VIDEO_PIC_HEIGHT, OH_MD_KEY_VIDEO_CROP_TOP,
                            OH_MD_KEY_VIDEO_CROP_BOTTOM, height);
        OH_AVFormat_Destroy(format);
        std::lock_guard lock(mutex);
        status.width = w;
        status.height = h;
    }

    bool Drain()
    {
        uint32_t newest = 0, completed = 0;
        bool ready = false;
        while (!stopping) {
            uint32_t index = 0;
            auto rc = OH_VideoDecoder_QueryOutputBuffer(codec, &index, 0);
            if (rc == AV_ERR_TRY_AGAIN_LATER) break;
            if (rc == AV_ERR_STREAM_CHANGED) {
                SizeChanged();
                continue;
            }
            if (rc != AV_ERR_OK) return false;
            if (outstanding) {
                --outstanding;
                ++completed;
            }
            if (ready && OH_VideoDecoder_FreeOutputBuffer(codec, newest) != AV_ERR_OK) return false;
            newest = index;
            ready = true;
        }
        if (!ready) return true;
        if (stopping) return OH_VideoDecoder_FreeOutputBuffer(codec, newest) == AV_ERR_OK;
        if (OH_VideoDecoder_RenderOutputBuffer(codec, newest) != AV_ERR_OK) return false;
        outputDeadline = Clock::now() + kOutputTimeout;
        failures = 0;
        std::lock_guard lock(mutex);
        ++status.rendered;
        status.completed += completed;
        if (sample && completed >= sample->remaining) {
            const auto now = Clock::now();
            status.decodedSeq = sample->seq;
            status.decodeMs = static_cast<uint32_t>(
                std::chrono::duration_cast<std::chrono::milliseconds>(now - sample->start).count());
            nextSample = now + 500ms;
            sample.reset();
        } else if (sample) sample->remaining -= completed;
        return true;
    }

    bool Send(const Packet* frame)
    {
        uint32_t index = 0;
        const auto deadline = Clock::now() + 100ms;
        while (!stopping) {
            auto rc = OH_VideoDecoder_QueryInputBuffer(codec, &index, 2000);
            if (rc == AV_ERR_OK) break;
            if (rc != AV_ERR_TRY_AGAIN_LATER || Clock::now() >= deadline || !Drain()) return false;
        }
        if (stopping) return false;
        auto* buffer = OH_VideoDecoder_GetInputBuffer(codec, index);
        int32_t capacity = buffer ? OH_AVBuffer_GetCapacity(buffer) : 0;
        uint8_t* dst = buffer ? OH_AVBuffer_GetAddr(buffer) : nullptr;
        if (capacity <= 0 || !dst) return false;
        OH_AVCodecBufferAttr attr{};
        if (frame) {
            size_t size = frame->payload.size();
            if (input == DecoderInput::DesktopAvcc) {
                size = WriteAnnexB(frame->payload, config.lengthSize, dst, capacity);
            } else {
                if (size > static_cast<size_t>(capacity)) return false;
                std::memcpy(dst, frame->payload.data(), size);
            }
            if (!size) return false;
            pts = NextPts(pts, frame->timestampUs);
            attr.pts = pts;
            attr.size = static_cast<int32_t>(size);
            attr.flags = frame->kind == FrameKind::Key ? AVCODEC_BUFFER_FLAGS_SYNC_FRAME : AVCODEC_BUFFER_FLAGS_NONE;
        } else {
            if (config.annexB.size() > static_cast<size_t>(capacity)) return false;
            std::memcpy(dst, config.annexB.data(), config.annexB.size());
            attr.size = static_cast<int32_t>(config.annexB.size());
            attr.flags = AVCODEC_BUFFER_FLAGS_CODEC_DATA;
        }
        return OH_AVBuffer_SetBufferAttr(buffer, &attr) == AV_ERR_OK &&
               OH_VideoDecoder_PushInputBuffer(codec, index) == AV_ERR_OK;
    }

    bool Decode(const Packet& packet)
    {
        if (packet.width && packet.height && (packet.width != width || packet.height != height)) {
            width = packet.width;
            height = packet.height;
            ResetCodec();
        }
        if (packet.kind == FrameKind::Config) {
            if (input != DecoderInput::DesktopAvcc) {
                // Device streams arrive validated and converted to Annex B, including the parameter sets.
                config.annexB = packet.payload;
                return true;
            }
            AvcConfig next;
            if (!ParseAvcConfig(packet.payload, next)) {
                config = {};
                return false;
            }
            if (next.annexB != config.annexB) ResetCodec();
            config = std::move(next);
            return true;
        }
        if (!codec) {
            if (packet.kind != FrameKind::Key || config.annexB.empty() || !Open() || !Send(nullptr)) return false;
            std::lock_guard lock(mutex);
            status.width = width;
            status.height = height;
        }
        const auto start = packet.sampleSeq && !sample ? Clock::now() : Clock::time_point{};
        if (!Send(&packet)) return false;
        if (++outstanding == 1) outputDeadline = Clock::now() + kOutputTimeout;
        if (packet.sampleSeq && !sample && start >= nextSample) sample = Sample{*packet.sampleSeq, outstanding, start};
        return true;
    }

    // A lost delta invalidates subsequent deltas. Retain any newer codec
    // configuration queued during the failure for the next keyframe.
    void DropPictures()
    {
        while (!queue.empty() && queue.back().kind != FrameKind::Config) {
            bytes -= queue.back().payload.size();
            queue.pop_back();
        }
        waitingForKey = true;
        status.needsKeyframe = true;
    }

    void Run()
    {
        if (AcquireWindow()) {
            while (!stopping) {
                Packet packet{};
                {
                    std::unique_lock lock(mutex);
                    auto ready = [&] { return stopping || !queue.empty(); };
                    if (outstanding) {
                        wake.wait_for(lock, 3ms, ready);
                    } else {
                        wake.wait(lock, ready);
                    }
                    if (stopping) break;
                    if (!queue.empty()) {
                        packet = std::move(queue.front());
                        queue.pop_front();
                        bytes -= packet.payload.size();
                    }
                }
                bool ok = packet.payload.empty() || Decode(packet);
                if (ok && codec) ok = Drain();
                if (ok && (!outstanding || Clock::now() < outputDeadline)) {
                    continue;
                }
                ResetCodec();
                if (input != DecoderInput::DesktopAvcc && !codecOpened) break;
                if (++failures >= 3) break;
                std::lock_guard lock(mutex);
                DropPictures();
            }
            ResetCodec();
            std::lock_guard windowLock(windowMutex);
            OH_NativeWindow_DestroyNativeWindow(window);
            activeSurfaces.erase(surfaceId);
            windowReleased.notify_all();
        }
        std::lock_guard lock(mutex);
        queue.clear();
        status.unavailable = !stopping;
        stopped = true;
    }
};

VideoDecoder::VideoDecoder(uint64_t surfaceId, DecoderInput input) : state_(std::make_shared<State>(surfaceId, input))
{
    // A stalled driver must not block surface destruction indefinitely. The
    // worker retains the window and state until the last SDK call returns.
    auto* owner = new std::shared_ptr<State>(state_);
    pthread_t thread;
    auto run = [](void* context) -> void* {
        std::unique_ptr<std::shared_ptr<State>> owner(static_cast<std::shared_ptr<State>*>(context));
        (*owner)->Run();
        return nullptr;
    };
    if (pthread_create(&thread, nullptr, run, owner) == 0) {
        pthread_detach(thread);
    } else {
        delete owner;
        state_->stopped = true;
        state_->status.unavailable = true;
    }
}

VideoDecoder::~VideoDecoder()
{
    Close();
}

bool VideoDecoder::Submit(Packet packet)
{
    auto& s = *state_;
    std::lock_guard lock(s.mutex);
    if (s.stopping || s.stopped) return false;
    if (packet.kind == FrameKind::Config) {
        s.queue.clear();
        s.bytes = 0;
        s.waitingForKey = true;
    }
    if (s.queue.size() >= kMaxPackets || packet.payload.size() > kMaxBytes - s.bytes) {
        s.DropPictures();
    }
    if (packet.kind == FrameKind::Delta && s.waitingForKey) return false;
    if (packet.kind == FrameKind::Key) {
        s.waitingForKey = false;
        s.status.needsKeyframe = false;
    }
    s.bytes += packet.payload.size();
    s.queue.push_back(std::move(packet));
    s.wake.notify_one();
    return true;
}

DecoderStatus VideoDecoder::Poll()
{
    auto& s = *state_;
    std::lock_guard lock(s.mutex);
    DecoderStatus snapshot = s.status;
    s.status.decodedSeq.reset();
    snapshot.depth = s.queue.size();
    s.status.needsKeyframe = false;
    return snapshot;
}

void VideoDecoder::Close()
{
    auto& s = *state_;
    if (s.stopping.exchange(true)) return;
    std::lock_guard lock(s.mutex);
    s.wake.notify_one();
    windowReleased.notify_all();
}

} // namespace yuyu::rd
