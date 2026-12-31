#include "DesktopCoast.h"

#include <arkui/native_interface.h>
#include <arkui/native_node.h>
#include <arkui/native_node_napi.h>
#include <arkui/ui_input_event.h>
#include <cmath>
#include <cstdint>
#include <unordered_map>

namespace yuyu::rd {
namespace {

struct Watch {
    napi_env env = nullptr;
    napi_ref slot = nullptr;
    napi_ref stop = nullptr;
    ArkUI_NativeNodeAPI_1* api = nullptr;
    ArkUI_NodeContentHandle content = nullptr;
    ArkUI_NodeHandle node = nullptr;
    bool listening = false;
    bool registered = false;
    bool mounted = false;
    bool hooked = false;
};

// ArkUI dispatches node events on the UI thread. Give each subscription a
// distinct ID so a late event cannot target a reused node or a freed object.
thread_local int32_t nextId = 0;
thread_local std::unordered_map<int32_t, Watch> watches;

void Receive(ArkUI_NodeEvent* event)
{
    if (!event || OH_ArkUI_NodeEvent_GetEventType(event) != NODE_ON_COASTING_AXIS_EVENT) return;
    const auto found = watches.find(OH_ArkUI_NodeEvent_GetTargetId(event));
    if (found == watches.end() || found->second.node != OH_ArkUI_NodeEvent_GetNodeHandle(event)) return;
    auto* input = OH_ArkUI_NodeEvent_GetInputEvent(event);
    auto* axis = input ? OH_ArkUI_UIInputEvent_GetCoastingAxisEvent(input) : nullptr;
    if (!axis) return;
    const auto phase = OH_ArkUI_CoastingAxisEvent_GetPhase(axis);
    if (phase < ARKUI_COASTING_AXIS_EVENT_PHASE_BEGIN || phase > ARKUI_COASTING_AXIS_EVENT_PHASE_END) return;
    const bool end = phase == ARKUI_COASTING_AXIS_EVENT_PHASE_END;
    const double x = end ? 0 : OH_ArkUI_CoastingAxisEvent_GetDeltaX(axis);
    const double y = end ? 0 : OH_ArkUI_CoastingAxisEvent_GetDeltaY(axis);
    if (!std::isfinite(x) || !std::isfinite(y)) return;

    // Deliver in input order, including an immediate END when a click brakes
    // the scroll. The callback may unsubscribe, so keep no node data across it.
    const auto env = found->second.env;
    const auto stop = found->second.stop;
    napi_handle_scope scope;
    if (napi_open_handle_scope(env, &scope) != napi_ok) return;
    napi_value owner, callback, self, args[3], result;
    if (napi_get_reference_value(env, stop, &owner) == napi_ok && owner &&
        napi_get_named_property(env, owner, "listener", &callback) == napi_ok &&
        napi_get_undefined(env, &self) == napi_ok &&
        napi_create_int32(env, phase, &args[0]) == napi_ok &&
        napi_create_double(env, x, &args[1]) == napi_ok &&
        napi_create_double(env, y, &args[2]) == napi_ok &&
        napi_call_function(env, self, callback, 3, args, &result) == napi_pending_exception) {
        napi_value exception;
        napi_get_and_clear_last_exception(env, &exception);
    }
    napi_close_handle_scope(env, scope);
}

void Cleanup(void* token);

void Remove(void* token, bool shutdown = false)
{
    const auto found = watches.find(static_cast<int32_t>(reinterpret_cast<intptr_t>(token)));
    if (found == watches.end()) return;
    const Watch watch = found->second;
    watches.erase(found);
    if (watch.hooked && !shutdown) napi_remove_env_cleanup_hook(watch.env, Cleanup, token);
    if (watch.registered) watch.api->unregisterNodeEvent(watch.node, NODE_ON_COASTING_AXIS_EVENT);
    if (watch.listening) watch.api->removeNodeEventReceiver(watch.node, Receive);
    if (watch.mounted) OH_ArkUI_NodeContent_RemoveNode(watch.content, watch.node);
    if (watch.node) watch.api->disposeNode(watch.node);
    if (watch.stop) napi_delete_reference(watch.env, watch.stop);
    if (watch.slot) napi_delete_reference(watch.env, watch.slot);
}

void Cleanup(void* token)
{
    Remove(token, true);
}

napi_value Stop(napi_env env, napi_callback_info info)
{
    size_t argc = 0;
    void* token = nullptr;
    napi_value result;
    if (napi_get_cb_info(env, info, &argc, nullptr, nullptr, &token) == napi_ok) Remove(token);
    napi_get_undefined(env, &result);
    return result;
}

bool Mount(Watch& watch, int32_t id)
{
    // Event registration requires a native node. Its slot belongs to the
    // canvas and ordinary touch, axis and mouse events still reach the parent.
    auto* api = watch.api;
    auto node = api->createNode(ARKUI_NODE_STACK);
    if (!node) return false;
    watch.node = node;
    auto set = [&](ArkUI_NodeAttributeType name, ArkUI_NumberValue value) {
        const ArkUI_AttributeItem item{&value, 1, nullptr, nullptr};
        return api->setAttribute(node, name, &item) == ARKUI_ERROR_CODE_NO_ERROR;
    };
    ArkUI_NumberValue full{}, transparent{}, inaccessible{};
    full.f32 = 1.0f;
    transparent.i32 = ARKUI_HIT_TEST_MODE_TRANSPARENT;
    inaccessible.i32 = ARKUI_ACCESSIBILITY_MODE_DISABLED;
    if (!set(NODE_WIDTH_PERCENT, full) || !set(NODE_HEIGHT_PERCENT, full) ||
        !set(NODE_HIT_TEST_BEHAVIOR, transparent) || !set(NODE_ACCESSIBILITY_MODE, inaccessible)) return false;
    if (api->addNodeEventReceiver(node, Receive) != ARKUI_ERROR_CODE_NO_ERROR) return false;
    watch.listening = true;
    if (api->registerNodeEvent(node, NODE_ON_COASTING_AXIS_EVENT, id, nullptr) != ARKUI_ERROR_CODE_NO_ERROR) return false;
    watch.registered = true;
    if (OH_ArkUI_NodeContent_AddNode(watch.content, node) != ARKUI_ERROR_CODE_NO_ERROR) return false;
    watch.mounted = true;
    return true;
}

} // namespace

napi_value WatchDesktopCoast(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2], stop;
    napi_valuetype type;
    ArkUI_NodeContentHandle slot = nullptr;
    auto* api = static_cast<ArkUI_NativeNodeAPI_1*>(
        OH_ArkUI_QueryModuleInterfaceByName(ARKUI_NATIVE_NODE, "ArkUI_NativeNodeAPI_1"));
    if (!api || nextId == INT32_MAX || napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok ||
        argc != 2 || napi_typeof(env, args[1], &type) != napi_ok || type != napi_function ||
        napi_typeof(env, args[0], &type) != napi_ok || type != napi_object ||
        OH_ArkUI_GetNodeContentFromNapiValue(env, args[0], &slot) != ARKUI_ERROR_CODE_NO_ERROR || !slot) {
        napi_throw_type_error(env, nullptr, "Expected a desktop node slot and a coasting callback");
        return nullptr;
    }

