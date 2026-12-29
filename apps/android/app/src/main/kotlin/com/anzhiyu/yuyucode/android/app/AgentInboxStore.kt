package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.kit.client.agentInboxAnswer
import com.anzhiyu.yuyucode.kit.client.agentInboxArchive
import com.anzhiyu.yuyucode.kit.client.agentInboxArchiveReports
import com.anzhiyu.yuyucode.kit.client.agentInboxLater
import com.anzhiyu.yuyucode.kit.client.agentInboxList
import com.anzhiyu.yuyucode.kit.client.agentInboxMarkAllRead
import com.anzhiyu.yuyucode.kit.client.agentInboxMarkRead
import com.anzhiyu.yuyucode.kit.client.agentInboxReopen
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxChangedPayload
import com.anzhiyu.yuyucode.kit.model.AgentInboxConstants
import com.anzhiyu.yuyucode.kit.model.AgentInboxDone
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxListStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxArchiveReports
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxEvent
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxList
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxMarkAllRead
import com.anzhiyu.yuyucode.kit.model.defaultAgentInboxAnswerLabel
import com.anzhiyu.yuyucode.kit.model.removeAgentInboxHost

/** Locally captured record of a blocking decision or Bot worktree delivery resolved in this app session. */
data class DoneBlockingRecord(
    val key: String,
    val hostId: String,
    val sessionId: String?,
    val taskId: String?,
    val botId: String?,
    val agentId: String?,
    val projectPath: String?,
    val title: String,
    val answerLabel: String,
    val declined: Boolean,
    val note: String? = null,
    val answeredAtMs: Long,
)

/** Suggestions preview a reply separately from a handwritten note. */
data class InboxReplyDraft(
    val text: String = "",
    val suggestion: String? = null,
    val selectedOptionId: String? = null,
) {
    val reply: String get() = suggestion ?: text
}

/**
 * Multi-host reactive store for non-blocking `agentInbox.*` messages plus ephemeral Overview
 * workbench state (deferred blocking items, locally resolved blocking history, dismissed alerts).
 */
class AgentInboxStore(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) {
    private val _state = MutableStateFlow(AgentInboxStoreState())
    val state: StateFlow<AgentInboxStoreState> = _state.asStateFlow()

    private val _deferredBlocking = MutableStateFlow<Map<String, Long>>(emptyMap())
    val deferredBlocking: StateFlow<Map<String, Long>> = _deferredBlocking.asStateFlow()

    private val _recentDoneBlocking = MutableStateFlow<List<DoneBlockingRecord>>(emptyList())
    val recentDoneBlocking: StateFlow<List<DoneBlockingRecord>> = _recentDoneBlocking.asStateFlow()

    private val _dismissedAlerts = MutableStateFlow<Set<String>>(emptySet())
    val dismissedAlerts: StateFlow<Set<String>> = _dismissedAlerts.asStateFlow()

    // An optimistic answer can close the detail page before the host confirms it.
    private data class DraftKey(val hostId: String, val itemId: String, val blocking: Boolean = false)
    private val drafts = mutableStateMapOf<DraftKey, InboxReplyDraft>()

    internal fun draft(hostId: String, itemId: String, blocking: Boolean = false): InboxReplyDraft =
        drafts[DraftKey(hostId, itemId, blocking)] ?: InboxReplyDraft()

    internal fun editDraft(
        hostId: String,
        itemId: String,
        blocking: Boolean = false,
        change: (InboxReplyDraft) -> InboxReplyDraft,
    ) {
        val key = DraftKey(hostId, itemId, blocking)
        val next = change(drafts[key] ?: InboxReplyDraft())
        if (next == InboxReplyDraft()) drafts.remove(key) else drafts[key] = next
    }

    internal fun consumeBlockingNote(hostId: String, itemId: String, submitted: InboxReplyDraft) {
        val key = DraftKey(hostId, itemId, blocking = true)
        if (drafts[key] === submitted) drafts.remove(key)
    }

    /** Loads all open + done non-blocking inbox items from [host] (gracefully empty on legacy hosts). */
    suspend fun load(host: HostModel) {
        if (!host.isOnline && host.remote != null) return
        val items = try {
            host.client.agentInboxList(status = AgentInboxListStatus.ALL)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            return
        }
        _state.update { cur -> applyAgentInboxList(cur, host.id, items) }
    }

