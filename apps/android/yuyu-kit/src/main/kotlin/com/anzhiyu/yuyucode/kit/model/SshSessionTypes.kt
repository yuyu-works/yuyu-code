package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str

// ============================================================================
// 普通会话托管 SSH（Managed SSH）三类卡片与实时租约协议模型
// 与桌面端 `src/shared/ssh-vault.ts`、`src/shared/thread.ts`、`src/shared/agent-host.ts` 100% 对齐
// ============================================================================

/** 托管 SSH 服务器环境层级：`standard`（常规）或 `production`（生产）。 */
@Serializable(with = SshServerTierSerializer::class)
enum class SshServerTier(val rawValue: String) {
    STANDARD("standard"),
    PRODUCTION("production");

    companion object {
        fun fromRaw(raw: String?): SshServerTier =
            entries.firstOrNull { it.rawValue == raw } ?: STANDARD
    }
}

private object SshServerTierSerializer : KSerializer<SshServerTier> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshServerTier", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshServerTier) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshServerTier =
        SshServerTier.fromRaw(decoder.decodeString())
}

/** 托管 SSH 会话授权级别：`read`（仅只读）或 `exec`（读取 + 执行）。 */
@Serializable(with = SshAccessLevelSerializer::class)
enum class SshAccessLevel(val rawValue: String) {
    READ("read"),
    EXEC("exec");

    companion object {
        fun fromRaw(raw: String?): SshAccessLevel =
            entries.firstOrNull { it.rawValue == raw } ?: READ
    }
}

private object SshAccessLevelSerializer : KSerializer<SshAccessLevel> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshAccessLevel", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshAccessLevel) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshAccessLevel =
        SshAccessLevel.fromRaw(decoder.decodeString())
}

/** 发送至 `sessions.answerSshAccess` 的审批决策。 */
@Serializable(with = SshAccessDecisionSerializer::class)
enum class SshAccessDecision(val rawValue: String) {
    ALLOW("allow"),
    ALLOW_READONLY("allow_readonly"),
    DENY("deny");

    companion object {
        fun fromRaw(raw: String?): SshAccessDecision? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

private object SshAccessDecisionSerializer : KSerializer<SshAccessDecision> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshAccessDecision", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshAccessDecision) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshAccessDecision =
        SshAccessDecision.fromRaw(decoder.decodeString()) ?: SshAccessDecision.DENY
}

/** 发送至 `sessions.answerSshExec` 的命令执行审批决策。 */
@Serializable(with = SshExecDecisionSerializer::class)
enum class SshExecDecision(val rawValue: String) {
    RUN("run"),
    DENY("deny");

    companion object {
        fun fromRaw(raw: String?): SshExecDecision? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

private object SshExecDecisionSerializer : KSerializer<SshExecDecision> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshExecDecision", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshExecDecision) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshExecDecision =
        SshExecDecision.fromRaw(decoder.decodeString()) ?: SshExecDecision.DENY
}

/** 发送至 `sessions.answerSshRollout` 的试跑后全量执行决策。 */
@Serializable(with = SshRolloutDecisionSerializer::class)
enum class SshRolloutDecision(val rawValue: String) {
    CONTINUE("continue"),
    STOP("stop");

    companion object {
        fun fromRaw(raw: String?): SshRolloutDecision? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

private object SshRolloutDecisionSerializer : KSerializer<SshRolloutDecision> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshRolloutDecision", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshRolloutDecision) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshRolloutDecision =
        SshRolloutDecision.fromRaw(decoder.decodeString()) ?: SshRolloutDecision.STOP
}

/** SSH 审批卡片内展示的单台目标服务器快照。 */
@Serializable
data class SshEntryTarget(
    val id: String = "",
    val alias: String = "",
    val endpoint: String = "",
    val tier: SshServerTier = SshServerTier.STANDARD,
    val jumpAlias: String? = null,
    val name: String? = null,
)

/** 命中的高危命令规则摘要。 */
@Serializable
data class SshHighRiskMatch(
    val id: String = "",
    val label: String = "",
)

/** 主机端当前活跃的会话级 SSH 访问租约（来自 `ssh.listLeases` 或 `ssh.leases` 推送）。 */
@Serializable
data class SshAccessLease(
    val id: String = "",
    val sessionId: String = "",
    val agentName: String = "",
    val serverIds: List<String> = emptyList(),
    val serverAliases: List<String> = emptyList(),
    val groupLabel: String? = null,
    val tier: SshServerTier = SshServerTier.STANDARD,
    val level: SshAccessLevel = SshAccessLevel.READ,
    val createdAt: Double = 0.0,
    val expiresAt: Double? = null,
    val approvedByDevice: String = "",
)

/**
 * `ssh_access` 条目已结算的结果，按 JSON 字段 `kind` 区分，双向编解码无损。
 */
@Serializable(with = SshAccessOutcomeSerializer::class)
sealed class SshAccessOutcome {
    /** 已授予 SSH 访问租约（支持后续记录撤销态及强制断开的连接数）。 */
    data class Granted(
        val leaseId: String,
        val level: SshAccessLevel,
        val durationMinutes: Int,
        val revoked: Boolean? = null,
        val closedConnections: Int? = null,
    ) : SshAccessOutcome()

