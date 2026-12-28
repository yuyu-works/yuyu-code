package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.PushPrimaryDeliverable
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.Relay

/** A single-account hint from the host. It is never a navigation destination on its own. */
@Serializable
@ConsistentCopyVisibility
data class SubscriptionRoute private constructor(
    private val host: String,
    private val agentId: String,
    private val route: String,
    private val at: Long,
    private val level: String,
) {
    override fun toString(): String = "SubscriptionRoute(redacted)"

    internal fun verifiedAgent(
        target: PushHosts.Host,
        nowMs: Long,
        currentAccountKey: (hostId: String, agentId: String) -> String?,
    ): String? {
        // Match the alert lifetimes in push-sender.ts, including when restored after a cold start.
        val lifetimeMs = when (level) {
            "stopped" -> 60 * 60_000L
            "soon" -> 10 * 60_000L
            else -> return null
        }
        if (host != target.id || at <= 0 || nowMs < at || nowMs - at >= lifetimeMs) return null
        val account = currentAccountKey(target.appId, agentId)?.takeIf { it.isNotBlank() } ?: return null
        val parts = JsonArray(listOf("subscription-expiry", "profile", account).map(::JsonPrimitive))
        val digest = CryptoPrimitives.sha256(parts.toString().toByteArray())
        return agentId.takeIf { HexCodec.encode(digest.copyOf(16)) == route }
    }

    internal companion object {
        val fingerprint = Regex("[0-9a-f]{32}")
        private val profile = Regex("[a-z][a-z0-9-]*(?:~[a-z0-9][a-z0-9-]{0,39})?")

        fun parse(obj: JsonObject): SubscriptionRoute? {
            if ("keys" in obj) return null
            val host = obj.str("host")?.takeIf(Relay::isHostId) ?: return null
            val agent = obj.str("agentId")?.takeIf { isPushId(it) && profile.matches(it) } ?: return null
            val route = obj.str("route")?.takeIf(fingerprint::matches) ?: return null
            val at = obj["at"]?.primOrNull()?.takeUnless { it.isString }?.longOrNull ?: return null
            if (at <= 0) return null
            val level = obj.str("level")?.takeIf { it == "soon" || it == "stopped" } ?: return null
            return SubscriptionRoute(host, agent, route, at, level)
        }
    }
}

/** 通知快捷按钮提供的一次性授权选项（按 Agent 自身选项 ID 与展示文案）。 */
@Serializable
data class PushAnswer(
    val optionId: String,
    val label: String,
) {
    companion object {
        fun fromJson(json: JsonElement?): PushAnswer? {
            val optionId = json.str("optionId")?.takeIf { isPushId(it) } ?: return null
            val label = json.str("label")?.takeIf { it.isNotEmpty() } ?: return null
            return PushAnswer(optionId = optionId, label = label)
        }
    }
}

/** 授权请求通知上可执行的快捷动作：允许一次，以及可选拒绝。 */
@Serializable
data class PushActions(
    val allow: PushAnswer,
    val deny: PushAnswer? = null,
) {
    companion object {
        fun fromJson(json: JsonElement?): PushActions? {
            val allow = PushAnswer.fromJson(json.obj("allow")) ?: return null
            val deny = PushAnswer.fromJson(json.obj("deny"))
            return PushActions(allow = allow, deny = deny)
        }
    }
}

