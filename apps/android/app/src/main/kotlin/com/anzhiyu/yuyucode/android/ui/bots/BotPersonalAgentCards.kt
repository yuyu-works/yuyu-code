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
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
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
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.work
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.share.PendingBotShareState
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.artifacts.ArtifactExportFormat
import com.anzhiyu.yuyucode.android.ui.artifacts.exportAndShareArtifact
import com.anzhiyu.yuyucode.android.ui.artifacts.exportArtifactToFile
import com.anzhiyu.yuyucode.android.ui.artifacts.shareArtifactPlainText
import com.anzhiyu.yuyucode.android.ui.artifacts.shareMultipleFiles
import com.anzhiyu.yuyucode.android.ui.artifacts.stripMarkdownToPlainText
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuMarkdown
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItem
import com.anzhiyu.yuyucode.kit.client.downloadFileToDir
import com.anzhiyu.yuyucode.kit.core.HostRpcException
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
import com.anzhiyu.yuyucode.kit.model.FromHandoff
import com.anzhiyu.yuyucode.kit.model.HandoffReply
import com.anzhiyu.yuyucode.kit.model.isCutOff
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.startOfDayMs
import java.io.File
import java.time.ZoneId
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

// Strip card source before stripping the fence markers that identify it.
private fun botReplyPlainText(markdown: String): String =
    stripMarkdownToPlainText(ReplyCard.plain(markdown))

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

/**
 * Classifies a `bots.reassign` result by the new work it names, so an empty response never fakes success.
 * A computer also sets `originalPromptUnavailable` on a job it did reassign from what it still had, and
 * would refuse a second try as already reassigned.
 */
internal fun classifyReassignResult(result: BotReassignResult): ReassignSubmissionState = when {
    result.request != null || result.handoff != null -> ReassignSubmissionState.SUCCEEDED
    result.originalPromptUnavailable == true -> ReassignSubmissionState.NEEDS_PROMPT
    else -> ReassignSubmissionState.NO_OP_FAILED
}

/**
 * True when the user has to describe a job again before it is reassigned: its computer lost the original
 * request in a restart, and no work of the job has it either.
 */
internal fun reassignNeedsPrompt(handoff: BotHandoffView?, botRequests: List<BotRequest>): Boolean =
    handoff?.originalPromptUnavailable == true &&
        botRequests.none { it.source.handoffId == handoff.id && it.prompt.isNotBlank() }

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
        .sortedWith(compareBy<BotView>({ it.id != currentTargetBotId }, { it.paused }))
        .map { bot ->
            ReassignCandidate(
                bot = bot,
                isCurrent = !currentTargetBotId.isNullOrBlank() && bot.id == currentTargetBotId,
            )
        }
}

private val offlineComputer = Regex("""(.+?) is (?:still )?offline\.?""")

/**
 * Maps host RPC refusal codes/reasons to localized EN/ZH copy so Chinese UI never surfaces
 * raw English host messages or raw filesystem path errors.
 */
internal fun localizePersonalAgentError(
    error: Throwable?,
    fallback: String,
    chinese: Boolean = YuyuStrings.isChinese(),
): String {
    val rpc = error as? HostRpcException
    val reason = rpc?.reason?.trim()?.lowercase(Locale.ROOT)
    val code = rpc?.code?.trim()?.lowercase(Locale.ROOT)
    // The code alone does not say that a computer is away, nor which one.
    if ((reason ?: code) == "conflict") {
        offlineComputer.matchEntire(error?.message?.trim().orEmpty())
            ?.let { return YuyuStrings.tf("%@ is offline.", it.groupValues[1]) }
    }
    val mappedKey = when (reason ?: code) {
        "bot_paused" -> "Unpause this Bot before reassigning work to it."
        "already_reassigned" -> "This job has already been reassigned."
        "daily_limit" -> "That Bot reached its daily task limit."
        "plan_quota" -> "You reached your current plan limit."
        "private", "accept_handoffs_off", "forbidden" -> "That Bot cannot accept handed-off work."
        "host_offline", "offline" -> "Source computer is offline. Available once it comes back online."
        "not_found" -> "This item is no longer available."
        "timeout", "disconnected", "unavailable", "host_restarted" ->
            "The computer did not respond. Check its connection and try again."
        "conflict" -> "This action is no longer available for the current status."
        else -> null
    }
    if (mappedKey != null) return YuyuStrings.t(mappedKey)
    val raw = error?.message?.trim().orEmpty()
    if (raw.isEmpty()) return fallback
    // Avoid exposing raw file paths or untranslated English host diagnostics in Chinese UI.
    val looksLikeFilePath = raw.contains("/data/") || raw.contains("/cache/") || raw.contains("ENOENT")
    if (looksLikeFilePath) return fallback
    if (chinese && raw.none { ch -> ch in '\u4e00'..'\u9fff' }) return fallback
    return raw
}

/** Finds the latest linked [BotRequest] belonging to a handed-off job via `source.handoffId`. */
internal fun resolveLinkedHandoffRequest(
    botRequests: List<BotRequest>,
    handoffId: String?,
): BotRequest? {
    val cleanId = handoffId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val matches = botRequests.filter { it.source?.handoffId == cleanId }
    if (matches.isEmpty()) return null
    return matches.firstOrNull { it.status.waitsForUser }
        ?: matches.firstOrNull { it.status == BotRequestStatus.WaitingHost }
        ?: matches.firstOrNull { it.status == BotRequestStatus.Running }
        ?: matches.firstOrNull { it.status == BotRequestStatus.Queued }
        ?: matches.maxByOrNull { it.updatedAt }
}

/**
 * True while a job waits for the user. A question nobody answers for 30 minutes gives up its slot and turns
 * into `approval_timeout`, but it stays open for a day, and an answer carries the job on.
 */
internal val BotRequestStatus.waitsForUser: Boolean
    get() = this == BotRequestStatus.WaitingUser || this == BotRequestStatus.ApprovalTimeout

// The computer reports a cancelled or expired hand-off as `failed`, told apart only by these sentences.
private val CANCELLED_HANDOFF_RESULT =
    Regex("""Task ".*" was cancelled\.|Parent task was cancelled\.""", RegexOption.DOT_MATCHES_ALL)
private val EXPIRED_HANDOFF_RESULT = Regex("""Task ".*" expired\.""", RegexOption.DOT_MATCHES_ALL)

/**
 * How a hand-off reported as `failed` really ended: Cancelled, Expired or Failed. [result] is the text it
 * ended with; [linkedStatus] stands in until that text arrives.
 */
internal fun resolveFailedHandoffStatus(
    result: String?,
    linkedStatus: BotRequestStatus? = null,
): BotRequestStatus {
    val text = result?.trim().orEmpty()
    return when {
        CANCELLED_HANDOFF_RESULT.matches(text) -> BotRequestStatus.Cancelled
        EXPIRED_HANDOFF_RESULT.matches(text) -> BotRequestStatus.Expired
        text.isEmpty() && linkedStatus == BotRequestStatus.Cancelled -> BotRequestStatus.Cancelled
        text.isEmpty() && linkedStatus == BotRequestStatus.Expired -> BotRequestStatus.Expired
        else -> BotRequestStatus.Failed
    }
}

/**
 * Derives the one [BotRequestStatus] a handed-off job shows. Its request says how the job is going; once the
 * hand-off has ended, its own outcome stands, since that request stays in the ledger and may change again.
 */
internal fun resolveEffectiveHandoffStatus(
    entryStatus: BotHandoffEntry.Status,
    liveHandoff: BotHandoffView?,
    linkedRequest: BotRequest?,
    result: String? = null,
): BotRequestStatus {
    val outcome = when (liveHandoff?.status) {
        BotHandoffStatus.COMPLETED -> BotHandoffEntry.Status.COMPLETED
        BotHandoffStatus.FAILED -> BotHandoffEntry.Status.FAILED
        BotHandoffStatus.RUNNING, null -> entryStatus
    }
    return when (outcome) {
        BotHandoffEntry.Status.COMPLETED -> BotRequestStatus.Delivered
        BotHandoffEntry.Status.FAILED -> resolveFailedHandoffStatus(result, linkedRequest?.status)
        BotHandoffEntry.Status.SENT -> linkedRequest?.status ?: BotRequestStatus.Running
    }
}

