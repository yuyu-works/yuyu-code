package com.anzhiyu.yuyucode.android.ui.swarm

import com.anzhiyu.yuyucode.android.ui.session.McpCall
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.kit.client.sessionSwarmState
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SwarmActivityCount
import com.anzhiyu.yuyucode.kit.model.SwarmBadgeSummary
import com.anzhiyu.yuyucode.kit.model.SwarmPendingApproval
import com.anzhiyu.yuyucode.kit.model.SwarmSnapshot
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.countSwarmActivity
import com.anzhiyu.yuyucode.kit.model.resolveSwarmMemberSessionId
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong

/** One-shot request from the thread-end approval row to pop open a specific waiting approval block. */
data class SwarmApprovalOpenRequest(
    val swarmId: String,
    val sessionId: String,
    val entryId: String? = null,
    val nonce: Long,
)

/**
 * Process-scoped Swarm UI coordinator shared across the session header, thread approval row,
 * Swarm lanes/board panel, and session list member rows.
 */
@Stable
object SwarmUiCoordinator {
    private val openNonce = AtomicLong(0L)

    /** Shared "who am I looking at" focused member id per Swarm (`null` = Everyone). */
    val focusBySwarm = mutableStateMapOf<String, String?>()

    /** One-shot approval popover open request emitted by the thread's `Open` button. */
    var approvalOpenRequest by mutableStateOf<SwarmApprovalOpenRequest?>(null)
        private set

    /** Live loaded snapshots keyed by `"$hostId/$coordinatorSessionId"` for session-list parity. */
    val snapshotCache = mutableStateMapOf<String, SwarmSnapshot>()

    fun focusOf(swarmId: String): String? = focusBySwarm[swarmId]

    fun setFocus(swarmId: String, memberId: String?) {
        if (focusBySwarm[swarmId] != memberId) {
            focusBySwarm[swarmId] = memberId
        }
    }

    fun requestApprovalOpen(swarmId: String, sessionId: String, entryId: String? = null) {
        approvalOpenRequest = SwarmApprovalOpenRequest(
            swarmId = swarmId,
            sessionId = sessionId,
            entryId = entryId,
            nonce = openNonce.incrementAndGet(),
        )
    }

    fun clearApprovalOpen(nonce: Long) {
        if (approvalOpenRequest?.nonce == nonce) {
            approvalOpenRequest = null
        }
    }

    fun cacheKey(hostId: String, coordinatorSessionId: String): String = "$hostId/$coordinatorSessionId"

    fun cachedSnapshot(hostId: String, coordinatorSessionId: String): SwarmSnapshot? =
        snapshotCache[cacheKey(hostId, coordinatorSessionId)]

    fun putSnapshot(hostId: String, coordinatorSessionId: String, snapshot: SwarmSnapshot) {
        snapshotCache[cacheKey(hostId, coordinatorSessionId)] = snapshot
    }

    fun removeSnapshot(hostId: String, coordinatorSessionId: String) {
        snapshotCache.remove(cacheKey(hostId, coordinatorSessionId))
    }
}

/** Resolved live Swarm state, pending approvals, and activity counts for a session. */
@Stable
data class SwarmContextState(
    val sessionId: String,
    val coordinatorSessionId: String?,
    val snapshot: SwarmSnapshot?,
    val badge: SwarmBadgeSummary?,
    val hasSwarm: Boolean,
    val loading: Boolean,
    val approvals: List<SwarmPendingApproval>,
    val memberTurnStartedAt: Map<String, Long>,
) {
    val swarmId: String
        get() = snapshot?.id?.takeIf { it.isNotBlank() } ?: coordinatorSessionId ?: sessionId

    val activity: SwarmActivityCount
        get() = countSwarmActivity(snapshot, approvals, badge)
}

private data class SwarmMemberSessionBinding(
    val memberName: String,
    val sessionId: String,
    val summary: SessionSummary,
)

private fun resolveSwarmCoordinatorId(
    sessionId: String,
    sessionsById: Map<String, SessionSummary>,
    directSwarm: SwarmSnapshot?,
    directCoordId: String?,
    sessionParentId: String?,
): String? {
    if (directSwarm != null || sessionsById[sessionId]?.swarm != null) return sessionId
    if (!directCoordId.isNullOrBlank()) return directCoordId

    val visited = HashSet<String>().apply { add(sessionId) }
    var cursor = sessionsById[sessionId]?.parentId ?: sessionParentId
    repeat(12) {
        val next = cursor ?: return null
        if (!visited.add(next)) return null
        val ancestor = sessionsById[next]
        if (ancestor?.swarm != null) return next
        cursor = ancestor?.parentId
    }
    return null
}