/** 实时状态/活动卡片附带的扩展事实信息（对齐 iOS `ActivityFacts`）。 */
data class ActivityFacts(
    val agentId: String? = null,
    val requestId: String? = null,
    val actions: PushActions? = null,
    val sinceMs: Long? = null,
    val plan: Plan? = null,
    val turnStartedAtMs: Long? = null,
    val workedMs: Long? = null,
    val window: String? = null,
    val resetsAtMs: Long? = null,
) {
    /** 正在运行回合的计划进度。 */
    data class Plan(
        val done: Int,
        val total: Int,
        val current: String? = null,
    )

    companion object {
        fun fromJson(json: JsonElement?): ActivityFacts {
            val obj = json as? JsonObject ?: return ActivityFacts()
            val planObj = obj.obj("plan")
            val plan = if (planObj != null) {
                val done = planObj.int("done")
                val total = planObj.int("total")
                if (done != null && total != null && total > 0 && done in 0..total) {
                    Plan(done = done, total = total, current = planObj.str("current"))
                } else {
                    null
                }
            } else {
                null
            }
            return ActivityFacts(
                agentId = obj.str("agentId")?.takeIf { isPushId(it) },
                requestId = obj.str("requestId")?.takeIf { isPushId(it) },
                actions = PushActions.fromJson(obj.obj("actions")),
                sinceMs = nonNegativeMs(obj["since"]),
                plan = plan,
                turnStartedAtMs = nonNegativeMs(obj["turnStartedAt"]),
                workedMs = nonNegativeMs(obj["workedMs"]),
                window = obj.str("label")?.takeIf { it.isNotEmpty() },
                resetsAtMs = nonNegativeMs(obj["resetsAt"]),
            )
        }

        private fun nonNegativeMs(element: JsonElement?): Long? {
            val prim = element.primOrNull() ?: return null
            if (prim.isString) return null
            val num = prim.doubleOrNull ?: return null
            return if (num >= 0.0 && num.isFinite()) num.toLong() else null
        }
    }
}

/**
 * 解密并验签后的端到端推送结构化内容（协议版本 v=1）。
 * 覆盖全部主机推送类型：授权请求、一轮结束、出错、Routine、工作流需求、套餐限额、更新、同账号设备加入请求及实时状态更新。
 */
