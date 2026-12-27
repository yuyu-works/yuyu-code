package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.kit.model.workflowStep
import com.anzhiyu.yuyucode.kit.model.workflowSuggestionCardId
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import kotlinx.coroutines.launch
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import coil.size.Scale
import com.anzhiyu.yuyucode.android.ui.common.deliverableFileDisplayName
import com.anzhiyu.yuyucode.android.ui.common.filesText
import com.anzhiyu.yuyucode.android.ui.common.openDeliverableFile
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.SessionUiState
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuBrandIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.InlineMdNode
import com.anzhiyu.yuyucode.android.ui.common.appendLinkText
import com.anzhiyu.yuyucode.android.ui.common.artifactIconContent
import com.anzhiyu.yuyucode.android.ui.common.artifactTitlesFor
import com.anzhiyu.yuyucode.android.ui.common.parsePlainTextLinks
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ShellCommandAction
import com.anzhiyu.yuyucode.android.ui.common.SiteIconBadge
import com.anzhiyu.yuyucode.android.ui.common.SiteIconRegistry
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.genui.GenUiActionRow
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketIconTile
import com.anzhiyu.yuyucode.android.ui.marketplace.rememberPublishingAccount
import com.anzhiyu.yuyucode.android.ui.bots.botWorkPermission
import com.anzhiyu.yuyucode.android.ui.requests.CompactDiffPreview
import com.anzhiyu.yuyucode.android.ui.requests.LocalAnswerSent
import com.anzhiyu.yuyucode.android.ui.requests.LocalGivenAnswers
import com.anzhiyu.yuyucode.android.ui.requests.heading
import com.anzhiyu.yuyucode.android.ui.requests.visibleName
import com.anzhiyu.yuyucode.android.ui.requests.serverLabel
import com.anzhiyu.yuyucode.android.ui.requests.previewRows
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.toolKindIcon
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.issue
import com.anzhiyu.yuyucode.kit.client.pluginLinkCard
import com.anzhiyu.yuyucode.kit.client.publishTaskWorkflow
import com.anzhiyu.yuyucode.kit.client.saveTaskWorkflow
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.client.undeleteArtifact
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentEntry
import com.anzhiyu.yuyucode.kit.model.ArtifactEntry
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.ArtifactSummary
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotPrompt
import com.anzhiyu.yuyucode.kit.model.CompactionEntry
import com.anzhiyu.yuyucode.kit.model.ContentDigest
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.ControlAskEntry
import com.anzhiyu.yuyucode.kit.model.ControlNoteEntry
import com.anzhiyu.yuyucode.kit.model.ControlSurface
import com.anzhiyu.yuyucode.kit.model.DeviceAccessEntry
import com.anzhiyu.yuyucode.kit.model.FromDevice
import com.anzhiyu.yuyucode.kit.model.FromSession
import com.anzhiyu.yuyucode.kit.model.GitEntry
import com.anzhiyu.yuyucode.kit.model.GitHubIssue
import com.anzhiyu.yuyucode.kit.model.GitHubReference
import com.anzhiyu.yuyucode.kit.model.HostRequestEntry
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_BOT_MCP_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_SESSION_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.IssueLookup
import com.anzhiyu.yuyucode.kit.model.LocalFileLink
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.MemoryWriteEntry
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.OutlineEntry
import com.anzhiyu.yuyucode.kit.model.PermissionResult
import com.anzhiyu.yuyucode.kit.model.PluginDenialEntry
import com.anzhiyu.yuyucode.kit.model.PluginLinkCard
import com.anzhiyu.yuyucode.kit.model.PluginLinkDecl
import com.anzhiyu.yuyucode.kit.model.PluginLinkResult
import com.anzhiyu.yuyucode.kit.model.PluginRefSource
import com.anzhiyu.yuyucode.kit.model.PluginToolName
import com.anzhiyu.yuyucode.kit.model.ProblemReportEntry
import com.anzhiyu.yuyucode.kit.model.ProjectHooksEntry
import com.anzhiyu.yuyucode.kit.model.ProjectMcpEntry
import com.anzhiyu.yuyucode.kit.model.PullRequest
import com.anzhiyu.yuyucode.kit.model.QuestionEnd
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.SettingsChangeEntry
import com.anzhiyu.yuyucode.kit.model.SshAccessOutcome
import com.anzhiyu.yuyucode.kit.model.SshExecOutcome
import com.anzhiyu.yuyucode.kit.model.SshExecPhase
import com.anzhiyu.yuyucode.kit.model.StopReason
import com.anzhiyu.yuyucode.kit.model.SubagentEntry
import com.anzhiyu.yuyucode.kit.model.SurfaceAccessEntry
import com.anzhiyu.yuyucode.kit.model.TakeoverEntry
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.ThoughtEntry
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.TurnEndEntry
import com.anzhiyu.yuyucode.kit.model.TurnRunState
import com.anzhiyu.yuyucode.kit.model.TurnSettlement
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.UserEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.parseGenUiActionNotice
import com.anzhiyu.yuyucode.kit.model.plainText
import com.anzhiyu.yuyucode.kit.model.splitSessionMentionsPrompt
import com.anzhiyu.yuyucode.kit.model.unwrapFencedOutput
import com.anzhiyu.yuyucode.kit.model.visibleUserText
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.shownDescription
import com.anzhiyu.yuyucode.kit.yuyu.shownName
import com.anzhiyu.yuyucode.kit.yuyu.shownTitle
import java.util.Locale

// ============================================================================
// 对话流分组模型与全部条目渲染组件
// 1:1 复刻 iOS WorkViews.swift / ThreadMarks.swift / ToolNames.swift / SessionScreen.swift
// ============================================================================

/** 对话流中的渲染单元（支持将连续的思考与工具调用合并为可折叠工作组）。 */
@Immutable
internal sealed interface SessionTimelineItem {
    val stableKey: String
    val contentType: String

    @Immutable
    data class WorkGroup(
        val id: String,
        val steps: List<ThreadEntry>,
    ) : SessionTimelineItem {
        override val stableKey: String get() = "work:$id"
        override val contentType: String get() = "work_group"
    }

    @Immutable
    data class Entry(
        val entry: ThreadEntry,
    ) : SessionTimelineItem {
        override val stableKey: String get() = "entry:${entry.id}"
        override val contentType: String get() = entry::class.simpleName ?: "entry"
    }

    @Immutable
    data class WorkflowCard(
        val suggestion: WorkflowSuggestion,
    ) : SessionTimelineItem {
        override val stableKey: String get() = "workflow:${suggestion.id}"
        override val contentType: String get() = "workflow_suggestion"
    }

    /** Per-turn file changes summary card rendered once the turn settles. */
    @Immutable
    data class Changes(
        val id: String,
        val files: List<TurnFileChange>,
    ) : SessionTimelineItem {
        override val stableKey: String get() = "changes:$id"
        override val contentType: String get() = "turn_changes"
    }

    /** 整轮回复结束后的极简唯一底栏（1:1 对齐 iOS TurnFooter：用时 + 轻量复制/更多图标，绝不每条消息重复堆按钮）。 */
    @Immutable
    data class TurnFooter(
        val id: String,
        val reply: AgentEntry,
        val durationMs: Double,
        val stopReason: StopReason,
    ) : SessionTimelineItem {
        override val stableKey: String get() = "turn_footer:$id"
        override val contentType: String get() = "turn_footer"
    }
}

/**
 * 增量时间线分组结果，同时产出渲染时间线项目和本地兜底大纲，避免流式期间反复全表扫描。
 */
@Immutable
internal data class TimelineGroupResult(
    val items: List<SessionTimelineItem>,
    val localOutline: List<OutlineEntry>,
)

/**
 * 将原始 `ThreadEntry` 列表分组为时间线项目（1:1 对齐 iOS `ConversationItems.swift`）：
 * - 连续的 `Thought`、普通工具调用、以及项目级记忆写入合并为一个连贯的 `WorkGroup`；
 * - 遇到不会在对话流绘制的条目（如已聚合到顶栏的 `Plan`、审批回执 `User(approval=true)`、空内容 `Agent`）时直接跳过，绝不截断前后连续的工作组；
 * - 带有待审批权限、已回答审批结果、多步提问、Plan 审批或 Elicitation 的 `Tool` 单独展示为交互卡片；
 * - 同一轮对话若出现多个 `TurnEnd`，累加耗时并仅保留末尾唯一的 `TurnFooter`；
 * - Keep proposals and their results next to the tool that created them.
 */
internal fun groupSessionTimeline(
    entries: List<ThreadEntry>,
    suggestions: List<WorkflowSuggestion>,
    lastTurnRunState: TurnRunState = TurnRunState.IDLE,
): List<SessionTimelineItem> {
    val result = ArrayList<SessionTimelineItem>(entries.size + suggestions.size)
    var segStart = 0
    while (segStart < entries.size) {
        var segEnd = segStart + 1
        while (segEnd < entries.size && !isTurnBoundaryUser(entries[segEnd])) {
            segEnd++
        }
        val runState = if (segEnd == entries.size) lastTurnRunState else TurnRunState.IDLE
        groupTimelineRange(entries, start = segStart, end = segEnd, runState = runState, into = result)
        segStart = segEnd
    }
    return placeWorkflowCards(result, suggestions)
}

private fun placeWorkflowCards(
    entries: List<SessionTimelineItem>,
    suggestions: List<WorkflowSuggestion>,
): List<SessionTimelineItem> {
    if (suggestions.isEmpty()) return entries
    val pending = suggestions.associateByTo(linkedMapOf()) { it.id }
    return buildList {
        fun insertAfter(entry: ThreadEntry) {
            val id = (entry as? ThreadEntry.Tool)?.entry?.workflowSuggestionCardId() ?: return
            pending.remove(id)?.let { add(SessionTimelineItem.WorkflowCard(it)) }
        }
        for (item in entries) {
            add(item)
            when (item) {
                is SessionTimelineItem.Entry -> insertAfter(item.entry)
                is SessionTimelineItem.WorkGroup -> item.steps.forEach(::insertAfter)
                else -> Unit
            }
        }
        for (suggestion in pending.values) add(SessionTimelineItem.WorkflowCard(suggestion))
    }
}

/**
 * 按用户轮次边界缓存已完结前缀的增量时间线分组器。
 * 每一条非审批回执的 [ThreadEntry.User] 都会冲刷前序工作组并重置回合回复/耗时归属，
 * 因此流式吐字期间前面已完成的轮次可直接按条目引用复用，仅重算尾部变动轮次。
 */
internal class IncrementalTimelineGrouper {
    private data class TurnSlice(
        val entryStart: Int,
        val entryEnd: Int,
        val runState: TurnRunState,
        val items: List<SessionTimelineItem>,
        val outlines: List<OutlineEntry>,
    )

    private var lastEntries: List<ThreadEntry> = emptyList()
    private var lastEntryItems: List<SessionTimelineItem> = emptyList()
    private var lastSuggestions: List<WorkflowSuggestion> = emptyList()
    private var lastRunState: TurnRunState = TurnRunState.IDLE
    private var lastResult: TimelineGroupResult = TimelineGroupResult(emptyList(), emptyList())
    private var slices: List<TurnSlice> = emptyList()

    /** 最近一次 [group] 调用实际重新扫描分组的条目数量（用于单测验证增量复用）。 */
    internal var lastRecomputedEntries: Int = 0
        private set

    fun group(
        entries: List<ThreadEntry>,
        suggestions: List<WorkflowSuggestion>,
        lastTurnRunState: TurnRunState = TurnRunState.IDLE,
    ): TimelineGroupResult {
        if (entries === lastEntries && lastTurnRunState == lastRunState) {
            lastRecomputedEntries = 0
            if (suggestions == lastSuggestions) return lastResult
            val combined = appendSuggestions(lastEntryItems, suggestions)
            val updated = TimelineGroupResult(combined, lastResult.localOutline)
            lastSuggestions = suggestions
            lastResult = updated
            return updated
        }

        if (entries.isEmpty()) {
            lastEntries = entries
            lastEntryItems = emptyList()
            lastSuggestions = suggestions
            lastRunState = lastTurnRunState
            slices = emptyList()
            lastRecomputedEntries = 0
            val combined = appendSuggestions(emptyList(), suggestions)
            val updated = TimelineGroupResult(combined, emptyList())
            lastResult = updated
            return updated
        }

        var reusedEnd = 0
        val nextSlices = ArrayList<TurnSlice>(slices.size + 2)
        val nextEntryItems = ArrayList<SessionTimelineItem>(entries.size)
        val nextOutlines = ArrayList<OutlineEntry>()

        for (slice in slices) {
            if (slice.entryEnd > entries.size) break
            // 仅当该段末尾正好到达列表结尾，或紧接着一条轮次边界 User 时，段边界才不受尾部追加影响
            if (slice.entryEnd < entries.size && !isTurnBoundaryUser(entries[slice.entryEnd])) break
            val expectedRunState = if (slice.entryEnd == entries.size) lastTurnRunState else TurnRunState.IDLE
            if (slice.runState != expectedRunState) break
            var same = true
            var idx = slice.entryStart
            while (idx < slice.entryEnd) {
                if (entries[idx] !== lastEntries[idx]) {
                    same = false
                    break
                }
                idx++
            }
            if (!same) break
            nextSlices.add(slice)
            nextEntryItems.addAll(slice.items)
            nextOutlines.addAll(slice.outlines)
            reusedEnd = slice.entryEnd
        }

        lastRecomputedEntries = entries.size - reusedEnd
        var segStart = reusedEnd
        while (segStart < entries.size) {
            var segEnd = segStart + 1
            while (segEnd < entries.size && !isTurnBoundaryUser(entries[segEnd])) {
                segEnd++
            }
            val segRunState = if (segEnd == entries.size) lastTurnRunState else TurnRunState.IDLE
            val sliceItems = ArrayList<SessionTimelineItem>(segEnd - segStart)
            groupTimelineRange(entries, start = segStart, end = segEnd, runState = segRunState, into = sliceItems)
            val sliceOutlines = extractOutlines(entries, start = segStart, end = segEnd)
            val slice = TurnSlice(
                entryStart = segStart,
                entryEnd = segEnd,
                runState = segRunState,
                items = sliceItems,
                outlines = sliceOutlines,
            )
            nextSlices.add(slice)
            nextEntryItems.addAll(sliceItems)
            nextOutlines.addAll(sliceOutlines)
            segStart = segEnd
        }

        val combined = appendSuggestions(nextEntryItems, suggestions)
        val updated = TimelineGroupResult(combined, nextOutlines)
        lastEntries = entries
        lastEntryItems = nextEntryItems
        lastSuggestions = suggestions
        lastRunState = lastTurnRunState
        slices = nextSlices
        lastResult = updated
        return updated
    }

    private fun appendSuggestions(
        entryItems: List<SessionTimelineItem>,
        suggestions: List<WorkflowSuggestion>,
    ): List<SessionTimelineItem> {
        return placeWorkflowCards(entryItems, suggestions)
    }

    private fun extractOutlines(
        entries: List<ThreadEntry>,
        start: Int,
        end: Int,
    ): List<OutlineEntry> {
        var out: ArrayList<OutlineEntry>? = null
        for (idx in start until end) {
            val e = entries[idx] as? ThreadEntry.User ?: continue
            if (e.entry.approval == true || e.entry.kettuEvent?.isKettuDivider == true) continue
            val rawText = visibleUserText(e.entry.content.plainText().trim())
            val notice = parseGenUiActionNotice(rawText)
            val txt = if (notice != null) {
                "${notice.title} · ${notice.summary}"
            } else {
                rawText.replace("\n", " ")
            }
            if (txt.isNotEmpty()) {
                val list = out ?: ArrayList<OutlineEntry>(1).also { out = it }
                list.add(OutlineEntry(pos = idx, entryId = e.id, text = txt, title = null, body = rawText, at = e.entry.at))
            }
        }
        return out ?: emptyList()
    }
}

private fun isTurnBoundaryUser(entry: ThreadEntry): Boolean =
    entry is ThreadEntry.User && entry.entry.approval != true

private fun groupTimelineRange(
    entries: List<ThreadEntry>,
    start: Int,
    end: Int,
    runState: TurnRunState,
    into: MutableList<SessionTimelineItem>,
) {
    val turnSlice = entries.subList(start, end)
    val allowsClosing = TurnSettlement.allowsClosingItems(turnSlice, runState)
    val buffer = ArrayList<ThreadEntry>()
    val turnTools = ArrayList<ToolEntry>()
    var lastTurnAgentReply: AgentEntry? = null
    var accumulatedDurationMs = 0.0
    var lastTurnEndEntry: ThreadEntry.TurnEnd? = null
    val turnStartIndex = into.size

    fun flushWork() {
        if (buffer.isEmpty()) return
        val firstId = buffer.first().id
        into.add(SessionTimelineItem.WorkGroup(id = firstId, steps = buffer.toList()))
        buffer.clear()
    }

    for (idx in start until end) {
        val entry = entries[idx]
        if (entry is ThreadEntry.Tool) {
            turnTools.add(entry.entry)
        }
        if (isCollapsibleWorkStep(entry)) {
            buffer.add(entry)
            continue
        }
        // 不在对话流中绘制的隐藏条目绝不打断前后连续的工作组（对齐 iOS case .plan: continue）
        if (isSilentTimelineEntry(entry)) {
            continue
        }

        flushWork()
        when (entry) {
            is ThreadEntry.User -> {
                lastTurnAgentReply = null
                into.add(SessionTimelineItem.Entry(entry))
            }
            is ThreadEntry.Agent -> {
                if (!entry.entry.streaming && entry.entry.markdown.isNotBlank()) {
                    lastTurnAgentReply = entry.entry
                }
                into.add(SessionTimelineItem.Entry(entry))
            }
            is ThreadEntry.Compaction -> {
                // 连续压缩分割线只保留最新一条
                val lastEntry = (into.lastOrNull() as? SessionTimelineItem.Entry)?.entry
                if (lastEntry is ThreadEntry.Compaction) {
                    into.removeAt(into.lastIndex)
                }
                into.add(SessionTimelineItem.Entry(entry))
            }
            is ThreadEntry.TurnEnd -> {
                // Defer closing items until TurnSettlement.allowsClosingItems is true,
                // merging duration across any multiple TurnEnds in the same user turn.
                accumulatedDurationMs += entry.entry.durationMs
                lastTurnEndEntry = entry
            }
            else -> into.add(SessionTimelineItem.Entry(entry))
        }
    }
    flushWork()

    val settledEnd = lastTurnEndEntry
    if (allowsClosing && settledEnd != null) {
        val fileChanges = collectTurnFileChanges(turnTools)
        if (fileChanges.isNotEmpty()) {
            // Insert ChangesCard before any trailing Git row in this turn (matching iOS ConversationItems).
            var insertAt = into.size
            while (insertAt > turnStartIndex) {
                val prev = (into[insertAt - 1] as? SessionTimelineItem.Entry)?.entry
                if (prev is ThreadEntry.Git) {
                    insertAt -= 1
                } else {
                    break
                }
            }
            into.add(
                insertAt,
                SessionTimelineItem.Changes(
                    id = settledEnd.id,
                    files = fileChanges,
                ),
            )
        }
        val reply = lastTurnAgentReply
        if (reply != null) {
            into.add(
                SessionTimelineItem.TurnFooter(
                    id = settledEnd.id,
                    reply = reply,
                    durationMs = accumulatedDurationMs,
                    stopReason = settledEnd.entry.stopReason,
                ),
            )
        } else {
            into.add(SessionTimelineItem.Entry(settledEnd))
        }
    }
}

/** 不会在对话流渲染的隐形条目：跳过且不截断连续工作组。 */
private fun isSilentTimelineEntry(entry: ThreadEntry): Boolean = when (entry) {
    is ThreadEntry.Plan -> true
    is ThreadEntry.User -> entry.entry.approval == true
    is ThreadEntry.Agent -> !entry.entry.streaming &&
        entry.entry.markdown.isBlank() &&
        entry.entry.attachments.isEmpty()
    is ThreadEntry.FileAccess -> entry.entry.isFallbackSource &&
        (entry.entry.dismissed == true || entry.entry.outcome != null)
    else -> false
}

private fun isCollapsibleWorkStep(entry: ThreadEntry): Boolean = when (entry) {
    is ThreadEntry.Thought -> true
    is ThreadEntry.Tool -> {
        val t = entry.entry
        val isInteractiveRequest = t.permission != null ||
            t.permissionResult is PermissionResult.Answered ||
            t.elicitation != null ||
            !t.question.isNullOrBlank() ||
            t.unansweredEnd != null ||
            t.planVersion != null
        !isInteractiveRequest
    }
    is ThreadEntry.Memory -> entry.entry.status == MemoryWriteEntry.Status.WRITTEN ||
        entry.entry.status == MemoryWriteEntry.Status.UNDONE
    else -> false
}

private val HAND_OUTS = setOf("handoff_to_bot", "start_session")

/**
 * Leaves out the calls that hand a job out while they run, and once their turn shows a receipt, as the
 * desktop does. A call that failed, came to no receipt or asked first keeps its row.
 */
internal fun withoutHandOuts(entries: List<ThreadEntry>): List<ThreadEntry> {
    val kept = ArrayList<ThreadEntry>(entries.size)
    var receipt = false
    for (entry in entries.asReversed()) {
        when (entry) {
            is ThreadEntry.User -> if (isTurnBoundaryUser(entry) && entry.entry.steered != true) receipt = false
            is ThreadEntry.TurnEnd -> receipt = false
            is ThreadEntry.BotHandoff, is ThreadEntry.BotReceipt -> receipt = true
            is ThreadEntry.Tool -> {
                // A bare name is Kettu's too, as some agents write it.
                val calls = McpCall.of(entry.entry.title)
                val call = calls?.singleOrNull()
                val handsOut = if (calls == null) {
                    entry.entry.title.trim() in HAND_OUTS
                } else {
                    call != null && call.server == McpCall.KETTU && call.direct && call.tool in HAND_OUTS
                }
                val status = entry.entry.status
                val running = status == ToolEntry.Status.PENDING || status == ToolEntry.Status.IN_PROGRESS
                if (handsOut && isCollapsibleWorkStep(entry) &&
                    (running || (receipt && status == ToolEntry.Status.COMPLETED))
                ) {
                    continue
                }
            }
            else -> Unit
        }
        kept.add(entry)
    }
    if (kept.size == entries.size) return entries
    kept.reverse()
    return kept
}

// ============================================================================
// 1. 工作时间线折叠组（1:1 复刻 iOS WorkViews.swift：单步直出 + 多步折叠语义汇总 + 轨道圆点展开）
// ============================================================================

