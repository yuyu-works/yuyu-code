package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.system.ApprovalGate
import com.anzhiyu.yuyucode.android.system.loadedPermissions
import com.anzhiyu.yuyucode.android.system.requiredApprovalGate
import com.anzhiyu.yuyucode.android.ui.bots.botWorkPermission
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.isClippedEdit
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.SerializationException
import com.anzhiyu.yuyucode.kit.account.AccountNetworkException
import com.anzhiyu.yuyucode.kit.account.AccountNotSignedInException
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.SignInCancelledException
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.answerBrowserOrigin
import com.anzhiyu.yuyucode.kit.client.answerBotChange
import com.anzhiyu.yuyucode.kit.client.answerBotChannelReply
import com.anzhiyu.yuyucode.kit.client.answerBotSshAccess
import com.anzhiyu.yuyucode.kit.client.answerBotTargetAccess
import com.anzhiyu.yuyucode.kit.client.answerComputerApp
import com.anzhiyu.yuyucode.kit.client.answerControlAsk
import com.anzhiyu.yuyucode.kit.client.answerDecision
import com.anzhiyu.yuyucode.kit.client.answerExtensionChange
import com.anzhiyu.yuyucode.kit.client.answerMcpChange
import com.anzhiyu.yuyucode.kit.client.answerMemory
import com.anzhiyu.yuyucode.kit.client.answerProjectHooks
import com.anzhiyu.yuyucode.kit.client.answerPublish
import com.anzhiyu.yuyucode.kit.client.answerReport
import com.anzhiyu.yuyucode.kit.client.answerRoutineChange
import com.anzhiyu.yuyucode.kit.client.answerSettingsChange
import com.anzhiyu.yuyucode.kit.client.answerSshAccess
import com.anzhiyu.yuyucode.kit.client.answerSshExec
import com.anzhiyu.yuyucode.kit.client.answerSshRollout
import com.anzhiyu.yuyucode.kit.client.answerSurfaceAccess
import com.anzhiyu.yuyucode.kit.client.answerWorkflowSuggestion
import com.anzhiyu.yuyucode.kit.client.botDeliveryAction
import com.anzhiyu.yuyucode.kit.client.declineComputerSetup
import com.anzhiyu.yuyucode.kit.client.declineFileAccess
import com.anzhiyu.yuyucode.kit.client.genUiDismiss
import com.anzhiyu.yuyucode.kit.client.respondWithValues
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotDeliveryAction
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetGrantPreview
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotSshAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessDecision
import com.anzhiyu.yuyucode.kit.model.ControlAskEntry
import com.anzhiyu.yuyucode.kit.model.DecisionAnswerKind
import com.anzhiyu.yuyucode.kit.model.DeviceAccessEntry
import com.anzhiyu.yuyucode.kit.model.FormValue
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiSaveResult
import com.anzhiyu.yuyucode.kit.model.GenUiStateDraftStore
import com.anzhiyu.yuyucode.kit.model.HostRequestEntry
import com.anzhiyu.yuyucode.kit.model.classifyGenUiSaveFailure
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_BOT_MCP_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_SESSION_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.ExtensionChangeEntry
import com.anzhiyu.yuyucode.kit.model.McpChangeEntry
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.ProblemReportEntry
import com.anzhiyu.yuyucode.kit.model.ProjectHooksEntry
import com.anzhiyu.yuyucode.kit.model.ProjectMcpEntry
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.RoutineChangeEntry
import com.anzhiyu.yuyucode.kit.model.SettingsChangeEntry
import com.anzhiyu.yuyucode.kit.model.SshAccessDecision
import com.anzhiyu.yuyucode.kit.model.SshExecDecision
import com.anzhiyu.yuyucode.kit.model.SshRolloutDecision
import com.anzhiyu.yuyucode.kit.model.SurfaceAccessEntry
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.ThemeCacheError
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.remote.BatchAnswerScope
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.NoiseException
import com.anzhiyu.yuyucode.kit.remote.P2pPunchException
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.TransportException
import java.util.concurrent.ConcurrentHashMap

/** How long the computer may take to drop what [RequestAnswerer.givenHere] answered. */
private const val GIVEN_HERE_MS = 10_000L

/** How long a post-conflict reload may stay in flight before failing and offering manual retry. */
internal const val CONFLICT_RELOAD_TIMEOUT_MS = 15_000L

/** Auto-refresh state for a request that hit a concurrent conflict on submission. */
enum class ConflictReloadStatus { REFRESHING, FAILED }

/** What one session's requests look like after the answers given on this device. */
data class SessionAnswers(
    /** The requests whose answer went or is on its way, by [answerKey]. */
    val hidden: Set<String> = emptySet(),
    /** Why the last answer to a request failed, by [answerKey]. */
    val failures: Map<String, String> = emptyMap(),
    /**
     * Requests whose last submit hit a conflict and are awaiting a fresh read, paired with the
     * stale request snapshot so confirmation stays blocked until new data replaces or refreshes it.
     */
    val conflictReloads: Map<String, ConflictReload> = emptyMap(),
) {
    data class ConflictReload(
        val status: ConflictReloadStatus,
        val staleRequest: ThreadRequest,
    )

    fun hides(request: ThreadRequest): Boolean = request.answerKey in hidden

    fun failure(request: ThreadRequest): String? = failures[request.answerKey]

    fun conflictReloadStatus(request: ThreadRequest): ConflictReloadStatus? =
        conflictReloads[request.answerKey]?.takeIf { it.staleRequest == request }?.status

    fun blocksConfirmUntilReload(request: ThreadRequest): Boolean =
        conflictReloadStatus(request) != null

    /** The requests still to show, leaving out those answered here. */
    fun showing(waiting: List<ThreadRequest>): List<ThreadRequest> =
        if (hidden.isEmpty()) waiting else waiting.filterNot { hides(it) }
}

internal fun shouldRefreshOnConflict(request: ThreadRequest): Boolean =
    request is ThreadRequest.BotTargetAccess &&
        request.entry.handoff == null &&
        !request.entry.unregisterProjectOnly

/** Keep the action, its evidence and the offered choices independent of live progress. */
private fun List<ToolContent>.approvalDetails() = filter {
    it is ToolContent.Diff || (it is ToolContent.Markdown && it.permissionLines != null)
}

private fun ToolEntry.approvalSubject() = copy(
    status = ToolEntry.Status.PENDING,
    content = content.approvalDetails(),
    locations = locations.toList(),
    permissionResult = null,
    structured = null,
)

internal fun ThreadRequest.approvalSubject(): ThreadRequest? = when (this) {
    is ThreadRequest.BotChange -> copy(entry = entry.copy(after = null))
    is ThreadRequest.BotTargetAccess -> takeIf { entry.handoff != null }
    is ThreadRequest.Permission -> copy(tool = tool.approvalSubject())
    is ThreadRequest.PlanApproval -> copy(tool = tool.approvalSubject())
    is ThreadRequest.Elicitation -> copy(tool = tool.approvalSubject())
    is ThreadRequest.BotWorkRequest -> copy(entry = entry.copy(
        content = entry.content.approvalDetails(),
        locations = entry.locations.toList(),
        after = null,
    ))
    else -> null
}

/**
 * Sends the answers to one computer's requests, wherever they are given: a session's dock, Home's
 * Needs you card or a notification. A request hides as soon as its answer goes and comes back,
 * with why, if the answer fails; one that was gone already stays gone, and [gone] says so.
 * The computer never asks twice under one request id, so a request answered here stays hidden.
 */
