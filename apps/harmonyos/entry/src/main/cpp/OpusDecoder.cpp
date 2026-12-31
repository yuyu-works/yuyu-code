#include "OpusDecoder.h"

#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <iterator>
#include <memory>
#include <mutex>
#include <pthread.h>
#include <utility>
#include <vector>

#include <multimedia/player_framework/native_avbuffer.h>
#include <multimedia/player_framework/native_avcapability.h>
#include <multimedia/player_framework/native_avcodec_audiocodec.h>
#include <multimedia/player_framework/native_avformat.h>

namespace yuyu::rd {
namespace {

constexpr napi_type_tag OpusTag{0x9f43b8d415df49b6ULL, 0x8e02098e37246bb8ULL};
constexpr int SampleRate = 48000;
constexpr int Channels = 2;
constexpr int MaxPayload = 1275;
constexpr int FrameBytes = 960 * Channels * sizeof(int16_t);
constexpr int64_t FrameUs = 20000;
constexpr int64_t CodecTimeoutUs = 250000;
constexpr size_t MaxPackets = 10;
constexpr uint32_t Discontinuity = 1;

bool Supported()
{
    auto* capability = OH_AVCodec_GetCapability(OH_AVCODEC_MIMETYPE_AUDIO_OPUS, false);
    OH_AVRange channels{};
    const int32_t* rates = nullptr;
    uint32_t count = 0;
    return capability && OH_AVCapability_GetAudioChannelCountRange(capability, &channels) == AV_ERR_OK &&
        channels.minVal <= Channels && channels.maxVal >= Channels &&
        OH_AVCapability_GetAudioSupportedSampleRates(capability, &rates, &count) == AV_ERR_OK &&
        rates && std::find(rates, rates + count, SampleRate) != rates + count;
}

struct Frame {
    uint32_t seq;
    uint32_t flags;
    double arrivalMs;
    std::vector<uint8_t> bytes;
    uint64_t generation = 0;
};

// Only the worker calls the codec. There is exactly one packet in flight, so no
// codec buffer or timestamp needs to cross threads to match PCM to a sequence.
class Codec {
public:
    ~Codec()
    {
        if (codec_) {
            OH_AudioCodec_Stop(codec_);
            OH_AudioCodec_Destroy(codec_);
        }
    }

    bool Start()
    {
        auto* mime = OH_AVCODEC_MIMETYPE_AUDIO_OPUS;
        codec_ = OH_AudioCodec_CreateByMime(mime, false);
        if (!codec_) return false;
        auto* format = OH_AVFormat_CreateAudioFormat(mime, SampleRate, Channels);
        if (!format) return false;
        bool configured = OH_AVFormat_SetIntValue(format, OH_MD_KEY_ENABLE_SYNC_MODE, 1) &&
            OH_AVFormat_SetIntValue(format, OH_MD_KEY_AUDIO_SAMPLE_FORMAT, SAMPLE_S16LE) &&
            OH_AVFormat_SetIntValue(format, OH_MD_KEY_MAX_INPUT_SIZE, MaxPayload) &&
            OH_AudioCodec_Configure(codec_, format) == AV_ERR_OK;
        OH_AVFormat_Destroy(format);
        return configured && OH_AudioCodec_Prepare(codec_) == AV_ERR_OK &&
            OH_AudioCodec_Start(codec_) == AV_ERR_OK;
    }

    bool Decode(Frame& frame)
    {
        uint32_t index = 0;
        if (OH_AudioCodec_QueryInputBuffer(codec_, &index, CodecTimeoutUs) != AV_ERR_OK) return false;
        auto* input = OH_AudioCodec_GetInputBuffer(codec_, index);
        auto* dst = input ? OH_AVBuffer_GetAddr(input) : nullptr;
        OH_AVCodecBufferAttr attr{};
        attr.size = static_cast<int32_t>(frame.bytes.size());
        attr.pts = pts_;
        if (!dst || OH_AVBuffer_GetCapacity(input) < attr.size) return false;
        std::memcpy(dst, frame.bytes.data(), frame.bytes.size());
        if (OH_AVBuffer_SetBufferAttr(input, &attr) != AV_ERR_OK ||
            OH_AudioCodec_PushInputBuffer(codec_, index) != AV_ERR_OK) return false;
        pts_ += FrameUs;

        auto rc = OH_AudioCodec_QueryOutputBuffer(codec_, &index, CodecTimeoutUs);
        if (rc == AV_ERR_STREAM_CHANGED && SameFormat()) {
            rc = OH_AudioCodec_QueryOutputBuffer(codec_, &index, CodecTimeoutUs);
        }
        if (rc != AV_ERR_OK) return false;
        auto* output = OH_AudioCodec_GetOutputBuffer(codec_, index);
        auto* src = output ? OH_AVBuffer_GetAddr(output) : nullptr;
        const bool valid = src && OH_AVBuffer_GetBufferAttr(output, &attr) == AV_ERR_OK &&
            attr.size == FrameBytes && attr.offset >= 0 &&
            static_cast<int64_t>(attr.offset) + attr.size <= OH_AVBuffer_GetCapacity(output);
        if (valid) frame.bytes.assign(src + attr.offset, src + attr.offset + attr.size);
        return OH_AudioCodec_FreeOutputBuffer(codec_, index) == AV_ERR_OK && valid;
    }

private:
    bool SameFormat()
    {
        auto* format = OH_AudioCodec_GetOutputDescription(codec_);
        if (!format) return false;
        int32_t value;
        auto matches = [&](const char* key, int32_t expected) {
            return !OH_AVFormat_GetIntValue(format, key, &value) || value == expected;
        };
        const bool same = matches(OH_MD_KEY_AUD_CHANNEL_COUNT, Channels) &&
            matches(OH_MD_KEY_AUD_SAMPLE_RATE, SampleRate) && matches(OH_MD_KEY_AUDIO_SAMPLE_FORMAT, SAMPLE_S16LE);
        OH_AVFormat_Destroy(format);
        return same;
    }

