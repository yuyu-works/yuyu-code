package com.anzhiyu.yuyucode.android.ui.bots

import android.content.Context
import android.content.Intent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.share.PendingBotShareState
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.artifacts.ArtifactExportFormat
import com.anzhiyu.yuyucode.android.ui.artifacts.exportAndShareArtifact
import com.anzhiyu.yuyucode.android.ui.artifacts.shareArtifactPlainText
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItem
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.BotCollab
import com.anzhiyu.yuyucode.kit.model.BotDeliverable
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.BotHandoffEntry
import com.anzhiyu.yuyucode.kit.model.BotHandoffStatus
import com.anzhiyu.yuyucode.kit.model.BotHandoffView
import com.anzhiyu.yuyucode.kit.model.BotReassignParams
import com.anzhiyu.yuyucode.kit.model.BotReassignRef
import com.anzhiyu.yuyucode.kit.model.BotReassignResult
import com.anzhiyu.yuyucode.kit.model.BotReassignTarget
import com.anzhiyu.yuyucode.kit.model.BotReceiptEntry
import com.anzhiyu.yuyucode.kit.model.BotReceiptJob
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import java.io.File
import java.util.Locale
import kotlin.math.roundToInt

// ============================================================================
// Pure Personal Agent UI logic helpers (unit-tested in BotPersonalAgentLogicTest)
// ============================================================================

/** Request payload opened by [BotReassignSheet]. */
data class ReassignSheetRequest(
    val requestId: String? = null,
    val handoffId: String? = null,
    val jobTitle: String,
    val currentTargetBotId: String? = null,
)

/** Candidate Bot listed inside [BotReassignSheet]. */
internal data class ReassignCandidate(
    val bot: BotView,
    val isCurrent: Boolean,
)

/** Target delivery/receipt item in the Bot timeline for scrolling and highlight. */
internal data class DeliveryTimelineTarget(
    val lazyListIndex: Int,
    val entryId: String,
)

private val QUALIFIED_HOST_PATH_PREFIX = Regex("^kettu-host:[^:]+:")

/** Strips any `kettu-host:<hostId>:` prefix from a remote-qualified project path. */
internal fun stripQualifiedHostPath(raw: String): String =
    raw.trim().replaceFirst(QUALIFIED_HOST_PATH_PREFIX, "")

/** Compares two Self reassignment targets by both host ID and normalized project path. */
internal fun isSameReassignSelfTarget(
    currentHostId: String?,
    currentProjectPath: String?,
    targetHostId: String?,
    targetProjectPath: String?,
): Boolean {
    val normCurrentHost = currentHostId?.trim()?.takeIf { it.isNotEmpty() }
    val normTargetHost = targetHostId?.trim()?.takeIf { it.isNotEmpty() }
    if (normCurrentHost != normTargetHost) return false
    val normCurrentPath = currentProjectPath?.let(::stripQualifiedHostPath)?.ifEmpty { null }
    val normTargetPath = targetProjectPath?.let(::stripQualifiedHostPath)?.ifEmpty { null }
    return normCurrentPath == normTargetPath
}

/** Resolves the Bot whose workspace owns a delivered file (`fromBotId` first, then entry/current Bot). */
internal fun resolveDeliverableOwnerBotId(
    fromBotId: String?,
    entryBotId: String,
    currentBotId: String,
): String = fromBotId?.trim()?.takeIf { it.isNotEmpty() }
    ?: entryBotId.trim().takeIf { it.isNotEmpty() }
    ?: currentBotId.trim()

/** Matches a live handoff snapshot strictly by [handoffId] (never falling back to Bot/title). */
internal fun resolveLiveHandoff(
    originBot: BotView?,
    handoffId: String?,
): BotHandoffView? {
    val cleanId = handoffId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return originBot?.handoffs?.firstOrNull { it.id == cleanId }
}

/** Classification of a `bots.reassign` response for UI confirmation vs prompt recovery. */
internal enum class ReassignSubmissionState {
    SUCCEEDED,
    NEEDS_PROMPT,
    NO_OP_FAILED,
}

/** Classifies a `bots.reassign` result so `originalPromptUnavailable` or empty responses never fake success. */
internal fun classifyReassignResult(result: BotReassignResult): ReassignSubmissionState = when {
    result.originalPromptUnavailable == true -> ReassignSubmissionState.NEEDS_PROMPT
    result.request == null && result.handoff == null -> ReassignSubmissionState.NO_OP_FAILED
    else -> ReassignSubmissionState.SUCCEEDED
}

/** Resolves the Bot that executes `BotReassignTarget.Self()` (the originating Bot, falling back to Personal Agent). */
internal fun resolveReassignSelfBot(
    bots: List<BotView>,
    originBotId: String?,
    personalBot: BotView?,
): BotView? {
    val origin = originBotId?.trim()?.takeIf { it.isNotEmpty() }
    return origin?.let { id -> bots.firstOrNull { it.id == id } } ?: personalBot
}

/** Returns true when the job is already running on the originating ("self") Bot. */
internal fun isReassignCurrentlySelf(
    currentTargetBotId: String?,
    selfBotId: String?,
): Boolean {
    val target = currentTargetBotId?.trim()?.takeIf { it.isNotEmpty() } ?: return true
    val self = selfBotId?.trim()?.takeIf { it.isNotEmpty() } ?: return false
    return target == self
}

/** Returns true when a Bot candidate row in [BotReassignSheet] can be clicked to submit reassignment. */
internal fun canTapReassignCandidate(
    candidate: ReassignCandidate,
    hostOnline: Boolean,
    busy: Boolean,
): Boolean = hostOnline && !busy && !candidate.isCurrent && !candidate.bot.paused

/**
 * Builds candidate Bots for reassignment: excludes the originating Bot (shown under the Self row),
 * respects `collab.private`/`collab.exceptions` and `collab.acceptHandoffs` (keeping [currentTargetBotId]
 * visible if already assigned), and sorts current first, then active Bots before paused ones.
 */
internal fun resolveReassignCandidates(
    bots: List<BotView>,
    personalBotId: String?,
    currentTargetBotId: String?,
    originBotId: String? = personalBotId,
): List<ReassignCandidate> {
    val origin = originBotId?.trim()?.takeIf { it.isNotEmpty() }
        ?: personalBotId?.trim()?.takeIf { it.isNotEmpty() }
    return bots
        .filter { bot ->
            if (origin != null && bot.id == origin) return@filter false
            if (!currentTargetBotId.isNullOrBlank() && bot.id == currentTargetBotId) return@filter true
            val collab = bot.collab ?: BotCollab.STANDARD
            if (collab.isPrivate) {
                origin != null && origin in collab.exceptions
            } else {
                collab.acceptHandoffs
            }
        }
        .sortedWith(
            compareBy<BotView>(
                { it.id != currentTargetBotId },
                { it.paused },
                { it.name.lowercase(Locale.ROOT) },
            ),
        )
        .map { bot ->
            ReassignCandidate(
                bot = bot,
                isCurrent = !currentTargetBotId.isNullOrBlank() && bot.id == currentTargetBotId,
            )
        }
}

/** Returns true when a Personal Agent routing receipt can still be reassigned. */
internal fun canReassignJob(
    status: BotRequestStatus,
    reassignedTo: BotReassignRef?,
    supportsPersonalAgent: Boolean,
): Boolean {
    if (!supportsPersonalAgent) return false
    if (reassignedTo != null) return false
    return when (status) {
        BotRequestStatus.Delivered,
        BotRequestStatus.Cancelled,
        BotRequestStatus.Expired,
        -> false
        else -> true
    }
}

/** Returns true when a BotDeliveryEntry should render as a Personal Agent deliverables card. */
internal fun shouldRenderPersonalDeliverablesCard(
    entry: BotDeliveryEntry,
    liveRequest: BotRequest?,
    supportsPersonalAgent: Boolean,
): Boolean {
    if (!supportsPersonalAgent) return false
    val deliverables = entry.deliverables ?: liveRequest?.deliverables
    if (!deliverables.isNullOrEmpty()) return true
    if (!entry.fromBotId.isNullOrBlank() || !entry.fromBotName.isNullOrBlank()) return true
    if (!entry.replyDraft.isNullOrBlank() || !liveRequest?.replyDraft.isNullOrBlank()) return true
    if (entry.failed == true) return true
    return false
}