class RequestAnswerer(
    private val client: HostClient,
    private val scope: CoroutineScope,
    private val mayAuthorize: suspend (allows: Boolean, grantsFullAccess: Boolean) -> Boolean,
    private val computerName: () -> String,
    /** Once the computer took an answer in the session. */
    private val answered: (sessionId: String, requestId: String) -> Unit = { _, _ -> },
    /** Whenever what the session's requests look like changes. */
    private val changed: (sessionId: String, answers: SessionAnswers) -> Unit = { _, _ -> },
    private val now: () -> Long = System::currentTimeMillis,
    /** When the computer said that a request of the session no longer waits, so the answer did nothing. */
    private val gone: (sessionId: String, requestId: String) -> Unit = { _, _ -> },
    private val currentRequest: (sessionId: String, requestId: String) -> ThreadRequest? = { _, _ -> null },
    private val agentInbox: () -> AgentInboxStore? = { null },
    private val currentHost: () -> HostUiState? = { null },
    private val openLink: (String) -> Unit = {},
    private val linkOrigin: (String) -> (() -> Boolean) = { { true } },
    private val refreshRequests: (String) -> Unit = {},
    private val refreshRequestsResult: (suspend (String) -> Boolean)? = null,
    private val genUiDrafts: () -> GenUiStateDraftStore? = { null },
    private val conflictReloadTimeoutMs: Long = CONFLICT_RELOAD_TIMEOUT_MS,
) {
    constructor(
        client: HostClient,
        scope: CoroutineScope,
        mayAllow: suspend () -> Boolean,
        computerName: () -> String,
        mayChooseFullAccess: (suspend () -> Boolean)? = null,
        answered: (sessionId: String) -> Unit = {},
        changed: (sessionId: String, answers: SessionAnswers) -> Unit = { _, _ -> },
        now: () -> Long = System::currentTimeMillis,
        gone: (sessionId: String) -> Unit = {},
    ) : this(
        client = client,
        scope = scope,
        mayAuthorize = { allows, grantsFullAccess ->
            when (
                requiredApprovalGate(
                    allows = allows,
                    grantsFullAccess = grantsFullAccess,
                    confirmApprovals = true,
                    confirmFullAccess = mayChooseFullAccess != null,
                )
            ) {
                ApprovalGate.NONE -> true
                ApprovalGate.ALLOW -> mayAllow()
                ApprovalGate.FULL_ACCESS -> mayChooseFullAccess?.invoke() ?: true
            }
        },
        computerName = computerName,
        answered = { sessionId, _ -> answered(sessionId) },
        changed = changed,
        now = now,
        gone = { sessionId, _ -> gone(sessionId) },
    )
    private val _state = MutableStateFlow<Map<String, SessionAnswers>>(emptyMap())

    /** Each session's answers, by session id; a session with none is left out. */
    val state: StateFlow<Map<String, SessionAnswers>> = _state.asStateFlow()

    /** Answers on their way, a verification included, so a second tap sends nothing. */
    private val sending = mutableSetOf<Pair<String, String>>()
    private val conflictReloadJobs = ConcurrentHashMap<Pair<String, String>, Job>()
    private val links = LinkReplies(scope)

    /** Returns true while an answer for [requestId] in [sessionId] is already in flight. */
    fun isSending(sessionId: String, requestId: String): Boolean = (sessionId to requestId) in sending

    /** Until when an answer given outside [answer] counts as given here, by what it answers. */
    private val givenHere = ConcurrentHashMap<String, Long>()

    /**
     * Runs [send], which answers what [key] names by its own call rather than through [answer], so
     * that a page which sees it go knows it was not handled elsewhere. A failed one does not count.
     */
    suspend fun <T> givenHere(key: String, send: suspend () -> Result<T>): Result<T> {
        givenHere[key] = Long.MAX_VALUE
        var sent = false
        try {
            return send().also { sent = it.isSuccess }
        } finally {
            if (sent) givenHere[key] = now() + GIVEN_HERE_MS else givenHere.remove(key)
        }
    }

    /** Verifies an allowing or Full-access action outside [answer]; non-allowing actions pass at once. */
    suspend fun verifyAllow(allows: Boolean, grantsFullAccess: Boolean = false): Boolean {
        if (!allows && !grantsFullAccess) return true
        return mayAuthorize(allows, grantsFullAccess)
    }

    /**
     * Like [givenHere], verifying first when [allows] or [grantsFullAccess] is true.
     * Returns null when verification is cancelled so callers stay quiet instead of failing.
     */
    suspend fun <T> verifiedGivenHere(
        key: String,
        allows: Boolean,
        grantsFullAccess: Boolean = false,
        send: suspend () -> Result<T>,
    ): Result<T>? {
        if (!verifyAllow(allows = allows, grantsFullAccess = grantsFullAccess)) return null
        return givenHere(key, send)
    }

    /** Whether what [key] names has just been answered through [givenHere]. */
    fun wasGivenHere(key: String): Boolean = givenHere[key]?.let { now() < it } == true

    /** Whether this device answered [request], now that it no longer waits. */
    fun answeredHere(sessionId: String, request: ThreadRequest): Boolean =
        of(sessionId).hides(request) ||
            wasGivenHere(request.answerKey) ||
            (request is ThreadRequest.BotDelivery && wasGivenHere(request.entry.requestId)) ||
            (request is ThreadRequest.BotChannelReply && wasGivenHere(request.entry.replyId))

    internal fun reopenWorkflow(sessionId: String, proposal: ThreadRequest.WorkflowProposal) {
        val key = proposal.answerKey
        edit(sessionId) { it.copy(hidden = it.hidden - key, failures = it.failures - key) }
    }

    private fun clearConflictReload(sessionId: String, requestId: String) {
        conflictReloadJobs.remove(sessionId to requestId)?.cancel()
        edit(sessionId) { cur ->
            if (requestId in cur.conflictReloads) cur.copy(conflictReloads = cur.conflictReloads - requestId) else cur
        }
    }

    private suspend fun runConflictReload(reload: suspend () -> Boolean): Pair<Boolean, Throwable?> = try {
        val ok = withTimeoutOrNull(conflictReloadTimeoutMs) { reload() } ?: false
        ok to null
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        false to e
    }

    private fun startConflictReload(sessionId: String, stale: ThreadRequest) {
        val reloadFn = refreshRequestsResult ?: return
        val requestId = stale.answerKey
        val key = sessionId to requestId
        val launched = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val (refreshed, _) = runConflictReload { reloadFn(sessionId) }
                edit(sessionId) { cur ->
                    if (cur.conflictReloads[requestId]?.staleRequest != stale) {
                        cur
                    } else if (refreshed || cur.hides(stale) ||
                        currentRequest(sessionId, requestId).let { live -> live != null && live != stale }
                    ) {
                        cur.copy(conflictReloads = cur.conflictReloads - requestId)
                    } else {
                        cur.copy(
                            conflictReloads = cur.conflictReloads + (
                                requestId to SessionAnswers.ConflictReload(ConflictReloadStatus.FAILED, stale)
                            ),
                        )
                    }
                }
            } finally {
                val self = coroutineContext[Job]
                if (self != null) conflictReloadJobs.remove(key, self)
            }
        }
        conflictReloadJobs.put(key, launched)?.cancel()
        launched.start()
    }

    /** Re-runs the configured conflict refresh callback for [request] in [sessionId]. */
    suspend fun retryConflictReload(
        sessionId: String,
        request: ThreadRequest,
    ): Boolean {
        val reloadFn = refreshRequestsResult ?: return false
        return reloadAfterConflict(sessionId, request) { reloadFn(sessionId) }
    }

    /** Manually re-reads a conflicted request and clears its reload gate once fresh data arrives. */
    suspend fun reloadAfterConflict(
        sessionId: String,
        request: ThreadRequest,
        reload: suspend () -> Boolean,
    ): Boolean {
        val key = request.answerKey
        conflictReloadJobs.remove(sessionId to key)?.cancel()
        edit(sessionId) {
            it.copy(
                conflictReloads = it.conflictReloads + (
                    key to SessionAnswers.ConflictReload(ConflictReloadStatus.REFRESHING, request)
                ),
            )
        }
        val (ok, error) = try {
            runConflictReload(reload)
        } catch (e: CancellationException) {
            edit(sessionId) { cur ->
                if (cur.conflictReloads[key] == SessionAnswers.ConflictReload(ConflictReloadStatus.REFRESHING, request)) {
                    cur.copy(
                        conflictReloads = cur.conflictReloads + (
                            key to SessionAnswers.ConflictReload(ConflictReloadStatus.FAILED, request)
                        ),
                    )
                } else {
                    cur
                }
            }
            throw e
        }
        if (error != null) {
            val words = failureWords(error, computerName())
            edit(sessionId) { cur ->
                if (cur.conflictReloads[key]?.staleRequest != request) {
                    cur
                } else {
                    cur.copy(
                        failures = cur.failures + (key to words),
                        conflictReloads = cur.conflictReloads + (
                            key to SessionAnswers.ConflictReload(ConflictReloadStatus.FAILED, request)
                        ),
                    )
                }
            }
            return false
        }
        edit(sessionId) { cur ->
            if (cur.conflictReloads[key]?.staleRequest != request) {
                cur
            } else if (ok || cur.hides(request) ||
                currentRequest(sessionId, key).let { live -> live != null && live != request }
            ) {
                cur.copy(
                    failures = cur.failures - key,
                    conflictReloads = cur.conflictReloads - key,
                )
            } else {
                cur.copy(
                    conflictReloads = cur.conflictReloads + (
                        key to SessionAnswers.ConflictReload(ConflictReloadStatus.FAILED, request)
                    ),
                )
            }
        }
        return ok
    }

    fun of(sessionId: String): SessionAnswers = _state.value[sessionId] ?: SessionAnswers()

    private fun wrapGenUiTerminal(
        sessionId: String,
        request: ThreadRequest,
        call: suspend (HostClient) -> Any?,
    ): suspend (HostClient) -> Any? {
        if (request !is ThreadRequest.GenUi) return call
        return { targetClient ->
            val drafts = genUiDrafts()
            val key = currentHost()?.id?.let { GenUiCardKey(it, sessionId, request.entry.id) }
            if (drafts != null && key != null) drafts.beginTerminalAction(key)
            var settled = false
            try {
                val result = call(targetClient)
                settled = true
                result
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (classifyGenUiSaveFailure(e) == GenUiSaveResult.TERMINAL_REJECTED) {
                    settled = true
                }
                throw e
            } finally {
                if (drafts != null && key != null) drafts.endTerminalAction(key, succeeded = settled)
            }
        }
    }

    /** Capture the submitted version before the card hides, even when another computer forwards the answer. */
    private fun withNoteConfirmation(
        sessionId: String,
        request: ThreadRequest,
        payload: Map<String, Any?>,
        onAnswered: (Any?) -> Unit,
    ): (Any?) -> Unit {
        val note = (payload["note"] as? String)?.trim()
        if (note.isNullOrEmpty() || !request.hasSharedNote) return onAnswered
        val inbox = agentInbox() ?: return onAnswered
        val hostId = currentHost()?.id ?: return onAnswered
        val key = blockingRequestDraftKey(hostId, sessionId, request.answerKey)
        val submitted = inbox.draft(hostId, key, blocking = true)
        if (submitted.text.trim() != note) return onAnswered
        return { result ->
            inbox.consumeBlockingNote(hostId, key, submitted)
            onAnswered(result)
        }
    }

    /**
     * Answers [request] in [sessionId] as its card's [decision] says. [onAnswered] runs once the
     * computer took the answer, with what the call returned, and [onFailed] with why it did not.
     * False when nothing went: the answer names nothing the request offers, or one is on its way.
     */
    fun answer(
        sessionId: String,
        request: ThreadRequest,
        decision: String,
        payload: Map<String, Any?> = emptyMap(),
        skipVerification: Boolean = false,
        fallbackOnRestricted: (suspend () -> Any?)? = null,
        onRestrictedFailure: (() -> Unit)? = null,
        onAccepted: () -> Unit = {},
        onFailed: (String) -> Unit = {},
        onSettled: () -> Unit = {},
        onAnswered: (Any?) -> Unit = {},
        awaitCurrent: (suspend () -> Boolean)? = null,
        beforeSend: (() -> Boolean)? = null,
        onAnsweredSuspend: suspend (Any?) -> Unit = {},
    ): Boolean {
        val call = answerCall(sessionId, request, decision, payload)
            ?.let { wrapGenUiTerminal(sessionId, request, it) }
            ?: return false
        return send(
            sessionId = sessionId,
            requestId = request.answerKey,
            request = request,
            payload = payload,
            allows = answerAllows(request, decision, payload),
            grantsFullAccess = answerGrantsFullAccess(request, decision, payload),
            call = call,
            awaitCurrent = awaitCurrent,
            beforeSend = beforeSend,
            skipVerification = skipVerification,
            fallbackOnRestricted = fallbackOnRestricted,
            onRestrictedFailure = onRestrictedFailure,
            onAccepted = onAccepted,
            onFailed = onFailed,
            onSettled = onSettled,
            onAnswered = withNoteConfirmation(sessionId, request, payload, onAnswered),
            onAnsweredSuspend = onAnsweredSuspend,
        )
    }

    /**
     * Answers [request] while tracking optimistic hide/error state under [trackingSessionId]:
     * sends the RPC to [targetClient]/[targetSessionId], and if the host rejects with `restricted`
     * (older host predating `#4795`), transparently retries via [fallbackClient]/[fallbackSessionId]
     * or triggers [onRestrictedFailure] so the caller can show a one-tap Bot chat fallback banner.
     */
    fun answerWithFallback(
        trackingSessionId: String,
        targetSessionId: String,
        targetClient: HostClient = client,
        request: ThreadRequest,
        decision: String,
        payload: Map<String, Any?> = emptyMap(),
        fallbackClient: HostClient? = null,
        fallbackSessionId: String? = null,
        botWork: BotWorkReplyRoute? = null,
        skipVerification: Boolean = false,
        onRestrictedFailure: (() -> Unit)? = null,
        onAccepted: () -> Unit = {},
        onFailed: (String) -> Unit = {},
        onSettled: () -> Unit = {},
        onAnswered: (Any?) -> Unit = {},
        awaitCurrent: (suspend () -> Boolean)? = null,
        beforeSend: (() -> Boolean)? = null,
        onAnsweredSuspend: suspend (Any?) -> Unit = {},
    ): Boolean {
        fun reply(receiver: HostClient, sessionId: String): (suspend () -> Any?)? {
            val call = answerCall(sessionId, request, decision, payload)
                ?.let { wrapGenUiTerminal(sessionId, request, it) } ?: return null
            if (botWork == null || receiver === client) return { call(receiver) }
            return {
                botWork.submit(receiver, sessionId, request, decision, payload) { beforeSend?.invoke() != false }
            }
        }
        val primaryCall = reply(targetClient, targetSessionId) ?: return false
        val fallbackCall = if (fallbackClient != null && !fallbackSessionId.isNullOrBlank()) {
            reply(fallbackClient, fallbackSessionId)
        } else {
            null
        }
        return send(
            sessionId = trackingSessionId,
            requestId = request.answerKey,
            request = request,
            payload = payload,
            allows = answerAllows(request, decision, payload),
            grantsFullAccess = answerGrantsFullAccess(request, decision, payload),
            call = { primaryCall() },
            linkDecision = decision,
            linkTarget = LinkDestination(targetClient, targetSessionId, botWork),
            linkFallback = if (fallbackClient != null && !fallbackSessionId.isNullOrBlank()) {
                LinkDestination(fallbackClient, fallbackSessionId, botWork)
            } else null,
            skipVerification = skipVerification,
            fallbackOnRestricted = fallbackCall,
            onRestrictedFailure = onRestrictedFailure,
            awaitCurrent = awaitCurrent,
            beforeSend = beforeSend,
            onAccepted = onAccepted,
            onFailed = onFailed,
            onSettled = onSettled,
            onAnswered = withNoteConfirmation(trackingSessionId, request, payload, onAnswered),
            onAnsweredSuspend = onAnsweredSuspend,
        )
    }

    /** Only notifications lack a complete card to compare after verification. */
    internal fun answerPermissionOption(
        sessionId: String,
        requestId: String,
        optionId: String,
        allows: Boolean,
        request: ThreadRequest? = null,
        onAccepted: () -> Unit = {},
        onFailed: (String) -> Unit = {},
        onAnswered: (Any?) -> Unit = {},
    ): Boolean = send(
        sessionId = sessionId,
        requestId = requestId,
        request = request,
        allows = allows || grantsSessionAccess(optionId),
        grantsFullAccess = grantsSessionAccess(optionId),
        call = { host ->
            if ((allows || grantsSessionAccess(optionId)) && request == null) {
                val open = try {
                    host.requests(sessionId)
                } catch (e: HostRpcException) {
                    if (e.code != "unknown_method" && e.code != "method_not_found") throw e
                    null
                }
                val entries = open?.entries ?: host.snapshot(sessionId).entries
                val waiting = waitingRequests(entries.map { ThreadEntry.fromJson(it) })
                // A snapshot can be paged, and an unreadable entry can still be this request.
                if (open != null && waiting.size == entries.size &&
                    waiting.none { it.answerKey.isBlank() || it.answerKey == requestId }
                ) {
                    throw HostRpcException("not_found", "Request is no longer waiting.")
                }
                val live = loadedPermissions(waiting).firstOrNull { it.permission.requestId == requestId }
                check(
                    live != null && live.tool.commandInput == null && live.permission.commandPreview == null &&
                        !live.tool.asksForAccess && !live.permission.asksForAccess &&
                        live.permission.options.any { it.id == optionId && it.kind == PermissionKind.ALLOW_ONCE } &&
                        buildPermissionRequestPresentation(live).offersAllowOnce
                ) { YuyuStrings.t("Open Kettu to allow this request.") }
            }
            host.respondToPermission(sessionId, requestId, optionId)
        },
        onAccepted = onAccepted,
        onFailed = onFailed,
        onAnswered = onAnswered,
    )

    /** Sends [call] as the answer to the request [requestId] names, its [answerKey]. [onGone] takes the place of [gone]. */
    internal fun send(
        sessionId: String,
        requestId: String,
        allows: Boolean,
        call: suspend (HostClient) -> Any?,
        linkDecision: String = "",
        linkTarget: LinkDestination? = null,
        linkFallback: LinkDestination? = null,
        grantsFullAccess: Boolean = false,
        request: ThreadRequest? = null,
        payload: Map<String, Any?> = emptyMap(),
        skipVerification: Boolean = false,
        fallbackOnRestricted: (suspend () -> Any?)? = null,
        onRestrictedFailure: (() -> Unit)? = null,
        onAccepted: () -> Unit = {},
        onFailed: (String) -> Unit = {},
        onGone: () -> Unit = { gone(sessionId, requestId) },
        onSettled: () -> Unit = {},
        onAnswered: (Any?) -> Unit = {},
        awaitCurrent: (suspend () -> Boolean)? = null,
        beforeSend: (() -> Boolean)? = null,
        onAnsweredSuspend: suspend (Any?) -> Unit = {},
    ): Boolean {
        if (skipVerification && allows && request is ThreadRequest.BotTargetAccess && request.entry.handoff != null) {
            return false
        }
        if (allows && request != null && of(sessionId).blocksConfirmUntilReload(request)) {
            return false
        }
        val key = sessionId to requestId
        val checkAllow = allows && !skipVerification
        val batchAllow = skipVerification && request is ThreadRequest.Permission
        val linkRequest = when (request) {
            is ThreadRequest.Elicitation -> request.elicitation
            is ThreadRequest.BotWorkRequest -> request.entry.permission?.elicitation
            else -> null
        } as? PendingElicitation.Url
        if (linkRequest != null && request != null && of(sessionId).hides(request)) return false
        // A notification can decline a link without an open page. Forwarded cards still need routing.
        val link = linkRequest?.takeIf { allows || linkTarget?.bot != null }
        if ((batchAllow && !scope.isActive) || !sending.add(key)) return false
        if (request != null && of(sessionId).conflictReloads[requestId]?.let { it.staleRequest != request } == true) {
            clearConflictReload(sessionId, requestId)
        }
        val subject = if (checkAllow || grantsFullAccess || batchAllow || link != null) request?.approvalSubject() else null
        val origin = if (link != null) linkOrigin(sessionId) else null
        onAccepted()
        scope.launch(if (batchAllow) BatchAnswerScope() else EmptyCoroutineContext) {
            var conflictReloadRequest: ThreadRequest? = null
            fun completed(result: Any?) {
                clearConflictReload(sessionId, requestId)
                answered(sessionId, requestId)
                onAnswered(result)
            }
            fun goneNow() {
                clearConflictReload(sessionId, requestId)
                onGone()
            }
            try {
                var waited = false
                if (checkAllow || grantsFullAccess) {
                    val authorized = if (subject == null) {
                        mayAuthorize(checkAllow, grantsFullAccess)
                    } else coroutineScope {
                        // An immediate decision still rechecks commands, even without a prompt.
                        val check = async(start = CoroutineStart.UNDISPATCHED) {
                            mayAuthorize(checkAllow, grantsFullAccess)
                        }
                        waited = !check.isCompleted
                        check.await()
                    }
                    if (!authorized) return@launch
                }
                fun changedWhileWaiting(): Boolean {
                    if (allows && request is ThreadRequest.BotTargetAccess && request.entry.handoff == null) {
                        val current = currentRequest(sessionId, requestId)
                        if (current != null && current != request) return true
                    }
                    fun isCommand(item: ThreadRequest?): Boolean = when (item) {
                        is ThreadRequest.Permission -> item.tool.toolKind == ToolEntry.Kind.EXECUTE || item.tool.commandInput != null
                        is ThreadRequest.BotWorkRequest -> item.entry.toolKind == ToolEntry.Kind.EXECUTE || item.entry.commandInput != null
                        else -> false
                    }
                    val mustMatch = waited || batchAllow || subject is ThreadRequest.BotTargetAccess || link != null
                    if (mustMatch || subject is ThreadRequest.Permission || subject is ThreadRequest.BotWorkRequest) {
                        // A read or search can gain commandInput when its working directory changes.
                        val current = currentRequest(sessionId, requestId)
                        val compare = mustMatch || isCommand(subject) || isCommand(current)
                        if (compare && current?.approvalSubject() != subject) return true
                    }
                    if (subject is ThreadRequest.BotTargetAccess) {
                        return (payload["handoff"] as? HandoffReview)?.payloadFor(subject.entry) != payload
                    }
                    val change = (subject as? ThreadRequest.BotChange)?.entry ?: return false
                    if (change.increasedSshGrants().isEmpty()) return false
                    val host = currentHost() ?: return true
                    val targets = change.sshTargets(host.id, host.sshServers) ?: return true
                    return targets != payload["sshTargets"]
                }
                if (link != null && request != null && of(sessionId).hides(request)) return@launch
                // Routine cards must still represent the complete request after authentication.
                // Other surfaces keep their existing comparison of the approval subject.
                // Keep the send reserved while an inbox refresh finishes, then compare the live card.
                val awaited = awaitCurrent?.let { await ->
                    withTimeoutOrNull(conflictReloadTimeoutMs) { await() } ?: false
                }
                val changed = awaited == false || changedWhileWaiting()
                if (changed || beforeSend?.invoke() == false) {
                    // A side chat can still show a card fetched outside the main session cache.
                    if (awaitCurrent != null || beforeSend != null || link != null || subject is ThreadRequest.BotTargetAccess ||
                        request is ThreadRequest.BotWorkRequest || (!batchAllow && request is ThreadRequest.Permission)
                    ) {
                        val words = YuyuStrings.t("Couldn't send your answer")
                        edit(sessionId) { it.copy(failures = it.failures + (requestId to words)) }
                        onFailed(words)
                    }
                    return@launch
                }
                edit(sessionId) { it.copy(hidden = it.hidden + requestId, failures = it.failures - requestId) }
                if (link != null && request != null && origin != null) {
                    val receipt = links.submit(
                        key, request, linkTarget ?: LinkDestination(client, sessionId), linkFallback,
                        linkDecision, payload, call = { call(client) }, retry = fallbackOnRestricted,
                        stillCurrent = { isActive && origin() && !changedWhileWaiting() && beforeSend?.invoke() != false },
                        refresh = { refreshRequests(sessionId) },
                        lateReceipt = {
                            edit(sessionId) {
                                it.copy(hidden = it.hidden + requestId, failures = it.failures - requestId)
                            }
                            answered(sessionId, requestId)
                        },
                    )
                    if (receipt == LinkReply.ConfirmedEarlier) return@launch
                    if (receipt is LinkReply.Confirmed) {
                        answered(sessionId, requestId)
                        val live = currentRequest(sessionId, requestId)
                        if (checkAllow && payload["openUrl"] == link.url && isActive && origin() &&
                            (live == null || live.approvalSubject() == subject)
                        ) openLink(link.url)
                        onAnswered(receipt.result)
                        onAnsweredSuspend(receipt.result)
                    } else {
                        val error = (receipt as? LinkReply.Failed)?.error
                        if (error is HostRpcException && error.code == "not_found") {
                            goneNow()
                            return@launch
                        }
                        if (error is HostRpcException && error.code == "restricted") onRestrictedFailure?.invoke()
                        val words = if (error == null) YuyuStrings.t("The computer hasn’t replied. The link didn’t open.")
                            else failureWords(error, computerName())
                        edit(sessionId) {
                            it.copy(hidden = it.hidden - requestId, failures = it.failures + (requestId to words))
                        }
                        onFailed(words)
                    }
                    return@launch
                }
                val result = try {
                    call(client)
                } catch (e: CancellationException) {
                    edit(sessionId) { it.copy(hidden = it.hidden - requestId) }
                    throw e
                } catch (e: Throwable) {
                    // Answered first on another device, or ended: nothing waits for this answer any more.
                    if (e is HostRpcException && e.code == "not_found") {
                        goneNow()
                        return@launch
                    }
                    if (e is HostRpcException && e.code == "restricted" && subject !is ThreadRequest.BotTargetAccess) {
                        if (fallbackOnRestricted != null) {
                            try {
                                if (changedWhileWaiting() || beforeSend?.invoke() == false) {
                                    val words = YuyuStrings.t("This request changed. Review it and confirm again.")
                                    edit(sessionId) {
                                        it.copy(hidden = it.hidden - requestId, failures = it.failures + (requestId to words))
                                    }
                                    onFailed(words)
                                    return@launch
                                }
                                val fallbackResult = fallbackOnRestricted()
                                completed(fallbackResult)
                                onAnsweredSuspend(fallbackResult)
                                return@launch
                            } catch (fe: CancellationException) {
                                edit(sessionId) { it.copy(hidden = it.hidden - requestId) }
                                throw fe
                            } catch (fe: Throwable) {
                                if (fe is HostRpcException && fe.code == "not_found") {
                                    goneNow()
                                    return@launch
                                }
                                onRestrictedFailure?.invoke()
                                val words = failureWords(fe, computerName())
                                edit(sessionId) { it.copy(hidden = it.hidden - requestId, failures = it.failures + (requestId to words)) }
                                onFailed(words)
                                return@launch
                            }
                        } else {
                            onRestrictedFailure?.invoke()
                        }
                    }
                    val handoffError = if (subject is ThreadRequest.BotTargetAccess) e as? HostRpcException else null
                    val words = when {
                        // isOfficialRelayRestricted also matches the bare code used for handoffs.
                        handoffError?.code == "restricted" && !handoffError.officialRelayRestricted -> {
                            val failed = YuyuStrings.t("Failed to hand off to Bot")
                            if (YuyuStrings.isChinese()) "$failed。请重新核对任务全文。"
                            else "$failed. Check the full task description again."
                        }
                        handoffError?.code == "invalid_params" &&
                            handoffError.hostMessage == "Select at least one project when authorizing selected_projects" ->
                            YuyuStrings.t("The computer can't do this yet. Update Kettu on it, then try again.")
                        else -> failureWords(e, computerName())
                    }
                    edit(sessionId) { it.copy(hidden = it.hidden - requestId, failures = it.failures + (requestId to words)) }
                    if (e is HostRpcException && e.code == "conflict" && request != null && shouldRefreshOnConflict(request)) {
                        if (refreshRequestsResult != null) {
                            edit(sessionId) {
                                it.copy(
                                    conflictReloads = it.conflictReloads + (
                                        requestId to SessionAnswers.ConflictReload(ConflictReloadStatus.REFRESHING, request)
                                    ),
                                )
                            }
                            conflictReloadRequest = request
                        } else {
                            refreshRequests(sessionId)
                        }
                    }
                    onFailed(words)
                    return@launch
                }
                completed(result)
                onAnsweredSuspend(result)
            } finally {
                sending.remove(key)
                onSettled()
                conflictReloadRequest?.let { stale ->
                    startConflictReload(sessionId, stale)
                }
            }
        }
        return true
    }

    /** Re-read the exact entry, then check for a newer local update before posting. */
    internal suspend fun checkBatch(target: BatchPermissionTarget): BatchCheck {
        val connected = target.connected ?: return BatchCheck.CURRENT
        val session = target.sessionId
        val request = target.request
        if (!connected()) return BatchCheck.SKIP
        val matching = try {
            val open = client.requests(session)
            waitingRequests(open.entries.map { ThreadEntry.fromJson(it) }).filter { it.answerKey == request.answerKey }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!connected()) return BatchCheck.SKIP
            return if (e is HostRpcException && e.code == "not_found") BatchCheck.GONE else BatchCheck.FAILED
        }
        if (!connected()) return BatchCheck.SKIP
        if (matching.isEmpty()) return BatchCheck.GONE
        val live = matching.singleOrNull() as? ThreadRequest.Permission ?: return BatchCheck.SKIP
        if (live != request || of(session).hides(request) || currentRequest(session, request.answerKey) != request ||
            target.stillEligible?.invoke(live) == false
        ) return BatchCheck.SKIP
        return BatchCheck.CURRENT
    }

    private fun edit(sessionId: String, change: (SessionAnswers) -> SessionAnswers) {
        val before = of(sessionId)
        val after = change(before)
        if (after == before) return
        _state.update { all ->
            if (after.hidden.isEmpty() && after.failures.isEmpty() && after.conflictReloads.isEmpty()) {
                all - sessionId
            } else {
                all + (sessionId to after)
            }
        }
        changed(sessionId, after)
    }
}

