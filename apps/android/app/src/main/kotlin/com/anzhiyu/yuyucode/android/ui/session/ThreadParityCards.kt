package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.BackgroundTasksMark
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.LocalThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.composer.PlanLimitSingleRing
import com.anzhiyu.yuyucode.android.ui.composer.planLimitBarName
import com.anzhiyu.yuyucode.android.ui.home.formatLimitResetTime
import com.anzhiyu.yuyucode.android.ui.requests.FileAccessRequestBody
import com.anzhiyu.yuyucode.kit.model.CardWindow
import com.anzhiyu.yuyucode.kit.model.DecisionAnswerKind
import com.anzhiyu.yuyucode.kit.model.FILE_ACCESS_TOOL
import com.anzhiyu.yuyucode.kit.model.FileAccessCopiedFile
import com.anzhiyu.yuyucode.kit.model.FileAccessEntry
import com.anzhiyu.yuyucode.kit.model.FileAccessMode
import com.anzhiyu.yuyucode.kit.model.FileAccessOutcome
import com.anzhiyu.yuyucode.kit.model.FromYuyuEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDelegationEntry
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.UserEntry
import com.anzhiyu.yuyucode.kit.model.describeFileAccessPath
import com.anzhiyu.yuyucode.kit.model.inferFileAccessHomeDir
import com.anzhiyu.yuyucode.kit.model.plainText
import com.anzhiyu.yuyucode.kit.model.waitsForTasks
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import java.text.DateFormat
import java.util.Calendar
import java.util.Date

// ============================================================================
// 1. Kettu Resume / Retry / System Divider (`g4-thread/kettu-divider.html`)
// ============================================================================

