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
import com.anzhiyu.yuyucode.kit.client.agentInboxListResponse
import com.anzhiyu.yuyucode.kit.client.agentInboxMute
import com.anzhiyu.yuyucode.kit.client.agentInboxRemoveSender
import com.anzhiyu.yuyucode.kit.client.agentInboxRestoreSender
import com.anzhiyu.yuyucode.kit.client.agentInboxMarkAllRead
import com.anzhiyu.yuyucode.kit.client.agentInboxMarkRead
import com.anzhiyu.yuyucode.kit.client.agentInboxReopen
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxChangedPayload
import com.anzhiyu.yuyucode.kit.model.AgentInboxConstants
import com.anzhiyu.yuyucode.kit.model.AgentInboxDone
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxListStatus
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.InboxArchiveState
import com.anzhiyu.yuyucode.kit.model.LegacyUnarchiveFallback
import com.anzhiyu.yuyucode.kit.model.UserContent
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
    val draftKey: String? = null,
)

/** Suggestions preview a reply separately from a handwritten note. */
data class InboxReplyDraft(
    val text: String = "",
    val suggestion: String? = null,
    val selectedOptionId: String? = null,
    /** A note first typed in Overview has no explicit choice of editor mode yet. */
    val editingNote: Boolean? = null,
) {
    val reply: String get() = suggestion ?: text

    companion object {
        fun reconcileAfterFailedSend(currentText: String, sentText: String, sameTarget: Boolean): String =
            if (sameTarget && currentText.isBlank()) sentText else currentText
    }
}

internal fun AgentInboxItem.matchesInboxReview(reviewed: AgentInboxItem): Boolean =
    copy(unread = reviewed.unread, updatedAt = reviewed.updatedAt) == reviewed

/** Use the very same visibility rules on the tab, in the list and when opening old links. */
internal fun AgentInboxStoreState.visibleInboxThreads(
    states: Map<String, HostUiState>,
    hostFilter: String? = null,
): List<InboxSenderThread> = senderThreads { scoped ->
    scoped.hostId in states && (hostFilter == null || hostFilter == scoped.hostId) &&
        InboxArchiveState.isVisibleInInbox(
            scoped,
            { hostId, id -> states[hostId]?.isSessionArchived(id) == true },
            { hostId, id -> states[hostId]?.tasks?.any { it.id == id && it.archivedAt != null } == true },
            { hostId, id -> states[hostId]?.session(id)?.task?.taskId },
        )
}

