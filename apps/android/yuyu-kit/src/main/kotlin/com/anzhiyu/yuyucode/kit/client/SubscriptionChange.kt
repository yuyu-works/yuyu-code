package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.calendarDay
import com.anzhiyu.yuyucode.kit.model.canEditSubscription
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Each press changes one field. A null value restores the computer's default. */
sealed interface SubscriptionChange {
    data class Day(val value: String?) : SubscriptionChange {
        init {
            require(value == null || calendarDay(value) != null)
        }
    }
    data class Renews(val value: Boolean?) : SubscriptionChange
}

/** The host accepts an agent ID, so recheck its account after the last suspension before sending. */
suspend fun HostClient.setSubscription(
    target: AgentStatus,
    change: SubscriptionChange,
    stillCurrent: () -> Boolean,
) {
    require(target.canEditSubscription)
    val current = agents().singleOrNull { it.id == target.id }
    check(current != null && current.canEditSubscription && current.accountKey == target.accountKey && stillCurrent())
    send("agents.setSubscription", buildJsonObject {
        put("agentId", target.id)
        when (change) {
            is SubscriptionChange.Day -> put("day", JsonPrimitive(change.value))
            is SubscriptionChange.Renews -> put("renews", JsonPrimitive(change.value))
        }
    })
}
