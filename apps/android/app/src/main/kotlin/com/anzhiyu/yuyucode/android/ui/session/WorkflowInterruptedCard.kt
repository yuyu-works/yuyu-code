package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.tasks.taskBlockedElsewhereText
import com.anzhiyu.yuyucode.android.ui.tasks.taskBlockedReasonText
import com.anzhiyu.yuyucode.kit.client.WorkflowContinueOutcome
import com.anzhiyu.yuyucode.kit.client.continueInterruptedWorkflow
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.model.CircuitBreakerKind
import com.anzhiyu.yuyucode.kit.model.SessionInterruptedBannerState
import com.anzhiyu.yuyucode.kit.model.StuckReason
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.WorkflowContinueAction
import com.anzhiyu.yuyucode.kit.model.WorkflowHostCapabilities
import com.anzhiyu.yuyucode.kit.model.WorkflowInterruptionKind
import com.anzhiyu.yuyucode.kit.model.WorkflowTaskInterruption
import com.anzhiyu.yuyucode.kit.model.resolveWorkflowTaskInterruption

/** Result of invoking the host RPC that continues an interrupted or stopped workflow task. */
internal sealed interface WorkflowContinueResult {
    data object Cancelled : WorkflowContinueResult
    data class Updated(val view: TaskView) : WorkflowContinueResult
    data class AlreadyContinued(val view: TaskView?) : WorkflowContinueResult
    data class Failed(val message: String) : WorkflowContinueResult
}

/**
 * Executes the host-supported continue action via [continueInterruptedWorkflow], recording
 * unsupported RPC methods on older hosts and treating stale state / retry conflicts neutrally.
 */
internal suspend fun executeWorkflowContinue(
    host: HostModel,
    interruption: WorkflowTaskInterruption,
    hostVersion: String?,
    localeKey: String = "en",
    unsupportedMethods: Set<String> = emptySet(),
    note: String? = null,
    unlimited: Boolean = false,
): WorkflowContinueResult {
    if (!host.answers.verifyAllow(allows = true)) return WorkflowContinueResult.Cancelled
    // The client rereads reopen/retrigger targets. Retry and extension also need a live match.
    if (interruption.continueAction == WorkflowContinueAction.RETRY_STEP ||
        interruption.continueAction == WorkflowContinueAction.EXTEND_CIRCUIT_BREAKER
    ) {
        val fresh = runCatchingActive { host.client.task(interruption.taskId) }.getOrElse {
            return WorkflowContinueResult.Failed(it.message ?: YuyuStrings.t("Something went wrong"))
        }
        val current = resolveWorkflowTaskInterruption(fresh.summary, fresh, hostVersion, localeKey, unsupportedMethods)
        if (current == null || current.taskId != interruption.taskId || current.stepId != interruption.stepId ||
            current.roundId != interruption.roundId || current.continueAction != interruption.continueAction ||
            current.circuitBreakerNeed?.copy(elapsedMs = 0.0) != interruption.circuitBreakerNeed?.copy(elapsedMs = 0.0)
        ) {
            return WorkflowContinueResult.AlreadyContinued(fresh)
        }
    }
    return when (
        val outcome = host.client.continueInterruptedWorkflow(
            interruption = interruption,
            hostVersion = hostVersion,
            localeKey = localeKey,
            unsupportedMethods = unsupportedMethods,
            note = note,
            unlimited = unlimited,
        )
    ) {
        is WorkflowContinueOutcome.Continued -> {
            host.refreshAll()
            WorkflowContinueResult.Updated(outcome.view)
        }
        is WorkflowContinueOutcome.AlreadyContinued -> {
            host.refreshAll()
            WorkflowContinueResult.AlreadyContinued(outcome.view)
        }
        is WorkflowContinueOutcome.MethodUnsupported -> {
            if (outcome.method.isNotEmpty()) {
                host.markTaskMethodUnsupported(outcome.method)
            }
            WorkflowContinueResult.Failed(YuyuStrings.t("Kettu on that computer is too old for this."))
        }
        is WorkflowContinueOutcome.Failed -> {
            WorkflowContinueResult.Failed(outcome.message ?: YuyuStrings.t("Something went wrong"))
        }
    }
}

