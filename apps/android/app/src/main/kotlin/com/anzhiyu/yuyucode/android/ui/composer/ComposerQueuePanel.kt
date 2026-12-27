package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Spacer
import com.anzhiyu.yuyucode.android.ui.board.BoardWorkButton
import com.anzhiyu.yuyucode.kit.model.SessionBoardWork
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlin.math.abs
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AskingIcon
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.common.rememberAskingPress
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.yuyuShadow
import com.anzhiyu.yuyucode.kit.model.QueueDragSession
import com.anzhiyu.yuyucode.kit.model.QueueMoveOutcome
import com.anzhiyu.yuyucode.kit.model.QueueMovePlan
import com.anzhiyu.yuyucode.kit.model.QueueReorderAction
import com.anzhiyu.yuyucode.kit.model.QueuedPrompt
import com.anzhiyu.yuyucode.kit.model.QueuedPromptPreview
import com.anzhiyu.yuyucode.kit.model.availableQueueReorderActions
import com.anzhiyu.yuyucode.kit.model.canReorderQueue
import com.anzhiyu.yuyucode.kit.model.canSendNow
import com.anzhiyu.yuyucode.kit.model.computeExpandedQueueMaxHeightDp
import com.anzhiyu.yuyucode.kit.model.planQueueAction
import com.anzhiyu.yuyucode.kit.model.preview
import com.anzhiyu.yuyucode.kit.model.summarizeCollapsedQueue

/** Duration (ms) for the brief post-reorder highlight on the moved row. */
private const val REORDER_HIGHLIGHT_DURATION_MS = 950L

/**
 * Formats the primary preview text for a queued message, falling back cleanly to
 * named attachments, attachment counts, review comment counts, or report origin titles.
 */
internal fun formatQueuedPromptSnippet(preview: QueuedPromptPreview): String {
    preview.primaryText?.let { return it }
    preview.firstAttachmentName?.let { name ->
        return if (preview.attachmentCount > 1) {
            "$name · ${YuyuStrings.tf("^[%lld attachment](inflect: true)", preview.attachmentCount)}"
        } else {
            name
        }
    }
    if (preview.attachmentCount > 0) {
        return YuyuStrings.tf("^[%lld attachment](inflect: true)", preview.attachmentCount)
    }
    if (preview.commentCount > 0) {
        return YuyuStrings.tf("^[%lld comment](inflect: true)", preview.commentCount)
    }
    preview.reportTitle?.let { title ->
        return YuyuStrings.tf("From %@", title)
    }
    return YuyuStrings.t("Queued message")
}

/**
 * Formats optional secondary metadata shown beneath an expanded queued item (attachments carried
 * alongside text, comment counts, or origin session/device attribution).
 */