@Composable
internal fun WorkGroupRow(
    group: SessionTimelineItem.WorkGroup,
    sessionId: String,
    projectFolder: String,
    host: HostModel,
    expandedTools: Map<String, ToolEntry>,
    loadingToolIds: Set<String>,
    onFetchFullTool: (String) -> Unit,
    onOpenFile: (String, Int?) -> Unit,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    onUndoMemory: (String) -> Unit,
    onOpenBotMemory: ((MemoryWriteEntry) -> Unit)? = null,
    toolStartMillis: (String) -> Long? = { null },
    toolDurationMillis: (String) -> Long? = { null },
    disclosures: ComposeSessionDisclosures = remember { ComposeSessionDisclosures() },
    projectRoots: List<String> = emptyList(),
    activeSpinnerStepId: String? = null,
) {
    // 单步直出：对齐 iOS WorkLine，只有 1 步时不包外层“1 次工具调用”套娃壳，直接渲染干净单行
    if (group.steps.size == 1) {
        val placement = resolveWorkGroupSpinnerPlacement(
            steps = group.steps,
            activeSpinnerStepId = activeSpinnerStepId,
            expanded = true,
        )
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 2.dp),
        ) {
            WorkStepItemRow(
                step = group.steps.first(),
                lone = true,
                first = true,
                last = true,
                showSpinner = placement.activeStepIndex == 0,
                sessionId = sessionId,
                projectFolder = projectFolder,
                host = host,
                expandedTools = expandedTools,
                loadingToolIds = loadingToolIds,
                onFetchFullTool = onFetchFullTool,
                onOpenFile = onOpenFile,
                onOpenImage = onOpenImage,
                onUndoMemory = onUndoMemory,
                onOpenBotMemory = onOpenBotMemory,
                toolStartMillis = toolStartMillis,
                toolDurationMillis = toolDurationMillis,
                disclosures = disclosures,
                projectRoots = projectRoots,
            )
        }
        return
    }

    val colors = Palette.colors
    val langVersion = LocalLanguageVersion.current
    // Per-ID instant disclosure store: toggling this group only recomposes this row, never siblings.
    val expanded = disclosures.isWorkGroupExpanded(group.id, defaultExpanded = false)
    val spinnerPlacement = resolveWorkGroupSpinnerPlacement(
        steps = group.steps,
        activeSpinnerStepId = activeSpinnerStepId,
        expanded = expanded,
    )

    val liveTool = remember(group.steps) {
        group.steps
            .mapNotNull { (it as? ThreadEntry.Tool)?.entry }
            .lastOrNull { it.status == ToolEntry.Status.IN_PROGRESS || it.status == ToolEntry.Status.PENDING }
    }
    val activeStep = remember(group.steps) {
        group.steps.any { step ->
            when (step) {
                is ThreadEntry.Thought -> step.entry.streaming
                is ThreadEntry.Tool -> step.entry.status == ToolEntry.Status.IN_PROGRESS ||
                    step.entry.status == ToolEntry.Status.PENDING
                else -> false
            }
        }
    }
    val liveTailPreview = remember(liveTool?.content) {
        liveTool?.let { extractToolOutputTailPreview(it.content, maxLines = 2) }.orEmpty()
    }
    val liveElapsedText = rememberLiveToolDurationText(
        entryId = liveTool?.id,
        isRunning = liveTool != null,
        observedStartMs = liveTool?.let { toolStartMillis(it.id) },
        observedDurationMs = null,
    )
    val summary = remember(group.steps, langVersion) { buildWorkGroupSummary(group.steps) }
    val stackedIcons = remember(group.steps) {
        val icons = ArrayList<YuyuIcon>()
        for (step in group.steps) {
            val ic = when (step) {
                is ThreadEntry.Tool -> toolKindIcon(step.entry.toolKind)
                is ThreadEntry.Thought -> YuyuIcon.Brain
                is ThreadEntry.Memory -> YuyuIcon.Brain
                else -> null
            }
            if (ic != null && ic !in icons) {
                icons.add(ic)
                if (icons.size >= 3) break
            }
        }
        icons.ifEmpty { listOf(YuyuIcon.Brain) }
    }
    val totalDurationText = remember(group.steps, activeStep) {
        if (activeStep) {
            null
        } else {
            val ms = group.steps.sumOf { step ->
                when (step) {
                    is ThreadEntry.Thought -> step.entry.durationMs ?: 0.0
                    else -> 0.0
                }
            }
            if (ms >= 1000.0) formatShortDuration(ms) else null
        }
    }
    val headerDurationText = liveElapsedText ?: totalDurationText

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 2.dp),
    ) {
        // 多步折叠摘要行：旋转箭头 + 叠层微缩工具磁贴 + 语义化中英摘要 + 右侧等宽耗时
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 34.dp)
                .clip(RoundedCornerShape(10.dp))
                .clickable { disclosures.toggleWorkGroup(group.id, defaultExpanded = false) }
                .padding(vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier.width(14.dp),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                    size = 13.dp,
                    tint = if (expanded) colors.threadMuted else colors.threadFaint,
                )
            }

            if (spinnerPlacement.showHeaderSpinner) {
                DotMatrix(size = 14.dp, color = colors.fox, animated = true)
            } else {
                // 叠层微缩工具圆角磁贴（22dp，对齐 iOS ToolStack）
                Box(
                    modifier = Modifier.width((22 + (stackedIcons.size - 1) * 15).dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    stackedIcons.forEachIndexed { idx, ic ->
                        WorkMiniTile(
                            icon = ic,
                            failed = summary.failedCount > 0 && idx == 0,
                            flat = false,
                            modifier = Modifier.offset(x = (idx * 15).dp),
                        )
                    }
                }
            }

            Text(
                text = buildAnnotatedString {
                    if (summary.primaryText.isNotEmpty()) {
                        withStyle(SpanStyle(color = if (activeStep) colors.threadInk else colors.threadText)) {
                            append(summary.primaryText)
                        }
                    }
                    if (summary.failedCount > 0) {
                        if (summary.primaryText.isNotEmpty()) {
                            withStyle(SpanStyle(color = colors.threadText)) {
                                append(if (YuyuStrings.isChinese()) "，" else ", ")
                            }
                        }
                        withStyle(SpanStyle(color = colors.dangerStrong)) {
                            append(YuyuStrings.tf("%lld failed", summary.failedCount))
                        }
                    }
                },
                style = YuyuType.facts.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Normal),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )

            if (headerDurationText != null) {
                Text(
                    text = headerDurationText,
                    style = YuyuType.tag.copy(fontSize = 12.5.sp),
                    color = colors.threadFaint,
                    maxLines = 1,
                )
            }
        }

        // 多步工作组折叠态若有正在输出的工具调用，紧贴呈现最新 1-2 行非空尾行预览
        if (!expanded && liveTailPreview.isNotEmpty()) {
            RunningToolTailPreviewBlock(
                lines = liveTailPreview,
                onClick = { disclosures.setWorkGroupExpanded(group.id, true) },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 22.dp, bottom = 4.dp),
            )
        }

        // Instant per-ID disclosure without AnimatedVisibility to prevent scroll jitter & relayout thrash.
        if (expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 1.dp, bottom = 3.dp),
            ) {
                group.steps.forEachIndexed { index, step ->
                    WorkStepItemRow(
                        step = step,
                        lone = false,
                        first = index == 0,
                        last = index == group.steps.lastIndex,
                        showSpinner = index == spinnerPlacement.activeStepIndex,
                        sessionId = sessionId,
                        projectFolder = projectFolder,
                        host = host,
                        expandedTools = expandedTools,
                        loadingToolIds = loadingToolIds,
                        onFetchFullTool = onFetchFullTool,
                        onOpenFile = onOpenFile,
                        onOpenImage = onOpenImage,
                        onUndoMemory = onUndoMemory,
                        onOpenBotMemory = onOpenBotMemory,
                        toolStartMillis = toolStartMillis,
                        toolDurationMillis = toolDurationMillis,
                        disclosures = disclosures,
                        projectRoots = projectRoots,
                    )
                }
            }
        }
    }
}

/** 22dp 圆角微缩工具图标磁贴（1:1 对齐 iOS ToolTile）。 */
@Composable
private fun WorkMiniTile(
    icon: YuyuIcon,
    failed: Boolean = false,
    flat: Boolean = false,
    siteUrl: String? = null,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(7.dp)
    Box(
        modifier = modifier
            .size(22.dp)
            .then(if (flat) Modifier else Modifier.shadow(1.dp, shape))
            .clip(shape)
            .background(if (flat) colors.subtle else colors.card)
            .then(if (flat) Modifier else Modifier.border(0.5.dp, colors.line, shape)),
        contentAlignment = Alignment.Center,
    ) {
        if (!failed && !siteUrl.isNullOrBlank()) {
            SiteIconBadge(
                url = siteUrl,
                size = 13.dp,
                cornerRadius = 3.dp,
                fallbackIcon = icon,
                fallbackTint = colors.iconInk,
            )
        } else {
            YuyuIconView(
                icon = icon,
                size = 12.dp,
                tint = if (failed) colors.dangerStrong else colors.iconInk,
            )
        }
    }
}

/**
 * 轨道或独立单行包装器：在多步模式下直接通过 `drawBehind` 绘制左侧 14dp 浅蓝轨道线与 y=17dp 状态圆点，
 * 避免使用 `IntrinsicSize.Min` 破坏内部 `AnimatedVisibility` 高度展开动画及引发潜在子组合崩溃。
 */
@Composable
private fun WorkStepItemRow(
    step: ThreadEntry,
    lone: Boolean,
    first: Boolean,
    last: Boolean,
    showSpinner: Boolean,
    sessionId: String,
    projectFolder: String,
    host: HostModel,
    expandedTools: Map<String, ToolEntry>,
    loadingToolIds: Set<String>,
    onFetchFullTool: (String) -> Unit,
    onOpenFile: (String, Int?) -> Unit,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    onUndoMemory: (String) -> Unit,
    onOpenBotMemory: ((MemoryWriteEntry) -> Unit)? = null,
    toolStartMillis: (String) -> Long? = { null },
    toolDurationMillis: (String) -> Long? = { null },
    disclosures: ComposeSessionDisclosures = remember { ComposeSessionDisclosures() },
    projectRoots: List<String> = emptyList(),
) {
    val colors = Palette.colors
    val active = when (step) {
        is ThreadEntry.Thought -> step.entry.streaming
        is ThreadEntry.Tool -> step.entry.status == ToolEntry.Status.IN_PROGRESS ||
            step.entry.status == ToolEntry.Status.PENDING
        else -> false
    }
    val failed = (step as? ThreadEntry.Tool)?.entry?.status == ToolEntry.Status.FAILED
    val trackColor = colors.threadRail.copy(alpha = 0.55f)
    val dotColor = when {
        active -> colors.control
        failed -> colors.dangerStrong
        else -> colors.threadRail
    }
    val activeHaloColor = colors.controlTint

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (lone) {
                    Modifier
                } else {
                    Modifier
                        .drawBehind {
                            val centerX = 7.dp.toPx()
                            val dotCenterY = 17.dp.toPx()
                            val strokePx = 1.5.dp.toPx()
                            val topStopY = 11.dp.toPx()
                            val bottomStartY = 23.dp.toPx()
                            // 上段轨道（首步不画）
                            if (!first) {
                                drawLine(
                                    color = trackColor,
                                    start = Offset(centerX, 0f),
                                    end = Offset(centerX, topStopY),
                                    strokeWidth = strokePx,
                                )
                            }
                            // 下段轨道（末步不画）
                            if (!last && size.height > bottomStartY) {
                                drawLine(
                                    color = trackColor,
                                    start = Offset(centerX, bottomStartY),
                                    end = Offset(centerX, size.height),
                                    strokeWidth = strokePx,
                                )
                            }
                            // 运行中柔和外晕 + 状态圆点（居中对齐首行 34dp 的 y=17dp）
                            if (active) {
                                drawCircle(
                                    color = activeHaloColor,
                                    radius = 6.dp.toPx(),
                                    center = Offset(centerX, dotCenterY),
                                )
                            }
                            drawCircle(
                                color = dotColor,
                                radius = 3.5.dp.toPx(),
                                center = Offset(centerX, dotCenterY),
                            )
                        }
                        .padding(start = 22.dp)
                },
            ),
    ) {
        when (step) {
            is ThreadEntry.Thought -> ThoughtStepItem(
                thought = step.entry,
                lone = lone,
                showSpinner = showSpinner,
                disclosures = disclosures,
            )
            is ThreadEntry.Tool -> {
                val resolvedTool = if (step.entry.isDigested) {
                    expandedTools[step.entry.id] ?: step.entry
                } else {
                    step.entry
                }
                ToolCallCard(
                    tool = resolvedTool,
                    lone = lone,
                    showSpinner = showSpinner,
                    sessionId = sessionId,
                    projectFolder = projectFolder,
                    host = host,
                    loadingFull = step.entry.id in loadingToolIds,
                    onFetchFull = { onFetchFullTool(step.entry.id) },
                    onOpenFile = onOpenFile,
                    onOpenImage = onOpenImage,
                    observedStartMs = toolStartMillis(step.entry.id),
                    observedDurationMs = toolDurationMillis(step.entry.id),
                    disclosures = disclosures,
                    projectRoots = projectRoots,
                )
            }
            is ThreadEntry.Memory -> MemoryWorkStepItem(
                entry = step.entry,
                lone = lone,
                onUndo = { onUndoMemory(step.entry.id) },
                onOpenBotMemory = if (step.entry.layer == MemoryWriteEntry.Layer.BOT && onOpenBotMemory != null) {
                    { onOpenBotMemory(step.entry) }
                } else {
                    null
                },
            )
            else -> Unit
        }
    }
}

@Composable
private fun ThoughtStepItem(
    thought: ThoughtEntry,
    lone: Boolean = false,
    showSpinner: Boolean = false,
    disclosures: ComposeSessionDisclosures = remember { ComposeSessionDisclosures() },
) {
    val colors = Palette.colors
    val showFull = disclosures.isEntryExpanded(thought.id, defaultExpanded = thought.streaming)
    val hasBody = thought.markdown.isNotBlank()
    val duration = thought.durationMs?.takeIf { it >= 1000.0 }?.let { formatShortDuration(it) }
    val firstLine = remember(thought.markdown) { extractThoughtHeading(thought.markdown) }
    val cardShape = RoundedCornerShape(14.dp)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = if (showFull) 3.dp else 0.dp)
            .clip(cardShape)
            .then(
                if (showFull) {
                    Modifier
                        .background(colors.card)
                        .border(0.5.dp, colors.line, cardShape)
                } else {
                    Modifier
                },
            ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 34.dp)
                .clickable(enabled = hasBody) {
                    disclosures.toggleEntry(thought.id, defaultExpanded = thought.streaming)
                }
                .padding(horizontal = if (showFull) 10.dp else 0.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (lone) {
                Box(modifier = Modifier.width(14.dp), contentAlignment = Alignment.Center) {
                    if (hasBody) {
                        YuyuIconView(
                            icon = if (showFull) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                            size = 13.dp,
                            tint = colors.threadFaint,
                        )
                    }
                }
            }
            if (showSpinner) {
                DotMatrix(size = 13.dp, color = colors.fox, animated = true)
            } else {
                WorkMiniTile(icon = YuyuIcon.Brain, flat = showFull)
            }
            Text(
                text = if (thought.streaming) YuyuStrings.t("Thinking…") else YuyuStrings.t("Thought"),
                style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                color = if (thought.streaming) colors.threadMuted else colors.threadInk,
                maxLines = 1,
            )
            if (firstLine.isNotEmpty() && !showFull) {
                Text(
                    text = firstLine,
                    style = YuyuType.facts.copy(fontSize = 13.5.sp),
                    color = colors.threadMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            } else {
                Spacer(Modifier.weight(1f))
            }
            if (duration != null && !thought.streaming) {
                Text(
                    text = duration,
                    style = YuyuType.tag.copy(fontSize = 12.sp),
                    color = colors.threadFaint,
                    maxLines = 1,
                )
            }
            if (showFull) {
                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 13.dp, tint = colors.threadFaint)
            }
        }
        if (showFull && hasBody) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                YuyuMarkdown(
                    markdown = thought.markdown,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/** 订阅运行中工具调用的 1 秒粒度实时耗时文本；工具结束后返回客户端观测到的最终耗时（若有）。 */
@Composable
private fun rememberLiveToolDurationText(
    entryId: String?,
    isRunning: Boolean,
    observedStartMs: Long?,
    observedDurationMs: Long?,
): String? {
    if (entryId == null) return null
    val fallbackStartMs = rememberSaveable(entryId) { System.currentTimeMillis() }
    val effectiveStartMs = observedStartMs ?: fallbackStartMs
    var liveElapsedMs by remember(entryId, effectiveStartMs) {
        mutableLongStateOf((System.currentTimeMillis() - effectiveStartMs).coerceAtLeast(0L))
    }
    LaunchedEffect(entryId, isRunning, effectiveStartMs) {
        if (!isRunning) return@LaunchedEffect
        while (isActive) {
            liveElapsedMs = (System.currentTimeMillis() - effectiveStartMs).coerceAtLeast(0L)
            delay(1_000L)
        }
    }
    return when {
        isRunning -> formatLiveElapsedDuration(liveElapsedMs)
        observedDurationMs != null && observedDurationMs >= 1_000L -> formatShortDuration(observedDurationMs.toDouble())
        else -> null
    }
}

/** 运行中工具折叠态下方的最新 1-2 行非空输出尾行预览块。 */
@Composable
private fun RunningToolTailPreviewBlock(
    lines: List<String>,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(colors.codeBlock)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        lines.forEach { line ->
            Text(
                text = line,
                style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 16.sp),
                color = colors.threadMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
internal fun ToolCallCard(
    tool: ToolEntry,
    lone: Boolean = false,
    showSpinner: Boolean = false,
    sessionId: String,
    projectFolder: String,
    host: HostModel,
    loadingFull: Boolean,
    onFetchFull: () -> Unit,
    onOpenFile: (String, Int?) -> Unit,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    observedStartMs: Long? = null,
    observedDurationMs: Long? = null,
    disclosures: ComposeSessionDisclosures = remember { ComposeSessionDisclosures() },
    projectRoots: List<String> = emptyList(),
) {
    // Render workflow step-check tools (`report_step`, `pick_step_agents`) as clean step check cards (no colored left bar).
    if (ToolNames.isStepCheckTool(tool)) {
        val hostState by host.state.collectAsState()
        StepCheckCard(
            tool = tool,
            showSpinner = showSpinner,
            formatText = hostState::formatProviderChoicesInText,
        )
        return
    }

    val colors = Palette.colors
    val hasExpandableDetails = !tool.rawInput.isNullOrBlank() ||
        tool.rawInputDigest != null ||
        tool.content.isNotEmpty() ||
        tool.locations.isNotEmpty()
    val isRunning = tool.status == ToolEntry.Status.IN_PROGRESS || tool.status == ToolEntry.Status.PENDING
    val defaultExpanded = tool.status == ToolEntry.Status.FAILED && hasExpandableDetails
    val expanded = disclosures.isEntryExpanded(tool.id, defaultExpanded = defaultExpanded)

    val resolvedTool = remember(tool, isRunning, projectFolder, projectRoots, YuyuStrings.currentLocale) {
        ToolNames.resolve(
            tool = tool,
            done = !isRunning,
            projectPath = projectFolder,
            sessionTitleLookup = { sid -> host.sessionSummary(sid)?.title },
            projectRoots = projectRoots,
        )
    }
    val displayName = resolvedTool.name
    val targetPreview = resolvedTool.target?.takeIf { it.isNotBlank() }
        ?: remember(tool, projectFolder, projectRoots, YuyuStrings.currentLocale) {
            toolTargetSummary(tool, projectFolder, projectRoots)
        }
    val resolvedIcon = resolvedTool.icon
    val isFailed = tool.status == ToolEntry.Status.FAILED
    val tailPreviewLines = remember(tool.content, isRunning) {
        if (isRunning) extractToolOutputTailPreview(tool.content, maxLines = 2) else emptyList()
    }
    val durationText = rememberLiveToolDurationText(
        entryId = tool.id,
        isRunning = isRunning,
        observedStartMs = observedStartMs,
        observedDurationMs = observedDurationMs,
    )
    val showCardChrome = expanded || (isRunning && tailPreviewLines.isNotEmpty())
    val cardShape = RoundedCornerShape(14.dp)

    // 折叠态为无外框清爽单行（运行中若有输出尾行预览则展示轻量精炼摘要卡）；点击展开原地抬升为完整详情卡片
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = if (showCardChrome) 3.dp else 0.dp)
            .clip(cardShape)
            .then(
                if (showCardChrome) {
                    Modifier
                        .background(colors.card)
                        .border(
                            0.5.dp,
                            if (isFailed) colors.dangerBorder else colors.line,
                            cardShape,
                        )
                } else {
                    Modifier
                },
            ),
    ) {
        // 工具头部行：单步箭头(可选) + 22dp圆角磁贴/30fps点阵 + 加粗动作名 + 等宽目标摘要 + 实时耗时/状态标
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 34.dp)
                .clickable(enabled = hasExpandableDetails) {
                    disclosures.toggleEntry(tool.id, defaultExpanded = defaultExpanded)
                }
                .padding(horizontal = if (showCardChrome) 10.dp else 0.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (lone) {
                Box(modifier = Modifier.width(14.dp), contentAlignment = Alignment.Center) {
                    if (hasExpandableDetails) {
                        YuyuIconView(
                            icon = if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                            size = 13.dp,
                            tint = colors.threadFaint,
                        )
                    }
                }
            }

            val webSiteUrl = remember(tool.toolKind, tool.rawInput, targetPreview) {
                if (tool.toolKind == ToolEntry.Kind.FETCH || tool.toolKind == ToolEntry.Kind.SEARCH) {
                    SiteIconRegistry.extractFirstHttpUrl(targetPreview)
                        ?: SiteIconRegistry.extractFirstHttpUrl(tool.rawInput)
                } else {
                    null
                }
            }
            if (showSpinner) {
                DotMatrix(size = 14.dp, color = colors.fox, animated = true)
            } else {
                WorkMiniTile(
                    icon = resolvedIcon,
                    failed = isFailed,
                    flat = expanded,
                    siteUrl = webSiteUrl,
                )
            }

            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (targetPreview.isNotEmpty()) {
                    Text(
                        text = displayName,
                        style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                        color = colors.threadInk,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 160.dp),
                    )
                    Text(
                        text = targetPreview,
                        style = YuyuType.code.copy(fontSize = 12.5.sp),
                        color = colors.threadText,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Text(
                        text = displayName,
                        style = YuyuType.facts.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                        color = colors.threadInk,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            if (durationText != null) {
                Text(
                    text = durationText,
                    style = YuyuType.tag.copy(fontSize = 12.sp),
                    color = colors.threadFaint,
                    maxLines = 1,
                )
            }

            // 仅在失败或取消态展示轻量状态标签（运行中已展示点阵与实时耗时，已完成态保持极简干净）
            when (tool.status) {
                ToolEntry.Status.FAILED -> {
                    Text(
                        text = YuyuStrings.t("Failed"),
                        style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.Medium),
                        color = colors.dangerStrong,
                        modifier = Modifier
                            .clip(RoundedCornerShape(5.dp))
                            .background(colors.dangerTint)
                            .border(0.5.dp, colors.dangerBorder, RoundedCornerShape(5.dp))
                            .padding(horizontal = 5.dp, vertical = 1.dp),
                    )
                }
                ToolEntry.Status.CANCELLED -> {
                    Text(
                        text = YuyuStrings.t("Stopped"),
                        style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.Medium),
                        color = colors.threadMuted,
                        modifier = Modifier
                            .clip(RoundedCornerShape(5.dp))
                            .border(0.5.dp, colors.lineStrong, RoundedCornerShape(5.dp))
                            .padding(horizontal = 5.dp, vertical = 1.dp),
                    )
                }
                else -> Unit
            }

            if (expanded) {
                YuyuIconView(
                    icon = YuyuIcon.ChevronDown,
                    size = 13.dp,
                    tint = colors.threadFaint,
                )
            }
        }

        // 运行中折叠态精炼摘要：在卡片内呈现最新 1-2 行非空输出尾行预览，点击即可展开完整实时尾窗
        if (isRunning && !expanded && tailPreviewLines.isNotEmpty()) {
            RunningToolTailPreviewBlock(
                lines = tailPreviewLines,
                onClick = { disclosures.setEntryExpanded(tool.id, true) },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 10.dp, end = 10.dp, bottom = 8.dp),
            )
        }

        // Instant per-ID tool detail disclosure without AnimatedVisibility to prevent LazyColumn jitter.
        if (expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)

                // 涉及文件快捷跳转芯片
                if (tool.locations.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        tool.locations.forEach { loc ->
                            val displayPath = displayPathRelativeToProject(loc.path, projectFolder, projectRoots)
                            val label = if (loc.line != null) "$displayPath:${loc.line}" else displayPath
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(7.dp))
                                    .background(colors.subtle)
                                    .clickable { onOpenFile(loc.path, loc.line) }
                                    .padding(horizontal = 7.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.File, size = 11.dp, tint = colors.control)
                                Text(label, style = YuyuType.code.copy(fontSize = 11.5.sp), color = colors.control)
                            }
                        }
                    }
                }

                // 原始输入参数（超长支持「Show all」完整展开）
                if (!tool.rawInput.isNullOrBlank()) {
                    val rawInput = tool.rawInput!!
                    val inputTruncated = rawInput.length > 2400
                    var showAllInput by remember(tool.id) { mutableStateOf(false) }
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(YuyuStrings.t("Input"), style = YuyuType.tag, color = colors.faint)
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.codeBlock)
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                        ) {
                            SelectionContainer {
                                Text(
                                    text = if (showAllInput || !inputTruncated) rawInput else rawInput.take(2400) + "…",
                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                    color = colors.threadInk,
                                )
                            }
                        }
                        if (inputTruncated) {
                            Text(
                                text = if (showAllInput) YuyuStrings.t("Show less") else YuyuStrings.t("Show all"),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.control,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable { showAllInput = !showAllInput }
                                    .padding(horizontal = 2.dp, vertical = 2.dp),
                            )
                        }
                    }
                } else if (tool.rawInputDigest != null) {
                    DigestExpandBanner(
                        label = YuyuStrings.tf(
                            "Input omitted (%lld lines · %@)",
                            tool.rawInputDigest!!.lines,
                            formatByteSize(tool.rawInputDigest!!.size),
                        ),
                        loading = loadingFull,
                        onLoad = onFetchFull,
                    )
                }

                // 工具输出内容列表（超长支持「Show all」完整展开）
                tool.content.forEachIndexed { contentIdx, content ->
                    when (content) {
                        is ToolContent.Markdown -> {
                            val fullPlain = remember(content.markdown) {
                                stripToolMarkdownFence(content.markdown).trimEnd('\n')
                            }
                            if (fullPlain.isNotBlank()) {
                                val fullLines = remember(fullPlain) { fullPlain.lines() }
                                val isLongOutput = fullPlain.length > 4_000 || fullLines.size > 30
                                var showAllOutput by remember(tool.id, contentIdx) { mutableStateOf(false) }
                                val shownText = remember(fullPlain, fullLines, isLongOutput, showAllOutput) {
                                    if (!isLongOutput || showAllOutput) {
                                        fullPlain
                                    } else if (fullLines.size > 30) {
                                        fullLines.take(30).joinToString("\n") + "\n…"
                                    } else {
                                        fullPlain.take(4_000) + "…"
                                    }
                                }
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(colors.codeBlock)
                                            .padding(horizontal = 8.dp, vertical = 6.dp),
                                    ) {
                                        SelectionContainer {
                                            Text(
                                                text = shownText,
                                                style = YuyuType.code.copy(fontSize = 12.sp),
                                                color = colors.threadInk,
                                            )
                                        }
                                    }
                                    if (isLongOutput) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(6.dp))
                                                .clickable { showAllOutput = !showAllOutput }
                                                .padding(horizontal = 2.dp, vertical = 2.dp),
                                        ) {
                                            Text(
                                                text = if (showAllOutput) {
                                                    YuyuStrings.t("Show less")
                                                } else {
                                                    YuyuStrings.tf("Show all (%lld lines)", fullLines.size)
                                                },
                                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                                color = colors.control,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        is ToolContent.Diff -> {
                            val diff = remember(content) { content.computeLineDiff() }
                            val displayPath = displayPathRelativeToProject(content.path, projectFolder, projectRoots)
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    modifier = Modifier.clickable { onOpenFile(content.path, null) },
                                ) {
                                    Text(
                                        text = displayPath,
                                        style = YuyuType.code.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                                        color = colors.control,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (diff.insertions > 0) {
                                        Text("+${diff.insertions}", style = YuyuType.code.copy(fontSize = 11.5.sp), color = colors.added)
                                    }
                                    if (diff.deletions > 0) {
                                        Text("-${diff.deletions}", style = YuyuType.code.copy(fontSize = 11.5.sp), color = colors.removed)
                                    }
                                }
                                CompactDiffPreview(diff = diff, maxLines = 24)
                            }
                        }
                        is ToolContent.Ref -> {
                            ContentRefPreview(
                                ref = content.ref,
                                sessionId = sessionId,
                                host = host,
                                onOpenFile = { path -> onOpenFile(path, null) },
                                onOpenImage = onOpenImage,
                            )
                        }
                        is ToolContent.Digest -> {
                            val d = content.digest
                            val detail = when (d.of) {
                                ContentDigest.Of.DIFF -> {
                                    val p = d.path?.substringAfterLast('/').orEmpty()
                                    val stats = listOfNotNull(
                                        d.added?.let { "+$it" },
                                        d.removed?.let { "-$it" },
                                    ).joinToString(" ")
                                    YuyuStrings.tf("Diff omitted · %@ %@", p, stats).trim()
                                }
                                else -> YuyuStrings.tf(
                                    "Output omitted (%@)",
                                    d.lines?.let { YuyuStrings.tf("%lld lines · %@", it, formatByteSize(d.size)) }
                                        ?: formatByteSize(d.size),
                                )
                            }
                            DigestExpandBanner(
                                label = detail,
                                loading = loadingFull,
                                onLoad = onFetchFull,
                            )
                        }
                    }
                }

                // 若仍为摘要条目且尚未显示上方按需加载条，兜底提供拉取完整条目按钮
                if (tool.isDigested && tool.rawInputDigest == null && tool.content.none { it is ToolContent.Digest }) {
                    DigestExpandBanner(
                        label = YuyuStrings.t("Load full tool details"),
                        loading = loadingFull,
                        onLoad = onFetchFull,
                    )
                }
            }
        }
    }
}

