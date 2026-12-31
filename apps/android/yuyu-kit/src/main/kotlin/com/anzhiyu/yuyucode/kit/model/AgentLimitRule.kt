package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

fun HostSettings.continuesAfterReset(id: String): Boolean =
    when (((atLimit?.get(id) as? JsonObject)?.get("mode") as? JsonPrimitive)?.content) {
        "wait" -> true
        "stop" -> false
        else -> general.continueAfterLimit ?: true
    }

/** The computer merges by agent, replacing that agent's complete rule. */
fun HostSettings.limitPatch(id: String?, wait: Boolean): HostSettingsPatch? {
    if (id == null) {
        if (general.continueAfterLimit == null) return null
        return HostSettingsPatch(buildJsonObject { putJsonObject("general") { put("continueAfterLimit", wait) } })
    }
    val rules = atLimit ?: return null
    val old = rules[id]
    if (id.isBlank() || (old != null && old !is JsonObject)) return null
    val next = (old as? JsonObject).orEmpty() + ("mode" to JsonPrimitive(if (wait) "wait" else "stop"))
    return HostSettingsPatch(buildJsonObject { putJsonObject("atLimit") { put(id, JsonObject(next)) } })
}