/** The jobs a Bot handed to other Bots, in the groups its Tasks list its own in. */
internal data class HandedOffJobs(
    val needsYou: List<BotHandoffView> = emptyList(),
    val running: List<BotHandoffView> = emptyList(),
    val queued: List<BotHandoffView> = emptyList(),
    val waitingHost: List<BotHandoffView> = emptyList(),
    val todayDone: List<BotHandoffView> = emptyList(),
) {
    /** How many of the handed-off jobs listed in a Bot's Tasks view came in or ended today. */
    fun todayCount(
        nowMs: Double = System.currentTimeMillis().toDouble(),
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): Int {
        val dayStart = startOfDayMs(nowMs, zoneId)
        return (needsYou + running + queued + waitingHost + todayDone).count { ho ->
            ho.createdAt >= dayStart ||
                (ho.status == BotHandoffStatus.COMPLETED && (ho.endedAt ?: ho.createdAt) >= dayStart)
        }
    }
}

/**
 * Sorts the jobs [bot] handed on by how they really stand, as the desktop does: a hand-off runs from the start,
 * while its request may still wait for the user, a slot or a computer. A job handed to [bot] is its own work,
 * and one reassigned since is listed where it went.
 */
internal fun handedOffJobs(
    bot: BotView,
    requests: List<BotRequest>,
    nowMs: Double = System.currentTimeMillis().toDouble(),
    zoneId: ZoneId = ZoneId.systemDefault(),
): HandedOffJobs {
    val dayStart = startOfDayMs(nowMs, zoneId)
    val handedOn = bot.handoffs.orEmpty().filter { it.toBotId != bot.id && it.reassignedTo == null }
    val (live, ended) = handedOn.partition { it.status == BotHandoffStatus.RUNNING }
    val byGroup = live.groupBy { handoff ->
        val status = resolveLinkedHandoffRequest(requests, handoff.id)?.status
        when {
            status?.waitsForUser == true -> BotRequestStatus.WaitingUser
            status == BotRequestStatus.WaitingHost || status == BotRequestStatus.Queued -> status
            else -> BotRequestStatus.Running
        }
    }
    return HandedOffJobs(
        needsYou = byGroup[BotRequestStatus.WaitingUser].orEmpty(),
        running = byGroup[BotRequestStatus.Running].orEmpty(),
        queued = byGroup[BotRequestStatus.Queued].orEmpty(),
        waitingHost = byGroup[BotRequestStatus.WaitingHost].orEmpty(),
        todayDone = ended.filter {
            it.status == BotHandoffStatus.COMPLETED && (it.endedAt ?: it.createdAt) >= dayStart
        },
    )
}

/** Why a job expired, in the app's own words when the computer names one of its fixed reasons. */
internal fun expiredJobReason(request: BotRequest?): String? {
    if (request == null) return null
    return when (request.errorCode) {
        "bot_offline" -> request.targetHostName.takeIf { it.isNotBlank() }
            ?.let { YuyuStrings.tf("%@ stayed offline", it) }
        "bot_no_answer" -> YuyuStrings.t("No one answered within 24 hours")
        else -> request.error?.takeIf { it.isNotBlank() }
    }
}

/** Returns true while a job can still be cancelled, also when it waits for its computer or for the user. */
internal fun canCancelPersonalJob(
    status: BotRequestStatus,
    reassignedTo: BotReassignRef?,
): Boolean = reassignedTo == null &&
    (status.isWorking || status.waitsForUser || status == BotRequestStatus.WaitingHost)

/**
 * Returns true when a Personal Agent routing receipt or handoff can still be reassigned (including Expired).
 * An ended job whose result card is in the chat ([hasReturnCard]) is handed on from that card only.
 */
internal fun canReassignJob(
    status: BotRequestStatus,
    reassignedTo: BotReassignRef?,
    supportsPersonalAgent: Boolean,
    hasReturnCard: Boolean = false,
): Boolean {
    if (!supportsPersonalAgent) return false
    if (reassignedTo != null) return false
    if (hasReturnCard && status.isTerminal) return false
    return when (status) {
        BotRequestStatus.Delivered,
        BotRequestStatus.Cancelled,
        -> false
        else -> true
    }
}