private fun pickAllowOption(options: List<PendingPermission.Option>): PendingPermission.Option? =
    options.firstOrNull { it.kind == PermissionKind.ALLOW_ONCE }
        ?: options.firstOrNull { it.kind == PermissionKind.ALLOW_ALWAYS }

private fun pickRejectOption(options: List<PendingPermission.Option>): PendingPermission.Option? =
    options.firstOrNull { it.kind == PermissionKind.REJECT_ONCE }
        ?: options.firstOrNull { it.kind == PermissionKind.REJECT_ALWAYS }

private fun extractSwarmApproval(
    request: ThreadRequest,
    binding: SwarmMemberSessionBinding,
    askedAtMs: Long?,
    fallbackTitle: String,
): SwarmPendingApproval {
    val requestedAt = askedAtMs
        ?: binding.summary.updatedAt.takeIf { it.isFinite() && it > 0.0 }?.toLong()
        ?: System.currentTimeMillis()
    return when (request) {
        is ThreadRequest.Permission -> {
            val title = McpCall.displayTitle(request.tool.title).trim().ifEmpty { fallbackTitle }
            val rawDetail = request.permission.reason?.trim()?.takeIf { it.isNotEmpty() }
                ?: request.tool.description?.trim()?.takeIf { it.isNotEmpty() }
                ?: if (request.tool.toolKind == ToolEntry.Kind.EXECUTE) {
                    request.tool.rawInput?.trim()?.takeIf { it.isNotEmpty() }
                } else {
                    null
                }
            val ask = rawDetail?.takeIf { it != title }
            val allow = pickAllowOption(request.permission.options)
            val reject = pickRejectOption(request.permission.options)
            SwarmPendingApproval(
                memberName = binding.memberName,
                sessionId = binding.sessionId,
                entryId = request.id,
                requestId = request.permission.requestId,
                title = title,
                ask = ask,
                requestedAt = requestedAt,
                approveOptionId = allow?.id,
                rejectOptionId = reject?.id,
            )
        }
        is ThreadRequest.BotWorkRequest -> {
            val perm = request.entry.permission
            val title = McpCall.displayTitle(request.entry.toolTitle).trim().ifEmpty { fallbackTitle }
            val rawDetail = perm?.reason?.trim()?.takeIf { it.isNotEmpty() }
                ?: request.entry.reason?.trim()?.takeIf { it.isNotEmpty() }
                ?: request.entry.rawInput?.trim()?.takeIf { it.isNotEmpty() }
            val ask = rawDetail?.takeIf { it != title }
            val allow = perm?.options?.let(::pickAllowOption)
            val reject = perm?.options?.let(::pickRejectOption)
            SwarmPendingApproval(
                memberName = binding.memberName,
                sessionId = binding.sessionId,
                entryId = request.id,
                requestId = perm?.requestId,
                title = title,
                ask = ask,
                requestedAt = requestedAt,
                approveOptionId = allow?.id,
                rejectOptionId = reject?.id,
            )
        }
        is ThreadRequest.PlanApproval -> SwarmPendingApproval(
            memberName = binding.memberName,
            sessionId = binding.sessionId,
            entryId = request.id,
            requestId = request.permission.requestId,
            title = McpCall.displayTitle(request.tool.title).trim().ifEmpty { fallbackTitle },
            requestedAt = requestedAt,
        )
        is ThreadRequest.Questions -> SwarmPendingApproval(
            memberName = binding.memberName,
            sessionId = binding.sessionId,
            entryId = request.id,
            requestId = request.permission.requestId,
            title = request.questions.firstOrNull()?.header?.trim()?.takeIf { it.isNotEmpty() }
                ?: McpCall.displayTitle(request.tool.title).trim().ifEmpty { fallbackTitle },
            ask = request.questions.firstOrNull()?.question?.trim()?.takeIf { it.isNotEmpty() },
            requestedAt = requestedAt,
        )
        else -> SwarmPendingApproval(
            memberName = binding.memberName,
            sessionId = binding.sessionId,
            entryId = request.id,
            requestId = null,
            title = fallbackTitle,
            requestedAt = requestedAt,
        )
    }
}

/**
 * Remembers and live-syncs the Swarm context (root coordinator snapshot, pending member approvals,
 * and unified working/needs-you counts) for `(host, sessionId)` whether viewing the Coordinator
 * session or any Worker sub-session.
 */