internal fun formatQueuedPromptMeta(
    prompt: QueuedPrompt,
    preview: QueuedPromptPreview,
    ownDeviceName: String? = null,
    sessionTitleLookup: (String) -> String? = { null },
): String? {
    val parts = buildList {
        if (preview.primaryText != null && preview.attachmentCount > 0) {
            add(YuyuStrings.tf("^[%lld attachment](inflect: true)", preview.attachmentCount))
        }
        if (preview.commentCount > 0 && preview.primaryText != null) {
            add(YuyuStrings.tf("^[%lld comment](inflect: true)", preview.commentCount))
        }
        val fromSession = prompt.from
        when {
            fromSession != null -> {
                val resolvedTitle = sessionTitleLookup(fromSession.sessionId)
                    ?.takeIf { it.isNotBlank() }
                    ?: fromSession.title?.takeIf { it.isNotBlank() }
                if (resolvedTitle != null) {
                    if (preview.reportTitle == null || preview.primaryText != null) {
                        add(YuyuStrings.tf("From %@", resolvedTitle))
                    }
                } else {
                    add(YuyuStrings.t("From another session"))
                }
            }
            prompt.kettu == true -> add(YuyuStrings.t("From Kettu"))
            prompt.device != null && prompt.device!!.name != ownDeviceName -> {
                add(YuyuStrings.tf("From %@", prompt.device!!.name))
            }
        }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

/** Formats the TalkBack announcement spoken after a queued prompt moves to a 1-based position. */
internal fun formatQueueMovedAnnouncement(positionNumber: Int): String =
    YuyuStrings.tf("Moved to position %lld", positionNumber)

/** Localized label for a discrete queue reorder menu or TalkBack action. */
internal fun queueReorderActionLabel(action: QueueReorderAction): String = when (action) {
    QueueReorderAction.MOVE_UP -> YuyuStrings.t("Move up")
    QueueReorderAction.MOVE_DOWN -> YuyuStrings.t("Move down")
    QueueReorderAction.MOVE_TO_FRONT -> YuyuStrings.t("Move to front")
}

/** Localized accessibility label for the drag handle on reorderable queued rows. */
internal fun queueDragHandleLabel(): String = YuyuStrings.t("Drag to reorder")

/**
 * Message queue bar above the composer.
 *
 * Defaults to a compact single-row preview (paused/queued indicator, first item snippet or
 * attachment fallback, queued count, and expand chevron — with no inline action clutter).
 * Tapping expands the queue into a height-capped scrollable list with per-row Send now, Edit,
 * and Remove controls, plus Resume (when paused) and an explicit Collapse header control.
 * When the host advertises `queue-reorder` and at least two items are queued, rows also expose a
 * 48dp drag handle (immediate drag or long-press), long-press row drag, a row menu with Move up /
 * Move down / Move to front / Edit / Remove, brief post-move highlight, and TalkBack actions.
 * Toggling expanded/collapsed only changes presentation and never mutates queue order or pause state.
 */
@Composable
internal fun QueuedPromptsStrip(
    prompts: List<QueuedPrompt>,
    paused: Boolean,
    isRunning: Boolean,
    expanded: Boolean,
    imeVisible: Boolean,
    sendingPromptId: String?,
    board: SessionBoardWork? = null,
    openBoard: () -> Unit = {},
    supportsQueueReorder: Boolean = false,
    ownDeviceName: String? = null,
    sessionTitleLookup: (String) -> String? = { null },
    onToggleExpanded: () -> Unit,
    onCollapse: () -> Unit,
    onResumeQueue: () -> Unit,
    onSendNow: (String) -> Unit,
    onEditPrompt: (QueuedPrompt) -> Unit,
    onRemovePrompt: (QueuedPrompt) -> Unit,
    onReorderPrompt: (QueueMovePlan, (QueueMoveOutcome, Int?) -> Unit) -> Unit = { _, onSettled ->
        onSettled(QueueMoveOutcome.UNCHANGED, null)
    },
) {
    val summary = summarizeCollapsedQueue(prompts, paused) ?: return
    val colors = Palette.colors
    val context = LocalContext.current
    val animationsEnabled = isSystemAnimationEnabled(context)
    val shape = RoundedCornerShape(12.dp)
    val single = board != null && prompts.size == 1
    val showHeader = (!single && expanded) || (paused && board != null)
    Column {
        if (showHeader) {
            QueueControls(prompts.size, paused, expanded && !single, board, openBoard, onCollapse, onResumeQueue)
        }
        if (board != null && !expanded && prompts.size > 1) {
            for (depth in minOf(2, prompts.size - 1) downTo 1) {
                Box(
                    Modifier.fillMaxWidth().padding(horizontal = (12 + depth * 8).dp).height(5.dp)
                        .clip(RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp)).background(colors.subtle),
                )
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp)
                .padding(top = if (board == null) 6.dp else 0.dp)
                .clip(shape)
                .background(colors.card)
                .border(0.5.dp, colors.line, shape),
        ) {
            AnimatedContent(
                targetState = expanded || single,
                transitionSpec = {
                    if (animationsEnabled) {
                        (fadeIn(tween(180)) togetherWith fadeOut(tween(150)))
                            .using(SizeTransform(clip = false))
                    } else {
                        (EnterTransition.None togetherWith ExitTransition.None)
                            .using(SizeTransform(clip = false, sizeAnimationSpec = { _, _ -> spring(stiffness = Spring.StiffnessHigh) }))
                    }
                },
                label = "queued_prompts_presentation",
            ) { isExpanded ->
                if (!isExpanded) {
                    CollapsedQueuePreviewRow(
                        paused = summary.paused && board == null,
                        count = summary.count,
                        snippet = formatQueuedPromptSnippet(summary.firstItem),
                        onExpand = onToggleExpanded,
                    )
                } else {
                    ExpandedQueuePanel(
                        prompts = prompts,
                        isRunning = isRunning,
                        imeVisible = imeVisible,
                        sendingPromptId = sendingPromptId,
                        supportsQueueReorder = supportsQueueReorder,
                        animationsEnabled = animationsEnabled,
                        ownDeviceName = ownDeviceName,
                        sessionTitleLookup = sessionTitleLookup,
                        onSendNow = onSendNow,
                        onEditPrompt = onEditPrompt,
                        onRemovePrompt = onRemovePrompt,
                        onReorderPrompt = onReorderPrompt,
                    )
                }
            }
        }
    }
}

@Composable
private fun QueueControls(
    count: Int,
    paused: Boolean,
    expanded: Boolean,
    board: SessionBoardWork?,
    openBoard: () -> Unit,
    onCollapse: () -> Unit,
    onResume: () -> Unit,
) {
    val colors = Palette.colors
    val shared = board != null && board.lastCount > 0
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        val narrow = shared && maxWidth.value / LocalDensity.current.fontScale < (if (paused) 410 else 340)
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val caption = if (paused) YuyuStrings.tf("Queue paused · %lld", count) else YuyuStrings.tf("%lld queued", count)
            val collapse = YuyuStrings.t("Collapse queue")
            Row(
                modifier = if (expanded) Modifier.heightIn(min = 48.dp).clickable(
                    role = Role.Button, onClickLabel = collapse, onClick = onCollapse,
                ) else Modifier,
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (narrow || !shared) {
                    YuyuIconView(
                        icon = if (paused) YuyuIcon.Pause else YuyuIcon.Queue,
                        size = 14.dp, tint = if (paused) colors.warning else colors.control,
                    )
                }
                Text(
                    if (narrow) count.toString() else caption,
                    style = YuyuType.tag, color = if (paused) colors.warning else colors.ink3,
                    modifier = Modifier.clearAndSetSemantics { contentDescription = caption },
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            if (paused) {
                val press = rememberAskingPress()
                Row(
                    Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clickable(role = Role.Button) { press.run(onResume) }
                        .padding(horizontal = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (press.shows) DotMatrix(size = 11.dp, color = colors.control)
                    Text(YuyuStrings.t("Resume"), style = YuyuType.facts, color = colors.control)
                }
            }
            if (shared && board != null) BoardWorkButton(board, true, openBoard, Modifier.weight(1f))
            else Spacer(Modifier.weight(1f))
            if (expanded) {
                Row(
                    Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp)
                        .clickable(role = Role.Button, onClick = onCollapse),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (!narrow) Text(YuyuStrings.t("Collapse"), style = YuyuType.tag, color = colors.ink3)
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3,
                        contentDescription = collapse)
                }
            }
        }
    }
}

