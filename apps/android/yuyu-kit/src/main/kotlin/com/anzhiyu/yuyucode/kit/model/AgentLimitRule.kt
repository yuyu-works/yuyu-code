package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** Only the two fields needed by both agent pages, scoped to the host's live settings. */
data class AgentLimitPolicy(val defaultWait: Boolean?, val rules: JsonObject?) {
    fun hasRule(id: String): Boolean = rules?.containsKey(id) == true

    fun continuesAfterReset(id: String): Boolean =
        when (((rules?.get(id) as? JsonObject)?.get("mode") as? JsonPrimitive)?.content) {
            "wait" -> true
            "stop" -> false
            else -> defaultWait ?: true
        }

    fun matches(other: AgentLimitPolicy, id: String?): Boolean =
        defaultWait == other.defaultWait && (id == null ||
            (rules != null && other.rules != null && rules[id] == other.rules[id]))
}

val HostSettings.limitPolicy: AgentLimitPolicy get() = AgentLimitPolicy(general.continueAfterLimit, atLimit)

/** The computer merges by agent, replacing that agent's complete rule. */
fun HostSettings.limitPatch(id: String?, wait: Boolean?): HostSettingsPatch? {
    if (id == null) {
        if (general.continueAfterLimit == null || wait == null) return null
        return HostSettingsPatch(buildJsonObject { putJsonObject("general") { put("continueAfterLimit", wait) } })
    }
    val rules = atLimit ?: return null
    val old = rules[id]
    if (id.isBlank() || (old != null && old !is JsonObject)) return null
    if (wait == null) return HostSettingsPatch(buildJsonObject { putJsonObject("atLimit") { put(id, JsonNull) } })
    val next = (old as? JsonObject).orEmpty() + ("mode" to JsonPrimitive(if (wait) "wait" else "stop"))
    return HostSettingsPatch(buildJsonObject { putJsonObject("atLimit") { put(id, JsonObject(next)) } })
}