@Composable
internal fun YuyuDividerRow(
    entry: UserEntry,
    modifier: Modifier = Modifier,
) {
    val event = entry.kettuEvent ?: return
    val colors = Palette.colors
    var expanded by remember(entry.id) { mutableStateOf(false) }
    var showFullPrompt by remember(entry.id) { mutableStateOf(false) }

    val promptText = remember(entry.content) { entry.content.plainText().trim() }
    val (icon, title) = when (event) {
        is FromYuyuEvent.Resumed -> {
            val prefix = when (event.reason) {
                "update" -> if (!event.version.isNullOrBlank()) {
                    YuyuStrings.tf("Kettu updated to %@", event.version!!)
                } else {
                    YuyuStrings.t("Kettu restarted for an update")
                }
                "crash" -> YuyuStrings.t("Kettu quit unexpectedly")
                else -> YuyuStrings.t("Kettu restarted")
            }
            val suffix = when (event.waiting) {
                "background" -> YuyuStrings.t("Checking background work, then continuing")
                "user" -> YuyuStrings.t("Checking what still needs you, then continuing")
                else -> YuyuStrings.t("Continuing where it stopped")
            }
            YuyuIcon.Rotate to "$prefix · $suffix"
        }
        is FromYuyuEvent.Retried ->
            YuyuIcon.Refresh to "${YuyuStrings.t("Retrying")} · ${YuyuStrings.t("Continuing where it stopped")}"
        is FromYuyuEvent.FileAccessReopened ->
            YuyuIcon.FolderOpen to YuyuStrings.t("Kettu reopened with Full Disk Access · continuing the task")
        is FromYuyuEvent.FileAccessAllowed -> {
            val label = event.label?.takeIf { it.isNotBlank() }
            YuyuIcon.Check to if (label != null) {
                YuyuStrings.tf("Allowed reading %@, continue the task", label)
            } else {
                YuyuStrings.t("File access allowed · Continuing")
            }
        }
        is FromYuyuEvent.WorkAsks -> YuyuIcon.Check to YuyuStrings.t("Sent your answer to the agent")
        is FromYuyuEvent.DecisionAnswer -> YuyuIcon.Shapes to YuyuStrings.t("Sent your decision to the agent")
        is FromYuyuEvent.DecisionUndo -> YuyuIcon.Undo to YuyuStrings.t("Undid decision · Continuing")
        is FromYuyuEvent.InboxAnswer -> YuyuIcon.Inbox to YuyuStrings.t("Replied from inbox")
        is FromYuyuEvent.WorkStall, is FromYuyuEvent.Other ->
            YuyuIcon.Info to YuyuStrings.t("Yuyu Code sent this session a message")
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            HorizontalDivider(modifier = Modifier.weight(1f), thickness = 0.5.dp, color = colors.line)
            Row(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(colors.subtle)
                    .border(0.5.dp, colors.line, CircleShape)
                    .clickable(enabled = promptText.isNotEmpty()) { expanded = !expanded }
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                YuyuIconView(icon = icon, size = 12.dp, tint = colors.ink3)
                Text(
                    text = title,
                    style = YuyuType.tag.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (promptText.isNotEmpty()) {
                    YuyuIconView(
                        icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                        size = 11.dp,
                        tint = colors.faint,
                    )
                }
            }
            HorizontalDivider(modifier = Modifier.weight(1f), thickness = 0.5.dp, color = colors.line)
        }

        if (expanded && promptText.isNotEmpty()) {
            val isLong = promptText.length > 360
            val shown = if (showFullPrompt || !isLong) promptText else promptText.take(360) + "…"
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Sent to the agent"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink3,
                )
                SelectionContainer {
                    Text(
                        text = shown,
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
                if (isLong) {
                    Text(
                        text = if (showFullPrompt) YuyuStrings.t("Show less") else YuyuStrings.t("Show all it was given"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { showFullPrompt = !showFullPrompt }
                            .padding(vertical = 2.dp),
                    )
                }
            }
        }
    }
}

/** Formats display-only action text for `WorkAsks`, keeping question/elicitation text verbatim and renaming approval tool labels. */
internal fun formatWorkAsksAction(event: FromYuyuEvent.WorkAsks): String {
    val label = event.label.takeIf { it.isNotBlank() }
    return when (event.ask) {
        "question" -> if (label != null) YuyuStrings.tf("asks: %@", label) else YuyuStrings.t("has a question")
        "plan" -> YuyuStrings.t("sent its plan for review")
        "elicitation" -> if (label != null) YuyuStrings.tf("waits for an answer: %@", label) else YuyuStrings.t("waits for an answer")
        else -> if (label != null) YuyuStrings.tf("asks to approve: %@", McpCall.displayTitle(label)) else YuyuStrings.t("asks for approval")
    }
}

internal data class YuyuEventContent(
    val icon: YuyuIcon,
    val text: String,
    val target: SessionRef? = null,
    val canExpand: Boolean = true,
)

internal fun UserEntry.yuyuEventContent(
    currentHostId: String,
    sessionTitle: (SessionRef) -> String?,
): YuyuEventContent? {
    return when (val event = kettuEvent) {
        null -> null
        is FromYuyuEvent.WorkStall -> {
            val target = from?.sessionId?.takeIf { it.isNotBlank() }?.let { sid ->
                SessionRef(from?.hostId?.takeIf { it.isNotBlank() } ?: currentHostId, sid)
            }
            val title = target?.let(sessionTitle)?.takeIf { it.isNotBlank() }
                ?: from?.title?.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("Work session")
            val displayTitle = from?.hostName?.takeIf { it.isNotBlank() }?.let { "$it · $title" } ?: title
            val notice = YuyuStrings.tf("is still running, with no activity for %lld minutes", event.minutes)
            YuyuEventContent(YuyuIcon.AlertCircle, "$displayTitle $notice", target, canExpand = false)
        }
        is FromYuyuEvent.WorkAsks -> {
            val actionText = formatWorkAsksAction(event)
            val head = from?.title?.takeIf { it.isNotBlank() }?.let { "$it · $actionText" } ?: actionText
            val target = from?.sessionId?.takeIf { it.isNotBlank() }?.let { SessionRef(currentHostId, it) }
            YuyuEventContent(YuyuIcon.Bell, head, target)
        }
        is FromYuyuEvent.Resumed -> {
            val line = when (event.reason) {
                "background" -> YuyuStrings.t("The computer was cut off while background work ran; Kettu asked this work to check it and continue")
                "released" -> YuyuStrings.t("Started again; Kettu asked this work to continue from where it stopped")
                else -> YuyuStrings.t("The computer was cut off; Kettu asked this work to continue from where it stopped")
            }
            YuyuEventContent(YuyuIcon.Rotate, line)
        }
        is FromYuyuEvent.DecisionAnswer -> {
            val label = event.optionLabel?.takeIf { it.isNotBlank() }
            val note = event.note?.takeIf { it.isNotBlank() }
            val line = when (event.answer) {
                DecisionAnswerKind.REVISE -> if (note != null) YuyuStrings.tf("Asked for another version: %@", note) else YuyuStrings.t("Asked for another version")
                DecisionAnswerKind.NONE -> if (note != null) YuyuStrings.tf("None picked: %@", note) else YuyuStrings.t("None picked")
                DecisionAnswerKind.PICK -> when {
                    label != null && note != null -> YuyuStrings.tf("You picked %@ — %@", label, note)
                    label != null -> YuyuStrings.tf("You picked %@", label)
                    else -> YuyuStrings.t("Sent your decision to the agent")
                }
            }
            YuyuEventContent(YuyuIcon.Shapes, line)
        }
        is FromYuyuEvent.DecisionUndo ->
            YuyuEventContent(YuyuIcon.Undo, YuyuStrings.t("Undid the last choice"))
        is FromYuyuEvent.InboxAnswer -> {
            val label = event.label?.takeIf { it.isNotBlank() }
            val note = event.note?.takeIf { it.isNotBlank() }
            val line = when {
                label != null && note != null -> YuyuStrings.tf("Replied from inbox: %@ — %@", label, note)
                label != null -> YuyuStrings.tf("Replied from inbox: %@", label)
                note != null -> YuyuStrings.tf("Replied from inbox: %@", note)
                else -> YuyuStrings.t("Replied from inbox")
            }
            val time = event.answeredAt?.takeIf { it > 0.0 }?.let(::formatDelegationTime)?.takeIf { it.isNotBlank() }
            YuyuEventContent(YuyuIcon.Inbox, if (time != null) "$line · $time" else line)
        }
        is FromYuyuEvent.FileAccessReopened ->
            YuyuEventContent(YuyuIcon.FolderOpen, YuyuStrings.t("Kettu reopened with Full Disk Access · continuing the task"))
        is FromYuyuEvent.FileAccessAllowed -> {
            val label = event.label.takeIf { it.isNotBlank() }
            YuyuEventContent(
                YuyuIcon.Check,
                if (label != null) YuyuStrings.tf("Allowed reading %@, continue the task", label)
                else YuyuStrings.t("File access allowed · Continuing"),
            )
        }
        is FromYuyuEvent.Retried ->
            YuyuEventContent(YuyuIcon.Refresh, YuyuStrings.t("Retrying · Continuing where it stopped"))
        is FromYuyuEvent.Other ->
            YuyuEventContent(YuyuIcon.Info, YuyuStrings.t("Yuyu Code sent this session a message"))
    }
}

/** Quiet left-aligned event line for non-divider system messages. */
@Composable
internal fun YuyuEventLine(
    entry: UserEntry,
    currentHostId: String,
    onOpenSession: (SessionRef) -> Unit,
    modifier: Modifier = Modifier,
) {
    val refs = LocalThreadRefs.current
    val (icon, text, target, canExpand) = entry.yuyuEventContent(currentHostId) { ref ->
        refs?.computer(ref.hostId)?.records?.session(ref.sessionId)?.title
    } ?: return
    val colors = Palette.colors
    var expanded by remember(entry.id) { mutableStateOf(false) }
    val promptText = remember(entry.content, canExpand) {
        if (canExpand) entry.content.plainText().trim() else ""
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable(enabled = target != null || promptText.isNotEmpty()) {
                    if (target != null) {
                        onOpenSession(target)
                    } else if (promptText.isNotEmpty()) {
                        expanded = !expanded
                    }
                }
                .padding(vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            YuyuIconView(icon = icon, size = 13.dp, tint = colors.threadFaint)
            Text(
                text = text,
                style = YuyuType.body.copy(fontSize = 13.5.sp, lineHeight = 19.sp),
                color = colors.threadMuted,
                modifier = Modifier.weight(1f),
            )
            if (target != null) {
                YuyuIconView(icon = YuyuIcon.External, size = 12.dp, tint = colors.control)
            } else if (promptText.isNotEmpty()) {
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                    size = 11.dp,
                    tint = colors.threadFaint,
                )
            }
        }
        if (expanded && promptText.isNotEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                SelectionContainer {
                    Text(
                        text = promptText,
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
            }
        }
    }
}

// ============================================================================
// 5. Remote Cross-Host Delegation Entry (`remote_delegation`)
// ============================================================================

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RemoteDelegationRow(
    entry: RemoteDelegationEntry,
    app: AppModel,
    currentHost: HostModel,
    allEntries: List<ThreadEntry>,
    onOpenSession: (hostId: String, sessionId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val targetHost: HostModel? = remember(entry.targetHostId, currentHost.id) {
        if (entry.targetHostId.isNullOrBlank()) currentHost else app.hostById(entry.targetHostId!!)
    }
    val targetHostState = targetHost?.state?.collectAsState()?.value
    val targetSession = remember(targetHostState?.sessions, entry.targetSessionId) {
        targetHostState?.sessions?.firstOrNull { it.id == entry.targetSessionId }
    }
    val settledReport = remember(allEntries, entry.phase, entry.delegationId) {
        if (entry.phase != "started") null
        else allEntries.asReversed().firstNotNullOfOrNull { candidate ->
            (candidate as? ThreadEntry.RemoteDelegation)?.entry?.takeIf {
                it.phase == "report" && it.delegationId == entry.delegationId
            }
        }
    }

    val title = targetSession?.title?.takeIf { it.isNotBlank() } ?: entry.targetTitle.ifBlank { entry.targetSessionId.take(8) }
    val hostName = targetHostState?.name?.takeIf { it.isNotBlank() } ?: entry.targetHostName
    val hostPlatform = targetHostState?.platform?.takeIf { it.isNotBlank() } ?: entry.targetHostPlatform
    val hostOffline = entry.targetHostId != null && (targetHostState == null || targetHostState.linkVisual != HostLinkVisual.Online)
    val resolvedHostId = targetHost?.id ?: entry.targetHostId ?: currentHost.id
    val canOpen = targetHost != null && (targetSession != null || !entry.targetProjectPath.isNullOrBlank())

    if (entry.phase == "started") {
        val reportedOutcome = settledReport?.outcome
        val waiting = reportedOutcome == null && targetSession?.attention == SessionAttention.PERMISSION
        val failed = reportedOutcome == "failed" ||
            targetSession?.attention == SessionAttention.ERROR ||
            targetSession?.status == SessionStatus.FAILED ||
            targetSession?.status == SessionStatus.AUTH_REQUIRED
        val stopped = reportedOutcome == "stopped"
        val background = targetSession?.takeIf { reportedOutcome == null && !failed && it.waitsForTasks }
        val running = reportedOutcome == null && !failed && background == null && (
            targetSession?.status == SessionStatus.RUNNING ||
                targetSession?.status == SessionStatus.AWAITING_PERMISSION ||
                targetSession?.status == SessionStatus.STARTING ||
                (targetSession == null && !hostOffline)
            )
        val done = reportedOutcome == "completed" || (
            reportedOutcome == null && !failed && !running && background == null && (
                targetSession?.status == SessionStatus.READY ||
                    targetSession?.status == SessionStatus.CLOSED
                )
            )

        Row(
            modifier = modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle)
                .clickable(enabled = canOpen) { onOpenSession(resolvedHostId, entry.targetSessionId) }
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            AgentMark(agentId = entry.targetAgentId, size = 15.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = YuyuStrings.tf("Delegated to %@", hostName),
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    HostSystemIcon(
                        system = hostPlatform,
                        size = 11.dp,
                        tint = colors.ink2,
                    )
                    if (!entry.targetProjectName.isNullOrBlank()) {
                        Text(
                            text = "· ${entry.targetProjectName}",
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Text(
                    text = title,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            when {
                waiting -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        AttentionDot(size = 6.dp)
                        Text(
                            text = YuyuStrings.t("Needs approval"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                        )
                    }
                }
                failed -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.AlertCircle, size = 13.dp, tint = colors.dangerStrong)
                        Text(
                            text = YuyuStrings.t("Failed"),
                            style = YuyuType.tag,
                            color = colors.dangerStrong,
                        )
                    }
                }
                stopped -> Text(text = YuyuStrings.t("Stopped"), style = YuyuType.tag, color = colors.ink3)
                hostOffline && !done -> Text(text = YuyuStrings.t("Offline"), style = YuyuType.tag, color = colors.ink3)
                running -> DotMatrix(size = 11.dp, color = colors.fox, animated = true)
                background != null -> BackgroundTasksMark(session = background, size = 11.dp)
                done -> Text(text = YuyuStrings.t("Done"), style = YuyuType.tag, color = colors.ink3)
            }
            if (canOpen) {
                YuyuIconView(icon = YuyuIcon.External, size = 13.dp, tint = colors.ink3)
            }
        }
        return
    }

    // `phase == "report"`
    val outcome = entry.outcome ?: "completed"
    val isCompleted = outcome == "completed"
    val isStopped = outcome == "stopped"
    val headline = when {
        isCompleted -> YuyuStrings.tf("%@ on %@ finished", entry.targetAgentName, hostName)
        isStopped -> YuyuStrings.tf("%@ on %@ was stopped", entry.targetAgentName, hostName)
        else -> YuyuStrings.tf("%@ on %@ failed", entry.targetAgentName, hostName)
    }
    val statusIcon = when {
        isCompleted -> YuyuIcon.CheckCircle
        isStopped -> YuyuIcon.StopCircle
        else -> YuyuIcon.AlertCircle
    }
    val statusTint = when {
        isCompleted -> colors.ok
        isStopped -> colors.ink3
        else -> colors.dangerStrong
    }
    val timeLabel = remember(entry.at) { formatDelegationTime(entry.at) }
    var summaryExpanded by remember(entry.id) { mutableStateOf(false) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.subtle)
            .padding(horizontal = 13.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            YuyuIconView(icon = statusIcon, size = 15.dp, tint = statusTint)
            AgentMark(agentId = entry.targetAgentId, size = 14.dp)
            Text(
                text = headline,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (timeLabel.isNotEmpty()) {
                Text(
                    text = timeLabel,
                    style = YuyuType.tag.tabular,
                    color = colors.ink3,
                )
            }
        }

        FlowRow(
            modifier = Modifier.padding(start = 21.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            if (!entry.targetProjectName.isNullOrBlank()) {
                Text(
                    text = entry.targetProjectName!!,
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
                Text(text = "·", style = YuyuType.tag, color = colors.ink3)
            }
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .clickable(enabled = canOpen) { onOpenSession(resolvedHostId, entry.targetSessionId) },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = if (canOpen) colors.control else colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (canOpen) {
                    YuyuIconView(icon = YuyuIcon.External, size = 11.dp, tint = colors.control)
                }
            }
        }

        val errText = entry.error?.takeIf { it.isNotBlank() }
        if (errText != null) {
            SelectionContainer {
                Text(
                    text = errText,
                    style = YuyuType.facts,
                    color = colors.dangerStrong,
                    modifier = Modifier.padding(start = 21.dp),
                )
            }
        }

        val summaryText = entry.summary?.takeIf { it.isNotBlank() }
        if (summaryText != null) {
            val mayTruncate = summaryText.length > 160 || summaryText.count { it == '\n' } >= 3
            Column(
                modifier = Modifier
                    .padding(start = 21.dp)
                    .then(
                        if (mayTruncate) Modifier.clickable { summaryExpanded = !summaryExpanded } else Modifier,
                    ),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = summaryText,
                    style = YuyuType.facts,
                    color = colors.ink2,
                    maxLines = if (summaryExpanded) Int.MAX_VALUE else 3,
                    overflow = TextOverflow.Ellipsis,
                )
                if (mayTruncate) {
                    Text(
                        text = if (summaryExpanded) YuyuStrings.t("Show less") else YuyuStrings.t("Show more"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.control,
                    )
                }
            }
        }
    }
}

private fun formatDelegationTime(epochMs: Double): String = runCatching {
    if (epochMs <= 0.0) return ""
    val target = Date(epochMs.toLong())
    val today = Calendar.getInstance()
    val cal = Calendar.getInstance().apply { time = target }
    val sameDay = today.get(Calendar.YEAR) == cal.get(Calendar.YEAR) &&
        today.get(Calendar.DAY_OF_YEAR) == cal.get(Calendar.DAY_OF_YEAR)
    val locale = YuyuStrings.activeLocale()
    if (sameDay) {
        DateFormat.getTimeInstance(DateFormat.SHORT, locale).format(target)
    } else {
        DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT, locale).format(target)
    }
}.getOrDefault("")

// ============================================================================
// 6. macOS File Access Entry (`file_access`)
// ============================================================================

/** Returns true when an adjacent `request_file_access` tool row already represents this entry. */
internal fun hasMatchingFileAccessToolRow(
    entries: List<ThreadEntry>,
    entry: FileAccessEntry,
): Boolean {
    if (!entry.isToolSource) return false
    val afterId = entry.after
    if (!afterId.isNullOrBlank()) {
        val anchor = entries.firstOrNull { it.id == afterId }
        if (anchor is ThreadEntry.Tool && anchor.entry.title.contains(FILE_ACCESS_TOOL)) return true
    }
    val idx = entries.indexOfFirst { it.id == entry.id }
    if (idx < 0) return false
    for (i in (idx - 1) downTo maxOf(0, idx - 4)) {
        val prev = entries[i]
        if (prev is ThreadEntry.User) break
        if (prev is ThreadEntry.Tool && prev.entry.title.contains(FILE_ACCESS_TOOL)) return true
    }
    return false
}

@Composable
internal fun FileAccessDoneBadge(
    outcome: FileAccessOutcome,
    reopened: Boolean?,
    copied: List<FileAccessCopiedFile>?,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val (icon, text, positive) = when (outcome) {
        FileAccessOutcome.Granted -> Triple(
            YuyuIcon.CheckCircle,
            if (reopened == true) {
                YuyuStrings.t("Full Disk Access on · Kettu reopened")
            } else {
                YuyuStrings.t("Full Disk Access on")
            },
            true,
        )
        FileAccessOutcome.Copied -> {
            val name = copied?.firstOrNull()?.name?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("file")
            Triple(YuyuIcon.Copy, YuyuStrings.tf("Copied %@ · read-only copy", name), true)
        }
        FileAccessOutcome.NotApplicable ->
            Triple(YuyuIcon.MinusCircle, YuyuStrings.t("Not needed here"), false)
        FileAccessOutcome.Declined, is FileAccessOutcome.Other ->
            Triple(YuyuIcon.MinusCircle, YuyuStrings.t("Not allowed"), false)
    }
    val tint = if (positive) colors.ok else colors.ink3
    val bg = if (positive) colors.successTint else colors.subtle
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        YuyuIconView(icon = icon, size = 12.dp, tint = tint)
        Text(
            text = text,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = if (positive) colors.ink else colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
internal fun FileAccessTimelineRow(
    entry: FileAccessEntry,
    allEntries: List<ThreadEntry>,
    agentName: String,
    hostName: String?,
    isOnline: Boolean,
    onDecline: () -> Unit,
    onDismissFallback: () -> Unit,
    onJumpToPending: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val hostLabel = hostName?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("this Mac")

    // Settled tool card: collapse away if adjacent `request_file_access` tool row exists.
    if (entry.isToolSource && entry.outcome != null) {
        if (hasMatchingFileAccessToolRow(allEntries, entry)) return
        Row(
            modifier = modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Lock, size = 14.dp, tint = colors.ink3)
            Text(
                text = YuyuStrings.t("Request file access"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            FileAccessDoneBadge(
                outcome = entry.outcome!!,
                reopened = entry.reopened,
                copied = entry.copied,
            )
        }
        return
    }

    // Dismissed or already completed fallback card: hide cleanly.
    if (entry.isFallbackSource && (entry.dismissed == true || entry.outcome != null)) {
        return
    }

    // Active non-blocking fallback hint card.
    if (entry.isFallbackSource) {
        val homeDir = remember(entry.paths) { inferFileAccessHomeDir(entry.paths) }
        val first = remember(entry.paths, homeDir) { describeFileAccessPath(entry.paths.firstOrNull().orEmpty(), homeDir) }
        val extra = (entry.paths.size - 1).coerceAtLeast(0)
        val targetName = if (extra > 0) {
            YuyuStrings.tf("%@ and %lld more", first.name, extra)
        } else {
            first.name
        }
        val title = if (entry.access == FileAccessMode.WRITE) {
            YuyuStrings.tf("macOS blocked %@ from editing %@", agentName, targetName)
        } else {
            YuyuStrings.tf("macOS blocked %@ from reading %@", agentName, targetName)
        }
        var dismissing by remember(entry.id) { mutableStateOf(false) }

        YuyuCard(
            modifier = modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            backgroundColor = colors.subtle,
            borderColor = colors.line,
            cornerRadius = 13.dp,
            padding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Lock,
                    size = 16.dp,
                    tint = colors.ink2,
                    modifier = Modifier.padding(top = 2.dp),
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                        text = title,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.tf("Finish this on %@: macOS asks there.", hostLabel),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
                Box(
                    modifier = Modifier
                        .size(26.dp)
                        .clip(CircleShape)
                        .clickable(enabled = isOnline && !dismissing) {
                            dismissing = true
                            onDismissFallback()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.ink3)
                }
            }
        }
        return
    }

    // Blocking waiting `source == "tool"` request card.
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        shape = RoundedCornerShape(16.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.attRing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(if (onJumpToPending != null) Modifier.clickable(onClick = onJumpToPending) else Modifier),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AttentionDot(size = 7.dp)
                YuyuIconView(icon = YuyuIcon.Lock, size = 16.dp, tint = colors.att)
                Text(
                    text = YuyuStrings.t("Request file access"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                YuyuTag(
                    text = YuyuStrings.t("Waiting for you"),
                    color = colors.att,
                    background = colors.attTint,
                )
            }

            FileAccessRequestBody(
                entry = entry,
                compact = false,
                hostName = hostName,
                agentName = agentName,
                onDecline = onDecline,
            )
        }
    }
}

// ============================================================================
// 2. Rate Limit Reached Card (`g4-thread/limit-reached.html`)
// ============================================================================

@Composable
internal fun RateLimitThreadCard(
    window: CardWindow,
    accountName: String?,
    continuesAtMs: Double?,
    onCancelContinue: (() -> Unit)?,
    /** Null while no other agent can take the session over. */
    onSwitchAgent: (() -> Unit)?,
    onOpenUsage: () -> Unit,
    /** A ready account that runs the same model, to retry the stopped turn with. */
    backup: LimitBackupAccount?,
    onRetryWithBackup: (LimitBackupAccount) -> Unit,
    retrying: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val windowTitle = remember(window, YuyuStrings.currentLocale) { planLimitBarName(window.limit) }
    val resetsText = remember(window.limit.resetsAt, YuyuStrings.currentLocale) {
        window.limit.resetsAt?.let { formatLimitResetTime(it) }
    }
    val continuesText = remember(continuesAtMs, YuyuStrings.currentLocale) {
        continuesAtMs?.let { formatLimitResetTime(it) }
    }

    YuyuCard(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        backgroundColor = colors.card,
        borderColor = colors.dangerBorder,
        cornerRadius = 16.dp,
        padding = PaddingValues(13.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                PlanLimitSingleRing(
                    usedShare = 1f,
                    displayShare = 1f,
                    size = 20.dp,
                    strokeWidth = 2.8.dp,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = YuyuStrings.tf("%@ limit reached", windowTitle),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                    val detail = buildList {
                        accountName?.takeIf { it.isNotBlank() }?.let { add(it) }
                        resetsText?.let { add(YuyuStrings.tf("Resets %@", it)) }
                    }.joinToString(" · ")
                    if (detail.isNotEmpty()) {
                        Text(text = detail, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }

            if (continuesText != null && onCancelContinue != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Clock, size = 13.dp, tint = colors.ink2)
                    Text(
                        text = YuyuStrings.tf("Continues %@", continuesText),
                        style = YuyuType.facts,
                        color = colors.ink2,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = YuyuStrings.t("Don’t continue"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.dangerStrong,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable(onClick = onCancelContinue)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }

            Text(
                text = limitCardNote(backup, canSwitchAgent = onSwitchAgent != null),
                style = YuyuType.facts,
                color = colors.ink2,
            )
            if (backup != null) {
                YuyuButton(
                    text = YuyuStrings.tf("Retry with %@", backup.name),
                    style = YuyuButtonStyle.Primary,
                    icon = YuyuIcon.Refresh,
                    compact = true,
                    loading = retrying,
                    enabled = !retrying,
                    onClick = { onRetryWithBackup(backup) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuButton(
                    text = YuyuStrings.t("Switch agent"),
                    style = if (backup != null) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                    icon = YuyuIcon.Swap,
                    compact = true,
                    enabled = onSwitchAgent != null && !retrying,
                    onClick = { onSwitchAgent?.invoke() },
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("View usage"),
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Usage,
                    compact = true,
                    onClick = onOpenUsage,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

// ============================================================================
// 4. Workflow Step Check Card (NO colored left vertical bars — `g7-flow`)
// ============================================================================

private val StepCheckJson = Json { ignoreUnknownKeys = true; isLenient = true }

internal data class StepCheckCardModel(
    val callTool: String,
    val outcome: String?,
    val waitingForUserQuestion: String?,
    val summary: String?,
    val kettuReply: String,
    val refused: Boolean,
    val running: Boolean,
    val checkLines: List<Pair<Boolean, String>>,
    val nextKind: String?,
    val headerTitle: String,
    val showStatusTag: Boolean,
    val nextLineText: String?,
)

internal fun parseStepCheckCardModel(
    tool: ToolEntry,
    formatText: (String) -> String = { it },
): StepCheckCardModel {
    val callTool = McpCall.of(tool.title)?.singleOrNull()?.tool.orEmpty()
    val parsedInput = tool.rawInput?.let {
        runCatching { StepCheckJson.parseToJsonElement(it) as? JsonObject }.getOrNull()
    }
    val structuredObj = tool.structured as? JsonObject
    val outcome = (parsedInput?.get("outcome") as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
    val waitingForUserQuestion = if (callTool == "report_step") {
        (parsedInput?.get("waiting_for_user") as? JsonPrimitive)?.content?.trim()?.takeIf { it.isNotEmpty() }
    } else {
        null
    }
    val summary = (parsedInput?.get("summary") as? JsonPrimitive)?.content
        ?: (parsedInput?.get("note") as? JsonPrimitive)?.content
    val kettuReply = tool.content.filterIsInstance<ToolContent.Markdown>()
        .joinToString("\n\n") { stripToolMarkdownFence(it.markdown).trim() }
        .trim()
    val acceptedFromStructured = (structuredObj?.get("accepted") as? JsonPrimitive)?.content?.toBooleanStrictOrNull()
    val refused = if (acceptedFromStructured != null) {
        !acceptedFromStructured
    } else {
        tool.status == ToolEntry.Status.FAILED ||
            kettuReply.contains("refused", ignoreCase = true) ||
            kettuReply.contains("rejected", ignoreCase = true)
    }
    val running = tool.status == ToolEntry.Status.IN_PROGRESS || tool.status == ToolEntry.Status.PENDING
    val checkLines = parseStepCheckLines(structuredObj, outcome, formatText)
    val nextObj = structuredObj?.get("next") as? JsonObject
    val nextKind = (nextObj?.get("kind") as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }

    val headerTitle = when {
        callTool == "pick_step_agents" -> YuyuStrings.t("Pick step agents")
        waitingForUserQuestion != null -> YuyuStrings.t("Waiting for you (step)")
        !outcome.isNullOrBlank() -> YuyuStrings.tf("Report step · %@", outcome)
        else -> YuyuStrings.t("Report step")
    }
    // Mirror desktop: hide the "Accepted" badge on an accepted waiting_for_user question card.
    val showStatusTag = !running && (refused || waitingForUserQuestion == null)
    val nextLineText = when (nextKind) {
        "user" -> YuyuStrings.t("Reply here and the step goes on.")
        else -> null
    }
    return StepCheckCardModel(
        callTool = callTool,
        outcome = outcome,
        waitingForUserQuestion = waitingForUserQuestion,
        summary = summary,
        kettuReply = kettuReply,
        refused = refused,
        running = running,
        checkLines = checkLines,
        nextKind = nextKind,
        headerTitle = headerTitle,
        showStatusTag = showStatusTag,
        nextLineText = nextLineText,
    )
}

@Composable
internal fun StepCheckCard(
    tool: ToolEntry,
    modifier: Modifier = Modifier,
    showSpinner: Boolean = false,
    formatText: (String) -> String = { it },
) {
    val colors = Palette.colors
    var showFeedback by remember(tool.id) { mutableStateOf(false) }

    val model = remember(tool, formatText, LocalLanguageVersion.current) {
        parseStepCheckCardModel(tool, formatText)
    }
    val refused = model.refused
    val running = model.running
    val isWaitingQuestion = model.waitingForUserQuestion != null

    val cardShape = RoundedCornerShape(14.dp)
    val borderColor = if (refused) colors.dangerBorder else colors.line

    // Clean full-border card with ZERO colored left vertical bar (per g7-flow & iOS StepCheckCards.swift).
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
        shape = cardShape,
        color = colors.card,
        border = BorderStroke(if (refused) 1.dp else 0.5.dp, borderColor),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (showSpinner) {
                    DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                } else {
                    YuyuIconView(
                        icon = if (model.callTool == "pick_step_agents") YuyuIcon.Users else YuyuIcon.Workflow,
                        size = 15.dp,
                        tint = when {
                            running -> colors.threadMuted
                            refused -> colors.dangerStrong
                            isWaitingQuestion -> colors.att
                            else -> colors.ok
                        },
                    )
                }
                Text(
                    text = model.headerTitle,
                    style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (model.showStatusTag) {
                    YuyuTag(
                        text = if (refused) YuyuStrings.t("Refused") else YuyuStrings.t("Accepted"),
                        color = if (refused) colors.dangerStrong else colors.ok,
                        background = if (refused) colors.dangerTint else colors.successTint,
                    )
                }
            }

            if (model.waitingForUserQuestion != null) {
                YuyuMarkdown(
                    markdown = model.waitingForUserQuestion,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (model.checkLines.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    model.checkLines.forEach { (ok, label) ->
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                        ) {
                            YuyuIconView(
                                icon = if (ok) YuyuIcon.Check else YuyuIcon.Close,
                                size = 14.dp,
                                tint = if (ok) colors.ok else colors.dangerStrong,
                                modifier = Modifier.padding(top = 2.dp),
                            )
                            Text(
                                text = label,
                                style = YuyuType.facts,
                                color = if (ok) colors.ink2 else colors.ink,
                            )
                        }
                    }
                }
            }

            if (!model.summary.isNullOrBlank()) {
                Text(
                    text = model.summary,
                    style = YuyuType.facts,
                    color = colors.ink2,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (model.nextLineText != null) {
                Text(
                    text = model.nextLineText,
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }

            if (model.kettuReply.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { showFeedback = !showFeedback }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("What Kettu said"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.control,
                    )
                    YuyuIconView(
                        icon = if (showFeedback) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                        size = 11.dp,
                        tint = colors.control,
                    )
                }
                if (showFeedback) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    ) {
                        SelectionContainer {
                            Text(text = model.kettuReply, style = YuyuType.facts, color = colors.ink2)
                        }
                    }
                }
            }
        }
    }
}

private fun parseStepCheckLines(
    structured: JsonObject?,
    outcome: String?,
    formatText: (String) -> String = { it },
): List<Pair<Boolean, String>> {
    val checks = structured?.get("checks") as? JsonArray ?: return emptyList()
    val out = ArrayList<Pair<Boolean, String>>()
    for (el in checks) {
        val obj = el as? JsonObject ?: continue
        val nested = obj["lines"] as? JsonArray
        if (nested != null) {
            for (lineEl in nested) {
                val lo = lineEl as? JsonObject ?: continue
                parseOneCheckLine(lo, outcome, formatText)?.let { out.add(it) }
            }
        } else {
            parseOneCheckLine(obj, outcome, formatText)?.let { out.add(it) }
        }
    }
    return out
}

private fun parseOneCheckLine(
    obj: JsonObject,
    outcome: String?,
    formatText: (String) -> String = { it },
): Pair<Boolean, String>? {
    val check = (obj["check"] as? JsonPrimitive)?.content ?: return null
    val ok = (obj["ok"] as? JsonPrimitive)?.content?.toBooleanStrictOrNull() ?: true
    val detail = HostMessage.worded(
        text = (obj["detail"] as? JsonPrimitive)?.content,
        code = (obj["errorCode"] as? JsonPrimitive)?.content,
        params = obj["errorParams"] as? JsonObject,
    )?.takeIf { it.isNotBlank() }?.let(formatText)
    if (ok && (check == "step_open" || check == "step")) return null
    if (!ok && detail != null) return false to detail
    val label = when (check) {
        "outcome" -> if (!outcome.isNullOrBlank()) {
            YuyuStrings.tf("“%@” is one of this step's outcomes", outcome)
        } else {
            YuyuStrings.t("It reported one of this step's outcomes")
        }
        "note" -> YuyuStrings.t("The note it hands in is there")
        "document" -> YuyuStrings.t("It wrote the document it hands in during this step")
        "committed" -> YuyuStrings.t("Its changes are committed")
        "merged" -> YuyuStrings.t("The merge is committed")
        "picks" -> YuyuStrings.t("Its picks hold")
        "tools" -> YuyuStrings.t("The step's tools can be handed to it")
        "limit" -> YuyuStrings.t("Its plan limit isn't used up")
        "review" -> YuyuStrings.t("It doesn't review its own work")
        else -> detail ?: check
    }
    return ok to label
}
