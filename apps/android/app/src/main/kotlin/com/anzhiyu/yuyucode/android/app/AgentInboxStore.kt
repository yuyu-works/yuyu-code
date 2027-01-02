package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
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
import com.anzhiyu.yuyucode.kit.client.agentInboxLater
import com.anzhiyu.yuyucode.kit.client.agentInboxListResponse
import com.anzhiyu.yuyucode.kit.client.agentInboxMute
import com.anzhiyu.yuyucode.kit.client.agentInboxRemoveSender
import com.anzhiyu.yuyucode.kit.client.agentInboxRestoreSender
import com.anzhiyu.yuyucode.kit.client.AgentInboxReadReceipt
import com.anzhiyu.yuyucode.kit.client.agentInboxMarkAllReadPlaced
import com.anzhiyu.yuyucode.kit.client.agentInboxMarkRead
import com.anzhiyu.yuyucode.kit.client.agentInboxReopen
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxChangedPayload
import com.anzhiyu.yuyucode.kit.model.AgentInboxConstants
import com.anzhiyu.yuyucode.kit.model.AgentInboxDone
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxListStatus
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.InboxArchiveState
import com.anzhiyu.yuyucode.kit.model.LegacyUnarchiveFallback
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxEvent
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxList
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxMarkAllRead
import com.anzhiyu.yuyucode.kit.model.defaultAgentInboxAnswerLabel
import com.anzhiyu.yuyucode.kit.model.removeAgentInboxHost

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

private fun HostModel.ownsInbox(epoch: Long): Boolean = scopeJob?.isActive != false && !isDeviceForgotten &&
    state.value.connectionEpoch == epoch && app?.let { it.hostById(id) === this } != false