data class PushContent(
    /** 主机 ID（Ed25519 公钥 SHA-256 前 16 字节 base32）。 */
    val host: String,
    /** 主机展示名。 */
    val hostName: String,
    /** 主机发送时间（毫秒时间戳）。 */
    val atMs: Long,
    /** 通知替换/撤回折叠标签。 */
    val tag: String,
    /** 标题（仅开启详情开关时存在）。 */
    val title: String?,
    /** 正文（仅开启详情开关时存在）。 */
    val body: String?,
    /** 具体事件负载。 */
    val kind: Kind,
    /** 实时状态扩展事实信息。 */
    val facts: ActivityFacts = ActivityFacts(),
) {
    /** 推送事件的具体结构化分类。 */
    sealed class Kind {
        /** 授权请求等待处理（可用 [requestId] 与 [actions] 在通知栏直接回复）。 */
        data class Permission(
            val sessionId: String,
            val requestId: String?,
            val actions: PushActions?,
        ) : Kind()

        /** A conversation turn ended (may include Personal Agent delivery summary and deep-link metadata; legacy hosts omit these). */
        data class TurnEnded(
            val sessionId: String,
            val botId: String? = null,
            val botName: String? = null,
            val requestId: String? = null,
            val deliverableCount: Int? = null,
            val primaryDeliverable: PushPrimaryDeliverable? = null,
        ) : Kind()

        /** 回合失败、会话启动失败或 Routine 运行出错。 */
        data class Error(val sessionId: String) : Kind()

        data class SubscriptionExpiry(
            val level: String,
            val key: String,
            val keys: List<String>,
            val route: SubscriptionRoute?,
        ) : Kind() {
            override fun toString(): String = "SubscriptionExpiry(level=$level)"
        }

        /** Routine 定时任务执行结束。 */
        data class RoutineEnded(val sessionId: String) : Kind()

        /** 某 Agent 的 Routine 因临近套餐限额而暂停。 */
        data class RoutinePaused(val agentId: String) : Kind()

        /** 工作流需求/任务等待用户处理或已结束（`task` / `task-waiting` / `task-ended`）。 */
        data class Task(
            val taskId: String,
            val sessionId: String? = null,
            val state: String? = null,
        ) : Kind()

        /**
         * 套餐限额通知或状态（`limit` 表示实时活动限额状态，`plan-limit` 表示独立限额告警通知）。
         */
        data class Limit(
            val agentId: String,
            val window: String? = null,
            val resetsAtMs: Long? = null,
            val percent: Int? = null,
            val isAlert: Boolean = false,
        ) : Kind()

        /** 主机端 Kettu 新版本更新就绪（`update` / `update-ready`）。 */
        data class Update(val version: String? = null) : Kind()

        /** Same-account discovery pairing request (`device-request` / `discovery` / `discovery-request` / `pair-request`). */
        data class DiscoveryRequest(
            val requestId: String? = null,
            val deviceName: String? = null,
            val deviceModel: String? = null,
            val code: String? = null,
        ) : Kind()

        /** 静默撤回同 [tag] 的历史通知。 */
        data class Withdraw(val sessionId: String? = null) : Kind()

        /** 实时状态：当前主机上有多少条等待处理的授权请求。 */
        data class Waiting(val count: Int, val sessionId: String? = null) : Kind()

        /** 实时状态：当前正在运行中的会话。 */
        data class Running(val sessionId: String) : Kind()

        /** 实时状态固定属性信封。 */
        data object Activity : Kind()
    }

    /** 关联会话 ID（若该类事件属于某个会话）。 */
    val sessionId: String?
        get() = when (val k = kind) {
            is Kind.Permission -> k.sessionId
            is Kind.TurnEnded -> k.sessionId
            is Kind.Error -> k.sessionId
            is Kind.RoutineEnded -> k.sessionId
            is Kind.Running -> k.sessionId
            is Kind.Withdraw -> k.sessionId
            is Kind.Waiting -> k.sessionId
            is Kind.Task -> k.sessionId
            is Kind.SubscriptionExpiry, is Kind.RoutinePaused, is Kind.Limit, is Kind.Update, is Kind.DiscoveryRequest, Kind.Activity -> null
        }

    companion object {
        /** 解析版本 v=1 的推送 JSON 负载；字段缺失、版本不支持或未知 kind 均返回 null。 */
        fun fromJson(json: JsonElement?): PushContent? {
            val obj = json as? JsonObject ?: return null
            if (obj.int("v") != 1) return null
            val host = obj.str("host")?.takeIf { Relay.isHostId(it) } ?: return null
            val hostName = obj.str("hostName") ?: return null
            val atPrim = obj["at"]?.primOrNull()?.takeIf { !it.isString } ?: return null
            val atDouble = atPrim.doubleOrNull ?: return null
            if (!atDouble.isFinite() || atDouble < 0.0) return null
            val tag = obj.str("tag")?.takeIf { it.isNotEmpty() && it.toByteArray(Charsets.UTF_8).size <= 64 } ?: return null
            val kind = parseKind(obj) ?: return null
            val expiry = kind is Kind.SubscriptionExpiry
            fun text(value: String?) = if (expiry) safeNotificationText(value) else value
            return PushContent(
                host = host,
                hostName = text(hostName).orEmpty(),
                atMs = atDouble.toLong(),
                tag = tag,
                title = text(obj.str("title")),
                body = text(obj.str("body")),
                kind = kind,
                facts = if (expiry) ActivityFacts() else ActivityFacts.fromJson(obj),
            )
        }

        private fun parseKind(obj: JsonObject): Kind? {
            val sessionId = obj.str("sessionId")?.takeIf { isPushId(it) }
            val agentId = obj.str("agentId")?.takeIf { isPushId(it) }
            return when (obj.str("kind")) {
                "permission" -> {
                    val sid = sessionId ?: return null
                    val requestId = obj.str("requestId")?.takeIf { isPushId(it) }
                    val actions = if (requestId != null) PushActions.fromJson(obj.obj("actions")) else null
                    Kind.Permission(sessionId = sid, requestId = requestId, actions = actions)
                }
                "turn-ended" -> sessionId?.let { sid ->
                    val botId = obj.str("botId")?.takeIf { isPushId(it) }
                    val botName = obj.str("botName")?.trim()?.takeIf { it.isNotEmpty() }
                    val requestId = obj.str("requestId")?.takeIf { isPushId(it) }
                    val deliverableCount = obj["deliverableCount"]
                        ?.primOrNull()
                        ?.takeIf { !it.isString }
                        ?.intOrNull
                        ?.takeIf { it >= 0 }
                    val primaryDeliverable = PushPrimaryDeliverable.fromJson(obj.obj("primaryDeliverable"))
                    Kind.TurnEnded(
                        sessionId = sid,
                        botId = botId,
                        botName = botName,
                        requestId = requestId,
                        deliverableCount = deliverableCount,
                        primaryDeliverable = primaryDeliverable,
                    )
                }
                "error" -> sessionId?.let { Kind.Error(it) }
                "routine-ended" -> sessionId?.let { Kind.RoutineEnded(it) }
                "routine-paused" -> agentId?.let { Kind.RoutinePaused(it) }
                "task", "task-waiting", "task-ended" -> {
                    val taskId = obj.str("taskId")?.takeIf { isPushId(it) } ?: return null
                    val state = obj.str("state") ?: when (obj.str("kind")) {
                        "task-waiting" -> "waiting"
                        "task-ended" -> "ended"
                        else -> null
                    }
                    Kind.Task(taskId = taskId, sessionId = sessionId, state = state)
                }
                "subscription-expiry" -> {
                    val level = obj.str("level")?.takeIf { it == "soon" || it == "stopped" } ?: return null
                    val key = obj.str("key")?.takeIf { it.isNotBlank() } ?: return null
                    val keys = if ("keys" !in obj) emptyList() else {
                        val values = obj["keys"] as? JsonArray ?: return null
                        values.map { value ->
                            value.primOrNull()?.takeIf { it.isString && it.content.isNotBlank() }?.content
                                ?: return null
                        }
                    }
                    val route = if (SubscriptionRoute.fingerprint.matches(key)) SubscriptionRoute.parse(obj) else null
                    Kind.SubscriptionExpiry(level, key, keys, route)
                }
                "limit", "plan-limit" -> {
                    val aid = agentId ?: return null
                    val resetsAt = obj["resetsAt"]?.primOrNull()?.takeIf { !it.isString }?.longOrNull?.takeIf { it >= 0L }
                    val percent = obj["percent"]?.primOrNull()?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 0..100 }
                    Kind.Limit(
                        agentId = aid,
                        window = obj.str("label")?.takeIf { it.isNotEmpty() } ?: obj.str("window")?.takeIf { it.isNotEmpty() },
                        resetsAtMs = resetsAt,
                        percent = percent,
                        isAlert = obj.str("kind") == "plan-limit",
                    )
                }
                "update", "update-ready" -> {
                    Kind.Update(version = obj.str("version")?.takeIf { it.isNotEmpty() })
                }
                "device-request", "discovery", "discovery-request", "pair-request" -> {
                    val reqId = obj.str("requestId")?.takeIf { isPushId(it) }
                        ?: obj["requestId"]?.primOrNull()?.takeIf { !it.isString }?.longOrNull
                            ?.takeIf { it >= 1L }?.toString()
                    val code = obj.str("code")?.takeIf { it.length == 6 && it.all(Char::isDigit) }
                    Kind.DiscoveryRequest(
                        requestId = reqId,
                        deviceName = obj.str("deviceName")?.takeIf { it.isNotEmpty() },
                        deviceModel = obj.str("deviceModel")?.takeIf { it.isNotEmpty() },
                        code = code,
                    )
                }
                "withdraw" -> Kind.Withdraw(sessionId = sessionId)
                "waiting" -> {
                    val count = obj["count"]?.primOrNull()?.takeIf { !it.isString }?.intOrNull ?: return null
                    if (count < 0) return null
                    Kind.Waiting(count = count, sessionId = sessionId)
                }
                "running" -> sessionId?.let { Kind.Running(it) }
                "activity" -> Kind.Activity
                else -> null
            }
        }
    }
}

/** 校验推送中的标识符长度（1..200 UTF-16 字符）。 */
fun isPushId(text: String): Boolean = text.length in 1..200