    /** 用户拒绝访问申请。 */
    data object Denied : SshAccessOutcome()

    /** 审批等待超时。 */
    data object Expired : SshAccessOutcome()

    /** 会话结束或取消导致申请终止。 */
    data object Ended : SshAccessOutcome()
}

private object SshAccessOutcomeSerializer : KSerializer<SshAccessOutcome> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("SshAccessOutcome")

    override fun serialize(encoder: Encoder, value: SshAccessOutcome) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("SshAccessOutcome 仅支持 JSON 编码")
        val obj = when (value) {
            is SshAccessOutcome.Granted -> buildJsonObject {
                put("kind", "granted")
                put("leaseId", value.leaseId)
                put("level", value.level.rawValue)
                put("durationMinutes", value.durationMinutes)
                value.revoked?.let { put("revoked", it) }
                value.closedConnections?.let { put("closedConnections", it) }
            }
            SshAccessOutcome.Denied -> buildJsonObject { put("kind", "denied") }
            SshAccessOutcome.Expired -> buildJsonObject { put("kind", "expired") }
            SshAccessOutcome.Ended -> buildJsonObject { put("kind", "ended") }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): SshAccessOutcome {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("SshAccessOutcome 仅支持 JSON 解码")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("SshAccessOutcome 必须是 JSON 对象")
        return when (obj.str("kind")) {
            "granted" -> SshAccessOutcome.Granted(
                leaseId = obj.str("leaseId") ?: "",
                level = SshAccessLevel.fromRaw(obj.str("level")),
                durationMinutes = obj.int("durationMinutes")
                    ?: obj.double("durationMinutes")?.toInt()
                    ?: 0,
                revoked = obj.bool("revoked"),
                closedConnections = obj.int("closedConnections")
                    ?: obj.double("closedConnections")?.toInt(),
            )
            "denied" -> SshAccessOutcome.Denied
            "expired" -> SshAccessOutcome.Expired
            "ended" -> SshAccessOutcome.Ended
            else -> SshAccessOutcome.Ended
        }
    }
}

/** 会话级托管 SSH 访问租约申请卡片（`kind: "ssh_access"`）。 */
@Serializable
data class SshAccessEntry(
    val id: String,
    val targets: List<SshEntryTarget> = emptyList(),
    val groupLabel: String? = null,
    val requestedLevel: SshAccessLevel = SshAccessLevel.READ,
    val reason: String = "",
    @Serializable(with = FlexibleIntSerializer::class)
    val defaultDurationMinutes: Int = 30,
    val expiresAt: Double = 0.0,
    val outcome: SshAccessOutcome? = null,
    val device: FromDevice? = null,
    val after: String? = null,
    val kind: String = "ssh_access",
)

/** SSH 命令执行审批与批量滚动执行的生命周期阶段。 */
@Serializable(with = SshExecPhaseSerializer::class)
enum class SshExecPhase(val rawValue: String) {
    PENDING_EXEC("pending_exec"),
    CANARY_RUNNING("canary_running"),
    PENDING_ROLLOUT("pending_rollout"),
    ROLLING("rolling"),
    SETTLED("settled");

    companion object {
        fun fromRaw(raw: String?): SshExecPhase =
            entries.firstOrNull { it.rawValue == raw } ?: SETTLED
    }
}

private object SshExecPhaseSerializer : KSerializer<SshExecPhase> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshExecPhase", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshExecPhase) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshExecPhase =
        SshExecPhase.fromRaw(decoder.decodeString())
}

/** 单个目标节点的命令执行状态。 */
@Serializable(with = SshExecNodeStatusSerializer::class)
enum class SshExecNodeStatus(val rawValue: String) {
    OK("ok"),
    FAILED("failed"),
    TIMEOUT("timeout"),
    SKIPPED("skipped"),
    CANCELLED("cancelled");

    companion object {
        fun fromRaw(raw: String?): SshExecNodeStatus =
            entries.firstOrNull { it.rawValue == raw } ?: FAILED
    }
}

private object SshExecNodeStatusSerializer : KSerializer<SshExecNodeStatus> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshExecNodeStatus", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshExecNodeStatus) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshExecNodeStatus =
        SshExecNodeStatus.fromRaw(decoder.decodeString())
}

/** 单个服务器节点的 SSH 命令执行结果快照。 */
@Serializable
data class SshExecNodeOutcome(
    val serverId: String = "",
    val alias: String = "",
    val status: SshExecNodeStatus = SshExecNodeStatus.FAILED,
    @Serializable(with = FlexibleIntSerializer::class)
    val exitCode: Int? = null,
    val durationMs: Double = 0.0,
    val stdout: String? = null,
    val stderr: String? = null,
    val truncated: Boolean? = null,
    val error: String? = null,
)

/** 批量滚动执行阶段的实时进度信息。 */
@Serializable
data class SshExecProgress(
    @Serializable(with = FlexibleIntSerializer::class)
    val completed: Int = 0,
    @Serializable(with = FlexibleIntSerializer::class)
    val total: Int = 0,
    val currentAlias: String? = null,
)