/** Returns true when a BotReceiptEntry should use the Personal Agent routing receipt layout. */
internal fun shouldRenderPersonalReceiptCard(
    entry: BotReceiptEntry,
    hostState: HostUiState,
    isPersonalAgentChat: Boolean,
): Boolean {
    if (!hostState.supportsPersonalAgent) return false
    if (isPersonalAgentChat) return true
    return entry.jobs.any { job ->
        val live = hostState.botRequests.firstOrNull { it.id == job.requestId }
        !job.targetBotId.isNullOrBlank() ||
            !job.handoffId.isNullOrBlank() ||
            !job.routingReason.isNullOrBlank() ||
            job.reassignedTo != null ||
            job.reassignedFrom != null ||
            live?.reassignedTo != null ||
            !live?.routingReason.isNullOrBlank()
    }
}

/**
 * Finds the best timeline entry for [requestId] to scroll to and highlight:
 * prefers a matching `BotDelivery`, then `BotHandoff`, then `BotReceipt`.
 */
internal fun findDeliveryTimelineTarget(
    items: List<SessionTimelineItem>,
    requestId: String,
    headerCount: Int,
): DeliveryTimelineTarget? {
    val cleanId = requestId.trim()
    if (cleanId.isEmpty()) return null

    var handoffFallback: DeliveryTimelineTarget? = null
    var receiptFallback: DeliveryTimelineTarget? = null

    items.forEachIndexed { idx, item ->
        val entry = (item as? SessionTimelineItem.Entry)?.entry ?: return@forEachIndexed
        val lazyIdx = idx + headerCount
        when (entry) {
            is ThreadEntry.BotDelivery -> {
                if (entry.entry.requestId == cleanId || entry.id == cleanId) {
                    return DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                }
            }
            is ThreadEntry.BotHandoff -> {
                if (entry.entry.handoffId == cleanId || entry.id == cleanId) {
                    if (handoffFallback == null) {
                        handoffFallback = DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                    }
                }
            }
            is ThreadEntry.BotReceipt -> {
                if (entry.entry.jobs.any { it.requestId == cleanId || it.handoffId == cleanId }) {
                    if (receiptFallback == null) {
                        receiptFallback = DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                    }
                }
            }
            else -> Unit
        }
    }
    return handoffFallback ?: receiptFallback
}

/** Formats elapsed work milliseconds into short human-readable copy (no technical units). */
internal fun formatWorkedDurationText(workedMs: Double?, chinese: Boolean): String? {
    val ms = workedMs?.takeIf { it > 0.0 && it.isFinite() } ?: return null
    val totalSeconds = (ms / 1000.0).roundToInt().coerceAtLeast(1)
    if (totalSeconds < 60) {
        return if (chinese) "<1 分钟" else "<1 min"
    }
    val totalMinutes = (totalSeconds / 60.0).roundToInt().coerceAtLeast(1)
    if (totalMinutes < 60) {
        return if (chinese) "$totalMinutes 分钟" else "$totalMinutes min"
    }
    val hours = totalMinutes / 60
    val mins = totalMinutes % 60
    return if (mins == 0) {
        if (chinese) "$hours 小时" else "${hours}h"
    } else {
        if (chinese) "$hours 小时 $mins 分钟" else "${hours}h ${mins}m"
    }
}

/** Formats byte counts into compact human-readable file sizes. */
internal fun formatDeliverableFileSize(bytes: Long?): String? {
    val size = bytes?.takeIf { it > 0L } ?: return null
    return when {
        size < 1024L -> "$size B"
        size < 1024L * 1024L -> "${((size + 512L) / 1024L).coerceAtLeast(1L)} KB"
        else -> String.format(Locale.US, "%.1f MB", size / (1024.0 * 1024.0))
    }
}

/** Maps a deliverable's wire `artifactType` string to [ArtifactKind]. */
internal fun deliverableArtifactKind(artifactType: String): ArtifactKind =
    when (artifactType.trim().lowercase(Locale.ROOT)) {
        "sheet", "spreadsheet" -> ArtifactKind.SHEET
        "document", "doc", "markdown" -> ArtifactKind.DOCUMENT
        "slides", "deck", "presentation" -> ArtifactKind.SLIDES
        "canvas", "board" -> ArtifactKind.CANVAS
        else -> ArtifactKind.WEB
    }

/** Maps a deliverable's wire `artifactType` string to its localized display label. */
internal fun deliverableKindLabel(artifactType: String): String = when (deliverableArtifactKind(artifactType)) {
    ArtifactKind.SHEET -> YuyuStrings.t("Spreadsheet")
    ArtifactKind.DOCUMENT -> YuyuStrings.t("Document")
    ArtifactKind.SLIDES -> YuyuStrings.t("Slides")
    ArtifactKind.CANVAS -> YuyuStrings.t("Canvas")
    ArtifactKind.WEB -> YuyuStrings.t("Web page")
}

/** Maps a deliverable's wire `artifactType` string to its primary shareable export format. */
internal fun deliverablePrimaryExportFormat(artifactType: String): ArtifactExportFormat =
    when (deliverableArtifactKind(artifactType)) {
        ArtifactKind.SHEET -> ArtifactExportFormat.EXCEL
        ArtifactKind.DOCUMENT -> ArtifactExportFormat.WORD
        ArtifactKind.SLIDES -> ArtifactExportFormat.POWERPOINT
        ArtifactKind.CANVAS, ArtifactKind.WEB -> ArtifactExportFormat.PDF
    }

/** Maps a deliverable's wire `artifactType` to a clear vector icon. */
internal fun deliverableKindIcon(artifactType: String): YuyuIcon = when (deliverableArtifactKind(artifactType)) {
    ArtifactKind.SHEET -> YuyuIcon.Table
    ArtifactKind.DOCUMENT -> YuyuIcon.Doc
    ArtifactKind.SLIDES -> YuyuIcon.Slides
    ArtifactKind.CANVAS -> YuyuIcon.Design
    ArtifactKind.WEB -> YuyuIcon.Web
}

// ============================================================================
// Reusable Assistant badge pill
// ============================================================================

/** Compact Assistant badge pill displayed on the Personal Agent across Bot lists and profile headers. */
@Composable
fun PersonalAgentBadgePill(
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(colors.primaryBg)
            .padding(
                horizontal = if (compact) 5.dp else 6.dp,
                vertical = if (compact) 1.dp else 2.dp,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (!compact) {
            YuyuIconView(icon = YuyuIcon.Sparkles, size = 10.dp, tint = colors.primaryInk)
        }
        Text(
            text = YuyuStrings.t("Assistant"),
            style = YuyuType.tag.copy(
                fontSize = if (compact) 9.5.sp else 10.5.sp,
                fontWeight = FontWeight.SemiBold,
            ),
            color = colors.primaryInk,
            maxLines = 1,
            softWrap = false,
        )
    }
}

// ============================================================================
// 1. PersonalAgentReceiptCard (routing receipt card with details & reassign)
// ============================================================================