@Composable
private fun DigestExpandBanner(
    label: String,
    loading: Boolean,
    onLoad: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(colors.primaryBg)
            .clickable(enabled = !loading, onClick = onLoad)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        YuyuIconView(
            icon = if (loading) YuyuIcon.Clock else YuyuIcon.Expand,
            size = 13.dp,
            tint = colors.primaryInk,
        )
        Text(
            text = if (loading) YuyuStrings.t("Loading full content…") else label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.primaryInk,
            modifier = Modifier.weight(1f),
        )
        if (!loading) {
            Text(
                text = YuyuStrings.t("Load (action)"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
            )
        }
    }
}

@Composable
private fun ToolStatusIndicator(status: ToolEntry.Status) {
    val colors = Palette.colors
    when (status) {
        ToolEntry.Status.IN_PROGRESS, ToolEntry.Status.PENDING -> {
            DotMatrix(size = 11.dp, color = colors.fox, animated = true)
        }
        ToolEntry.Status.COMPLETED -> {
            YuyuIconView(icon = YuyuIcon.Check, size = 13.dp, tint = colors.ok)
        }
        ToolEntry.Status.FAILED -> {
            YuyuIconView(icon = YuyuIcon.XCircle, size = 13.dp, tint = colors.dangerStrong)
        }
        ToolEntry.Status.CANCELLED -> {
            YuyuIconView(icon = YuyuIcon.Close, size = 12.dp, tint = colors.faint)
        }
    }
}

@Composable
private fun MemoryWorkStepItem(
    entry: MemoryWriteEntry,
    lone: Boolean = false,
    onUndo: () -> Unit,
    onOpenBotMemory: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 34.dp)
            .clip(RoundedCornerShape(8.dp))
            .then(if (onOpenBotMemory != null) Modifier.clickable(onClick = onOpenBotMemory) else Modifier)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (lone) {
            Spacer(Modifier.width(14.dp))
        }
        WorkMiniTile(icon = YuyuIcon.Brain, flat = false)
        Text(
            text = if (entry.status == MemoryWriteEntry.Status.UNDONE) {
                YuyuStrings.tf("Memory undone · %@", entry.title)
            } else {
                YuyuStrings.tf("Remembered · %@", entry.title)
            },
            style = YuyuType.facts.copy(fontSize = 14.sp),
            color = colors.threadText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (entry.status == MemoryWriteEntry.Status.WRITTEN && !entry.undo.isNullOrBlank()) {
            Text(
                text = YuyuStrings.t("Undo"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(onClick = onUndo)
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        if (onOpenBotMemory != null) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.threadFaint)
        }
    }
}

/**
 * Sender header inside a right-aligned inter-session or Kettu input card.
 * Isolated in its own composable so only quoted cards observe host session summaries.
 */
