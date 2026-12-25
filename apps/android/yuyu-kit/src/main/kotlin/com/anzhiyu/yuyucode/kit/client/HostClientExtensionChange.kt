package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.ExtensionChangeEntry
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

suspend fun HostClient.answerExtensionChange(
    sessionId: String,
    entryId: String,
    decision: ExtensionChangeEntry.Decision,
) {
    send(
        "market.answerExtensionChange",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
            if (decision == ExtensionChangeEntry.Decision.CONFIRM) {
                put("shown", JsonArray(listOf(JsonPrimitive("allowedTools"))))
            }
        },
    )
}
