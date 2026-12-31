package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.PushPrimaryDeliverable
import com.anzhiyu.yuyucode.kit.model.YuyuNotificationSoundScenario
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

/**
 * What a host says needs the user in one of its sessions, as its own window notifies it. Every
 * owner's device hears it as the `attention` event, with the title and body the host wrote, here in
 * the app's language where the host's templates say how.
 */
data class HostAttention(
    val kind: Kind,
    val sessionId: String,
    val title: String,
    val body: String,
    /** The body for a text that outlives a switch of language. */
    val bodyTemplate: HostMessage? = null,
    /** The request a notification may allow once by itself, and the option that does it. */
    val allowOnce: AllowOnce? = null,
    /** Host-reported permission risk level when present on the attention payload. */
    val risk: PermissionRisk? = null,
    /** Request id used for Deny actions even when Allow once is withheld (e.g. destructive). */
    val denyRequestId: String? = allowOnce?.requestId,
    /** Optional notification sound scenario override reported by the host (`approval`, `turnEnded`, `bot`, `subtask`, `error`). */
    val soundScenario: YuyuNotificationSoundScenario? = null,
    /** Optional Bot identifier for Personal Agent delivery completion notices. */
    val botId: String? = null,
    /** Optional Bot display name for delivery completion notices. */
    val botName: String? = null,
    /** Optional Bot request identifier for scrolling directly to the delivery card. */
    val requestId: String? = null,
    /** Optional count of deliverables attached to the finished Bot job. */
    val deliverableCount: Int? = null,
    /** Optional primary deliverable summary for deep-linking straight to an artifact or file. */
    val primaryDeliverable: PushPrimaryDeliverable? = null,
    /** How many background tasks still run after the turn that ended. */
    val backgroundTasks: Int = 0,
    /** What [title] and [body] are made of; null where only they are known. */
    val parts: AttentionParts? = null,
) {
    val isDestructive: Boolean
        get() = risk == PermissionRisk.DESTRUCTIVE

    enum class Kind(val rawValue: String) {
        PERMISSION("permission"),
        TURN_ENDED("turn-ended"),
        ERROR("error"),
        ROUTINE_ENDED("routine-ended"),
    }

    data class AllowOnce(val requestId: String, val optionId: String)

    companion object {
        const val MAX_TITLE: Int = 120
        const val MAX_BODY: Int = 400
        private const val MAX_ID = 200

        /**
         * A session's notice from an `attention` event, its text held to what a notification
         * shows; null for any other event, for kinds that are not a session's, or a malformed one.
         */
        fun fromEvent(json: JsonElement?): HostAttention? {
            if (json.str("type") != "attention") return null
            val attention = json.obj("attention") ?: return null
            val kind = Kind.entries.firstOrNull { it.rawValue == attention.str("kind") } ?: return null
            val sessionId = attention.str("sessionId")?.takeIf(::isId) ?: return null
            val bodyTemplate = HostMessage.fromJson(attention["bodyTemplate"])
            val title = attention.attentionTitle() ?: return null
            val body = attention.attentionBody(bodyTemplate) ?: return null
            val allow = attention.obj("allowOnce")
            val requestId = allow.str("requestId")?.takeIf(::isId)
            val optionId = allow.str("optionId")?.takeIf(::isId)
            val reqObj = attention.obj("request")
            val parsedRisk = PermissionRisk.fromRaw(attention.str("risk"))
                ?: PermissionRisk.fromRaw(reqObj.str("risk"))
                ?: if (attention.bool("destructive") == true || reqObj.bool("destructive") == true) {
                    PermissionRisk.DESTRUCTIVE
                } else {
                    null
                }
            val parsedAllowOnce = if (requestId != null && optionId != null) AllowOnce(requestId, optionId) else null
            val resolvedDenyId = parsedAllowOnce?.requestId
                ?: reqObj.str("id")?.takeIf(::isId)
                ?: attention.str("requestId")?.takeIf(::isId)
            val parsedSoundScenario = YuyuNotificationSoundScenario.fromWire(attention.str("soundScenario"))
            val parsedBotId = attention.str("botId")?.takeIf(::isId)
            val parsedBotName = attention.str("botName")?.trim()?.takeIf { it.isNotEmpty() }
            val parsedRequestId = attention.str("requestId")?.takeIf(::isId)
            val parsedDeliverableCount = attention["deliverableCount"]
                ?.primOrNull()
                ?.takeIf { !it.isString }
                ?.intOrNull
                ?.takeIf { it >= 0 }
            val parsedPrimaryDeliverable = PushPrimaryDeliverable.fromJson(attention.obj("primaryDeliverable"))
            val parsedParts = AttentionParts.fromJson(attention["parts"])?.takeIf {
                when (it) {
                    is AttentionParts.Request -> kind == Kind.PERMISSION
                    is AttentionParts.TurnEnded -> kind == Kind.TURN_ENDED
                }
            }
            return HostAttention(
                kind = kind,
                sessionId = sessionId,
                title = title,
                body = body,
                bodyTemplate = bodyTemplate,
                allowOnce = parsedAllowOnce,
                risk = parsedRisk,
                denyRequestId = resolvedDenyId,
                soundScenario = parsedSoundScenario,
                botId = parsedBotId,
                botName = parsedBotName,
                requestId = parsedRequestId,
                deliverableCount = parsedDeliverableCount,
                primaryDeliverable = parsedPrimaryDeliverable,
                backgroundTasks = if (kind == Kind.TURN_ENDED) {
                    attention.int("backgroundTasks")?.coerceAtLeast(0)
                        ?: (parsedParts as? AttentionParts.TurnEnded)?.backgroundTasks
                        ?: 0
                } else {
                    0
                },
                parts = parsedParts,
            )
        }

        internal fun isId(value: String): Boolean = value.isNotEmpty() && value.length <= MAX_ID

        internal fun clip(text: String, max: Int): String {
            if (text.length <= max) return text
            var end = max - 1
            // Never split a surrogate pair at the cut.
            if (text[end - 1].isHighSurrogate()) end -= 1
            return text.substring(0, end) + "…"
        }
    }
}

internal fun JsonObject.attentionTitle(): String? =
    str("title")?.let { HostAttention.clip(HostMessage.fromJson(this["titleTemplate"])?.text ?: it, HostAttention.MAX_TITLE) }

internal fun JsonObject.attentionBody(template: HostMessage? = HostMessage.fromJson(this["bodyTemplate"])): String? =
    str("body")?.let { HostAttention.clip(template?.text ?: it, HostAttention.MAX_BODY) }