@Composable
fun rememberSwarmContext(
    app: AppModel,
    host: HostModel,
    sessionId: String,
): SwarmContextState {
    val hostUi by host.state.collectAsState()
    val requestStoreState by app.requests.state.collectAsState()
    val answersBySession by host.answers.state.collectAsState()
    val sessionModel = remember(host.id, sessionId) { host.sessionModel(sessionId) }
    val sessionUi by sessionModel.state.collectAsState()

    val sessionsById = remember(hostUi.sessions) {
        hostUi.sessions.associateBy { it.id }
    }

    var fetchedSnapshot by remember(host.id, sessionId) { mutableStateOf<SwarmSnapshot?>(null) }
    var fetchedCoordinatorId by remember(host.id, sessionId) { mutableStateOf<String?>(null) }
    var loading by remember(host.id, sessionId) { mutableStateOf(true) }

    val threadSwarm = sessionUi.thread?.swarm ?: sessionUi.sessionView?.swarm
    val memberCoordId = sessionUi.sessionView?.subagent?.swarmMember?.coordinatorSessionId

    val coordinatorSessionId = remember(
        sessionId,
        sessionsById,
        threadSwarm,
        memberCoordId,
        fetchedCoordinatorId,
        sessionUi.sessionView?.parentId,
    ) {
        resolveSwarmCoordinatorId(
            sessionId = sessionId,
            sessionsById = sessionsById,
            directSwarm = threadSwarm,
            directCoordId = memberCoordId ?: fetchedCoordinatorId,
            sessionParentId = sessionUi.sessionView?.parentId,
        )
    }

    val cachedCoordSnapshot = coordinatorSessionId?.let { SwarmUiCoordinator.cachedSnapshot(host.id, it) }
    val snapshot = threadSwarm ?: fetchedSnapshot ?: cachedCoordSnapshot
    val badge = coordinatorSessionId?.let { sessionsById[it]?.swarm }
    val hasSwarm = coordinatorSessionId != null && (snapshot != null || badge != null || memberCoordId != null)

    LaunchedEffect(host.id, sessionId, coordinatorSessionId, threadSwarm != null) {
        if (threadSwarm != null) {
            fetchedSnapshot = threadSwarm
            val coord = coordinatorSessionId ?: threadSwarm.coordinatorSessionId ?: sessionId
            fetchedCoordinatorId = coord
            SwarmUiCoordinator.putSnapshot(host.id, coord, threadSwarm)
            loading = false
            return@LaunchedEffect
        }
        loading = true
        runCatching { host.client.sessionSwarmState(sessionId) }
            .onSuccess { state ->
                val previousCoord = fetchedCoordinatorId ?: coordinatorSessionId
                fetchedSnapshot = state.swarm
                fetchedCoordinatorId = state.resolvedCoordinatorSessionId
                val snap = state.swarm
                val coord = state.resolvedCoordinatorSessionId ?: snap?.coordinatorSessionId ?: sessionId
                if (snap != null) {
                    SwarmUiCoordinator.putSnapshot(host.id, coord, snap)
                } else {
                    SwarmUiCoordinator.removeSnapshot(host.id, sessionId)
                    if (previousCoord != null && previousCoord != sessionId) {
                        SwarmUiCoordinator.removeSnapshot(host.id, previousCoord)
                    }
                }
            }
        loading = false
    }

    LaunchedEffect(host.id, sessionId, coordinatorSessionId) {
        val watchId = coordinatorSessionId ?: sessionId
        host.channel.events.collect { raw ->
            if (SwarmSnapshot.isClearedInEvent(raw.payload, watchId) ||
                (watchId != sessionId && SwarmSnapshot.isClearedInEvent(raw.payload, sessionId))
            ) {
                fetchedSnapshot = null
                fetchedCoordinatorId = null
                SwarmUiCoordinator.removeSnapshot(host.id, watchId)
                if (watchId != sessionId) {
                    SwarmUiCoordinator.removeSnapshot(host.id, sessionId)
                }
                return@collect
            }
            val patched = SwarmSnapshot.fromEvent(raw.payload, watchId)
                ?: if (watchId != sessionId) SwarmSnapshot.fromEvent(raw.payload, sessionId) else null
            if (patched != null) {
                fetchedSnapshot = patched
                SwarmUiCoordinator.putSnapshot(host.id, watchId, patched)
            }
        }
    }

    // Bind every active Swarm member to its Kettu SessionSummary.
    val bindings = remember(coordinatorSessionId, snapshot, sessionsById) {
        if (coordinatorSessionId == null) return@remember emptyList()
        val out = mutableListOf<SwarmMemberSessionBinding>()
        val seenSessionIds = HashSet<String>()

        fun addBinding(memberName: String, sid: String) {
            if (!seenSessionIds.add(sid)) return
            val summary = sessionsById[sid] ?: return
            if (summary.archivedAt != null) return
            out.add(SwarmMemberSessionBinding(memberName = memberName, sessionId = sid, summary = summary))
        }

        if (snapshot != null) {
            for (member in snapshot.members) {
                val sid = resolveSwarmMemberSessionId(member, coordinatorSessionId, sessionsById)
                if (sid != null) addBinding(member.name, sid)
            }
        } else {
            addBinding("coordinator", coordinatorSessionId)
            for (summary in sessionsById.values) {
                if (summary.origin != SessionOrigin.SUBAGENT) continue
                if (summary.parentId != coordinatorSessionId) continue
                val rawName = summary.title?.trim()?.trimStart('@')?.takeIf { it.isNotEmpty() } ?: summary.id
                addBinding(rawName, summary.id)
            }
        }
        out
    }

    val waitingBindings = remember(bindings) {
        bindings.filter { it.summary.permissionCount > 0 || it.summary.attention == SessionAttention.PERMISSION }
    }

    // Refresh `sessions.requests` through the app's existing RequestStore for any waiting member session.
    val waitingRefreshKey = remember(waitingBindings) {
        waitingBindings.joinToString("|") { "${it.sessionId}:${it.summary.permissionCount}:${it.summary.updatedAt}" }
    }
    LaunchedEffect(host.id, waitingRefreshKey) {
        if (waitingBindings.isNotEmpty()) {
            app.requests.refreshSessionAsks(
                waitingBindings.map { binding ->
                    Triple(host, binding.sessionId, binding.summary.updatedAt)
                },
            )
        }
    }

    val fallbackTitle = YuyuStrings.t("Approval requested")
    val approvals = remember(waitingBindings, requestStoreState, answersBySession, host.id, fallbackTitle) {
        val out = mutableListOf<SwarmPendingApproval>()
        for (binding in waitingBindings) {
            val sessionAnswers = answersBySession[binding.sessionId] ?: SessionAnswers()
            val hostKey = "${host.id}/${binding.sessionId}"
            val open = requestStoreState.asksByKey[hostKey]
            val waiting = requestStoreState.waitingRequestsFor(host.id, binding.sessionId, sessionAnswers)
            val askedAtMap = open?.askedAt.orEmpty()

            if (waiting.isNotEmpty()) {
                for (req in waiting) {
                    val askedAtMs = (askedAtMap[req.id] ?: askedAtMap[req.answerKey])?.toLong()
                    out.add(extractSwarmApproval(req, binding, askedAtMs, fallbackTitle))
                }
            } else if (!requestStoreState.allAnsweredHere(host.id, binding.sessionId, sessionAnswers)) {
                out.add(
                    SwarmPendingApproval(
                        memberName = binding.memberName,
                        sessionId = binding.sessionId,
                        entryId = "pending",
                        requestId = null,
                        title = fallbackTitle,
                        requestedAt = binding.summary.updatedAt.takeIf { it.isFinite() && it > 0.0 }?.toLong()
                            ?: System.currentTimeMillis(),
                    ),
                )
            }
        }
        out
    }

    val memberTurnStartedAt = remember(bindings) {
        val map = LinkedHashMap<String, Long>()
        for (binding in bindings) {
            val ts = binding.summary.turnStartedAt?.takeIf { it.isFinite() && it > 0.0 }?.toLong()
            if (ts != null) {
                map[binding.memberName.trim().lowercase(Locale.ROOT)] = ts
            }
        }
        map
    }

    return SwarmContextState(
        sessionId = sessionId,
        coordinatorSessionId = coordinatorSessionId,
        snapshot = snapshot,
        badge = badge,
        hasSwarm = hasSwarm,
        loading = loading,
        approvals = approvals,
        memberTurnStartedAt = memberTurnStartedAt,
    )
}

/**
 * Answers a pending Swarm member approval inline via Kettu's existing `host.answers` /
 * `permissions.respond` pipeline (preserving biometric approval verification and optimistic updates).
 * Falls back to opening the member session when the request has no simple allow/reject option.
 */
fun answerSwarmApproval(
    app: AppModel,
    host: HostModel,
    approval: SwarmPendingApproval,
    approve: Boolean,
    onOpenMemberFallback: () -> Unit,
) {
    val optionId = if (approve) approval.approveOptionId else approval.rejectOptionId
    val requestId = approval.requestId
    if (requestId.isNullOrBlank() || optionId.isNullOrBlank()) {
        onOpenMemberFallback()
        return
    }
    host.answers.send(
        sessionId = approval.sessionId,
        requestId = requestId,
        allows = approve,
        call = { client -> client.respondToPermission(approval.sessionId, requestId, optionId) },
        onFailed = { message -> app.showToast(message) },
        onAnswered = {
            app.requests.invalidateSession(host.id, approval.sessionId)
        },
    )
}