    /** Refreshes non-blocking inbox items across every online host in [hosts]. */
    suspend fun loadAll(hosts: List<HostModel>) = coroutineScope {
        hosts.filter { it.isOnline || it.remote == null }
            .map { host -> async { load(host) } }
            .awaitAll()
    }

    /** Triggers a background load for [host]. */
    fun scheduleLoad(host: HostModel) {
        scope.launch { load(host) }
    }

    /** Applies one live `agentInbox.changed` event emitted by [hostId]. */
    fun receive(hostId: String, payload: AgentInboxChangedPayload) {
        _state.update { cur -> applyAgentInboxEvent(cur, hostId, payload) }
    }

    /** Drops cached inbox items and ephemeral state belonging to a removed host. */
    fun removeHost(hostId: String) {
        drafts.keys.filter { it.hostId == hostId }.forEach { drafts.remove(it) }
        _state.update { cur -> removeAgentInboxHost(cur, hostId) }
        _recentDoneBlocking.update { list -> list.filterNot { it.hostId == hostId } }
    }

    /** Answers a non-blocking inbox item with optimistic state transition and rollback on failure. */
    suspend fun answer(
        host: HostModel,
        itemId: String,
        answer: AgentInboxAnswer,
        label: String? = null,
    ): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        val at = nowMs().toDouble()
        if (prev != null) {
            val optimistic = prev.copy(
                status = AgentInboxStatus.DONE,
                unread = false,
                laterAt = null,
                updatedAt = at,
                done = AgentInboxDone(
                    answer = answer,
                    at = at,
                    label = label?.trim()?.takeIf { it.isNotEmpty() }
                        ?: defaultAgentInboxAnswerLabel(prev, answer),
                    artifacts = prev.artifacts?.takeIf { it.isNotEmpty() },
                ),
            )
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = optimistic)) }
        }
        return try {
            val updated = host.client.agentInboxAnswer(itemId, answer, label)
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = updated)) }
            Result.success(updated)
        } catch (e: CancellationException) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            throw e
        } catch (t: Throwable) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            Result.failure(t)
        }
    }

    /** Marks a single item read/unread with optimistic update and rollback on failure. */
    fun markRead(host: HostModel, itemId: String, unread: Boolean = false) {
        val prev = _state.value.itemFor(host.id, itemId) ?: return
        if (prev.unread == unread) return
        _state.update { cur ->
            applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev.copy(unread = unread)))
        }
        scope.launch {
            try {
                val updated = host.client.agentInboxMarkRead(itemId, unread)
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = updated)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
        }
    }

    /** Marks all unread inbox items across [hosts] (or scoped to [hostFilter]) as read. */
    suspend fun markAllRead(hosts: List<HostModel>, hostFilter: String? = null) {
        val result = applyAgentInboxMarkAllRead(_state.value, hostFilter = hostFilter)
        if (result.affectedHosts.isEmpty()) return
        _state.value = result.state
        val hostsById = hosts.associateBy { it.id }
        val failedHosts = mutableListOf<HostModel>()
        coroutineScope {
            result.affectedHosts.mapNotNull { hid -> hostsById[hid] }.map { host ->
                async {
                    try {
                        host.client.agentInboxMarkAllRead()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        synchronized(failedHosts) { failedHosts.add(host) }
                    }
                }
            }.awaitAll()
        }
        if (failedHosts.isNotEmpty()) {
            loadAll(failedHosts)
        }
    }

    /** Defers an open inbox item (`agentInbox.later`) with optimistic state update. */
    suspend fun later(
        host: HostModel,
        itemId: String,
        untilMs: Long? = null,
    ): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        val now = nowMs()
        val targetUntil = (untilMs ?: (now + AgentInboxConstants.DEFAULT_LATER_MS)).toDouble()
        if (prev != null) {
            val optimistic = prev.copy(
                unread = false,
                laterAt = targetUntil,
                updatedAt = now.toDouble(),
            )
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = optimistic)) }
        }
        return try {
            val updated = host.client.agentInboxLater(itemId, untilMs)
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = updated)) }
            Result.success(updated)
        } catch (e: CancellationException) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            throw e
        } catch (t: Throwable) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            Result.failure(t)
        }
    }

    /** Reopens a resolved inbox item back to open status (`agentInbox.reopen`). */
    suspend fun reopen(host: HostModel, itemId: String): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        if (prev != null) {
            val optimistic = prev.copy(
                status = AgentInboxStatus.OPEN,
                done = null,
                laterAt = null,
                updatedAt = nowMs().toDouble(),
            )
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = optimistic)) }
        }
        return try {
            val updated = host.client.agentInboxReopen(itemId)
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = updated)) }
            Result.success(updated)
        } catch (e: CancellationException) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            throw e
        } catch (t: Throwable) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            Result.failure(t)
        }
    }

    /** Silently archives a single open inbox item (`agentInbox.archive`). */
    suspend fun archive(host: HostModel, itemId: String): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        val at = nowMs().toDouble()
        if (prev != null) {
            val optimistic = prev.copy(
                status = AgentInboxStatus.DONE,
                unread = false,
                laterAt = null,
                updatedAt = at,
                done = AgentInboxDone(
                    answer = AgentInboxAnswer.Archive,
                    at = at,
                    label = "Archived",
                    outcome = "Archived",
                    artifacts = prev.artifacts?.takeIf { it.isNotEmpty() },
                ),
            )
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = optimistic)) }
        }
        return try {
            val updated = host.client.agentInboxArchive(itemId)
            _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = updated)) }
            Result.success(updated)
        } catch (e: CancellationException) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            throw e
        } catch (t: Throwable) {
            if (prev != null) {
                _state.update { cur -> applyAgentInboxEvent(cur, host.id, AgentInboxChangedPayload(item = prev)) }
            }
            Result.failure(t)
        }
    }

    /** Bulk-archives open report notices across [hosts] (or scoped to [hostFilter]). */
    suspend fun archiveReports(
        hosts: List<HostModel>,
        hostFilter: String? = null,
        autoGeneratedOnly: Boolean = false,
    ): Int {
        val optimistic = applyAgentInboxArchiveReports(
            state = _state.value,
            autoGeneratedOnly = autoGeneratedOnly,
            hostFilter = hostFilter,
            atMs = nowMs(),
        )
        if (optimistic.affectedHosts.isEmpty()) return 0
        _state.value = optimistic.state
        val hostsById = hosts.associateBy { it.id }
        var total = 0
        val failedHosts = mutableListOf<HostModel>()
        coroutineScope {
            optimistic.affectedHosts.mapNotNull { hid -> hostsById[hid] }.map { host ->
                async {
                    try {
                        val archived = host.client.agentInboxArchiveReports(autoGeneratedOnly)
                        synchronized(failedHosts) { total += archived }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Throwable) {
                        synchronized(failedHosts) { failedHosts.add(host) }
                    }
                }
            }.awaitAll()
        }
        if (failedHosts.isNotEmpty()) {
            loadAll(failedHosts)
        }
        return if (total > 0) total else optimistic.count
    }

    /** Moves a blocking request key to the bottom of the blocking tier for this session. */
    fun deferBlocking(key: String) {
        _deferredBlocking.update { cur -> cur + (key to nowMs()) }
    }

    /** Records a resolved blocking request or Bot worktree delivery for View 3 (`Resolved`). */
    fun recordDoneBlocking(record: DoneBlockingRecord) {
        _recentDoneBlocking.update { cur ->
            (listOf(record) + cur.filterNot { it.key == record.key }).take(MAX_DONE_BLOCKING_RECORDS)
        }
    }

    /** Dismisses an alert strip entry for the current session. */
    fun dismissAlert(alertId: String) {
        _dismissedAlerts.update { cur ->
            if (alertId in cur) cur else (cur + alertId).toList().takeLast(30).toSet()
        }
    }

    private companion object {
        const val MAX_DONE_BLOCKING_RECORDS = 50
    }
}

/** Matches the blocking item built from a session's waiting request in Overview. */
internal fun blockingRequestDraftKey(hostId: String, sessionId: String, answerKey: String): String =
    "blocking:$hostId/$sessionId::req::$answerKey"