@Composable
private fun QuotedInputHeader(
    entry: UserEntry,
    botTitle: String?,
    host: HostModel,
    onOpenSession: ((String) -> Unit)?,
) {
    val colors = Palette.colors
    val from = entry.from
    val channel = entry.channel
    val hostState by host.state.collectAsState()
    val sender = remember(hostState.sessions, from?.sessionId) {
        from?.let { hostState.session(it.sessionId) }
    }
    val baseTitle = when {
        botTitle != null -> botTitle
        channel != null -> buildList {
            add(channel.title.ifBlank { channel.channelKey })
            channel.chatTitle?.takeIf { it.isNotBlank() }?.let(::add)
            channel.senderLabel?.takeIf { it.isNotBlank() }?.let(::add)
        }.joinToString(" · ")
        entry.kettu == true -> YuyuBrand.shownName(YuyuStrings.isChinese())
        from?.bot != null -> from.bot!!.name.ifBlank { YuyuStrings.t("Bot") }
        else -> sender?.title?.takeIf { it.isNotBlank() }
            ?: from?.title?.takeIf { it.isNotBlank() }
            ?: YuyuStrings.t("Another session")
    }
    val title = if (channel == null && entry.kettu != true && !from?.hostName.isNullOrBlank()) {
        "$baseTitle · ${from!!.hostName}"
    } else {
        baseTitle
    }
    val canOpen = channel == null && entry.kettu != true && from != null && sender != null && onOpenSession != null
    Row(
        modifier = Modifier
            .then(
                if (canOpen) {
                    Modifier.clickable { onOpenSession?.invoke(from!!.sessionId) }
                } else {
                    Modifier
                },
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        when {
            channel != null -> YuyuIconView(icon = YuyuIcon.Message, size = 14.dp, tint = colors.threadMuted)
            entry.kettu == true -> YuyuBrandIcon(size = 15.dp)
            botTitle != null || from?.bot != null -> YuyuIconView(icon = YuyuIcon.Bot, size = 14.dp, tint = colors.threadMuted)
            sender != null -> AgentMark(agentId = sender.agentId, size = 14.dp)
        }
        Text(
            text = title,
            style = YuyuType.tag.copy(
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
                fontWeight = FontWeight.Medium,
            ),
            color = colors.threadMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (channel == null && from != null && entry.kettu != true) {
            YuyuIconView(icon = YuyuIcon.Reply, size = 12.dp, tint = colors.threadFaint)
        }
    }
}

/**
 * Quiet left-aligned event line for Kettu's report that a turn another session started has ended.
 */
@Composable
private fun SessionReportLine(
    from: FromSession,
    ended: FromSession.Ended,
    host: HostModel,
    onOpenSession: ((String) -> Unit)?,
) {
    val colors = Palette.colors
    val hostState by host.state.collectAsState()
    val sender = remember(hostState.sessions, from.sessionId) {
        hostState.session(from.sessionId)
    }
    val title = sender?.title?.takeIf { it.isNotBlank() } ?: from.title?.takeIf { it.isNotBlank() }
    val remoteHost = from.hostName?.takeIf { it.isNotBlank() }
    val words = if (remoteHost != null) {
        when (ended.stopReason) {
            StopReason.END_TURN -> YuyuStrings.tf("%@ on %@ finished", ended.agent, remoteHost)
            StopReason.CANCELLED -> YuyuStrings.tf("%@ on %@ was stopped", ended.agent, remoteHost)
            null -> YuyuStrings.tf("%@ on %@ failed", ended.agent, remoteHost)
            StopReason.MAX_TOKENS, StopReason.MAX_TURN_REQUESTS, StopReason.REFUSAL ->
                YuyuStrings.tf("%@ on %@ was stopped", ended.agent, remoteHost)
        }
    } else {
        when (ended.stopReason) {
            StopReason.END_TURN -> YuyuStrings.tf("%@ finished", ended.agent)
            StopReason.CANCELLED -> YuyuStrings.tf("%@ was stopped", ended.agent)
            null -> YuyuStrings.tf("%@ failed", ended.agent)
            StopReason.MAX_TOKENS, StopReason.MAX_TURN_REQUESTS, StopReason.REFUSAL ->
                YuyuStrings.tf("%@ stopped", ended.agent)
        }
    }
    val (icon, tint) = when (ended.stopReason) {
        StopReason.END_TURN -> YuyuIcon.CheckCircle to colors.ok
        null -> YuyuIcon.AlertCircle to colors.dangerStrong
        else -> YuyuIcon.StopCircle to colors.threadFaint
    }
    val canOpen = sender != null && onOpenSession != null
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .then(
                if (canOpen) {
                    Modifier.clickable { onOpenSession?.invoke(from.sessionId) }
                } else {
                    Modifier
                },
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        YuyuIconView(icon = icon, size = 14.dp, tint = tint)
        if (from.bot != null) {
            YuyuIconView(icon = YuyuIcon.Bot, size = 13.dp, tint = colors.threadMuted)
        }
        Text(
            text = words,
            style = YuyuType.body.copy(fontSize = 13.5.sp, lineHeight = 19.sp),
            color = colors.threadMuted,
            maxLines = 1,
        )
        if (title != null) {
            Text(
                text = "·",
                style = YuyuType.body.copy(fontSize = 13.5.sp, lineHeight = 19.sp),
                color = colors.threadMuted,
            )
            Text(
                text = title,
                style = YuyuType.body.copy(
                    fontSize = 13.5.sp,
                    lineHeight = 19.sp,
                    fontWeight = FontWeight.Medium,
                ),
                color = colors.threadInk,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            YuyuIconView(icon = YuyuIcon.External, size = 12.dp, tint = colors.threadFaint)
        }
    }
}

// ============================================================================
// 2. 用户消息气泡（1:1 对齐 iOS UserMessage：对称 20dp 圆角、零常驻按钮、长按呼出操作菜单）
// ============================================================================

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun UserMessageBubble(
    entry: UserEntry,
    botPrompt: BotPrompt?,
    sessionId: String,
    host: HostModel,
    highlightQuery: String,
    onOpenFile: (String) -> Unit,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    onCopied: () -> Unit,
    onEditFromHere: (() -> Unit)? = null,
    onLinkClick: ((String) -> Unit)? = null,
    onOpenSession: ((String) -> Unit)? = null,
) {
    // Session-ended reports are quiet left-aligned event lines rather than input bubbles.
    val reportFrom = entry.from
    val reportEnded = reportFrom?.ended
    if (reportFrom != null && reportEnded != null) {
        SessionReportLine(
            from = reportFrom,
            ended = reportEnded,
            host = host,
            onOpenSession = onOpenSession,
        )
        return
    }
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val haptic = LocalHapticFeedback.current
    val text = botPrompt?.text ?: remember(entry.content) { entry.content.plainText().trim() }
    val refs = remember(entry.content) { entry.content.filterIsInstance<UserContent.Ref>().map { it.ref } }
    val imageAttachments = remember(refs) {
        refs.mapNotNull { (it as? ContentRef.AttachmentRef)?.attachment?.takeIf { att -> att.canOpenInImageViewer() } }
    }
    val otherRefs = remember(refs) {
        refs.filterNot { it is ContentRef.AttachmentRef && it.attachment.canOpenInImageViewer() }
    }
    // Render passive GenUI submission notices as a quiet semantic action row, never a raw JSON bubble.
    val genUiNotice = remember(text, refs, entry.attached, botPrompt) {
        if (botPrompt == null && refs.isEmpty() && entry.attached.isNullOrEmpty()) parseGenUiActionNotice(text) else null
    }
    if (genUiNotice != null) {
        GenUiActionRow(notice = genUiNotice, onCopied = onCopied)
        return
    }
    val prompt = remember(text) { splitSessionMentionsPrompt(text) }
    val shownText = remember(text) { visibleUserText(text) }
    val isQuotedInput = botPrompt?.title != null || entry.from != null || entry.kettu == true || entry.channel != null
    var showMenu by remember(entry.id) { mutableStateOf(false) }
    var expandedLong by rememberSaveable(entry.id) { mutableStateOf(false) }
    val isLongMessage = remember(shownText) { shownText.count { it == '\n' } >= 6 || shownText.length > 260 }
    val hasMenuActions = text.isNotEmpty() || onEditFromHere != null
    val openContextMenu = {
        if (hasMenuActions) {
            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            showMenu = true
        }
    }
    val bubbleShape = RoundedCornerShape(if (isQuotedInput) 16.dp else 20.dp)
    val showBubble = text.isNotEmpty() || otherRefs.isNotEmpty() || !entry.attached.isNullOrEmpty() || imageAttachments.isEmpty()

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Render sent image attachments as tappable image thumbnails above the bubble, aligned with desktop and iOS.
        if (imageAttachments.isNotEmpty()) {
            SentImageAttachmentsRow(
                attachments = imageAttachments,
                sessionId = sessionId,
                host = host,
                onOpenImage = onOpenImage,
                onLongClick = if (hasMenuActions) openContextMenu else null,
            )
        }

        if (showBubble) {
            Column(
                modifier = Modifier
                    .widthIn(max = 316.dp)
                    .clip(bubbleShape)
                    .background(colors.subtle)
                    .combinedClickable(
                        onClick = {
                            if (isLongMessage && !expandedLong) expandedLong = true
                        },
                        onLongClick = openContextMenu,
                    )
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(if (isQuotedInput) 6.dp else 8.dp),
            ) {
                if (isQuotedInput) {
                    QuotedInputHeader(
                        entry = entry,
                        botTitle = botPrompt?.title,
                        host = host,
                        onOpenSession = onOpenSession,
                    )
                }
                val channelQuoted = entry.channel?.quoted
                if (channelQuoted != null && channelQuoted.text.isNotBlank()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.card.copy(alpha = 0.75f))
                            .padding(horizontal = 9.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        channelQuoted.authorLabel.takeIf { it.isNotBlank() }?.let { sender ->
                            Text(
                                text = sender,
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Text(
                            text = channelQuoted.text,
                            style = YuyuType.facts,
                            color = colors.ink2,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                val handoff = entry.from?.handoff
                if (handoff != null) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(9.dp))
                            .background(colors.card.copy(alpha = 0.8f))
                            .padding(horizontal = 9.dp, vertical = 7.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        val handoffFiles = handoff.files.orEmpty()
                        val handoffMeta = buildList {
                            handoff.status.takeIf { it.isNotBlank() }?.let(::add)
                            handoff.tookMs.takeIf { it > 0.0 }?.let { add(formatShortDuration(it)) }
                            if (handoffFiles.isNotEmpty()) {
                                add(filesText(handoffFiles.size))
                            }
                        }.joinToString(" · ")
                        if (handoffMeta.isNotEmpty()) {
                            Text(
                                text = handoffMeta,
                                style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink3,
                            )
                        }
                        handoff.result?.takeIf { it.isNotBlank() }?.let { sum ->
                            Text(
                                text = sum,
                                style = YuyuType.facts,
                                color = colors.ink2,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
                if (text.isNotEmpty()) {
                    val bubbleStyle = YuyuType.body.copy(fontSize = 15.5.sp, lineHeight = 23.5.sp)
                    val bubbleMaxLines = if (isLongMessage && !expandedLong) 6 else Int.MAX_VALUE
                    if (prompt != null) {
                        SessionMentionsText(
                            prompt = prompt,
                            sessionId = sessionId,
                            host = host,
                            highlightQuery = highlightQuery,
                            onLinkClick = onLinkClick,
                            style = bubbleStyle,
                            maxLines = bubbleMaxLines,
                        )
                    } else {
                        val annotatedBubbleText = rememberLinkedText(
                            text = text,
                            query = highlightQuery,
                            markColor = colors.searchMark,
                            linkColor = colors.control,
                            onLinkClick = onLinkClick,
                        )
                        Text(
                            text = annotatedBubbleText,
                            inlineContent = artifactIconContent(colors.control),
                            style = bubbleStyle,
                            color = colors.ink,
                            maxLines = bubbleMaxLines,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (isLongMessage && !expandedLong) {
                        Text(
                            text = YuyuStrings.t("Show more"),
                            style = YuyuType.tag.copy(fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.control,
                            modifier = Modifier.clickable { expandedLong = true },
                        )
                    }
                }

                if (otherRefs.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        otherRefs.forEach { ref ->
                            ContentRefPreview(
                                ref = ref,
                                sessionId = sessionId,
                                host = host,
                                onOpenFile = onOpenFile,
                                onOpenImage = onOpenImage,
                            )
                        }
                    }
                }

                if (!entry.attached.isNullOrEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        entry.attached!!.forEach { pa ->
                            YuyuTag(
                                text = "${pa.plugin} · ${pa.added.size}",
                                color = colors.violet,
                                background = colors.violetTint,
                            )
                        }
                    }
                }
            }
        }

        // Footnote below the bubble for steered / paired-device provenance (sender header is already inside quoted cards).
        val metaParts = buildList {
            if (entry.steered == true) add(YuyuStrings.t("Steered"))
            if (!isQuotedInput) {
                entry.from?.let { f -> add(YuyuStrings.tf("From %@", f.title ?: f.sessionId.take(8))) }
            }
            entry.device?.let { d -> add(d.name) }
        }
        if (metaParts.isNotEmpty()) {
            Text(
                text = metaParts.joinToString(" · "),
                style = YuyuType.tag.copy(fontSize = 12.sp),
                color = colors.ink3,
                modifier = Modifier.padding(end = 4.dp),
            )
        }
    }

    if (showMenu && hasMenuActions) {
        ModalBottomSheet(
            onDismissRequest = { showMenu = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.card,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 6.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Your message"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                if (onEditFromHere != null) {
                    MessageContextMenuRow(
                        icon = YuyuIcon.Edit,
                        label = YuyuStrings.t("Edit from here"),
                        onClick = {
                            showMenu = false
                            onEditFromHere()
                        },
                    )
                }
                if (text.isNotEmpty()) {
                    MessageContextMenuRow(
                        icon = YuyuIcon.Copy,
                        label = YuyuStrings.t("Copy"),
                        onClick = {
                            clipboard.setText(AnnotatedString(shownText))
                            onCopied()
                            showMenu = false
                        },
                    )
                }
                if (text.isNotEmpty() && isLongMessage && !expandedLong) {
                    MessageContextMenuRow(
                        icon = YuyuIcon.Chat,
                        label = YuyuStrings.t("Show full message"),
                        onClick = {
                            expandedLong = true
                            showMenu = false
                        },
                    )
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

// ============================================================================
// 3. Agent reply block: no buttons at rest; its text selection offers Copy, Reply and Side chat
// ============================================================================

@Composable
internal fun AgentReplyBlock(
    entry: AgentEntry,
    sessionId: String,
    sessionModel: SessionModel,
    host: HostModel,
    highlightQuery: String,
    onLinkClick: (String) -> Unit,
    onShellCommand: (command: String, action: ShellCommandAction) -> Unit,
    onOpenFile: (String) -> Unit,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    onAnnotated: () -> Unit,
    onAskSideChat: ((quote: String) -> Unit)?,
    showStreamingSpinner: Boolean = false,
) {
    if (entry.markdown.isBlank() && !showStreamingSpinner && entry.attachments.isEmpty()) {
        return
    }
    val colors = Palette.colors
    var replyQuote by remember(entry.id) { mutableStateOf<String?>(null) }
    val askSideChat by rememberUpdatedState(onAskSideChat)
    val hasSideChat = onAskSideChat != null
    val passageActions = remember(entry.id, hasSideChat) {
        PassageActions(
            onReply = { replyQuote = it },
            onSideChat = if (hasSideChat) ({ askSideChat?.invoke(it) }) else null,
        )
    }

    val hostState by host.state.collectAsState()
    LaunchedEffect(host.id, host.isOnline, hostState.pluginRefSources.isEmpty()) {
        if (host.isOnline && hostState.pluginRefSources.isEmpty()) {
            host.refreshPluginRefs()
        }
    }

    val githubRefs = remember(entry.markdown) { extractGitHubReferences(entry.markdown) }
    val pluginLinkMatches = remember(entry.markdown, hostState.pluginRefSources, githubRefs) {
        extractPluginLinkMatches(
            markdown = entry.markdown,
            sources = hostState.pluginRefSources,
            excludedUrls = githubRefs.mapTo(HashSet()) { it.url },
        )
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 7.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (entry.markdown.isNotBlank()) {
            PassageSelectionMenu(passageActions) {
                YuyuMarkdown(
                    markdown = entry.markdown,
                    modifier = Modifier.fillMaxWidth(),
                    highlightQuery = highlightQuery,
                    onLinkClick = onLinkClick,
                    onShellCommand = onShellCommand,
                    streaming = entry.streaming,
                )
            }
        }

        // Single-owner inline streaming indicator (gated by TurnSpinnerOwner, never raw entry.streaming)
        if (showStreamingSpinner) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                DotMatrix(size = 12.dp, color = colors.fox, animated = true)
            }
        }

        // 附带图片与非文本引用
        if (entry.attachments.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                entry.attachments.forEach { ref ->
                    ContentRefPreview(
                        ref = ref,
                        sessionId = sessionId,
                        host = host,
                        onOpenFile = onOpenFile,
                        onOpenImage = onOpenImage,
                    )
                }
            }
        }

        // 自动识别的 GitHub PR / Issue 轻量卡片
        if (githubRefs.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                githubRefs.take(4).forEach { ref ->
                    GitHubRefCard(
                        reference = ref,
                        host = host,
                        onOpenUrl = onLinkClick,
                    )
                }
            }
        }

        // 插件声明匹配的链接引用卡片（plugins.linkCard）
        if (pluginLinkMatches.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                pluginLinkMatches.forEach { match ->
                    PluginLinkRefCard(
                        match = match,
                        host = host,
                        onOpenUrl = onLinkClick,
                    )
                }
            }
        }
    }

    val quote = replyQuote
    if (quote != null) {
        ReplyAnnotationDialog(
            defaultQuote = quote,
            onSubmit = { edited, note ->
                addReplyNote(sessionModel, edited, note, onAnnotated)
                replyQuote = null
            },
            onDismiss = { replyQuote = null },
        )
    }
}

/**
 * The quiet reply footer (v22 parity with desktop & iOS): Copy and Fork action buttons sit on
 * the LEFT side BEFORE `Worked for <duration>` (or stop reason).
 */
@Composable
internal fun TurnFooterRow(
    item: SessionTimelineItem.TurnFooter,
    onCopied: () -> Unit,
    onFork: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    var copied by remember(item.id) { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1500L)
            copied = false
        }
    }

    val reasonLabel = when (item.stopReason) {
        StopReason.END_TURN -> null
        StopReason.CANCELLED -> YuyuStrings.t("Stopped")
        StopReason.MAX_TOKENS -> YuyuStrings.t("Reached max tokens")
        StopReason.MAX_TURN_REQUESTS -> YuyuStrings.t("Reached turn limit")
        StopReason.REFUSAL -> YuyuStrings.t("Refused")
    }
    val elapsedLabel = if (item.durationMs >= 1000.0) {
        YuyuStrings.tf("Worked for %@", formatShortDuration(item.durationMs))
    } else {
        null
    }
    val timingText = listOfNotNull(reasonLabel, elapsedLabel).joinToString(" · ")

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("turn_end")
            .padding(start = 10.dp, end = 16.dp, top = 0.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Box(
            modifier = Modifier
                .size(width = 30.dp, height = 28.dp)
                .clip(RoundedCornerShape(8.dp))
                .clickable {
                    clipboard.setText(AnnotatedString(item.reply.markdown))
                    copied = true
                    onCopied()
                },
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                size = 15.dp,
                tint = if (copied) colors.ok else colors.threadMuted,
                contentDescription = if (copied) YuyuStrings.t("Copied") else YuyuStrings.t("Copy"),
            )
        }
        if (onFork != null) {
            Box(
                modifier = Modifier
                    .size(width = 30.dp, height = 28.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClick = onFork),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.GitFork,
                    size = 15.dp,
                    tint = colors.threadMuted,
                    contentDescription = YuyuStrings.t("Fork from here"),
                )
            }
        }
        if (timingText.isNotEmpty()) {
            Text(
                text = timingText,
                style = YuyuType.tag.copy(fontSize = 12.5.sp),
                color = colors.threadFaint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .padding(start = 6.dp)
                    .weight(1f),
            )
        }
    }
}

@Composable
private fun MessageContextMenuRow(
    icon: YuyuIcon,
    label: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = colors.iconInk)
        Text(text = label, style = YuyuType.body.copy(fontSize = 15.sp), color = colors.ink)
    }
}

/** Puts a note on a reply in the composer of the session it is from, whichever screen shows the reply. */
internal fun addReplyNote(sessionModel: SessionModel, quote: String, note: String, onAdded: () -> Unit) {
    sessionModel.addAnnotation(quote, note)
    onAdded()
}

@Composable
private fun ReplyAnnotationDialog(
    defaultQuote: String,
    onSubmit: (quote: String, note: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    var quote by remember { mutableStateOf(defaultQuote) }
    var note by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.card,
        title = {
            Text(YuyuStrings.t("Reply with note"), style = YuyuType.navTitle, color = colors.ink)
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = quote,
                    onValueChange = { quote = it },
                    label = { Text(YuyuStrings.t("Quoted excerpt"), style = YuyuType.tag) },
                    maxLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = { Text(YuyuStrings.t("Your note"), style = YuyuType.tag) },
                    placeholder = { Text(YuyuStrings.t("Add comment to include in next message…")) },
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                enabled = note.isNotBlank(),
                onClick = { onSubmit(quote.trim(), note.trim()) },
            ) {
                Text(YuyuStrings.t("Add to composer"), color = colors.control)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(YuyuStrings.t("Cancel"), color = colors.ink2)
            }
        },
    )
}

/** 轻量 GitHub PR / Issue 引用卡片（按需调用主机 `git.issue` 拉取实时状态与标题）。 */
@Composable
private fun GitHubRefCard(
    reference: GitHubReference,
    host: HostModel,
    onOpenUrl: (String) -> Unit,
) {
    val colors = Palette.colors
    var lookup by remember(reference.url) { mutableStateOf<IssueLookup?>(null) }

    LaunchedEffect(reference.url, host.isOnline) {
        if (host.isOnline && lookup == null) {
            runCatching { host.client.issue(reference.url) }
                .onSuccess { lookup = it }
        }
    }

    val (icon, stateColor, title, badge) = when (val item = lookup) {
        is IssueLookup.Pull -> {
            val pr = item.pullRequest
            val sc = when (pr.state) {
                PullRequest.State.OPEN -> colors.ghOpen
                PullRequest.State.MERGED -> colors.ghMerged
                PullRequest.State.CLOSED -> colors.ghClosed
                PullRequest.State.DRAFT -> colors.ghDraft
                PullRequest.State.OTHER -> colors.ink3
            }
            val ic = when (pr.state) {
                PullRequest.State.MERGED -> YuyuIcon.Merge
                PullRequest.State.CLOSED -> YuyuIcon.PrClosed
                PullRequest.State.DRAFT -> YuyuIcon.PrDraft
                else -> YuyuIcon.Pr
            }
            val checks = when (pr.checks.state) {
                PullRequest.Checks.State.PASSING -> YuyuStrings.t("Checks passing")
                PullRequest.Checks.State.FAILING -> YuyuStrings.t("Checks failing")
                PullRequest.Checks.State.PENDING -> YuyuStrings.t("Checks running")
                PullRequest.Checks.State.NONE -> pr.state.rawValue
            }
            Quad(ic, sc, pr.title, checks)
        }
        is IssueLookup.Issue -> {
            val iss = item.issue
            val sc = when (iss.state) {
                GitHubIssue.State.OPEN -> colors.ghOpen
                GitHubIssue.State.COMPLETED -> colors.ghMerged
                GitHubIssue.State.NOT_PLANNED -> colors.ghClosed
            }
            Quad(YuyuIcon.Github, sc, iss.title, iss.state.rawValue)
        }
        null -> Quad(
            if (reference.kind == GitHubReference.Kind.PULL) YuyuIcon.Pr else YuyuIcon.Github,
            colors.ink3,
            "${reference.owner}/${reference.repo}#${reference.number}",
            if (reference.kind == GitHubReference.Kind.PULL) "PR" else "Issue",
        )
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.card)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .clickable { onOpenUrl(reference.url) }
            .padding(horizontal = 11.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(icon = icon, size = 16.dp, tint = stateColor)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                text = title,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "${reference.owner}/${reference.repo}#${reference.number} · $badge",
                style = YuyuType.tag,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuIconView(icon = YuyuIcon.External, size = 13.dp, tint = colors.faint)
    }
}

/** 命中插件链接卡片模式的 URL 匹配项。 */
internal data class MatchedPluginLink(
    val plugin: PluginRefSource,
    val decl: PluginLinkDecl,
    val url: String,
)

/** 插件链接卡片加载状态。 */
private sealed interface PluginLinkCardState {
    data object Loading : PluginLinkCardState
    data class Loaded(val card: PluginLinkCard) : PluginLinkCardState
    data object Hidden : PluginLinkCardState
}

/** 插件声明式链接引用卡片（按需调用主机 `plugins.linkCard` 拉取结构化预览，失败静默收起）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PluginLinkRefCard(
    match: MatchedPluginLink,
    host: HostModel,
    onOpenUrl: (String) -> Unit,
) {
    val colors = Palette.colors
    var state by remember(match.plugin.pluginId, match.decl.id, match.url) {
        mutableStateOf<PluginLinkCardState>(PluginLinkCardState.Loading)
    }
    var bodyExpanded by remember(match.url) { mutableStateOf(false) }

    LaunchedEffect(match.plugin.pluginId, match.decl.id, match.url, host.isOnline) {
        if (!host.isOnline) {
            if (state is PluginLinkCardState.Loading) state = PluginLinkCardState.Hidden
            return@LaunchedEffect
        }
        if (state is PluginLinkCardState.Loaded) return@LaunchedEffect
        state = PluginLinkCardState.Loading
        val result = runCatching {
            host.client.pluginLinkCard(
                pluginId = match.plugin.pluginId,
                link = match.decl.id,
                url = match.url,
            )
        }.getOrNull()
        state = when (result) {
            is PluginLinkResult.Card -> PluginLinkCardState.Loaded(result.card)
            is PluginLinkResult.Failed, null -> PluginLinkCardState.Hidden
        }
    }

    when (val current = state) {
        PluginLinkCardState.Hidden -> Unit
        PluginLinkCardState.Loading -> {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                    .clickable { onOpenUrl(match.url) }
                    .padding(horizontal = 11.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                MarketIconTile(
                    title = match.plugin.title,
                    iconUrl = match.decl.icon ?: match.plugin.icon,
                    siteUrl = match.url,
                    fallbackIcon = YuyuIcon.Link,
                    size = 24.dp,
                    cornerRadius = 6.dp,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = match.plugin.title,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = match.url.removePrefix("https://").removePrefix("http://"),
                        style = YuyuType.tag,
                        color = colors.faint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                DotMatrix(size = 11.dp, color = colors.ink3, animated = true)
            }
        }
        is PluginLinkCardState.Loaded -> {
            val card = current.card
            val badges = card.badges.orEmpty()
            val fields = card.fields.orEmpty()
            val body = card.body?.trim()?.takeIf { it.isNotEmpty() }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                    .clickable { onOpenUrl(match.url) }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    MarketIconTile(
                        title = card.title.ifBlank { match.plugin.title },
                        iconUrl = card.icon ?: match.decl.icon ?: match.plugin.icon,
                        siteUrl = match.url,
                        fallbackIcon = YuyuIcon.Link,
                        size = 28.dp,
                        cornerRadius = 7.dp,
                    )
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        val eyebrow = card.label?.takeIf { it.isNotBlank() } ?: match.plugin.title
                        Text(
                            text = eyebrow,
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = card.title,
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val subtitle = card.subtitle?.takeIf { it.isNotBlank() }
                        if (subtitle != null) {
                            Text(
                                text = subtitle,
                                style = YuyuType.tag,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    YuyuIconView(icon = YuyuIcon.External, size = 13.dp, tint = colors.faint)
                }

                if (badges.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        badges.take(6).forEach { badge ->
                            val (fg, bg) = when (badge.tone?.lowercase(Locale.ROOT)) {
                                "success" -> colors.success to colors.successTint
                                "warning" -> colors.warning to colors.warningTint
                                "danger" -> colors.danger to colors.dangerTint
                                "info" -> colors.primaryInk to colors.primaryBg
                                else -> colors.ink2 to colors.subtle
                            }
                            Text(
                                text = badge.text,
                                style = YuyuType.tag.copy(fontSize = 11.sp),
                                color = fg,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(bg)
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                }

                if (fields.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        fields.take(6).forEach { field ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = "${field.label}:",
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = 1,
                                )
                                Text(
                                    text = field.value,
                                    style = if (field.mono == true) YuyuType.code else YuyuType.tag,
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }

                if (body != null) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { bodyExpanded = !bodyExpanded }
                            .padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = if (bodyExpanded) YuyuStrings.t("Hide details") else YuyuStrings.t("Show details"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = colors.primaryInk,
                        )
                        YuyuIconView(
                            icon = if (bodyExpanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                            size = 11.dp,
                            tint = colors.primaryInk,
                        )
                    }
                    AnimatedVisibility(visible = bodyExpanded) {
                        YuyuMarkdown(
                            markdown = body,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 2.dp),
                            onLinkClick = onOpenUrl,
                        )
                    }
                }
            }
        }
    }
}

private data class Quad<A, B, C, D>(val a: A, val b: B, val c: C, val d: D)

// ============================================================================
// 4. 其余各类对话流卡片（Subagent / Takeover / Compaction / Notice / Worktree / ControlNote / Git / Artifact / TaskDelivery / PluginDenial / TurnEnd / 15种请求历史）
// ============================================================================

@Composable
internal fun SubagentCard(
    entry: SubagentEntry,
    host: HostModel,
    sessions: List<SessionSummary>,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val child = remember(entry.sessionId, sessions) { sessions.firstOrNull { it.id == entry.sessionId } }
    val running = child?.status?.isRunning == true
    val waiting = (child?.permissionCount ?: 0) > 0

    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clickable { onNavigate(AppRoute.Session(SessionRef(host.id, entry.sessionId))) },
        backgroundColor = colors.card,
        borderColor = if (waiting) colors.attDot.copy(alpha = 0.45f) else colors.line,
        cornerRadius = 14.dp,
        padding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val isSubagentEntry = !entry.startedSession || child?.origin == SessionOrigin.SUBAGENT
            if (isSubagentEntry) {
                YuyuIconView(
                    icon = YuyuIcon.Subagent,
                    size = 18.dp,
                    tint = colors.iconInk,
                )
            } else if (child != null) {
                AgentMark(agentId = child.agentId, size = 20.dp)
            } else {
                YuyuIconView(
                    icon = YuyuIcon.Subsession,
                    size = 18.dp,
                    tint = colors.iconInk,
                )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = child?.title?.takeIf { it.isNotBlank() }
                        ?: if (entry.startedSession) YuyuStrings.t("Started session") else YuyuStrings.t("Sub-agent"),
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val subtitle = when {
                    waiting -> YuyuStrings.t("Needs your answer")
                    running -> YuyuStrings.t("Working…")
                    child?.description?.isNotBlank() == true -> child.description!!
                    else -> YuyuStrings.t("Open sub-session")
                }
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = if (waiting) colors.att else colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (waiting) {
                AttentionDot(size = 7.dp)
            } else if (running) {
                DotMatrix(size = 12.dp, color = colors.fox, animated = true)
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}

/**
 * A turn of the conversation an agent was given when it took over, parsed from
 * `[Turn N, who]` blocks while skipping `<earlier_conversation>` wrapper tags.
 */
internal data class CarriedTurn(
    /** Speaker name, or null for the user. */
    val speaker: String?,
    val text: String,
) {
    companion object {
        fun parse(carried: String): List<CarriedTurn> {
            val turns = ArrayList<Pair<String?, MutableList<String>>>()
            for (line in carried.split('\n')) {
                if (line.startsWith("<earlier_conversation") || line.startsWith("</earlier_conversation")) {
                    continue
                }
                if (line.startsWith("[Turn ") && line.endsWith("]")) {
                    val comma = line.indexOf(',')
                    if (comma >= 0) {
                        val who = line.substring(comma + 1, line.length - 1).trim()
                        turns.add((if (who == "the user") null else who) to ArrayList())
                        continue
                    }
                }
                if (turns.isNotEmpty()) {
                    turns.last().second.add(line)
                }
            }
            return turns.map { (speaker, lines) ->
                val normalized = lines.joinToString(" ")
                    .split(Regex("\\s+"))
                    .filter { it.isNotEmpty() }
                    .joinToString(" ")
                CarriedTurn(speaker = speaker, text = normalized)
            }
        }
    }
}

@Composable
internal fun TakeoverDivider(
    entry: TakeoverEntry,
    agentName: String,
) {
    val colors = Palette.colors
    val carried = entry.carried?.takeIf { it.isNotEmpty() }
    var open by rememberSaveable(entry.id) { mutableStateOf(false) }
    var whole by rememberSaveable("${entry.id}_whole") { mutableStateOf(false) }
    val headline = if (entry.turns > 0) {
        YuyuStrings.tf("%@ took over · with %lld earlier turns", agentName, entry.turns)
    } else {
        YuyuStrings.tf("%@ took over", agentName)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(
                    if (carried != null) {
                        Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .clickable { open = !open }
                    } else {
                        Modifier
                    },
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            HorizontalDivider(modifier = Modifier.weight(1f), color = colors.line, thickness = 0.5.dp)
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(colors.subtle)
                    .border(0.5.dp, colors.line, RoundedCornerShape(999.dp))
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                AgentMark(agentId = entry.agentId, size = 14.dp)
                Text(
                    text = headline,
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (carried != null) {
                    YuyuIconView(
                        icon = if (open) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                        size = 12.dp,
                        tint = colors.faint,
                    )
                }
            }
            HorizontalDivider(modifier = Modifier.weight(1f), color = colors.line, thickness = 0.5.dp)
        }

        AnimatedVisibility(
            visible = open && carried != null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            if (carried != null) {
                val turns = remember(carried) { CarriedTurn.parse(carried) }
                val howText = when {
                    entry.summarize == true ->
                        YuyuStrings.t("Asked to summarize the conversation before carrying on")
                    (entry.omitted ?: 0) > 0 ->
                        YuyuStrings.tf(
                            "%lld earlier turns were left out; it can read them with the history tool.",
                            entry.omitted ?: 0,
                        )
                    else -> null
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 10.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.subtle)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                ) {
                    if (howText != null) {
                        Text(
                            text = howText,
                            style = YuyuType.facts,
                            color = colors.ink2,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        HorizontalDivider(
                            modifier = Modifier.padding(vertical = 8.dp),
                            color = colors.line,
                            thickness = 0.5.dp,
                        )
                    }

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(if (whole) Modifier else Modifier.heightIn(max = 66.dp).clipToBounds()),
                    ) {
                        SelectionContainer {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                if (turns.isEmpty()) {
                                    Text(
                                        text = carried,
                                        style = YuyuType.facts.copy(lineHeight = 19.sp),
                                        color = colors.ink3,
                                    )
                                } else {
                                    turns.forEach { turn ->
                                        val speakerLabel = turn.speaker ?: YuyuStrings.t("You")
                                        Text(
                                            text = buildAnnotatedString {
                                                withStyle(
                                                    SpanStyle(
                                                        fontWeight = FontWeight.Medium,
                                                        color = colors.ink,
                                                    ),
                                                ) {
                                                    append(speakerLabel)
                                                }
                                                append("  ")
                                                append(turn.text)
                                            },
                                            style = YuyuType.facts.copy(lineHeight = 19.sp),
                                            color = colors.ink3,
                                        )
                                    }
                                }
                            }
                        }
                        if (!whole) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(34.dp)
                                    .align(Alignment.BottomCenter)
                                    .background(
                                        Brush.verticalGradient(
                                            colors = listOf(colors.subtle.copy(alpha = 0f), colors.subtle),
                                        ),
                                    ),
                            )
                        }
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { whole = !whole }
                            .padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        YuyuIconView(
                            icon = if (whole) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                            size = 13.dp,
                            tint = colors.ink2,
                        )
                        Text(
                            text = if (whole) YuyuStrings.t("Show less") else YuyuStrings.t("Show all it was given"),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink2,
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun CompactionCard(entry: CompactionEntry) {
    val colors = Palette.colors
    var expanded by rememberSaveable(entry.id) { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .clickable(enabled = entry.summary.isNotBlank()) { expanded = !expanded }
            .padding(horizontal = 12.dp, vertical = 9.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Compact, size = 15.dp, tint = colors.ink2)
            Text(
                text = if (entry.status == "running") YuyuStrings.t("Compacting context…") else YuyuStrings.t("Context compacted"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            if (entry.summary.isNotBlank()) {
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                    size = 13.dp,
                    tint = colors.ink3,
                )
            }
        }
        AnimatedVisibility(visible = expanded && entry.summary.isNotBlank()) {
            YuyuMarkdown(markdown = entry.summary, modifier = Modifier.fillMaxWidth())
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NoticeCard(
    entry: NoticeEntry,
    actions: NoticeCardActions = NoticeCardActions(),
    actionBusy: Boolean = false,
    onRetry: () -> Unit = {},
    onResume: () -> Unit = {},
    onOpenUsage: (() -> Unit)? = null,
    onLinkClick: ((String) -> Unit)? = null,
    onSwitchAgent: (() -> Unit)? = null,
    backupName: String? = null,
    onRetryWithBackup: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val presentation = remember(entry.severity, entry.cause) { resolveNoticePresentation(entry) }
    val (bg, border, fg) = when (presentation.tone) {
        NoticeVisualTone.ERROR -> Triple(colors.dangerTint, colors.dangerBorder, colors.dangerStrong)
        NoticeVisualTone.WARNING -> Triple(colors.warningTint, colors.line, colors.warning)
        NoticeVisualTone.INFO -> Triple(colors.infoTint, colors.line, colors.info)
    }
    val icon = when (presentation.icon) {
        NoticeIconKind.ERROR -> YuyuIcon.AlertCircle
        NoticeIconKind.WARNING -> YuyuIcon.Alert
        NoticeIconKind.WALLET -> YuyuIcon.Wallet
        NoticeIconKind.PAUSE -> YuyuIcon.Pause
        NoticeIconKind.INFO -> YuyuIcon.Info
    }
    val description = entry.shownDescription?.takeIf { it.isNotBlank() }
    val linkedDescription = description?.let {
        rememberLinkedText(
            text = it,
            query = "",
            markColor = Color.Transparent,
            linkColor = colors.control,
            onLinkClick = onLinkClick,
        )
    }
    var copied by remember(entry.id) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1800)
            copied = false
        }
    }

    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp),
        backgroundColor = bg,
        borderColor = border,
        cornerRadius = 14.dp,
        padding = PaddingValues(12.dp),
    ) {
        Row(
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            YuyuIconView(icon = icon, size = 16.dp, tint = fg, modifier = Modifier.padding(top = 2.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = localizeTurnFailedTitle(entry),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                            color = fg,
                        )
                        if (linkedDescription != null) {
                            Text(
                                text = linkedDescription,
                                inlineContent = artifactIconContent(colors.control),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    }
                }
                if (actions.hasAnyAction) {
                    Spacer(Modifier.height(4.dp))
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        when (actions.primaryAction) {
                            NoticePrimaryAction.RETRY -> {
                                YuyuButton(
                                    text = if (actionBusy) YuyuStrings.t("Retrying…") else YuyuStrings.t("Retry"),
                                    onClick = onRetry,
                                    style = YuyuButtonStyle.Subtle,
                                    icon = YuyuIcon.Refresh,
                                    compact = true,
                                    loading = actionBusy,
                                    enabled = !actionBusy,
                                )
                            }
                            NoticePrimaryAction.RESUME -> {
                                YuyuButton(
                                    text = YuyuStrings.t("Resume"),
                                    onClick = onResume,
                                    style = YuyuButtonStyle.Subtle,
                                    icon = YuyuIcon.Play,
                                    compact = true,
                                    loading = actionBusy,
                                    enabled = !actionBusy,
                                )
                            }
                            null -> Unit
                        }
                        if (actions.allowAgentSwitch) {
                            if (onSwitchAgent != null) {
                                YuyuButton(
                                    text = YuyuStrings.t("Switch agent"),
                                    onClick = onSwitchAgent,
                                    style = YuyuButtonStyle.Subtle,
                                    icon = YuyuIcon.Swap,
                                    compact = true,
                                    enabled = !actionBusy,
                                )
                            }
                            if (backupName != null && onRetryWithBackup != null) {
                                YuyuButton(
                                    text = YuyuStrings.tf("Retry with %@", backupName),
                                    onClick = onRetryWithBackup,
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !actionBusy,
                                )
                            }
                        }
                        if (actions.showUsageAction && onOpenUsage != null) {
                            YuyuButton(
                                text = YuyuStrings.t("View usage"),
                                onClick = onOpenUsage,
                                style = YuyuButtonStyle.Subtle,
                                icon = YuyuIcon.Chart,
                                compact = true,
                            )
                        }
                        if (actions.showCopyDetails) {
                            YuyuButton(
                                text = if (copied) YuyuStrings.t("Copied") else YuyuStrings.t("Copy details"),
                                onClick = {
                                    clipboard.setText(AnnotatedString(formatNoticeCopyText(entry)))
                                    copied = true
                                },
                                style = YuyuButtonStyle.Ghost,
                                icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                                compact = true,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Worktree 初始化/失败/缺失状态卡，支持重试、跳过与查看完整初始化日志。 */
@Composable
internal fun WorktreeStatusCard(
    worktree: SessionWorktree,
    /** Once the worktree and its branch are gone, what the session can still do; null to say nothing. */
    goneNext: WorktreeGoneNext?,
    busy: Boolean,
    onRetry: () -> Unit,
    onSkip: () -> Unit,
    onViewLog: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val isFailed = worktree.state == "setup-failed"
    val isSettingUp = worktree.state == "setup"
    val bg = when {
        isFailed -> colors.dangerTint
        isSettingUp -> colors.infoTint
        else -> colors.warningTint
    }
    val tint = when {
        isFailed -> colors.dangerStrong
        isSettingUp -> colors.info
        else -> colors.warning
    }

    YuyuCard(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 6.dp),
        backgroundColor = bg,
        borderColor = if (isFailed) colors.dangerBorder else colors.line,
        cornerRadius = 14.dp,
        padding = PaddingValues(12.dp),
    ) {
        SelectionContainer {
            Column {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Branch, size = 15.dp, tint = tint)
                    Text(
                        text = when (worktree.state) {
                            "setup" -> YuyuStrings.t("Setting up worktree…")
                            "setup-failed" -> YuyuStrings.t("Worktree setup failed")
                            "missing" -> YuyuStrings.t("Worktree folder missing")
                            "gone" -> YuyuStrings.t("Worktree and branch removed")
                            "removed" -> YuyuStrings.t("Worktree removed")
                            else -> YuyuStrings.tf("Worktree · %@", worktree.branch)
                        },
                        style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                        color = tint,
                        modifier = Modifier.weight(1f),
                    )
                    if (isSettingUp) {
                        DotMatrix(size = 11.dp, color = colors.fox, animated = true)
                    }
                }
                if (worktree.failure != null) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = worktree.failure!!.shownMessage,
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink2,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else if (worktree.branch.isNotBlank()) {
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = "${worktree.branch} · ${worktree.path.substringAfterLast('/')}",
                        style = YuyuType.code.copy(fontSize = 12.sp),
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                val next = when (goneNext) {
                    WorktreeGoneNext.MESSAGE ->
                        YuyuStrings.t("Your next message creates a new worktree from the latest default branch")
                    WorktreeGoneNext.RETRY -> YuyuStrings.t("Retry runs the request again in a new worktree")
                    WorktreeGoneNext.NOTHING ->
                        YuyuStrings.t("This session's worktree and its branch were removed, so it can't continue.")
                    null -> null
                }
                if (next != null) {
                    Spacer(Modifier.height(4.dp))
                    Text(text = next, style = YuyuType.facts, color = colors.ink2)
                }
            }
        }
        if (isFailed || isSettingUp) {
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (isFailed) {
                    YuyuButton(
                        text = YuyuStrings.t("Retry"),
                        onClick = onRetry,
                        style = YuyuButtonStyle.Primary,
                        icon = YuyuIcon.Refresh,
                        enabled = !busy,
                        compact = true,
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Skip"),
                        onClick = onSkip,
                        style = YuyuButtonStyle.Subtle,
                        icon = YuyuIcon.Skip,
                        enabled = !busy,
                        compact = true,
                    )
                }
                YuyuButton(
                    text = YuyuStrings.t("View log"),
                    onClick = onViewLog,
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Terminal,
                    enabled = !busy,
                    compact = true,
                )
            }
        }
    }
}

@Composable
internal fun ControlNoteRow(
    entry: ControlNoteEntry,
    agentName: String? = null,
) {
    val colors = Palette.colors
    val agent = agentName?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("The agent")
    val surfaceName = when (entry.surface) {
        ControlSurface.BROWSER -> YuyuStrings.t("Browser")
        ControlSurface.DEVICE -> YuyuStrings.t("Device")
        ControlSurface.TERMINAL -> YuyuStrings.t("Terminal")
        ControlSurface.COMPUTER -> YuyuStrings.t("Computer")
    }
    val text = when (val ev = entry.event) {
        is ControlNoteEntry.Event.HandedBack -> YuyuStrings.tf(
            "%@ handed back after %@",
            surfaceName,
            formatShortDuration(ev.durationMs),
        )
        is ControlNoteEntry.Event.Paused -> YuyuStrings.tf(
            "Paused while you used %@",
            ev.app,
        )
        is ControlNoteEntry.Event.Used -> when (entry.surface) {
            ControlSurface.TERMINAL -> YuyuStrings.tf("%@ started using your terminal %@", agent, ev.name)
            ControlSurface.BROWSER -> YuyuStrings.tf("%@ started using your tab %@", agent, ev.name)
            ControlSurface.DEVICE, ControlSurface.COMPUTER -> YuyuStrings.tf("%@ started using %@", agent, ev.name)
        }
        is ControlNoteEntry.Event.Other -> "$surfaceName · ${ev.kind}"
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(colors.subtle)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Hand, size = 12.dp, tint = colors.ink3)
            Text(text = text, style = YuyuType.tag, color = colors.ink3)
        }
    }
}

@Composable
internal fun GitEventRow(
    entry: GitEntry,
    onOpenUrl: (String) -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .then(if (!entry.url.isNullOrBlank()) Modifier.clickable { onOpenUrl(entry.url!!) } else Modifier),
        backgroundColor = colors.subtle,
        borderColor = colors.line,
        cornerRadius = 12.dp,
        padding = PaddingValues(horizontal = 12.dp, vertical = 9.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(
                icon = if (entry.event.contains("pr", ignoreCase = true)) YuyuIcon.Pr else YuyuIcon.Commit,
                size = 15.dp,
                tint = colors.ok,
            )
            val headline = when {
                !entry.commits.isNullOrEmpty() -> YuyuStrings.tf("Committed %lld changes", entry.commits!!.size)
                !entry.branch.isNullOrBlank() -> "${entry.event} · ${entry.branch}"
                !entry.upstream.isNullOrBlank() -> YuyuStrings.tf("Pushed to %@", entry.upstream!!)
                else -> entry.event
            }
            Text(
                text = headline,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                modifier = Modifier.weight(1f),
            )
            if (!entry.url.isNullOrBlank()) {
                YuyuIconView(icon = YuyuIcon.External, size = 13.dp, tint = colors.control)
            }
        }
        entry.commits?.take(3)?.forEach { commit ->
            Spacer(Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(commit.oid.take(7), style = YuyuType.code.copy(fontSize = 11.5.sp), color = colors.control)
                Text(
                    commit.subject,
                    style = YuyuType.facts,
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
internal fun ArtifactRow(
    entry: ArtifactEntry,
    host: HostModel,
    onNavigate: (AppRoute) -> Unit,
    sessionId: String? = null,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    val connected = hostState.linkVisual == HostLinkVisual.Online

    var artifact by remember(entry.artifactId) { mutableStateOf<ArtifactSummary?>(null) }
    var gonePermanently by remember(entry.artifactId) { mutableStateOf(false) }
    var restoring by remember(entry.artifactId) { mutableStateOf(false) }
    var refreshNonce by remember(entry.artifactId) { mutableIntStateOf(0) }

    LaunchedEffect(entry.artifactId, connected, entry.version, refreshNonce) {
        if (!connected) return@LaunchedEffect
        runCatching {
            val live = host.client.artifacts(deleted = false).firstOrNull { it.id == entry.artifactId }
            if (live != null) {
                artifact = live
                gonePermanently = false
            } else {
                val trashed = host.client.artifacts(deleted = true).firstOrNull { it.id == entry.artifactId }
                if (trashed != null) {
                    artifact = trashed
                    gonePermanently = false
                } else {
                    artifact = null
                    gonePermanently = true
                }
            }
        }
    }

    val isWriting = (sessionId != null && artifact?.editing?.contains(sessionId) == true) ||
        entry.action.equals("writing", ignoreCase = true)
    val deletedAt = artifact?.deletedAt
    val isDeleted = deletedAt != null || gonePermanently
    val kind = artifact?.kind ?: ArtifactKind.WEB
    val (kindIcon, kindTint, kindBg, kindLabel) = when (kind) {
        ArtifactKind.DOCUMENT -> arrayOf(YuyuIcon.Doc, colors.info, colors.infoTint, YuyuStrings.t("Document"))
        ArtifactKind.SLIDES -> arrayOf(YuyuIcon.Slides, colors.violet, colors.violetTint, YuyuStrings.t("Slides"))
        ArtifactKind.SHEET -> arrayOf(YuyuIcon.Table, colors.ok, colors.successTint, YuyuStrings.t("Sheet"))
        ArtifactKind.CANVAS -> arrayOf(YuyuIcon.Board, colors.ok, colors.successTint, YuyuStrings.t("Canvas"))
        ArtifactKind.WEB -> arrayOf(YuyuIcon.Artifacts, colors.control, colors.primaryBg, YuyuStrings.t("Page"))
    }
    val typedIcon = kindIcon as YuyuIcon
    val typedTint = kindTint as Color
    val typedBg = kindBg as Color
    val typedLabel = kindLabel as String

    val borderColor = when {
        isWriting -> colors.control.copy(alpha = 0.45f)
        else -> colors.line
    }

    val daysLeft = remember(deletedAt) {
        if (deletedAt == null) null
        else {
            val retentionMs = 30.0 * 86_400_000.0
            val remain = ((deletedAt + retentionMs) - System.currentTimeMillis()).coerceAtLeast(0.0)
            (remain / 86_400_000.0).toInt().coerceAtLeast(1)
        }
    }

    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .alpha(if (isDeleted) 0.65f else 1f)
            .clickable(enabled = !isDeleted) { onNavigate(AppRoute.Artifact(host.id, entry.artifactId)) },
        backgroundColor = colors.card,
        borderColor = borderColor,
        cornerRadius = 14.dp,
        padding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (isDeleted) colors.subtle else typedBg),
                contentAlignment = Alignment.Center,
            ) {
                if (isWriting) {
                    DotMatrix(size = 14.dp, color = colors.control, animated = true)
                } else {
                    YuyuIconView(
                        icon = typedIcon,
                        size = 16.dp,
                        tint = if (isDeleted) colors.ink3 else typedTint,
                    )
                }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = artifact?.title?.takeIf { it.isNotBlank() }
                        ?: entry.title.ifBlank { YuyuStrings.t("Artifact") },
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val normalizedAction = entry.action.lowercase(Locale.ROOT)
                val isUpdateAction = normalizedAction == "update" || normalizedAction == "updated"
                val meta = when {
                    isWriting -> "$typedLabel · ${YuyuStrings.t("Writing…")}"
                    gonePermanently -> YuyuStrings.t("Deleted permanently")
                    deletedAt != null -> YuyuStrings.tf("Deleted · %lld days left", daysLeft ?: 30)
                    isUpdateAction && (entry.version ?: 0) > 1 -> {
                        val v = entry.version!!
                        "$typedLabel · ${YuyuStrings.tf("Updated · v%lld → v%lld", v - 1, v)}"
                    }
                    else -> buildList {
                        add(typedLabel)
                        val verb = when (normalizedAction) {
                            "create", "created" -> YuyuStrings.t("Created")
                            "update", "updated" -> YuyuStrings.t("Updated")
                            "restore", "restored" -> YuyuStrings.t("Restored")
                            "delete", "deleted" -> YuyuStrings.t("Deleted")
                            else -> entry.action.takeIf { it.isNotBlank() }
                        }
                        if (verb != null) add(verb)
                        entry.version?.let { add("v$it") }
                    }.joinToString(" · ")
                }
                Text(
                    text = meta,
                    style = YuyuType.facts,
                    color = if (isWriting) colors.control else colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (deletedAt != null && !gonePermanently) {
                YuyuButton(
                    text = YuyuStrings.t("Restore"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    loading = restoring,
                    enabled = connected && !restoring,
                    onClick = {
                        restoring = true
                        scope.launch {
                            runCatching { host.client.undeleteArtifact(entry.artifactId) }
                            restoring = false
                            refreshNonce++
                        }
                    },
                )
            } else if (!isDeleted) {
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
            }
        }
    }
}

@Composable
internal fun TaskDeliveryCard(
    entry: TaskDeliveryEntry,
    host: HostModel,
    projectFolder: String,
    onNavigate: (AppRoute) -> Unit,
    onOpenUrl: (String) -> Unit,
    onToast: (String) -> Unit = {},
    projectRoots: List<String> = emptyList(),
    onContinue: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val hostUi by host.state.collectAsState()
    val scope = rememberCoroutineScope()
    val isDone = entry.status == TaskDeliveryEntry.Status.DONE
    val headIcon = when (entry.status) {
        TaskDeliveryEntry.Status.DONE -> YuyuIcon.CheckCircle
        TaskDeliveryEntry.Status.DROPPED -> YuyuIcon.MinusCircle
        TaskDeliveryEntry.Status.CANCELLED -> YuyuIcon.XCircle
    }
    val headIconTint = if (isDone) colors.success else colors.ink3
    val endedLabel = when (entry.status) {
        TaskDeliveryEntry.Status.DONE -> YuyuStrings.t("Workflow returned")
        TaskDeliveryEntry.Status.DROPPED -> YuyuStrings.t("Workflow ended early")
        TaskDeliveryEntry.Status.CANCELLED -> YuyuStrings.t("Workflow stopped")
    }
    val taskSummary = remember(hostUi.tasks, entry.taskId) { hostUi.tasks.firstOrNull { it.id == entry.taskId } }
    val factsText = YuyuStrings.tf("%lld steps · %@", entry.steps, formatShortDuration(entry.durationMs))

    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        backgroundColor = if (isDone) colors.successTint else colors.subtle,
        borderColor = if (isDone) colors.successEdge else colors.line,
        cornerRadius = 18.dp,
        padding = PaddingValues(horizontal = 13.dp, vertical = 12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { onNavigate(AppRoute.Task(TaskRef(host.id, entry.taskId))) },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = headIcon, size = 18.dp, tint = headIconTint)
            Text(
                text = buildAnnotatedString {
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = colors.threadInk)) {
                        append(endedLabel)
                    }
                    append(" · ")
                    withStyle(SpanStyle(color = colors.threadText)) {
                        append(factsText)
                    }
                },
                style = YuyuType.body.copy(fontSize = 14.5.sp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(1.dp),
            ) {
                Text(
                    text = if (isDone) YuyuStrings.t("View result") else YuyuStrings.t("Open record"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.primaryInk,
                )
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.primaryInk)
            }
        }

        val conclusion = entry.conclusion?.takeIf { it.isNotBlank() } ?: when {
            isDone -> YuyuStrings.tf("Completed %lld steps.", entry.steps)
            entry.deliverables.isEmpty() && (taskSummary?.at ?: 1) == 1 && entry.status == TaskDeliveryEntry.Status.CANCELLED ->
                YuyuStrings.t("Stopped right away. No outputs yet.")
            else -> YuyuStrings.tf("Stopped at step %lld “%@”. All work is kept.", taskSummary?.at ?: 1,
                taskSummary?.workflowStep?.name ?: entry.title)
        }
        Text(conclusion, style = YuyuType.body, color = colors.threadInk)
        val branch = taskSummary?.branch?.takeIf { it.isNotBlank() }
        if (entry.deliverables.isNotEmpty() || branch != null) {
            Spacer(Modifier.height(8.dp))
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                entry.deliverables.forEach { d ->
                    val (ic, title, click) = when (d) {
                        is TaskDeliveryEntry.Deliverable.PullRequest -> Triple(YuyuIcon.Pr, d.url) { onOpenUrl(d.url) }
                        is TaskDeliveryEntry.Deliverable.Document -> Triple(YuyuIcon.Doc, d.title) {
                            onNavigate(AppRoute.Artifact(host.id, d.artifactId))
                        }
                        is TaskDeliveryEntry.Deliverable.File -> Triple(
                            YuyuIcon.File,
                            d.title.ifBlank { deliverableFileDisplayName(d.path) },
                        ) {
                            openDeliverableFile(
                                hostId = host.id,
                                projectPath = projectFolder,
                                rawPath = d.path,
                                onNavigate = onNavigate,
                                onError = onToast,
                                projectRoots = projectRoots,
                            )
                        }
                        is TaskDeliveryEntry.Deliverable.Link -> Triple(YuyuIcon.Link, d.title.ifBlank { d.url }) {
                            onOpenUrl(d.url)
                        }
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(9.dp))
                            .background(colors.card.copy(alpha = 0.72f))
                            .clickable(onClick = click)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(icon = ic, size = 15.dp, tint = colors.iconInk)
                        Text(
                            text = title,
                            style = YuyuType.facts,
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.faint)
                    }
                }
                if (branch != null) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 4.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Branch, size = 14.dp, tint = colors.iconInk)
                        Text(
                            text = branch,
                            style = YuyuType.code.copy(fontSize = 12.5.sp),
                            color = colors.threadText,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }

        if (entry.heldForUser == true) {
            Text(YuyuStrings.t("Nothing started automatically. Waiting for you."), style = YuyuType.facts, color = colors.ink2)
        }
        if (onContinue != null) {
            Text(if (isDone) YuyuStrings.t("Continue chatting") else YuyuStrings.t("Start again"),
                Modifier.clickable(onClick = onContinue).padding(vertical = 8.dp), color = colors.primaryInk)
        }

        // Agent-written workflow block (`TaskDeliveryWritten` in iOS `TaskDelivery.swift`)
        val written = entry.written
        if (written != null) {
            val agentName = remember(hostUi.agents, written.agentId) {
                hostUi.agents.firstOrNull { it.id == written.agentId }?.name ?: written.agentId
            }
            var saved by remember(entry.taskId) { mutableStateOf(false) }
            var busy by remember(entry.taskId) { mutableStateOf(false) }
            val canPublish = rememberPublishingAccount(host, hostUi) != null
            var publishRequested by remember(entry.taskId) { mutableStateOf(entry.publishAsked != null) }
            var writtenSteps by remember(entry.taskId) { mutableStateOf<List<String>>(emptyList()) }
            var errorMessage by remember(entry.taskId) { mutableStateOf<String?>(null) }

            LaunchedEffect(entry.taskId) {
                val view = runCatching { host.client.task(entry.taskId) }.getOrNull()
                if (view != null) {
                    val localeKey = if (YuyuStrings.isChinese()) "zh-CN" else "en"
                    writtenSteps = view.workflow.steps.map { view.workflow.stepName(it.id, localeKey) }
                    val library = runCatching { host.client.workflows() }.getOrNull()
                    if (library != null && view.workflowHash.isNotBlank()) {
                        saved = library.any { it.hash == view.workflowHash }
                    }
                }
            }

            Spacer(Modifier.height(10.dp))
            HorizontalDivider(thickness = 0.5.dp, color = if (isDone) colors.successEdge else colors.line)
            Spacer(Modifier.height(10.dp))

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = YuyuStrings.tf("%@ wrote this workflow for this task, and it worked:", agentName),
                    style = YuyuType.facts,
                    color = colors.threadText,
                )
                if (writtenSteps.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        writtenSteps.forEachIndexed { idx, stepLabel ->
                            if (idx > 0) {
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 11.dp, tint = colors.ink3)
                            }
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(9.dp))
                                    .background(colors.card.copy(alpha = 0.85f))
                                    .border(0.5.dp, colors.line, RoundedCornerShape(9.dp))
                                    .padding(horizontal = 8.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                AgentMark(agentId = written.agentId, size = 13.dp)
                                Text(
                                    text = stepLabel,
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuButton(
                        text = if (saved) {
                            YuyuStrings.t("In my workflows")
                        } else {
                            YuyuStrings.t("Save as my workflow")
                        },
                        icon = if (saved) YuyuIcon.Check else YuyuIcon.Bookmark,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = !saved && !busy,
                        onClick = {
                            if (busy || saved) return@YuyuButton
                            busy = true
                            errorMessage = null
                            scope.launch {
                                runCatching {
                                    host.client.saveTaskWorkflow(entry.taskId)
                                    saved = true
                                    onToast(YuyuStrings.t("Saved to your library"))
                                }.onFailure { err ->
                                    errorMessage = err.message ?: YuyuStrings.t("Something went wrong")
                                }
                                busy = false
                            }
                        },
                        modifier = Modifier.weight(1f),
                    )
                    if (canPublish) YuyuButton(
                        text = YuyuStrings.t("Publish to the Marketplace"),
                        icon = YuyuIcon.Marketplace,
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = !busy,
                        onClick = {
                            if (busy) return@YuyuButton
                            busy = true
                            errorMessage = null
                            scope.launch {
                                runCatching {
                                    host.client.publishTaskWorkflow(entry.taskId)
                                    publishRequested = true
                                    onToast(YuyuStrings.t("Publish request sent"))
                                }.onFailure { err ->
                                    errorMessage = err.message ?: YuyuStrings.t("Something went wrong")
                                }
                                busy = false
                            }
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
                if (canPublish && publishRequested) {
                    Text(
                        text = YuyuStrings.tf(
                            "%@ is making it general first; publishing waits for you in its card.",
                            agentName,
                        ),
                        style = YuyuType.tag,
                        color = colors.threadFaint,
                    )
                }
                if (!errorMessage.isNullOrBlank()) {
                    Text(
                        text = errorMessage!!,
                        style = YuyuType.tag,
                        color = colors.dangerStrong,
                    )
                }
            }
        }
    }
}

@Composable
internal fun PluginDenialCard(entry: PluginDenialEntry) {
    val colors = Palette.colors
    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        backgroundColor = colors.warningTint,
        borderColor = colors.line,
        cornerRadius = 12.dp,
        padding = PaddingValues(11.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Puzzle, size = 15.dp, tint = colors.warning)
            SelectionContainer(modifier = Modifier.weight(1f)) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = YuyuStrings.tf("%@ blocked %@", entry.plugin, entry.request),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    if (entry.reason.isNotBlank()) {
                        Text(text = entry.reason, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }
        }
    }
}

@Composable
internal fun TurnEndRow(
    entry: TurnEndEntry,
    onEditCancelledTurn: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val showCancelledEdit = entry.stopReason == StopReason.CANCELLED && onEditCancelledTurn != null
    if (entry.stopReason == StopReason.END_TURN && entry.durationMs < 1500.0) return
    val reasonLabel = when (entry.stopReason) {
        StopReason.END_TURN -> null
        StopReason.CANCELLED -> YuyuStrings.t("Stopped")
        StopReason.MAX_TOKENS -> YuyuStrings.t("Reached max tokens")
        StopReason.MAX_TURN_REQUESTS -> YuyuStrings.t("Reached turn limit")
        StopReason.REFUSAL -> YuyuStrings.t("Refused")
    }
    val text = listOfNotNull(reasonLabel, formatShortDuration(entry.durationMs)).joinToString(" · ")
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = text, style = YuyuType.tag, color = colors.threadFaint)
        if (showCancelledEdit) {
            Text(
                text = YuyuStrings.t("Edit"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(onClick = onEditCancelledTurn)
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
    }
}

/** Under a turn that ended normally though the agent gave nothing; [onRetry] is null when it cannot be sent again. */
@Composable
internal fun EmptyReplyRow(
    sending: Boolean,
    enabled: Boolean,
    error: String?,
    onRetry: (() -> Unit)?,
) {
    val colors = Palette.colors
    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp),
        cornerRadius = 14.dp,
        padding = PaddingValues(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            YuyuIconView(icon = YuyuIcon.Info, size = 16.dp, tint = colors.ink3)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(text = YuyuStrings.t("The agent returned nothing."), style = YuyuType.facts, color = colors.ink2)
                if (onRetry != null && error != null) {
                    Text(text = error, style = YuyuType.facts, color = colors.dangerStrong)
                }
            }
            if (onRetry != null) {
                YuyuButton(
                    text = YuyuStrings.t("Retry"),
                    onClick = onRetry,
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    loading = sending,
                    enabled = enabled,
                )
            }
        }
    }
}

/** Says that the agent returned nothing in the turn that ended at [endId], when it did. */
@Composable
internal fun EmptyReplyUnderTurn(
    endId: String,
    state: SessionUiState,
    archived: Boolean,
    isOnline: Boolean,
    onRetry: (String) -> Unit,
) {
    val reply = state.emptyReplies[endId] ?: return
    val press = state.emptyReplyRetry?.takeIf { it.endId == endId }
    EmptyReplyRow(
        sending = press?.sending == true,
        enabled = isOnline && state.canRetryEmptyReply(endId),
        error = press?.error,
        onRetry = if (reply.retryable && !archived) ({ onRetry(endId) }) else null,
    )
}

@Composable
internal fun UnsupportedRow(
    kind: String,
    computerName: String? = null,
) {
    val colors = Palette.colors
    val hostLabel = computerName?.takeIf { it.isNotBlank() }
    val dashedStroke = remember {
        Stroke(
            width = 2.5f,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f), 0f),
        )
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(colors.subtle)
            .drawBehind {
                drawRoundRect(
                    color = colors.lineStrong,
                    cornerRadius = CornerRadius(14.dp.toPx(), 14.dp.toPx()),
                    style = dashedStroke,
                )
            }
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Computer, size = 16.dp, tint = colors.ink3)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = if (hostLabel != null) {
                    YuyuStrings.tf("Shown only on %@", hostLabel)
                } else {
                    YuyuStrings.tf("Unsupported entry (%@)", kind)
                },
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink2,
            )
            Text(
                text = if (hostLabel != null) {
                    YuyuStrings.tf("This app can't show this entry (%@). Open the session on %@ to see it.", kind, hostLabel)
                } else {
                    YuyuStrings.t("This app can't show this entry yet.")
                },
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }
    }
}

