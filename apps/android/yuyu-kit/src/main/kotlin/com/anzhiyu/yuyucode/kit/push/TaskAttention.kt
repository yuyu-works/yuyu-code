package com.anzhiyu.yuyucode.kit.push

import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.serialization.json.JsonElement

data class TaskAttention(
    val kind: Kind,
    val taskId: String,
    val title: String,
    val body: String,
) {
    enum class Kind { NEEDS_YOU, ENDED }

    companion object {
        fun fromEvent(json: JsonElement?): TaskAttention? {
            if (json.str("type") != "attention") return null
            val attention = json.obj("attention") ?: return null
            val kind = when (attention.str("kind")) {
                "task-needs-you" -> Kind.NEEDS_YOU
                "task-ended" -> Kind.ENDED
                else -> return null
            }
            return TaskAttention(
                kind = kind,
                taskId = attention.str("taskId")?.takeIf { HostAttention.isId(it) } ?: return null,
                title = attention.attentionTitle() ?: return null,
                body = attention.attentionBody() ?: return null,
            )
        }
    }
}
