package com.anzhiyu.yuyucode.android.ui.tasks

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AnnounceItemByItself
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.kit.client.artifactComments
import com.anzhiyu.yuyucode.kit.client.comment
import com.anzhiyu.yuyucode.kit.client.markSent
import com.anzhiyu.yuyucode.kit.client.reply
import com.anzhiyu.yuyucode.kit.client.resolve
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.ArtifactComments
import com.anzhiyu.yuyucode.kit.model.ArtifactTypeName
import com.anzhiyu.yuyucode.kit.model.BlockedReason
import com.anzhiyu.yuyucode.kit.model.CircuitBreakerKind
import com.anzhiyu.yuyucode.kit.model.CommentAnchor
import com.anzhiyu.yuyucode.kit.model.CommentThread
import com.anzhiyu.yuyucode.kit.model.DiffLine
import com.anzhiyu.yuyucode.kit.model.HandedDocument
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.StuckReason
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.WorkflowHostCapabilities
import com.anzhiyu.yuyucode.kit.model.WorkflowOutcome
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import java.text.DateFormat
import java.util.Date

// ============================================================================
// Task Review Dock, Wait Pill, Ended Bar, Version Compare & Comments Sheets
// (1:1 parity with iOS TaskDock.swift / TaskDocumentScreen.swift & g7-flow)
// ============================================================================

internal fun activeTaskNeeds(view: TaskView): List<TaskNeed> =
    if (view.status == TaskStatus.RUNNING) {
        view.needs.filterNot { it is TaskNeed.Unknown }
    } else {
        emptyList()
    }

internal fun taskNextStepAfter(
    view: TaskView,
    round: RoundView,
    localeKey: String,
): String? {
    val step = view.workflow.steps.firstOrNull { it.id == round.stepId } ?: return null
    val outcomeName = round.outcome ?: step.outcomes.firstOrNull()?.name ?: return null
    val outcome = step.outcomes.firstOrNull { it.name == outcomeName } ?: return null
    if (outcome.end != null || outcome.to.isEmpty()) return null
    return outcome.to.joinToString(", ") { view.workflow.stepName(it, localeKey) }
}

internal fun taskNeedKey(need: TaskNeed): String = when (need) {
    is TaskNeed.Review -> "review/${need.stepId}/${need.roundId}"
    is TaskNeed.Person -> "person/${need.stepId}/${need.roundId}"
    is TaskNeed.Asking -> "asking/${need.stepId}/${need.roundId}"
    is TaskNeed.Blocked -> "blocked/${need.stepId}"
    is TaskNeed.Stuck -> "stuck/${need.stepId}/${need.roundId}"
    is TaskNeed.EndMerge -> "merge/${need.stepId}"
    is TaskNeed.CircuitBreaker -> "circuit_breaker/${need.stepId}/${need.reason.rawValue}"
    TaskNeed.Unknown -> "unknown"
}

/**
 * The need the dock shows: the one with [shownKey] while it still waits, otherwise the first one.
 */
internal fun shownTaskNeed(needs: List<TaskNeed>, shownKey: String?): TaskNeed? =
    needs.firstOrNull { taskNeedKey(it) == shownKey } ?: needs.firstOrNull()

/** True when the round under review handed in a document that can be opened. */
internal fun taskReviewHasDocument(need: TaskNeed.Review, rounds: List<RoundView>): Boolean =
    rounds.any { it.id == need.roundId && it.document != null }

internal fun taskAgentName(
    round: RoundView?,
    agents: List<AgentStatus>,
): String {
    val id = round?.by?.agentId ?: return YuyuStrings.t("the agent")
    return agents.firstOrNull { it.id == id }?.name ?: id
}

internal fun taskNeedTitle(
    need: TaskNeed,
    view: TaskView,
    agents: List<AgentStatus>,
    localeKey: String,
): String = when (need) {
    is TaskNeed.Review -> YuyuStrings.tf(
        "%@ is waiting for your review",
        view.workflow.stepName(need.stepId, localeKey),
    )
    is TaskNeed.Person -> YuyuStrings.tf(
        "Your turn: %@",
        view.workflow.stepName(need.stepId, localeKey),
    )
    is TaskNeed.Asking -> {
        val stepName = view.workflow.stepName(need.stepId, localeKey)
        if (!need.question.isNullOrBlank()) {
            YuyuStrings.tf("Waiting for you · %@ (step)", stepName)
        } else {
            val round = view.rounds.firstOrNull { it.id == need.roundId }
            YuyuStrings.tf(
                "%@ in %@ is asking you",
                taskAgentName(round, agents),
                stepName,
            )
        }
    }
    is TaskNeed.Blocked -> YuyuStrings.tf(
        "%@ can't start",
        view.workflow.stepName(need.stepId, localeKey),
    )
    is TaskNeed.Stuck -> YuyuStrings.tf(
        "%@ is stuck",
        view.workflow.stepName(need.stepId, localeKey),
    )
    is TaskNeed.EndMerge -> YuyuStrings.t("The task's branch didn't merge at the end")
    is TaskNeed.CircuitBreaker -> when (need.reason) {
        CircuitBreakerKind.MAX_ROUNDS -> YuyuStrings.t("Paused by global round limit")
        CircuitBreakerKind.MAX_DURATION -> YuyuStrings.t("Paused by global duration limit")
        CircuitBreakerKind.UNKNOWN -> YuyuStrings.t("Task paused by circuit breaker")
    }
    TaskNeed.Unknown -> ""
}

/**
 * Collapsible floating wait pill at the bottom-right of the Flowchart when a task waits for user
 * input, matching iOS `TaskWaitPill`.
 */
