#pragma once

#include <napi/native_api.h>

namespace yuyu::rd {
napi_value SupportsOpus(napi_env env, napi_callback_info info);
napi_value CreateOpusDecoder(napi_env env, napi_callback_info info);
} // namespace yuyu::rd