    OH_AVCodec* codec_ = nullptr;
    int64_t pts_ = 0;
};

class Decoder;
using Owner = std::shared_ptr<Decoder>;

class Decoder final : public std::enable_shared_from_this<Decoder> {
public:
    bool Start(napi_env env, napi_value callback)
    {
        auto context = std::make_unique<Owner>(shared_from_this());
        auto finalize = [](napi_env, void* ptr, void*) {
            std::unique_ptr<Owner> owner(static_cast<Owner*>(ptr));
            (*owner)->Close(false);
        };
        napi_value name;
        if (napi_create_string_utf8(env, "YuyuOpus", NAPI_AUTO_LENGTH, &name) != napi_ok ||
            napi_create_threadsafe_function(env, callback, nullptr, name, 0, 1, context.get(), finalize,
                context.get(), Dispatch, &events_) != napi_ok) return false;
        context.release();

        auto run = [](void* ptr) -> void* {
            std::unique_ptr<Owner> owner(static_cast<Owner*>(ptr));
            (*owner)->Run();
            return nullptr;
        };
        auto* worker = new Owner(shared_from_this());
        pthread_t thread;
        if (pthread_create(&thread, nullptr, run, worker) != 0) {
            delete worker;
            return false;
        }
        pthread_detach(thread);
        return true;
    }

    void Close(bool release = true)
    {
        napi_threadsafe_function events;
        {
            std::lock_guard lock(mutex_);
            events = std::exchange(events_, nullptr);
            input_.clear();
            output_.clear();
            wake_.notify_one();
        }
        if (release && events) napi_release_threadsafe_function(events, napi_tsfn_release);
    }

    bool Submit(Frame frame)
    {
        std::lock_guard lock(mutex_);
        if (!events_ || failed_) return false;
        if (frame.flags & Discontinuity) {
            ++generation_;
            input_.clear();
            output_.clear();
        }
        frame.generation = generation_;
        Push(input_, std::move(frame));
        wake_.notify_one();
        return true;
    }

private:
    // Keep the latest 200 ms even if the decoder or ArkUI stalls. Tell the
    // jitter buffer to start fresh rather than treating overflow as loss.
    static void Push(std::deque<Frame>& queue, Frame frame)
    {
        queue.push_back(std::move(frame));
        if (queue.size() > MaxPackets) {
            queue.pop_front();
            queue.front().flags |= Discontinuity;
        }
    }

    void Run()
    {
        std::unique_ptr<Codec> codec;
        uint64_t generation = 0;
        for (;;) {
            Frame frame;
            {
                std::unique_lock lock(mutex_);
                wake_.wait(lock, [this] { return !events_ || !input_.empty(); });
                if (!events_) return;
                frame = std::move(input_.front());
                input_.pop_front();
            }
            // A discontinuity may mark a newly started encoder. Retire the old
            // predictor here, outside the lock, along with any stale failure.
            if (generation != frame.generation) {
                codec.reset();
                generation = frame.generation;
            }
            if (!codec) {
                codec = std::make_unique<Codec>();
                if (!codec->Start()) codec.reset();
            }
            const bool ok = codec && codec->Decode(frame);
            std::lock_guard lock(mutex_);
            if (!events_) return;
            if (frame.generation != generation_) continue;
            if (!ok) {
                failed_ = true;
                input_.clear();
                output_.clear();
                frame.bytes.clear();
            }
            Push(output_, std::move(frame));
            // One outstanding notification bounds the native-to-ArkTS queue.
            if (!scheduled_) {
                auto status = napi_call_threadsafe_function(events_, this, napi_tsfn_nonblocking);
                if (status != napi_ok) {
                    if (status == napi_closing) events_ = nullptr;
                    failed_ = true;
                    return;
                }
                scheduled_ = true;
            }
            if (failed_) return;
        }
    }