/** Use the very same visibility rules on the tab, in the list and when opening old links. */
internal fun AgentInboxStoreState.visibleInboxThreads(
    states: Map<String, HostUiState>,
    hostFilter: String? = null,
): List<InboxSenderThread> {
    if (byKey.isEmpty()) return emptyList()
    val tasksByHost = states.mapValues { it.value.tasks }
    return senderThreads { scoped ->
        scoped.hostId in states && (hostFilter == null || hostFilter == scoped.hostId) &&
            InboxArchiveState.isVisibleInInbox(
                scoped = scoped,
                isSessionArchived = { hostId, id -> states[hostId]?.isSessionArchived(id) == true },
                isTaskArchived = { hostId, id -> states[hostId]?.tasks?.any { it.id == id && it.archivedAt != null } == true },
                taskIdForSession = { hostId, id -> states[hostId]?.session(id)?.task?.taskId },
                taskRefForSession = { hostId, sessionId, explicitTask ->
                    InboxArchiveState.resolveTaskRef(tasksByHost, hostId, sessionId, explicitTask)
                },
            )
    }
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

/** Inbox messages, per-request drafts and deferred approvals across computers. */
class AgentInboxStore(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) {
    private val _state = MutableStateFlow(AgentInboxStoreState())
    val state: StateFlow<AgentInboxStoreState> = _state.asStateFlow()

    private val _deferredBlocking = MutableStateFlow<Map<String, Long>>(emptyMap())
    val deferredBlocking: StateFlow<Map<String, Long>> = _deferredBlocking.asStateFlow()

    // An optimistic answer can close the detail page before the host confirms it.
    private data class DraftKey(val hostId: String, val itemId: String, val blocking: Boolean = false)
    private val drafts = mutableStateMapOf<DraftKey, InboxReplyDraft>()
    private data class SentReply(val requestId: String, val text: String)
    private val replies = mutableStateMapOf<DraftKey, List<SentReply>>()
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

    // Lists have no sequence number. Remember only the ids changed while the newest
    // list was in flight, including removals of items not yet present in the cache.
    private class ListRead {
        val changed = mutableSetOf<String>()
        var allRead = false
        var mutedChanged = false

        fun record(payload: AgentInboxChangedPayload) {
            payload.removedId?.let(changed::add)
            payload.item?.let { changed.add(it.id) }
            if (payload.allRead == true) allRead = true
            if (payload.muted != null) mutedChanged = true
        }
    }
    private val reads = mutableMapOf<String, ListRead>()
    private val senderReads = mutableMapOf<ListRead, String>()
    private class PendingWrite(val host: HostModel, val item: AgentInboxItem) {
        val epoch = host.state.value.onlineEpoch
        var coveredRead: CompletableDeferred<Boolean>? = null
    }
    private val pending = mutableMapOf<DraftKey, PendingWrite>()

    private class PossibleEcho(val order: Long, val state: AgentInboxStoreState, val list: ListRead?)
    private class AllRead(val host: HostModel, val epoch: Long) {
        val active = mutableStateOf<ListRead?>(null)
        var through = 0L
        var early: PossibleEcho? = null
    }
    private val allReads = mutableStateMapOf<String, AllRead>()

    /** A list fills in untouched rows. Events and optimistic writes own the rest. */
    suspend fun load(host: HostModel) {
        val epoch = host.state.value.onlineEpoch ?: return
        fun current() = host.isOnline && host.ownsInbox(epoch)
        val read = ListRead()
        synchronized(this) {
            if (!current()) return
            reads[host.id] = read
        }
        try {
            val response = try {
                host.client.agentInboxListResponse(status = AgentInboxListStatus.ALL, finished = true)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                return
            }
            synchronized(this) {
                if (reads[host.id] !== read || !current()) return
                val state = _state.value
                // A write may have started before this read. Its exact optimistic
                // instance is still needed to accept the receipt or roll it back.
                for ((key, write) in pending) {
                    if (write.host === host && write.epoch == epoch &&
                        state.itemFor(host.id, key.itemId) === write.item
                    ) read.changed += key.itemId
                }
                val items = response.items.filterNot { it.id in read.changed }.map {
                    if (read.allRead && it.unread) it.copy(unread = false) else it
                } + read.changed.mapNotNull { state.itemFor(host.id, it) }
                val muted = if (read.mutedChanged) state.mutedByHost[host.id] else response.muted
                _state.value = applyAgentInboxList(state, host.id, items, muted)
            }
        } finally {
            synchronized(this) {
                if (reads[host.id] === read) reads.remove(host.id)
            }
        }
    }

    /** Refreshes non-blocking inbox items across every online host in [hosts]. */
    suspend fun loadAll(hosts: List<HostModel>) = coroutineScope {
        hosts.filter { it.isOnline }
            .map { host -> async { load(host) } }
            .awaitAll()
    }

    /** Triggers a background load for [host]. */
    fun scheduleLoad(host: HostModel) {
        scope.launch { load(host) }
    }

    /** Applies one live `agentInbox.changed` event emitted by [hostId]. */
    @Synchronized
    fun receive(hostId: String, payload: AgentInboxChangedPayload, order: Long = 0L) {
        // A locally initiated allRead has no item IDs. Never apply it to mail that arrived
        // during the write, or let it turn a concurrent list read into another mark-all.
        val owner = allReads[hostId]
        val event = if (owner != null && owner.consumeEcho(payload.allRead == true, order)) {
            payload.copy(allRead = null)
        } else payload
        reads[hostId]?.record(event)
        for ((changes, id) in senderReads) if (id == hostId) changes.record(event)
        event.removedId?.let { drafts.remove(DraftKey(hostId, it)) }
        _state.value = applyAgentInboxEvent(_state.value, hostId, event)
    }

    private fun AllRead.consumeEcho(allRead: Boolean, order: Long): Boolean {
        if (!host.ownsInbox(epoch)) {
            allReads.remove(host.id)
            return false
        }
        val write = active.value
        val earlier = order > 0 && order <= through
        if (order >= through) through = 0L
        if (write == null && through == 0L) allReads.remove(host.id)
        if (!allRead) return false
        if (earlier) return true
        if (write == null || write.allRead) return false
        early = PossibleEcho(order, _state.value, reads[host.id])
        write.allRead = true
        return true
    }

    /** Drops cached inbox items and ephemeral state belonging to a removed host. */
    @Synchronized
    fun removeHost(hostId: String) {
        reads.remove(hostId)
        allReads.remove(hostId)
        senderReads.values.removeAll { it == hostId }
        pending.keys.removeAll { it.hostId == hostId }
        drafts.keys.filter { it.hostId == hostId }.forEach { drafts.remove(it) }
        replies.keys.filter { it.hostId == hostId }.forEach { replies.remove(it) }
        replying.keys.filter { it.hostId == hostId }.forEach { replying.remove(it) }
        _state.update { cur -> removeAgentInboxHost(cur, hostId) }
    }

    /** Settle only the optimistic change owned by this call. A live event can arrive first. */
    @Synchronized
    private fun replaceIfCurrent(
        host: HostModel,
        expected: AgentInboxItem,
        next: AgentInboxItem,
        beginWrite: Boolean = false,
    ) {
        val key = DraftKey(host.id, expected.id)
        val write = pending[key]
        if (write != null && write.item === expected) {
            pending.remove(key)
            if (write.host !== host || write.epoch != host.state.value.onlineEpoch) return
        }
        if (expected.id != next.id || _state.value.itemFor(host.id, expected.id) !== expected) return
        if (beginWrite) pending[key] = PendingWrite(host, next)
        receive(host.id, AgentInboxChangedPayload(item = next))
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
        val key = DraftKey(host.id, itemId)
        val prev = _state.value.itemFor(host.id, itemId)
        if (prev?.status != AgentInboxStatus.OPEN || isReplying(host.id, itemId) ||
            (reviewed != null && !prev.matchesInboxReview(reviewed))
        ) {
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
        replaceIfCurrent(host, prev, optimistic, beginWrite = true)
        if (_state.value.itemFor(host.id, itemId) !== optimistic) return Result.failure(changed())
        // The optimistic done page must not offer the submitted note as a new follow-up.
        replying[key] = true
        return try {
            val updated = host.withInboxRestore(prev) {
                host.client.agentInboxAnswer(itemId, answer, label)
            }
            if (updated.id != itemId || updated.status != AgentInboxStatus.DONE) throw changed()
            replaceIfCurrent(host, optimistic, updated)
            if (_state.value.itemFor(host.id, itemId)?.matchesInboxReview(updated) != true ||
                (updated.done?.answer != null && updated.done?.answer != answer)
            ) return Result.failure(changed())
            // Reference identity distinguishes identical text entered again after submission.
            if (updated.done?.answer == answer && drafts[DraftKey(host.id, itemId)] === snapshot) {
                val sent = (answer as? AgentInboxAnswer.Response)?.text
                val keep = snapshot.suggestion != null || sent.isNullOrBlank() || sent != snapshot.text.trim()
                editDraft(host.id, itemId) { InboxReplyDraft(text = if (keep) snapshot.text else "") }
            }
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        } finally {
            replying.remove(key)
        }
    }

    internal fun localReplies(hostId: String, itemId: String): List<String> =
        replies[DraftKey(hostId, itemId)].orEmpty().map { it.text }

    internal fun isReplying(hostId: String, itemId: String): Boolean = replying[DraftKey(hostId, itemId)] == true

    /** Closed messages accept follow-ups through the session, keyed by the actual item and text. */
    internal suspend fun sendFollowUp(host: HostModel, item: AgentInboxItem, submitted: InboxReplyDraft): Result<Unit> {
        val key = DraftKey(host.id, item.id)
        val text = submitted.reply.trim()
        if (text.isEmpty() || drafts[key] !== submitted || item.sessionId.isBlank() || isReplying(host.id, item.id) ||
            item.status != AgentInboxStatus.DONE || _state.value.itemFor(host.id, item.id)?.matchesInboxReview(item) != true
        ) {
            return Result.failure(IllegalStateException(YuyuStrings.t("This request changed. Review it and confirm again.")))
        }
        replying[key] = true
        var pendingId: String? = null
        fun arrived() {
            if (host.isDeviceForgotten || host.scopeJob?.isActive == false) return
            val requestId = pendingId ?: return
            val history = replies[key].orEmpty()
            // A delayed receipt and an explicit retry can confirm the same queue item.
            if (history.none { it.requestId == requestId }) {
                replies[key] = (history + SentReply(requestId, text)).takeLast(40)
            }
            if (drafts[key] === submitted) {
                if (submitted.suggestion == null) drafts.remove(key)
                else editDraft(host.id, item.id) { it.copy(suggestion = null) }
            }
        }
        return try {
            host.sendOnce.send(
                place = "inbox:" + item.id,
                to = item.sessionId,
                sent = listOf(text),
                arrived = { arrived() },
            ) { requestId ->
                pendingId = requestId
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

    @Synchronized
    internal fun markVisibleSenderRead(
        host: HostModel,
        thread: InboxSenderThread,
        tracker: InboxDetailReadTracker,
        foreground: Boolean,
    ) {
        val active = foreground && host.isOnline
        // An optimistic read is not proof that the computer accepted it. Let the tracker
        // remember the attempt so rolling it back cannot immediately send the same write.
        if (active && thread.allItems.any { pending[DraftKey(host.id, it.id)]?.item === it }) return
        if (tracker.shouldAutoMarkSenderRead(thread, true, active)) markSenderRead(host, thread)
    }

    internal fun markSenderRead(host: HostModel, thread: InboxSenderThread, unread: Boolean = false) {
        if (host.id != thread.hostId) return
        if (unread) markRead(host, thread.latest.id, unread = true)
        else for (item in thread.allItems) if (item.unread) markRead(host, item.id)
    }

    internal fun canMarkAllRead(host: HostModel, epoch: Long?): Boolean {
        if (epoch == null || !host.isOnline || !host.ownsInbox(epoch)) return false
        val owner = allReads[host.id]
        return owner == null || owner.host !== host || owner.epoch != epoch || owner.active.value == null
    }

    @Synchronized
    internal fun markAllRead(hosts: List<HostModel>) {
        for (host in hosts) {
            val epoch = host.state.value.onlineEpoch ?: continue
            if (!canMarkAllRead(host, epoch)) continue
            val owner = allReads[host.id]?.takeIf { it.host === host && it.epoch == epoch } ?: AllRead(host, epoch)
            val before = _state.value
            val result = applyAgentInboxMarkAllRead(before, host.id)
            if (result.affectedHosts.isEmpty()) continue
            val changes = ListRead()
            owner.active.value = changes
            allReads[host.id] = owner
            senderReads[changes] = host.id
            val ids = before.hostItems(host.id).filter { it.unread }.map { it.id }
            reads[host.id]?.changed?.addAll(ids)
            // Earlier individual reads are already optimistic. A lost individual receipt
            // cannot make those items unread again if this computer-wide write succeeds.
            val covered = CompletableDeferred<Boolean>()
            for (write in pending.values) {
                if (write.host === host && write.epoch == epoch && !write.item.unread) write.coveredRead = covered
            }
            for (id in ids) {
                pending[DraftKey(host.id, id)] = PendingWrite(host, result.state.itemFor(host.id, id)!!)
            }
            _state.value = result.state
            scope.launch {
                var receipt: AgentInboxReadReceipt? = null
                try {
                    if (host.isOnline && host.ownsInbox(epoch) && allReads[host.id] === owner) {
                        receipt = host.client.agentInboxMarkAllReadPlaced()
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    // Only this computer's unchanged, unconfirmed items need rolling back.
                } finally {
                    finishMarkAll(owner, changes, ids, before, result.state, receipt)
                    covered.complete(receipt != null || changes.allRead)
                }
            }
        }
    }

    @Synchronized
    private fun finishMarkAll(
        owner: AllRead, changes: ListRead, ids: List<String>, before: AgentInboxStoreState,
        optimistic: AgentInboxStoreState, receipt: AgentInboxReadReceipt?,
    ) {
        val host = owner.host
        senderReads.remove(changes)
        for (id in ids) {
            val key = DraftKey(host.id, id)
            if (pending[key]?.item === optimistic.itemFor(host.id, id)) pending.remove(key)
        }
        if (allReads[host.id] !== owner) return
        owner.active.value = null
        // Losing connectivity alone still requires rollback. A new connection owns its own list.
        if (!host.ownsInbox(owner.epoch)) {
            allReads.remove(host.id)
            return
        }
        reads[host.id]?.changed?.addAll(ids)
        if (receipt != null && receipt.count > 0 && !changes.allRead) {
            owner.through = maxOf(owner.through, receipt.place ?: 0L)
        }
        if (owner.through == 0L) allReads.remove(host.id)
        val early = owner.early
        owner.early = null
        // A different device's event can be delivered while our reply waits for this coroutine.
        // Only what was present at that event can be read by it.
        if (early != null && receipt != null &&
            (receipt.count == 0 || early.order > (receipt.place ?: Long.MAX_VALUE))
        ) {
            if (reads[host.id] === early.list) early.list?.allRead = true
            val state = _state.value
            _state.value = state.copy(byKey = state.byKey.mapValues { (key, row) ->
                if (row.hostId == host.id && row.item.unread && row.item === early.state.byKey[key]?.item) {
                    row.copy(item = row.item.copy(unread = false))
                } else row
            })
        }
        if (receipt != null || changes.allRead) return
        val state = _state.value
        _state.value = state.copy(byKey = state.byKey.mapValues { (key, row) ->
            if (row.hostId == host.id && row.item.id !in changes.changed && row.item === optimistic.byKey[key]?.item) {
                before.byKey[key] ?: row
            } else row
        })
    }

    internal suspend fun setMuted(host: HostModel, thread: InboxSenderThread): Result<Unit> =
        withSender(host, thread) { changes ->
            val muted = host.client.agentInboxMute(thread.sender, !thread.isMuted)
            changes.applyReceipt(host, AgentInboxChangedPayload(muted = muted))
        }

    internal suspend fun removeSender(
        host: HostModel,
        thread: InboxSenderThread,
    ): Result<Map<String, InboxReplyDraft>> = withSender(host, thread) { changes ->
        // A host removal event can arrive before the RPC returns. Keep the drafts only
        // in the undo callback, and only for messages the host actually removed.
        val saved = thread.allItems.mapNotNull { item ->
            drafts[DraftKey(host.id, item.id)]?.let { item.id to it }
        }.toMap()
        val receipt = host.client.agentInboxRemoveSender(thread.sender)
        for (id in receipt.removedIds) changes.applyReceipt(host, AgentInboxChangedPayload(removedId = id))
        saved.filterKeys { it in receipt.removedIds }
    }

    internal suspend fun restoreSender(
        host: HostModel,
        thread: InboxSenderThread,
        saved: Map<String, InboxReplyDraft>,
    ): Result<Unit> = withSender(host, thread) { changes ->
        val restored = host.client.agentInboxRestoreSender(thread.sender)
        if (restored.isEmpty()) load(host)
        else for (item in restored) changes.applyReceipt(host, AgentInboxChangedPayload(item = item))
        if (host.isDeviceForgotten || synchronized(this) { changes !in senderReads }) return@withSender
        for ((id, draft) in saved) {
            val key = DraftKey(host.id, id)
            if (key !in drafts && _state.value.itemFor(host.id, id)?.effectiveSender == thread.sender) {
                drafts[key] = draft
            }
        }
    }

    // The host publishes sender changes before it replies. Only fill gaps left by the events.
    private fun ListRead.applyReceipt(host: HostModel, payload: AgentInboxChangedPayload) {
        synchronized(this@AgentInboxStore) {
            if (host.isDeviceForgotten || senderReads[this] != host.id) return
            if (payload.muted != null && mutedChanged) return
            if ((payload.item?.id ?: payload.removedId) in changed) return
            receive(host.id, payload)
        }
    }

    private suspend fun <T> withSender(host: HostModel, thread: InboxSenderThread, action: suspend (ListRead) -> T): Result<T> {
        val changes = ListRead()
        return try {
            check(thread.supportsSenderActions && host.id == thread.hostId && !host.isDeviceForgotten)
            synchronized(this) { senderReads[changes] = host.id }
            Result.success(action(changes))
        } catch (error: Throwable) {
            if (error is CancellationException) throw error
            Result.failure(error)
        } finally {
            synchronized(this) { senderReads.remove(changes) }
        }
    }

    /** Marks a single item read/unread with optimistic update and rollback on failure. */
    fun markRead(host: HostModel, itemId: String, unread: Boolean = false) {
        val prev = _state.value.itemFor(host.id, itemId) ?: return
        if (prev.unread == unread) return
        val optimistic = prev.copy(unread = unread)
        replaceIfCurrent(host, prev, optimistic, beginWrite = true)
        scope.launch {
            try {
                val updated = host.client.agentInboxMarkRead(itemId, unread)
                replaceIfCurrent(host, optimistic, updated)
            } catch (e: CancellationException) {
                replaceIfCurrent(host, optimistic, prev)
                throw e
            } catch (_: Throwable) {
                val covered = synchronized(this@AgentInboxStore) {
                    pending[DraftKey(host.id, itemId)]?.takeIf { it.item === optimistic }?.coveredRead
                }
                replaceIfCurrent(host, optimistic, if (covered?.await() == true) optimistic else prev)
            }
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
        if (prev?.status != AgentInboxStatus.OPEN || (reviewed != null && !prev.matchesInboxReview(reviewed))) {
            return changedReview()
        }
        val clock = host.state.value
        val now = clock.hostNow(nowMs())
        val hostUntil = untilMs?.let { clock.hostNow(it).toLong() }
        val targetUntil = hostUntil?.toDouble() ?: (now + AgentInboxConstants.DEFAULT_LATER_MS)
        val optimistic = prev.copy(
            unread = false,
            laterAt = targetUntil,
            updatedAt = now,
        )
        replaceIfCurrent(host, prev, optimistic, beginWrite = true)
        return try {
            val updated = host.client.agentInboxLater(itemId, hostUntil)
            replaceIfCurrent(host, optimistic, updated)
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        }
    }

    /** Reopens a resolved inbox item back to open status (`agentInbox.reopen`). */
    suspend fun reopen(host: HostModel, itemId: String, reviewed: AgentInboxItem? = null): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        if (isReplying(host.id, itemId) || prev?.status != AgentInboxStatus.DONE ||
            (reviewed != null && !prev.matchesInboxReview(reviewed))
        ) {
            return changedReview()
        }
        val optimistic = prev.copy(
            status = AgentInboxStatus.OPEN,
            done = null,
            laterAt = null,
            updatedAt = nowMs().toDouble(),
        )
        replaceIfCurrent(host, prev, optimistic, beginWrite = true)
        return try {
            val updated = host.client.agentInboxReopen(itemId)
            replaceIfCurrent(host, optimistic, updated)
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        }
    }

    private fun changedReview(): Result<AgentInboxItem> =
        Result.failure(IllegalStateException(YuyuStrings.t("This request changed. Review it and confirm again.")))

    /** Silently archives a single open inbox item (`agentInbox.archive`). */
    suspend fun archive(host: HostModel, itemId: String, reviewed: AgentInboxItem? = null): Result<AgentInboxItem> {
        val prev = _state.value.itemFor(host.id, itemId)
        if (prev?.status != AgentInboxStatus.OPEN || (reviewed != null && !prev.matchesInboxReview(reviewed))) {
            return changedReview()
        }
        val at = nowMs().toDouble()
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
        replaceIfCurrent(host, prev, optimistic, beginWrite = true)
        return try {
            val updated = host.client.agentInboxArchive(itemId)
            if (updated.id != itemId) {
                replaceIfCurrent(host, optimistic, prev)
                return changedReview()
            }
            replaceIfCurrent(host, optimistic, updated)
            // Older hosts return the existing decision when someone answered first.
            // Keep that update, but never offer to reopen it as our own archive.
            if (updated.status != AgentInboxStatus.DONE || (updated.done != null && !updated.isArchivedInInbox) ||
                _state.value.itemFor(host.id, itemId)?.matchesInboxReview(updated) != true
            ) return changedReview()
            Result.success(updated)
        } catch (t: Throwable) {
            replaceIfCurrent(host, optimistic, prev)
            if (t is CancellationException) throw t
            Result.failure(t)
        }
    }

    /** Moves a blocking request key to the bottom of the blocking tier for this session. */
    fun deferBlocking(key: String) {
        _deferredBlocking.update { cur -> cur + (key to nowMs()) }
    }
}