// ============================================================================
// 5. 全部 15 种请求条目在对话流中的历史状态与未回答高亮卡片
// ============================================================================

@Composable
internal fun ThreadRequestTimelineCard(
    entry: ThreadEntry,
    onJumpToPendingRequest: (requestId: String) -> Unit,
    onUndoMemory: (String) -> Unit,
    onUndoSettings: (String) -> Unit,
    liveBotRequests: List<com.anzhiyu.yuyucode.kit.model.BotRequest> = emptyList(),
) {
    val pending = entry.toPendingRequest { requestId ->
        liveBotRequests.firstOrNull { it.id == requestId }?.delivery
    }
    CompositionLocalProvider(
        LocalAnswerSent provides (pending != null && LocalGivenAnswers.current.hides(pending)),
    ) {
        RequestEntryCard(entry, pending, onJumpToPendingRequest, onUndoMemory, onUndoSettings, liveBotRequests)
    }
}

@Composable
private fun RequestEntryCard(
    entry: ThreadEntry,
    pending: ThreadRequest?,
    onJumpToPendingRequest: (requestId: String) -> Unit,
    onUndoMemory: (String) -> Unit,
    onUndoSettings: (String) -> Unit,
    liveBotRequests: List<com.anzhiyu.yuyucode.kit.model.BotRequest>,
) {
    when (entry) {
        is ThreadEntry.Tool -> {
            val t = entry.entry
            t.unansweredEnd?.let { end ->
                RequestTimelineCardFrame(
                    icon = YuyuIcon.ChatQuestion,
                    title = questionEndText(end),
                    detail = t.questionLine,
                    statusText = null,
                    tone = HistoryTone.Neutral,
                    device = null,
                    onFocusPending = null,
                )
                return
            }
            val waitingFor = t.permission
                ?.takeIf { p ->
                    t.permissionResult == null && t.planVersion == null && t.question.isNullOrBlank() &&
                        p.plan == null && p.questions.isNullOrEmpty() && p.elicitation == null && t.elicitation == null
                }
                ?.let { buildPermissionRequestPresentation(t, it.reason) }
            val (statusLabel, tone, device, subtitle) = when (val res = t.permissionResult) {
                is PermissionResult.Answered -> {
                    val allowed = res.kind.allows
                    val label = when (res.optionId) {
                        KETTU_ALLOW_BOT_MCP_OPTION_ID -> YuyuStrings.t("Always allowed for this Bot")
                        KETTU_ALLOW_SESSION_OPTION_ID -> YuyuStrings.t("Allowed in this session")
                        else -> res.details?.shownName ?: if (allowed) YuyuStrings.t("Allowed") else YuyuStrings.t("Denied")
                    }
                    val extra = buildList {
                        res.details?.note?.takeIf { it.isNotBlank() }?.let { add(it) }
                        res.details?.questions?.forEach { q ->
                            if (q.answered && !q.answer.isNullOrBlank()) add("${q.question}: ${q.answer}")
                        }
                        res.details?.fields?.forEach { f -> add("${f.title}: ${f.value}") }
                    }.joinToString("\n")
                    Quad(label, if (allowed) HistoryTone.Positive else HistoryTone.Negative, res.details?.device, extra)
                }
                PermissionResult.Cancelled -> Quad(YuyuStrings.t("Cancelled"), HistoryTone.Neutral, null, "")
                PermissionResult.Withdrawn -> Quad(YuyuStrings.t("Withdrawn"), HistoryTone.Neutral, null, "")
                null -> Quad(
                    YuyuStrings.t("Waiting for you"),
                    HistoryTone.Waiting,
                    null,
                    waitingFor?.let { it.detail }
                        ?: t.rawInput
                        ?: t.description.orEmpty(),
                )
            }
            RequestTimelineCardFrame(
                icon = when {
                    t.planVersion != null || t.permission?.plan != null -> YuyuIcon.Plan
                    !t.question.isNullOrBlank() || !t.permission?.questions.isNullOrEmpty() -> YuyuIcon.ChatQuestion
                    t.elicitation != null || t.permission?.elicitation != null -> YuyuIcon.Mcp
                    else -> toolKindIcon(t.toolKind)
                },
                title = waitingFor?.let { it.toolName ?: YuyuStrings.t(it.actionTagKey) }
                    ?: t.label?.takeIf { it.isNotBlank() }
                    ?: t.displayTitle,
                detail = subtitle,
                statusText = statusLabel,
                tone = tone,
                device = device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.DeviceAccess -> {
            val e = entry.entry
            val (label, tone) = when (e.decision) {
                DeviceAccessEntry.Answer.SESSION -> YuyuStrings.t("Allowed this session") to HistoryTone.Positive
                DeviceAccessEntry.Answer.ALWAYS -> YuyuStrings.t("Always allowed") to HistoryTone.Positive
                DeviceAccessEntry.Answer.DENY -> YuyuStrings.t("Denied") to HistoryTone.Negative
                DeviceAccessEntry.Answer.TIMEOUT -> YuyuStrings.t("Timed out") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Phone,
                title = YuyuStrings.tf("Device access · %@", e.deviceName),
                detail = if (e.revoked == true) YuyuStrings.t("Access revoked") else "",
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.ProjectMcp -> {
            val e = entry.entry
            val declared = e.items.orEmpty()
            val files = e.files.orEmpty()
            val selfRun = e.selfRun.orEmpty()
            val itemNames = if (declared.isNotEmpty()) {
                declared.map { "${it.kind}: ${it.target}" }
            } else {
                e.servers.map { it.name }
            }
            val detailParts = buildList {
                if (itemNames.isNotEmpty()) add(itemNames.joinToString(", "))
                if (files.isNotEmpty()) add(YuyuStrings.tf("From %@", files.joinToString(", ")))
                if (selfRun.isNotEmpty()) add(YuyuStrings.tf("Run directly by the agent: %@", selfRun.joinToString(", ")))
            }
            if (e.notice == true) {
                RequestTimelineCardFrame(
                    icon = YuyuIcon.Mcp,
                    title = YuyuStrings.t("Project config active"),
                    detail = detailParts.joinToString("\n"),
                    statusText = YuyuStrings.t("Configured by project"),
                    tone = HistoryTone.Neutral,
                    device = e.device,
                    onFocusPending = null,
                )
            } else {
                val isTrustCard = e.folderTrust == true || e.instructions == true
                val (label, tone) = when (e.decision) {
                    ProjectMcpEntry.Answer.USE, ProjectMcpEntry.Answer.ALL -> if (isTrustCard) {
                        YuyuStrings.t("Folder trusted") to HistoryTone.Positive
                    } else if (e.decision == ProjectMcpEntry.Answer.ALL) {
                        YuyuStrings.t("Allowed all") to HistoryTone.Positive
                    } else {
                        YuyuStrings.t("Allowed") to HistoryTone.Positive
                    }
                    ProjectMcpEntry.Answer.SKIP -> (if (isTrustCard) YuyuStrings.t("Folder not trusted") else YuyuStrings.t("Skipped")) to HistoryTone.Neutral
                    ProjectMcpEntry.Answer.TIMEOUT -> YuyuStrings.t("Timed out") to HistoryTone.Neutral
                    null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
                }
                val pres = com.anzhiyu.yuyucode.android.ui.requests.buildProjectMcpPresentation(e)
                val tlIcon = when {
                    e.folderTrust == true -> YuyuIcon.FolderOpen
                    e.instructions == true -> YuyuIcon.File
                    else -> YuyuIcon.Mcp
                }
                val tlTitle = if (isTrustCard) {
                    pres.title
                } else {
                    val itemCount = if (declared.isNotEmpty()) declared.size else e.servers.size
                    YuyuStrings.tf("%lld project MCP servers", itemCount)
                }
                val tlDetail = listOfNotNull(
                    pres.explanation?.takeIf { isTrustCard },
                    detailParts.joinToString("\n").takeIf { it.isNotBlank() },
                ).joinToString("\n")
                RequestTimelineCardFrame(
                    icon = tlIcon,
                    title = tlTitle,
                    detail = tlDetail,
                    statusText = label,
                    tone = tone,
                    device = e.device,
                    onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
                )
            }
        }

        is ThreadEntry.HostRequest -> {
            val e = entry.entry
            val (icon, title) = when (val s = e.subject) {
                is HostRequestEntry.Subject.Site -> YuyuIcon.Globe to YuyuStrings.tf("Open %@", s.origin)
                is HostRequestEntry.Subject.App -> YuyuIcon.Browser to YuyuStrings.tf("Use %@", s.name)
                HostRequestEntry.Subject.ComputerSetup -> YuyuIcon.Computer to YuyuStrings.t("Computer control setup")
            }
            val (label, tone) = when (e.answer) {
                HostRequestEntry.Answer.SESSION -> YuyuStrings.t("Allowed this session") to HistoryTone.Positive
                HostRequestEntry.Answer.PROJECT -> YuyuStrings.t("Allowed for project") to HistoryTone.Positive
                HostRequestEntry.Answer.ALWAYS -> YuyuStrings.t("Always allowed") to HistoryTone.Positive
                HostRequestEntry.Answer.READY -> YuyuStrings.t("Ready") to HistoryTone.Positive
                HostRequestEntry.Answer.DENY, HostRequestEntry.Answer.DECLINED -> YuyuStrings.t("Denied") to HistoryTone.Negative
                HostRequestEntry.Answer.TIMEOUT -> YuyuStrings.t("Timed out") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = icon,
                title = title,
                detail = "",
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.Memory -> {
            val e = entry.entry
            val (label, tone) = when (e.status) {
                MemoryWriteEntry.Status.PROPOSED -> YuyuStrings.t("Waiting for you (board)") to HistoryTone.Waiting
                MemoryWriteEntry.Status.ACCEPTED, MemoryWriteEntry.Status.WRITTEN -> YuyuStrings.t("Remembered") to HistoryTone.Positive
                MemoryWriteEntry.Status.DECLINED -> YuyuStrings.t("Skipped") to HistoryTone.Neutral
                MemoryWriteEntry.Status.UNDONE -> YuyuStrings.t("Undone") to HistoryTone.Neutral
            }
            val detailParts = buildList {
                if (e.layer == MemoryWriteEntry.Layer.GLOBAL && e.status == MemoryWriteEntry.Status.PROPOSED) {
                    add(YuyuStrings.t("Global memory always asks"))
                } else if (e.layer == MemoryWriteEntry.Layer.BOT && e.status == MemoryWriteEntry.Status.PROPOSED) {
                    add(YuyuStrings.t("Bot memory · proposed from an outside chat"))
                }
                e.draft?.description?.takeIf { it.isNotBlank() }?.let(::add)
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Brain,
                title = e.title,
                detail = detailParts.joinToString("\n"),
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
                trailingAction = if (e.status == MemoryWriteEntry.Status.ACCEPTED && !e.undo.isNullOrBlank()) {
                    YuyuStrings.t("Undo") to { onUndoMemory(e.id) }
                } else null,
            )
        }

        is ThreadEntry.ControlAsk -> {
            val e = entry.entry
            val (label, tone) = when (e.outcome) {
                ControlAskEntry.Outcome.DONE -> YuyuStrings.t("Done") to HistoryTone.Positive
                ControlAskEntry.Outcome.SKIPPED -> YuyuStrings.t("Skipped") to HistoryTone.Neutral
                ControlAskEntry.Outcome.ENDED -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                null -> YuyuStrings.t("Your turn") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Hand,
                title = e.target?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Human step requested"),
                detail = e.reason,
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.ProjectHooks -> {
            val e = entry.entry
            val (label, tone) = when (e.decision) {
                ProjectHooksEntry.Answer.USE -> YuyuStrings.t("Allowed") to HistoryTone.Positive
                ProjectHooksEntry.Answer.ALL -> YuyuStrings.t("Allowed all") to HistoryTone.Positive
                ProjectHooksEntry.Answer.SKIP -> YuyuStrings.t("Skipped") to HistoryTone.Neutral
                ProjectHooksEntry.Answer.TIMEOUT -> YuyuStrings.t("Timed out") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Wrench,
                title = YuyuStrings.tf("%lld project hooks", e.hooks.size),
                detail = e.hooks.joinToString(", ") { it.event },
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.ProblemReport -> {
            val e = entry.entry
            val (label, tone) = when (val o = e.outcome) {
                is ProblemReportEntry.Outcome.Sent -> YuyuStrings.tf("Sent · report %@", o.reportId) to HistoryTone.Positive
                ProblemReportEntry.Outcome.Saved -> YuyuStrings.t("Saved locally") to HistoryTone.Positive
                ProblemReportEntry.Outcome.Skipped -> YuyuStrings.t("Not sent") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you (board)") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Bug,
                title = e.title,
                detail = e.details,
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.MarketPublish -> {
            val e = entry.entry
            val (label, tone) = when (val o = e.outcome) {
                MarketPublishEntry.Outcome.Publishing -> YuyuStrings.t("Publishing…") to HistoryTone.Waiting
                MarketPublishEntry.Outcome.Unlisting -> YuyuStrings.t("Unlisting…") to HistoryTone.Waiting
                MarketPublishEntry.Outcome.Deleting -> YuyuStrings.t("Deleting…") to HistoryTone.Waiting
                is MarketPublishEntry.Outcome.Published -> YuyuStrings.tf("Published %@ v%@", o.handle, o.version) to HistoryTone.Positive
                is MarketPublishEntry.Outcome.Held -> YuyuStrings.tf("Held for review · v%@", o.version) to HistoryTone.Neutral
                MarketPublishEntry.Outcome.Unlisted -> YuyuStrings.t("Unlisted") to HistoryTone.Neutral
                MarketPublishEntry.Outcome.Deleted -> YuyuStrings.t("Deleted") to HistoryTone.Positive
                is MarketPublishEntry.Outcome.Failed -> YuyuStrings.t("Failed") to HistoryTone.Negative
                MarketPublishEntry.Outcome.Later -> when (e.action) {
                    MarketPublishEntry.Action.DELETE -> YuyuStrings.t("Not deleted")
                    MarketPublishEntry.Action.UNLIST -> YuyuStrings.t("Kept listed")
                    MarketPublishEntry.Action.PUBLISH -> YuyuStrings.t("Not now")
                } to HistoryTone.Neutral
                MarketPublishEntry.Outcome.Expired -> YuyuStrings.t("Expired") to HistoryTone.Neutral
                MarketPublishEntry.Outcome.Ended, MarketPublishEntry.Outcome.Interrupted -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                is MarketPublishEntry.Outcome.Other -> o.kind to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you (board)") to HistoryTone.Waiting
            }
            val extraDetail = when (val o = e.outcome) {
                is MarketPublishEntry.Outcome.Held -> buildList {
                    o.holdReason?.takeIf { it.isNotBlank() }?.let { add(localizedHoldReason(it)) }
                    if (o.findings.isNotEmpty()) {
                        add(o.findings.joinToString("\n") { it.message.ifBlank { it.rule } })
                    }
                }.joinToString("\n").ifBlank { e.item.description }
                is MarketPublishEntry.Outcome.Failed -> o.problems.joinToString("\n") { it.message }
                    .ifBlank { e.item.description }
                else -> e.item.description
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Marketplace,
                title = e.item.visibleName,
                detail = extraDetail,
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.ExtensionChange -> {
            val e = entry.entry
            val outcome = e.outcome
            val (status, tone) = when {
                e.waits -> "Waiting for you" to HistoryTone.Waiting
                outcome == null -> "Approved" to HistoryTone.Positive
                outcome.kind == "declined" -> "Declined" to HistoryTone.Negative
                outcome.kind == "expired" -> "Expired" to HistoryTone.Neutral
                outcome.kind == "ended" -> "Withdrawn" to HistoryTone.Neutral
                outcome.kind == "failed" -> "Failed" to HistoryTone.Negative
                outcome.kind != "done" -> outcome.kind to HistoryTone.Neutral
                outcome.undone -> "Undone" to HistoryTone.Neutral
                outcome.stale -> "Changed again" to HistoryTone.Neutral
                outcome.needsSetup.isNotEmpty() -> "Needs setup" to HistoryTone.Positive
                e.install != null -> "Installed" to HistoryTone.Positive
                else -> "Applied" to HistoryTone.Positive
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Marketplace,
                title = e.heading(),
                detail = outcome?.message ?: e.previewRows().joinToString("\n") { (label, value) -> "$label · $value" },
                statusText = YuyuStrings.t(status),
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.SettingsChange -> {
            val e = entry.entry
            val (label, tone) = when (val o = e.outcome) {
                is SettingsChangeEntry.Outcome.Changed -> if (o.undone) {
                    YuyuStrings.t("Undone") to HistoryTone.Neutral
                } else {
                    YuyuStrings.t("Changed") to HistoryTone.Positive
                }
                SettingsChangeEntry.Outcome.Declined -> YuyuStrings.t("Kept") to HistoryTone.Neutral
                SettingsChangeEntry.Outcome.Expired -> YuyuStrings.t("Expired") to HistoryTone.Neutral
                SettingsChangeEntry.Outcome.Ended -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                is SettingsChangeEntry.Outcome.Failed -> YuyuStrings.t("Failed") to HistoryTone.Negative
                null -> YuyuStrings.t("Waiting for you (board)") to HistoryTone.Waiting
            }
            val canUndo = (e.outcome as? SettingsChangeEntry.Outcome.Changed)?.let { !it.undone && !it.stale } == true
            RequestTimelineCardFrame(
                icon = YuyuIcon.Settings,
                title = YuyuStrings.tf("Settings (%lld)", e.items.size),
                detail = e.items.joinToString("\n") { "${it.name}: ${it.from.text} → ${it.to.text}" },
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
                trailingAction = if (canUndo) YuyuStrings.t("Undo") to { onUndoSettings(e.id) } else null,
            )
        }

        is ThreadEntry.SurfaceAccess -> {
            val e = entry.entry
            val isTerminal = e.surface == SurfaceAccessEntry.Surface.TERMINAL
            val isRename = isTerminal && !e.rename.isNullOrBlank()
            val upload = if (!isTerminal) e.browserUpload else null
            val isBrowserTarget = !isTerminal && e.browserTarget == true
            val (label, tone) = when (e.decision) {
                SurfaceAccessEntry.Answer.ALLOW -> when {
                    upload != null -> YuyuStrings.t("Upload allowed")
                    isRename -> YuyuStrings.t("Renamed")
                    else -> YuyuStrings.t("Allowed")
                } to HistoryTone.Positive
                SurfaceAccessEntry.Answer.DENY -> when {
                    upload != null -> YuyuStrings.t("Upload denied")
                    isRename -> YuyuStrings.t("Kept name")
                    else -> YuyuStrings.t("Denied")
                } to HistoryTone.Negative
                SurfaceAccessEntry.Answer.TIMEOUT -> YuyuStrings.t("Timed out") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = when {
                    upload != null -> YuyuIcon.Upload
                    isRename -> YuyuIcon.Rename
                    isTerminal -> YuyuIcon.Terminal
                    else -> YuyuIcon.Browser
                },
                title = when {
                    upload != null -> YuyuStrings.t("Upload local files")
                    isBrowserTarget -> YuyuStrings.t("Switch to your browser")
                    isRename -> YuyuStrings.t("Rename terminal")
                    else -> e.targetName
                },
                detail = when {
                    upload != null -> buildList {
                        add(upload.url)
                        if (upload.files.isNotEmpty()) {
                            add(upload.files.joinToString(", ") { it.path.substringAfterLast('/') })
                        }
                    }.joinToString("\n")
                    isBrowserTarget -> e.targetName
                    isRename -> "${e.targetName} → ${e.rename}"
                    e.revoked == true -> YuyuStrings.t("Access revoked")
                    else -> ""
                },
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.BotTargetAccess -> {
            val e = entry.entry
            val (label, tone) = when (e.outcome) {
                is com.anzhiyu.yuyucode.kit.model.BotTargetAccessOutcome.Allowed -> YuyuStrings.t("Allowed") to HistoryTone.Positive
                com.anzhiyu.yuyucode.kit.model.BotTargetAccessOutcome.Declined -> YuyuStrings.t("Declined") to HistoryTone.Negative
                com.anzhiyu.yuyucode.kit.model.BotTargetAccessOutcome.Expired -> YuyuStrings.t("Expired") to HistoryTone.Neutral
                com.anzhiyu.yuyucode.kit.model.BotTargetAccessOutcome.Ended -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            val handoffSummary = e.handoff?.let {
                com.anzhiyu.yuyucode.android.ui.requests.buildBotTargetAccessCardSummary(e)
            }
            RequestTimelineCardFrame(
                icon = if (handoffSummary != null) YuyuIcon.Bot else YuyuIcon.FolderOpen,
                title = handoffSummary?.title
                    ?: e.requestedProjectName?.takeIf { it.isNotBlank() }
                    ?: e.hostName.ifBlank { YuyuStrings.t("Target access") },
                detail = handoffSummary?.handoffText ?: e.reason,
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.BotSshAccess -> {
            val e = entry.entry
            val (label, tone) = when (e.outcome) {
                is com.anzhiyu.yuyucode.kit.model.BotSshAccessOutcome.Allowed -> YuyuStrings.t("Allowed") to HistoryTone.Positive
                com.anzhiyu.yuyucode.kit.model.BotSshAccessOutcome.Declined -> YuyuStrings.t("Declined") to HistoryTone.Negative
                com.anzhiyu.yuyucode.kit.model.BotSshAccessOutcome.Expired -> YuyuStrings.t("Expired") to HistoryTone.Neutral
                com.anzhiyu.yuyucode.kit.model.BotSshAccessOutcome.Ended -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Terminal,
                title = e.serverLabel(),
                detail = e.reason.ifBlank { e.endpoint },
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.BotWorkRequest -> {
            val e = entry.entry
            val (label, tone) = when {
                e.waits -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
                e.permissionResult is PermissionResult.Answered -> YuyuStrings.t("Allowed") to HistoryTone.Positive
                else -> YuyuStrings.t("Ended") to HistoryTone.Neutral
            }
            val waitingFor = if (e.waits) botWorkPermission(e)?.let(::buildPermissionRequestPresentation) else null
            RequestTimelineCardFrame(
                icon = YuyuIcon.Bot,
                title = waitingFor?.let { it.toolName ?: YuyuStrings.t(it.actionTagKey) }
                    ?: e.displayTitle.ifBlank { e.workSessionTitle.ifBlank { YuyuStrings.t("Work approval") } },
                detail = waitingFor?.let { it.detail } ?: e.reason.orEmpty(),
                statusText = label,
                tone = tone,
                device = null,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.BotChannelReply -> {
            val e = entry.entry
            val (label, tone) = when (e.state) {
                com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry.State.WAITING -> YuyuStrings.t("Waiting for review") to HistoryTone.Waiting
                com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry.State.SENT -> YuyuStrings.t("Sent") to HistoryTone.Positive
                com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry.State.KEPT -> YuyuStrings.t("Kept") to HistoryTone.Neutral
                com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry.State.FAILED -> YuyuStrings.t("Failed") to HistoryTone.Negative
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Send,
                title = e.chatTitle?.takeIf { it.isNotBlank() } ?: e.channelTitle.ifBlank { YuyuStrings.t("Channel reply") },
                detail = e.body,
                statusText = label,
                tone = tone,
                device = null,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.BotReceipt -> {
            val e = entry.entry
            val firstTitle = e.jobs.firstOrNull()?.title?.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("Dispatched")
            RequestTimelineCardFrame(
                icon = YuyuIcon.Bot,
                title = firstTitle,
                detail = e.jobs.joinToString(" · ") { it.projectName.ifBlank { it.title } },
                statusText = YuyuStrings.t("Dispatched"),
                tone = HistoryTone.Neutral,
                device = null,
                onFocusPending = null,
            )
        }

        is ThreadEntry.BotNotice -> {
            val e = entry.entry
            RequestTimelineCardFrame(
                icon = YuyuIcon.Bot,
                title = e.sourceLabel.ifBlank { YuyuStrings.t("External notice") },
                detail = e.asked.ifBlank { e.job.title },
                statusText = e.job.status.rawValue,
                tone = HistoryTone.Neutral,
                device = null,
                onFocusPending = null,
            )
        }

        is ThreadEntry.BotEvent -> {
            val e = entry.entry
            val label = when (e.event) {
                com.anzhiyu.yuyucode.kit.model.BotEventEntry.EventKind.PAUSED -> YuyuStrings.t("Paused")
                com.anzhiyu.yuyucode.kit.model.BotEventEntry.EventKind.RESUMED -> YuyuStrings.t("Resumed")
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Bot,
                title = e.botName.ifBlank { YuyuStrings.t("Bot") },
                detail = "",
                statusText = label,
                tone = HistoryTone.Neutral,
                device = null,
                onFocusPending = null,
            )
        }

        is ThreadEntry.BotDelivery -> {
            val e = entry.entry
            val d = liveBotRequests.firstOrNull { it.id == e.requestId }?.delivery ?: e.delivery
            val (label, tone) = when {
                d.waits -> YuyuStrings.t("Waiting for you (board)") to HistoryTone.Waiting
                d.isPassed -> YuyuStrings.t("Continued in chat") to HistoryTone.Neutral
                d.steps.any { it.state == com.anzhiyu.yuyucode.kit.model.BotDeliveryStepState.FAILED } ->
                    YuyuStrings.t("Failed") to HistoryTone.Negative
                else -> YuyuStrings.t("Done") to HistoryTone.Positive
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Bot,
                title = e.title.ifBlank { e.projectName.ifBlank { YuyuStrings.t("Code delivery") } },
                detail = d.summary,
                statusText = label,
                tone = tone,
                device = null,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.SshAccess -> {
            val e = entry.entry
            val (label, tone) = when (val o = e.outcome) {
                is SshAccessOutcome.Granted -> if (o.revoked == true) {
                    YuyuStrings.t("Revoke SSH lease") to HistoryTone.Neutral
                } else {
                    YuyuStrings.t("Allowed") to HistoryTone.Positive
                }
                SshAccessOutcome.Denied -> YuyuStrings.t("Declined") to HistoryTone.Negative
                SshAccessOutcome.Expired -> YuyuStrings.t("Expired") to HistoryTone.Neutral
                SshAccessOutcome.Ended -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                null -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.ServerStack,
                title = sshAccessHeadline(e),
                detail = e.reason.ifBlank { e.targets.joinToString(", ") { it.alias } },
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.SshExec -> {
            val e = entry.entry
            val (label, tone) = when (e.phase) {
                SshExecPhase.PENDING_EXEC,
                SshExecPhase.PENDING_ROLLOUT,
                -> YuyuStrings.t("Waiting for you") to HistoryTone.Waiting
                SshExecPhase.CANARY_RUNNING,
                SshExecPhase.ROLLING,
                -> YuyuStrings.t("Running") to HistoryTone.Waiting
                SshExecPhase.SETTLED -> when (val o = e.outcome) {
                    is SshExecOutcome.Finished -> if (o.kind == "done") {
                        YuyuStrings.t("Done") to HistoryTone.Positive
                    } else {
                        YuyuStrings.t("Failed") to HistoryTone.Negative
                    }
                    SshExecOutcome.Denied -> YuyuStrings.t("Declined") to HistoryTone.Negative
                    SshExecOutcome.Expired -> YuyuStrings.t("Expired") to HistoryTone.Neutral
                    SshExecOutcome.Ended, null -> YuyuStrings.t("Ended") to HistoryTone.Neutral
                }
            }
            RequestTimelineCardFrame(
                icon = YuyuIcon.Terminal,
                title = sshExecHeadline(e),
                detail = e.command,
                statusText = label,
                tone = tone,
                device = e.device,
                onFocusPending = pending?.let { { onJumpToPendingRequest(it.id) } },
            )
        }

        is ThreadEntry.SshAlert -> {
            val e = entry.entry
            RequestTimelineCardFrame(
                icon = YuyuIcon.Alert,
                title = e.alias.ifBlank { e.endpoint.ifBlank { YuyuStrings.t("SSH alert") } },
                detail = e.endpoint,
                statusText = YuyuStrings.t("SSH alert"),
                tone = HistoryTone.Negative,
                device = null,
                onFocusPending = null,
            )
        }

        else -> Unit
    }
}

@Composable
internal fun WorkflowSuggestionTimelineCard(
    suggestion: WorkflowSuggestion,
    host: HostModel,
    onJumpToPendingRequest: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val (label, tone) = when (suggestion.answer) {
        WorkflowSuggestion.Answer.Waiting -> YuyuStrings.t("Waiting for you (board)") to HistoryTone.Waiting
        is WorkflowSuggestion.Answer.Starting -> YuyuStrings.t("Starting…") to HistoryTone.Waiting
        is WorkflowSuggestion.Answer.Started -> YuyuStrings.t("Started") to HistoryTone.Positive
        is WorkflowSuggestion.Answer.Saved -> YuyuStrings.t("Saved") to HistoryTone.Positive
        WorkflowSuggestion.Answer.Declined,
        WorkflowSuggestion.Answer.NotSaved,
        -> YuyuStrings.t("Declined") to HistoryTone.Neutral
        is WorkflowSuggestion.Answer.Failed -> YuyuStrings.t("Failed") to HistoryTone.Negative
        is WorkflowSuggestion.Answer.Superseded,
        is WorkflowSuggestion.Answer.Revoked,
        WorkflowSuggestion.Answer.Unknown,
        -> YuyuStrings.t("Workflow") to HistoryTone.Neutral
    }
    val startedTaskId = (suggestion.answer as? WorkflowSuggestion.Answer.Started)?.taskId
    RequestTimelineCardFrame(
        icon = YuyuIcon.Workflow,
        title = suggestion.title?.takeIf { it.isNotBlank() } ?: suggestion.workflow.name,
        detail = if (suggestion.purpose == WorkflowSuggestion.Purpose.START && startedTaskId == null) {
            suggestion.task + "\n" + YuyuStrings.t("Starts separately. This conversation stays here.")
        } else suggestion.task,
        statusText = label,
        tone = tone,
        device = suggestion.device,
        onFocusPending = if (suggestion.answer is WorkflowSuggestion.Answer.Waiting) {
            { onJumpToPendingRequest(suggestion.id) }
        } else null,
        trailingAction = startedTaskId?.takeIf { it.isNotBlank() }?.let { tid ->
            YuyuStrings.t("Open task") to { onNavigate(AppRoute.Task(TaskRef(host.id, tid))) }
        },
    )
}

private enum class HistoryTone { Waiting, Positive, Negative, Neutral }

/** Why a question ended with no answer. */
private fun questionEndText(end: QuestionEnd): String = when (end) {
    QuestionEnd.CANCELLED -> YuyuStrings.t("You cancelled this question")
    QuestionEnd.INTERRUPTED -> YuyuStrings.t("Interrupted: the agent or Kettu stopped before an answer")
    QuestionEnd.REPLACED -> YuyuStrings.t("Replaced by a new message")
}

@Composable
private fun RequestTimelineCardFrame(
    icon: YuyuIcon,
    title: String,
    detail: String,
    statusText: String?,
    tone: HistoryTone,
    device: FromDevice?,
    onFocusPending: (() -> Unit)?,
    trailingAction: Pair<String, () -> Unit>? = null,
) {
    if (tone == HistoryTone.Waiting && LocalAnswerSent.current) {
        RequestTimelineCardFrame(
            icon = icon,
            title = title,
            detail = detail,
            statusText = YuyuStrings.t("Sending…"),
            tone = HistoryTone.Neutral,
            device = device,
            onFocusPending = null,
            trailingAction = trailingAction,
        )
        return
    }
    val colors = Palette.colors
    val isWaiting = tone == HistoryTone.Waiting
    val badgeColor = when (tone) {
        HistoryTone.Waiting -> colors.att
        HistoryTone.Positive -> colors.ok
        HistoryTone.Negative -> colors.dangerStrong
        HistoryTone.Neutral -> colors.ink3
    }
    val badgeBg = when (tone) {
        HistoryTone.Waiting -> colors.attTint
        HistoryTone.Positive -> colors.successTint
        HistoryTone.Negative -> colors.dangerTint
        HistoryTone.Neutral -> colors.subtle
    }

    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 5.dp)
            .then(
                if (isWaiting) {
                    Modifier.border(1.dp, colors.attRing, RoundedCornerShape(14.dp))
                } else {
                    Modifier
                },
            )
            .then(if (onFocusPending != null) Modifier.clickable(onClick = onFocusPending) else Modifier),
        backgroundColor = colors.card,
        borderColor = if (isWaiting) colors.attRing else colors.line,
        cornerRadius = 14.dp,
        padding = PaddingValues(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (isWaiting) {
                AttentionDot(size = 7.dp, modifier = Modifier.padding(top = 4.dp))
            }
            YuyuIconView(
                icon = icon,
                size = 15.dp,
                tint = badgeColor,
                modifier = Modifier.padding(top = 2.dp),
            )
            Text(
                text = title,
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                softWrap = true,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (statusText != null) {
                YuyuTag(text = statusText, color = badgeColor, background = badgeBg)
            }
        }
        if (detail.isNotBlank()) {
            Spacer(Modifier.height(5.dp))
            Text(
                text = detail,
                style = YuyuType.facts,
                color = colors.ink2,
                softWrap = true,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (device != null || trailingAction != null || onFocusPending != null) {
            Spacer(Modifier.height(6.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (device != null) {
                    Text(
                        text = YuyuStrings.tf("Answered on %@", device.name),
                        style = YuyuType.tag,
                        color = colors.faint,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                if (onFocusPending != null) {
                    Text(
                        text = YuyuStrings.t("Answer below"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.att,
                    )
                } else if (trailingAction != null) {
                    Text(
                        text = trailingAction.first,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable(onClick = trailingAction.second)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }
    }
}

// ============================================================================
// 6. ContentRef rendering (images, image attachments, audio/video, links, chips)
// ============================================================================

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SentImageAttachmentsRow(
    attachments: List<Attachment>,
    sessionId: String,
    host: HostModel,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    onLongClick: (() -> Unit)? = null,
) {
    val single = attachments.size == 1
    FlowRow(
        modifier = Modifier.widthIn(max = 316.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        attachments.forEach { attachment ->
            AttachmentImageTile(
                attachment = attachment,
                sessionId = sessionId,
                host = host,
                width = if (single) 168.dp else 102.dp,
                height = if (single) 126.dp else 102.dp,
                onOpenImage = onOpenImage,
                onLongClick = onLongClick,
            )
        }
    }
}

@Composable
private fun ContentRefPreview(
    ref: ContentRef,
    sessionId: String,
    host: HostModel,
    onOpenFile: (String) -> Unit,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
) {
    when (ref) {
        is ContentRef.Image -> {
            InlineImageTile(
                ref = ref,
                sessionId = sessionId,
                host = host,
                onOpenImage = onOpenImage,
            )
        }
        is ContentRef.Audio -> ThreadAudioPlayerCard(
            ref = ref,
            sessionId = sessionId,
            host = host,
        )
        is ContentRef.Video -> ThreadVideoPlayerCard(
            ref = ref,
            sessionId = sessionId,
            host = host,
        )
        is ContentRef.Link -> {
            val isWeb = ref.uri.startsWith("http://", ignoreCase = true) ||
                ref.uri.startsWith("https://", ignoreCase = true)
            SmallRefChip(
                icon = if (isWeb) YuyuIcon.Globe else YuyuIcon.File,
                label = ref.name.ifBlank {
                    if (isWeb) ref.uri.substringAfterLast('/') else deliverableFileDisplayName(ref.uri)
                },
                siteUrl = if (isWeb) ref.uri else null,
                onClick = { onOpenFile(ref.uri) },
            )
        }
        is ContentRef.AttachmentRef -> {
            val att = ref.attachment
            if (att.canOpenInImageViewer()) {
                AttachmentImageTile(
                    attachment = att,
                    sessionId = sessionId,
                    host = host,
                    width = 148.dp,
                    height = 108.dp,
                    onOpenImage = onOpenImage,
                )
            } else {
                SmallRefChip(
                    icon = if (att.isImageAttachment()) YuyuIcon.Image else YuyuIcon.Attach,
                    label = att.name,
                )
            }
        }
        is ContentRef.Terminal -> SmallRefChip(icon = YuyuIcon.Terminal, label = ref.name)
        is ContentRef.Page -> SmallRefChip(icon = YuyuIcon.Browser, label = ref.name)
        is ContentRef.Device -> SmallRefChip(icon = YuyuIcon.Phone, label = ref.name)
        is ContentRef.Plugin -> SmallRefChip(icon = YuyuIcon.Puzzle, label = "@${ref.mention.word}")
        is ContentRef.Unsupported -> SmallRefChip(icon = YuyuIcon.Attach, label = ref.label)
    }
}

@Composable
private fun InlineImageTile(
    ref: ContentRef.Image,
    sessionId: String,
    host: HostModel,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
) {
    val hostState by host.state.collectAsState()
    val connected = hostState.linkVisual == HostLinkVisual.Online
    val item = remember(ref) { ConversationImage.Inline(ref) }
    val cacheKey = remember(host.id, sessionId, ref.blob) {
        ref.blob?.takeIf { it.isNotBlank() }?.let { imageBlobCacheKey(host.id, sessionId, it) }
    }
    var fullBytes by remember(item.stableKey, cacheKey) {
        mutableStateOf(item.previewBytes() ?: cacheKey?.let { sessionBlobCache.get(it) })
    }
    var loading by remember(item.stableKey) { mutableStateOf(false) }
    var failed by remember(item.stableKey) { mutableStateOf(false) }
    var retryNonce by remember(item.stableKey) { mutableIntStateOf(0) }

    LaunchedEffect(item.stableKey, connected, retryNonce) {
        if (fullBytes != null) return@LaunchedEffect
        val needsRemote = !ref.blob.isNullOrBlank()
        if (!needsRemote) {
            failed = item.previewBytes() == null
            return@LaunchedEffect
        }
        if (!connected) {
            fullBytes = keptConversationImageBytes(host, sessionId, item)
            return@LaunchedEffect
        }
        loading = true
        failed = false
        runCatching { loadConversationImageBytes(host, sessionId, item) }
            .onSuccess {
                fullBytes = it
                failed = false
            }
            .onFailure {
                failed = true
            }
        loading = false
    }
    val canOpen = fullBytes != null || !ref.blob.isNullOrBlank()
    if (canOpen) {
        ThreadImageThumbnail(
            previewBytes = fullBytes,
            cacheKey = "thumb:${item.stableKey}",
            label = YuyuStrings.t("Image"),
            width = 148.dp,
            height = 108.dp,
            loading = loading && fullBytes == null,
            failed = failed && fullBytes == null,
            onRetry = { retryNonce++ },
            onClick = { onOpenImage(item, fullBytes) },
        )
    } else {
        SmallRefChip(icon = YuyuIcon.Image, label = YuyuStrings.t("Image"))
    }
}

@Composable
private fun AttachmentImageTile(
    attachment: Attachment,
    sessionId: String,
    host: HostModel,
    width: Dp,
    height: Dp,
    onOpenImage: (ConversationImage, ByteArray?) -> Unit,
    onLongClick: (() -> Unit)? = null,
) {
    val hostState by host.state.collectAsState()
    val connected = hostState.linkVisual == HostLinkVisual.Online
    val item = remember(attachment) { ConversationImage.Attached(attachment) }
    val thumbBytes = remember(attachment.id, attachment.thumb) { decodeImageDataUrl(attachment.thumb) }
    val blobCacheKey = remember(host.id, sessionId, attachment.blob, attachment.id) {
        when {
            !attachment.blob.isNullOrBlank() -> imageBlobCacheKey(host.id, sessionId, attachment.blob!!)
            attachment.id.isNotBlank() -> attachmentReadCacheKey(host.id, attachment.id)
            else -> null
        }
    }
    var fullBytes by remember(item.stableKey, blobCacheKey) {
        mutableStateOf(blobCacheKey?.let { sessionBlobCache.get(it) })
    }
    var loading by remember(item.stableKey) { mutableStateOf(false) }
    var failed by remember(item.stableKey) { mutableStateOf(false) }
    var retryNonce by remember(item.stableKey) { mutableIntStateOf(0) }

    // Fetch full bytes reactively whenever host comes online and no embedded thumbnail is present.
    LaunchedEffect(item.stableKey, thumbBytes != null, connected, retryNonce) {
        if (thumbBytes == null && fullBytes == null && !connected) {
            fullBytes = keptConversationImageBytes(host, sessionId, item)
        } else if (thumbBytes == null && fullBytes == null) {
            loading = true
            failed = false
            runCatching { loadConversationImageBytes(host, sessionId, item) }
                .onSuccess {
                    fullBytes = it
                    failed = false
                }
                .onFailure {
                    failed = true
                }
            loading = false
        }
    }

    val displayedBytes = thumbBytes ?: fullBytes
    ThreadImageThumbnail(
        previewBytes = displayedBytes,
        cacheKey = "thumb:${item.stableKey}:${if (thumbBytes != null) "t" else "f"}",
        label = attachment.name.ifBlank { YuyuStrings.t("Image") },
        width = width,
        height = height,
        loading = loading && displayedBytes == null,
        failed = failed && displayedBytes == null,
        onRetry = { retryNonce++ },
        onClick = {
            val cachedFull = fullBytes ?: blobCacheKey?.let { sessionBlobCache.get(it) }
            onOpenImage(item, cachedFull)
        },
        onLongClick = onLongClick,
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ThreadImageThumbnail(
    previewBytes: ByteArray?,
    cacheKey: String,
    label: String,
    width: Dp,
    height: Dp,
    loading: Boolean = false,
    failed: Boolean = false,
    onRetry: (() -> Unit)? = null,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val density = LocalDensity.current
    val shape = RoundedCornerShape(14.dp)
    val targetWidthPx = remember(width, density) { with(density) { width.roundToPx().coerceAtLeast(1) } }
    val targetHeightPx = remember(height, density) { with(density) { height.roundToPx().coerceAtLeast(1) } }

    Box(
        modifier = Modifier
            .size(width = width, height = height)
            .clip(shape)
            .background(colors.subtle)
            .border(0.5.dp, colors.line, shape)
            .let { base ->
                if (failed && onRetry != null) {
                    base.clickable(onClick = onRetry)
                } else if (onLongClick != null) {
                    base.combinedClickable(onClick = onClick, onLongClick = onLongClick)
                } else {
                    base.clickable(onClick = onClick)
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        if (previewBytes != null) {
            val request = remember(context, previewBytes, cacheKey, targetWidthPx, targetHeightPx) {
                ImageRequest.Builder(context)
                    .data(previewBytes)
                    .memoryCacheKey(cacheKey)
                    .size(targetWidthPx, targetHeightPx)
                    .scale(Scale.FILL)
                    .crossfade(false)
                    .build()
            }
            AsyncImage(
                model = request,
                contentDescription = label,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(width = width, height = height),
            )
        } else if (loading) {
            Column(
                modifier = Modifier.padding(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                DotMatrix(size = 14.dp, color = colors.fox, animated = true)
                Text(
                    text = label,
                    style = YuyuType.tag.copy(fontSize = 11.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        } else if (failed) {
            Column(
                modifier = Modifier.padding(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Image, size = 18.dp, tint = colors.ink3)
                Text(
                    text = YuyuStrings.t("This picture can't be shown here."),
                    style = YuyuType.tag.copy(fontSize = 10.5.sp),
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
                if (onRetry != null) {
                    Text(
                        text = YuyuStrings.t("Retry"),
                        style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                    )
                }
            }
        } else {
            Column(
                modifier = Modifier.padding(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Image, size = 20.dp, tint = colors.ink2)
                Text(
                    text = label,
                    style = YuyuType.tag.copy(fontSize = 11.sp),
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
private fun SmallRefChip(
    icon: YuyuIcon,
    label: String,
    siteUrl: String? = null,
    onClick: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(colors.card)
            .border(0.5.dp, colors.line, RoundedCornerShape(8.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (!siteUrl.isNullOrBlank()) {
            SiteIconBadge(
                url = siteUrl,
                size = 13.dp,
                cornerRadius = 3.dp,
                fallbackIcon = icon,
                fallbackTint = colors.ink2,
            )
        } else {
            YuyuIconView(icon = icon, size = 12.dp, tint = colors.ink2)
        }
        Text(
            text = label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// ============================================================================
// 文本、工具名称与 GitHub 引用提取辅助工具
// ============================================================================

internal data class WorkGroupSummary(
    val primaryText: String,
    val failedCount: Int,
)

private val THOUGHT_BOLD_LEAD_REGEX = Regex("""^(?:\*\*|__)(.+?)(?:\*\*|__)""")

/** 提取思考条目的首行标题（1:1 对齐 iOS ThoughtEntry.title）。 */
private fun extractThoughtHeading(markdown: String): String {
    val trimmed = markdown.trim()
    if (trimmed.isEmpty()) return ""
    val lead = THOUGHT_BOLD_LEAD_REGEX.find(trimmed)?.groupValues?.getOrNull(1)
        ?: trimmed.lineSequence().firstOrNull { it.isNotBlank() }.orEmpty()
    return lead.filterNot { it in "*_`#>" }.trim().take(72)
}

/**
 * 1:1 复刻 iOS `WorkSummary.parts`：
 * 按工具类别生成语义化中英文汇总（如“运行了 2 条命令”“读取了 3 个文件，编辑了 1 个文件”），
 * 失败数单独返回供红字高亮展示，彻底避免“1 tool call”等中英混杂文案。
 */
internal fun buildWorkGroupSummary(steps: List<ThreadEntry>): WorkGroupSummary {
    val tools = steps.mapNotNull { (it as? ThreadEntry.Tool)?.entry }
    val memories = steps.mapNotNull { (it as? ThreadEntry.Memory)?.entry }
    val thoughts = steps.mapNotNull { (it as? ThreadEntry.Thought)?.entry }

    if (tools.isEmpty() && memories.isEmpty()) {
        val streaming = thoughts.any { it.streaming }
        if (streaming) return WorkGroupSummary(YuyuStrings.t("Thinking…"), 0)
        val totalMs = thoughts.sumOf { it.durationMs ?: 0.0 }
        val text = if (totalMs >= 1000.0) {
            YuyuStrings.tf("Thought for %lld s", (totalMs / 1000.0).toLong().coerceAtLeast(1L))
        } else {
            YuyuStrings.t("Thought")
        }
        return WorkGroupSummary(text, 0)
    }

    val sep = if (YuyuStrings.isChinese()) "，" else ", "
    val activeTools = tools.filter {
        it.status == ToolEntry.Status.IN_PROGRESS || it.status == ToolEntry.Status.PENDING
    }
    // 运行态优先展示当前正在执行的动作名（对齐 iOS WorkLine.summary）
    val liveTool = activeTools.lastOrNull()
    if (liveTool != null) {
        val label = humanizeToolTitle(liveTool)
        return WorkGroupSummary("$label…", tools.count { it.status == ToolEntry.Status.FAILED })
    }

    val doneTools = tools.filter {
        it.status != ToolEntry.Status.IN_PROGRESS &&
            it.status != ToolEntry.Status.PENDING &&
            it.status != ToolEntry.Status.FAILED
    }
    val failedCount = tools.count { it.status == ToolEntry.Status.FAILED }

    fun isEditKind(kind: ToolEntry.Kind): Boolean =
        kind == ToolEntry.Kind.EDIT || kind == ToolEntry.Kind.DELETE || kind == ToolEntry.Kind.MOVE

    val edited = doneTools.count { isEditKind(it.toolKind) }
    val readCount = doneTools.count { it.toolKind == ToolEntry.Kind.READ }
    val searchCount = doneTools.count { it.toolKind == ToolEntry.Kind.SEARCH }
    val execCount = doneTools.count { it.toolKind == ToolEntry.Kind.EXECUTE }
    val fetchCount = doneTools.count { it.toolKind == ToolEntry.Kind.FETCH }
    val otherCount = (doneTools.size - edited - readCount - searchCount - execCount - fetchCount).coerceAtLeast(0)

    val remembered = memories.count { it.action == MemoryWriteEntry.Action.REMEMBER }
    val updated = memories.count { it.action == MemoryWriteEntry.Action.UPDATE }
    val forgot = memories.count { it.action == MemoryWriteEntry.Action.FORGET }

    val parts = buildList {
        if (edited > 0) add(YuyuStrings.tf("edited ^[%lld file](inflect: true)", edited))
        if (readCount > 0) add(YuyuStrings.tf("read ^[%lld file](inflect: true)", readCount))
        if (searchCount > 0) add(YuyuStrings.tf("searched ^[%lld time](inflect: true)", searchCount))
        if (execCount > 0) add(YuyuStrings.tf("ran ^[%lld command](inflect: true)", execCount))
        if (fetchCount > 0) add(YuyuStrings.tf("fetched ^[%lld page](inflect: true)", fetchCount))
        if (otherCount > 0) add(YuyuStrings.tf("used ^[%lld tool](inflect: true)", otherCount))
        if (remembered > 0) add(YuyuStrings.tf("remembered ^[%lld memory](inflect: true)", remembered))
        if (updated > 0) add(YuyuStrings.tf("updated ^[%lld memory](inflect: true)", updated))
        if (forgot > 0) add(YuyuStrings.tf("forgot ^[%lld memory](inflect: true)", forgot))
    }

    val raw = if (parts.isNotEmpty()) {
        parts.joinToString(sep)
    } else if (tools.isNotEmpty() && failedCount == tools.size) {
        YuyuStrings.tf("ran ^[%lld step](inflect: true)", tools.size)
    } else {
        YuyuStrings.tf("%lld tool calls", tools.size.coerceAtLeast(1))
    }

    val capitalized = if (!YuyuStrings.isChinese() && raw.isNotEmpty()) {
        raw.replaceFirstChar { it.uppercaseChar() }
    } else {
        raw
    }
    return WorkGroupSummary(primaryText = capitalized, failedCount = failedCount)
}

/** 识别内置托管 SSH MCP 工具名（兼容 Claude/Codex/Pi/OpenCode/网关 `call_kettu_tool` 等多种前缀形式）。 */
private val KETTU_MCP_CLAUDE_REGEX = Regex("""^mcp__kettu__([a-z0-9_]+)$""")
private val KETTU_MCP_AGY_REGEX = Regex("""^mcp_kettu_([a-z0-9_]+)$""")
private val KETTU_MCP_COLON_REGEX = Regex("""^kettu\s*[:：]\s*([a-z0-9_]+)$""")
private val KETTU_MCP_OTHER_REGEX = Regex("""^kettu[_./]([a-z0-9_]+)$""")

private fun extractBuiltinKettuToolAndArgs(tool: ToolEntry): Pair<String, JsonObject?>? {
    val rawTitle = tool.title.trim()
    val parsedName = KETTU_MCP_CLAUDE_REGEX.matchEntire(rawTitle)?.groupValues?.get(1)
        ?: KETTU_MCP_AGY_REGEX.matchEntire(rawTitle)?.groupValues?.get(1)
        ?: KETTU_MCP_COLON_REGEX.matchEntire(rawTitle)?.groupValues?.get(1)
        ?: KETTU_MCP_OTHER_REGEX.matchEntire(rawTitle)?.groupValues?.get(1)
        ?: rawTitle.takeIf { it in BUILTIN_SSH_TOOL_TITLE_KEYS }
        ?: return null

    val outerArgs = parseToolRawInputJson(tool.rawInput)
    if (parsedName == "call_kettu_tool") {
        val innerTool = (outerArgs?.get("tool") as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
            ?: return null
        val innerArgs = outerArgs["arguments"] as? JsonObject
        return innerTool to innerArgs
    }
    return parsedName to outerArgs
}

private val BUILTIN_SSH_TOOL_TITLE_KEYS: Map<String, String> = mapOf(
    "ssh_list_servers" to "List managed SSH servers",
    "ssh_request_access" to "Request SSH access",
    "ssh_read_file" to "Read remote SSH file",
    "ssh_exec" to "Run SSH command",
)

private fun parseToolRawInputJson(rawInput: String?): JsonObject? {
    val trimmed = rawInput?.trim().orEmpty()
    if (!trimmed.startsWith("{")) return null
    return runCatching { YuyuJson.parseToJsonElement(trimmed) as? JsonObject }.getOrNull()
}

private fun jsonStringArg(obj: JsonObject?, key: String): String? {
    val prim = obj?.get(key) as? JsonPrimitive ?: return null
    val content = if (prim.isString) prim.content else prim.toString()
    return content.trim().takeIf { it.isNotEmpty() }
}

private fun jsonStringListArg(obj: JsonObject?, key: String, separator: String): String? {
    val arr = obj?.get(key) as? JsonArray ?: return null
    val parts = arr.mapNotNull { el ->
        val prim = el as? JsonPrimitive ?: return@mapNotNull null
        val content = if (prim.isString) prim.content else prim.toString()
        content.trim().takeIf { it.isNotEmpty() }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(separator)
}

/**
 * 解析 4 个内置托管 SSH MCP 工具的本地化标题与目标摘要，返回 `displayTitle to targetSummary`；
 * 非内置 SSH 工具返回 null。
 */
internal fun resolveBuiltinSshMcpTool(tool: ToolEntry): Pair<String, String?>? {
    val (toolName, args) = extractBuiltinKettuToolAndArgs(tool) ?: return null
    val titleKey = BUILTIN_SSH_TOOL_TITLE_KEYS[toolName] ?: return null
    val summary = when (toolName) {
        "ssh_list_servers" -> jsonStringArg(args, "group") ?: jsonStringArg(args, "query")
        "ssh_request_access" -> jsonStringListArg(args, "servers", ", ")
        "ssh_read_file" -> jsonStringArg(args, "path") ?: jsonStringArg(args, "server")
        "ssh_exec" -> jsonStringArg(args, "command")
            ?: tool.rawInput?.takeIf { !it.trimStart().startsWith("{") }?.lineSequence()
                ?.firstOrNull { it.isNotBlank() }?.trim()
        else -> null
    }
    return YuyuStrings.t(titleKey) to summary
}

internal fun humanizeToolTitle(tool: ToolEntry): String {
    ToolNames.ofMcp(tool)?.let { return it.name }
    resolveBuiltinSshMcpTool(tool)?.first?.let { return it }
    (tool.label?.takeIf { it.isNotBlank() } ?: tool.titleTemplate?.text)?.let { return it }
    val raw = tool.title.trim()
    PluginToolName.parse(raw)?.let { return "${it.plugin} · ${it.tool}" }
    return when {
        raw.startsWith("mcp__") -> raw.removePrefix("mcp__").replace("__", " · ").replace('_', ' ')
        else -> raw.ifEmpty { tool.toolKind.rawValue }
    }
}

internal fun toolTargetSummary(
    tool: ToolEntry,
    projectFolder: String,
    projectRoots: List<String> = emptyList(),
): String {
    ToolNames.ofMcp(tool, projectPath = projectFolder, projectRoots = projectRoots)?.let { return it.target.orEmpty() }
    resolveBuiltinSshMcpTool(tool)?.let { (_, summary) ->
        return summary.orEmpty()
    }
    val firstLoc = tool.locations.firstOrNull()?.path
    if (!firstLoc.isNullOrBlank()) return displayPathRelativeToProject(firstLoc, projectFolder, projectRoots)
    val firstDiff = (tool.content.firstOrNull { it is ToolContent.Diff } as? ToolContent.Diff)?.path
    if (!firstDiff.isNullOrBlank()) return displayPathRelativeToProject(firstDiff, projectFolder, projectRoots)
    return tool.rawInput?.lineSequence()?.firstOrNull { it.isNotBlank() }?.trim()?.take(60).orEmpty()
}

/**
 * Resolves [path] into a normalized `/`-separated relative path inside [projectFolder] (or any
 * additional root in [projectRoots]), returning `null` if [path] is outside all project roots,
 * traverses above a root, or is otherwise invalid for `files.read`.
 */
internal fun relativeToProject(
    path: String,
    projectFolder: String,
    projectRoots: List<String> = emptyList(),
): String? = resolveRelativeToProject(path, projectFolder, projectRoots)?.relativePath

/**
 * Resolves [path] against [projectFolder] and [projectRoots], returning both the matched root and
 * normalized `/`-separated relative path when inside project boundaries, or `null` otherwise.
 */
internal fun resolveRelativeToProject(
    path: String,
    projectFolder: String,
    projectRoots: List<String> = emptyList(),
): LocalFileLink.ResolvedProjectPath? {
    val roots = buildProjectRootCandidates(projectFolder, projectRoots)
    return LocalFileLink.resolveFileSystemPath(rawPath = path, projectRoots = roots)
}

/**
 * Formats [path] for compact UI display in tool chips, diff headers, tool target summaries, and
 * changes cards:
 * - Inside the primary [projectFolder]: normalized `/`-separated relative path (e.g. `src/Main.kt`).
 * - Inside a secondary root in [projectRoots]: `<rootName>/<relativePath>` to preserve root context.
 * - Outside all project roots: clean display path (never falsely prefix-stripped).
 */
internal fun displayPathRelativeToProject(
    path: String,
    projectFolder: String,
    projectRoots: List<String> = emptyList(),
): String {
    val trimmed = path.trim()
    if (trimmed.isEmpty()) return ""
    val roots = buildProjectRootCandidates(projectFolder, projectRoots)
    val resolved = LocalFileLink.resolveFileSystemPath(rawPath = trimmed, projectRoots = roots)
    if (resolved != null) {
        val primaryRoot = roots.firstOrNull()
        val isPrimary = primaryRoot != null && LocalFileLink.sameProjectRoot(resolved.root, primaryRoot)
        if (isPrimary) return resolved.relativePath
        val rootLabel = rootDisplayName(resolved.root)
        return if (rootLabel.isNotEmpty()) "$rootLabel/${resolved.relativePath}" else resolved.relativePath
    }
    return if (LocalFileLink.isFileUri(trimmed)) LocalFileLink.displayPath(trimmed) else trimmed
}

/**
 * Splits a display path into `(fileName, parentDir)` across both POSIX `/` and Windows `\` separators.
 */
internal fun splitDisplayFileNameAndParent(displayPath: String): Pair<String, String> {
    val trimmed = displayPath.trim()
    if (trimmed.isEmpty()) return "" to ""
    val sepIdx = maxOf(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    return when {
        sepIdx < 0 -> trimmed to ""
        sepIdx == 0 -> trimmed.substring(1) to trimmed.substring(0, 1)
        else -> trimmed.substring(sepIdx + 1) to trimmed.substring(0, sepIdx)
    }
}

private fun buildProjectRootCandidates(
    projectFolder: String,
    projectRoots: List<String>,
): List<String> = LocalFileLink.normalizeProjectRoots(
    buildList {
        if (projectFolder.isNotBlank()) add(projectFolder)
        addAll(projectRoots)
    },
)

private fun rootDisplayName(root: String): String {
    val withoutTrailing = root.trim().trimEnd('/', '\\')
    if (withoutTrailing.isEmpty()) return ""
    if (withoutTrailing.length == 2 && withoutTrailing[1] == ':') return withoutTrailing
    val lastSep = maxOf(withoutTrailing.lastIndexOf('/'), withoutTrailing.lastIndexOf('\\'))
    return if (lastSep >= 0) withoutTrailing.substring(lastSep + 1) else withoutTrailing
}

internal fun formatShortDuration(ms: Double): String {
    val sec = (ms / 1000.0).toLong().coerceAtLeast(0L)
    val isZh = YuyuStrings.isChinese()
    return when {
        sec < 1L -> "${ms.toInt()}ms"
        sec < 60L -> if (isZh) "${sec} 秒" else "${sec}s"
        else -> if (isZh) "${sec / 60L} 分 ${sec % 60L} 秒" else "${sec / 60L}m ${sec % 60L}s"
    }
}

/** 格式化运行中工具的实时耗时（按秒平稳推进，避免毫秒高频跳动）。 */
internal fun formatLiveElapsedDuration(elapsedMs: Long): String {
    val sec = (elapsedMs / 1_000L).coerceAtLeast(0L)
    val isZh = YuyuStrings.isChinese()
    return if (sec < 60L) {
        if (isZh) "${sec} 秒" else "${sec}s"
    } else {
        if (isZh) "${sec / 60L} 分 ${sec % 60L} 秒" else "${sec / 60L}m ${sec % 60L}s"
    }
}

private val FENCE_ONLY_LINE_REGEX = Regex("""^\s*`{3,}[A-Za-z0-9_+-]*\s*$""")
private val LABELED_FENCE_OPEN_REGEX = Regex("""^(`{3,})[A-Za-z0-9_+-]*\n""")

/**
 * 剥离工具 Markdown 输出外层的反引号代码围栏（同时兼容无语言标记与带语言标记围栏），
 * 用于折叠摘要尾行预览与展开态纯等宽输出展示。
 */
internal fun stripToolMarkdownFence(markdown: String): String {
    val unwrapped = unwrapFencedOutput(markdown)
    if (unwrapped !== markdown) return unwrapped
    val trimmed = markdown.trimEnd('\n')
    val match = LABELED_FENCE_OPEN_REGEX.find(trimmed) ?: return markdown
    val fence = match.groupValues[1]
    val suffix = "\n$fence"
    if (!trimmed.endsWith(suffix) || trimmed.length < match.value.length + suffix.length) {
        return markdown
    }
    return trimmed.substring(match.value.length, trimmed.length - suffix.length)
}

/**
 * 提取工具输出最新的 [maxLines]（默认 2）行非空尾行预览：
 * 自动剥离外层 Markdown 围栏反引号并跳过空白行与孤立围栏行，按原先后顺序返回。
 */
internal fun extractToolOutputTailPreview(
    content: List<ToolContent>,
    maxLines: Int = 2,
): List<String> {
    if (maxLines <= 0 || content.isEmpty()) return emptyList()
    val collected = ArrayList<String>(maxLines)
    for (idx in content.lastIndex downTo 0) {
        val block = content[idx] as? ToolContent.Markdown ?: continue
        val plain = stripToolMarkdownFence(block.markdown)
        if (plain.isBlank()) continue
        val lines = plain.split('\n')
        for (lineIdx in lines.lastIndex downTo 0) {
            val cleaned = lines[lineIdx].trimEnd('\r').trim()
            if (cleaned.isEmpty() || FENCE_ONLY_LINE_REGEX.matches(cleaned)) continue
            collected.add(cleaned)
            if (collected.size >= maxLines) break
        }
        if (collected.size >= maxLines) break
    }
    return collected.asReversed()
}

/** 格式化展开态工具输出：剥离外层代码围栏，超长时保留最新尾窗并在开头附省略提示。 */
internal fun formatExpandedToolOutput(markdown: String, maxChars: Int = 12_000): String {
    val plain = stripToolMarkdownFence(markdown).trimEnd('\n')
    if (plain.length <= maxChars) return plain
    return "…\n" + plain.takeLast(maxChars)
}

private fun formatByteSize(bytes: Int): String = when {
    bytes >= 1_048_576 -> String.format(Locale.US, "%.1f MB", bytes / 1_048_576.0)
    bytes >= 1024 -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
    else -> "$bytes B"
}

private val GITHUB_URL_REGEX = Regex("""https://(?:www\.)?github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/(?:pull|issues)/\d+""")

private fun extractGitHubReferences(markdown: String): List<GitHubReference> {
    val out = ArrayList<GitHubReference>()
    val seen = HashSet<String>()
    for (m in GITHUB_URL_REGEX.findAll(markdown)) {
        val ref = GitHubReference.fromUrl(m.value) ?: continue
        val key = "${ref.owner.lowercase()}/${ref.repo.lowercase()}#${ref.number}"
        if (seen.add(key)) out.add(ref)
    }
    for (mention in GitHubReference.mentions(markdown)) {
        val ref = mention.reference
        val key = "${ref.owner.lowercase()}/${ref.repo.lowercase()}#${ref.number}"
        if (seen.add(key)) out.add(ref)
    }
    return out
}

private val HTTP_URL_REGEX = Regex("""https?://[^\s<>()\[\]"'`]+""")

/** 从回复文本中提取命中已启用插件链接模式的 URL（去重、跳过已有 GitHub 卡片）。 */
internal fun extractPluginLinkMatches(
    markdown: String,
    sources: List<PluginRefSource>,
    excludedUrls: Set<String> = emptySet(),
    maxCount: Int = 4,
): List<MatchedPluginLink> {
    if (markdown.isBlank() || sources.isEmpty()) return emptyList()
    val linkSources = sources.filter { it.links.isNotEmpty() }
    if (linkSources.isEmpty()) return emptyList()

    val out = ArrayList<MatchedPluginLink>()
    val seen = HashSet<String>()
    for (match in HTTP_URL_REGEX.findAll(markdown)) {
        val raw = match.value.trimEnd('.', ',', ';', ':', '!', '?', ')', ']', '}', '\'', '"')
        if (raw.isEmpty() || raw in excludedUrls || !seen.add(raw)) continue
        var matched: MatchedPluginLink? = null
        outer@ for (plugin in linkSources) {
            for (decl in plugin.links) {
                if (decl.matches(raw)) {
                    matched = MatchedPluginLink(plugin = plugin, decl = decl, url = raw)
                    break@outer
                }
            }
        }
        if (matched != null) {
            out.add(matched)
            if (out.size >= maxCount) break
        }
    }
    return out
}

/**
 * [text] with its links, which [onLinkClick] opens, and [query] marked. It is drawn with
 * [artifactIconContent] in [linkColor].
 */
@Composable
internal fun rememberLinkedText(
    text: String,
    query: String,
    markColor: Color,
    linkColor: Color,
    onLinkClick: ((String) -> Unit)?,
): AnnotatedString {
    val nodes = remember(text) { parsePlainTextLinks(text) }
    val artifactTitles = artifactTitlesFor(nodes)
    return remember(nodes, artifactTitles, query, markColor, linkColor, onLinkClick) {
        buildLinkedText(text, nodes, artifactTitles, query, markColor, linkColor, onLinkClick)
    }
}

private fun buildLinkedText(
    text: String,
    nodes: List<InlineMdNode>,
    artifactTitles: Map<String, String>,
    query: String,
    markColor: Color,
    linkColor: Color,
    onLinkClick: ((String) -> Unit)?,
): AnnotatedString {
    val hasLinks = nodes.any { it is InlineMdNode.Link }
    if (!hasLinks && query.isBlank()) return AnnotatedString(text)
    return buildAnnotatedString {
        appendPlainTextLinks(nodes, linkColor, onLinkClick, artifactTitles)
        markMatches(query, markColor)
    }
}

/** Appends the words and links [parsePlainTextLinks] found in a sent message. */
internal fun AnnotatedString.Builder.appendPlainTextLinks(
    nodes: List<InlineMdNode>,
    linkColor: Color,
    onLinkClick: ((String) -> Unit)?,
    artifactTitles: Map<String, String> = emptyMap(),
) {
    val linkStyle = SpanStyle(color = linkColor)
    for (node in nodes) {
        when (node) {
            is InlineMdNode.Text -> append(node.text)
            is InlineMdNode.Link -> {
                if (onLinkClick != null) {
                    pushLink(
                        LinkAnnotation.Url(
                            url = node.url,
                            styles = TextLinkStyles(style = linkStyle),
                            linkInteractionListener = { onLinkClick(node.url) },
                        ),
                    )
                    appendLinkText(node, artifactTitles)
                    pop()
                } else {
                    withStyle(linkStyle) { appendLinkText(node, artifactTitles) }
                }
            }
            else -> Unit
        }
    }
}

/** Marks every place [query] stands at in the text so far. */
internal fun AnnotatedString.Builder.markMatches(query: String, markColor: Color) {
    if (query.isBlank()) return
    val plain = toString().lowercase(Locale.ROOT)
    val lowerQuery = query.lowercase(Locale.ROOT)
    var idx = plain.indexOf(lowerQuery)
    while (idx >= 0) {
        addStyle(SpanStyle(background = markColor), idx, idx + lowerQuery.length)
        idx = plain.indexOf(lowerQuery, idx + lowerQuery.length)
    }
}

private val KNOWN_TURN_FAILED_TITLES = setOf(
    "The turn failed",
    "本轮对话失败",
    "这一轮失败了",
)

/**
 * Re-localizes generic host-baked turn-failure notice titles into the active in-app language; any
 * other title is the text of its template, or as the host wrote it.
 */
internal fun localizeTurnFailedTitle(entry: NoticeEntry): String {
    val turnFailure = entry.cause == NoticeCauses.TURN_FAILED || entry.cause == null
    if (entry.severity == NoticeEntry.Severity.ERROR && turnFailure && entry.title in KNOWN_TURN_FAILED_TITLES) {
        val translated = YuyuStrings.t("The turn failed")
        return if (YuyuStrings.isChinese() && translated == "The turn failed") "本轮对话失败" else translated
    }
    return entry.shownTitle
}

/**
 * Maps known Marketplace review hold codes to localized user-facing copy, keeping unknown codes verbatim.
 */
internal fun localizedHoldReason(code: String): String {
    val trimmed = code.trim()
    val (en, zh) = when (trimmed) {
        "native_review" -> "Held for native code review" to "包含原生代码，需要人工审核"
        "script_review" -> "Held for script review" to "包含脚本代码，需要人工审核"
        "permission_review" -> "Held for permission review" to "请求敏感权限，需要人工审核"
        "scan_error" -> "Automated scan failed; held for manual review" to "安全扫描异常，已转人工审核"
        "scan_review" -> "Flagged by security scan; held for manual review" to "安全扫描命中风控项，需要人工审核"
        else -> return trimmed
    }
    val translated = YuyuStrings.t(en)
    return if (YuyuStrings.isChinese() && translated == en) zh else translated
}