/**
 * `ssh_exec` 条目已结算的结果，按 JSON 字段 `kind` 区分，双向编解码无损。
 */
@Serializable(with = SshExecOutcomeSerializer::class)
sealed class SshExecOutcome {
    /**
     * 命令执行结算（含逐节点结果列表）。
     * `kind` 取值为 `"done"`、`"stopped_on_error"`、`"canary_stopped"` 或 `"cancelled"`。
     */
    data class Finished(
        val kind: String,
        val nodes: List<SshExecNodeOutcome> = emptyList(),
        val stoppedAtAlias: String? = null,
        val durationMs: Double = 0.0,
    ) : SshExecOutcome()

    /** 用户取消了命令执行审批。 */
    data object Denied : SshExecOutcome()

    /** 审批等待超时。 */
    data object Expired : SshExecOutcome()

    /** 会话中断或结束。 */
    data object Ended : SshExecOutcome()
}

private object SshExecOutcomeSerializer : KSerializer<SshExecOutcome> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("SshExecOutcome")

    override fun serialize(encoder: Encoder, value: SshExecOutcome) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("SshExecOutcome 仅支持 JSON 编码")
        val obj = when (value) {
            is SshExecOutcome.Finished -> buildJsonObject {
                put("kind", value.kind)
                put("nodes", ModelJson.encodeToJsonElement(value.nodes))
                value.stoppedAtAlias?.let { put("stoppedAtAlias", it) }
                put("durationMs", value.durationMs)
            }
            SshExecOutcome.Denied -> buildJsonObject { put("kind", "denied") }
            SshExecOutcome.Expired -> buildJsonObject { put("kind", "expired") }
            SshExecOutcome.Ended -> buildJsonObject { put("kind", "ended") }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): SshExecOutcome {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("SshExecOutcome 仅支持 JSON 解码")
        val obj = jsonDecoder.decodeJsonElement() as? JsonObject
            ?: throw SerializationException("SshExecOutcome 必须是 JSON 对象")
        return when (val kind = obj.str("kind")) {
            "done", "stopped_on_error", "canary_stopped", "cancelled" -> {
                val nodesArr = obj["nodes"] as? JsonArray ?: JsonArray(emptyList())
                val nodes = nodesArr.mapNotNull { item ->
                    runCatching { ModelJson.decodeFromJsonElement<SshExecNodeOutcome>(item) }.getOrNull()
                }
                SshExecOutcome.Finished(
                    kind = kind,
                    nodes = nodes,
                    stoppedAtAlias = obj.str("stoppedAtAlias"),
                    durationMs = obj.double("durationMs") ?: 0.0,
                )
            }
            "denied" -> SshExecOutcome.Denied
            "expired" -> SshExecOutcome.Expired
            "ended" -> SshExecOutcome.Ended
            else -> SshExecOutcome.Ended
        }
    }
}

/** 托管 SSH 命令执行审批、试跑确认与批量执行状态卡片（`kind: "ssh_exec"`）。 */
@Serializable
data class SshExecEntry(
    val id: String,
    val targets: List<SshEntryTarget> = emptyList(),
    val command: String = "",
    val cwd: String? = null,
    val hasProduction: Boolean = false,
    val highRiskMatches: List<SshHighRiskMatch> = emptyList(),
    val defaultCanary: Boolean = false,
    val canaryTargetAlias: String = "",
    val fullAccessOverride: Boolean = false,
    val expiresAt: Double? = null,
    val phase: SshExecPhase = SshExecPhase.PENDING_EXEC,
    val canaryResult: SshExecNodeOutcome? = null,
    val progress: SshExecProgress? = null,
    val outcome: SshExecOutcome? = null,
    val device: FromDevice? = null,
    val after: String? = null,
    val kind: String = "ssh_exec",
)

/** SSH 主机公钥安全拦截告警类型。 */
@Serializable(with = SshAlertKindSerializer::class)
enum class SshAlertKind(val rawValue: String) {
    HOST_KEY_MISMATCH("host_key_mismatch"),
    UNVERIFIED_HOST("unverified_host");

    companion object {
        fun fromRaw(raw: String?): SshAlertKind =
            entries.firstOrNull { it.rawValue == raw } ?: UNVERIFIED_HOST
    }
}

private object SshAlertKindSerializer : KSerializer<SshAlertKind> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("SshAlertKind", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: SshAlertKind) =
        encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): SshAlertKind =
        SshAlertKind.fromRaw(decoder.decodeString())
}

/** SSH 主机公钥变更或未验证时的硬阻断安全告警卡片（`kind: "ssh_alert"`）。 */
@Serializable
data class SshAlertEntry(
    val id: String,
    val alertKind: SshAlertKind = SshAlertKind.UNVERIFIED_HOST,
    val serverId: String = "",
    val alias: String = "",
    val endpoint: String = "",
    val expectedAlgorithm: String? = null,
    val expectedFingerprint: String? = null,
    val receivedAlgorithm: String? = null,
    val receivedFingerprint: String? = null,
    val after: String? = null,
    val kind: String = "ssh_alert",
)
