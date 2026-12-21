#pragma once

#include <napi/native_api.h>

namespace yuyu::rd {
napi_value CreatePeer(napi_env env, napi_callback_info info);
} // namespace yuyu::rd
