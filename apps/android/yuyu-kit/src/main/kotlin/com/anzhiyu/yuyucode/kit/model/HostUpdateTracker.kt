package com.anzhiyu.yuyucode.kit.model

/**
 * 单台主机远程更新的纯 Kotlin 客户端状态机：
 * 负责追踪点击后的瞬时提交态、主机推送的全生命周期状态，以及重启安装期间的断连与重连版本和解。
 */
data class HostUpdateTracker(
    /** 主机最近一次上报的更新状态。 */
    val status: HostUpdateStatus? = null,
    /** 正在飞行中的客户端操作，用于点击瞬间立即给出加载反馈。 */
    val pendingAction: PendingAction? = null,
    /** 处于安装重启过程中的跨断连跟踪会话。 */
    val restartSession: RestartSession? = null,
    /** 主机重启升级成功后保留的一次性完成提示。 */
    val completedUpdate: CompletedUpdate? = null,
) {
    /** 客户端已发出 RPC、尚未收到响应或状态推进时的瞬时操作类型。 */
    sealed class PendingAction {
        data object Downloading : PendingAction()
        data object Restarting : PendingAction()
        data class Confirming(val action: UpdateConfirmationAction) : PendingAction()
        data object Cancelling : PendingAction()
    }

    /** 主机因安装更新而重启的跨断连会话上下文。 */
    data class RestartSession(
        /** 重启前主机正在运行的版本号。 */
        val fromVersion: String,
        /** 本次预期升级到的目标版本号（若主机已提供）。 */
        val targetVersion: String? = null,
        /** 进入重启阶段的 Epoch 毫秒时间戳。 */
        val startedAtMs: Long,
        /** 是否已经历了主机关闭导致的连接断开。 */
        val sawDisconnect: Boolean = false,
        /** 关联的更新请求 ID。 */
        val requestId: String? = null,
    )

    /** 重启重连后确认主机版本号已升级的完成记录。 */
    data class CompletedUpdate(
        val fromVersion: String,
        val toVersion: String,
        val completedAtMs: Long,
    )

    companion object {
        /** 默认判定重启耗时过长的超时阈值（5 分钟）。 */
        const val DEFAULT_RESTART_TIMEOUT_MS: Long = 300_000L
    }

    /** 当前是否正处于更新重启安装流程中（包括已发重启指令、正在重启，以及重启引发的预期断连期）。 */
    val isRestarting: Boolean
        get() = restartSession != null || status?.effectivePhase == HostUpdateStatus.Phase.Restarting

    /** 判断重启等待是否超过指定阈值。 */
    fun isRestartTimedOut(
        nowMs: Long,
        thresholdMs: Long = DEFAULT_RESTART_TIMEOUT_MS,
    ): Boolean {
        val session = restartSession ?: return false
        return nowMs - session.startedAtMs >= thresholdMs
    }

    /** 用户点击更新相关按钮时立即记录瞬时操作，消除网络往返前的无反馈空白。 */
    fun beginAction(action: PendingAction): HostUpdateTracker = copy(
        pendingAction = action,
        completedUpdate = null,
    )

    /** RPC 返回后结算瞬时操作，并立即应用同步返回的最新状态（同时兼容旧版主机返回 `null`）。 */
    fun finishAction(
        returnedStatus: HostUpdateStatus?,
        expectedRestart: Boolean = false,
        nowMs: Long,
    ): HostUpdateTracker {
        val cleared = copy(pendingAction = null)
        if (returnedStatus != null) {
            return cleared.apply(status = returnedStatus, nowMs = nowMs)
        }
        val currentStatus = cleared.status
        if (expectedRestart && currentStatus != null) {
            // 旧版主机调用 `updates.restart` 只返回 null，提前建立重启会话以平滑承接随后的断连。
            return cleared.startRestartSession(
                fromVersion = currentStatus.current,
                targetVersion = currentStatus.targetVersion,
                requestId = currentStatus.requestId,
                nowMs = nowMs,
            )
        }
        return cleared
    }

    /** RPC 抛出错误时清理瞬时操作态。 */
    fun failAction(): HostUpdateTracker = copy(pendingAction = null)

    /** 应用主机通过 RPC 返回或 `updates.changed` 推送的最新更新状态。 */
    fun apply(status: HostUpdateStatus, nowMs: Long): HostUpdateTracker {
        val phase = status.effectivePhase
        val base = copy(status = status, pendingAction = null)

        if (phase == HostUpdateStatus.Phase.Restarting) {
            return base.copy(completedUpdate = null).startRestartSession(
                fromVersion = status.current,
                targetVersion = status.targetVersion,
                requestId = status.requestId,
                nowMs = nowMs,
            )
        }

        // 正在等待重启安装的主机重新发来非重启态时，根据版本号判断是否已升级成功或中止回退。
        val session = base.restartSession
        if (session != null) {
            if (status.current != session.fromVersion || status.updatedFrom == session.fromVersion) {
                return base.copy(
                    restartSession = null,
                    completedUpdate = CompletedUpdate(
                        fromVersion = session.fromVersion,
                        toVersion = status.current,
                        completedAtMs = nowMs,
                    ),
                )
            }
            if (phase != HostUpdateStatus.Phase.Accepted) {
                // 仍为旧版本且退出重启阶段（例如取消、失败、等待确认或回到就绪），清理重启会话以显示真实状态。
                return base.copy(restartSession = null)
            }
        }
        return base
    }

    /** 连接状态变更时更新重启会话（断开时标记预期断连并清理瞬时提交态，绝不抹除最后一次状态）。 */
    fun connectionChanged(connected: Boolean, nowMs: Long): HostUpdateTracker {
        if (connected) return this
        val cleared = copy(pendingAction = null)
        val existing = cleared.restartSession
        if (existing != null) {
            return cleared.copy(restartSession = existing.copy(sawDisconnect = true))
        }
        val currentStatus = cleared.status
        if (currentStatus != null && currentStatus.effectivePhase == HostUpdateStatus.Phase.Restarting) {
            return cleared.copy(
                restartSession = RestartSession(
                    fromVersion = currentStatus.current,
                    targetVersion = currentStatus.targetVersion,
                    startedAtMs = nowMs,
                    sawDisconnect = true,
                    requestId = currentStatus.requestId,
                ),
            )
        }
        return cleared
    }

    /** 主机重新连接并读取完 `host.info` 与 `updates.status` 后的状态和解。 */
    fun reconciledAfterReconnect(
        detailsVersion: String?,
        status: HostUpdateStatus?,
        nowMs: Long,
    ): HostUpdateTracker {
        if (status != null) {
            return apply(status = status, nowMs = nowMs)
        }
        val session = restartSession ?: return this
        if (detailsVersion.isNullOrEmpty()) return this
        if (detailsVersion != session.fromVersion) {
            val existingStatus = this.status
            val reconciledStatus = if (
                existingStatus?.current == session.fromVersion ||
                existingStatus?.effectivePhase == HostUpdateStatus.Phase.Restarting
            ) {
                HostUpdateStatus(
                    state = HostUpdateStatus.State.Idle(checkedAt = null),
                    current = detailsVersion,
                    mode = existingStatus.mode,
                    updatedFrom = session.fromVersion,
                    phase = HostUpdateStatus.Phase.Idle,
                )
            } else {
                existingStatus
            }
            return copy(
                status = reconciledStatus,
                restartSession = null,
                completedUpdate = CompletedUpdate(
                    fromVersion = session.fromVersion,
                    toVersion = detailsVersion,
                    completedAtMs = nowMs,
                ),
            )
        }
        return this
    }

    /** 主动清除一次性升级完成横幅（如用户关闭提示或重新发起检查更新）。 */
    fun dismissCompletedUpdate(): HostUpdateTracker = copy(completedUpdate = null)

    private fun startRestartSession(
        fromVersion: String,
        targetVersion: String?,
        requestId: String?,
        nowMs: Long,
    ): HostUpdateTracker {
        val existing = restartSession
        val nextSession = if (existing != null && existing.fromVersion == fromVersion) {
            existing.copy(
                targetVersion = existing.targetVersion ?: targetVersion,
                requestId = existing.requestId ?: requestId,
            )
        } else {
            RestartSession(
                fromVersion = fromVersion,
                targetVersion = targetVersion,
                startedAtMs = nowMs,
                sawDisconnect = false,
                requestId = requestId,
            )
        }
        return copy(restartSession = nextSession)
    }
}