    static void Dispatch(napi_env env, napi_value callback, void* context, void*)
    {
        if (!env || !callback) return;
        const Owner owner = *static_cast<Owner*>(context);
        std::deque<Frame> frames;
        {
            std::lock_guard lock(owner->mutex_);
            owner->scheduled_ = false;
            frames.swap(owner->output_);
        }
        for (const auto& frame : frames) {
            {
                std::lock_guard lock(owner->mutex_);
                if (!owner->events_) return;
                if (!frame.bytes.empty() && frame.generation != owner->generation_) continue;
            }
            napi_value args[4], buffer, receiver;
            void* dest = nullptr;
            const size_t size = frame.bytes.size();
            if (napi_get_undefined(env, &receiver) != napi_ok ||
                napi_create_uint32(env, frame.seq, &args[0]) != napi_ok ||
                napi_create_uint32(env, frame.flags, &args[1]) != napi_ok ||
                napi_create_double(env, frame.arrivalMs, &args[2]) != napi_ok ||
                napi_create_arraybuffer(env, size, &dest, &buffer) != napi_ok || (size && !dest) ||
                napi_create_typedarray(env, napi_int16_array, size / sizeof(int16_t), buffer, 0, &args[3]) != napi_ok) {
                owner->Close();
                return;
            }
            if (size) std::memcpy(dest, frame.bytes.data(), size);
            if (napi_call_function(env, receiver, callback, std::size(args), args, nullptr) != napi_ok) {
                owner->Close();
                return;
            }
        }
    }

    std::mutex mutex_;
    std::condition_variable wake_;
    std::deque<Frame> input_;
    std::deque<Frame> output_;
    napi_threadsafe_function events_ = nullptr;
    uint64_t generation_ = 0;
    bool scheduled_ = false;
    bool failed_ = false;
};

napi_value Error(napi_env env)
{
    napi_throw_error(env, nullptr, "Invalid or unavailable Opus decoder");
    return nullptr;
}

enum class Method { Submit, Close };

template<Method method>
napi_value Invoke(napi_env env, napi_callback_info info)
{
    napi_value self, args[5], result;
    size_t argc = std::size(args);
    void* ptr = nullptr;
    bool tagged = false;
    if (napi_get_cb_info(env, info, &argc, args, &self, nullptr) != napi_ok ||
        napi_check_object_type_tag(env, self, &OpusTag, &tagged) != napi_ok || !tagged ||
        napi_unwrap(env, self, &ptr) != napi_ok || !ptr) return Error(env);
    const Owner& owner = *static_cast<Owner*>(ptr);
    if (method == Method::Close) {
        owner->Close();
        napi_get_undefined(env, &result);
        return result;
    }
    double seq, flags, arrivalMs;
    napi_typedarray_type type;
    size_t size;
    void* data = nullptr;
    if (argc != 4 || napi_get_value_double(env, args[0], &seq) != napi_ok ||
        seq < 0 || seq > UINT32_MAX || std::trunc(seq) != seq ||
        napi_get_value_double(env, args[1], &flags) != napi_ok ||
        flags < 0 || flags > UINT8_MAX || std::trunc(flags) != flags ||
        napi_get_value_double(env, args[2], &arrivalMs) != napi_ok || arrivalMs < 0 || !std::isfinite(arrivalMs) ||
        napi_get_typedarray_info(env, args[3], &type, &size, &data, nullptr, nullptr) != napi_ok ||
        type != napi_uint8_array || !data || !size || size > MaxPayload) return Error(env);
    const auto* bytes = static_cast<const uint8_t*>(data);
    bool accepted = owner->Submit({static_cast<uint32_t>(seq), static_cast<uint32_t>(flags),
        arrivalMs, {bytes, bytes + size}});
    napi_get_boolean(env, accepted, &result);
    return result;
}

} // namespace

napi_value SupportsOpus(napi_env env, napi_callback_info)
{
    napi_value result;
    napi_get_boolean(env, Supported(), &result);
    return result;
}

napi_value CreateOpusDecoder(napi_env env, napi_callback_info info)
{
    napi_value args[2], result;
    size_t count = std::size(args);
    napi_valuetype type;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
        napi_typeof(env, args[0], &type) != napi_ok || type != napi_function) return Error(env);
    auto owner = std::make_unique<Owner>(std::make_shared<Decoder>());
    napi_property_descriptor methods[] = {
        {"submit", nullptr, Invoke<Method::Submit>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Invoke<Method::Close>, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    auto finalize = [](napi_env, void* ptr, void*) {
        std::unique_ptr<Owner> ref(static_cast<Owner*>(ptr));
        (*ref)->Close();
    };
    if (napi_create_object(env, &result) != napi_ok ||
        napi_type_tag_object(env, result, &OpusTag) != napi_ok ||
        napi_define_properties(env, result, std::size(methods), methods) != napi_ok ||
        !(*owner)->Start(env, args[0]) ||
        napi_wrap(env, result, owner.get(), finalize, nullptr, nullptr) != napi_ok) {
        (*owner)->Close();
        return Error(env);
    }
    owner.release();
    return result;
}

} // namespace yuyu::rd