private suspend fun <T> HostModel.withInboxRestore(item: AgentInboxItem, action: suspend (Boolean) -> T): T {
    val session = item.sessionId
    val archived = state.value.isSessionArchived(session) ||
        InboxArchiveState.isSessionArchived(state.value.session(session), item)
    return try {
        action(archived)
    } catch (error: Throwable) {
        if (!archived || !LegacyUnarchiveFallback.shouldFallback(error)) throw error
        client.unarchive(session)
        action(false)
    }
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
    private val replies = mutableStateMapOf<DraftKey, List<String>>()
    private val replying = mutableStateMapOf<DraftKey, Boolean>()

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
            host.client.agentInboxListResponse(status = AgentInboxListStatus.ALL, finished = true)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            return
        }
        _state.update { cur ->
            if (host.scopeJob?.isActive == false || host.isDeviceForgotten) cur
            else applyAgentInboxList(cur, host.id, items.items, items.muted)
        }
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
        payload.removedId?.let { drafts.remove(DraftKey(hostId, it)) }
        _state.update { cur -> applyAgentInboxEvent(cur, hostId, payload) }
    }

    /** Drops cached inbox items and ephemeral state belonging to a removed host. */
    fun removeHost(hostId: String) {
        drafts.keys.filter { it.hostId == hostId }.forEach { drafts.remove(it) }
        replies.keys.filter { it.hostId == hostId }.forEach { replies.remove(it) }
        replying.keys.filter { it.hostId == hostId }.forEach { replying.remove(it) }
        _state.update { cur -> removeAgentInboxHost(cur, hostId) }
        _recentDoneBlocking.update { list -> list.filterNot { it.hostId == hostId } }
    }

    /** Settle only the optimistic change owned by this call. A live event can arrive first. */
    private fun replaceIfCurrent(hostId: String, expected: AgentInboxItem?, next: AgentInboxItem?) {
        if (expected == null || next == null || expected.id != next.id) return
        _state.update { cur ->
            if (cur.itemFor(hostId, expected.id) !== expected) cur
            else applyAgentInboxEvent(cur, hostId, AgentInboxChangedPayload(item = next))
        }
    }

    /** Answers a non-blocking inbox item with optimistic state transition and rollback on failure. */
    suspend fun answer(
        host: HostModel,
        itemId: String,
        answer: AgentInboxAnswer,
        label: String? = null,
        reviewed: AgentInboxItem? = null,
        snapshot: InboxReplyDraft = draft(host.id, itemId),
    ): Result<AgentInboxItem> {
        fun changed() = IllegalStateException(YuyuStrings.t("This request changed. Review it and confirm again."))
        val prev = _state.value.itemFor(host.id, itemId)
        if (prev?.status != AgentInboxStatus.OPEN || (reviewed != null && !prev.matchesInboxReview(reviewed))) {
            return Result.failure(changed())
        }
        val at = nowMs().toDouble()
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
        replaceIfCurrent(host.id, prev, optimistic)
        if (_state.value.itemFor(host.id, itemId) !== optimistic) return Result.failure(changed())
        return try {
            val updated = host.withInboxRestore(prev) {
                host.client.agentInboxAnswer(itemId, answer, label)
            }
            if (updated.id != itemId || updated.status != AgentInboxStatus.DONE) throw changed()
            replaceIfCurrent(host.id, optimistic, updated)
            if (_state.value.itemFor(host.id, itemId) != updated) return Result.failure(changed())
            // Reference identity distinguishes identical text entered again after submission.
            if (updated.done?.answer == answer && drafts[DraftKey(host.id, itemId)] === snapshot) {
                val sent = (answer as? AgentInboxAnswer.Response)?.text
                val keep = snapshot.suggestion != null || sent.isNullOrBlank() || sent != snapshot.text.trim()
                editDraft(host.id, itemId) { InboxReplyDraft(text = if (keep) snapshot.text else "") }
            }
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host.id, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        }
    }

    internal fun localReplies(hostId: String, itemId: String): List<String> =
        replies[DraftKey(hostId, itemId)].orEmpty()

    internal fun isReplying(hostId: String, itemId: String): Boolean = replying[DraftKey(hostId, itemId)] == true

    /** Closed messages accept follow-ups through the session, keyed by the actual item and text. */
    internal suspend fun sendFollowUp(host: HostModel, item: AgentInboxItem, submitted: InboxReplyDraft): Result<Unit> {
        val key = DraftKey(host.id, item.id)
        val text = submitted.reply.trim()
        if (text.isEmpty() || item.sessionId.isBlank() || isReplying(host.id, item.id) ||
            item.status != AgentInboxStatus.DONE || _state.value.itemFor(host.id, item.id)?.matchesInboxReview(item) != true
        ) {
            return Result.failure(IllegalStateException(YuyuStrings.t("This request changed. Review it and confirm again.")))
        }
        replying[key] = true
        fun arrived() {
            if (host.isDeviceForgotten || host.scopeJob?.isActive == false) return
            replies[key] = (replies[key].orEmpty() + text).takeLast(40)
            if (drafts[key] === submitted && submitted.suggestion == null) drafts.remove(key)
        }
        return try {
            host.sendOnce.send(
                place = "inbox:" + item.id,
                to = item.sessionId,
                sent = listOf(text),
                arrived = { arrived() },
            ) { requestId ->
                host.withInboxRestore(item) { restore ->
                    host.client.queue(item.sessionId, listOf(UserContent.Text(text)), requestId = requestId, unarchive = restore)
                }
            }
            arrived()
            Result.success(Unit)
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            val current = drafts[key]
            if (current != null && submitted.suggestion == null) {
                val keep = InboxReplyDraft.reconcileAfterFailedSend(current.text, submitted.text, current === submitted)
                if (keep != current.text) drafts[key] = current.copy(text = keep)
            }
            Result.failure(error)
        } finally {
            replying.remove(key)
        }
    }

    internal fun markSenderRead(host: HostModel, thread: InboxSenderThread, unread: Boolean = false) {
        if (host.id != thread.hostId) return
        for (item in thread.allItems) if (item.unread != unread) markRead(host, item.id, unread)
    }

    internal suspend fun setMuted(host: HostModel, thread: InboxSenderThread): Result<Unit> =
        withSender(host, thread) {
            val muted = host.client.agentInboxMute(thread.sender, !thread.isMuted)
            if (!host.isDeviceForgotten) receive(host.id, AgentInboxChangedPayload(muted = muted))
        }

    internal suspend fun removeSender(host: HostModel, thread: InboxSenderThread): Result<Unit> =
        withSender(host, thread) {
            val receipt = host.client.agentInboxRemoveSender(thread.sender)
            for (id in receipt.removedIds) {
                _state.update { current -> applyAgentInboxEvent(current, host.id, AgentInboxChangedPayload(removedId = id)) }
            }
        }

    internal suspend fun restoreSender(host: HostModel, thread: InboxSenderThread): Result<Unit> =
        withSender(host, thread) {
            val restored = host.client.agentInboxRestoreSender(thread.sender)
            if (restored.isEmpty()) load(host)
            else if (!host.isDeviceForgotten) {
                for (item in restored) receive(host.id, AgentInboxChangedPayload(item = item))
            }
        }

    private suspend fun withSender(host: HostModel, thread: InboxSenderThread, action: suspend () -> Unit): Result<Unit> =
        try {
            check(thread.supportsSenderActions && host.id == thread.hostId && !host.isDeviceForgotten)
            action()
            Result.success(Unit)
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            Result.failure(error)
        }

    /** Marks a single item read/unread with optimistic update and rollback on failure. */
    fun markRead(host: HostModel, itemId: String, unread: Boolean = false) {
        val prev = _state.value.itemFor(host.id, itemId) ?: return
        if (prev.unread == unread) return
        val optimistic = prev.copy(unread = unread)
        replaceIfCurrent(host.id, prev, optimistic)
        scope.launch {
            try {
                val updated = host.client.agentInboxMarkRead(itemId, unread)
                replaceIfCurrent(host.id, optimistic, updated)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                replaceIfCurrent(host.id, optimistic, prev)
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
        reviewed: AgentInboxItem? = null,
    ): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        if (reviewed != null && prev?.matchesInboxReview(reviewed) != true) return changedReview()
        val now = nowMs()
        val targetUntil = (untilMs ?: (now + AgentInboxConstants.DEFAULT_LATER_MS)).toDouble()
        val optimistic = prev?.copy(
            unread = false,
            laterAt = targetUntil,
            updatedAt = now.toDouble(),
        )
        replaceIfCurrent(host.id, prev, optimistic)
        return try {
            val updated = host.client.agentInboxLater(itemId, untilMs)
            replaceIfCurrent(host.id, optimistic, updated)
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host.id, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        }
    }

    /** Reopens a resolved inbox item back to open status (`agentInbox.reopen`). */
    suspend fun reopen(host: HostModel, itemId: String): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        val optimistic = prev?.copy(
            status = AgentInboxStatus.OPEN,
            done = null,
            laterAt = null,
            updatedAt = nowMs().toDouble(),
        )
        replaceIfCurrent(host.id, prev, optimistic)
        return try {
            val updated = host.client.agentInboxReopen(itemId)
            replaceIfCurrent(host.id, optimistic, updated)
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host.id, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        }
    }

    private fun changedReview(): Result<AgentInboxItem> =
        Result.failure(IllegalStateException(YuyuStrings.t("This request changed. Review it and confirm again.")))

    /** Silently archives a single open inbox item (`agentInbox.archive`). */
    suspend fun archive(host: HostModel, itemId: String, reviewed: AgentInboxItem? = null): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        if (reviewed != null && prev?.matchesInboxReview(reviewed) != true) return changedReview()
        val at = nowMs().toDouble()
        val optimistic = prev?.copy(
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
        replaceIfCurrent(host.id, prev, optimistic)
        return try {
            val updated = host.client.agentInboxArchive(itemId)
            replaceIfCurrent(host.id, optimistic, updated)
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host.id, optimistic, prev)
            if (t is CancellationException) throw t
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