/** What tells one ask apart: a permission's own request id, which a new ask on the same tool call does not share. */
val ThreadRequest.answerKey: String
    get() = when (this) {
        is ThreadRequest.Permission -> permission.requestId
        is ThreadRequest.Questions -> permission.requestId
        is ThreadRequest.PlanApproval -> permission.requestId
        is ThreadRequest.Elicitation -> permission.requestId
        is ThreadRequest.BotWorkRequest -> entry.permission?.requestId ?: id
        // 同一 ssh_exec 条目会先后经历 exec 审批与 rollout 试跑确认，必须使用不同键防止第二阶段被误隐藏
        is ThreadRequest.SshExec -> "${entry.id}:exec"
        is ThreadRequest.SshRollout -> "${entry.id}:rollout"
        is ThreadRequest.FileAccess -> "file_access:${entry.id}"
        else -> id
    }

/** The requests among [entries] that still wait for an answer, oldest first. */
internal fun waitingRequests(
    entries: List<ThreadEntry>,
    botRequests: List<com.anzhiyu.yuyucode.kit.model.BotRequest> = emptyList(),
): List<ThreadRequest> {
    if (botRequests.isEmpty()) return entries.mapNotNull { it.toPendingRequest() }
    val liveById = botRequests.associateBy { it.id }
    return entries.mapNotNull { entry ->
        if (entry is ThreadEntry.BotDelivery && liveById[entry.entry.requestId]?.blocksDeliveryActions == true) {
            return@mapNotNull null
        }
        entry.toPendingRequest { requestId -> liveById[requestId]?.delivery }
    }
}