private fun workflowInterruptionDetail(
    interruption: WorkflowTaskInterruption,
    agentName: (String) -> String = { it },
): String? {
    return when (interruption.kind) {
        WorkflowInterruptionKind.STUCK -> {
            val head = when (interruption.stuckReason) {
                StuckReason.SEND_BACK_LIMIT -> YuyuStrings.t("Send-back limit reached")
                StuckReason.NO_REPORT -> YuyuStrings.t("The agent finished without reporting an outcome")
                StuckReason.NO_PICK -> YuyuStrings.t("No agent could be chosen for the next step")
                StuckReason.PICKS_REFUSED -> YuyuStrings.t("The chosen agent could not start")
                StuckReason.SESSION_GONE -> YuyuStrings.t("The step's session is gone")
                StuckReason.START_FAILED -> YuyuStrings.t("Could not start the step")
                StuckReason.MERGE_FAILED -> YuyuStrings.t("Could not merge step branches")
                StuckReason.PATHS_OUTSIDE -> YuyuStrings.t("The step changed files outside its allowed paths.")
                StuckReason.UNKNOWN, null -> null
            }
            val detail = interruption.detail?.trim()?.takeIf { it.isNotEmpty() }
            when {
                head != null && detail != null -> "$head: $detail"
                head != null -> head
                detail != null -> detail
                else -> null
            }
        }
        WorkflowInterruptionKind.BLOCKED -> interruption.blockedReason?.let { reason ->
            taskBlockedReasonText(reason, agentName = agentName)
        }
        WorkflowInterruptionKind.END_MERGE -> interruption.detail?.trim()?.takeIf { it.isNotEmpty() }
            ?: YuyuStrings.t("The task's branch didn't merge at the end")
        WorkflowInterruptionKind.CIRCUIT_BREAKER -> when (interruption.circuitBreakerNeed?.reason) {
            CircuitBreakerKind.MAX_DURATION -> YuyuStrings.t("Paused by global duration limit")
            CircuitBreakerKind.MAX_ROUNDS -> YuyuStrings.t("Paused by global round limit")
            CircuitBreakerKind.UNKNOWN, null -> YuyuStrings.t("Task paused by circuit breaker")
        }
        WorkflowInterruptionKind.CANCELLED, WorkflowInterruptionKind.STOPPED_ROUND -> null
    }
}

private fun workflowContinueButtonLabel(interruption: WorkflowTaskInterruption, busy: Boolean): String {
    if (busy) return YuyuStrings.t("Continuing…")
    return when (interruption.continueAction) {
        WorkflowContinueAction.EXTEND_CIRCUIT_BREAKER -> {
            if (interruption.circuitBreakerNeed?.reason == CircuitBreakerKind.MAX_DURATION) {
                YuyuStrings.tf("Add %lld minutes and continue", WorkflowHostCapabilities.DEFAULT_EXTEND_DURATION_MINUTES)
            } else {
                YuyuStrings.tf("Add %lld rounds and continue", WorkflowHostCapabilities.DEFAULT_EXTEND_ROUNDS)
            }
        }
        else -> YuyuStrings.t("Continue")
    }
}

