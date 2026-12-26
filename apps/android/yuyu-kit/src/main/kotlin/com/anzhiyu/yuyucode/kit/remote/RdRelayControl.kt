package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.jsonObj
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

const val RD_RELAY_FEATURE = "rd-relay-v1"

/** Only the identifiers cross the paired connection. Both ends resolve the endpoint locally. */
data class RdRelayBinding(
    val regionId: String,
    val generation: Long,
    val viewerId: String,
    val purpose: String? = null,
) {
    init {
        require(RelayRegions.isRegionId(regionId) && regionId != "main")
        require(generation in 1..9_007_199_254_740_991L)
        require(Regex("[A-Za-z0-9_-]{1,128}").matches(viewerId))
        require(purpose == null || purpose == COMPUTER_LIVE_FEATURE)
    }

    internal fun message(type: String? = null): JsonObject = jsonObj(
        "type" to type,
        "regionId" to regionId,
        "generation" to generation,
        "viewerId" to viewerId,
        "purpose" to purpose,
    )
}

/** Bound to the authenticated connection until the opened desktop moves into the resumable session. */
internal class RdPreparation(val binding: RdRelayBinding, val lost: () -> Unit) {
    data class Reply(val reason: String?)
    val reply = CompletableDeferred<Reply>()

    fun receive(message: JsonObject) {
        if (message["type"] != JsonPrimitive("rd.prepared") ||
            message["purpose"] != binding.purpose?.let { JsonPrimitive(it) } ||
            binding.message().any { (key, value) -> message[key] != value }
        ) return
        val reason = if (message.containsKey("reason")) {
            val value = message["reason"] as? JsonPrimitive ?: return
            if (!value.isString || value.content !in reasons) return
            value.content
        } else null
        reply.complete(Reply(reason))
    }

    companion object {
        private val reasons = setOf(
            "signed-out", "policy", "unavailable", "failed", "forbidden", "busy", "account-limit", "approval-timeout",
        )
    }
}