@Composable
internal fun TaskWaitPill(
    title: String,
    onOpen: () -> Unit,
    dotColor: Color? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = CircleShape
    Row(
        modifier = modifier
            .height(38.dp)
            .yuyuGlass(shape = shape, style = YuyuGlassStyle.Surface)
            .clip(shape)
            .clickable(onClick = onOpen)
            .padding(start = 13.dp, end = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Box(
            modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(dotColor ?: colors.att),
        )
        Text(
            text = title,
            style = YuyuType.body.copy(fontSize = 14.5.sp),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        YuyuIconView(icon = YuyuIcon.ChevronUp, size = 13.dp, tint = colors.ink3)
    }
}

/**
 * Bottom iOS-style Review & Action Dock for active [TaskNeed]s on Timeline and Flowchart.
 *
 * Includes a two-line document row (`title` on line 1, `Version N · Compare with version N-1` on
 * line 2), open comment count reminder, sunk note field, and full-width primary/secondary buttons.
 */
@Composable
internal fun TaskReviewDock(
    view: TaskView,
    host: HostModel,
    agents: List<AgentStatus>,
    localeKey: String,
    busy: Boolean,
    shownKey: String?,
    onShownKeyChange: (String) -> Unit,
    pause: AnswerPause = remember(view.id) { AnswerPause() },
    onFold: (() -> Unit)? = null,
    onOpenDocument: (roundId: String) -> Unit,
    onOpenSession: (sessionId: String) -> Unit,
    onOpenRemoteSession: ((hostId: String?, sessionId: String) -> Unit)? = null,
    onPickStep: (stepId: String) -> Unit,
    onReviewRound: (roundId: String, approve: Boolean, note: String) -> Unit,
    onAnswerStep: (roundId: String, outcome: String, note: String) -> Unit,
    onRetryStep: (stepId: String, note: String) -> Unit,
    canExtendCircuitBreaker: Boolean = false,
    onExtendCircuitBreaker: ((addRounds: Int?, addDurationMinutes: Int?, unlimited: Boolean, note: String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val needs = remember(view.status, view.needs) { activeTaskNeeds(view) }
    val need = shownTaskNeed(needs, shownKey) ?: return
    val shownIndex = needs.indexOf(need)
    val needKey = remember(need) { taskNeedKey(need) }
    val density = LocalDensity.current
    val imeBottomPx = WindowInsets.ime.getBottom(density)
    pause.show(
        item = AnswerableItem(id = needKey, group = view.id, mayFollowAnswer = false),
        waiting = needs.map(::taskNeedKey),
        keyboardUp = imeBottomPx > 0,
    )
    pause.settle(moving = pause.whileWriting && imeBottomPx > 0, place = imeBottomPx)
    val pauseView = pause.view()
    AnnounceItemByItself(pauseView, taskNeedTitle(need, view, agents, localeKey))

    // Keep the step on screen by its key, so a list that changes elsewhere never swaps it.
    LaunchedEffect(needKey) { onShownKeyChange(needKey) }

    var note by remember(needKey) { mutableStateOf("") }
    var chosenOutcome by remember(needKey) { mutableStateOf<String?>(null) }
    var openCommentCount by remember(needKey) { mutableStateOf<Int?>(null) }

    val colors = Palette.colors
    val round = remember(need, view.rounds) {
        when (need) {
            is TaskNeed.Review -> view.rounds.firstOrNull { it.id == need.roundId }
            is TaskNeed.Person -> view.rounds.firstOrNull { it.id == need.roundId }
            is TaskNeed.Asking -> view.rounds.firstOrNull { it.id == need.roundId }
            is TaskNeed.Stuck -> view.rounds.firstOrNull { it.id == need.roundId }
            else -> null
        }
    }
    val step = remember(need, view.workflow.steps) {
        need.stepIdOrNull?.let { id -> view.workflow.steps.firstOrNull { it.id == id } }
    }

    // Load open comment count for handed-in review documents so the dock reminds the reviewer
    // that their open comments automatically go back on Send back.
    val reviewDocId = (need as? TaskNeed.Review)?.let { round?.document?.artifactId }
    LaunchedEffect(reviewDocId) {
        if (reviewDocId == null) {
            openCommentCount = null
        } else {
            val threads = runCatching { host.client.artifactComments(reviewDocId) }.getOrNull()
            openCommentCount = threads?.count { !it.isResolved }
        }
    }

    val shape = RoundedCornerShape(24.dp)
    val screenHeightDp = LocalConfiguration.current.screenHeightDp
    val imeBottomDp = with(density) { imeBottomPx.toDp().value }
    val visibleBudgetDp = (screenHeightDp - imeBottomDp - 140f).coerceAtLeast(220f)
    val preferredMaxHeight = minOf(
        com.anzhiyu.yuyucode.android.ui.requests.resolveRequestDockMaxHeightDp(screenHeightDp),
        visibleBudgetDp,
    ).dp
    val bodyScrollState = rememberScrollState()
    LaunchedEffect(needKey) {
        bodyScrollState.scrollTo(0)
    }

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        val resolvedMaxHeight = if (constraints.hasBoundedHeight && maxHeight > 0.dp) {
            minOf(maxHeight, preferredMaxHeight)
        } else {
            preferredMaxHeight
        }
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = resolvedMaxHeight),
            shape = shape,
            color = colors.card,
            border = BorderStroke(1.dp, colors.attRing),
            shadowElevation = 4.dp,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                // Header row (tapping folds on Flowchart)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(
                            if (onFold != null) {
                                Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable(onClick = onFold)
                            } else {
                                Modifier
                            },
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    when (need) {
                        is TaskNeed.Review -> Box(
                            modifier = Modifier
                                .padding(horizontal = 3.dp)
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(colors.att),
                        )
                        is TaskNeed.Person -> YuyuIconView(icon = YuyuIcon.User, size = 17.dp, tint = colors.att)
                        is TaskNeed.Asking -> YuyuIconView(icon = YuyuIcon.Help, size = 17.dp, tint = colors.att)
                        is TaskNeed.Blocked -> YuyuIconView(icon = YuyuIcon.Clock, size = 17.dp, tint = colors.att)
                        is TaskNeed.Stuck -> YuyuIconView(icon = YuyuIcon.AlertCircle, size = 17.dp, tint = colors.dangerStrong)
                        is TaskNeed.EndMerge -> YuyuIconView(icon = YuyuIcon.Merge, size = 17.dp, tint = colors.dangerStrong)
                        is TaskNeed.CircuitBreaker -> YuyuIconView(icon = YuyuIcon.AlertCircle, size = 17.dp, tint = colors.warning)
                        TaskNeed.Unknown -> Unit
                    }

                    Text(
                        text = taskNeedTitle(need, view, agents, localeKey),
                        style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )

                    if (needs.size > 1) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(28.dp)
                                    .clip(CircleShape)
                                    .clickable {
                                        onShownKeyChange(taskNeedKey(needs[(shownIndex - 1 + needs.size) % needs.size]))
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.ChevronLeft, size = 13.dp, tint = colors.ink2)
                            }
                            Text(
                                text = "${shownIndex + 1}/${needs.size}",
                                style = YuyuType.tag.tabular,
                                color = colors.ink3,
                            )
                            Box(
                                modifier = Modifier
                                    .size(28.dp)
                                    .clip(CircleShape)
                                    .clickable {
                                        onShownKeyChange(taskNeedKey(needs[(shownIndex + 1) % needs.size]))
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.ink2)
                            }
                        }
                    } else if (onFold != null) {
                        YuyuIconView(icon = YuyuIcon.ChevronDown, size = 15.dp, tint = colors.ink3)
                    }
                }

                // Scrollable content body: keeps header and bottom actions pinned even on long prompts,
                // many outcomes, or when the soft keyboard is open.
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(bodyScrollState),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    when (need) {
                        is TaskNeed.Review -> {
                            val r = round
                            if (r != null) {
                                val agentName = if (r.by != null) taskAgentName(r, agents) else YuyuStrings.t("You")
                                val outcomeName = r.outcome?.takeIf { it.isNotBlank() }
                                    ?.let { view.workflow.outcomeName(r.stepId, it, localeKey) }
                                    ?: YuyuStrings.t("Done")
                                val said = r.note?.trim()?.takeIf { it.isNotEmpty() }
                                Text(
                                    text = buildAnnotatedString {
                                        append(agentName)
                                        append(" ")
                                        append(YuyuStrings.t("reported"))
                                        append(" ")
                                        withStyle(SpanStyle(fontWeight = FontWeight.Medium, color = colors.ink)) {
                                            append(outcomeName)
                                        }
                                        if (said != null) {
                                            append(": ")
                                            append(said)
                                        } else {
                                            append(".")
                                        }
                                    },
                                    style = YuyuType.facts.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                    maxLines = 4,
                                    overflow = TextOverflow.Ellipsis,
                                )

                                // Two-line review dock document row (`g7-flow/_dock-review.html` & `TaskDock.swift:287-315`)
                                val doc = r.document
                                if (doc != null) {
                                    ReviewDockDocumentRow(
                                        document = doc,
                                        onClick = { onOpenDocument(r.id) },
                                    )
                                }

                                val commentCount = openCommentCount ?: 0
                                if (commentCount > 0) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        modifier = Modifier.padding(horizontal = 2.dp),
                                    ) {
                                        YuyuIconView(icon = YuyuIcon.Message, size = 14.dp, tint = colors.ink3)
                                        Text(
                                            text = if (commentCount == 1) {
                                                YuyuStrings.t("Your 1 comment on the document goes back with a send back")
                                            } else {
                                                YuyuStrings.tf(
                                                    "Your %lld comments on the document go back with a send back",
                                                    commentCount,
                                                )
                                            },
                                            style = YuyuType.tag,
                                            color = colors.ink3,
                                        )
                                    }
                                }

                                TaskDockNoteInput(
                                    value = note,
                                    onValueChange = { note = it },
                                    placeholder = YuyuStrings.tf(
                                        "What %@ should change, if you send it back",
                                        agentName,
                                    ),
                                )
                            }
                        }

                        is TaskNeed.Person -> {
                            if (step != null) {
                                val firstLine = step.prompt.trim().lineSequence().firstOrNull()
                                    ?.trimStart('#', ' ')?.trim()
                                    ?.takeIf { it.isNotEmpty() && it != view.workflow.stepName(step.id, localeKey) }
                                if (firstLine != null) {
                                    Text(
                                        text = firstLine,
                                        style = YuyuType.facts.copy(fontSize = 14.sp),
                                        color = colors.ink2,
                                    )
                                }
                                val outcomes = step.outcomes.ifEmpty {
                                    listOf(WorkflowOutcome(name = YuyuStrings.t("Done")))
                                }
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    outcomes.forEach { outcome ->
                                        val selected = chosenOutcome == outcome.name
                                        val leadsText = outcomeLeadsText(outcome, view, localeKey)
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(12.dp))
                                                .background(if (selected) colors.primaryBg else colors.subtle)
                                                .border(
                                                    width = if (selected) 1.dp else 0.5.dp,
                                                    color = if (selected) colors.control else colors.line,
                                                    shape = RoundedCornerShape(12.dp),
                                                )
                                                .clickable(enabled = !busy) { chosenOutcome = outcome.name }
                                                .padding(horizontal = 12.dp, vertical = 10.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(18.dp)
                                                    .clip(CircleShape)
                                                    .background(if (selected) colors.control else colors.card)
                                                    .border(
                                                        width = if (selected) 0.dp else 1.dp,
                                                        color = colors.lineStrong,
                                                        shape = CircleShape,
                                                    ),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                if (selected) {
                                                    YuyuIconView(icon = YuyuIcon.Check, size = 11.dp, tint = colors.onFill)
                                                }
                                            }
                                            Text(
                                                text = view.workflow.outcomeName(step.id, outcome.name, localeKey),
                                                style = YuyuType.body.copy(fontSize = 15.sp),
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            if (leadsText.isNotEmpty()) {
                                                Text(
                                                    text = leadsText,
                                                    style = YuyuType.tag,
                                                    color = colors.ink3,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                }
                                TaskDockNoteInput(
                                    value = note,
                                    onValueChange = { note = it },
                                    placeholder = YuyuStrings.t("A note with your answer (optional)"),
                                )
                            }
                        }

                        is TaskNeed.Asking -> {
                            val question = need.question?.takeIf { it.isNotBlank() }
                            if (question != null) {
                                YuyuMarkdown(
                                    markdown = question,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            } else {
                                Text(
                                    text = YuyuStrings.t("Its session waits for a permission or an answer."),
                                    style = YuyuType.facts.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                )
                            }
                        }

                        is TaskNeed.Blocked -> {
                            val detail = when (val r = need.reason) {
                                is BlockedReason.Limit -> {
                                    val name = agents.firstOrNull { it.id == r.agentId }?.name ?: r.agentId
                                    YuyuStrings.tf("%@ has reached its plan limit.", name)
                                }
                                is BlockedReason.Unusable -> {
                                    val name = agents.firstOrNull { it.id == r.agentId }?.name ?: r.agentId
                                    YuyuStrings.tf("%@ can't run: %@", name, r.why)
                                }
                                BlockedReason.NoAgent -> YuyuStrings.t("No available agent for this step.")
                                BlockedReason.NoPicker -> YuyuStrings.t("No agent is allowed to pick who runs next.")
                                is BlockedReason.Picking -> YuyuStrings.t("Waiting for the previous step to pick an agent.")
                                BlockedReason.Unknown -> YuyuStrings.t("This step can't start yet.")
                            }
                            Text(
                                text = detail,
                                style = YuyuType.facts.copy(fontSize = 14.sp),
                                color = colors.ink2,
                            )
                            val retries = need.reason is BlockedReason.Unusable || need.reason is BlockedReason.NoAgent
                            if (retries) {
                                TaskDockNoteInput(
                                    value = note,
                                    onValueChange = { note = it },
                                    placeholder = YuyuStrings.t("A note for the step's agent (optional)"),
                                )
                            }
                        }

                        is TaskNeed.Stuck -> {
                            val reasonText = when (need.reason) {
                                StuckReason.SEND_BACK_LIMIT -> YuyuStrings.t("Reached send-back limit.")
                                StuckReason.NO_REPORT -> YuyuStrings.t("Step finished without calling report_step.")
                                StuckReason.NO_PICK -> YuyuStrings.t("Step did not pick an agent for the next step.")
                                StuckReason.PICKS_REFUSED -> YuyuStrings.t("Picked agents were refused.")
                                StuckReason.SESSION_GONE -> YuyuStrings.t("The step's session is gone.")
                                StuckReason.START_FAILED -> YuyuStrings.t("Failed to start the step session.")
                                StuckReason.MERGE_FAILED -> YuyuStrings.t("Failed to merge branch changes.")
                                StuckReason.PATHS_OUTSIDE -> YuyuStrings.t("The step changed files outside its allowed paths.")
                                StuckReason.UNKNOWN -> YuyuStrings.t("Step is stuck.")
                            }
                            Text(
                                text = reasonText,
                                style = YuyuType.facts.copy(fontSize = 14.sp),
                                color = colors.ink2,
                            )
                            if (!need.detail.isNullOrBlank()) {
                                SelectionContainer {
                                    Text(
                                        text = need.detail!!,
                                        style = YuyuType.code.copy(fontSize = 12.sp),
                                        color = colors.dangerStrong,
                                        maxLines = 4,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            TaskDockNoteInput(
                                value = note,
                                onValueChange = { note = it },
                                placeholder = YuyuStrings.t("A note for the step's agent (optional)"),
                            )
                        }

                        is TaskNeed.EndMerge -> {
                            val msg = need.shownError?.takeIf { it.isNotBlank() } ?: YuyuStrings.tf(
                                "%lld files conflict. Resolve them in the task's worktree, then retry.",
                                need.conflicts.size,
                            )
                            Text(
                                text = msg,
                                style = YuyuType.facts.copy(fontSize = 14.sp),
                                color = colors.ink2,
                            )
                            if (need.conflicts.isNotEmpty()) {
                                SelectionContainer {
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        need.conflicts.take(6).forEach { line ->
                                            Text(
                                                text = line,
                                                style = YuyuType.code.copy(fontSize = 12.sp),
                                                color = colors.ink2,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                }
                            }
                            TaskDockNoteInput(
                                value = note,
                                onValueChange = { note = it },
                                placeholder = YuyuStrings.t("A note for the step's agent (optional)"),
                            )
                        }

                        is TaskNeed.CircuitBreaker -> {
                            val stepName = need.stepId.takeIf { it.isNotBlank() }?.let {
                                view.workflow.stepName(it, localeKey)
                            }
                            if (stepName != null) {
                                Text(
                                    text = YuyuStrings.tf("Stopped at %@", stepName),
                                    style = YuyuType.facts.copy(fontSize = 14.sp),
                                    color = colors.ink2,
                                )
                            }
                            if (need.reason != CircuitBreakerKind.UNKNOWN && canExtendCircuitBreaker && onExtendCircuitBreaker != null) {
                                TaskDockNoteInput(
                                    value = note,
                                    onValueChange = { note = it },
                                    placeholder = YuyuStrings.t("A note for the step's agent (optional)"),
                                )
                            }
                        }

                        TaskNeed.Unknown -> Unit
                    }
                }

                // Pinned bottom action bar so Approve / Send back / Retry stay visible and tappable.
                AnswerPauseScope(pauseView) {
                Box(modifier = Modifier.fillMaxWidth().dropsPausedTaps(pause)) {
                when (need) {
                    is TaskNeed.Review -> {
                        val r = round
                        if (r != null) {
                            val nextName = remember(view, r, localeKey) { taskNextStepAfter(view, r, localeKey) }
                            val approveLabel = if (nextName != null) {
                                YuyuStrings.tf("Approve, go to %@", nextName)
                            } else {
                                YuyuStrings.t("Approve")
                            }
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = approveLabel,
                                    icon = YuyuIcon.Check,
                                    style = YuyuButtonStyle.Primary,
                                    enabled = !busy,
                                    maxLines = 2,
                                    onClick = { onReviewRound(r.id, true, "") },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 44.dp),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Send back"),
                                    icon = YuyuIcon.Reply,
                                    style = YuyuButtonStyle.Subtle,
                                    enabled = !busy,
                                    onClick = {
                                        val sending = note
                                        note = ""
                                        onReviewRound(r.id, false, sending)
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 44.dp),
                                )
                            }
                        }
                    }

                    is TaskNeed.Person -> {
                        if (step != null) {
                            val picked = chosenOutcome
                            YuyuButton(
                                text = picked?.let { view.workflow.outcomeName(step.id, it, localeKey) }
                                    ?: YuyuStrings.t("Choose an outcome"),
                                icon = if (picked != null) YuyuIcon.Check else null,
                                style = YuyuButtonStyle.Primary,
                                enabled = !busy && picked != null,
                                onClick = {
                                    val sel = chosenOutcome ?: return@YuyuButton
                                    val sending = note
                                    note = ""
                                    chosenOutcome = null
                                    onAnswerStep(need.roundId, sel, sending)
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp),
                            )
                        }
                    }

                    is TaskNeed.Asking -> {
                        val hasQuestion = !need.question.isNullOrBlank()
                        YuyuButton(
                            text = if (hasQuestion) {
                                YuyuStrings.t("Open session to reply")
                            } else {
                                YuyuStrings.t("Open session")
                            },
                            icon = if (hasQuestion) YuyuIcon.Chat else YuyuIcon.External,
                            style = YuyuButtonStyle.Primary,
                            enabled = !busy,
                            maxLines = Int.MAX_VALUE,
                            onClick = {
                                if (onOpenRemoteSession != null) {
                                    onOpenRemoteSession(need.hostId, need.sessionId)
                                } else {
                                    onOpenSession(need.sessionId)
                                }
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp),
                        )
                    }

                    is TaskNeed.Blocked -> {
                        val retries = need.reason is BlockedReason.Unusable || need.reason is BlockedReason.NoAgent
                        val pinnable = step?.by == StepBy.AGENT && need.reason !is BlockedReason.Picking
                        if (retries || pinnable) {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (retries) {
                                    YuyuButton(
                                        text = YuyuStrings.t("Retry"),
                                        icon = YuyuIcon.Refresh,
                                        style = YuyuButtonStyle.Primary,
                                        enabled = !busy,
                                        onClick = {
                                            val sending = note
                                            note = ""
                                            onRetryStep(need.stepId, sending)
                                        },
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 44.dp),
                                    )
                                }
                                if (pinnable) {
                                    YuyuButton(
                                        text = if (need.reason is BlockedReason.Limit) {
                                            YuyuStrings.t("Pin someone else…")
                                        } else {
                                            YuyuStrings.t("Choose who does it")
                                        },
                                        icon = YuyuIcon.Pin,
                                        style = if (retries) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary,
                                        enabled = !busy,
                                        onClick = { onPickStep(need.stepId) },
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 44.dp),
                                    )
                                }
                            }
                        }
                    }

                    is TaskNeed.Stuck -> {
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuButton(
                                text = YuyuStrings.t("Retry"),
                                icon = YuyuIcon.Refresh,
                                style = YuyuButtonStyle.Primary,
                                enabled = !busy,
                                onClick = {
                                    val sending = note
                                    note = ""
                                    onRetryStep(need.stepId, sending)
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp),
                            )
                            val sessionId = round?.sessionId
                            if (!sessionId.isNullOrBlank()) {
                                YuyuButton(
                                    text = YuyuStrings.t("Open session"),
                                    icon = YuyuIcon.External,
                                    style = YuyuButtonStyle.Subtle,
                                    enabled = !busy,
                                    onClick = { onOpenSession(sessionId) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 44.dp),
                                )
                            }
                        }
                    }

                    is TaskNeed.EndMerge -> {
                        YuyuButton(
                            text = YuyuStrings.t("Retry"),
                            icon = YuyuIcon.Refresh,
                            style = YuyuButtonStyle.Primary,
                            enabled = !busy,
                            onClick = {
                                val sending = note
                                note = ""
                                onRetryStep(need.stepId, sending)
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp),
                        )
                    }

                    is TaskNeed.CircuitBreaker -> {
                        if (need.reason != CircuitBreakerKind.UNKNOWN && canExtendCircuitBreaker && onExtendCircuitBreaker != null) {
                            val extendLabel = if (need.reason == CircuitBreakerKind.MAX_DURATION) {
                                YuyuStrings.tf(
                                    "Add %lld minutes and continue",
                                    WorkflowHostCapabilities.DEFAULT_EXTEND_DURATION_MINUTES,
                                )
                            } else {
                                YuyuStrings.tf(
                                    "Add %lld rounds and continue",
                                    WorkflowHostCapabilities.DEFAULT_EXTEND_ROUNDS,
                                )
                            }
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = extendLabel,
                                    icon = YuyuIcon.Refresh,
                                    style = YuyuButtonStyle.Primary,
                                    enabled = !busy,
                                    maxLines = Int.MAX_VALUE,
                                    onClick = {
                                        val sending = note
                                        note = ""
                                        if (need.reason == CircuitBreakerKind.MAX_DURATION) {
                                            onExtendCircuitBreaker(
                                                null,
                                                WorkflowHostCapabilities.DEFAULT_EXTEND_DURATION_MINUTES,
                                                false,
                                                sending,
                                            )
                                        } else {
                                            onExtendCircuitBreaker(
                                                WorkflowHostCapabilities.DEFAULT_EXTEND_ROUNDS,
                                                null,
                                                false,
                                                sending,
                                            )
                                        }
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 44.dp),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Remove limit"),
                                    style = YuyuButtonStyle.Subtle,
                                    enabled = !busy,
                                    maxLines = Int.MAX_VALUE,
                                    onClick = {
                                        val sending = note
                                        note = ""
                                        onExtendCircuitBreaker(null, null, true, sending)
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 44.dp),
                                )
                            }
                        }
                    }

                    TaskNeed.Unknown -> Unit
                }
                }
                }
            }
        }
    }
}