/** Returns true when "Try again" is valid: self-done work that failed or waited out its day, never handed-off work. */
internal fun canRetryPersonalJob(
    status: BotRequestStatus,
    reassignedTo: BotReassignRef?,
    isSelfRun: Boolean,
): Boolean {
    if (!isSelfRun || reassignedTo != null) return false
    return status == BotRequestStatus.Failed || status == BotRequestStatus.Expired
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
 * Finds the best timeline entry for [requestId] (or a linked `handoffId`) to scroll to and highlight:
 * resolves [requestId] via [botRequests] to its `source.handoffId`, then prefers a matching
 * `BotDelivery` or `User(from.handoff)` return card, then `BotHandoff`, then `BotReceipt`.
 */
internal fun findDeliveryTimelineTarget(
    items: List<SessionTimelineItem>,
    requestId: String,
    headerCount: Int,
    botRequests: List<BotRequest> = emptyList(),
): DeliveryTimelineTarget? {
    val cleanId = requestId.trim()
    if (cleanId.isEmpty()) return null
    val linkedHandoffId = botRequests
        .firstOrNull { it.id == cleanId }
        ?.source
        ?.handoffId
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
    val matchIds = buildSet {
        add(cleanId)
        if (linkedHandoffId != null) add(linkedHandoffId)
    }

    var handoffReturnMatch: DeliveryTimelineTarget? = null
    var handoffFallback: DeliveryTimelineTarget? = null
    var receiptFallback: DeliveryTimelineTarget? = null

    items.forEachIndexed { idx, item ->
        val entry = (item as? SessionTimelineItem.Entry)?.entry ?: return@forEachIndexed
        val lazyIdx = idx + headerCount
        when (entry) {
            is ThreadEntry.BotDelivery -> {
                if (entry.entry.requestId in matchIds || entry.id in matchIds) {
                    return DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                }
            }
            is ThreadEntry.User -> {
                val fromHandoffId = entry.entry.from?.handoff?.id
                if (fromHandoffId != null && fromHandoffId in matchIds) {
                    handoffReturnMatch = DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                }
            }
            is ThreadEntry.BotHandoff -> {
                if (entry.entry.handoffId in matchIds || entry.id in matchIds) {
                    if (handoffFallback == null) {
                        handoffFallback = DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                    }
                }
            }
            is ThreadEntry.BotReceipt -> {
                if (entry.entry.jobs.any { it.requestId in matchIds || it.handoffId in matchIds }) {
                    if (receiptFallback == null) {
                        receiptFallback = DeliveryTimelineTarget(lazyListIndex = lazyIdx, entryId = entry.id)
                    }
                }
            }
            else -> Unit
        }
    }
    return handoffReturnMatch ?: handoffFallback ?: receiptFallback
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
        "page" -> ArtifactKind.WEB
        else -> ArtifactKind.fromWireKind(artifactType.trim().lowercase(Locale.ROOT))
    }

/** Maps a deliverable's wire `artifactType` string to its localized display label. */
internal fun deliverableKindLabel(artifactType: String): String = when (deliverableArtifactKind(artifactType)) {
    ArtifactKind.SHEET -> YuyuStrings.t("Spreadsheet")
    ArtifactKind.DOCUMENT -> YuyuStrings.t("Document")
    ArtifactKind.SLIDES -> YuyuStrings.t("Slides (assistant)")
    ArtifactKind.CANVAS -> YuyuStrings.t("Canvas")
    ArtifactKind.WEB -> YuyuStrings.t("Web page")
    ArtifactKind.DIAGRAM -> YuyuStrings.t("Diagram")
    ArtifactKind.UNKNOWN -> YuyuStrings.t("Artifact")
}

/** Maps a deliverable's wire `artifactType` string to its primary shareable export format. */
internal fun deliverablePrimaryExportFormat(artifactType: String): ArtifactExportFormat? =
    when (deliverableArtifactKind(artifactType)) {
        ArtifactKind.SHEET -> ArtifactExportFormat.EXCEL
        ArtifactKind.DOCUMENT -> ArtifactExportFormat.WORD
        ArtifactKind.SLIDES -> ArtifactExportFormat.POWERPOINT
        ArtifactKind.CANVAS, ArtifactKind.WEB -> ArtifactExportFormat.PDF
        ArtifactKind.DIAGRAM, ArtifactKind.UNKNOWN -> null
    }

/** Maps a deliverable's wire `artifactType` to a clear vector icon. */
internal fun deliverableKindIcon(artifactType: String): YuyuIcon = when (deliverableArtifactKind(artifactType)) {
    ArtifactKind.SHEET -> YuyuIcon.Table
    ArtifactKind.DOCUMENT -> YuyuIcon.Doc
    ArtifactKind.SLIDES -> YuyuIcon.Slides
    ArtifactKind.CANVAS -> YuyuIcon.Design
    ArtifactKind.WEB -> YuyuIcon.Web
    ArtifactKind.DIAGRAM -> YuyuIcon.Flowchart
    ArtifactKind.UNKNOWN -> YuyuIcon.Artifacts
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
            .background(colors.subtle)
            .padding(
                horizontal = if (compact) 5.dp else 6.dp,
                vertical = if (compact) 1.dp else 2.dp,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        if (!compact) {
            YuyuIconView(icon = YuyuIcon.Sparkles, size = 10.dp, tint = colors.ink2)
        }
        Text(
            text = YuyuStrings.t("Assistant"),
            style = YuyuType.tag.copy(
                fontSize = if (compact) 9.5.sp else 10.5.sp,
                fontWeight = FontWeight.SemiBold,
            ),
            color = colors.ink2,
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
    app: AppModel,
    parentSessionId: String? = null,
    hasSeparateDeliveryCard: (requestId: String) -> Boolean = { false },
    onOpenArtifact: (BotDeliverable.Artifact) -> Unit = {},
    onAskForChanges: (title: String) -> Unit = {},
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
                    app = app,
                    parentSessionId = parentSessionId,
                    hasSeparateDeliveryCard = hasSeparateDeliveryCard(job.requestId),
                    onOpenArtifact = onOpenArtifact,
                    onAskForChanges = onAskForChanges,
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
    app: AppModel,
    parentSessionId: String? = null,
    hasSeparateDeliveryCard: Boolean = false,
    onOpenArtifact: (BotDeliverable.Artifact) -> Unit = {},
    onAskForChanges: (title: String) -> Unit = {},
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onJumpToDelivery: (requestId: String) -> Unit,
    onRetryRequest: (requestId: String) -> Unit,
    onCancelRequest: (requestId: String) -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val animateMotion = botMotionEnabled()
    var detailsExpanded by remember(job.requestId) { mutableStateOf(false) }
    var menuOpen by remember(job.requestId) { mutableStateOf(false) }
    var sendBackOpen by remember(job.requestId) { mutableStateOf(false) }
    var busyFileKey by remember(job.requestId) { mutableStateOf<String?>(null) }

    val status = liveRequest?.status ?: job.status
    val reassignedTo = liveRequest?.reassignedTo ?: job.reassignedTo
    val isReassigned = reassignedTo != null
    val cutOff = liveRequest?.isCutOff == true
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
        YuyuStrings.tf("Handed to %@ (assistant)", targetBotName.orEmpty())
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
    val accessLabel = (liveRequest?.level ?: job.level)?.let { level ->
        val lvl = BotV2Labels.grantLevelLabel(level)
        if (placeLabel.isNotBlank()) "$placeLabel ($lvl)" else lvl
    }
    val hasDetails = whereText.isNotBlank() || reasonText != null || accessLabel != null
    val canReassign = canReassignJob(
        status = status,
        reassignedTo = reassignedTo,
        supportsPersonalAgent = hostState.supportsPersonalAgent,
    )
    val canRetry = canRetryPersonalJob(
        status = status,
        reassignedTo = reassignedTo,
        isSelfRun = isSelfRun,
    )
    val effectiveSessionId = liveRequest?.sessionId ?: job.sessionId
    val effectiveTargetHostId = liveRequest?.targetHostId ?: job.targetHostId
    val endReason = when (status) {
        BotRequestStatus.Failed -> liveRequest?.error?.takeIf { it.isNotBlank() }
        BotRequestStatus.Expired -> expiredJobReason(liveRequest)
        else -> null
    }
    val jobDeliverables = remember(liveRequest?.deliverables, job.deliverables) {
        (liveRequest?.deliverables?.takeIf { it.isNotEmpty() } ?: job.deliverables).orEmpty()
    }
    val summaryText = liveRequest?.summary?.takeIf { it.isNotBlank() }
        ?: liveRequest?.delivery?.summary?.takeIf { it.isNotBlank() }
    val showInlineResults = !isReassigned && status == BotRequestStatus.Delivered && !hasSeparateDeliveryCard &&
        (jobDeliverables.isNotEmpty() || !summaryText.isNullOrBlank())

    val (statusLabel, statusFg, statusBg) = when {
        isReassigned -> Triple(
            reassignedTo?.botName?.takeIf { it.isNotBlank() }?.let {
                YuyuStrings.tf("Reassigned to %@", it)
            } ?: YuyuStrings.t("Reassigned"),
            colors.ink3,
            colors.subtle,
        )
        cutOff -> Triple(YuyuStrings.t("Interrupted"), colors.warning, colors.warningTint)
        status.waitsForUser -> Triple(YuyuStrings.t("Needs you"), colors.att, colors.attTint)
        status == BotRequestStatus.Running -> Triple(YuyuStrings.t("Working"), colors.ink2, colors.subtle)
        status == BotRequestStatus.Delivered -> Triple(YuyuStrings.t("Returned"), colors.success, colors.successTint)
        status == BotRequestStatus.Failed -> Triple(YuyuStrings.t("Couldn't finish"), colors.dangerStrong, colors.dangerTint)
        status == BotRequestStatus.WaitingHost -> Triple(YuyuStrings.t("Waiting for computer (assistant)"), colors.warning, colors.warningTint)
        status == BotRequestStatus.Cancelled -> Triple(YuyuStrings.t("Cancelled"), colors.ink3, colors.subtle)
        status == BotRequestStatus.Expired -> Triple(YuyuStrings.t("Expired"), colors.ink3, colors.subtle)
        else -> Triple(YuyuStrings.t("Queued"), colors.ink2, colors.subtle)
    }

    val openAction: () -> Unit = {
        when {
            status == BotRequestStatus.Delivered && hasSeparateDeliveryCard -> onJumpToDelivery(job.requestId)
            !effectiveSessionId.isNullOrBlank() -> onOpenWorkSession(effectiveTargetHostId, effectiveSessionId)
            entryBotId.isNotBlank() -> onOpenTask(entryBotId, job.requestId)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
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
                    modifier = Modifier.alpha(if (isReassigned) 0.65f else 1f),
                    botId = targetBot.id,
                    host = host,
                    offline = !host.isOnline,
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(24.dp)
                        .alpha(if (isReassigned) 0.65f else 1f)
                        .clip(RoundedCornerShape(percent = 26))
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        icon = if (isSelfRun) YuyuIcon.Sparkles else YuyuIcon.Bot,
                        size = 13.dp,
                        tint = colors.ink2,
                    )
                }
            }
            Text(
                text = routingLabel,
                style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                color = if (isReassigned) colors.ink2 else colors.ink,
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
                    status == BotRequestStatus.Running -> DotMatrix(size = 9.dp, color = colors.fox, animated = animateMotion)
                    status == BotRequestStatus.Delivered -> YuyuIconView(YuyuIcon.CheckCircle, size = 11.dp, tint = statusFg)
                    status == BotRequestStatus.WaitingHost -> YuyuIconView(YuyuIcon.WifiOff, size = 11.dp, tint = statusFg)
                    status == BotRequestStatus.Failed -> YuyuIconView(YuyuIcon.XCircle, size = 11.dp, tint = statusFg)
                    status.waitsForUser -> YuyuIconView(YuyuIcon.AlertCircle, size = 11.dp, tint = statusFg)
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

        if (!isReassigned && cutOff) {
            Text(
                text = YuyuStrings.t("What it did so far is kept"),
                style = YuyuType.tag,
                color = colors.ink3,
            )
        }

        // Why it ended without a result
        if (!isReassigned && endReason != null) {
            SelectionContainer {
                Text(
                    text = endReason,
                    style = YuyuType.tag,
                    color = if (status == BotRequestStatus.Failed) colors.dangerStrong else colors.ink3,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        // Inline deliverables & Markdown summary for self-done work with no separate BotDelivery card
        if (showInlineResults) {
            if (!summaryText.isNullOrBlank()) {
                YuyuMarkdown(markdown = summaryText, modifier = Modifier.fillMaxWidth())
            }
            if (jobDeliverables.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    jobDeliverables.forEach { item ->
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
                                    fromBotId = targetBotId,
                                    entryBotId = entryBotId,
                                    currentBotId = entryBotId,
                                )
                                DeliverableFileRow(
                                    file = item,
                                    downloading = busyFileKey == item.stableKey,
                                    enabled = host.isOnline && busyFileKey == null,
                                    onClick = {
                                        busyFileKey = item.stableKey
                                        scope.launch {
                                            downloadAndShareDeliverableFile(
                                                context = context,
                                                host = host,
                                                ownerBotId = ownerBotId,
                                                projectPath = job.projectPath,
                                                file = item,
                                                preferOpen = true,
                                            ).onFailure { err ->
                                                app.showToast(
                                                    localizePersonalAgentError(err, YuyuStrings.t("Download failed")),
                                                )
                                            }
                                            busyFileKey = null
                                        }
                                    },
                                )
                            }
                            is BotDeliverable.CodeChange -> Unit
                        }
                    }
                }
            }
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
                YuyuButton(
                    text = YuyuStrings.t("Send back (assistant)"),
                    icon = YuyuIcon.Share,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    modifier = Modifier.weight(1f),
                    onClick = { sendBackOpen = true },
                )
            }
        }

        // Expandable details block (Where / Why this pick / Can see)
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
                    ReceiptDetailFactRow(label = YuyuStrings.t("Where (assistant)"), value = whereText)
                }
                if (reasonText != null) {
                    ReceiptDetailFactRow(label = YuyuStrings.t("Why this pick"), value = reasonText)
                }
                if (accessLabel != null) {
                    ReceiptDetailFactRow(label = YuyuStrings.t("Can see"), value = accessLabel)
                }
            }
        }

        // Action footer row
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            if (status == BotRequestStatus.Delivered && !isReassigned && hasSeparateDeliveryCard) {
                ReceiptActionChip(
                    label = YuyuStrings.t("Jump to result"),
                    icon = YuyuIcon.ChevronDown,
                    emphasized = true,
                    onClick = { onJumpToDelivery(job.requestId) },
                )
            }
            if (cutOff && !isReassigned) {
                ReceiptActionChip(
                    label = YuyuStrings.t("Resume"),
                    icon = YuyuIcon.Play,
                    emphasized = true,
                    enabled = host.isOnline,
                    onClick = { onRetryRequest(job.requestId) },
                )
            }
            if (canRetry) {
                ReceiptActionChip(
                    label = YuyuStrings.t("Try again"),
                    icon = YuyuIcon.Refresh,
                    emphasized = true,
                    enabled = host.isOnline,
                    onClick = { onRetryRequest(job.requestId) },
                )
            }
            if (canReassign) {
                ReceiptActionChip(
                    label = if (status == BotRequestStatus.Failed || status == BotRequestStatus.Expired) {
                        YuyuStrings.t("Hand to another Bot")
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
                    if (canCancelPersonalJob(status, reassignedTo) && host.isOnline) {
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

    if (sendBackOpen) {
        val ownerBotId = resolveDeliverableOwnerBotId(
            fromBotId = targetBotId,
            entryBotId = entryBotId,
            currentBotId = entryBotId,
        )
        BotSendBackSheet(
            host = host,
            ownerBotId = ownerBotId,
            projectPath = job.projectPath,
            parentSessionId = parentSessionId,
            title = title,
            summaryText = summaryText,
            deliverables = jobDeliverables,
            onToast = { app.showToast(it) },
            onDismiss = { sendBackOpen = false },
        )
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
    onReassigned: (result: BotReassignResult, targetName: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val candidates = remember(
        hostState.botsInOrder,
        hostState.effectivePersonalBotId,
        request.currentTargetBotId,
        originBotId,
    ) {
        resolveReassignCandidates(
            bots = hostState.botsInOrder,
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
    val selfName = selfBot?.name ?: YuyuStrings.t("Personal Assistant")
    val isCurrentlySelf = isReassignCurrentlySelf(request.currentTargetBotId, selfBotId)
    val needsPrompt = remember(hostState.bots, hostState.botRequests, originBotId, request.handoffId) {
        val originBot = hostState.bots.firstOrNull { it.id == originBotId }
        reassignNeedsPrompt(resolveLiveHandoff(originBot, request.handoffId), hostState.botRequests)
    }

    fun submit(target: BotReassignTarget, targetName: String, busyKey: String, promptOverride: String? = null) {
        if (busyTargetKey != null) return
        if (!host.isOnline) {
            errorMessage = YuyuStrings.t("You can reassign once the computer is back online.")
            return
        }
        errorMessage = null
        if (needsPrompt && promptOverride.isNullOrBlank()) {
            pendingPromptTarget = Triple(target, targetName, busyKey)
            return
        }
        busyTargetKey = busyKey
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
                errorMessage = localizePersonalAgentError(err, YuyuStrings.t("Action failed"))
                return@launch
            }
            host.reassignBotWork(params)
                .onSuccess { result ->
                    busyTargetKey = null
                    when (classifyReassignResult(result)) {
                        ReassignSubmissionState.SUCCEEDED -> {
                            pendingPromptTarget = null
                            haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                            onReassigned(result, targetName)
                        }
                        ReassignSubmissionState.NEEDS_PROMPT -> {
                            pendingPromptTarget = Triple(target, targetName, busyKey)
                        }
                        ReassignSubmissionState.NO_OP_FAILED -> {
                            errorMessage = YuyuStrings.t("Action failed")
                        }
                    }
                }
                .onFailure { err ->
                    busyTargetKey = null
                    errorMessage = localizePersonalAgentError(err, YuyuStrings.t("Action failed"))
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
                    text = YuyuStrings.t("You can reassign once the computer is back online."),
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
                    Text(
                        text = YuyuStrings.t(
                            "The original request is no longer available after a restart. Add a short task description to reassign.",
                        ),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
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
                            rowBusy -> DotMatrix(size = 13.dp, color = colors.ink3, animated = true)
                            candidate.isCurrent -> {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = YuyuStrings.t("Current (assistant)"),
                                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                        color = colors.control,
                                    )
                                    YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                }
                            }
                            else -> Unit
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
                                .background(colors.subtle),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Sparkles, size = 17.dp, tint = colors.ink2)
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
                        selfBusy -> DotMatrix(size = 13.dp, color = colors.ink3, animated = true)
                        isCurrentlySelf -> {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = YuyuStrings.t("Current (assistant)"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.control,
                                )
                                YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                            }
                        }
                        else -> Unit
                    }
                }
            }

            // Remember preference toggle
            val rememberLabel = YuyuStrings.t("Remember for similar tasks")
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
                        text = rememberLabel,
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
                    label = rememberLabel,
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
 * "Ask for changes", and "Send back" (opening [BotSendBackSheet]). A hand-off that brought nothing back
 * says how it ended ([handoffEndedAs]: Failed, Expired or Cancelled) and, unless cancelled, can go to
 * another Bot or names the one that took it over ([handoffReassignedTo]). The words to send on ([reply])
 * stand apart from the answer, with a copy button.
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
    handoffEndedAs: BotRequestStatus? = null,
    handoffReassignedTo: BotReassignRef? = null,
    reply: HandoffReply? = null,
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
    val isFailed = when (handoffEndedAs) {
        null -> entry.failed == true || liveReq?.status == BotRequestStatus.Failed
        else -> handoffEndedAs == BotRequestStatus.Failed
    }
    val endedWithoutResult = isFailed || handoffEndedAs != null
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
    // Said once, even when the summary is that same text.
    val endReason = (entry.error?.takeIf { it.isNotBlank() } ?: liveReq?.error?.takeIf { it.isNotBlank() })
        ?.takeIf { endedWithoutResult && it != summaryText }
    val hasCodeDelivery = !entry.isArtifactOnlyDelivery(liveDelivery) && (
        liveDelivery.steps.isNotEmpty() ||
            liveDelivery.checks.isNotEmpty() ||
            (liveDelivery.files ?: 0) > 0 ||
            liveDelivery.waitsForUser || liveDelivery.canActAfterChat
        )

    val replyWords = remember(reply) { botReplyPlainText(reply?.text.orEmpty()).takeIf { it.isNotBlank() } }

    var sendBackOpen by remember(entry.id) { mutableStateOf(false) }
    var busyFileKey by remember(entry.id) { mutableStateOf<String?>(null) }

    fun copyReply() {
        clipboard.setText(AnnotatedString(replyWords ?: return))
        app.showToast(YuyuStrings.t("Copied reply"))
    }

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
                    val (iconBg, icon, iconTint) = when {
                        isFailed -> Triple(colors.dangerTint, YuyuIcon.XCircle, colors.dangerStrong)
                        endedWithoutResult -> Triple(colors.subtle, YuyuIcon.Bot, colors.ink3)
                        else -> Triple(colors.successTint, YuyuIcon.CheckCircle, colors.success)
                    }
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .clip(RoundedCornerShape(percent = 26))
                            .background(iconBg),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = icon, size = 14.dp, tint = iconTint)
                    }
                }
                val headerText = buildString {
                    append(
                        when {
                            isFailed -> YuyuStrings.tf("%@ couldn't finish", fromBotName)
                            handoffEndedAs == BotRequestStatus.Expired -> "$fromBotName · ${YuyuStrings.t("Expired")}"
                            endedWithoutResult -> "$fromBotName · ${YuyuStrings.t("Cancelled")}"
                            else -> YuyuStrings.tf("%@ delivered", fromBotName)
                        },
                    )
                    if (!endedWithoutResult && durationLabel != null) {
                        append(" · ")
                        append(YuyuStrings.tf("Took %@", durationLabel))
                    }
                }
                Text(
                    text = headerText,
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = when {
                        isFailed -> colors.dangerStrong
                        endedWithoutResult -> colors.ink3
                        else -> colors.ink2
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }

            // Title & Markdown summary
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = if (handoffEndedAs == BotRequestStatus.Cancelled) colors.ink3 else colors.ink,
                )
                if (!summaryText.isNullOrBlank()) {
                    YuyuMarkdown(
                        markdown = summaryText,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (endReason != null) {
                    YuyuMarkdown(
                        markdown = endReason,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }

            // Work that brought no result can go to another Bot, unless the user cancelled it.
            val failedReassignedTo = handoffReassignedTo ?: liveReq?.reassignedTo
            val isHandedOffFailure = !fromBotId.isNullOrBlank() && fromBotId != currentBotId
            if (endedWithoutResult) {
                if (failedReassignedTo != null) {
                    Text(
                        text = failedReassignedTo.botName?.takeIf { it.isNotBlank() }
                            ?.let { YuyuStrings.tf("Reassigned to %@", it) }
                            ?: YuyuStrings.t("Reassigned"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink3,
                    )
                } else if (handoffEndedAs != BotRequestStatus.Cancelled) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (entry.requestId.isNotBlank()) {
                            if (!isHandedOffFailure) {
                                YuyuButton(
                                    text = YuyuStrings.t("Try again"),
                                    icon = YuyuIcon.Refresh,
                                    style = YuyuButtonStyle.Primary,
                                    compact = true,
                                    enabled = host.isOnline,
                                    onClick = { onRetryRequest(entry.requestId) },
                                )
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Hand to another Bot"),
                                icon = YuyuIcon.TurnDown,
                                style = if (isHandedOffFailure) YuyuButtonStyle.Primary else YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = host.isOnline,
                                onClick = {
                                    onRequestReassign(
                                        ReassignSheetRequest(
                                            requestId = if (isHandedOffFailure) null else entry.requestId,
                                            handoffId = if (isHandedOffFailure) entry.requestId else null,
                                            jobTitle = title,
                                            currentTargetBotId = fromBotId,
                                        ),
                                    )
                                },
                            )
                        }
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
                                                    app.showToast(
                                                        localizePersonalAgentError(err, YuyuStrings.t("Download failed")),
                                                    )
                                                }
                                                busyFileKey = null
                                            }
                                        },
                                    )
                                }
                                is BotDeliverable.CodeChange -> {
                                    if (hasCodeDelivery) {
                                        val codeWork = entry.work(host).let { base ->
                                            val itemReqId = item.requestId.ifBlank { base.requestId }
                                            if (itemReqId == base.requestId) base else base.copy(requestId = itemReqId)
                                        }
                                        BotDeliveryDetailBlock(
                                            delivery = liveDelivery,
                                            work = codeWork,
                                            workActive = liveReq?.blocksDeliveryActions == true,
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
                                            YuyuIconView(icon = YuyuIcon.Pr, size = 15.dp, tint = colors.iconInk)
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
                        work = entry.work(host),
                        workActive = liveReq?.blocksDeliveryActions == true,
                    )
                }

                if (replyWords != null) {
                    HandoffReplyBlock(label = reply?.label.orEmpty(), words = replyWords, onCopy = ::copyReply)
                }

                // Footer actions: Ask for changes + Copy summary / Send back (Phase 1 aligns with desktop #620)
                val hasFiles = deliverables.any { it is BotDeliverable.Artifact || it is BotDeliverable.File }
                val plainSummary = remember(summaryText) {
                    summaryText?.let(::botReplyPlainText)?.takeIf { it.isNotBlank() }
                }
                val hasForwardable = hasFiles || plainSummary != null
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
                    if (hasFiles) {
                        YuyuButton(
                            text = YuyuStrings.t("Send back (assistant)"),
                            icon = YuyuIcon.Share,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            modifier = Modifier.weight(1f),
                            onClick = { sendBackOpen = true },
                        )
                    } else if (replyWords != null) {
                        YuyuButton(
                            text = YuyuStrings.t("Copy reply"),
                            icon = YuyuIcon.Copy,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            modifier = Modifier.weight(1f),
                            onClick = ::copyReply,
                        )
                    } else if (plainSummary != null) {
                        YuyuButton(
                            text = YuyuStrings.t("Copy summary"),
                            icon = YuyuIcon.Copy,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                clipboard.setText(AnnotatedString(plainSummary))
                                app.showToast(YuyuStrings.t("Copied"))
                            },
                        )
                    } else if (hasForwardable) {
                        YuyuButton(
                            text = YuyuStrings.t("Send back (assistant)"),
                            icon = YuyuIcon.Share,
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            modifier = Modifier.weight(1f),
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
            replyWords = replyWords,
            deliverables = deliverables,
            onToast = { app.showToast(it) },
            onDismiss = { sendBackOpen = false },
        )
    }
}