    const auto id = ++nextId;
    // N-API treats callback data as opaque. It carries the same ID as the node event.
    auto* token = reinterpret_cast<void*>(static_cast<intptr_t>(id));
    auto& watch = watches[id];
    watch.env = env;
    watch.content = slot;
    watch.api = api;
    // The returned function owns the listener. A strong native callback
    // reference would pin the canvas that holds the unsubscribe function.
    const napi_property_descriptor listener{"listener", nullptr, nullptr, nullptr, nullptr, args[1], napi_default, nullptr};
    auto finalize = [](napi_env, void* data, void*) { Remove(data); };
    if (napi_create_reference(env, args[0], 1, &watch.slot) == napi_ok &&
        napi_create_function(env, "stopDesktopCoast", NAPI_AUTO_LENGTH, Stop, token, &stop) == napi_ok &&
        napi_define_properties(env, stop, 1, &listener) == napi_ok &&
        napi_create_reference(env, stop, 0, &watch.stop) == napi_ok &&
        napi_add_env_cleanup_hook(env, Cleanup, token) == napi_ok) {
        watch.hooked = true;
        if (Mount(watch, id) && napi_add_finalizer(env, stop, token, finalize, nullptr, nullptr) == napi_ok) return stop;
    }
    Remove(token);
    napi_throw_error(env, nullptr, "Could not listen for desktop coasting events");
    return nullptr;
}

} // namespace yuyu::rd