/** The answer a request's card gives, as the call that sends it; null when it names nothing the request offers. */
internal fun answerCall(
    sessionId: String,
    request: ThreadRequest,
    decision: String,
    payload: Map<String, Any?>,
): (suspend (HostClient) -> Any?)? = when (request) {
    is ThreadRequest.Permission -> permissionCall(sessionId, request.permission, decision, payload, request)
    is ThreadRequest.PlanApproval -> permissionCall(sessionId, request.permission, decision, payload)
    is ThreadRequest.Questions -> {
        val answers = (payload["answers"] as? List<*>)?.filterIsInstance<QuestionAnswer>() ?: emptyList()
        val requestId = request.permission.requestId
        ({ client -> client.respondToQuestions(sessionId, requestId, answers) })
    }
    is ThreadRequest.Elicitation -> {
        @Suppress("UNCHECKED_CAST")
        val values = payload["values"] as? Map<String, FormValue>
        val requestId = request.permission.requestId
        if (values != null) {
            ({ client -> client.respondWithValues(sessionId, requestId, values) })
        } else {
            permissionOptionId(request.permission.options, decision, payload)?.let { optionId ->
                { client -> client.respondToPermission(sessionId, requestId, optionId) }
            }
        }
    }
    is ThreadRequest.DeviceAccess -> {
        val choice = deviceAccessChoice(decision)
        ({ client -> client.answerDeviceAccess(sessionId, request.entry.id, choice) })
    }
    is ThreadRequest.ProjectMcp -> {
        val choice = projectMcpChoice(decision)
        ({ client -> client.answerProjectMcp(sessionId, request.entry.id, choice) })
    }
    is ThreadRequest.ExtensionChange -> ExtensionChangeEntry.Decision.entries
        .firstOrNull { it.rawValue == decision }?.let { choice ->
            { client -> client.answerExtensionChange(sessionId, request.entry.id, choice) }
        }
    is ThreadRequest.McpChange -> {
        val mcpDecision = mcpChangeDecision(decision)
        ({ client -> client.answerMcpChange(sessionId, request.entry.id, mcpDecision) })
    }
    is ThreadRequest.HostAccess -> when (request.entry.subject) {
        is HostRequestEntry.Subject.Site -> {
            val choice = siteChoice(decision)
            ({ client -> client.answerBrowserOrigin(sessionId, request.entry.id, choice) })
        }
        is HostRequestEntry.Subject.App -> {
            val choice = appChoice(decision)
            ({ client -> client.answerComputerApp(sessionId, request.entry.id, choice) })
        }
        HostRequestEntry.Subject.ComputerSetup -> ({ client -> client.declineComputerSetup(sessionId, request.entry.id) })
    }
    is ThreadRequest.MemoryProposal -> {
        val remember = decision == "remember" || decision == "allow"
        ({ client -> client.answerMemory(sessionId, request.entry.id, remember) })
    }
    is ThreadRequest.ControlStep -> {
        val outcome = if (decision == "done") ControlAskEntry.Answer.DONE else ControlAskEntry.Answer.SKIPPED
        ({ client -> client.answerControlAsk(sessionId, request.entry.id, outcome) })
    }
    is ThreadRequest.ProjectHooks -> {
        val choice = projectHooksChoice(decision)
        ({ client -> client.answerProjectHooks(sessionId, request.entry.id, choice) })
    }
    is ThreadRequest.ProblemReport -> {
        val outcome = when (decision) {
            // 未获得服务端返回的报告编号时，绝不按已发送回填
            "sent" -> (payload["reportId"] as? String)?.takeIf { it.isNotBlank() }?.let { ProblemReportEntry.Outcome.Sent(it) }
            "saved" -> ProblemReportEntry.Outcome.Saved
            else -> ProblemReportEntry.Outcome.Skipped
        }
        outcome?.let { answered ->
            { client -> client.answerReport(sessionId, request.entry.id, answered) }
        }
    }
    is ThreadRequest.MarketPublish -> {
        val publishDecision = if (decision == "confirm" || decision == "publish") {
            MarketPublishEntry.Decision.CONFIRM
        } else {
            MarketPublishEntry.Decision.LATER
        }
        val visibility = payload["visibility"] as? MarketPublishEntry.Visibility
        val notes = payload["notes"] as? String
        val handle = payload["handle"] as? String
        ({ client ->
            client.answerPublish(
                sessionId = sessionId,
                entryId = request.entry.id,
                decision = publishDecision,
                visibility = visibility,
                notes = notes,
                handle = handle,
            )
        })
    }
    is ThreadRequest.SettingsChange -> {
        val settings = settingsDecision(decision)
        ({ client -> client.answerSettingsChange(sessionId, request.entry.id, settings) })
    }
    is ThreadRequest.SurfaceAccess -> {
        val choice = surfaceChoice(decision)
        ({ client -> client.answerSurfaceAccess(sessionId, request.entry.id, choice) })
    }
    is ThreadRequest.WorkflowProposal -> {
        val reply = WorkflowSuggestion.Reply.entries.firstOrNull { it.rawValue == decision }
            ?: WorkflowSuggestion.Reply.DECLINE
        val agentId = payload["agentId"] as? String
        ({ client -> client.answerWorkflowSuggestion(id = request.suggestion.id, reply = reply, agentId = agentId) })
    }
    is ThreadRequest.BotChange -> {
        val botDecision = if (decision == "confirm" || decision == "allow") {
            BotChangeEntry.Decision.CONFIRM
        } else {
            BotChangeEntry.Decision.DECLINE
        }
        val keepSessions = payload["keepSessions"] as? Boolean
        val createdBotId = payload["createdBotId"] as? String
        ({ client -> client.answerBotChange(sessionId, request.entry.id, botDecision, keepSessions, createdBotId) })
    }
    is ThreadRequest.BotTargetAccess -> {
        val targetDecision = BotTargetAccessDecision.fromRaw(decision) ?: BotTargetAccessDecision.DECLINE
        val review = payload["handoff"] as? HandoffReview
        when {
            targetDecision == BotTargetAccessDecision.DECLINE -> ({ client ->
                client.answerBotTargetAccess(sessionId, request.entry.id, targetDecision)
            })
            request.entry.handoff != null && (targetDecision != BotTargetAccessDecision.ALLOW_ONCE ||
                payload != review?.payloadFor(request.entry)) -> null
            request.entry.handoff == null && "handoff" in payload -> null
            request.entry.handoff == null && !request.entry.requestedProjectPath.isNullOrBlank() &&
                payload["projectMode"] == BotHostProjectMode.ALL_PROJECTS -> null
            request.entry.handoff == null && payload["projectMode"] == BotHostProjectMode.SELECTED_PROJECTS &&
                (payload["projectPaths"] as? List<*>)?.any { it is String && it.isNotBlank() } != true -> null
            else -> {
                val projectMode = payload["projectMode"] as? BotHostProjectMode
                val projectPaths = (payload["projectPaths"] as? List<*>)?.filterIsInstance<String>()
                val level = payload["level"] as? BotGrantLevel
                val registerProject = payload["registerProject"] as? Boolean
                ({ client ->
                    client.answerBotTargetAccess(
                        sessionId = sessionId,
                        entryId = request.entry.id,
                        decision = targetDecision,
                        projectMode = projectMode,
                        projectPaths = projectPaths,
                        level = level,
                        registerProject = registerProject,
                        grantRevision = request.entry.grantRevision,
                        preview = (payload["grantPreview"] as? BotTargetGrantPreview)?.takeIf { it.entry == request.entry },
                        handoffFullTextShown = review?.fullTextShown == true,
                    )
                })
            }
        }
    }
    is ThreadRequest.BotSshAccess -> {
        val sshDecision = BotSshAccessDecision.fromRaw(decision) ?: BotSshAccessDecision.DECLINE
        val level = payload["level"] as? BotSshGrantLevel
        ({ client ->
            client.answerBotSshAccess(
                sessionId = sessionId,
                entryId = request.entry.id,
                decision = sshDecision,
                level = level,
            )
        })
    }
    is ThreadRequest.BotChannelReply -> {
        val send = decision == "send" || decision == "allow"
        val text = payload["text"] as? String
        ({ client -> client.answerBotChannelReply(request.entry.botId, request.entry.replyId, send, text) })
    }
    is ThreadRequest.BotWorkRequest -> {
        val permission = request.entry.permission
        if (permission != null && sessionId.isNotBlank()) {
            // 主机协议要求升级的工作会话权限必须提交至 Bot 主对话 sessionId，由主对话所属主机转发（含跨机）
            when {
                !permission.questions.isNullOrEmpty() -> {
                    val answers = (payload["answers"] as? List<*>)?.filterIsInstance<QuestionAnswer>() ?: emptyList()
                    ({ client -> client.respondToQuestions(sessionId, permission.requestId, answers) })
                }
                permission.elicitation != null -> {
                    @Suppress("UNCHECKED_CAST")
                    val values = payload["values"] as? Map<String, FormValue>
                    if (values != null) {
                        ({ client -> client.respondWithValues(sessionId, permission.requestId, values) })
                    } else {
                        permissionCall(sessionId, permission, decision, payload)
                    }
                }
                else -> permissionCall(sessionId, permission, decision, payload, botWorkPermission(request.entry))
            }
        } else {
            null
        }
    }
    is ThreadRequest.BotDelivery -> {
        val action = BotDeliveryAction.fromRaw(decision)
        action?.let { chosen ->
            { client -> client.botDeliveryAction(request.entry.requestId, chosen) }
        }
    }
    is ThreadRequest.RoutineChange -> {
        val routineDecision = routineChangeDecision(decision)
        ({ client -> client.answerRoutineChange(sessionId, request.entry.id, routineDecision) })
    }
    is ThreadRequest.GenUi -> {
        if (decision == "dismiss") {
            ({ client -> client.genUiDismiss(sessionId, request.entry.id) })
        } else {
            null
        }
    }
    is ThreadRequest.SshAccess -> {
        val sshDecision = SshAccessDecision.fromRaw(decision) ?: SshAccessDecision.DENY
        val duration = (payload["durationMinutes"] as? Number)?.toInt()
        ({ client ->
            client.answerSshAccess(
                sessionId = sessionId,
                entryId = request.entry.id,
                decision = sshDecision,
                durationMinutes = if (sshDecision != SshAccessDecision.DENY) duration else null,
            )
        })
    }
    is ThreadRequest.SshExec -> {
        val execDecision = SshExecDecision.fromRaw(decision) ?: SshExecDecision.DENY
        val canary = payload["canary"] as? Boolean
        val canaryAlias = payload["canaryAlias"] as? String
        ({ client ->
            client.answerSshExec(
                sessionId = sessionId,
                entryId = request.entry.id,
                decision = execDecision,
                canary = if (execDecision == SshExecDecision.RUN) canary else null,
                canaryAlias = if (execDecision == SshExecDecision.RUN) canaryAlias else null,
            )
        })
    }
    is ThreadRequest.SshRollout -> {
        val rolloutDecision = SshRolloutDecision.fromRaw(decision) ?: SshRolloutDecision.STOP
        ({ client ->
            client.answerSshRollout(
                sessionId = sessionId,
                entryId = request.entry.id,
                decision = rolloutDecision,
            )
        })
    }
    is ThreadRequest.Decision -> {
        val kind = DecisionAnswerKind.fromRaw(decision)
        val optionId = (payload["optionId"] as? String)?.takeIf { it.isNotBlank() }
        val note = (payload["note"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        if (kind == DecisionAnswerKind.PICK && optionId == null) {
            null
        } else if (kind == DecisionAnswerKind.REVISE && note == null) {
            null
        } else {
            ({ client ->
                client.answerDecision(
                    sessionId = sessionId,
                    entryId = request.entry.id,
                    kind = kind,
                    optionId = optionId,
                    note = note,
                )
            })
        }
    }
    is ThreadRequest.FileAccess -> {
        ({ client -> client.declineFileAccess(sessionId, request.entry.id) })
    }
}

private fun permissionCall(
    sessionId: String,
    permission: PendingPermission,
    decision: String,
    payload: Map<String, Any?>,
    request: ThreadRequest.Permission? = null,
): (suspend (HostClient) -> Any?)? {
    val optionId = permissionOptionId(permission.options, decision, payload) ?: return null
    if (request?.isClippedEdit() == true) {
        val option = permission.options.firstOrNull { it.id == optionId } ?: return null
        if (option.kind == PermissionKind.ALLOW_ALWAYS) return null
    }
    val note = payload["note"] as? String
    return { client -> client.respondToPermission(sessionId, permission.requestId, optionId, note) }
}

internal fun themeCacheErrorWords(code: ThemeCacheError): String = when (code) {
    ThemeCacheError.CORRUPT_SNAPSHOT -> YuyuStrings.t("Cached theme snapshot could not be read.")
}

/**
 * What went wrong with a request to [computer], as the page that asked says it: what happened and
 * what to do next for the failures this device meets on its own, the computer's own words for its
 * refusals.
 */
internal fun failureWords(error: Throwable, computer: String): String {
    if (error is SerializationException) {
        return YuyuStrings.tf("%@ sent an answer this phone can't read. Updating Kettu on both may fix it.", computer)
    }
    if (error is AccountNetworkException) {
        return YuyuStrings.t("Couldn't reach Kettu. Try again.")
    }
    if (error is AccountNotSignedInException) {
        return YuyuStrings.t("Sign in to your Yuyu Code account to continue.")
    }
    if (error is SignInCancelledException) {
        return YuyuStrings.t("Sign-in was cancelled.")
    }
    if (error is AccountServiceException) {
        return when {
            error.code == "device_limit" ->
                YuyuServiceText.deviceLimit(YuyuStrings.isChinese(), error.devices, error.maxDevices)
            error.code == "server_error" && (error.reason == "http_status" || error.reason == "invalid_response") ->
                YuyuStrings.t("Account service returned an unexpected error. Try again.")
            else -> error.message.takeIf { it.isNotBlank() }
                ?: YuyuStrings.t("Account service returned an unexpected error. Try again.")
        }
    }
    if (error is PairingException) {
        return when (error) {
            is PairingException.Unreachable ->
                YuyuStrings.t("Couldn't reach the computer. Check that both devices are on the same network or relay is on.")
            is PairingException.CodeNotValid ->
                YuyuStrings.t("This pairing code expired or was replaced. Show a new code on the computer.")
            is PairingException.SignedOut ->
                YuyuStrings.t("Sign in to your Kettu account to pair over the Kettu relay.")
            is PairingException.WrongAccount ->
                YuyuStrings.t("This computer belongs to a different Kettu account.")
            is PairingException.Storage ->
                YuyuStrings.t("The pairing could not be stored on this device. Computers says more if its list can't be opened.")
            is PairingException.DeviceLimit ->
                YuyuServiceText.deviceLimit(YuyuStrings.isChinese(), error.devices, error.maxDevices)
            is PairingException.Dropped ->
                YuyuStrings.t("Connection dropped while waiting for confirmation.")
            is PairingException.Closing ->
                YuyuStrings.t("Computer declined pairing.")
            is PairingException.Handoff ->
                YuyuStrings.t("Something went wrong on this phone. Try again.")
            is PairingException.CompanyRelayDenied -> YuyuStrings.t("Your company hasn't allowed this relay.")
            is PairingException.NotAllowed ->
                YuyuInstanceStrings.t("Connecting to computers is paused. Open Servers to see why.")
        }
    }
    if (error is P2pPunchException) {
        return YuyuStrings.t("Peer-to-peer connection failed. Try again.")
    }
    if (error is TransportException || error is NoiseChannel.Failure || error is NoiseException) {
        return YuyuStrings.tf("The connection to %@ dropped. Try again once it's back.", computer)
    }
    if (error !is HostRpcException) return YuyuStrings.t("Something went wrong on this phone. Try again.")
    return when {
        error.reason == HostRpcException.REASON_PLUGINS_UNAVAILABLE ->
            YuyuStrings.t("Yuyu Code on this computer does not support plugins yet. Update Yuyu Code on the host and try again.")
        error.reason == HostRpcException.REASON_MALFORMED_RESPONSE ->
            YuyuStrings.tf("%@ sent an answer this phone can't read. Updating Kettu on both may fix it.", computer)
        error.reason == HostRpcException.REASON_UPDATE_HOST ->
            YuyuStrings.tf("%@ can't do this yet. Update Kettu on it, then try again.", computer)
        error.reason == HostRpcException.REASON_ATTACHMENT_TOO_LARGE ->
            YuyuStrings.t("Attachment exceeds the 20 MB limit.")
        error.reason == HostRpcException.REASON_REQUEST_TOO_LARGE ->
            YuyuStrings.t("Request is too large to send.")
        error.reason == HostRpcException.REASON_INVALID_REQUEST ->
            YuyuStrings.t("Something went wrong on this phone. Try again.")
        error.reason == HostRpcException.REASON_EMPTY_DEVICE_NAME ->
            YuyuStrings.t("Device name can't be empty.")
        error.reason == HostRpcException.REASON_HOST_ONLY_SETTING ->
            YuyuStrings.t("Change remote access, permissions, direct connections and relays on the host computer.")
        error.reason == HostRpcException.REASON_FILE_NOT_FOUND ->
            YuyuStrings.t("File not found on the host.")
        error.reason == HostRpcException.REASON_FILE_ACCESS_DENIED ->
            YuyuStrings.t("Access to this file was refused.")
        error.reason == HostRpcException.REASON_PATH_IS_DIRECTORY ->
            YuyuStrings.t("That path is a folder.")
        error.reason == HostRpcException.REASON_ARTIFACT_FRAME_UNAVAILABLE ->
            YuyuStrings.t("Couldn't open this page. Try again.")
        error.reason == HostRpcException.REASON_DATA_LANE_CLOSED ->
            YuyuStrings.tf("The connection to %@ dropped. Try again once it's back.", computer)
        error.reason == HostRpcException.REASON_DATA_LANE_UNAVAILABLE ->
            YuyuStrings.tf("Couldn't connect to %@. Try again.", computer)
        error.reason == HostRpcException.REASON_DATA_LANE_FORBIDDEN ->
            YuyuStrings.t("This device isn't allowed to open that connection.")
        error.reason == HostRpcException.REASON_STREAM_LIMIT_REACHED ->
            YuyuStrings.tf("%@ is busy with this right now. Try again in a moment.", computer)
        error.code == "offline" || error.code == "host_offline" || error.reason == HostRpcException.REASON_HOST_OFFLINE ->
            YuyuStrings.tf("%@ isn't connected. Try again once it's back.", computer)
        error.code == "host_restarted" || error.reason == HostRpcException.REASON_CONNECTION_DROPPED ->
            YuyuStrings.tf("The connection to %@ dropped. Try again once it's back.", computer)
        error.code == "timeout" ->
            YuyuStrings.tf("%@ took too long to answer. Try again.", computer)
        error.code == "unknown_method" || error.code == "method_not_found" ->
            YuyuStrings.tf("%@ can't do this yet. Update Kettu on it, then try again.", computer)
        error.code == "busy" && (error.message.isBlank() || error.message.equals("busy", ignoreCase = true)) ->
            YuyuStrings.tf("%@ is busy with this right now. Try again in a moment.", computer)
        error.code == "restricted" && error.isOfficialRelayRestricted ->
            YuyuServiceText.desktopRestriction(chinese = YuyuStrings.isChinese())
        error.message.isNotBlank() -> error.message
        else -> YuyuStrings.t("Something went wrong on this phone. Try again.")
    }
}

/**
 * Whether an answer lets the agent do something, which waits for verification when the user asked
 * for it. Denying, skipping and answering questions never wait.
 */
internal fun answerAllows(request: ThreadRequest, decision: String, payload: Map<String, Any?>): Boolean =
    when (request) {
        is ThreadRequest.Permission ->
            optionAllows(request.permission.options, permissionOptionId(request.permission.options, decision, payload))
        is ThreadRequest.PlanApproval ->
            optionAllows(request.permission.options, permissionOptionId(request.permission.options, decision, payload))
        is ThreadRequest.Elicitation ->
            payload["values"] != null ||
                optionAllows(request.permission.options, permissionOptionId(request.permission.options, decision, payload))
        is ThreadRequest.DeviceAccess -> deviceAccessChoice(decision) != DeviceAccessEntry.Choice.DENY
        is ThreadRequest.ProjectMcp -> projectMcpChoice(decision) != ProjectMcpEntry.Choice.SKIP
        is ThreadRequest.ExtensionChange -> decision == "confirm"
        is ThreadRequest.McpChange -> mcpChangeDecision(decision) == McpChangeEntry.Decision.CONFIRM
        is ThreadRequest.ProjectHooks -> projectHooksChoice(decision) != ProjectHooksEntry.Choice.SKIP
        is ThreadRequest.HostAccess -> when (request.entry.subject) {
            is HostRequestEntry.Subject.Site -> siteChoice(decision) != HostRequestEntry.SiteChoice.DENY
            is HostRequestEntry.Subject.App -> appChoice(decision) != HostRequestEntry.AppChoice.DENY
            HostRequestEntry.Subject.ComputerSetup -> false
        }
        is ThreadRequest.SettingsChange -> settingsDecision(decision) == SettingsChangeEntry.Decision.CHANGE
        is ThreadRequest.SurfaceAccess -> surfaceChoice(decision) == SurfaceAccessEntry.Choice.ALLOW
        is ThreadRequest.BotChange -> decision == "confirm" || decision == "allow"
        is ThreadRequest.BotTargetAccess -> decision == "allow_once" || decision == "allow_permanent"
        is ThreadRequest.BotSshAccess -> decision == "allow_once" || decision == "allow_permanent"
        is ThreadRequest.BotChannelReply -> decision == "send" || decision == "allow"
        is ThreadRequest.BotWorkRequest -> request.entry.permission?.let { perm ->
            when {
                !perm.questions.isNullOrEmpty() -> false
                perm.elicitation != null -> payload["values"] != null ||
                    optionAllows(perm.options, permissionOptionId(perm.options, decision, payload))
                else -> optionAllows(perm.options, permissionOptionId(perm.options, decision, payload))
            }
        } == true
        is ThreadRequest.RoutineChange -> routineChangeDecision(decision) == RoutineChangeEntry.Decision.CONFIRM
        is ThreadRequest.SshAccess -> decision == "allow" || decision == "allow_readonly"
        is ThreadRequest.SshExec -> decision == "run"
        is ThreadRequest.SshRollout -> decision == "continue"
        is ThreadRequest.WorkflowProposal ->
            decision == WorkflowSuggestion.Reply.START.rawValue ||
                decision == WorkflowSuggestion.Reply.SAVE.rawValue
        is ThreadRequest.MarketPublish -> decision == "confirm" || decision == "publish"
        is ThreadRequest.Decision -> DecisionAnswerKind.fromRaw(decision) == DecisionAnswerKind.PICK
        is ThreadRequest.BotDelivery,
        is ThreadRequest.Questions,
        is ThreadRequest.MemoryProposal,
        is ThreadRequest.ControlStep,
        is ThreadRequest.ProblemReport,
        is ThreadRequest.GenUi,
        is ThreadRequest.FileAccess,
        -> false
    }

/**
 * Whether an answer declines, skips, or dismisses [request] without granting access or submitting
 * user answers (so inbox detail can send it immediately without waiting for a queued refresh).
 */
internal fun answerDeclines(
    request: ThreadRequest,
    decision: String,
    payload: Map<String, Any?> = emptyMap(),
): Boolean {
    if (answerAllows(request, decision, payload)) return false
    return when (request) {
        is ThreadRequest.Questions -> false
        is ThreadRequest.Elicitation -> payload["values"] == null
        is ThreadRequest.BotWorkRequest -> request.entry.permission?.let { perm ->
            perm.questions.isNullOrEmpty() && (perm.elicitation == null || payload["values"] == null)
        } == true
        is ThreadRequest.BotDelivery -> BotDeliveryAction.fromRaw(decision) == BotDeliveryAction.DISCARD
        is ThreadRequest.MemoryProposal -> decision != "remember" && decision != "allow"
        is ThreadRequest.ControlStep -> decision != "done"
        is ThreadRequest.ProblemReport -> decision != "sent" && decision != "saved"
        is ThreadRequest.Decision -> DecisionAnswerKind.fromRaw(decision) == DecisionAnswerKind.NONE
        else -> true
    }
}

private fun grantsSessionAccess(optionId: String?): Boolean =
    optionId == KETTU_ALLOW_SESSION_OPTION_ID

/** Whether an allowing answer grants Full access, which also verifies through [RequestAnswerer.verifyAllow]. */
internal fun answerGrantsFullAccess(
    request: ThreadRequest,
    decision: String,
    payload: Map<String, Any?> = emptyMap(),
): Boolean {
    if (!answerAllows(request, decision, payload)) return false
    val permission = when (request) {
        is ThreadRequest.Permission -> request.permission
        is ThreadRequest.PlanApproval -> request.permission
        is ThreadRequest.Elicitation -> request.permission.takeIf { payload["values"] !is Map<*, *> }
        is ThreadRequest.BotWorkRequest -> request.entry.permission?.takeIf {
            it.questions.isNullOrEmpty() && (it.elicitation == null || payload["values"] !is Map<*, *>)
        }
        else -> null
    }
    if (permission != null) {
        return grantsSessionAccess(permissionOptionId(permission.options, decision, payload))
    }
    return when (request) {
        is ThreadRequest.BotTargetAccess ->
            ((payload["level"] as? BotGrantLevel) ?: request.entry.requestedLevel) == BotGrantLevel.FULL
        is ThreadRequest.RoutineChange ->
            request.entry.action != RoutineChangeEntry.Action.DELETE &&
                request.entry.routine.permissionMode == RoutineChangeEntry.PermissionMode.FullAccess
        is ThreadRequest.BotChange ->
            request.entry.action != BotChangeEntry.Action.DELETE &&
                request.entry.bot.grants.orEmpty().any { it.isFullAccess }
        else -> false
    }
}

/** The option a permission answer picks: the one the card names, else the first of the decision's kind. */
internal fun permissionOptionId(
    options: List<PendingPermission.Option>,
    decision: String,
    payload: Map<String, Any?> = emptyMap(),
): String? = payload["optionId"] as? String ?: when (decision) {
    "allow_once" -> options.firstOrNull { it.kind == PermissionKind.ALLOW_ONCE }?.id
        ?: options.firstOrNull { it.kind.allows }?.id
    "allow_always" -> options.firstOrNull { it.kind == PermissionKind.ALLOW_ALWAYS }?.id
        ?: options.firstOrNull { it.kind.allows }?.id
    "reject_always" -> options.firstOrNull { it.kind == PermissionKind.REJECT_ALWAYS }?.id
        ?: options.firstOrNull { !it.kind.allows }?.id
    else -> options.firstOrNull { it.kind == PermissionKind.REJECT_ONCE }?.id
        ?: options.firstOrNull { !it.kind.allows }?.id
}

/** An option the request does not list counts as allowing, so it never goes unverified. */
internal fun optionAllows(options: List<PendingPermission.Option>, optionId: String?): Boolean =
    grantsSessionAccess(optionId) || (optionId != null && (options.firstOrNull { it.id == optionId }?.kind?.allows ?: true))

internal fun deviceAccessChoice(decision: String): DeviceAccessEntry.Choice = when (decision) {
    "session" -> DeviceAccessEntry.Choice.SESSION
    "always" -> DeviceAccessEntry.Choice.ALWAYS
    else -> DeviceAccessEntry.Choice.DENY
}

internal fun projectMcpChoice(decision: String): ProjectMcpEntry.Choice = when (decision) {
    "use" -> ProjectMcpEntry.Choice.USE
    "all" -> ProjectMcpEntry.Choice.ALL
    else -> ProjectMcpEntry.Choice.SKIP
}

internal fun projectHooksChoice(decision: String): ProjectHooksEntry.Choice = when (decision) {
    "use" -> ProjectHooksEntry.Choice.USE
    "all" -> ProjectHooksEntry.Choice.ALL
    else -> ProjectHooksEntry.Choice.SKIP
}

internal fun siteChoice(decision: String): HostRequestEntry.SiteChoice = when (decision) {
    "session" -> HostRequestEntry.SiteChoice.SESSION
    "project" -> HostRequestEntry.SiteChoice.PROJECT
    else -> HostRequestEntry.SiteChoice.DENY
}

internal fun appChoice(decision: String): HostRequestEntry.AppChoice = when (decision) {
    "session" -> HostRequestEntry.AppChoice.SESSION
    "always" -> HostRequestEntry.AppChoice.ALWAYS
    else -> HostRequestEntry.AppChoice.DENY
}

internal fun settingsDecision(decision: String): SettingsChangeEntry.Decision =
    if (decision == "change" || decision == "allow") SettingsChangeEntry.Decision.CHANGE else SettingsChangeEntry.Decision.KEEP

internal fun surfaceChoice(decision: String): SurfaceAccessEntry.Choice =
    if (decision == "allow") SurfaceAccessEntry.Choice.ALLOW else SurfaceAccessEntry.Choice.DENY

internal fun routineChangeDecision(decision: String): RoutineChangeEntry.Decision =
    if (decision == "confirm" || decision == "allow") {
        RoutineChangeEntry.Decision.CONFIRM
    } else {
        RoutineChangeEntry.Decision.DECLINE
    }

/**
 * Builds the exact decision and payload a permission card's Allow once or Deny button sends.
 */
internal fun batchPermissionAnswerSpec(
    permission: PendingPermission,
    allow: Boolean,
): Pair<String, Map<String, Any?>>? {
    val kind = if (allow) PermissionKind.ALLOW_ONCE else PermissionKind.REJECT_ONCE
    val id = batchPermissionOptionId(permission, allow) ?: return null
    return kind.rawValue to mapOf("optionId" to id)
}

internal fun batchPermissionOptionId(permission: PendingPermission, allow: Boolean): String? {
    val kind = if (allow) PermissionKind.ALLOW_ONCE else PermissionKind.REJECT_ONCE
    val options = permission.options.filter { it.kind == kind }
    val opt = if (allow) {
        options.singleOrNull()?.takeUnless { it.note == true }
    } else {
        val denials = options.filter { it.note != true }
        denials.singleOrNull { it.id == "decline" } ?: denials.singleOrNull { it.id != "cancel" } ?: denials.singleOrNull()
    } ?: return null
    if (opt.id.isBlank() || grantsSessionAccess(opt.id) || opt.id == KETTU_ALLOW_BOT_MCP_OPTION_ID ||
        permission.options.count { it.id == opt.id } != 1
    ) return null
    return opt.id
}

internal enum class BatchCheck { CURRENT, GONE, SKIP, FAILED }

/** One selected safe permission targeted by an Overview Inbox batch action. */
internal data class BatchPermissionTarget(
    val entryId: String,
    val sessionId: String,
    val request: ThreadRequest.Permission,
    val answerer: RequestAnswerer,
    val onAnswered: () -> Unit = {},
    val connected: (() -> Boolean)? = null,
    val stillEligible: ((ThreadRequest.Permission) -> Boolean)? = null,
)

/** Outcome of dispatching a batch Allow once / Deny across selected permissions. */
internal data class BatchPermissionDispatch(
    val verified: Boolean,
    val dispatchedIds: List<String>,
    val failedIds: Map<String, String> = emptyMap(),
    val goneIds: Set<String> = emptySet(),
)

/**
 * Dispatches Allow once or Deny for every target in [targets] and awaits settlement.
 * When [allow] is true, [verifyBatchAllow] runs once before any request is sent and covers the
 * entire batch; denying never prompts. Each target uses its own host's [RequestAnswerer] so
 * failures stay in the list with their per-request error message.
 */
internal suspend fun executeBatchPermissionAnswers(
    targets: List<BatchPermissionTarget>,
    allow: Boolean,
    verifyBatchAllow: suspend () -> Boolean,
    onItemFailed: (entryId: String, reason: String) -> Unit = { _, _ -> },
): BatchPermissionDispatch {
    if (targets.isEmpty()) return BatchPermissionDispatch(verified = true, dispatchedIds = emptyList())
    if (allow && !verifyBatchAllow()) {
        return BatchPermissionDispatch(verified = false, dispatchedIds = emptyList())
    }
    val failed = java.util.concurrent.ConcurrentHashMap<String, String>()
    val gone = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    val pending = mutableListOf<CompletableDeferred<String?>>()
    for (target in targets) {
        // Overview checks local eligibility only after rereading the request on the computer.
        if (target.stillEligible == null && allow &&
            (target.request.tool.commandInput != null || target.request.tool.rawInput != null) &&
            !buildPermissionRequestPresentation(target.request).fitsOneLine
        ) continue
        val (decision, payload) = batchPermissionAnswerSpec(target.request.permission, allow = allow) ?: continue
        val done = CompletableDeferred<String?>()
        var ready = false
        var dispatchedId: String? = null
        val started = target.answerer.answer(
            sessionId = target.sessionId,
            request = target.request,
            decision = decision,
            payload = payload,
            skipVerification = allow || target.connected != null,
            awaitCurrent = {
                when (target.answerer.checkBatch(target)) {
                    BatchCheck.CURRENT -> ready = true
                    BatchCheck.GONE -> gone.add(target.entryId)
                    BatchCheck.SKIP -> Unit
                    BatchCheck.FAILED -> failed[target.entryId] = YuyuStrings.t("Couldn't read the requests")
                }
                ready
            },
            onFailed = { reason ->
                dispatchedId = target.entryId
                failed[target.entryId] = reason
                onItemFailed(target.entryId, reason)
            },
            onAnswered = {
                dispatchedId = target.entryId
                target.onAnswered()
            },
            onSettled = {
                // Only a write can leave the request hidden after a late not_found.
                if (ready && dispatchedId == null && target.answerer.of(target.sessionId).hides(target.request)) {
                    gone.add(target.entryId)
                }
                done.complete(dispatchedId)
            },
        )
        if (started) pending += done
    }
    return BatchPermissionDispatch(
        verified = true,
        dispatchedIds = pending.awaitAll().filterNotNull(),
        failedIds = failed.toMap(),
        goneIds = gone.toSet(),
    )
}

internal fun mcpChangeDecision(decision: String): McpChangeEntry.Decision =
    if (decision == "confirm" || decision == "allow") {
        McpChangeEntry.Decision.CONFIRM
    } else {
        McpChangeEntry.Decision.DECLINE
    }