/** The words the user can send on as they are: whom they are for, the words and a copy button. */
@Composable
private fun HandoffReplyBlock(label: String, words: String, onCopy: () -> Unit) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            modifier = Modifier
                .width(2.dp)
                .fillMaxHeight()
                .background(colors.line),
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(start = 10.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            if (label.isNotBlank()) {
                Text(text = label, style = YuyuType.tag, color = colors.ink3)
            }
            SelectionContainer {
                Text(text = words, style = YuyuType.facts, color = colors.ink2)
            }
        }
        val copyLabel = YuyuStrings.t("Copy reply")
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(RoundedCornerShape(9.dp))
                .clickable(onClick = onCopy)
                .semantics { contentDescription = copyLabel },
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Copy, size = 15.dp, tint = colors.ink3)
        }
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
                    tint = colors.ink2,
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
            DotMatrix(size = 13.dp, color = colors.ink3, animated = true)
        } else {
            YuyuIconView(icon = YuyuIcon.Share, size = 15.dp, tint = colors.control)
        }
    }
}

private suspend fun downloadDeliverableFileToLocal(
    context: Context,
    host: HostModel,
    ownerBotId: String,
    projectPath: String,
    file: BotDeliverable.File,
): Result<Pair<File, String>> = runCatching {
    val cacheRoot = File(context.serverCacheDir, "bot-deliverables")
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
                return@runCatching downloaded to mime
            }
            if (!workspaceRead.binary) {
                val outDir = File(cacheRoot, "inline").apply { mkdirs() }
                val safeName = file.name.replace(Regex("[^A-Za-z0-9._\\-\\u4e00-\\u9fff]"), "_").ifBlank { "deliverable.txt" }
                val outFile = withContext(Dispatchers.IO) {
                    File(outDir, safeName).apply { writeText(workspaceRead.content, Charsets.UTF_8) }
                }
                val mime = file.mimeType?.takeIf { it.isNotBlank() } ?: "text/plain"
                return@runCatching outFile to mime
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
    downloaded to mime
}.onFailure { err ->
    if (err is CancellationException) throw err
}