/**
 * Routing receipt card aligned with v2 mobile designs (`22`, `23`, `27`, `28`):
 * - Shows target Bot avatar + `"Handed to <Bot>"` / `"Doing it itself"` + human status badge
 * - Supports one-tap Reassign, expandable routing details (Where / Why / Access),
 *   waiting-host & failure states, and Jump-to-result when delivered.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PersonalAgentReceiptCard(
    entry: BotReceiptEntry,
    host: HostModel,
    hostState: HostUiState,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onJumpToDelivery: (requestId: String) -> Unit,
    onRetryRequest: (requestId: String) -> Unit,
    onCancelRequest: (requestId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    if (entry.jobs.isEmpty()) return
    val shape = RoundedCornerShape(14.dp)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            entry.jobs.forEachIndexed { idx, job ->
                val liveReq = remember(hostState.botRequests, job.requestId) {
                    hostState.botRequests.firstOrNull { it.id == job.requestId }
                }
                PersonalAgentReceiptJobBlock(
                    job = job,
                    liveRequest = liveReq,
                    entryBotId = entry.botId,
                    host = host,
                    hostState = hostState,
                    onOpenWorkSession = onOpenWorkSession,
                    onOpenTask = onOpenTask,
                    onRequestReassign = onRequestReassign,
                    onJumpToDelivery = onJumpToDelivery,
                    onRetryRequest = onRetryRequest,
                    onCancelRequest = onCancelRequest,
                )
                if (idx < entry.jobs.lastIndex) {
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = colors.lineSubtle,
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PersonalAgentReceiptJobBlock(
    job: BotReceiptJob,
    liveRequest: BotRequest?,
    entryBotId: String,
    host: HostModel,
    hostState: HostUiState,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onJumpToDelivery: (requestId: String) -> Unit,
    onRetryRequest: (requestId: String) -> Unit,
    onCancelRequest: (requestId: String) -> Unit,
) {
    val colors = Palette.colors
    val animateMotion = botMotionEnabled()
    var detailsExpanded by remember(job.requestId) { mutableStateOf(false) }
    var menuOpen by remember(job.requestId) { mutableStateOf(false) }

    val status = liveRequest?.status ?: job.status
    val reassignedTo = liveRequest?.reassignedTo ?: job.reassignedTo
    val isReassigned = reassignedTo != null
    val title = (liveRequest?.title ?: job.title).ifBlank { YuyuStrings.t("Bot task") }
    val targetBotId = job.targetBotId?.takeIf { it.isNotBlank() && it != entryBotId }
    val targetBot = remember(hostState.bots, targetBotId) {
        targetBotId?.let { id -> hostState.bots.firstOrNull { it.id == id } }
    }
    val targetBotName = targetBot?.name ?: job.targetBotName?.takeIf { it.isNotBlank() }
    val isSelfRun = targetBotId == null && targetBotName == null
    val routingLabel = if (isSelfRun) {
        YuyuStrings.t("Doing it itself")
    } else {
        YuyuStrings.tf("Handed to %@", targetBotName.orEmpty())
    }

    val targetHostName = (liveRequest?.targetHostName ?: job.targetHostName)
        .takeIf { it.isNotBlank() } ?: hostState.name
    val placeLabel = when {
        job.workspace == true -> YuyuStrings.t("Bot space")
        job.projectName.isNotBlank() -> job.projectName
        job.projectPath.isNotBlank() -> BotV2Labels.shortenGrantPath(stripQualifiedHostPath(job.projectPath))
        else -> ""
    }
    val whereText = listOfNotNull(
        targetHostName.takeIf { it.isNotBlank() },
        placeLabel.takeIf { it.isNotBlank() },
    ).joinToString(" · ")
    val reasonText = (liveRequest?.routingReason ?: job.routingReason)?.takeIf { it.isNotBlank() }
    val accessText = (liveRequest?.level ?: job.level)?.let { BotV2Labels.grantLevelLabel(it) }
    val hasDetails = whereText.isNotBlank() || reasonText != null || accessText != null
    val canReassign = canReassignJob(
        status = status,
        reassignedTo = reassignedTo,
        supportsPersonalAgent = hostState.supportsPersonalAgent,
    )
    val effectiveSessionId = liveRequest?.sessionId ?: job.sessionId
    val effectiveTargetHostId = liveRequest?.targetHostId ?: job.targetHostId
    val errorText = liveRequest?.error?.takeIf { it.isNotBlank() }

    val (statusLabel, statusFg, statusBg) = when {
        isReassigned -> Triple(
            reassignedTo?.botName?.takeIf { it.isNotBlank() }?.let {
                YuyuStrings.tf("Reassigned to %@", it)
            } ?: YuyuStrings.t("Reassigned"),
            colors.ink3,
            colors.subtle,
        )
        status == BotRequestStatus.WaitingUser -> Triple(YuyuStrings.t("Needs approval"), colors.att, colors.attTint)
        status == BotRequestStatus.Running -> Triple(YuyuStrings.t("Running"), colors.fox, colors.controlTint)
        status == BotRequestStatus.Delivered -> Triple(YuyuStrings.t("Handed back"), colors.success, colors.successTint)
        status == BotRequestStatus.Failed || status == BotRequestStatus.ApprovalTimeout ->
            Triple(YuyuStrings.t("Couldn't finish"), colors.dangerStrong, colors.dangerTint)
        status == BotRequestStatus.WaitingHost -> Triple(YuyuStrings.t("Waiting host"), colors.warning, colors.warningTint)
        status == BotRequestStatus.Cancelled -> Triple(YuyuStrings.t("Cancelled"), colors.ink3, colors.subtle)
        status == BotRequestStatus.Expired -> Triple(YuyuStrings.t("Expired"), colors.ink3, colors.subtle)
        else -> Triple(YuyuStrings.t("Queued"), colors.ink2, colors.subtle)
    }

    val openAction: () -> Unit = {
        when {
            status == BotRequestStatus.Delivered -> onJumpToDelivery(job.requestId)
            !effectiveSessionId.isNullOrBlank() -> onOpenWorkSession(effectiveTargetHostId, effectiveSessionId)
            entryBotId.isNotBlank() -> onOpenTask(entryBotId, job.requestId)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (isReassigned) 0.72f else 1f)
            .clickable(onClick = openAction)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Header row: target Bot avatar + routing label + status pill
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (targetBot != null) {
                BotAvatarView(
                    avatar = targetBot.avatar,
                    name = targetBot.name,
                    size = 24.dp,
                    botId = targetBot.id,
                    host = host,
                    offline = !host.isOnline,
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(24.dp)
                        .clip(RoundedCornerShape(percent = 26))
                        .background(colors.primaryBg),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        icon = if (isSelfRun) YuyuIcon.Sparkles else YuyuIcon.Bot,
                        size = 13.dp,
                        tint = colors.primaryInk,
                    )
                }
            }
            Text(
                text = routingLabel,
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(statusBg)
                    .padding(horizontal = 8.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                when {
                    isReassigned -> Unit
                    status == BotRequestStatus.Running -> DotMatrix(size = 9.dp, color = statusFg, animated = animateMotion)
                    status == BotRequestStatus.Delivered -> YuyuIconView(YuyuIcon.CheckCircle, size = 11.dp, tint = statusFg)
                    status == BotRequestStatus.WaitingHost -> YuyuIconView(YuyuIcon.WifiOff, size = 11.dp, tint = statusFg)
                    status == BotRequestStatus.Failed || status == BotRequestStatus.ApprovalTimeout ->
                        YuyuIconView(YuyuIcon.XCircle, size = 11.dp, tint = statusFg)
                    status == BotRequestStatus.WaitingUser -> YuyuIconView(YuyuIcon.AlertCircle, size = 11.dp, tint = statusFg)
                }
                Text(
                    text = statusLabel,
                    style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
                    color = statusFg,
                    maxLines = 1,
                )
            }
        }

        // Task title
        Text(
            text = title,
            style = YuyuType.rowTitle.copy(
                fontSize = 14.5.sp,
                fontWeight = FontWeight.Medium,
                textDecoration = if (isReassigned) TextDecoration.LineThrough else TextDecoration.None,
            ),
            color = if (isReassigned) colors.ink3 else colors.ink,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )

        // Waiting host notice
        if (!isReassigned && status == BotRequestStatus.WaitingHost) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(9.dp))
                    .background(colors.warningTint)
                    .padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.WifiOff, size = 13.dp, tint = colors.warning)
                Text(
                    text = YuyuStrings.tf("%@ will start once online", targetHostName),
                    style = YuyuType.tag,
                    color = colors.warning,
                )
            }
        }

        // Failure detail
        if (!isReassigned && (status == BotRequestStatus.Failed || status == BotRequestStatus.ApprovalTimeout) && errorText != null) {
            SelectionContainer {
                Text(
                    text = errorText,
                    style = YuyuType.tag,
                    color = colors.dangerStrong,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        // Expandable details block (Where / Why / Access)
        AnimatedVisibility(
            visible = detailsExpanded && hasDetails,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (whereText.isNotBlank()) {
                    ReceiptDetailFactRow(label = YuyuStrings.t("Where it runs"), value = whereText)
                }
                if (reasonText != null) {
                    ReceiptDetailFactRow(label = YuyuStrings.t("Why it was picked"), value = reasonText)
                }
                if (accessText != null) {
                    ReceiptDetailFactRow(label = YuyuStrings.t("What it can see"), value = accessText)
                }
            }
        }

        // Action footer row
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (status == BotRequestStatus.Delivered && !isReassigned) {
                ReceiptActionChip(
                    label = YuyuStrings.t("Jump to result"),
                    icon = YuyuIcon.ChevronDown,
                    emphasized = true,
                    onClick = { onJumpToDelivery(job.requestId) },
                )
            }
            if (!isReassigned && (status == BotRequestStatus.Failed || status == BotRequestStatus.WaitingHost)) {
                ReceiptActionChip(
                    label = YuyuStrings.t("Try again"),
                    icon = YuyuIcon.Refresh,
                    emphasized = status == BotRequestStatus.Failed,
                    enabled = host.isOnline,
                    onClick = { onRetryRequest(job.requestId) },
                )
            }
            if (canReassign) {
                ReceiptActionChip(
                    label = if (status == BotRequestStatus.Failed) {
                        YuyuStrings.t("Hand to someone else")
                    } else {
                        YuyuStrings.t("Reassign")
                    },
                    icon = YuyuIcon.TurnDown,
                    enabled = host.isOnline,
                    onClick = {
                        onRequestReassign(
                            ReassignSheetRequest(
                                requestId = if (job.handoffId.isNullOrBlank()) job.requestId else null,
                                handoffId = job.handoffId?.takeIf { it.isNotBlank() },
                                jobTitle = title,
                                currentTargetBotId = targetBotId,
                            ),
                        )
                    },
                )
            }
            if (hasDetails) {
                ReceiptActionChip(
                    label = if (detailsExpanded) YuyuStrings.t("Hide details") else YuyuStrings.t("Details"),
                    onClick = { detailsExpanded = !detailsExpanded },
                )
            }
            Box {
                val moreDesc = YuyuStrings.t("More")
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .semantics {
                            contentDescription = moreDesc
                            role = Role.Button
                        }
                        .clickable { menuOpen = true },
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.More, size = 14.dp, tint = colors.ink2)
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                ) {
                    if (hasDetails) {
                        DropdownMenuItem(
                            text = {
                                Text(
                                    text = if (detailsExpanded) YuyuStrings.t("Hide details") else YuyuStrings.t("Details"),
                                    style = YuyuType.body,
                                    color = colors.ink,
                                )
                            },
                            onClick = {
                                menuOpen = false
                                detailsExpanded = !detailsExpanded
                            },
                        )
                    }
                    if (!effectiveSessionId.isNullOrBlank()) {
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Open session"), style = YuyuType.body, color = colors.ink) },
                            leadingIcon = { YuyuIconView(YuyuIcon.External, size = 16.dp, tint = colors.ink2) },
                            onClick = {
                                menuOpen = false
                                onOpenWorkSession(effectiveTargetHostId, effectiveSessionId)
                            },
                        )
                    }
                    if (!isReassigned && status.isWorking && host.isOnline) {
                        DropdownMenuItem(
                            text = { Text(YuyuStrings.t("Cancel"), style = YuyuType.body, color = colors.dangerStrong) },
                            leadingIcon = { YuyuIconView(YuyuIcon.Close, size = 16.dp, tint = colors.dangerStrong) },
                            onClick = {
                                menuOpen = false
                                onCancelRequest(job.requestId)
                            },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ReceiptDetailFactRow(
    label: String,
    value: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
            modifier = Modifier.widthIn(min = 76.dp, max = 112.dp),
        )
        Text(
            text = value,
            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun ReceiptActionChip(
    label: String,
    icon: YuyuIcon? = null,
    emphasized: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .alpha(if (enabled) 1f else 0.45f)
            .clip(RoundedCornerShape(8.dp))
            .background(if (emphasized) colors.controlTint else colors.subtle)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 9.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (icon != null) {
            YuyuIconView(
                icon = icon,
                size = 12.dp,
                tint = if (emphasized) colors.control else colors.ink2,
            )
        }
        Text(
            text = label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = if (emphasized) colors.control else colors.ink,
            maxLines = 1,
        )
    }
}

// ============================================================================
// 2. BotReassignSheet (bottom sheet for `bots.reassign`)
// ============================================================================

/**
 * Reassignment bottom sheet aligned with `26-phone-reassign.png`:
 * lets the user reassign a routed job to another Bot or have the Personal Agent run it itself,
 * with an optional "Remember for similar tasks" preference toggle.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotReassignSheet(
    request: ReassignSheetRequest,
    host: HostModel,
    hostState: HostUiState,
    personalBot: BotView?,
    originBotId: String? = hostState.effectivePersonalBotId,
    onReassigned: (targetName: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val candidates = remember(hostState.bots, hostState.effectivePersonalBotId, request.currentTargetBotId, originBotId) {
        resolveReassignCandidates(
            bots = hostState.bots,
            personalBotId = hostState.effectivePersonalBotId,
            currentTargetBotId = request.currentTargetBotId,
            originBotId = originBotId,
        )
    }
    var rememberRule by remember(request) { mutableStateOf(false) }
    var busyTargetKey by remember(request) { mutableStateOf<String?>(null) }
    var errorMessage by remember(request) { mutableStateOf<String?>(null) }
    var pendingPromptTarget by remember(request) { mutableStateOf<Triple<BotReassignTarget, String, String>?>(null) }
    var promptDraft by remember(request) { mutableStateOf("") }

    val selfBot = remember(hostState.bots, originBotId, personalBot) {
        resolveReassignSelfBot(hostState.bots, originBotId, personalBot)
    }
    val selfBotId = selfBot?.id ?: originBotId ?: hostState.effectivePersonalBotId
    val selfName = selfBot?.name ?: YuyuStrings.t("Personal Agent")
    val isCurrentlySelf = isReassignCurrentlySelf(request.currentTargetBotId, selfBotId)

    fun submit(target: BotReassignTarget, targetName: String, busyKey: String, promptOverride: String? = null) {
        if (busyTargetKey != null) return
        if (!host.isOnline) {
            errorMessage = YuyuStrings.t("Only you can change this while the computer is online.")
            return
        }
        busyTargetKey = busyKey
        errorMessage = null
        scope.launch {
            val params = runCatching {
                BotReassignParams(
                    requestId = request.requestId,
                    handoffId = request.handoffId,
                    target = target,
                    prompt = promptOverride?.trim()?.takeIf { it.isNotEmpty() },
                    rememberRule = rememberRule,
                )
            }.getOrElse { err ->
                busyTargetKey = null
                errorMessage = err.message ?: YuyuStrings.t("Action failed")
                return@launch
            }
            host.reassignBotWork(params)
                .onSuccess { result ->
                    busyTargetKey = null
                    when (classifyReassignResult(result)) {
                        ReassignSubmissionState.SUCCEEDED -> {
                            pendingPromptTarget = null
                            haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                            onReassigned(targetName)
                        }
                        ReassignSubmissionState.NEEDS_PROMPT -> {
                            pendingPromptTarget = Triple(target, targetName, busyKey)
                            errorMessage = YuyuStrings.t(
                                "The original request is no longer available after a restart. Add a short task description to reassign.",
                            )
                        }
                        ReassignSubmissionState.NO_OP_FAILED -> {
                            errorMessage = YuyuStrings.t("Action failed")
                        }
                    }
                }
                .onFailure { err ->
                    busyTargetKey = null
                    errorMessage = err.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Action failed")
                }
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (busyTargetKey == null) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = YuyuStrings.t("Reassign to"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                if (request.jobTitle.isNotBlank()) {
                    Text(
                        text = request.jobTitle,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            if (!host.isOnline) {
                Text(
                    text = YuyuStrings.t("Only you can change this while the computer is online."),
                    style = YuyuType.facts,
                    color = colors.warning,
                )
            }

            if (!errorMessage.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = colors.dangerTint,
                    border = BorderStroke(0.5.dp, colors.dangerBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    SelectionContainer {
                        Text(
                            text = errorMessage!!,
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                        )
                    }
                }
            }

            pendingPromptTarget?.let { (target, targetName, busyKey) ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    BasicTextField(
                        value = promptDraft,
                        onValueChange = { promptDraft = it },
                        textStyle = YuyuType.body.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 56.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.card)
                            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(8.dp))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        decorationBox = { inner ->
                            if (promptDraft.isEmpty()) {
                                Text(
                                    text = YuyuStrings.t("Describe the task to re-run…"),
                                    style = YuyuType.body,
                                    color = colors.faint,
                                )
                            }
                            inner()
                        },
                    )
                    YuyuButton(
                        text = YuyuStrings.tf("Reassign to %@", targetName),
                        style = YuyuButtonStyle.Primary,
                        compact = true,
                        enabled = host.isOnline && busyTargetKey == null && promptDraft.isNotBlank(),
                        onClick = { submit(target, targetName, busyKey, promptOverride = promptDraft) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.subtle)
                    .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(14.dp)),
            ) {
                candidates.forEachIndexed { idx, candidate ->
                    val bot = candidate.bot
                    val key = "bot:${bot.id}"
                    val rowBusy = busyTargetKey == key
                    val rowEnabled = canTapReassignCandidate(
                        candidate = candidate,
                        hostOnline = host.isOnline,
                        busy = busyTargetKey != null,
                    )
                    val description = bot.description.takeIf { it.isNotBlank() }
                        ?: bot.routing?.specialties?.takeIf { it.isNotEmpty() }?.joinToString(" · ")
                        ?: ""
                    if (idx > 0) {
                        HorizontalDivider(
                            thickness = 0.5.dp,
                            color = colors.lineSubtle,
                            modifier = Modifier.padding(start = 58.dp),
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .alpha(if (bot.paused && !candidate.isCurrent) 0.65f else 1f)
                            .clickable(enabled = rowEnabled) {
                                submit(
                                    target = BotReassignTarget.Bot(bot.id),
                                    targetName = bot.name,
                                    busyKey = key,
                                )
                            }
                            .padding(horizontal = 12.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        BotAvatarView(
                            avatar = bot.avatar,
                            name = bot.name,
                            size = 36.dp,
                            botId = bot.id,
                            host = host,
                            offline = bot.paused || !host.isOnline,
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = bot.name,
                                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (bot.paused) {
                                    Text(
                                        text = YuyuStrings.t("Unavailable (paused)"),
                                        style = YuyuType.tag,
                                        color = colors.warning,
                                        maxLines = 1,
                                    )
                                }
                            }
                            val subText = if (bot.paused) {
                                YuyuStrings.t("Unpause this Bot before reassigning work to it.")
                            } else {
                                description
                            }
                            if (subText.isNotBlank()) {
                                Text(
                                    text = subText,
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        when {
                            rowBusy -> DotMatrix(size = 13.dp, color = colors.fox, animated = true)
                            candidate.isCurrent -> {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Current"),
                                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                        color = colors.control,
                                    )
                                    YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                }
                            }
                            else -> YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                        }
                    }
                }

                if (candidates.isNotEmpty()) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                }

                // "<Self Bot> does it itself" option
                val selfBusy = busyTargetKey == "self"
                val selfEnabled = host.isOnline && busyTargetKey == null && !isCurrentlySelf
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = selfEnabled) {
                            submit(
                                target = BotReassignTarget.Self(),
                                targetName = selfName,
                                busyKey = "self",
                            )
                        }
                        .padding(horizontal = 12.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (selfBot != null) {
                        BotAvatarView(
                            avatar = selfBot.avatar,
                            name = selfBot.name,
                            size = 36.dp,
                            botId = selfBot.id,
                            host = host,
                            offline = !host.isOnline,
                        )
                    } else {
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(RoundedCornerShape(percent = 26))
                                .background(colors.primaryBg),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Sparkles, size = 17.dp, tint = colors.primaryInk)
                        }
                    }
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = YuyuStrings.tf("%@ does it itself", selfName),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = YuyuStrings.t("Runs in a clean conversation and brings the result back"),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    when {
                        selfBusy -> DotMatrix(size = 13.dp, color = colors.fox, animated = true)
                        isCurrentlySelf -> {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("Current"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.control,
                                )
                                YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                            }
                        }
                        else -> YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                    }
                }
            }

            // Remember preference toggle
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle)
                    .clickable(enabled = busyTargetKey == null) { rememberRule = !rememberRule }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = YuyuStrings.t("Remember for similar tasks"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("Future similar tasks will go to your chosen Bot first."),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
                YuyuSwitch(
                    checked = rememberRule,
                    enabled = busyTargetKey == null,
                    onCheckedChange = { rememberRule = it },
                )
            }
        }
    }
}

// ============================================================================
// 3. PersonalAgentDeliverablesCard + BotSendBackSheet
// ============================================================================

/**
 * Deliverables card aligned with `24-phone-back.png` and `28-phone-error.png`:
 * renders artifacts, downloadable files, embedded code-delivery blocks, suggested reply quote,
 * "Ask for changes", and "Send back" (opening [BotSendBackSheet]).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PersonalAgentDeliverablesCard(
    entry: BotDeliveryEntry,
    host: HostModel,
    hostState: HostUiState,
    app: AppModel,
    currentBotId: String,
    parentSessionId: String? = null,
    onOpenArtifact: (BotDeliverable.Artifact) -> Unit,
    onAskForChanges: (title: String) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onRetryRequest: (requestId: String) -> Unit,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    val liveReq = remember(hostState.botRequests, entry.requestId) {
        hostState.botRequests.firstOrNull { it.id == entry.requestId }
    }
    val liveDelivery = liveReq?.delivery ?: entry.delivery
    val deliverables = remember(entry.deliverables, liveReq?.deliverables) {
        (entry.deliverables?.takeIf { it.isNotEmpty() } ?: liveReq?.deliverables).orEmpty()
    }
    val isFailed = entry.failed == true || liveReq?.status == BotRequestStatus.Failed
    val errorText = entry.error?.takeIf { it.isNotBlank() } ?: liveReq?.error?.takeIf { it.isNotBlank() }
    val fromBotId = entry.fromBotId?.takeIf { it.isNotBlank() } ?: entry.botId.takeIf { it.isNotBlank() }
    val fromBot = remember(hostState.bots, fromBotId) {
        fromBotId?.let { id -> hostState.bots.firstOrNull { it.id == id } }
    }
    val fromBotName = entry.fromBotName?.takeIf { it.isNotBlank() }
        ?: fromBot?.name
        ?: YuyuStrings.t("Assistant")
    val durationLabel = remember(entry.workedMs, liveReq?.workedMs, YuyuStrings.currentLocale) {
        formatWorkedDurationText(entry.workedMs ?: liveReq?.workedMs, YuyuStrings.isChinese())
    }
    val title = entry.title.ifBlank { liveReq?.title.orEmpty() }.ifBlank { YuyuStrings.t("Result") }
    val summaryText = liveDelivery.summary.takeIf { it.isNotBlank() }
        ?: liveReq?.summary?.takeIf { it.isNotBlank() }
    val replyDraft = entry.replyDraft?.takeIf { it.isNotBlank() } ?: liveReq?.replyDraft?.takeIf { it.isNotBlank() }
    val replyTo = entry.replyTo?.takeIf { it.isNotBlank() } ?: liveReq?.replyTo?.takeIf { it.isNotBlank() }
    val hasCodeDelivery = !entry.isArtifactOnlyDelivery(liveDelivery) && (
        liveDelivery.steps.isNotEmpty() ||
            liveDelivery.checks.isNotEmpty() ||
            (liveDelivery.files ?: 0) > 0 ||
            liveDelivery.awaitsChoice ||
            liveDelivery.isUnfinished
        )

    var sendBackOpen by remember(entry.id) { mutableStateOf(false) }
    var busyFileKey by remember(entry.id) { mutableStateOf<String?>(null) }

    val shape = RoundedCornerShape(16.dp)
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(
            width = if (isFailed) 1.dp else 0.5.dp,
            color = if (isFailed) colors.dangerBorder else colors.line,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Header: Bot avatar + "<Bot> delivered · Took X min"
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (fromBot != null) {
                    BotAvatarView(
                        avatar = fromBot.avatar,
                        name = fromBot.name,
                        size = 24.dp,
                        botId = fromBot.id,
                        host = host,
                        offline = !host.isOnline,
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(RoundedCornerShape(percent = 26))
                            .background(if (isFailed) colors.dangerTint else colors.successTint),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(
                            icon = if (isFailed) YuyuIcon.XCircle else YuyuIcon.CheckCircle,
                            size = 14.dp,
                            tint = if (isFailed) colors.dangerStrong else colors.success,
                        )
                    }
                }
                val headerText = buildString {
                    append(
                        if (isFailed) {
                            YuyuStrings.tf("%@ couldn't finish", fromBotName)
                        } else {
                            YuyuStrings.tf("%@ delivered", fromBotName)
                        },
                    )
                    if (!isFailed && durationLabel != null) {
                        append(" · ")
                        append(YuyuStrings.tf("Took %@", durationLabel))
                    }
                }
                Text(
                    text = headerText,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = if (isFailed) colors.dangerStrong else colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }

            // Title & summary
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                if (!summaryText.isNullOrBlank()) {
                    Text(
                        text = summaryText,
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
            }

            // Error block
            if (isFailed) {
                if (errorText != null) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.dangerTint)
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    ) {
                        SelectionContainer {
                            Text(
                                text = errorText,
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                        }
                    }
                }
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (entry.requestId.isNotBlank()) {
                        YuyuButton(
                            text = YuyuStrings.t("Try again"),
                            icon = YuyuIcon.Refresh,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            enabled = host.isOnline,
                            onClick = { onRetryRequest(entry.requestId) },
                        )
                        YuyuButton(
                            text = YuyuStrings.t("Hand to someone else"),
                            icon = YuyuIcon.TurnDown,
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = host.isOnline,
                            onClick = {
                                onRequestReassign(
                                    ReassignSheetRequest(
                                        requestId = entry.requestId,
                                        jobTitle = title,
                                        currentTargetBotId = fromBotId,
                                    ),
                                )
                            },
                        )
                    }
                }
            } else {
                // Deliverable rows
                if (deliverables.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        deliverables.forEach { item ->
                            when (item) {
                                is BotDeliverable.Artifact -> {
                                    val sourceHostOffline = item.hostId?.let { hid ->
                                        val remoteHost = app.hostById(hid)
                                        remoteHost != null && !remoteHost.isOnline
                                    } ?: false
                                    DeliverableArtifactRow(
                                        artifact = item,
                                        sourceHostOffline = sourceHostOffline,
                                        onClick = { onOpenArtifact(item) },
                                    )
                                }
                                is BotDeliverable.File -> {
                                    val ownerBotId = resolveDeliverableOwnerBotId(
                                        fromBotId = fromBotId,
                                        entryBotId = entry.botId,
                                        currentBotId = currentBotId,
                                    )
                                    val downloading = busyFileKey == item.stableKey
                                    DeliverableFileRow(
                                        file = item,
                                        downloading = downloading,
                                        enabled = host.isOnline && busyFileKey == null,
                                        onClick = {
                                            busyFileKey = item.stableKey
                                            scope.launch {
                                                downloadAndShareDeliverableFile(
                                                    context = context,
                                                    host = host,
                                                    ownerBotId = ownerBotId,
                                                    projectPath = entry.projectPath,
                                                    file = item,
                                                    preferOpen = true,
                                                ).onFailure { err ->
                                                    app.showToast(err.message ?: YuyuStrings.t("Download failed"))
                                                }
                                                busyFileKey = null
                                            }
                                        },
                                    )
                                }
                                is BotDeliverable.CodeChange -> {
                                    if (hasCodeDelivery) {
                                        BotDeliveryDetailBlock(
                                            delivery = liveDelivery,
                                            requestId = item.requestId.ifBlank { entry.requestId },
                                            branch = entry.branch,
                                            host = host,
                                        )
                                    } else {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(10.dp))
                                                .background(colors.subtle)
                                                .clickable {
                                                    val workSid = entry.sessionId
                                                    if (!workSid.isNullOrBlank()) {
                                                        onOpenWorkSession(entry.targetHostId, workSid)
                                                    } else if (entry.botId.isNotBlank() && item.requestId.isNotBlank()) {
                                                        onOpenTask(entry.botId, item.requestId)
                                                    }
                                                }
                                                .padding(horizontal = 10.dp, vertical = 9.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            YuyuIconView(icon = YuyuIcon.Pr, size = 15.dp, tint = colors.control)
                                            Text(
                                                text = entry.projectName.ifBlank { YuyuStrings.t("Code delivery") },
                                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                                color = colors.ink,
                                                modifier = Modifier.weight(1f),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else if (hasCodeDelivery) {
                    BotDeliveryDetailBlock(
                        delivery = liveDelivery,
                        requestId = entry.requestId,
                        branch = entry.branch,
                        host = host,
                    )
                }

                // Suggested reply quote block
                if (!replyDraft.isNullOrBlank()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(11.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(11.dp))
                            .padding(horizontal = 11.dp, vertical = 9.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = if (!replyTo.isNullOrBlank()) {
                                    YuyuStrings.tf("Suggested reply to %@", replyTo)
                                } else {
                                    YuyuStrings.t("Suggested reply")
                                },
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.ink3,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val copyLabel = YuyuStrings.t("Copy reply")
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(7.dp))
                                    .background(colors.card)
                                    .clickable {
                                        clipboard.setText(AnnotatedString(replyDraft))
                                        app.showToast(YuyuStrings.t("Copied reply"))
                                    }
                                    .semantics {
                                        contentDescription = copyLabel
                                        role = Role.Button
                                    }
                                    .padding(horizontal = 7.dp, vertical = 3.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Copy, size = 12.dp, tint = colors.control)
                                Text(
                                    text = YuyuStrings.t("Copy"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.control,
                                )
                            }
                        }
                        SelectionContainer {
                            Text(
                                text = replyDraft,
                                style = YuyuType.facts,
                                color = colors.ink,
                            )
                        }
                    }
                }

                // Footer actions: Ask for changes + Send back
                val hasForwardable = deliverables.any { it is BotDeliverable.Artifact || it is BotDeliverable.File } ||
                    !replyDraft.isNullOrBlank() ||
                    !summaryText.isNullOrBlank()
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuButton(
                        text = YuyuStrings.t("Ask for changes"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        modifier = Modifier.weight(1f),
                        onClick = { onAskForChanges(title) },
                    )
                    if (hasForwardable) {
                        YuyuButton(
                            text = if (!replyTo.isNullOrBlank()) {
                                YuyuStrings.tf("Send back to %@", replyTo)
                            } else {
                                YuyuStrings.t("Send back")
                            },
                            icon = YuyuIcon.Share,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            modifier = Modifier.weight(1.1f),
                            onClick = { sendBackOpen = true },
                        )
                    }
                }
            }
        }
    }

    if (sendBackOpen) {
        val ownerBotId = resolveDeliverableOwnerBotId(
            fromBotId = fromBotId,
            entryBotId = entry.botId,
            currentBotId = currentBotId,
        )
        BotSendBackSheet(
            host = host,
            ownerBotId = ownerBotId,
            projectPath = entry.projectPath,
            parentSessionId = parentSessionId,
            title = title,
            summaryText = summaryText,
            replyDraft = replyDraft,
            replyTo = replyTo,
            deliverables = deliverables,
            onToast = { app.showToast(it) },
            onDismiss = { sendBackOpen = false },
        )
    }
}

@Composable
private fun DeliverableArtifactRow(
    artifact: BotDeliverable.Artifact,
    sourceHostOffline: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val kindLabel = deliverableKindLabel(artifact.artifactType)
    val sizeText = formatDeliverableFileSize(artifact.bytes)
    val meta = listOfNotNull(
        kindLabel,
        "v${artifact.version}",
        sizeText,
    ).joinToString(" · ")

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(11.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(11.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 9.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.card),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = deliverableKindIcon(artifact.artifactType),
                    size = 16.dp,
                    tint = colors.control,
                )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    text = artifact.title.ifBlank { kindLabel },
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = meta,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
        if (sourceHostOffline) {
            Text(
                text = YuyuStrings.t("Source computer is offline. Available once it comes back online."),
                style = YuyuType.tag,
                color = colors.warning,
            )
        }
    }
}

@Composable
private fun DeliverableFileRow(
    file: BotDeliverable.File,
    downloading: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val sizeText = formatDeliverableFileSize(file.bytes)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (enabled || downloading) 1f else 0.55f)
            .clip(RoundedCornerShape(11.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(11.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 11.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Box(
            modifier = Modifier
                .size(30.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(colors.card),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.File, size = 16.dp, tint = colors.ink2)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                text = file.name,
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!sizeText.isNullOrBlank()) {
                Text(
                    text = sizeText,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                )
            }
        }
        if (downloading) {
            DotMatrix(size = 13.dp, color = colors.fox, animated = true)
        } else {
            YuyuIconView(icon = YuyuIcon.Share, size = 15.dp, tint = colors.control)
        }
    }
}

private suspend fun downloadAndShareDeliverableFile(
    context: Context,
    host: HostModel,
    ownerBotId: String,
    projectPath: String,
    file: BotDeliverable.File,
    preferOpen: Boolean,
): Result<Unit> = runCatching {
    val cacheRoot = File(context.cacheDir, "bot-deliverables")
    val normalizedProjectPath = stripQualifiedHostPath(projectPath).takeIf { it.isNotBlank() }

    // Deliverable files normally live in the producing Bot's space (ownerBotId), so read that Bot's
    // workspace first before falling back to any explicit project path.
    if (file.hostId.isNullOrBlank() && ownerBotId.isNotBlank()) {
        val workspaceRead = host.botWorkspaceRead(ownerBotId, file.relativePath).getOrNull()
        if (workspaceRead != null) {
            val wsRoot = workspaceRead.workspacePath?.takeIf { it.isNotBlank() }
            if (wsRoot != null) {
                val (downloaded, _, serverMime) = host.client.downloadFileToDir(
                    cacheRoot = cacheRoot,
                    path = file.relativePath,
                    projectPath = wsRoot,
                    hostId = host.id,
                )
                val mime = serverMime.ifBlank {
                    workspaceRead.mediaFile?.mimeType.orEmpty()
                }.ifBlank { file.mimeType.orEmpty() }.ifBlank { "application/octet-stream" }
                withContext(Dispatchers.Main) {
                    shareOrOpenExportedFile(context, downloaded, mime, preferOpen = preferOpen)
                }
                return@runCatching
            }
            if (!workspaceRead.binary) {
                val outDir = File(cacheRoot, "inline").apply { mkdirs() }
                val safeName = file.name.replace(Regex("[^A-Za-z0-9._\\-\\u4e00-\\u9fff]"), "_").ifBlank { "deliverable.txt" }
                val outFile = withContext(Dispatchers.IO) {
                    File(outDir, safeName).apply { writeText(workspaceRead.content, Charsets.UTF_8) }
                }
                val mime = file.mimeType?.takeIf { it.isNotBlank() } ?: "text/plain"
                withContext(Dispatchers.Main) {
                    shareOrOpenExportedFile(context, outFile, mime, preferOpen = preferOpen)
                }
                return@runCatching
            }
        }
    }

    val (downloaded, _, serverMime) = host.client.downloadFileToDir(
        cacheRoot = cacheRoot,
        path = file.relativePath,
        projectPath = normalizedProjectPath,
        hostId = file.hostId ?: host.id,
    )
    val mime = serverMime.ifBlank { file.mimeType.orEmpty() }.ifBlank { "application/octet-stream" }
    withContext(Dispatchers.Main) {
        shareOrOpenExportedFile(context, downloaded, mime, preferOpen = preferOpen)
    }
}.onFailure { err ->
    if (err is CancellationException) throw err
}

/**
 * Send-back bottom sheet aligned with `25-phone-send-back.png`:
 * lets the user forward delivered files via Android share sheet, share PDF only, or copy suggested reply / summary.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotSendBackSheet(
    host: HostModel,
    ownerBotId: String = "",
    projectPath: String,
    parentSessionId: String? = null,
    title: String,
    summaryText: String?,
    replyDraft: String?,
    replyTo: String?,
    deliverables: List<BotDeliverable>,
    onToast: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    val primaryArtifact = remember(deliverables) {
        deliverables.filterIsInstance<BotDeliverable.Artifact>().firstOrNull()
    }
    val primaryFile = remember(deliverables) {
        deliverables.filterIsInstance<BotDeliverable.File>().firstOrNull()
    }
    var busyKey by remember { mutableStateOf<String?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = { if (busyKey == null) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.card,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = if (!replyTo.isNullOrBlank()) {
                    YuyuStrings.tf("Send back to %@", replyTo)
                } else {
                    YuyuStrings.t("Send back")
                },
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier.padding(bottom = 2.dp),
            )

            if (!errorText.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = colors.dangerTint,
                    border = BorderStroke(0.5.dp, colors.dangerBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    SelectionContainer {
                        Text(
                            text = errorText!!,
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                }
            }

            if (primaryArtifact != null || primaryFile != null) {
                SendBackOptionRow(
                    icon = YuyuIcon.Share,
                    title = YuyuStrings.t("Share files…"),
                    subtitle = YuyuStrings.t("Open the Android share sheet to forward to WeChat, Feishu, or other apps"),
                    busy = busyKey == "files",
                    enabled = host.isOnline && busyKey == null,
                    onClick = {
                        busyKey = "files"
                        errorText = null
                        scope.launch {
                            val result = if (primaryArtifact != null) {
                                exportAndShareArtifact(
                                    context = context,
                                    host = host,
                                    artifactId = primaryArtifact.artifactId,
                                    title = primaryArtifact.title.ifBlank { title },
                                    version = primaryArtifact.version,
                                    kind = deliverableArtifactKind(primaryArtifact.artifactType),
                                    format = deliverablePrimaryExportFormat(primaryArtifact.artifactType),
                                    sourceHostId = primaryArtifact.hostId,
                                    sourceSessionId = parentSessionId,
                                    includeNullHostId = primaryArtifact.hostId.isNullOrBlank() && !parentSessionId.isNullOrBlank(),
                                )
                            } else {
                                downloadAndShareDeliverableFile(
                                    context = context,
                                    host = host,
                                    ownerBotId = ownerBotId,
                                    projectPath = projectPath,
                                    file = primaryFile!!,
                                    preferOpen = false,
                                )
                            }
                            busyKey = null
                            result
                                .onSuccess { onDismiss() }
                                .onFailure { err ->
                                    errorText = err.message ?: YuyuStrings.t("Failed")
                                }
                        }
                    },
                )
            }

            if (!replyDraft.isNullOrBlank()) {
                SendBackOptionRow(
                    icon = YuyuIcon.Copy,
                    title = YuyuStrings.t("Copy reply"),
                    subtitle = YuyuStrings.t("Paste this after sending the file"),
                    busy = false,
                    enabled = busyKey == null,
                    onClick = {
                        clipboard.setText(AnnotatedString(replyDraft))
                        onToast(YuyuStrings.t("Copied reply"))
                        onDismiss()
                    },
                )
            }

            if (primaryArtifact != null && primaryArtifact.hostId.isNullOrBlank()) {
                SendBackOptionRow(
                    icon = YuyuIcon.Pdf,
                    title = YuyuStrings.t("Share PDF only"),
                    subtitle = YuyuStrings.t("Easy to open on any phone"),
                    busy = busyKey == "pdf",
                    enabled = host.isOnline && busyKey == null,
                    onClick = {
                        busyKey = "pdf"
                        errorText = null
                        scope.launch {
                            val res = exportAndShareArtifact(
                                context = context,
                                host = host,
                                artifactId = primaryArtifact.artifactId,
                                title = primaryArtifact.title.ifBlank { title },
                                version = primaryArtifact.version,
                                kind = deliverableArtifactKind(primaryArtifact.artifactType),
                                format = ArtifactExportFormat.PDF,
                                sourceHostId = primaryArtifact.hostId,
                                sourceSessionId = parentSessionId,
                                includeNullHostId = primaryArtifact.hostId.isNullOrBlank() && !parentSessionId.isNullOrBlank(),
                            )
                            busyKey = null
                            res
                                .onSuccess { onDismiss() }
                                .onFailure { err ->
                                    errorText = err.message ?: YuyuStrings.t("Failed")
                                }
                        }
                    },
                )
            }

            val summaryPayload = summaryText?.takeIf { it.isNotBlank() } ?: title.takeIf { it.isNotBlank() }
            if (summaryPayload != null) {
                SendBackOptionRow(
                    icon = YuyuIcon.Airdrop,
                    title = YuyuStrings.t("Share summary"),
                    subtitle = YuyuStrings.t("Open the Android share sheet to forward to WeChat, Feishu, or other apps"),
                    busy = false,
                    enabled = busyKey == null,
                    onClick = {
                        shareArtifactPlainText(context, title, summaryPayload)
                        onDismiss()
                    },
                )
                if (replyDraft.isNullOrBlank()) {
                    SendBackOptionRow(
                        icon = YuyuIcon.Copy,
                        title = YuyuStrings.t("Copy summary"),
                        subtitle = YuyuStrings.t("Paste this after sending the file"),
                        busy = false,
                        enabled = busyKey == null,
                        onClick = {
                            clipboard.setText(AnnotatedString(summaryPayload))
                            onToast(YuyuStrings.t("Copied"))
                            onDismiss()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun SendBackOptionRow(
    icon: YuyuIcon,
    title: String,
    subtitle: String,
    busy: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (enabled || busy) 1f else 0.45f)
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.card),
            contentAlignment = Alignment.Center,
        ) {
            if (busy) {
                DotMatrix(size = 14.dp, color = colors.fox, animated = true)
            } else {
                YuyuIconView(icon = icon, size = 17.dp, tint = colors.control)
            }
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            Text(
                text = subtitle,
                style = YuyuType.tag,
                color = colors.ink3,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
    }
}

// ============================================================================
// 4. PersonalAgentHandoffCard (enhanced handoff card in Personal Agent threads)
// ============================================================================

/** Enhanced Bot-to-Bot handoff card supporting Reassign and delivered artifacts when `personal-agent-v1` is active. */
@Composable
fun PersonalAgentHandoffCard(
    entry: BotHandoffEntry,
    host: HostModel,
    hostState: HostUiState,
    app: AppModel,
    currentBotId: String,
    parentSessionId: String? = null,
    onOpenBot: () -> Unit,
    onOpenArtifact: (BotDeliverable.Artifact) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onAskForChanges: (title: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val originBot = remember(hostState.bots, currentBotId) {
        hostState.bots.firstOrNull { it.id == currentBotId }
    }
    // Strict match by handoffId only so Reassign + Undo or recurring same-title runs never collide.
    val liveHandoff = remember(originBot?.handoffs, entry.handoffId) {
        resolveLiveHandoff(originBot, entry.handoffId)
    }
    val effectiveReassignedTo = liveHandoff?.reassignedTo ?: entry.reassignedTo
    val isReassigned = effectiveReassignedTo != null
    val effectiveStatus = when (liveHandoff?.status) {
        BotHandoffStatus.COMPLETED -> BotHandoffEntry.Status.COMPLETED
        BotHandoffStatus.FAILED -> BotHandoffEntry.Status.FAILED
        BotHandoffStatus.RUNNING -> BotHandoffEntry.Status.SENT
        null -> entry.status
    }
    val deliverables = liveHandoff?.deliverables ?: entry.deliverables.orEmpty()

    if (!isReassigned && effectiveStatus == BotHandoffEntry.Status.COMPLETED && deliverables.isNotEmpty()) {
        val syntheticDelivery = remember(entry, liveHandoff, deliverables) {
            BotDeliveryEntry(
                id = entry.id,
                botId = currentBotId,
                requestId = entry.handoffId ?: entry.id,
                title = entry.title?.takeIf { it.isNotBlank() } ?: liveHandoff?.title?.takeIf { it.isNotBlank() } ?: entry.prompt.take(60),
                projectName = liveHandoff?.projectName ?: entry.projectName.orEmpty(),
                projectPath = stripQualifiedHostPath(liveHandoff?.projectPath ?: entry.projectPath.orEmpty()),
                targetHostId = liveHandoff?.targetHostId ?: entry.targetHostId,
                delivery = BotDelivery(summary = (liveHandoff?.summary ?: entry.summary).orEmpty()),
                fromBotId = entry.botId,
                fromBotName = entry.botName,
                workedMs = liveHandoff?.workedMs ?: entry.workedMs,
                deliverables = deliverables,
                replyDraft = liveHandoff?.replyDraft ?: entry.replyDraft,
                replyTo = liveHandoff?.replyTo ?: entry.replyTo,
            )
        }
        PersonalAgentDeliverablesCard(
            entry = syntheticDelivery,
            host = host,
            hostState = hostState,
            app = app,
            currentBotId = currentBotId,
            parentSessionId = parentSessionId,
            onOpenArtifact = onOpenArtifact,
            onAskForChanges = onAskForChanges,
            onRequestReassign = onRequestReassign,
            onRetryRequest = {},
            onOpenWorkSession = { _, _ -> },
            onOpenTask = { _, _ -> },
            modifier = modifier,
        )
        return
    }

    val colors = Palette.colors
    val targetBot = remember(hostState.bots, entry.botId) {
        hostState.bots.firstOrNull { it.id == entry.botId }
    }
    val botLabel = entry.botName.ifBlank { targetBot?.name ?: "@${entry.botHandle}" }
    val title = entry.title?.takeIf { it.isNotBlank() }
        ?: liveHandoff?.title?.takeIf { it.isNotBlank() }
        ?: entry.prompt
    val effectiveWorkspace = liveHandoff?.workspace ?: entry.workspace
    val effectiveProjectName = (liveHandoff?.projectName ?: entry.projectName).orEmpty()
    val effectiveProjectPath = stripQualifiedHostPath((liveHandoff?.projectPath ?: entry.projectPath).orEmpty())
    val effectiveTargetHostName = (liveHandoff?.targetHostName ?: entry.targetHostName).orEmpty()
    val placeLabel = when {
        effectiveWorkspace == true -> YuyuStrings.t("Bot space")
        effectiveProjectName.isNotBlank() -> effectiveProjectName
        effectiveProjectPath.isNotBlank() -> BotV2Labels.shortenGrantPath(effectiveProjectPath)
        else -> ""
    }
    val whereText = listOfNotNull(
        effectiveTargetHostName.takeIf { it.isNotBlank() },
        placeLabel.takeIf { it.isNotBlank() },
    ).joinToString(" · ")
    val reasonText = (liveHandoff?.routingReason ?: entry.routingReason)?.takeIf { it.isNotBlank() }
    val canReassign = hostState.supportsPersonalAgent &&
        !isReassigned &&
        !entry.handoffId.isNullOrBlank() &&
        effectiveStatus != BotHandoffEntry.Status.COMPLETED
    val shape = RoundedCornerShape(14.dp)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = shape,
        color = colors.card,
        border = BorderStroke(0.5.dp, colors.line),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .alpha(if (isReassigned) 0.72f else 1f)
                .clickable(onClick = onOpenBot)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (targetBot != null) {
                    BotAvatarView(
                        avatar = targetBot.avatar,
                        name = targetBot.name,
                        size = 24.dp,
                        botId = targetBot.id,
                        host = host,
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(RoundedCornerShape(percent = 26))
                            .background(colors.primaryBg),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Bot, size = 13.dp, tint = colors.primaryInk)
                    }
                }
                Text(
                    text = YuyuStrings.tf("Handed to %@", botLabel),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val (statusText, statusColor) = when {
                    isReassigned -> (effectiveReassignedTo?.botName?.takeIf { it.isNotBlank() }
                        ?.let { YuyuStrings.tf("Reassigned to %@", it) }
                        ?: YuyuStrings.t("Reassigned")) to colors.ink3
                    effectiveStatus == BotHandoffEntry.Status.COMPLETED -> YuyuStrings.t("Handed back") to colors.success
                    effectiveStatus == BotHandoffEntry.Status.FAILED -> YuyuStrings.t("Couldn't finish") to colors.dangerStrong
                    else -> YuyuStrings.t("Running") to colors.fox
                }
                Text(
                    text = statusText,
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = statusColor,
                )
            }
            val body = (liveHandoff?.summary ?: entry.summary)?.takeIf { it.isNotBlank() } ?: title
            if (body.isNotBlank()) {
                Text(
                    text = body,
                    style = YuyuType.facts.copy(
                        textDecoration = if (isReassigned) TextDecoration.LineThrough else TextDecoration.None,
                    ),
                    color = if (isReassigned) colors.ink3 else colors.ink2,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!isReassigned && (whereText.isNotBlank() || reasonText != null)) {
                Text(
                    text = listOfNotNull(whereText.takeIf { it.isNotBlank() }, reasonText).joinToString(" · "),
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (canReassign) {
                ReceiptActionChip(
                    label = if (effectiveStatus == BotHandoffEntry.Status.FAILED) {
                        YuyuStrings.t("Hand to someone else")
                    } else {
                        YuyuStrings.t("Reassign")
                    },
                    icon = YuyuIcon.TurnDown,
                    enabled = host.isOnline,
                    onClick = {
                        onRequestReassign(
                            ReassignSheetRequest(
                                handoffId = entry.handoffId,
                                jobTitle = title,
                                currentTargetBotId = entry.botId,
                            ),
                        )
                    },
                )
            }
        }
    }
}

// ============================================================================
// 5. PendingBotSharesStrip (offline outbox status inside BotChatScreen)
// ============================================================================

/** Strip displaying locally queued or failed shares targeting this Bot. */
@Composable
fun PendingBotSharesStrip(
    items: List<PendingBotShare>,
    isOnline: Boolean,
    onRetry: (shareId: String) -> Unit,
    onCancel: (shareId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (items.isEmpty()) return
    val colors = Palette.colors

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        items.forEach { item ->
            val failed = item.state == PendingBotShareState.FAILED
            val sending = item.state == PendingBotShareState.SENDING
            val preview = item.text.trim().ifEmpty {
                item.sharedFiles.firstOrNull()?.name ?: YuyuStrings.t("Queued locally")
            }
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = if (failed) colors.dangerTint else colors.warningTint,
                border = BorderStroke(
                    0.5.dp,
                    if (failed) colors.dangerBorder else colors.warning.copy(alpha = 0.25f),
                ),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 11.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    if (sending) {
                        DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                    } else {
                        YuyuIconView(
                            icon = if (failed) YuyuIcon.AlertCircle else YuyuIcon.WifiOff,
                            size = 15.dp,
                            tint = if (failed) colors.dangerStrong else colors.warning,
                        )
                    }
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = when {
                                sending -> YuyuStrings.t("Sending…")
                                failed -> item.lastError?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Failed")
                                else -> YuyuStrings.tf("Waiting for %@ to come online", item.hostName)
                            },
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = if (failed) colors.dangerStrong else colors.warning,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = preview,
                            style = YuyuType.tag,
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (!sending && (failed || isOnline)) {
                        Text(
                            text = if (failed) YuyuStrings.t("Try again") else YuyuStrings.t("Send now"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.control,
                            modifier = Modifier
                                .clip(RoundedCornerShape(7.dp))
                                .clickable { onRetry(item.id) }
                                .padding(horizontal = 6.dp, vertical = 4.dp),
                        )
                    }
                    if (!sending) {
                        val removeDesc = YuyuStrings.t("Cancel")
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .semantics {
                                    contentDescription = removeDesc
                                    role = Role.Button
                                }
                                .clickable { onCancel(item.id) },
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Close, size = 13.dp, tint = colors.ink3)
                        }
                    }
                }
            }
        }
    }
}