/**
 * Recovery card shown inside an origin or step session when a running workflow task stopped
 * mid-way (stuck, blocked, merge conflict, circuit breaker, or stopped round). Names the step
 * where it stopped and offers host-gated "Continue", "Open this step’s session", and
 * "Stop workflow" actions.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WorkflowInterruptedCard(
    interruption: WorkflowTaskInterruption,
    currentSessionId: String?,
    isOnline: Boolean,
    busy: Boolean,
    error: String?,
    canOpenStepSession: Boolean,
    showTaskLink: Boolean = true,
    agentName: (String) -> String = { it },
    onContinue: () -> Unit,
    onOpenStepSession: () -> Unit,
    onOpenTask: (() -> Unit)? = null,
    onStopWorkflow: (() -> Unit)? = null,
    onDismiss: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val isErrorKind = interruption.kind == WorkflowInterruptionKind.STUCK ||
        interruption.kind == WorkflowInterruptionKind.END_MERGE
    val accentColor = when {
        isErrorKind -> colors.dangerStrong
        interruption.kind == WorkflowInterruptionKind.STOPPED_ROUND ||
            interruption.kind == WorkflowInterruptionKind.CIRCUIT_BREAKER -> colors.warning
        else -> colors.att
    }
    val borderColor = when {
        isErrorKind -> colors.dangerBorder
        else -> colors.attRing
    }
    val title = when (interruption.kind) {
        WorkflowInterruptionKind.CIRCUIT_BREAKER -> YuyuStrings.t("Task paused by circuit breaker")
        else -> YuyuStrings.t("Workflow interrupted")
    }
    val detail = workflowInterruptionDetail(interruption, agentName)
    val elsewhere = if (interruption.kind == WorkflowInterruptionKind.BLOCKED) {
        interruption.blockedReason?.let { taskBlockedElsewhereText(it) }
    } else {
        null
    }
    val canContinue = interruption.continueAction != null && isOnline &&
        interruption.circuitBreakerNeed?.reason != CircuitBreakerKind.UNKNOWN
    val showStepSessionButton = canOpenStepSession &&
        !interruption.stepSessionId.isNullOrBlank() &&
        interruption.stepSessionId != currentSessionId
    val showOpenTaskButton = showTaskLink && onOpenTask != null && !showStepSessionButton
    val showStopButton = onStopWorkflow != null && isOnline
    val dismissLabel = YuyuStrings.t("Dismiss")

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        shape = RoundedCornerShape(16.dp),
        color = colors.card,
        border = BorderStroke(1.dp, borderColor),
        shadowElevation = 2.dp,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = accentColor)
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (showTaskLink && onOpenTask != null && showStepSessionButton) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(onClick = onOpenTask)
                            .padding(horizontal = 6.dp, vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Open task"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink2,
                            maxLines = 1,
                            softWrap = false,
                        )
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.ink3)
                    }
                }
                if (onDismiss != null) {
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(CircleShape)
                            .clickable(enabled = !busy, onClick = onDismiss)
                            .semantics {
                                role = Role.Button
                                contentDescription = dismissLabel
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.ink3)
                    }
                }
            }

            Text(
                text = YuyuStrings.tf("Stopped at %@", interruption.stepName),
                style = YuyuType.facts.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )

            if (!detail.isNullOrBlank()) {
                Text(
                    text = detail,
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = colors.ink2,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (!elsewhere.isNullOrBlank()) {
                Text(
                    text = elsewhere,
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = colors.ink2,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (!error.isNullOrBlank()) {
                Text(
                    text = error,
                    style = YuyuType.facts.copy(fontSize = 12.5.sp),
                    color = colors.dangerStrong,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (canContinue || showStepSessionButton || showOpenTaskButton || showStopButton) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (canContinue) {
                        YuyuButton(
                            text = workflowContinueButtonLabel(interruption, busy),
                            icon = if (busy) null else YuyuIcon.Refresh,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            enabled = !busy,
                            loading = busy,
                            maxLines = Int.MAX_VALUE,
                            onClick = onContinue,
                        )
                    }
                    if (showStepSessionButton) {
                        YuyuButton(
                            text = YuyuStrings.t("Open this step’s session"),
                            icon = YuyuIcon.Chat,
                            style = if (canContinue) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                            compact = true,
                            enabled = !busy,
                            maxLines = Int.MAX_VALUE,
                            onClick = onOpenStepSession,
                        )
                    } else if (showOpenTaskButton) {
                        YuyuButton(
                            text = YuyuStrings.t("Open task"),
                            icon = YuyuIcon.Flowchart,
                            style = if (canContinue) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                            compact = true,
                            enabled = !busy,
                            maxLines = Int.MAX_VALUE,
                            onClick = { onOpenTask?.invoke() },
                        )
                    }
                    if (showStopButton) {
                        YuyuButton(
                            text = YuyuStrings.t("Stop workflow"),
                            icon = YuyuIcon.StopCircle,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = !busy,
                            maxLines = Int.MAX_VALUE,
                            onClick = { onStopWorkflow?.invoke() },
                        )
                    }
                }
            }
        }
    }
}

/**
 * Recovery banner for a regular or Bot main session interrupted by a computer restart, update, or
 * unexpected exit (mirrors Desktop `InterruptedRow`).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SessionInterruptedCard(
    banner: SessionInterruptedBannerState,
    busy: Boolean,
    error: String?,
    onContinue: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val title = when (banner.interrupted.reason) {
        "update" -> YuyuStrings.t("Interrupted by update restart")
        "crash" -> YuyuStrings.t("Interrupted when Kettu exited unexpectedly")
        else -> YuyuStrings.t("Interrupted by restart")
    }
    val note = when {
        banner.interrupted.waitingBackground == true -> YuyuStrings.t("Its loop or timer is paused until you continue")
        banner.interrupted.waitingForUser == true -> YuyuStrings.t("It was waiting for your input")
        else -> YuyuStrings.t("Review where it left off, then continue")
    }

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        shape = RoundedCornerShape(16.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
        shadowElevation = 2.dp,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.warning)
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }

            Text(
                text = note,
                style = YuyuType.facts.copy(fontSize = 13.sp),
                color = colors.ink2,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )

            if (!error.isNullOrBlank()) {
                Text(
                    text = error,
                    style = YuyuType.facts.copy(fontSize = 12.5.sp),
                    color = colors.dangerStrong,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (banner.canResume) {
                    YuyuButton(
                        text = if (busy) YuyuStrings.t("Continuing…") else YuyuStrings.t("Continue"),
                        icon = if (busy) null else YuyuIcon.Refresh,
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = !busy,
                        loading = busy,
                        maxLines = Int.MAX_VALUE,
                        onClick = onContinue,
                    )
                }
                YuyuButton(
                    text = YuyuStrings.t("Dismiss"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = !busy,
                    maxLines = Int.MAX_VALUE,
                    onClick = onDismiss,
                )
            }
        }
    }
}
