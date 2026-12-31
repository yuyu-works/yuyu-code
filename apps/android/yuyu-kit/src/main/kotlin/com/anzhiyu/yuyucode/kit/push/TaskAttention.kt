package com.anzhiyu.yuyucode.kit.push

import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import kotlinx.serialization.json.JsonElement

data class TaskAttention(
    val kind: Kind,
    val taskId: String,
    val title: String,
    val body: String,
    val endStatus: TaskStatus? = null,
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
            val endStatus = if (kind == Kind.ENDED) {
                when (attention.obj("titleTemplate")?.str("key")) {
                    "tasks.done" -> TaskStatus.DONE
                    "tasks.dropped" -> TaskStatus.DROPPED
                    "tasks.cancelled" -> TaskStatus.CANCELLED
                    else -> null
                }
            } else null
            return TaskAttention(
                kind = kind,
                taskId = attention.str("taskId")?.takeIf { HostAttention.isId(it) } ?: return null,
                title = attention.attentionTitle() ?: return null,
                body = attention.attentionBody() ?: return null,
                endStatus = endStatus,
            )
        }
    }
}