private suspend fun downloadAndShareDeliverableFile(
    context: Context,
    host: HostModel,
    ownerBotId: String,
    projectPath: String,
    file: BotDeliverable.File,
    preferOpen: Boolean,
): Result<Unit> = downloadDeliverableFileToLocal(
    context = context,
    host = host,
    ownerBotId = ownerBotId,
    projectPath = projectPath,
    file = file,
).mapCatching { (downloaded, mime) ->
    withContext(Dispatchers.Main) {
        shareOrOpenExportedFile(context, downloaded, mime, preferOpen = preferOpen)
    }
}

/**
 * Send-back bottom sheet aligned with Phase 1 desktop/phone design:
 * forwards all delivered files together via `ACTION_SEND_MULTIPLE`, copies the reply to paste after
 * them, shares PDF only, or, without a reply, copies/shares a clean plain-text summary (no raw
 * Markdown markers).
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
    replyWords: String? = null,
    deliverables: List<BotDeliverable>,
    onToast: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    val artifacts = remember(deliverables) {
        deliverables.filterIsInstance<BotDeliverable.Artifact>()
    }
    val files = remember(deliverables) {
        deliverables.filterIsInstance<BotDeliverable.File>()
    }
    val primaryArtifact = artifacts.firstOrNull()
    val totalFileCount = artifacts.size + files.size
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
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp), modifier = Modifier.padding(bottom = 2.dp)) {
                Text(
                    text = YuyuStrings.t("Send back (assistant)"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                if (title.isNotBlank()) {
                    Text(
                        text = title,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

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

            if (totalFileCount > 0 && artifacts.all { deliverablePrimaryExportFormat(it.artifactType) != null }) {
                SendBackOptionRow(
                    icon = YuyuIcon.Share,
                    title = YuyuStrings.t("Share files…"),
                    subtitle = if (totalFileCount > 1) {
                        YuyuStrings.tf("Send all %lld files to another app", totalFileCount)
                    } else {
                        YuyuStrings.t("Send to WeChat, Feishu, or another app")
                    },
                    busy = busyKey == "files",
                    enabled = host.isOnline && busyKey == null,
                    onClick = {
                        busyKey = "files"
                        errorText = null
                        scope.launch {
                            val result = runCatching {
                                val ready = mutableListOf<Pair<File, String>>()
                                for (art in artifacts) {
                                    ready += exportArtifactToFile(
                                        context = context,
                                        host = host,
                                        artifactId = art.artifactId,
                                        title = art.title.ifBlank { title },
                                        version = art.version,
                                        kind = deliverableArtifactKind(art.artifactType),
                                        format = requireNotNull(deliverablePrimaryExportFormat(art.artifactType)),
                                        sourceHostId = art.hostId,
                                        sourceSessionId = parentSessionId,
                                        includeNullHostId = art.hostId.isNullOrBlank() && !parentSessionId.isNullOrBlank(),
                                    ).getOrThrow()
                                }
                                for (file in files) {
                                    ready += downloadDeliverableFileToLocal(
                                        context = context,
                                        host = host,
                                        ownerBotId = ownerBotId,
                                        projectPath = projectPath,
                                        file = file,
                                    ).getOrThrow()
                                }
                                shareMultipleFiles(context, ready, title)
                            }
                            busyKey = null
                            result
                                .onSuccess { onDismiss() }
                                .onFailure { err ->
                                    errorText = localizePersonalAgentError(err, YuyuStrings.t("Failed"))
                                }
                        }
                    },
                )
            }

            if (replyWords != null) {
                SendBackOptionRow(
                    icon = YuyuIcon.Copy,
                    title = YuyuStrings.t("Copy reply"),
                    subtitle = YuyuStrings.t("Paste this after sending the file"),
                    busy = false,
                    enabled = busyKey == null,
                    onClick = {
                        clipboard.setText(AnnotatedString(replyWords))
                        onToast(YuyuStrings.t("Copied reply"))
                        onDismiss()
                    },
                )
            }

            if (primaryArtifact != null && primaryArtifact.hostId.isNullOrBlank() &&
                deliverablePrimaryExportFormat(primaryArtifact.artifactType) != null
            ) {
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
                                    errorText = localizePersonalAgentError(err, YuyuStrings.t("Failed"))
                                }
                        }
                    },
                )
            }

            val plainSummaryPayload = remember(summaryText, title) {
                botReplyPlainText(summaryText?.takeIf { it.isNotBlank() } ?: title).takeIf { it.isNotBlank() }
            }
            if (plainSummaryPayload != null && replyWords == null) {
                SendBackOptionRow(
                    icon = YuyuIcon.Copy,
                    title = YuyuStrings.t("Copy summary"),
                    subtitle = YuyuStrings.t("Plain text without Markdown formatting"),
                    busy = false,
                    enabled = busyKey == null,
                    onClick = {
                        clipboard.setText(AnnotatedString(plainSummaryPayload))
                        onToast(YuyuStrings.t("Copied"))
                        onDismiss()
                    },
                )
                SendBackOptionRow(
                    icon = YuyuIcon.Airdrop,
                    title = YuyuStrings.t("Share summary"),
                    subtitle = YuyuStrings.t("Send plain-text summary to another app"),
                    busy = false,
                    enabled = busyKey == null,
                    onClick = {
                        shareArtifactPlainText(context, title, plainSummaryPayload)
                        onDismiss()
                    },
                )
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
                DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
            } else {
                YuyuIconView(icon = icon, size = 17.dp, tint = colors.iconInk)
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

/**
 * Enhanced Bot-to-Bot handoff card rendered where a job is handed out:
 * - Reads real live state (`Working` / `Needs you` / `Queued` / `Waiting for computer` / `Returned` /
 *   `Expired` / `Cancelled` / `Couldn't finish` / `Reassigned`) from linked `BotRequest` (`source.handoffId`).
 * - Always keeps the job title visible, offers expandable Details / Reassign / Cancel, and jumps to
 *   the separate return card (`from.handoff`) when present (or renders the full result card inline,
 *   including text-only Markdown summaries without 3-line truncation).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PersonalAgentHandoffCard(
    entry: BotHandoffEntry,
    host: HostModel,
    hostState: HostUiState,
    app: AppModel,
    currentBotId: String,
    parentSessionId: String? = null,
    hasSeparateReturnCard: Boolean = false,
    onOpenBot: () -> Unit,
    onOpenArtifact: (BotDeliverable.Artifact) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onAskForChanges: (title: String) -> Unit,
    onJumpToDelivery: (id: String) -> Unit = {},
    onRetryRequest: (requestId: String) -> Unit = {},
    onCancelRequest: (requestId: String) -> Unit = {},
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit = { _, _ -> },
    onOpenTask: (botId: String, requestId: String) -> Unit = { _, _ -> },
    modifier: Modifier = Modifier,
) {
    val originBot = remember(hostState.bots, currentBotId) {
        hostState.bots.firstOrNull { it.id == currentBotId }
    }
    // Strict match by handoffId only so Reassign + Undo or recurring same-title runs never collide.
    val liveHandoff = remember(originBot?.handoffs, entry.handoffId) {
        resolveLiveHandoff(originBot, entry.handoffId)
    }
    val linkedRequest = remember(hostState.botRequests, entry.handoffId) {
        resolveLinkedHandoffRequest(hostState.botRequests, entry.handoffId)
    }
    val effectiveReassignedTo = liveHandoff?.reassignedTo ?: linkedRequest?.reassignedTo ?: entry.reassignedTo
    val isReassigned = effectiveReassignedTo != null
    val summaryText = (liveHandoff?.summary ?: entry.summary)?.takeIf { it.isNotBlank() }
    val effectiveStatus = resolveEffectiveHandoffStatus(entry.status, liveHandoff, linkedRequest, summaryText)
    val cutOffRequest = linkedRequest?.takeIf { it.isCutOff && it.status == effectiveStatus }
    val cutOff = cutOffRequest != null
    val deliverables = remember(liveHandoff?.deliverables, linkedRequest?.deliverables, entry.deliverables) {
        (liveHandoff?.deliverables?.takeIf { it.isNotEmpty() }
            ?: linkedRequest?.deliverables?.takeIf { it.isNotEmpty() }
            ?: entry.deliverables).orEmpty()
    }

    // If completed and no separate `from.handoff` return card exists later in chat, render the full
    // deliverables/summary card inline (including text-only results, never truncating to 3 lines).
    if (!isReassigned && effectiveStatus == BotRequestStatus.Delivered && !hasSeparateReturnCard &&
        (deliverables.isNotEmpty() || summaryText != null)
    ) {
        val syntheticDelivery = remember(entry, liveHandoff, linkedRequest, deliverables, summaryText) {
            BotDeliveryEntry(
                id = entry.id,
                botId = currentBotId,
                requestId = entry.handoffId ?: linkedRequest?.id ?: entry.id,
                title = entry.title?.takeIf { it.isNotBlank() }
                    ?: liveHandoff?.title?.takeIf { it.isNotBlank() }
                    ?: entry.prompt.take(80),
                projectName = liveHandoff?.projectName ?: entry.projectName.orEmpty(),
                projectPath = stripQualifiedHostPath(liveHandoff?.projectPath ?: entry.projectPath.orEmpty()),
                targetHostId = liveHandoff?.targetHostId ?: entry.targetHostId,
                sessionId = linkedRequest?.sessionId,
                delivery = BotDelivery(summary = summaryText.orEmpty()),
                fromBotId = entry.botId,
                fromBotName = entry.botName,
                workedMs = liveHandoff?.workedMs ?: entry.workedMs,
                deliverables = deliverables,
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
            onOpenWorkSession = onOpenWorkSession,
            onOpenTask = onOpenTask,
            modifier = modifier,
        )
        return
    }

    val colors = Palette.colors
    val animateMotion = botMotionEnabled()
    var detailsExpanded by remember(entry.id) { mutableStateOf(false) }
    val targetBot = remember(hostState.bots, entry.botId) {
        hostState.bots.firstOrNull { it.id == entry.botId }
    }
    val botLabel = entry.botName.ifBlank { targetBot?.name ?: "@${entry.botHandle}" }
    val title = entry.title?.takeIf { it.isNotBlank() }
        ?: liveHandoff?.title?.takeIf { it.isNotBlank() }
        ?: entry.prompt.ifBlank { YuyuStrings.t("Bot task") }
    val effectiveWorkspace = liveHandoff?.workspace ?: entry.workspace
    val effectiveProjectName = (liveHandoff?.projectName ?: linkedRequest?.projectName ?: entry.projectName).orEmpty()
    val effectiveProjectPath = stripQualifiedHostPath(
        (liveHandoff?.projectPath ?: linkedRequest?.projectPath ?: entry.projectPath).orEmpty(),
    )
    val effectiveTargetHostName = (liveHandoff?.targetHostName ?: linkedRequest?.targetHostName ?: entry.targetHostName)
        .orEmpty()
        .ifBlank { hostState.name }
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
    val reasonText = (liveHandoff?.routingReason ?: linkedRequest?.routingReason ?: entry.routingReason)
        ?.takeIf { it.isNotBlank() }
    val hasDetails = whereText.isNotBlank() || reasonText != null
    val canReassign = !entry.handoffId.isNullOrBlank() && canReassignJob(
        status = effectiveStatus,
        reassignedTo = effectiveReassignedTo,
        supportsPersonalAgent = hostState.supportsPersonalAgent,
        hasReturnCard = hasSeparateReturnCard,
    )
    // Once the job ended, its return card says how: the result, or why there is none.
    val returnCardId = entry.handoffId
        ?.takeIf { it.isNotBlank() && hasSeparateReturnCard && effectiveStatus.isTerminal }
    val endReason = when (effectiveStatus) {
        BotRequestStatus.Failed -> summaryText?.let { ReplyCard.plain(it) } ?: linkedRequest?.error?.takeIf { it.isNotBlank() }
        BotRequestStatus.Expired -> expiredJobReason(linkedRequest)
        else -> null
    }
    val (statusLabel, statusFg, statusBg) = when {
        isReassigned -> Triple(
            effectiveReassignedTo?.botName?.takeIf { it.isNotBlank() }
                ?.let { YuyuStrings.tf("Reassigned to %@", it) }
                ?: YuyuStrings.t("Reassigned"),
            colors.ink3,
            colors.subtle,
        )
        cutOff -> Triple(YuyuStrings.t("Interrupted"), colors.warning, colors.warningTint)
        effectiveStatus.waitsForUser -> Triple(YuyuStrings.t("Needs you"), colors.att, colors.attTint)
        effectiveStatus == BotRequestStatus.Running -> Triple(YuyuStrings.t("Working"), colors.ink2, colors.subtle)
        effectiveStatus == BotRequestStatus.Delivered -> Triple(YuyuStrings.t("Returned"), colors.success, colors.successTint)
        effectiveStatus == BotRequestStatus.WaitingHost -> Triple(YuyuStrings.t("Waiting for computer (assistant)"), colors.warning, colors.warningTint)
        effectiveStatus == BotRequestStatus.Expired -> Triple(YuyuStrings.t("Expired"), colors.ink3, colors.subtle)
        effectiveStatus == BotRequestStatus.Cancelled -> Triple(YuyuStrings.t("Cancelled"), colors.ink3, colors.subtle)
        effectiveStatus == BotRequestStatus.Failed ->
            Triple(YuyuStrings.t("Couldn't finish"), colors.dangerStrong, colors.dangerTint)
        else -> Triple(YuyuStrings.t("Queued"), colors.ink2, colors.subtle)
    }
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
                .clickable { if (returnCardId != null) onJumpToDelivery(returnCardId) else onOpenBot() }
                .padding(horizontal = 12.dp, vertical = 11.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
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
                        modifier = Modifier.alpha(if (isReassigned) 0.65f else 1f),
                        botId = targetBot.id,
                        host = host,
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .size(24.dp)
                            .alpha(if (isReassigned) 0.65f else 1f)
                            .clip(RoundedCornerShape(percent = 26))
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Bot, size = 13.dp, tint = colors.ink2)
                    }
                }
                Text(
                    text = YuyuStrings.tf("Handed to %@ (assistant)", botLabel),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = if (isReassigned) colors.ink2 else colors.ink,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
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
                        effectiveStatus == BotRequestStatus.Running -> DotMatrix(size = 9.dp, color = colors.fox, animated = animateMotion)
                        effectiveStatus == BotRequestStatus.Delivered -> YuyuIconView(YuyuIcon.CheckCircle, size = 11.dp, tint = statusFg)
                        effectiveStatus == BotRequestStatus.WaitingHost -> YuyuIconView(YuyuIcon.WifiOff, size = 11.dp, tint = statusFg)
                        effectiveStatus == BotRequestStatus.Failed -> YuyuIconView(YuyuIcon.XCircle, size = 11.dp, tint = statusFg)
                        effectiveStatus.waitsForUser -> YuyuIconView(YuyuIcon.AlertCircle, size = 11.dp, tint = statusFg)
                    }
                    Text(
                        text = statusLabel,
                        style = YuyuType.tag.copy(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
                        color = statusFg,
                        maxLines = 1,
                    )
                }
            }

            // Always show the job title so the user can tell which job this card belongs to.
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

            if (!isReassigned && effectiveStatus == BotRequestStatus.WaitingHost) {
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
                        text = YuyuStrings.tf("%@ will start once online", effectiveTargetHostName),
                        style = YuyuType.tag,
                        color = colors.warning,
                    )
                }
            }

            if (!isReassigned && cutOff) {
                Text(
                    text = YuyuStrings.t("What it did so far is kept"),
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }

            if (!isReassigned && returnCardId == null && endReason != null) {
                Text(
                    text = endReason,
                    style = YuyuType.tag,
                    color = if (effectiveStatus == BotRequestStatus.Failed) colors.dangerStrong else colors.ink3,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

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
                        ReceiptDetailFactRow(label = YuyuStrings.t("Where (assistant)"), value = whereText)
                    }
                    if (reasonText != null) {
                        ReceiptDetailFactRow(label = YuyuStrings.t("Why this pick"), value = reasonText)
                    }
                }
            }

            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                if (returnCardId != null && !isReassigned && effectiveStatus != BotRequestStatus.Cancelled) {
                    ReceiptActionChip(
                        label = YuyuStrings.t("Jump to result"),
                        icon = YuyuIcon.ChevronDown,
                        emphasized = true,
                        onClick = { onJumpToDelivery(returnCardId) },
                    )
                }
                if (cutOffRequest != null && !isReassigned) {
                    ReceiptActionChip(
                        label = YuyuStrings.t("Resume"),
                        icon = YuyuIcon.Play,
                        emphasized = true,
                        enabled = host.isOnline,
                        onClick = { onRetryRequest(cutOffRequest.id) },
                    )
                }
                if (canReassign) {
                    ReceiptActionChip(
                        label = if (effectiveStatus == BotRequestStatus.Failed || effectiveStatus == BotRequestStatus.Expired) {
                            YuyuStrings.t("Hand to another Bot")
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
                if (hasDetails) {
                    ReceiptActionChip(
                        label = if (detailsExpanded) YuyuStrings.t("Hide details") else YuyuStrings.t("Details"),
                        onClick = { detailsExpanded = !detailsExpanded },
                    )
                }
                val cancellableReqId = linkedRequest
                    ?.takeIf { canCancelPersonalJob(effectiveStatus, effectiveReassignedTo) && host.isOnline }
                    ?.id
                if (cancellableReqId != null) {
                    ReceiptActionChip(
                        label = YuyuStrings.t("Cancel"),
                        icon = YuyuIcon.Close,
                        onClick = { onCancelRequest(cancellableReqId) },
                    )
                }
            }
        }
    }
}

/**
 * Renders the handed-off result card right where the specialist Bot returns (`UserEntry.from.handoff`),
 * combining deliverables from the live handoff record, linked requests, and `from.handoff.files`.
 */