/**
 * Two-line document row inside the review dock (`g7-flow/_dock-review.html` & `TaskDock.swift`):
 * Line 1: document title (single line ellipsis)
 * Line 2: `Version N` + (when `version > 1`) ` · ` + blue `Compare with version N-1`.
 */
@Composable
internal fun ReviewDockDocumentRow(
    document: HandedDocument,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 50.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .clickable(onClick = onClick)
            .padding(start = 11.dp, end = 10.dp, top = 9.dp, bottom = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Doc, size = 17.dp, tint = colors.iconInk)
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = document.title.ifBlank { YuyuStrings.t("Document") },
                style = YuyuType.body.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = buildAnnotatedString {
                    withStyle(SpanStyle(color = colors.ink3)) {
                        append(YuyuStrings.tf("Version %lld", document.version))
                    }
                    if (document.version > 1) {
                        withStyle(SpanStyle(color = colors.ink3)) {
                            append(" · ")
                        }
                        withStyle(SpanStyle(color = colors.primaryInk, fontWeight = FontWeight.Medium)) {
                            append(YuyuStrings.tf("Compare with version %lld", document.version - 1))
                        }
                    }
                },
                style = YuyuType.tag.copy(fontSize = 12.5.sp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
    }
}

@Composable
private fun TaskDockNoteInput(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.subtle)
            .padding(horizontal = 13.dp, vertical = 11.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.isEmpty()) {
            Text(
                text = placeholder,
                style = YuyuType.body.copy(fontSize = 15.sp),
                color = colors.faint,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            textStyle = YuyuType.body.copy(fontSize = 15.sp, color = colors.ink),
            cursorBrush = SolidColor(colors.control),
            minLines = 1,
            maxLines = 5,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

private fun outcomeLeadsText(
    outcome: WorkflowOutcome,
    view: TaskView,
    localeKey: String,
): String {
    val end = outcome.end
    if (end != null) {
        return when (end) {
            com.anzhiyu.yuyucode.kit.model.TaskEnd.DROPPED -> "→ ${YuyuStrings.t("ends as Not worth doing")}"
            else -> "→ ${YuyuStrings.t("ends as Done")}"
        }
    }
    if (outcome.to.isEmpty()) return ""
    return "→ ${outcome.to.joinToString(", ") { view.workflow.stepName(it, localeKey) }}"
}

/**
 * Compact bottom bar shown on Timeline once a task has ended (`TaskEndedBar` in iOS `TaskScreen.swift`).
 */
@Composable
internal fun TaskEndedBar(
    view: TaskView,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val done = view.status == TaskStatus.DONE
    val title = when (view.status) {
        TaskStatus.DONE -> YuyuStrings.t("Task done")
        TaskStatus.CANCELLED -> YuyuStrings.t("Task cancelled")
        TaskStatus.DROPPED -> YuyuStrings.t("Task ended as not worth doing")
        else -> YuyuStrings.t("Task ended")
    }
    val shape = RoundedCornerShape(28.dp)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 4.dp)
            .heightIn(min = 54.dp)
            .yuyuGlass(shape = shape, style = YuyuGlassStyle.Tray)
            .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        YuyuIconView(
            icon = if (done) YuyuIcon.CheckCircle else YuyuIcon.StopCircle,
            size = 18.dp,
            tint = if (done) colors.ok else colors.ink3,
        )
        Text(
            text = buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.Medium, color = colors.ink)) {
                    append(title)
                }
                val branch = view.summary.branch?.takeIf { it.isNotBlank() }
                if (branch != null) {
                    append(" · ")
                    withStyle(SpanStyle(color = colors.ink2)) {
                        append(branch)
                    }
                }
            },
            style = YuyuType.body.copy(fontSize = 14.5.sp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// ============================================================================
// Document Version Compare Sheet (`TaskDocumentCompare` / `g7-flow/compare.html`)
// ============================================================================

@Composable
internal fun TaskDocumentCompareSheet(
    document: HandedDocument,
    previousMarkdown: String?,
    currentMarkdown: String?,
    loading: Boolean,
    error: String?,
    onClose: () -> Unit,
) {
    val colors = Palette.colors
    val diff = remember(previousMarkdown, currentMarkdown) {
        if (previousMarkdown != null && currentMarkdown != null) {
            LineDiff.compute(old = previousMarkdown, new = currentMarkdown, context = 2)
        } else {
            null
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 300.dp, max = 640.dp)
            .navigationBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = YuyuStrings.tf("Version %lld against %lld", document.version, document.version - 1),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(colors.subtle)
                    .clickable(onClick = onClose),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 15.dp, tint = colors.ink2)
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        when {
            loading -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(220.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    DotMatrix(size = 20.dp, color = colors.fox, animated = true)
                }
            }
            error != null -> {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Alert, size = 24.dp, tint = colors.dangerStrong)
                    Text(
                        text = YuyuStrings.t("Couldn't compare the versions"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                    )
                    Text(text = error, style = YuyuType.facts, color = colors.ink3)
                }
            }
            diff == null || diff.hunks.isEmpty() -> {
                Text(
                    text = YuyuStrings.t("The two versions read the same."),
                    style = YuyuType.body,
                    color = colors.ink3,
                    modifier = Modifier.padding(20.dp),
                )
            }
            else -> {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = 8.dp),
                ) {
                    diff.hunks.forEachIndexed { idx, hunk ->
                        if (idx > 0) {
                            Text(
                                text = "\u22EF",
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                            )
                        }
                        for (lineIdx in hunk.range) {
                            val line = diff.lines[lineIdx]
                            val rowBg = when (line.kind) {
                                DiffLine.Kind.ADDED -> colors.diffAdd
                                DiffLine.Kind.REMOVED -> colors.diffDel
                                DiffLine.Kind.CONTEXT -> colors.card
                            }
                            val prefix = when (line.kind) {
                                DiffLine.Kind.ADDED -> "+ "
                                DiffLine.Kind.REMOVED -> "− "
                                DiffLine.Kind.CONTEXT -> "  "
                            }
                            val textColor = when (line.kind) {
                                DiffLine.Kind.REMOVED -> colors.ink2
                                else -> colors.ink
                            }
                            Text(
                                text = prefix + line.text.ifEmpty { " " },
                                style = YuyuType.body.copy(
                                    fontSize = 14.sp,
                                    textDecoration = if (line.kind == DiffLine.Kind.REMOVED) {
                                        TextDecoration.LineThrough
                                    } else {
                                        TextDecoration.None
                                    },
                                ),
                                color = textColor,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(rowBg)
                                    .padding(horizontal = 16.dp, vertical = 3.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

// ============================================================================
// Document Comments Sheet (`TaskCommentsSheet` / `g7-flow/comments.html`)
// Hides "Send to" footer when `hideSendFooter == true` (document under review)
// ============================================================================

@Composable
internal fun TaskCommentsModalSheet(
    host: HostModel,
    document: HandedDocument,
    threads: List<CommentThread>,
    hideSendFooter: Boolean,
    targetSessions: List<SessionSummary>,
    agents: List<AgentStatus>,
    onThreadsChanged: (List<CommentThread>) -> Unit,
    onToast: (String) -> Unit,
    onClose: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var draft by remember { mutableStateOf("") }
    var replyDraft by remember { mutableStateOf("") }
    var replyingToId by remember { mutableStateOf<String?>(null) }
    var showResolved by remember { mutableStateOf(false) }
    var selectedSessionId by remember(targetSessions) { mutableStateOf(targetSessions.firstOrNull()?.id) }
    var pickerExpanded by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    val openThreads = remember(threads) { threads.filter { !it.isResolved } }
    val resolvedThreads = remember(threads) { threads.filter { it.isResolved } }
    val pendingThreads = remember(openThreads) { openThreads.filter { it.isPending } }
    val targetSession = remember(selectedSessionId, targetSessions) {
        targetSessions.firstOrNull { it.id == selectedSessionId } ?: targetSessions.firstOrNull()
    }

    suspend fun refreshComments() {
        runCatching { host.client.artifactComments(document.artifactId) }
            .onSuccess { onThreadsChanged(it) }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 280.dp, max = 600.dp)
            .navigationBarsPadding(),
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 16.dp, top = 8.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = YuyuStrings.t("Comments"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                if (threads.isNotEmpty()) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = YuyuStrings.tf("%lld open", openThreads.size),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        if (resolvedThreads.isNotEmpty()) {
                            Text(text = "·", style = YuyuType.facts, color = colors.ink3)
                            Text(
                                text = if (showResolved) {
                                    YuyuStrings.t("Hide resolved")
                                } else {
                                    YuyuStrings.tf("Show %lld resolved", resolvedThreads.size)
                                },
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.primaryInk,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable { showResolved = !showResolved }
                                    .padding(horizontal = 4.dp, vertical = 1.dp),
                            )
                        }
                    }
                }
            }
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(colors.subtle)
                    .clickable(onClick = onClose),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 15.dp, tint = colors.ink2)
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        // Scrollable comments list + new comment input
        Column(
            modifier = Modifier
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (threads.isEmpty()) {
                Text(
                    text = if (hideSendFooter) {
                        YuyuStrings.t(
                            "No comments yet. Comments you leave here go back automatically if you send this step back.",
                        )
                    } else {
                        YuyuStrings.t(
                            "No comments yet. Leave one on the page, and send it to an agent when you are ready.",
                        )
                    },
                    style = YuyuType.body.copy(fontSize = 14.5.sp),
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                )
            }

            val visible = if (showResolved) openThreads + resolvedThreads else openThreads
            visible.forEachIndexed { idx, thread ->
                if (idx > 0) {
                    HorizontalDivider(
                        modifier = Modifier.padding(start = 50.dp),
                        thickness = 0.5.dp,
                        color = colors.line,
                    )
                }
                TaskCommentThreadRow(
                    number = idx + 1,
                    thread = thread,
                    agents = agents,
                    isReplying = replyingToId == thread.id,
                    replyDraft = replyDraft,
                    onReplyDraftChange = { replyDraft = it },
                    onToggleReply = {
                        replyDraft = ""
                        replyingToId = if (replyingToId == thread.id) null else thread.id
                    },
                    onSubmitReply = {
                        val body = replyDraft.trim()
                        if (body.isEmpty() || busy) return@TaskCommentThreadRow
                        busy = true
                        scope.launch {
                            runCatching {
                                host.client.reply(document.artifactId, thread.id, body)
                                replyDraft = ""
                                replyingToId = null
                                refreshComments()
                            }.onFailure { err ->
                                onToast(err.message ?: YuyuStrings.t("Something went wrong"))
                            }
                            busy = false
                        }
                    },
                    onToggleResolve = {
                        if (busy) return@TaskCommentThreadRow
                        busy = true
                        scope.launch {
                            runCatching {
                                host.client.resolve(document.artifactId, thread.id, !thread.isResolved)
                                if (!thread.isResolved && replyingToId == thread.id) replyingToId = null
                                refreshComments()
                            }.onFailure { err ->
                                onToast(err.message ?: YuyuStrings.t("Something went wrong"))
                            }
                            busy = false
                        }
                    },
                )
            }

            // New comment input
            CommentComposerInput(
                value = draft,
                onValueChange = { draft = it },
                placeholder = YuyuStrings.t("Add a comment on this page…"),
                enabled = !busy,
                onSubmit = {
                    val body = draft.trim()
                    if (body.isEmpty() || busy) return@CommentComposerInput
                    busy = true
                    scope.launch {
                        runCatching {
                            host.client.comment(
                                id = document.artifactId,
                                anchor = CommentAnchor.page(
                                    version = document.version,
                                    page = null,
                                    path = ArtifactTypeName.DOCUMENT.entry,
                                ),
                                body = body,
                            )
                            draft = ""
                            refreshComments()
                        }.onFailure { err ->
                            onToast(err.message ?: YuyuStrings.t("Something went wrong"))
                        }
                        busy = false
                    }
                },
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }

        // Send-to footer: strictly HIDDEN while document is under review (`hideSendFooter == true`)
        if (!hideSendFooter && pendingThreads.isNotEmpty() && targetSession != null) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = YuyuStrings.tf("Send %lld open comments to", pendingThreads.size),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(modifier = Modifier.weight(1f)) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(42.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.subtle)
                                .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                                .clickable(enabled = targetSessions.size > 1) { pickerExpanded = true }
                                .padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            AgentMark(agentId = targetSession.agentId, size = 16.dp)
                            Text(
                                text = targetSession.title?.takeIf { it.isNotBlank() }
                                    ?: YuyuStrings.t("New session"),
                                style = YuyuType.body.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (targetSessions.size > 1) {
                                YuyuIconView(icon = YuyuIcon.UpDown, size = 13.dp, tint = colors.faint)
                            }
                        }
                        DropdownMenu(
                            expanded = pickerExpanded,
                            onDismissRequest = { pickerExpanded = false },
                            modifier = Modifier.background(colors.card),
                        ) {
                            targetSessions.forEach { candidate ->
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = candidate.title?.takeIf { it.isNotBlank() }
                                                ?: YuyuStrings.t("New session"),
                                            style = YuyuType.body,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    },
                                    onClick = {
                                        selectedSessionId = candidate.id
                                        pickerExpanded = false
                                    },
                                )
                            }
                        }
                    }

                    YuyuButton(
                        text = YuyuStrings.t("Send"),
                        icon = YuyuIcon.Send,
                        style = YuyuButtonStyle.Primary,
                        enabled = !busy && host.isOnline,
                        onClick = {
                            if (busy) return@YuyuButton
                            busy = true
                            scope.launch {
                                runCatching {
                                    val prompt = ArtifactComments.prompt(
                                        artifactId = document.artifactId,
                                        title = document.title,
                                        version = document.version,
                                        threads = pendingThreads,
                                    )
                                    val sentThreadIds = pendingThreads.map { it.id }
                                    suspend fun arrived() {
                                        host.client.markSent(document.artifactId, sentThreadIds, targetSession.id)
                                        refreshComments()
                                    }
                                    host.sendOnce.send(
                                        place = "comments",
                                        to = targetSession.id,
                                        sent = listOf(
                                            ArtifactComments.sent(
                                                document.artifactId,
                                                document.title,
                                                document.version,
                                                pendingThreads,
                                            ),
                                        ),
                                        arrived = { runCatching { arrived() } },
                                    ) { requestId ->
                                        host.client.queue(
                                            targetSession.id,
                                            listOf(UserContent.Text(prompt)),
                                            requestId = requestId,
                                        )
                                    }
                                    arrived()
                                    onToast(YuyuStrings.t("Sent to the agent"))
                                }.onFailure { err ->
                                    onToast(host.sendFailureWords(err) ?: YuyuStrings.t("Something went wrong"))
                                }
                                busy = false
                            }
                        },
                        modifier = Modifier.height(42.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun TaskCommentThreadRow(
    number: Int,
    thread: CommentThread,
    agents: List<AgentStatus>,
    isReplying: Boolean,
    replyDraft: String,
    onReplyDraftChange: (String) -> Unit,
    onToggleReply: () -> Unit,
    onSubmitReply: () -> Unit,
    onToggleResolve: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (thread.isResolved) 0.6f else 1f)
            .padding(horizontal = 18.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .padding(top = 1.dp)
                .size(22.dp)
                .clip(CircleShape)
                .background(if (thread.isResolved) colors.subtle else colors.control),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = number.toString(),
                style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
                color = if (thread.isResolved) colors.ink3 else colors.onFill,
            )
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (thread.anchor.text.isNotBlank()) {
                Text(
                    text = "“${thread.anchor.text.trim()}”",
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            thread.comments.forEachIndexed { cIdx, c ->
                val authorLabel = if (c.byAgent) {
                    agents.firstOrNull { it.id == c.author.person }?.name ?: c.author.person
                } else {
                    YuyuStrings.t("You")
                }
                val langVersion = LocalLanguageVersion.current
                val timeLabel = remember(c.createdAt, langVersion) {
                    runCatching {
                        DateFormat.getTimeInstance(DateFormat.SHORT, YuyuStrings.activeLocale())
                            .format(Date(c.createdAt.toLong()))
                    }.getOrDefault("")
                }
                Column(
                    modifier = if (cIdx > 0) {
                        Modifier
                            .fillMaxWidth()
                            .padding(start = 8.dp)
                    } else {
                        Modifier.fillMaxWidth()
                    },
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = authorLabel,
                            style = YuyuType.tag.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
                            color = if (cIdx > 0) colors.ink2 else colors.ink,
                        )
                        if (timeLabel.isNotEmpty()) {
                            Text(
                                text = timeLabel,
                                style = YuyuType.tag.tabular,
                                color = colors.ink3,
                            )
                        }
                    }
                    Text(
                        text = c.body,
                        style = YuyuType.body.copy(fontSize = 14.5.sp),
                        color = if (cIdx > 0) colors.ink2 else colors.ink,
                    )
                }
            }

            if (thread.sentAt != null && !thread.isResolved) {
                Text(
                    text = YuyuStrings.t("Sent to the agent"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (!thread.isResolved) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable(onClick = onToggleReply)
                            .padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Reply, size = 13.dp, tint = colors.ink2)
                        Text(text = YuyuStrings.t("Reply"), style = YuyuType.tag, color = colors.ink2)
                    }
                }
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(onClick = onToggleResolve)
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(
                        icon = if (thread.isResolved) YuyuIcon.Undo else YuyuIcon.Check,
                        size = 13.dp,
                        tint = colors.ink2,
                    )
                    Text(
                        text = if (thread.isResolved) YuyuStrings.t("Reopen") else YuyuStrings.t("Mark resolved"),
                        style = YuyuType.tag,
                        color = colors.ink2,
                    )
                }
            }

            if (isReplying) {
                CommentComposerInput(
                    value = replyDraft,
                    onValueChange = onReplyDraftChange,
                    placeholder = YuyuStrings.t("Reply…"),
                    enabled = true,
                    onSubmit = onSubmitReply,
                )
            }
        }
    }
}

@Composable
private fun CommentComposerInput(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    enabled: Boolean,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val ready = enabled && value.isNotBlank()
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .padding(start = 12.dp, end = 5.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .padding(vertical = 6.dp),
        ) {
            if (value.isEmpty()) {
                Text(
                    text = placeholder,
                    style = YuyuType.body.copy(fontSize = 14.5.sp),
                    color = colors.faint,
                )
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                textStyle = YuyuType.body.copy(fontSize = 14.5.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.control),
                minLines = 1,
                maxLines = 4,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Box(
            modifier = Modifier
                .size(30.dp)
                .clip(CircleShape)
                .background(if (ready) colors.primaryBg else colors.subtle)
                .clickable(enabled = ready, onClick = onSubmit),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = YuyuIcon.ArrowUp,
                size = 15.dp,
                tint = if (ready) colors.primaryInk else colors.faint,
            )
        }
    }
}