/**
 * Compact single-row collapsed queue preview without inline Edit / Send-now / Remove buttons.
 */
@Composable
private fun CollapsedQueuePreviewRow(
    paused: Boolean,
    count: Int,
    snippet: String,
    onExpand: () -> Unit,
) {
    val colors = Palette.colors
    val expandLabel = YuyuStrings.t("Expand queue")
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .pointerInput(onExpand) {
                var dy = 0f
                detectVerticalDragGestures(
                    onDragStart = { dy = 0f },
                    onDragEnd = { if (dy < -12.dp.toPx()) onExpand() },
                ) { _, delta -> dy += delta }
            }
            .clickable(
                role = Role.Button,
                onClickLabel = expandLabel,
                onClick = onExpand,
            )
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (paused) {
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(colors.warningTint)
                    .padding(horizontal = 6.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Pause, size = 11.dp, tint = colors.warning)
                Text(
                    text = YuyuStrings.t("Paused"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.warning,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        } else {
            YuyuIconView(icon = YuyuIcon.Queue, size = 14.dp, tint = colors.control)
        }

        Text(
            text = snippet,
            style = YuyuType.facts,
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )

        Text(
            text = YuyuStrings.tf("%lld queued", count),
            style = YuyuType.tag.copy(
                fontWeight = FontWeight.Medium,
                fontFeatureSettings = "tnum",
            ),
            color = colors.ink3,
            maxLines = 1,
            softWrap = false,
        )

        YuyuIconView(
            icon = YuyuIcon.ChevronUp,
            size = 14.dp,
            tint = colors.ink3,
            contentDescription = expandLabel,
        )
    }
}

@Composable
private fun ExpandedQueuePanel(
    prompts: List<QueuedPrompt>,
    isRunning: Boolean,
    imeVisible: Boolean,
    sendingPromptId: String?,
    supportsQueueReorder: Boolean,
    animationsEnabled: Boolean,
    ownDeviceName: String?,
    sessionTitleLookup: (String) -> String?,
    onSendNow: (String) -> Unit,
    onEditPrompt: (QueuedPrompt) -> Unit,
    onRemovePrompt: (QueuedPrompt) -> Unit,
    onReorderPrompt: (QueueMovePlan, (QueueMoveOutcome, Int?) -> Unit) -> Unit,
) {
    val colors = Palette.colors
    val density = LocalDensity.current
    val view = LocalView.current
    val haptics = rememberYuyuHaptics()
    val langVersion = LocalLanguageVersion.current
    val listState = rememberLazyListState()
    val windowHeightDp = with(density) { LocalWindowInfo.current.containerSize.height.toDp().value }
    val maxListHeight = computeExpandedQueueMaxHeightDp(
        screenHeightDp = windowHeightDp,
        imeVisible = imeVisible,
    ).dp
    val canReorder = canReorderQueue(prompts.size, supportsQueueReorder)

    var dragSession by remember { mutableStateOf<QueueDragSession?>(null) }
    var dragOffsetY by remember { mutableFloatStateOf(0f) }
    var menuOpenForId by remember { mutableStateOf<String?>(null) }
    var highlightedPromptId by remember { mutableStateOf<String?>(null) }
    var highlightNonce by remember { mutableIntStateOf(0) }
    val rowHeights = remember { mutableStateMapOf<String, Int>() }
    val defaultRowHeightPx = remember(density) { with(density) { 52.dp.roundToPx() } }
    val minRowHeightPx = remember(density) { with(density) { 44.dp.roundToPx() } }
    val edgeThresholdPx = remember(density) { with(density) { 40.dp.toPx() } }

    var panelActive by remember { mutableStateOf(true) }
    DisposableEffect(Unit) {
        onDispose { panelActive = false }
    }

    val latestPrompts by rememberUpdatedState(prompts)
    val latestSupportsReorder by rememberUpdatedState(supportsQueueReorder)
    val latestSendingPromptId by rememberUpdatedState(sendingPromptId)
    val latestOnReorderPrompt by rememberUpdatedState(onReorderPrompt)

    val displayedPrompts = dragSession?.workingPrompts ?: prompts
    val draggingId = dragSession?.draggedId

    fun cancelActiveDrag(dropHaptic: Boolean = false) {
        val wasDragging = dragSession != null
        dragSession = null
        dragOffsetY = 0f
        if (dropHaptic && wasDragging) {
            haptics.contextClick()
        }
    }

    LaunchedEffect(highlightedPromptId, highlightNonce) {
        val target = highlightedPromptId ?: return@LaunchedEffect
        delay(REORDER_HIGHLIGHT_DURATION_MS)
        if (highlightedPromptId == target) {
            highlightedPromptId = null
        }
    }

    LaunchedEffect(prompts, supportsQueueReorder, sendingPromptId) {
        if (!canReorder) {
            menuOpenForId = null
        } else if (menuOpenForId != null && prompts.none { it.id == menuOpenForId }) {
            menuOpenForId = null
        }
        if (highlightedPromptId != null && prompts.none { it.id == highlightedPromptId }) {
            highlightedPromptId = null
        }
        val active = dragSession ?: return@LaunchedEffect
        val reconciled = active.reconcile(
            latestPrompts = prompts,
            supportsQueueReorder = supportsQueueReorder,
            busyItemId = sendingPromptId,
        )
        if (reconciled == null) {
            cancelActiveDrag(dropHaptic = false)
        } else if (reconciled != active) {
            dragSession = reconciled
        }
    }

    fun applyDragSwapIfNeeded() {
        var session = dragSession ?: return
        var swapped = false
        while (session.currentIndex > 0) {
            val aboveId = session.workingPrompts[session.currentIndex - 1].id
            val aboveH = (rowHeights[aboveId] ?: defaultRowHeightPx).coerceAtLeast(minRowHeightPx)
            if (dragOffsetY < -(aboveH * 0.5f)) {
                session = session.moveTo(session.currentIndex - 1)
                dragSession = session
                dragOffsetY += aboveH
                swapped = true
                haptics.segmentTick()
            } else {
                break
            }
        }
        while (session.currentIndex < session.workingPrompts.lastIndex) {
            val belowId = session.workingPrompts[session.currentIndex + 1].id
            val belowH = (rowHeights[belowId] ?: defaultRowHeightPx).coerceAtLeast(minRowHeightPx)
            if (dragOffsetY > (belowH * 0.5f)) {
                session = session.moveTo(session.currentIndex + 1)
                dragSession = session
                dragOffsetY -= belowH
                swapped = true
                haptics.segmentTick()
            } else {
                break
            }
        }
        if (swapped) {
            // Pin first visible anchor so swapping row 0 never jumps LazyColumn scroll offset.
            listState.requestScrollToItem(
                listState.firstVisibleItemIndex,
                listState.firstVisibleItemScrollOffset,
            )
        }
    }

    LaunchedEffect(draggingId) {
        val activeId = draggingId ?: return@LaunchedEffect
        while (dragSession?.draggedId == activeId) {
            withFrameNanos { }
            val layoutInfo = listState.layoutInfo
            val itemInfo = layoutInfo.visibleItemsInfo.firstOrNull { it.key == activeId }
                ?: continue
            val draggedTop = itemInfo.offset + dragOffsetY
            val draggedBottom = draggedTop + itemInfo.size
            val start = layoutInfo.viewportStartOffset.toFloat()
            val end = layoutInfo.viewportEndOffset.toFloat()
            val velocity = when {
                draggedTop < start + edgeThresholdPx -> {
                    val ratio = ((start + edgeThresholdPx - draggedTop) / edgeThresholdPx).coerceIn(0f, 1f)
                    -ratio * 14f
                }
                draggedBottom > end - edgeThresholdPx -> {
                    val ratio = ((draggedBottom - (end - edgeThresholdPx)) / edgeThresholdPx).coerceIn(0f, 1f)
                    ratio * 14f
                }
                else -> 0f
            }
            if (velocity != 0f) {
                val consumed = listState.scrollBy(velocity)
                if (consumed != 0f) {
                    dragOffsetY += consumed
                    applyDragSwapIfNeeded()
                }
            }
        }
    }

    fun announceMoved(positionNumber: Int) {
        val announcement = formatQueueMovedAnnouncement(positionNumber)
        @Suppress("DEPRECATION")
        view.announceForAccessibility(announcement)
    }

    fun commitReorderPlan(plan: QueueMovePlan?): Boolean {
        if (plan == null) return false
        val highlightSeq = highlightNonce + 1
        highlightedPromptId = plan.itemId
        highlightNonce = highlightSeq
        haptics.confirm()
        latestOnReorderPrompt(plan) { outcome, confirmedPosition ->
            if (!panelActive) return@latestOnReorderPrompt
            if (outcome == QueueMoveOutcome.MOVED) {
                if (confirmedPosition != null) {
                    announceMoved(confirmedPosition)
                }
            } else if (highlightedPromptId == plan.itemId && highlightNonce == highlightSeq) {
                highlightedPromptId = null
            }
        }
        return true
    }

    fun beginDragFor(promptId: String): Boolean {
        if (dragSession != null) return false
        val started = QueueDragSession.start(
            prompts = latestPrompts,
            itemId = promptId,
            supportsQueueReorder = latestSupportsReorder,
            busyItemId = latestSendingPromptId,
        ) ?: return false
        menuOpenForId = null
        highlightedPromptId = null
        dragSession = started
        dragOffsetY = 0f
        haptics.threshold()
        return true
    }

    fun finishDragFor(promptId: String) {
        val active = dragSession
        cancelActiveDrag(dropHaptic = false)
        if (active != null && active.draggedId == promptId) {
            val plan = active.commit(
                latestPrompts = latestPrompts,
                supportsQueueReorder = latestSupportsReorder,
                busyItemId = latestSendingPromptId,
            )
            if (!commitReorderPlan(plan)) {
                // Distinct light drop tick even when returned to the starting slot.
                haptics.contextClick()
            }
        }
    }

    fun triggerAction(promptId: String, action: QueueReorderAction) {
        val plan = planQueueAction(
            prompts = latestPrompts,
            itemId = promptId,
            action = action,
            supportsQueueReorder = latestSupportsReorder,
            busyItemId = latestSendingPromptId,
        )
        commitReorderPlan(plan)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        // Height-capped scrollable list responsive to IME open state so the composer stays usable.
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = maxListHeight),
        ) {
            itemsIndexed(
                items = displayedPrompts,
                key = { _, item -> item.id },
            ) { index, prompt ->
                val isDragging = draggingId == prompt.id
                val isHighlighted = highlightedPromptId == prompt.id && !isDragging
                val itemPreview = prompt.preview()
                val snippet = formatQueuedPromptSnippet(itemPreview)
                val meta = formatQueuedPromptMeta(
                    prompt = prompt,
                    preview = itemPreview,
                    ownDeviceName = ownDeviceName,
                    sessionTitleLookup = sessionTitleLookup,
                )
                val rowShape = RoundedCornerShape(10.dp)
                val liftScale = if (animationsEnabled) {
                    val animated by animateFloatAsState(
                        targetValue = if (isDragging) 1.015f else 1f,
                        animationSpec = spring(dampingRatio = 0.85f, stiffness = 500f),
                        label = "queueDragScale",
                    )
                    animated
                } else {
                    1f
                }
                val targetHighlightBg = if (isHighlighted) {
                    colors.primaryBg
                } else {
                    colors.primaryBg.copy(alpha = 0f)
                }
                val highlightBg = if (animationsEnabled) {
                    val animated by animateColorAsState(
                        targetValue = targetHighlightBg,
                        animationSpec = tween(durationMillis = if (isHighlighted) 180 else 240),
                        label = "queueMovedHighlight",
                    )
                    animated
                } else {
                    targetHighlightBg
                }
                val targetHighlightBorder = if (isHighlighted) {
                    colors.control.copy(alpha = 0.35f)
                } else {
                    colors.control.copy(alpha = 0f)
                }
                val highlightBorder = if (animationsEnabled) {
                    val animated by animateColorAsState(
                        targetValue = targetHighlightBorder,
                        animationSpec = tween(durationMillis = if (isHighlighted) 180 else 240),
                        label = "queueMovedHighlightBorder",
                    )
                    animated
                } else {
                    targetHighlightBorder
                }
                val isSendingThis = sendingPromptId == prompt.id
                val a11yActions = remember(
                    canReorder,
                    supportsQueueReorder,
                    sendingPromptId,
                    index,
                    displayedPrompts.size,
                    prompt.id,
                    langVersion,
                ) {
                    availableQueueReorderActions(
                        prompts = displayedPrompts,
                        index = index,
                        supportsQueueReorder = supportsQueueReorder,
                        busyItemId = sendingPromptId,
                    ).map { action ->
                        CustomAccessibilityAction(queueReorderActionLabel(action)) {
                            triggerAction(prompt.id, action)
                            true
                        }
                    }
                }
                val reorderPlacementModifier = if (animationsEnabled && !isDragging) {
                    Modifier.animateItem(
                        fadeInSpec = null,
                        fadeOutSpec = null,
                        placementSpec = spring(
                            dampingRatio = Spring.DampingRatioNoBouncy,
                            stiffness = Spring.StiffnessMediumLow,
                            visibilityThreshold = IntOffset.VisibilityThreshold,
                        ),
                    )
                } else {
                    Modifier
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .zIndex(if (isDragging) 10f else 0f)
                        .then(reorderPlacementModifier),
                ) {
                    if (index > 0 && !isDragging) {
                        HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    }

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .onGloballyPositioned { coords ->
                                if (coords.size.height > 0) {
                                    rowHeights[prompt.id] = coords.size.height
                                }
                            },
                    ) {
                        if (isDragging) {
                            // Drop-slot guide anchored at the current destination slot behind the lifted row.
                            Box(
                                modifier = Modifier
                                    .matchParentSize()
                                    .clip(rowShape)
                                    .background(colors.controlTint),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(2.dp)
                                        .align(Alignment.TopCenter)
                                        .background(colors.control),
                                )
                            }
                        }

                        val canDragThis = canReorder && !isSendingThis
                        val handleDragModifier = if (canDragThis) {
                            Modifier.pointerInput(prompt.id, canDragThis) {
                                awaitEachGesture {
                                    val down = awaitFirstDown(requireUnconsumed = false)
                                    val dragSlop = viewConfiguration.touchSlop * 0.5f
                                    var started = false
                                    var pendingDy = 0f
                                    try {
                                        // Lift immediately once dragged vertically, or after long-press timeout while held.
                                        withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                                            while (true) {
                                                val event = awaitPointerEvent()
                                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                                if (!change.pressed) return@withTimeoutOrNull
                                                val dy = change.position.y - change.previousPosition.y
                                                pendingDy += dy
                                                if (abs(change.position.y - down.position.y) > dragSlop) {
                                                    started = beginDragFor(prompt.id)
                                                    if (started) {
                                                        change.consume()
                                                        dragOffsetY += pendingDy
                                                        applyDragSwapIfNeeded()
                                                    }
                                                    return@withTimeoutOrNull
                                                }
                                            }
                                        }
                                        if (!started) {
                                            val stillPressed = currentEvent.changes.any { it.id == down.id && it.pressed }
                                            if (!stillPressed) return@awaitEachGesture
                                            started = beginDragFor(prompt.id)
                                            if (!started) return@awaitEachGesture
                                        }
                                        while (true) {
                                            val event = awaitPointerEvent()
                                            val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                            if (!change.pressed) {
                                                finishDragFor(prompt.id)
                                                return@awaitEachGesture
                                            }
                                            if (dragSession?.draggedId != prompt.id) return@awaitEachGesture
                                            val dy = change.position.y - change.previousPosition.y
                                            if (dy != 0f) {
                                                change.consume()
                                                dragOffsetY += dy
                                                applyDragSwapIfNeeded()
                                            }
                                        }
                                    } finally {
                                        if (started && dragSession?.draggedId == prompt.id) {
                                            cancelActiveDrag(dropHaptic = true)
                                        }
                                    }
                                }
                            }
                        } else {
                            Modifier
                        }

                        val bodyLongPressDragModifier = if (canDragThis) {
                            Modifier.pointerInput(prompt.id, canDragThis) {
                                detectDragGesturesAfterLongPress(
                                    onDragStart = {
                                        beginDragFor(prompt.id)
                                    },
                                    onDrag = { change, dragAmount ->
                                        if (dragSession?.draggedId != prompt.id) return@detectDragGesturesAfterLongPress
                                        change.consume()
                                        dragOffsetY += dragAmount.y
                                        applyDragSwapIfNeeded()
                                    },
                                    onDragEnd = {
                                        finishDragFor(prompt.id)
                                    },
                                    onDragCancel = {
                                        cancelActiveDrag(dropHaptic = true)
                                    },
                                )
                            }
                        } else {
                            Modifier
                        }

                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .graphicsLayer {
                                    translationY = if (isDragging) dragOffsetY else 0f
                                    scaleX = liftScale
                                    scaleY = liftScale
                                }
                                .then(
                                    when {
                                        isDragging -> Modifier
                                            .yuyuShadow(
                                                elevation = 10.dp,
                                                shape = rowShape,
                                                ambientAlphaLight = 0.10f,
                                                spotAlphaLight = 0.22f,
                                                ambientAlphaDark = 0.34f,
                                                spotAlphaDark = 0.52f,
                                            )
                                            .clip(rowShape)
                                            .background(colors.raised, rowShape)
                                            .border(1.dp, colors.control.copy(alpha = 0.55f), rowShape)
                                        highlightBg.alpha > 0f -> Modifier
                                            .clip(rowShape)
                                            .background(highlightBg, rowShape)
                                            .border(
                                                width = 0.75.dp,
                                                color = highlightBorder,
                                                shape = rowShape,
                                            )
                                        else -> Modifier
                                    },
                                )
                                .then(
                                    if (a11yActions.isNotEmpty()) {
                                        Modifier.semantics { customActions = a11yActions }
                                    } else {
                                        Modifier
                                    },
                                ),
                        ) {
                            ExpandedQueueRow(
                                number = index + 1,
                                snippet = snippet,
                                meta = meta,
                                canSendNow = isRunning && prompt.canSendNow(),
                                sendingBusy = sendingPromptId != null,
                                canReorder = canReorder,
                                isDragging = isDragging,
                                isHighlighted = isHighlighted,
                                canMoveUp = index > 0 && !isSendingThis,
                                canMoveDown = index < displayedPrompts.lastIndex && !isSendingThis,
                                menuExpanded = canReorder && menuOpenForId == prompt.id,
                                handleDragModifier = handleDragModifier,
                                bodyLongPressDragModifier = bodyLongPressDragModifier,
                                onOpenMenu = {
                                    if (dragSession == null) {
                                        menuOpenForId = prompt.id
                                    }
                                },
                                onDismissMenu = {
                                    if (menuOpenForId == prompt.id) {
                                        menuOpenForId = null
                                    }
                                },
                                onReorderAction = { action ->
                                    menuOpenForId = null
                                    triggerAction(prompt.id, action)
                                },
                                onSendNow = { onSendNow(prompt.id) },
                                onEdit = { onEditPrompt(prompt) },
                                onRemove = { onRemovePrompt(prompt) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ExpandedQueueRow(
    number: Int,
    snippet: String,
    meta: String?,
    canSendNow: Boolean,
    sendingBusy: Boolean,
    canReorder: Boolean,
    isDragging: Boolean,
    isHighlighted: Boolean,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    menuExpanded: Boolean,
    handleDragModifier: Modifier,
    bodyLongPressDragModifier: Modifier,
    onOpenMenu: () -> Unit,
    onDismissMenu: () -> Unit,
    onReorderAction: (QueueReorderAction) -> Unit,
    onSendNow: () -> Unit,
    onEdit: () -> Unit,
    onRemove: () -> Unit,
) {
    val colors = Palette.colors
    val badgeActive = isDragging || isHighlighted

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .padding(horizontal = if (canReorder) 2.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(if (canReorder) 4.dp else 8.dp),
    ) {
        if (canReorder) {
            // 48dp x 48dp drag handle combining the 6-dot grip and queue position badge so
            // first-time users immediately recognize reordering and can grab-drag without waiting.
            val dragHandleDesc = queueDragHandleLabel()
            Row(
                modifier = Modifier
                    .widthIn(min = 48.dp)
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .semantics { contentDescription = dragHandleDesc }
                    .then(handleDragModifier)
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Drag,
                    size = 16.dp,
                    tint = if (badgeActive) colors.control else colors.ink2.copy(alpha = 0.72f),
                    contentDescription = null,
                )
                Box(
                    modifier = Modifier
                        .size(20.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(if (badgeActive) colors.control else colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = number.toString(),
                        style = YuyuType.tag.copy(
                            fontWeight = FontWeight.SemiBold,
                            fontFeatureSettings = "tnum",
                        ),
                        color = if (badgeActive) colors.onFill else colors.ink3,
                    )
                }
            }
        } else {
            Box(
                modifier = Modifier
                    .size(20.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = number.toString(),
                    style = YuyuType.tag.copy(
                        fontWeight = FontWeight.SemiBold,
                        fontFeatureSettings = "tnum",
                    ),
                    color = colors.ink3,
                )
            }
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .then(bodyLongPressDragModifier)
                .padding(vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = snippet,
                style = YuyuType.facts,
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (meta != null) {
                Text(
                    text = meta,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        if (canReorder) {
            // Reorder-enabled rows keep one clear primary action (Send now) plus a More menu,
            // both with full 48dp x 48dp touch targets while preserving generous text width.
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(0.dp),
            ) {
                if (canSendNow) {
                    val press = rememberAskingPress()
                    val sendNowLabel = YuyuStrings.t("Send now")
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .semantics {
                                role = Role.Button
                                contentDescription = sendNowLabel
                            }
                            .clickable(
                                enabled = !sendingBusy,
                                role = Role.Button,
                                onClickLabel = sendNowLabel,
                            ) { press.run(onSendNow) },
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.primaryBg)
                                .alpha(if (sendingBusy && !press.waits) 0.45f else 1f),
                            contentAlignment = Alignment.Center,
                        ) {
                            AskingIcon(press, icon = YuyuIcon.Send, size = 14.dp, tint = colors.control)
                        }
                    }
                }

                val moreLabel = YuyuStrings.t("More")
                Box {
                    Box(
                        modifier = Modifier
                            .size(48.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .semantics {
                                role = Role.Button
                                contentDescription = moreLabel
                            }
                            .clickable(
                                role = Role.Button,
                                onClickLabel = moreLabel,
                                onClick = onOpenMenu,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(RoundedCornerShape(8.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.More, size = 16.dp, tint = colors.ink2)
                        }
                    }

                    DropdownMenu(
                        expanded = menuExpanded,
                        onDismissRequest = onDismissMenu,
                    ) {
                        QueueReorderMenuItem(
                            label = queueReorderActionLabel(QueueReorderAction.MOVE_UP),
                            icon = YuyuIcon.ArrowUp,
                            enabled = canMoveUp,
                            onClick = { onReorderAction(QueueReorderAction.MOVE_UP) },
                        )
                        QueueReorderMenuItem(
                            label = queueReorderActionLabel(QueueReorderAction.MOVE_DOWN),
                            icon = YuyuIcon.ArrowDown,
                            enabled = canMoveDown,
                            onClick = { onReorderAction(QueueReorderAction.MOVE_DOWN) },
                        )
                        QueueReorderMenuItem(
                            label = queueReorderActionLabel(QueueReorderAction.MOVE_TO_FRONT),
                            icon = YuyuIcon.ChevronUp,
                            enabled = canMoveUp,
                            onClick = { onReorderAction(QueueReorderAction.MOVE_TO_FRONT) },
                        )
                        HorizontalDivider(
                            color = colors.lineSubtle,
                            thickness = 0.5.dp,
                            modifier = Modifier.padding(vertical = 4.dp),
                        )
                        QueueReorderMenuItem(
                            label = YuyuStrings.t("Edit"),
                            icon = YuyuIcon.Edit,
                            enabled = true,
                            onClick = {
                                onDismissMenu()
                                onEdit()
                            },
                        )
                        QueueReorderMenuItem(
                            label = YuyuStrings.t("Remove"),
                            icon = YuyuIcon.Close,
                            enabled = true,
                            destructive = true,
                            onClick = {
                                onDismissMenu()
                                onRemove()
                            },
                        )
                    }
                }
            }
        } else {
            // Legacy hosts and single-item queues keep their original inline controls unchanged.
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (canSendNow) {
                    val press = rememberAskingPress()
                    val sendNowLabel = YuyuStrings.t("Send now")
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.primaryBg)
                            .alpha(if (sendingBusy && !press.waits) 0.45f else 1f)
                            .semantics {
                                role = Role.Button
                                contentDescription = sendNowLabel
                            }
                            .clickable(
                                enabled = !sendingBusy,
                                role = Role.Button,
                                onClickLabel = sendNowLabel,
                            ) { press.run(onSendNow) },
                        contentAlignment = Alignment.Center,
                    ) {
                        AskingIcon(press, icon = YuyuIcon.Send, size = 14.dp, tint = colors.control)
                    }
                }

                val editPress = rememberAskingPress()
                val editLabel = YuyuStrings.t("Edit")
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .semantics {
                            role = Role.Button
                            contentDescription = editLabel
                        }
                        .clickable(
                            role = Role.Button,
                            onClickLabel = editLabel,
                        ) { editPress.run(onEdit) },
                    contentAlignment = Alignment.Center,
                ) {
                    AskingIcon(editPress, icon = YuyuIcon.Edit, size = 14.dp, tint = colors.ink2)
                }

                val removePress = rememberAskingPress()
                val removeLabel = YuyuStrings.t("Remove")
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .semantics {
                            role = Role.Button
                            contentDescription = removeLabel
                        }
                        .clickable(
                            role = Role.Button,
                            onClickLabel = removeLabel,
                        ) { removePress.run(onRemove) },
                    contentAlignment = Alignment.Center,
                ) {
                    AskingIcon(removePress, icon = YuyuIcon.Close, size = 14.dp, tint = colors.ink3)
                }
            }
        }
    }
}

@Composable
private fun QueueReorderMenuItem(
    label: String,
    icon: YuyuIcon,
    enabled: Boolean,
    destructive: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val textColor = when {
        !enabled -> colors.disabled
        destructive -> colors.danger
        else -> colors.ink
    }
    val iconColor = when {
        !enabled -> colors.disabled
        destructive -> colors.danger
        else -> colors.ink2
    }
    DropdownMenuItem(
        enabled = enabled,
        leadingIcon = {
            YuyuIconView(icon = icon, size = 15.dp, tint = iconColor)
        },
        text = {
            Text(
                text = label,
                style = YuyuType.facts,
                color = textColor,
            )
        },
        onClick = onClick,
    )
}
