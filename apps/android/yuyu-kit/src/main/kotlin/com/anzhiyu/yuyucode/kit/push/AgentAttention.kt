package com.anzhiyu.yuyucode.kit.push

import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.serialization.json.JsonElement

/** Notices about an agent's account, with an optional session affected by a limit. */
sealed interface AgentAttention {
    val agentId: String
    val title: String
    val body: String

    data class PlanLimit(
        override val agentId: String,
        override val title: String,
        override val body: String,
        val level: String,
        val key: String,
        val usedPercent: Double?,
        val sessionId: String?,
    ) : AgentAttention

    data class RoutinePaused(
        override val agentId: String,
        override val title: String,
        override val body: String,
    ) : AgentAttention

    companion object {
        fun fromEvent(json: JsonElement?): AgentAttention? {
            if (json.str("type") != "attention") return null
            val attention = json.obj("attention") ?: return null
            val kind = attention.str("kind")
            if (kind != "plan-limit" && kind != "routine-paused") return null
            val agentId = attention.str("agentId")?.takeIf { HostAttention.isId(it) } ?: return null
            val title = attention.attentionTitle() ?: return null
            val body = attention.attentionBody() ?: return null
            if (kind == "routine-paused") return RoutinePaused(agentId, title, body)
            val level = attention.str("level") ?: return null
            if (level != "near" && level != "reached" && level != "reset") return null
            val key = attention.str("key")?.takeIf { HostAttention.isId(it) } ?: return null
            val sessionId = attention.str("sessionId")?.takeIf { HostAttention.isId(it) }
            if ("sessionId" in attention && sessionId == null) return null
            return PlanLimit(agentId, title, body, level, key, attention.double("usedPercent"), sessionId)
        }
    }
}
