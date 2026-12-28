package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.PushPrimaryDeliverable
import com.anzhiyu.yuyucode.kit.remote.Relay

/**
 * 写入系统通知附加数据（Intent extras / userInfo）的轻量元数据，
 * 供用户点击通知或点击快捷操作按钮时定位对应主机、会话与待授权请求。
 */
@Serializable
data class PushNotice(
    val host: String,
    val hostName: String,
    val tag: String,
    val kind: Kind,
    val sessionId: String? = null,
    val agentId: String? = null,
    val requestId: String? = null,
    val taskId: String? = null,
    val allow: String? = null,
    val deny: String? = null,
    val botId: String? = null,
    val botName: String? = null,
    val deliverableCount: Int? = null,
    val primaryDeliverable: PushPrimaryDeliverable? = null,
    private val subscriptionRoute: SubscriptionRoute? = null,
) {
    @Serializable
    enum class Kind {
        PERMISSION,
        TURN_ENDED,
        ERROR,
        ROUTINE_ENDED,
        ROUTINE_PAUSED,
        TASK,
        PLAN_LIMIT,
        SUBSCRIPTION_EXPIRY,
        UPDATE,
        DISCOVERY_REQUEST,
    }

    /** 若该授权请求支持直接在通知栏快捷回复，返回对应的通知类别标识，否则返回 null。 */
    val category: String?
        get() {
            if (kind != Kind.PERMISSION || requestId == null || sessionId == null || allow == null) return null
            return if (deny == null) ALLOW_ONLY_CATEGORY else PERMISSION_CATEGORY
        }

    /** 序列化为可写入通知扩展字段的键值映射。 */
    fun toUserInfo(): Map<String, String> =
        mapOf(USER_INFO_KEY to YuyuJson.encodeToString(serializer(), this))

    /** A null target rejects the tap. A null agent opens this paired computer's Usage page. */
    data class SubscriptionTarget(val hostId: String, val agentId: String?)

    /**
     * Supply only a live, eligible profile's canonical planAccountKeys value for the given
     * app host and agent. Android's email-only accountKey cannot distinguish all workspaces.
     */
    fun subscriptionTarget(
        paired: PushHosts,
        nowMs: Long,
        currentAccountKey: (hostId: String, agentId: String) -> String?,
    ): SubscriptionTarget? {
        if (kind != Kind.SUBSCRIPTION_EXPIRY) return null
        val target = paired.hosts.singleOrNull { it.id == host } ?: return null
        return SubscriptionTarget(target.appId, subscriptionRoute?.verifiedAgent(target, nowMs, currentAccountKey))
    }

    companion object {
        const val PERMISSION_CATEGORY: String = "permission"
        const val ALLOW_ONLY_CATEGORY: String = "permission.allow"
        const val ALLOW_ACTION: String = "allow"
        const val DENY_ACTION: String = "deny"
        const val OPEN_ACTION: String = "open"
        const val USER_INFO_KEY: String = "kettu"

        /** 从 [PushContent] 提取通知元数据；对于不弹出可见通知的状态类事件（如 withdraw/waiting/running/activity）返回 null。 */
        fun from(content: PushContent): PushNotice? = when (val k = content.kind) {
            is PushContent.Kind.Permission -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.PERMISSION,
                sessionId = k.sessionId,
                requestId = k.requestId,
                allow = k.actions?.allow?.optionId,
                deny = k.actions?.deny?.optionId,
            )
            is PushContent.Kind.TurnEnded -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.TURN_ENDED,
                sessionId = k.sessionId,
                requestId = k.requestId,
                botId = k.botId,
                botName = k.botName,
                deliverableCount = k.deliverableCount,
                primaryDeliverable = k.primaryDeliverable,
            )
            is PushContent.Kind.Error -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.ERROR,
                sessionId = k.sessionId,
            )
            is PushContent.Kind.RoutineEnded -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.ROUTINE_ENDED,
                sessionId = k.sessionId,
            )
            is PushContent.Kind.RoutinePaused -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.ROUTINE_PAUSED,
                agentId = k.agentId,
            )
            is PushContent.Kind.Task -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.TASK,
                sessionId = k.sessionId,
                taskId = k.taskId,
            )
            is PushContent.Kind.SubscriptionExpiry -> PushNotice(
                host = content.host,
                hostName = safeNotificationText(content.hostName).orEmpty(),
                tag = content.tag,
                kind = Kind.SUBSCRIPTION_EXPIRY,
                subscriptionRoute = k.route,
            )
            is PushContent.Kind.Limit -> if (k.isAlert) {
                PushNotice(
                    host = content.host,
                    hostName = content.hostName,
                    tag = content.tag,
                    kind = Kind.PLAN_LIMIT,
                    agentId = k.agentId,
                )
            } else {
                null
            }
            is PushContent.Kind.Update -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.UPDATE,
            )
            is PushContent.Kind.DiscoveryRequest -> PushNotice(
                host = content.host,
                hostName = content.hostName,
                tag = content.tag,
                kind = Kind.DISCOVERY_REQUEST,
                requestId = k.requestId,
            )
            is PushContent.Kind.Withdraw,
            is PushContent.Kind.Waiting,
            is PushContent.Kind.Running,
            PushContent.Kind.Activity,
            -> null
        }

        /** 从通知附加数据恢复 [PushNotice]，缺失或格式损坏返回 null。 */
        fun fromUserInfo(userInfo: Map<String, String>): PushNotice? {
            val raw = userInfo[USER_INFO_KEY] ?: return null
            return try {
                val obj = YuyuJson.parseToJsonElement(raw) as? JsonObject ?: return null
                if (obj["kind"]?.primOrNull()?.content != Kind.SUBSCRIPTION_EXPIRY.name) {
                    return YuyuJson.decodeFromJsonElement(serializer(), obj)
                }
                // The existing click handler treats any top-level agentId as a direct jump.
                // Never restore it from a saved notification, including one from an older app.
                PushNotice(
                    host = obj.str("host")?.takeIf(Relay::isHostId) ?: return null,
                    hostName = safeNotificationText(obj.str("hostName")).orEmpty(),
                    tag = obj.str("tag") ?: return null,
                    kind = Kind.SUBSCRIPTION_EXPIRY,
                    subscriptionRoute = obj.obj("subscriptionRoute")
                        ?.takeUnless { "keys" in obj || "agentId" in obj }
                        ?.let(SubscriptionRoute::parse),
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}

/**
 * 面向系统通知栏渲染的展示模型：
 * 开启详情时标题为 `"<会话标题> · <主机名>"`、正文为事件详情；关闭详情时仅提示 `"<主机名> needs you"`。
 */
data class PushPresentation(
    val title: String,
    val body: String,
    val threadIdentifier: String,
    val category: String,
    val notice: PushNotice,
    val subtitle: String? = null,
    val immediate: Boolean = false,
) {
    companion object {
        var translate: (String) -> String = { it }

        fun subscription(
            content: PushContent,
            choices: NotificationChoices,
            away: Boolean,
        ): PushPresentation? {
            if (choices.subscriptionExpiry != true || (choices.onlyAway && !away)) return null
            if (content.kind !is PushContent.Kind.SubscriptionExpiry) return null
            return from(if (choices.details) content else content.copy(title = null, body = null))
        }

        /** 从 [PushContent] 生成通知栏展示数据；静默撤回或实时活动状态返回 null。 */
        fun from(
            content: PushContent,
            hiddenDetailsFormatter: (hostName: String) -> String = { "$it needs you" },
        ): PushPresentation? {
            val notice = PushNotice.from(content) ?: return null
            val expiry = content.kind as? PushContent.Kind.SubscriptionExpiry
            if (expiry != null) {
                val label = translate("Subscription expiry")
                val heading = safeNotificationText(content.title)
                val message = safeNotificationText(content.body)
                val details = heading != null && message != null
                return PushPresentation(
                    title = if (details) heading.orEmpty() else label,
                    subtitle = if (details) listOf(label, notice.hostName).filter { it.isNotBlank() }
                        .joinToString(" · ") else notice.hostName,
                    body = if (details) message.orEmpty() else translate("A subscription needs your attention."),
                    threadIdentifier = "subscription-expiry",
                    category = "",
                    notice = notice,
                    immediate = expiry.level == "stopped",
                )
            }
            val title: String
            val body: String
            if (content.title != null && content.body != null) {
                title = "${content.title} · ${content.hostName}"
                body = content.body
            } else {
                title = ""
                body = hiddenDetailsFormatter(content.hostName)
            }
            val groupSuffix = notice.sessionId ?: notice.agentId ?: notice.taskId ?: ""
            return PushPresentation(
                title = title,
                body = body,
                threadIdentifier = "${content.host}:$groupSuffix",
                category = notice.category ?: "",
                notice = notice,
            )
        }
    }
}

private val privateIdentifier = Regex("""[@＠]|\d{6,}|[a-fA-F0-9]{32}|(?i:\b(?:acct|account|org|user)[-_][a-z0-9_-]+)|[a-fA-F0-9]{8}-[a-fA-F0-9-]{20,}""")

internal fun safeNotificationText(value: String?): String? =
    value?.takeIf { it.isNotBlank() && !privateIdentifier.containsMatchIn(it) }
