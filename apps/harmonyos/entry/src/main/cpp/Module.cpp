#include "DesktopCoast.h"
#include "OpusDecoder.h"
#include "Peer.h"
#include "VideoDecoder.h"

#include <charconv>
#include <cmath>
#include <iterator>
#include <memory>
#include <napi/native_api.h>

namespace yuyu::rd {
namespace {

constexpr napi_type_tag VideoTag{0xca6ebf51455945d2ULL, 0xa05106b27841dff4ULL};

napi_value Error(napi_env env, const char* message)
{
    napi_throw_type_error(env, nullptr, message);
    return nullptr;
}

VideoDecoder* Receiver(napi_env env, napi_callback_info info, size_t count = 0, napi_value* args = nullptr,
    size_t* actual = nullptr)
{
    napi_value self;
    size_t argc = count;
    void* ptr = nullptr;
    bool tagged = false;
    if (napi_get_cb_info(env, info, &argc, args, &self, nullptr) != napi_ok || (!actual && argc != count) ||
        napi_check_object_type_tag(env, self, &VideoTag, &tagged) != napi_ok || !tagged ||
        napi_unwrap(env, self, &ptr) != napi_ok) {
        return nullptr;
    }
    if (actual) *actual = argc;
    return static_cast<VideoDecoder*>(ptr);
}

bool Integer(napi_env env, napi_value value, double limit, double& result)
{
    return napi_get_value_double(env, value, &result) == napi_ok &&
           result >= 0 && result <= limit && std::trunc(result) == result;
}

napi_value Submit(napi_env env, napi_callback_info info)
{
    napi_value args[6]{};
    size_t argc = 0;
    auto* decoder = Receiver(env, info, std::size(args), args, &argc);
    double kind, width, height, timestamp, seq = 0;
    napi_typedarray_type type;
    size_t size;
    void* data;
    if (!decoder || (argc != 5 && argc != 6) || !Integer(env, args[0], 3, kind) || kind == 0 ||
        (argc == 6 && !Integer(env, args[5], UINT32_MAX, seq)) ||
        !Integer(env, args[1], 8192, width) || !Integer(env, args[2], 8192, height) ||
        width * height > 16777216 || !Integer(env, args[3], 9007199254740991.0, timestamp) ||
        napi_get_typedarray_info(env, args[4], &type, &size, &data, nullptr, nullptr) != napi_ok ||
        type != napi_uint8_array || !data || size == 0 || size > 4 * 1024 * 1024) {
        return Error(env, "Invalid video packet");
    }

    // The typed array can be a slice of a larger transport buffer. Its lifetime ends here.
    const auto* bytes = static_cast<const uint8_t*>(data);
    auto accepted = decoder->Submit({static_cast<FrameKind>(static_cast<int>(kind)),
        static_cast<int>(width), static_cast<int>(height), static_cast<int64_t>(timestamp),
        {bytes, bytes + size}, argc == 6 ? std::optional<uint32_t>(static_cast<uint32_t>(seq)) : std::nullopt});
    napi_value result;
    if (accepted == SubmitResult::Overflow) napi_create_string_utf8(env, "overflow", NAPI_AUTO_LENGTH, &result);
    else napi_get_boolean(env, accepted == SubmitResult::Accepted, &result);
    return result;
}

napi_value Poll(napi_env env, napi_callback_info info)
{
    auto* decoder = Receiver(env, info);
    if (!decoder) return Error(env, "Invalid decoder");
    const auto status = decoder->Poll();
    napi_value result, value;
    napi_create_object(env, &result);
    auto number = [&](const char* name, uint32_t n) {
        napi_create_uint32(env, n, &value);
        napi_set_named_property(env, result, name, value);
    };
    number("depth", status.depth);
    number("width", status.width);
    number("height", status.height);
    number("rendered", status.rendered);
    number("completed", status.completed);
    if (status.decodedSeq) {
        number("decodedSeq", *status.decodedSeq);
        number("decodeMs", status.decodeMs);
    }
    napi_get_boolean(env, status.needsKeyframe, &value);
    napi_set_named_property(env, result, "needsKeyframe", value);
    napi_get_boolean(env, status.unavailable, &value);
    napi_set_named_property(env, result, "unavailable", value);
    return result;
}

napi_value Close(napi_env env, napi_callback_info info)
{
    auto* decoder = Receiver(env, info);
    if (!decoder) return Error(env, "Invalid decoder");
    decoder->Close();
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
}

napi_value CreateVideo(napi_env env, napi_callback_info info, bool device)
{
    char id[21];
    const size_t count = device ? 2 : 1;
    size_t argc = count, size = 0;
    napi_value args[2];
    bool hevc = false;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != count ||
        (device && napi_get_value_bool(env, args[1], &hevc) != napi_ok) ||
        napi_get_value_string_utf8(env, args[0], nullptr, 0, &size) != napi_ok || !size || size >= sizeof(id) ||
        napi_get_value_string_utf8(env, args[0], id, sizeof(id), &size) != napi_ok) {
        return Error(env, "Expected a surface ID");
    }
    uint64_t surfaceId = 0;
    auto parsed = std::from_chars(id, id + size, surfaceId);
    if (parsed.ec != std::errc{} || parsed.ptr != id + size || !surfaceId) {
        return Error(env, "Invalid surface ID");
    }
    napi_property_descriptor methods[] = {
        {"submit", nullptr, Submit, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"poll", nullptr, Poll, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_value result;
    const auto input = device ? (hevc ? DecoderInput::DeviceHevc : DecoderInput::DeviceAvc)
                              : DecoderInput::DesktopAvcc;
    auto decoder = std::make_unique<VideoDecoder>(surfaceId, input);
    auto finalize = [](napi_env, void* ptr, void*) { delete static_cast<VideoDecoder*>(ptr); };
    if (napi_create_object(env, &result) != napi_ok ||
        napi_type_tag_object(env, result, &VideoTag) != napi_ok ||
        napi_define_properties(env, result, 3, methods) != napi_ok ||
        napi_wrap(env, result, decoder.get(), finalize, nullptr, nullptr) != napi_ok) {
        return Error(env, "Could not create decoder");
    }
    decoder.release();
    return result;
}

napi_value Create(napi_env env, napi_callback_info info)
{
    return CreateVideo(env, info, false);
}

napi_value CreateDeviceDecoder(napi_env env, napi_callback_info info)
{
    return CreateVideo(env, info, true);
}

napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor methods[] = {
        {"createDecoder", nullptr, Create, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createDeviceDecoder", nullptr, CreateDeviceDecoder, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createPeer", nullptr, CreatePeer, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"supportsOpus", nullptr, SupportsOpus, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"createOpusDecoder", nullptr, CreateOpusDecoder, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"watchDesktopCoast", nullptr, WatchDesktopCoast, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, std::size(methods), methods);
    return exports;
}

} // namespace
} // namespace yuyu::rd

NAPI_MODULE(yuyu_rd_native, yuyu::rd::Init)