@Composable
fun PersonalAgentHandoffResultCard(
    entryId: String,
    handoff: FromHandoff,
    host: HostModel,
    hostState: HostUiState,
    app: AppModel,
    currentBotId: String,
    parentSessionId: String? = null,
    onOpenArtifact: (BotDeliverable.Artifact) -> Unit,
    onAskForChanges: (title: String) -> Unit,
    onRequestReassign: (ReassignSheetRequest) -> Unit,
    onOpenWorkSession: (targetHostId: String?, sessionId: String) -> Unit,
    onOpenTask: (botId: String, requestId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val originBot = remember(hostState.bots, currentBotId) {
        hostState.bots.firstOrNull { it.id == currentBotId }
    }
    val liveHandoff = remember(originBot?.handoffs, handoff.id) {
        resolveLiveHandoff(originBot, handoff.id)
    }
    val linkedRequests = remember(hostState.botRequests, handoff.id) {
        hostState.botRequests.filter { it.source?.handoffId == handoff.id }
    }
    val linkedRequest = remember(linkedRequests, handoff.id) {
        resolveLinkedHandoffRequest(linkedRequests, handoff.id)
    }
    val deliverables = remember(liveHandoff?.deliverables, linkedRequests, handoff.files) {
        val fromLive = liveHandoff?.deliverables.orEmpty()
        val fromReqs = linkedRequests.flatMap { it.deliverables.orEmpty() }
        val fromReport = handoff.files.orEmpty().map { f ->
            BotDeliverable.File(name = f.name, relativePath = f.path, bytes = f.bytes)
        }
        val merged = (fromLive + fromReqs).ifEmpty { fromReport }
        merged.distinctBy { it.stableKey }
    }
    val isFailed = handoff.status.equals("failed", ignoreCase = true) ||
        liveHandoff?.status == BotHandoffStatus.FAILED
    val endedAs = if (isFailed) resolveFailedHandoffStatus(handoff.result, linkedRequest?.status) else null
    val endReason = when (endedAs) {
        BotRequestStatus.Failed -> handoff.result ?: liveHandoff?.error
        BotRequestStatus.Expired -> expiredJobReason(linkedRequest)
        else -> null
    }
    val reply = handoff.replySuggestion?.takeIf { !isFailed && it.text.isNotBlank() }
    val syntheticDelivery = remember(entryId, handoff, liveHandoff, deliverables, isFailed, endReason) {
        BotDeliveryEntry(
            id = entryId,
            botId = currentBotId,
            requestId = handoff.id,
            title = handoff.title.ifBlank { liveHandoff?.title.orEmpty() },
            projectName = liveHandoff?.projectName.orEmpty(),
            projectPath = stripQualifiedHostPath(liveHandoff?.projectPath.orEmpty()),
            targetHostId = liveHandoff?.targetHostId,
            delivery = BotDelivery(
                summary = if (isFailed) "" else (reply?.rest ?: handoff.result ?: liveHandoff?.summary).orEmpty(),
            ),
            fromBotId = handoff.botId,
            fromBotName = handoff.name,
            workedMs = handoff.tookMs.takeIf { it > 0.0 } ?: liveHandoff?.workedMs,
            deliverables = deliverables,
            failed = if (isFailed) true else null,
            error = endReason,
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
        onOpenWorkSession = onOpenWorkSession,
        onOpenTask = onOpenTask,
        modifier = modifier,
        handoffEndedAs = endedAs,
        handoffReassignedTo = liveHandoff?.reassignedTo ?: linkedRequest?.reassignedTo,
        reply = reply,
    )
}

// ============================================================================
// 5. PendingBotSharesStrip (offline outbox and draft status inside BotChatScreen)
// ============================================================================

/**
 * Strip displaying locally queued or failed shares targeting this Bot, and files that wait to join its draft.
 * [namesBot] tells whom each one is for, where the page does not.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PendingBotSharesStrip(
    items: List<PendingBotShare>,
    isOnline: Boolean,
    onRetry: (shareId: String) -> Unit,
    onCancel: (shareId: String) -> Unit,
    modifier: Modifier = Modifier,
    namesBot: Boolean = false,
) {
    if (items.isEmpty()) return
    val clipboard = LocalClipboardManager.current
    val colors = Palette.colors

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        items.forEach { item ->
            val forDraft = item.state == PendingBotShareState.DRAFT
            val failed = item.state == PendingBotShareState.FAILED || (forDraft && item.lastError != null)
            val sending = item.state == PendingBotShareState.SENDING
            val preview = item.text.trim().ifEmpty {
                item.sharedFiles.joinToString(", ") { it.name }.ifEmpty { YuyuStrings.t("Queued locally") }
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
                        DotMatrix(size = 12.dp, color = colors.ink3, animated = true)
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
                                sending -> YuyuStrings.t("Sending… (assistant)")
                                failed -> localizePersonalAgentError(
                                    item.lastError?.takeIf { it.isNotBlank() }?.let(::RuntimeException),
                                    if (forDraft) {
                                        YuyuStrings.t("Couldn't add this to the draft")
                                    } else {
                                        YuyuStrings.t("Failed to send message")
                                    },
                                )
                                forDraft -> YuyuStrings.tf("Goes into the draft once %@ is connected", item.hostName)
                                else -> YuyuStrings.tf(
                                    "Waiting for %@ (sends next time you open Yuyu Code)",
                                    item.hostName,
                                )
                            },
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = if (failed) colors.dangerStrong else colors.warning,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (namesBot) "${item.botName} · $preview" else preview,
                            style = YuyuType.tag,
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (failed) {
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                ShareAction(YuyuStrings.t("Retry"), colors.control) { onRetry(item.id) }
                                val text = item.text.trim()
                                if (text.isNotEmpty()) {
                                    ShareAction(YuyuStrings.t("Copy text"), colors.ink2) {
                                        clipboard.setText(AnnotatedString(text))
                                    }
                                }
                                ShareAction(YuyuStrings.t("Remove"), colors.dangerStrong) { onCancel(item.id) }
                            }
                        }
                    }
                    if (!sending && !failed) {
                        if (isOnline && !forDraft) {
                            ShareAction(YuyuStrings.t("Send now"), colors.control) { onRetry(item.id) }
                        }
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

@Composable
private fun ShareAction(label: String, color: Color, onClick: () -> Unit) {
    Text(
        text = label,
        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
        color = color,
        modifier = Modifier
            .clip(RoundedCornerShape(7.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 6.dp),
    )
}
