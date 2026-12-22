package com.anzhiyu.yuyucode.android.ui.composer

import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.CardWindow
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.PlanLimitLevel
import com.anzhiyu.yuyucode.kit.model.holding
import com.anzhiyu.yuyucode.kit.model.isReached
import com.anzhiyu.yuyucode.kit.model.isStale
import com.anzhiyu.yuyucode.kit.model.tightest

/**
 * 会话套餐限额的解析目标：进入待切换智能体状态（`pendingSwitchAgentId != null`）时，
 * 套餐限额及账号标签跟随即将接手的目标智能体，避免继续读取旧智能体限额池并与新模型错配。
 */
internal data class SessionPlanLimitTarget(
    /** 生效于套餐限额的智能体 ID；待切换时为目标智能体 ID，否则为当前会话智能体 ID。 */
    val agentId: String?,
    /** 与 [agentId] 对应的智能体状态；当目标智能体不在列表中时为 null，绝不回退旧智能体。 */
    val agent: AgentStatus?,
    /** 套餐限额分区展示的账号或智能体名称标签。 */
    val detailLabel: String,
    /** 是否处于待切换智能体状态。 */
    val isPendingSwitch: Boolean,
)

/**
 * 解析当前会话用于套餐限额展示与计算的目标智能体：
 * - 当 [pendingSwitchAgentId] 非空时，严格跟随该目标智能体，找不到时不回退原智能体；
 * - 取消切换（[pendingSwitchAgentId] 为空）后，自动恢复原会话智能体 [sessionAgentId]。
 */
internal fun resolveSessionPlanLimitTarget(
    sessionAgentId: String?,
    pendingSwitchAgentId: String?,
    agents: List<AgentStatus>,
): SessionPlanLimitTarget {
    val pendingId = pendingSwitchAgentId?.takeIf { it.isNotBlank() }
    val normalizedSessionId = sessionAgentId?.takeIf { it.isNotBlank() }
    val targetAgentId = pendingId ?: normalizedSessionId
    val targetAgent = targetAgentId?.let { id -> agents.firstOrNull { it.id == id } }
    val detailLabel = targetAgent?.account?.label?.takeIf { it.isNotBlank() }
        ?: targetAgent?.name?.takeIf { it.isNotBlank() }
        ?: ""
    return SessionPlanLimitTarget(
        agentId = targetAgentId,
        agent = targetAgent,
        detailLabel = detailLabel,
        isPendingSwitch = pendingId != null,
    )
}

/**
 * 解析用于匹配套餐限额模型池的模型选项：
 * - 非待切换状态（或待切换目标与当前会话智能体一致）：优先取当前会话的 [sessionModelOption]，
 *   缺失时回退为 [summaryModel] 构造的模型选项；
 * - 待切换至新智能体状态：优先取目标智能体显式选择的 [pendingModelOption]，
 *   其次取 [agentOptions] 中目标智能体启动配置（`startConfig`）的默认/记住模型选项；
 *   若目标模型尚未可知则返回 null，避免拿旧智能体模型错配目标智能体的限额池。
 */
internal fun resolveActiveModelForPlanLimits(
    sessionAgentId: String?,
    pendingSwitchAgentId: String?,
    sessionModelOption: ConfigOption?,
    summaryModel: String?,
    agentOptions: List<AgentOptions> = emptyList(),
    pendingModelOption: ConfigOption? = null,
): ConfigOption? {
    val pendingId = pendingSwitchAgentId?.takeIf { it.isNotBlank() }
    val normalizedSessionId = sessionAgentId?.takeIf { it.isNotBlank() }
    if (pendingId == null || pendingId == normalizedSessionId) {
        return sessionModelOption ?: ConfigOption.modelOption(null, summaryModel)
    }
    if (pendingModelOption != null) {
        return pendingModelOption
    }
    val targetOptions = agentOptions.firstOrNull { it.agentId == pendingId } ?: return null
    return targetOptions
        .startConfig()
        .firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
}

/**
 * 解析底栏信息行应当展示的最紧张套餐限额窗口，确保待切换智能体时按目标智能体及其模型池隔离计算。
 */
internal fun resolveComposerTightestLimitWindow(
    sessionAgentId: String?,
    pendingSwitchAgentId: String?,
    agents: List<AgentStatus>,
    sessionModelOption: ConfigOption?,
    summaryModel: String?,
    agentOptions: List<AgentOptions>,
    nowMs: Double,
    pendingModelOption: ConfigOption? = null,
    lastTurn: LastTurn? = null,
): CardWindow? {
    val target = resolveSessionPlanLimitTarget(
        sessionAgentId = sessionAgentId,
        pendingSwitchAgentId = pendingSwitchAgentId,
        agents = agents,
    )
    val activeModel = resolveActiveModelForPlanLimits(
        sessionAgentId = sessionAgentId,
        pendingSwitchAgentId = pendingSwitchAgentId,
        sessionModelOption = sessionModelOption,
        summaryModel = summaryModel,
        agentOptions = agentOptions,
        pendingModelOption = pendingModelOption,
    )
    val limits = target.agent?.limits.orEmpty()
    val readings = limits.holding(activeModel)
    // Of several used up windows, the last to reset is the one the session has to wait for.
    readings.filter { it.isReached(nowMs) }.maxByOrNull { it.resetsAt ?: Double.POSITIVE_INFINITY }
        ?.let { return usedUp(it) }
    val live = readings.tightest(nowMs)
    if (target.isPendingSwitch || lastTurn?.reason != LastTurn.Reason.LIMIT) return live
    val limit = lastTurn.limit ?: return live
    // Extra usage lets the next turn through the window that stopped this one.
    if (limits.any { it.window == limit.window && it.extraUsage == true && !it.isStale(nowMs) }) return live
    if (readings.any { it.observedAt > lastTurn.endedAt } || limit.resetsAt?.let { it <= nowMs } == true) return live
    val stopped = PlanLimit(
        window = limit.window, label = limit.label, usedPercent = 100.0, resetsAt = limit.resetsAt,
        state = PlanLimit.State.REACHED, observedAt = lastTurn.endedAt,
    )
    return listOf(stopped).holding(activeModel).firstOrNull()?.let(::usedUp) ?: live
}

private fun usedUp(limit: PlanLimit): CardWindow =
    CardWindow(limit, percent = 100, level = PlanLimitLevel.BAD, reached = true)
