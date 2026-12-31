package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

const val GENUI_STATE_SAVE_DEBOUNCE_MS: Long = 400L
const val GENUI_MAX_TRACKED_CARDS: Int = 64
private const val GENUI_MAX_UNACKED_SAVES: Int = 32

/** Unique in-memory identity for a single GenUI card across views and recompositions. */
data class GenUiCardKey(
    val hostId: String,
    val sessionId: String,
    val entryId: String,
)

/** Outcome of persisting a single GenUI card state snapshot to its host. */
enum class GenUiSaveResult {
    SAVED,
    RETRYABLE_FAILURE,
    TERMINAL_REJECTED,
}

enum class GenUiSyncIssue { READ_FAILED, CONFLICT }

/** Snapshot pushed to UI listeners attached to a [GenUiStateDraftSession]. */
data class GenUiDraftSnapshot(
    val draftState: GenUiState,
    val settled: Boolean,
)

/**
 * Classifies a `genui.saveState` / terminal RPC failure.
 * Permanent host rejections (`not_found`, already answered/gone) stop retries permanently;
 * disconnects, timeouts, and transient errors keep the draft and retry once on reconnect.
 */
fun classifyGenUiSaveFailure(error: Throwable): GenUiSaveResult {
    if (error is HostRpcException) {
        val code = error.code.lowercase()
        val reason = error.reason?.lowercase()
        if (
            code == "not_found" ||
            reason == "not_found" ||
            reason == "already_answered" ||
            reason == "session.waiting.genui.gone" ||
            reason == "session.waiting.genui.answered"
        ) {
            return GenUiSaveResult.TERMINAL_REJECTED
        }
    }
    return GenUiSaveResult.RETRYABLE_FAILURE
}

/** Strips forbidden prototype keys and returns a detached copy of [state]. */
fun sanitizeGenUiState(state: GenUiState): GenUiState {
    if (state.isEmpty()) return emptyMap()
    val out = LinkedHashMap<String, GenUiValue>(state.size)
    for ((key, value) in state) {
        if (key in GENUI_FORBIDDEN_KEYS) continue
        out[key] = value
    }
    return out
}

private fun canonicalValueJson(value: GenUiValue?): String =
    value?.toJsonElement()?.toString() ?: "__absent__"

/** Deterministic key-sorted JSON serialization of [state] for equality and echo matching. */
fun canonicalGenUiStateJson(state: GenUiState): String {
    if (state.isEmpty()) return "{}"
    val keys = state.keys.filter { it !in GENUI_FORBIDDEN_KEYS }.sorted()
    if (keys.isEmpty()) return "{}"
    val sb = StringBuilder()
    sb.append('{')
    for (i in keys.indices) {
        if (i > 0) sb.append(',')
        val key = keys[i]
        val value = state[key] ?: GenUiValue.Null
        sb.append(JsonPrimitive(key).toString())
        sb.append(':')
        sb.append(value.toJsonElement().toString())
    }
    sb.append('}')
    return sb.toString()
}

private fun diffDirtyKeys(prev: GenUiState, next: GenUiState, target: MutableSet<String>) {
    for (key in prev.keys) {
        if (key in GENUI_FORBIDDEN_KEYS) continue
        if (canonicalValueJson(prev[key]) != canonicalValueJson(next[key])) {
            target.add(key)
        }
    }
    for (key in next.keys) {
        if (key in GENUI_FORBIDDEN_KEYS) continue
        if (canonicalValueJson(prev[key]) != canonicalValueJson(next[key])) {
            target.add(key)
        }
    }
}

internal data class UnackedSave(
    val id: Long,
    val state: GenUiState,
    val json: String,
    val generation: Long,
)

private data class SendStep(
    val saveId: Long,
    val state: GenUiState,
    val json: String,
    val generation: Long,
)

/**
 * In-memory per-card GenUI draft store shared across screens for the entire app lifetime.
 *
 * Guarantees:
 * - One live draft per [(hostId, sessionId, entryId)] that survives view navigation and scrolling.
 * - Debounced, strictly serialized saves (at most one in-flight RPC per card), flushed immediately
 *   when the last view detaches or the app enters the background.
 * - FIFO echo absorption so late `saveState` echoes never revert newer local typing.
 * - Field-level merge when the agent patches state while local edits are unsynced.
 * - Single reconnect retry for retryable/offline failures, halted permanently on `not_found` or settlement.
 * - Bounded in-memory LRU capacity ([maxTrackedCards], evicting non-owed detached cards first).
 */
class GenUiStateDraftStore(
    private val scope: CoroutineScope,
    private val isHostOnline: (String) -> Boolean,
    private val saveState: suspend (GenUiCardKey, GenUiState) -> GenUiSaveResult,
    private val debounceMs: Long = GENUI_STATE_SAVE_DEBOUNCE_MS,
    private val maxTrackedCards: Int = GENUI_MAX_TRACKED_CARDS,
    private val delayMs: suspend (Long) -> Unit = { delay(it) },
) {
    // HostModel registers a loader bound to the uninterrupted link on every online transition.
    internal class Connection(val load: suspend (GenUiCardKey) -> GenUiEntry?)

    internal class ReconnectRead(val connection: Connection) {
        val editedKeys = mutableSetOf<String>()
        val merged = CompletableDeferred<Boolean>()
        val failed: Boolean get() = merged.isCompleted // Only failed reads stay on the record.
        var started = false
        var live: Pair<GenUiState, GenUiStatus>? = null
    }

    class TerminalAction internal constructor(
        internal val connection: Connection?,
        internal val submitted: GenUiState?,
    )

    internal class CardRecord(
        val key: GenUiCardKey,
        var draftState: GenUiState,
        var draftJson: String,
        var lastRemoteState: GenUiState,
        var lastRemoteJson: String,
        var status: GenUiStatus,
        var terminalSettled: Boolean,
    ) {
        var localGeneration: Long = 0L
        var epoch: Long = 0L
        var debounceSeq: Long = 0L
        var activeRunId: Long = 0L
        var nextSaveId: Long = 1L

        val dirtyKeys: MutableSet<String> = LinkedHashSet()
        val unackedSaves: ArrayDeque<UnackedSave> = ArrayDeque()

        var pendingSave: GenUiState? = null
        var pendingGeneration: Long = 0L
        var pendingReadyToSend: Boolean = false

        var debounceJob: Job? = null
        var inFlightJob: Job? = null
        var inFlight: Boolean = false
        var owedSave: Boolean = false
        var verified: Connection? = null
        var conflict = false
        var reconnectRead: ReconnectRead? = null
        var preReconnectJson: String? = null
        var awaitingTimeline: Set<String>? = null

        var terminalAction: TerminalAction? = null
        val terminalActionInFlight get() = terminalAction != null
        var keyedAction: TerminalAction? = null
        var interruptedUnsavedByTerminal: Boolean = false

        var attachedCount: Int = 0
        val listeners: MutableList<(GenUiDraftSnapshot) -> Unit> = mutableListOf()
    }

    private val lock = Any()
    private val connections = mutableMapOf<String, Connection>()
    private val cards = LinkedHashMap<GenUiCardKey, CardRecord>()

    /** Opens or reattaches to the shared in-memory draft for [key]. */
    fun open(
        key: GenUiCardKey,
        initialState: GenUiState,
        status: GenUiStatus,
    ): GenUiStateDraftSession {
        val cleanInitial = sanitizeGenUiState(initialState)
        val initialJson = canonicalGenUiStateJson(cleanInitial)
        var reconcile = false
        val record = synchronized(lock) {
            val existing = cards[key]
            if (existing != null) {
                // The single-entry read can arrive before the remounted timeline catches up.
                reconcile = status.isSettled || initialJson != existing.preReconnectJson
                touchRecordLocked(existing)
                existing
            } else {
                val created = CardRecord(
                    key = key,
                    draftState = cleanInitial,
                    draftJson = initialJson,
                    lastRemoteState = cleanInitial,
                    lastRemoteJson = initialJson,
                    status = status,
                    terminalSettled = status.isSettled,
                )
                cards[key] = created
                evictOverflowLocked(protectedKey = key)
                created
            }
        }
        if (reconcile) {
            syncRemote(record, cleanInitial, status)
        }
        return GenUiStateDraftSession(store = this, record = record)
    }

    /** Immediately flushes every card that currently has a debounced save scheduled. */
    fun flushAllScheduled() {
        val toDrain = mutableListOf<CardRecord>()
        synchronized(lock) {
            for (record in cards.values) {
                if (prepareScheduledFlushLocked(record)) {
                    toDrain.add(record)
                }
            }
        }
        toDrain.forEach { launchDrainIfReady(it) }
    }

    /** Invalidate every card, including clean cards that will only be read on first use. */
    fun flushOwedForHost(hostId: String, readEntry: (suspend (GenUiCardKey) -> GenUiEntry?)? = null) {
        val work = synchronized(lock) {
            val connection = readEntry?.let { Connection(it) }
            if (connection != null) connections[hostId] = connection
            val active = cards.values.filter { it.key.hostId == hostId && !it.terminalSettled }
            if (connection != null) {
                for (record in active) {
                    val old = record.reconnectRead
                    record.verified = null
                    record.awaitingTimeline = null
                    if (record.pendingSave != null || record.inFlight || record.interruptedUnsavedByTerminal) {
                        deferSaveLocked(record)
                    }
                    // Track edits now, even when an old operation still owns the write slot.
                    record.reconnectRead = if (record.owedSave || record.terminalActionInFlight) {
                        ReconnectRead(connection)
                    } else {
                        null
                    }
                    old?.merged?.complete(false)
                }
            }
            active.filter { it.owedSave }
        }
        work.forEach(::flushIfOwed)
    }

    private fun deferSaveLocked(record: CardRecord) {
        record.debounceJob?.cancel()
        record.debounceJob = null
        record.debounceSeq++
        record.pendingSave = null
        record.pendingReadyToSend = false
        record.owedSave = true
    }

    private fun verifiedLocked(record: CardRecord) =
        record.verified === connections[record.key.hostId] && isHostOnline(record.key.hostId)

    /** All paths that send a whole card share this read, including a detached timer. */
    private fun readBeforeWrite(record: CardRecord): ReconnectRead? {
        val read = synchronized(lock) {
            val connection = connections[record.key.hostId] ?: return null
            if (record.verified === connection || !canActLocked(record)) return null
            val pending = record.reconnectRead?.takeUnless { it.failed }
                ?: ReconnectRead(connection).also { record.reconnectRead = it }
            if (pending.started || record.inFlight) return pending
            if (record.pendingSave != null) deferSaveLocked(record)
            pending.started = true
            pending
        }
        scope.launch {
            if (synchronized(lock) { cards[record.key] !== record || record.reconnectRead !== read }) return@launch
            val entry = try {
                read.connection.load(record.key)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (entry == null || entry.id != record.key.entryId || entry.status == GenUiStatus.ERROR) return@launch
            syncRemote(record, entry.state, entry.status, read)
        }.invokeOnCompletion {
            // Wake waiters on failure, including cancellation before the coroutine starts.
            val listeners = synchronized(lock) {
                if (record.reconnectRead !== read) return@invokeOnCompletion
                read.merged.complete(false)
                record.listeners.toList()
            }
            val snapshot = GenUiDraftSnapshot(currentDraft(record), settled = false)
            listeners.forEach { it(snapshot) }
        }
        return read
    }

    internal fun syncIssue(record: CardRecord): GenUiSyncIssue? = synchronized(lock) {
        when {
            record.reconnectRead?.failed == true -> GenUiSyncIssue.READ_FAILED
            record.conflict -> GenUiSyncIssue.CONFLICT
            else -> null
        }
    }

    internal fun confirmDraft(record: CardRecord, displayed: GenUiState) {
        val listeners = synchronized(lock) {
            if (cards[record.key] !== record || !record.conflict || record.draftState != displayed) return
            record.conflict = false
            record.listeners.toList()
        }
        listeners.forEach { it(GenUiDraftSnapshot(displayed, settled = false)) }
        flushIfOwed(record)
    }

    /** Discards all in-memory drafts belonging to a deleted session. */
    fun removeSession(hostId: String, sessionId: String) {
        synchronized(lock) {
            val iter = cards.entries.iterator()
            while (iter.hasNext()) {
                val (key, record) = iter.next()
                if (key.hostId == hostId && key.sessionId == sessionId) {
                    cancelJobsLocked(record)
                    iter.remove()
                }
            }
        }
    }

    /** Discards all in-memory drafts belonging to a removed or forgotten host. */
    fun removeHost(hostId: String) {
        synchronized(lock) {
            connections.remove(hostId)
            val iter = cards.entries.iterator()
            while (iter.hasNext()) {
                val (key, record) = iter.next()
                if (key.hostId == hostId) {
                    cancelJobsLocked(record)
                    iter.remove()
                }
            }
        }
    }

    /** Discards all in-memory drafts when switching server instances. */
    fun clearAll() {
        synchronized(lock) {
            connections.clear()
            for (record in cards.values) {
                cancelJobsLocked(record)
            }
            cards.clear()
        }
    }

    /** Stops pending/in-flight saves before a submit or dismiss RPC begins for [key]. */
    fun beginTerminalAction(key: GenUiCardKey) {
        synchronized(lock) {
            val record = cards[key] ?: return
            if (!record.terminalActionInFlight) record.keyedAction = beginTerminalActionLocked(record, null)
        }
    }

    /** Finishes a submit or dismiss RPC for [key], clearing and locking the draft on success. */
    fun endTerminalAction(key: GenUiCardKey, succeeded: Boolean) {
        val (record, action) = synchronized(lock) {
            val record = cards[key] ?: return
            val action = record.keyedAction ?: return
            record.keyedAction = null
            record to action
        }
        endTerminalAction(record, action, succeeded)
    }

    fun currentDraft(key: GenUiCardKey): GenUiState? = synchronized(lock) {
        cards[key]?.draftState
    }

    fun hasPendingOrInFlight(key: GenUiCardKey): Boolean = synchronized(lock) {
        val record = cards[key] ?: return false
        record.pendingSave != null || record.inFlight
    }

    fun hasOwedSave(key: GenUiCardKey): Boolean = synchronized(lock) {
        cards[key]?.owedSave == true
    }

    fun isSettled(key: GenUiCardKey): Boolean = synchronized(lock) {
        val record = cards[key] ?: return false
        record.terminalSettled || record.status.isSettled
    }

    fun trackedCount(): Int = synchronized(lock) { cards.size }

    internal fun currentDraft(record: CardRecord): GenUiState = synchronized(lock) {
        record.draftState
    }

    internal fun isSettled(record: CardRecord): Boolean = synchronized(lock) {
        record.terminalSettled || record.status.isSettled
    }

    internal fun editField(record: CardRecord, fieldKey: String, value: GenUiValue): GenUiState? {
        if (fieldKey in GENUI_FORBIDDEN_KEYS) return null
        val next = synchronized(lock) {
            LinkedHashMap(record.draftState).apply { put(fieldKey, value) }
        }
        return commitLocalEdit(record, next, listOf(fieldKey), forceSave = false)
    }

    internal fun replaceState(record: CardRecord, nextState: GenUiState): GenUiState? {
        return commitLocalEdit(record, sanitizeGenUiState(nextState), null, forceSave = false)
    }

    internal fun resetState(record: CardRecord, initialState: GenUiState): GenUiState? {
        return commitLocalEdit(record, sanitizeGenUiState(initialState), null, forceSave = true)
    }

    internal fun syncSubmittedDraft(record: CardRecord, submittedState: GenUiState) {
        val clean = sanitizeGenUiState(submittedState)
        val cleanJson = canonicalGenUiStateJson(clean)
        val (snapshot, listeners) = synchronized(lock) {
            if (
                cards[record.key] !== record ||
                record.terminalSettled ||
                record.terminalActionInFlight ||
                record.status.isSettled
            ) {
                return
            }
            if (cleanJson == record.draftJson) return
            diffDirtyKeys(record.draftState, clean, record.dirtyKeys)
            record.localGeneration++
            record.draftState = clean
            record.draftJson = cleanJson
            touchRecordLocked(record)
            GenUiDraftSnapshot(draftState = clean, settled = false) to record.listeners.toList()
        }
        if (listeners.isNotEmpty()) {
            listeners.forEach { it(snapshot) }
        }
    }

    private fun commitLocalEdit(
        record: CardRecord,
        cleanNext: GenUiState,
        changedKeys: List<String>?,
        forceSave: Boolean,
    ): GenUiState? {
        val nextJson = canonicalGenUiStateJson(cleanNext)
        var needArmDebounce = false
        var notifySnapshot: GenUiDraftSnapshot? = null
        var listeners: List<(GenUiDraftSnapshot) -> Unit> = emptyList()

        val result = synchronized(lock) {
            if (
                cards[record.key] !== record ||
                (record.terminalActionInFlight && (changedKeys != null || forceSave)) ||
                record.terminalSettled ||
                record.status.isSettled
            ) {
                return@synchronized null
            }

            val draftChanged = nextJson != record.draftJson
            if (!draftChanged && !forceSave) {
                return@synchronized null
            }
            if (
                !draftChanged &&
                nextJson == record.lastRemoteJson &&
                !record.owedSave &&
                record.pendingSave == null &&
                !record.inFlight &&
                record.unackedSaves.isEmpty()
            ) {
                return@synchronized null
            }

            record.reconnectRead?.let { diffDirtyKeys(record.draftState, cleanNext, it.editedKeys) }
            if (changedKeys != null) {
                for (key in changedKeys) {
                    if (key !in GENUI_FORBIDDEN_KEYS) record.dirtyKeys.add(key)
                }
            } else {
                diffDirtyKeys(record.draftState, cleanNext, record.dirtyKeys)
                diffDirtyKeys(record.lastRemoteState, cleanNext, record.dirtyKeys)
            }

            record.localGeneration++
            record.draftState = cleanNext
            record.draftJson = nextJson
            touchRecordLocked(record)

            if (record.terminalActionInFlight || record.conflict) {
                // HTML can keep typing while submit is in flight. Only failure drains these edits.
                deferSaveLocked(record)
            } else if (
                record.reconnectRead == null &&
                record.unackedSaves.isEmpty() &&
                !record.inFlight &&
                !record.owedSave &&
                nextJson == record.lastRemoteJson
            ) {
                record.debounceJob?.cancel()
                record.debounceJob = null
                record.debounceSeq++
                record.pendingSave = null
                record.pendingReadyToSend = false
                record.dirtyKeys.clear()
            } else if (record.reconnectRead == null && isHostOnline(record.key.hostId)) {
                record.pendingSave = cleanNext
                record.pendingGeneration = record.localGeneration
                record.pendingReadyToSend = false
                needArmDebounce = true
            } else {
                deferSaveLocked(record)
                needArmDebounce = record.reconnectRead?.failed == true && isHostOnline(record.key.hostId)
            }

            if (draftChanged) {
                notifySnapshot = GenUiDraftSnapshot(draftState = cleanNext, settled = false)
                listeners = record.listeners.toList()
            }
            cleanNext
        }

        if (needArmDebounce) {
            armDebounce(record)
        }
        val snap = notifySnapshot
        if (snap != null && listeners.isNotEmpty()) {
            listeners.forEach { it(snap) }
        }
        return result
    }

    internal fun syncRemote(
        record: CardRecord,
        remoteState: GenUiState,
        status: GenUiStatus,
        read: ReconnectRead? = null,
    ): GenUiState? {
        val incoming = sanitizeGenUiState(remoteState)
        var needArmDebounce = false
        var notifySnapshot: GenUiDraftSnapshot? = null
        var listeners: List<(GenUiDraftSnapshot) -> Unit> = emptyList()

        val result = synchronized(lock) {
            if (cards[record.key] !== record) return@synchronized null
            val pending = record.reconnectRead
            if (read != null) {
                if (pending !== read || connections[record.key.hostId] !== read.connection ||
                    !isHostOnline(record.key.hostId)
                ) return@synchronized null
                record.reconnectRead = null
                record.verified = read.connection
                // Also clear a previous failure indication when the draft itself did not change.
                notifySnapshot = GenUiDraftSnapshot(record.draftState, settled = false)
                listeners = record.listeners.toList()
            } else if (pending != null && !status.isSettled && !pending.failed) {
                // A timeline patch cannot authorize a write before the entry read succeeds.
                // Track edits until both sources can be reconciled against the same baseline.
                if (pending.live != null || incoming != record.lastRemoteState || status != record.status) {
                    pending.live = incoming to status
                }
                return@synchronized null
            }
            // The first timeline update can trail the entry read and disagree on an edited field.
            val edits = read?.editedKeys ?: record.awaitingTimeline
            record.awaitingTimeline = if (read != null && read.live == null && record.dirtyKeys.isNotEmpty()) {
                read.editedKeys
            } else {
                null
            }
            val live = read?.live?.takeUnless { status.isSettled }
            val cleanRemote = live?.first ?: incoming
            val remoteJson = canonicalGenUiStateJson(cleanRemote)
            if (read == null) {
                record.preReconnectJson = null
            } else if (remoteJson != record.lastRemoteJson) {
                record.preReconnectJson = record.lastRemoteJson
            }
            touchRecordLocked(record)

            if (status.isSettled) {
                val wasSettled = record.terminalSettled
                record.status = status
                lockTerminalLocked(record)
                record.lastRemoteState = cleanRemote
                record.lastRemoteJson = remoteJson
                val draftChanged = remoteJson != record.draftJson
                if (draftChanged) {
                    record.draftState = cleanRemote
                    record.draftJson = remoteJson
                }
                if (draftChanged || !wasSettled) {
                    notifySnapshot = GenUiDraftSnapshot(draftState = record.draftState, settled = true)
                    listeners = record.listeners.toList()
                }
                if (record.attachedCount == 0) {
                    cards.remove(record.key)
                }
                return@synchronized if (draftChanged) record.draftState else null
            }

            // Once settled locally or remotely, ignore late non-settled echoes so the card never reopens.
            if (record.terminalSettled) {
                return@synchronized null
            }

            record.status = live?.second ?: status
            if (remoteJson == record.lastRemoteJson) {
                return@synchronized null
            }

            val prevRemoteState = record.lastRemoteState
            val prevDraftJson = record.draftJson
            record.lastRemoteState = cleanRemote
            record.lastRemoteJson = remoteJson

            // 1. Absorb FIFO echoes of our own earlier saves without clobbering newer edits.
            val echoIndex = record.unackedSaves.indexOfFirst { it.json == remoteJson }
            if (echoIndex >= 0) {
                val matched = record.unackedSaves[echoIndex]
                repeat(echoIndex + 1) { record.unackedSaves.removeFirst() }
                if (
                    matched.generation >= record.localGeneration &&
                    record.pendingSave == null &&
                    !record.inFlight &&
                    !record.owedSave
                ) {
                    record.dirtyKeys.clear()
                }
                return@synchronized null
            }

            // 2. Genuine external agent update.
            val hasUnsyncedLocal =
                record.pendingSave != null ||
                    record.inFlight ||
                    record.owedSave ||
                    (record.dirtyKeys.isNotEmpty() &&
                        (record.terminalActionInFlight || record.unackedSaves.isNotEmpty()))

            if (!hasUnsyncedLocal) {
                record.dirtyKeys.clear()
                record.unackedSaves.clear()
                record.draftState = cleanRemote
                record.draftJson = remoteJson
                if (remoteJson != prevDraftJson) {
                    notifySnapshot = GenUiDraftSnapshot(draftState = cleanRemote, settled = false)
                    listeners = record.listeners.toList()
                    return@synchronized cleanRemote
                }
                return@synchronized null
            }

            // Merge agent patch with active local edits: preserve locally edited keys whose remote
            // value still matches our previous baseline or an unacknowledged local save.
            val merged = LinkedHashMap<String, GenUiValue>(cleanRemote)
            var preservedLocalKey = false
            for (key in record.dirtyKeys.toList()) {
                val remoteValJson = canonicalValueJson(cleanRemote[key])
                val sameAsPrevRemote = remoteValJson == canonicalValueJson(prevRemoteState[key])
                val sameAsOwnSave = record.unackedSaves.any { saved ->
                    canonicalValueJson(saved.state[key]) == remoteValJson
                }
                val editedDuringRead = edits?.contains(key) == true
                val editedDuringSubmit = record.terminalAction?.submitted?.let {
                    canonicalValueJson(it[key]) != canonicalValueJson(record.draftState[key])
                } == true
                val localDiffers = canonicalValueJson(record.draftState[key]) != remoteValJson
                if (localDiffers && !sameAsPrevRemote && !sameAsOwnSave && !editedDuringRead &&
                    (edits != null || (connections.containsKey(record.key.hostId) && !verifiedLocked(record)))
                ) {
                    record.conflict = true
                }
                if (sameAsPrevRemote || sameAsOwnSave || editedDuringRead || editedDuringSubmit || record.conflict) {
                    val localVal = record.draftState[key]
                    if (localVal != null) {
                        merged[key] = localVal
                    } else {
                        merged.remove(key)
                    }
                    if (canonicalValueJson(merged[key]) != remoteValJson) {
                        preservedLocalKey = true
                    } else {
                        record.dirtyKeys.remove(key)
                    }
                } else {
                    record.dirtyKeys.remove(key)
                }
            }

            val mergedJson = canonicalGenUiStateJson(merged)
            record.draftState = merged
            record.draftJson = mergedJson

            val hadConflict = record.conflict
            if (mergedJson == remoteJson) record.conflict = false
            if (record.conflict) {
                deferSaveLocked(record)
            } else if (!preservedLocalKey && record.dirtyKeys.isEmpty() && mergedJson == remoteJson) {
                record.debounceJob?.cancel()
                record.debounceJob = null
                record.debounceSeq++
                record.pendingSave = null
                record.pendingReadyToSend = false
                record.owedSave = false
                if (!record.inFlight) {
                    record.unackedSaves.clear()
                }
            } else if (record.pendingSave != null) {
                record.pendingSave = merged
            } else if (preservedLocalKey && record.unackedSaves.lastOrNull()?.json != mergedJson) {
                // Submit paused the debounce. Only a failed submit should save the merged draft.
                if (record.terminalActionInFlight || record.owedSave || !isHostOnline(record.key.hostId)) {
                    record.owedSave = true
                } else {
                    record.localGeneration++
                    record.pendingSave = merged
                    record.pendingGeneration = record.localGeneration
                    record.pendingReadyToSend = false
                    needArmDebounce = true
                }
            } else if (!record.inFlight && record.dirtyKeys.isEmpty()) {
                if (mergedJson == remoteJson) {
                    record.owedSave = false
                }
                if (!record.owedSave) {
                    record.unackedSaves.clear()
                }
            }

            if (mergedJson != prevDraftJson || hadConflict) {
                notifySnapshot = GenUiDraftSnapshot(draftState = merged, settled = false)
                listeners = record.listeners.toList()
                merged
            } else {
                null
            }
        }

        if (needArmDebounce) {
            armDebounce(record)
        }
        val snap = notifySnapshot
        if (snap != null && listeners.isNotEmpty()) {
            listeners.forEach { it(snap) }
        }
        if (read != null) {
            flushIfOwed(record)
            read.merged.complete(synchronized(lock) { canActLocked(record) && !record.conflict })
        }
        return result
    }

    internal fun flushIfScheduled(record: CardRecord) {
        val shouldDrain = synchronized(lock) {
            if (cards[record.key] !== record) return
            prepareScheduledFlushLocked(record)
        }
        if (shouldDrain) {
            launchDrainIfReady(record)
        }
    }

    private fun canActLocked(record: CardRecord) =
        cards[record.key] === record && !record.terminalSettled && !record.terminalActionInFlight &&
            !record.status.isSettled && record.status != GenUiStatus.ERROR && isHostOnline(record.key.hostId)

    /** A submit carries state itself. Promotion needs the state persisted on the host first. */
    internal suspend fun flushAndAwait(record: CardRecord, forSubmit: Boolean): GenUiState? {
        val connection = synchronized(lock) {
            if (!canActLocked(record) || (record.conflict && verifiedLocked(record))) return null
            connections[record.key.hostId]
        }
        val read = readBeforeWrite(record)
        if (read != null && !read.merged.await()) return null
        val shouldDrain = synchronized(lock) {
            if (!canActLocked(record) || record.conflict || !verifiedLocked(record) ||
                connections[record.key.hostId] !== connection
            ) return null
            when {
                read != null -> false // Its merge already started the owed save. Never retry a failed write here.
                record.pendingSave != null -> {
                    if (forSubmit && !record.pendingReadyToSend && !record.inFlight && !record.owedSave) {
                        return record.draftState
                    }
                    prepareScheduledFlushLocked(record)
                }
                else -> prepareOwedDrainLocked(record)
            }
        }
        if (shouldDrain) launchDrainIfReady(record)
        val inFlightJob = synchronized(lock) { record.inFlightJob }
        inFlightJob?.join()
        return synchronized(lock) {
            record.draftState.takeIf {
                canActLocked(record) && !record.conflict && verifiedLocked(record) &&
                    connections[record.key.hostId] === connection && !record.inFlight &&
                    !record.owedSave && record.pendingSave == null && inFlightJob?.isCancelled != true
            }
        }
    }

    internal fun flushIfOwed(record: CardRecord) {
        if (synchronized(lock) { !record.owedSave || !canActLocked(record) || record.inFlight }) return
        if (readBeforeWrite(record) != null) return
        if (synchronized(lock) { prepareOwedDrainLocked(record) }) launchDrainIfReady(record)
    }

    internal fun beginTerminalAction(record: CardRecord, submitted: GenUiState?): TerminalAction? =
        synchronized(lock) {
            if (cards[record.key] !== record || record.terminalActionInFlight || record.terminalSettled) return null
            if (submitted != null) {
                if (!canActLocked(record) || record.draftState != submitted || !verifiedLocked(record)) return null
                if (record.conflict || record.owedSave || record.inFlight) return null
            }
            beginTerminalActionLocked(record, submitted)
        }

    internal fun endTerminalAction(record: CardRecord, action: TerminalAction, succeeded: Boolean) {
        val (snapshot, listeners) = synchronized(lock) {
            if (cards[record.key] !== record || record.terminalAction !== action) return
            val current = connections[record.key.hostId] === action.connection && isHostOnline(record.key.hostId)
            endTerminalActionLocked(record, current && succeeded)
        }
        if (snapshot != null) listeners.forEach { it(snapshot) }
        if (snapshot == null && readBeforeWrite(record) == null) flushIfOwed(record)
    }

    internal fun attach(record: CardRecord, listener: (GenUiDraftSnapshot) -> Unit) {
        synchronized(lock) {
            if (cards[record.key] !== record) return
            record.attachedCount++
            record.listeners.add(listener)
            touchRecordLocked(record)
        }
    }

    internal fun dispose(record: CardRecord, listener: (GenUiDraftSnapshot) -> Unit) {
        var shouldDrain = false
        synchronized(lock) {
            record.listeners.remove(listener)
            if (record.attachedCount > 0) {
                record.attachedCount--
            }
            if (cards[record.key] !== record) return
            if (record.attachedCount == 0) {
                shouldDrain = prepareScheduledFlushLocked(record)
                if (
                    record.status.isSettled &&
                    !record.inFlight &&
                    record.pendingSave == null &&
                    !record.owedSave
                ) {
                    cancelJobsLocked(record)
                    cards.remove(record.key)
                } else {
                    evictOverflowLocked()
                }
            }
        }
        if (shouldDrain) {
            launchDrainIfReady(record)
        }
    }

    private fun beginTerminalActionLocked(record: CardRecord, submitted: GenUiState?): TerminalAction {
        val hadUnsaved = record.pendingSave != null || record.inFlight || record.owedSave
        record.interruptedUnsavedByTerminal = record.interruptedUnsavedByTerminal || hadUnsaved
        record.epoch++
        record.debounceJob?.cancel()
        record.debounceJob = null
        record.debounceSeq++
        record.pendingSave = null
        record.pendingReadyToSend = false
        val action = TerminalAction(connections[record.key.hostId], submitted)
        record.terminalAction = action
        // A cancelled save can still be finishing. Keep its slot until completion.
        record.inFlightJob?.cancel()
        return action
    }

    private fun endTerminalActionLocked(
        record: CardRecord,
        succeeded: Boolean,
    ): Pair<GenUiDraftSnapshot?, List<(GenUiDraftSnapshot) -> Unit>> {
        val interruptedUnsaved = record.interruptedUnsavedByTerminal
        record.interruptedUnsavedByTerminal = false
        val submitted = record.terminalAction?.submitted
        record.terminalAction = null
        if (succeeded) {
            if (submitted != null) {
                record.draftState = submitted
                record.draftJson = canonicalGenUiStateJson(submitted)
            }
            val wasSettled = record.terminalSettled
            lockTerminalLocked(record)
            val listeners = if (!wasSettled) record.listeners.toList() else emptyList()
            val snapshot = if (!wasSettled) {
                GenUiDraftSnapshot(draftState = record.draftState, settled = true)
            } else {
                null
            }
            if (record.attachedCount == 0 && record.status.isSettled) {
                cards.remove(record.key)
            }
            return snapshot to listeners
        }
        if (!record.terminalSettled && !record.status.isSettled) {
            val unsentDirtyDraft =
                record.dirtyKeys.isNotEmpty() &&
                    record.draftJson != record.lastRemoteJson &&
                    record.unackedSaves.none { it.json == record.draftJson }
            if (interruptedUnsaved || unsentDirtyDraft) {
                record.owedSave = true
            }
        }
        return null to emptyList()
    }

    private fun lockTerminalLocked(record: CardRecord) {
        record.terminalSettled = true
        record.conflict = false
        record.awaitingTimeline = null
        record.terminalAction = null
        record.keyedAction = null
        record.epoch++
        cancelJobsLocked(record)
        record.pendingSave = null
        record.pendingReadyToSend = false
        record.owedSave = false
        record.dirtyKeys.clear()
        record.unackedSaves.clear()
    }

    private fun cancelJobsLocked(record: CardRecord) {
        record.reconnectRead?.merged?.complete(false)
        record.reconnectRead = null
        record.debounceJob?.cancel()
        record.debounceJob = null
        record.debounceSeq++
        record.activeRunId++
        record.inFlightJob?.cancel()
        record.inFlightJob = null
        record.inFlight = false
    }

    private fun prepareScheduledFlushLocked(record: CardRecord): Boolean {
        if (
            record.terminalSettled ||
            record.terminalActionInFlight ||
            record.status.isSettled ||
            record.pendingSave == null
        ) {
            return false
        }
        record.debounceJob?.cancel()
        record.debounceJob = null
        record.debounceSeq++
        if (!isHostOnline(record.key.hostId)) {
            record.pendingSave = null
            record.pendingReadyToSend = false
            record.owedSave = true
            return false
        }
        record.pendingReadyToSend = true
        return !record.inFlight
    }

    private fun prepareOwedDrainLocked(record: CardRecord): Boolean {
        if (!record.owedSave || record.conflict || !canActLocked(record) ||
            !verifiedLocked(record) || record.inFlight
        ) return false
        record.debounceJob?.cancel()
        record.debounceJob = null
        record.debounceSeq++
        record.owedSave = false
        record.pendingSave = record.draftState
        record.pendingGeneration = record.localGeneration
        record.pendingReadyToSend = true
        return true
    }

    private fun armDebounce(record: CardRecord) {
        val (debounceId, startEpoch) = synchronized(lock) {
            if (cards[record.key] !== record) return
            record.debounceJob?.cancel()
            record.debounceJob = null
            val id = ++record.debounceSeq
            id to record.epoch
        }
        val job = scope.launch {
            delayMs(debounceMs)
            var shouldDrain = false
            var retryRead = false
            synchronized(lock) {
                if (
                    cards[record.key] !== record ||
                    record.debounceSeq != debounceId ||
                    record.epoch != startEpoch
                ) {
                    return@synchronized
                }
                record.debounceJob = null
                retryRead = record.reconnectRead?.failed == true
                if (record.pendingSave != null) {
                    if (!isHostOnline(record.key.hostId)) {
                        record.pendingSave = null
                        record.pendingReadyToSend = false
                        record.owedSave = true
                    } else {
                        record.pendingReadyToSend = true
                        shouldDrain = !record.inFlight &&
                            !record.terminalSettled &&
                            !record.terminalActionInFlight &&
                            !record.status.isSettled
                    }
                }
            }
            if (shouldDrain) {
                launchDrainIfReady(record)
            } else if (retryRead) {
                flushIfOwed(record)
            }
        }
        synchronized(lock) {
            if (
                cards[record.key] === record &&
                record.debounceSeq == debounceId &&
                record.epoch == startEpoch &&
                job.isActive
            ) {
                record.debounceJob = job
            }
        }
    }

    private fun launchDrainIfReady(record: CardRecord) {
        if (readBeforeWrite(record) != null) return
        val runId: Long
        val startEpoch: Long
        val connection: Connection?
        val job = synchronized(lock) {
            if (
                cards[record.key] !== record ||
                record.inFlight ||
                record.terminalSettled ||
                record.terminalActionInFlight ||
                record.status.isSettled ||
                record.conflict || !verifiedLocked(record) ||
                record.pendingSave == null ||
                !record.pendingReadyToSend
            ) {
                return
            }
            record.inFlight = true
            connection = record.verified
            runId = ++record.activeRunId
            startEpoch = record.epoch
            scope.launch(start = CoroutineStart.LAZY) {
                while (true) {
                    val step: SendStep? = synchronized(lock) next@ {
                        if (
                            cards[record.key] !== record ||
                            record.epoch != startEpoch ||
                            connections[record.key.hostId] !== connection ||
                            record.activeRunId != runId ||
                            record.terminalSettled ||
                            record.terminalActionInFlight ||
                            record.status.isSettled
                        ) {
                            return@next null
                        }
                        val stateToSend = record.pendingSave
                        if (stateToSend == null || !record.pendingReadyToSend) {
                            return@next null
                        }
                        val sendGen = record.pendingGeneration
                        val sendJson = canonicalGenUiStateJson(stateToSend)
                        record.pendingSave = null
                        record.pendingReadyToSend = false

                        if (!isHostOnline(record.key.hostId)) {
                            record.owedSave = true
                            return@next null
                        }

                        val saveId = record.nextSaveId++
                        record.unackedSaves.addLast(
                            UnackedSave(
                                id = saveId,
                                state = stateToSend,
                                json = sendJson,
                                generation = sendGen,
                            ),
                        )
                        while (record.unackedSaves.size > GENUI_MAX_UNACKED_SAVES) {
                            record.unackedSaves.removeFirst()
                        }
                        touchRecordLocked(record)
                        SendStep(
                            saveId = saveId,
                            state = stateToSend,
                            json = sendJson,
                            generation = sendGen,
                        )
                    }

                    if (step == null) break

                    val result = try {
                        saveState(record.key, step.state)
                    } catch (e: CancellationException) {
                        // An RPC may time out or be cancelled without cancelling our drain.
                        if (!isActive) throw e
                        GenUiSaveResult.RETRYABLE_FAILURE
                    } catch (e: Throwable) {
                        classifyGenUiSaveFailure(e)
                    }

                    var notifySnapshot: GenUiDraftSnapshot? = null
                    var listeners: List<(GenUiDraftSnapshot) -> Unit> = emptyList()
                    var stopLoop = false

                    synchronized(lock) applyResult@ {
                        if (
                            cards[record.key] !== record ||
                            record.activeRunId != runId ||
                            connections[record.key.hostId] !== connection || !isHostOnline(record.key.hostId) ||
                            (record.epoch != startEpoch && result != GenUiSaveResult.TERMINAL_REJECTED)
                        ) {
                            stopLoop = true
                            return@applyResult
                        }
                        when (result) {
                            GenUiSaveResult.SAVED -> {
                                if (step.generation >= record.localGeneration && record.pendingSave == null) {
                                    record.owedSave = false
                                }
                                if (
                                    step.generation >= record.localGeneration &&
                                    record.pendingSave == null &&
                                    !record.owedSave &&
                                    record.unackedSaves.isEmpty() &&
                                    record.draftJson == record.lastRemoteJson
                                ) {
                                    record.dirtyKeys.clear()
                                }
                            }
                            GenUiSaveResult.RETRYABLE_FAILURE -> {
                                removeUnackedByIdLocked(record, step.saveId)
                                if (
                                    !record.terminalSettled &&
                                    !record.terminalActionInFlight &&
                                    !record.status.isSettled
                                ) {
                                    record.owedSave = true
                                    if (record.pendingReadyToSend) {
                                        record.pendingSave = null
                                        record.pendingReadyToSend = false
                                    }
                                }
                                stopLoop = true
                            }
                            GenUiSaveResult.TERMINAL_REJECTED -> {
                                removeUnackedByIdLocked(record, step.saveId)
                                val wasSettled = record.terminalSettled
                                lockTerminalLocked(record)
                                if (!wasSettled) {
                                    notifySnapshot = GenUiDraftSnapshot(
                                        draftState = record.draftState,
                                        settled = true,
                                    )
                                    listeners = record.listeners.toList()
                                }
                                stopLoop = true
                            }
                        }
                    }

                    val snap = notifySnapshot
                    if (snap != null && listeners.isNotEmpty()) {
                        listeners.forEach { it(snap) }
                    }
                    if (stopLoop) break
                }
            }.also { record.inFlightJob = it }
        }

        // Also release a save cancelled before its coroutine body started.
        job.invokeOnCompletion {
            val retryOwed = synchronized(lock) {
                if (record.activeRunId != runId) return@invokeOnCompletion
                record.inFlight = false
                record.inFlightJob = null
                if (!scope.isActive || cards[record.key] !== record || record.terminalSettled ||
                    record.terminalActionInFlight || record.status.isSettled
                ) return@invokeOnCompletion
                if (!isHostOnline(record.key.hostId)) {
                    deferSaveLocked(record)
                    return@invokeOnCompletion
                }
                // A stale completion only releases its slot. The new link owns reconciliation.
                record.owedSave && (connections[record.key.hostId] !== connection || record.epoch != startEpoch)
            }
            if (retryOwed) flushIfOwed(record)
            else if (synchronized(lock) { record.pendingReadyToSend && !record.owedSave }) launchDrainIfReady(record)
        }
        job.start()
    }

    private fun removeUnackedByIdLocked(record: CardRecord, saveId: Long) {
        val iter = record.unackedSaves.iterator()
        while (iter.hasNext()) {
            if (iter.next().id == saveId) {
                iter.remove()
                break
            }
        }
    }

    private fun touchRecordLocked(record: CardRecord) {
        if (cards[record.key] === record) {
            cards.remove(record.key)
            cards[record.key] = record
        }
    }

    private fun evictOverflowLocked(protectedKey: GenUiCardKey? = null) {
        if (cards.size <= maxTrackedCards) return
        evictMatchingLocked(protectedKey) { rec ->
            !rec.owedSave &&
                rec.pendingSave == null &&
                !rec.inFlight &&
                rec.dirtyKeys.isEmpty() &&
                rec.unackedSaves.isEmpty()
        }
        evictMatchingLocked(protectedKey) { rec ->
            !rec.owedSave && rec.pendingSave == null && !rec.inFlight
        }
        evictMatchingLocked(protectedKey) { rec -> !rec.owedSave }
        evictMatchingLocked(protectedKey) { true }
    }

    private fun evictMatchingLocked(
        protectedKey: GenUiCardKey?,
        predicate: (CardRecord) -> Boolean,
    ) {
        if (cards.size <= maxTrackedCards) return
        for (k in cards.keys.toList()) {
            if (cards.size <= maxTrackedCards) return
            if (k == protectedKey) continue
            val rec = cards[k] ?: continue
            if (rec.attachedCount == 0 && predicate(rec)) {
                cancelJobsLocked(rec)
                cards.remove(k)
            }
        }
    }
}

/** Per-view handle to a single card's shared draft inside [GenUiStateDraftStore]. */
class GenUiStateDraftSession internal constructor(
    private val store: GenUiStateDraftStore,
    private val record: GenUiStateDraftStore.CardRecord,
) {
    private var attachedListener: ((GenUiDraftSnapshot) -> Unit)? = null

    val key: GenUiCardKey
        get() = record.key

    fun currentDraft(): GenUiState = store.currentDraft(record)

    fun isSettled(): Boolean = store.isSettled(record)

    fun editField(fieldKey: String, value: GenUiValue): GenUiState? =
        store.editField(record, fieldKey, value)

    fun replaceState(nextState: GenUiState): GenUiState? =
        store.replaceState(record, nextState)

    fun resetState(initialState: GenUiState): GenUiState? =
        store.resetState(record, initialState)

    fun syncSubmittedDraft(submittedState: GenUiState) =
        store.syncSubmittedDraft(record, submittedState)

    fun syncRemote(remoteState: GenUiState, status: GenUiStatus): GenUiState? =
        store.syncRemote(record, remoteState, status)

    fun flushIfScheduled() = store.flushIfScheduled(record)

    suspend fun flushAndAwait(forSubmit: Boolean = false): GenUiState? = store.flushAndAwait(record, forSubmit)

    fun flushIfOwed() = store.flushIfOwed(record)

    fun syncIssue(): GenUiSyncIssue? = store.syncIssue(record)

    fun confirmDraft(displayed: GenUiState) = store.confirmDraft(record, displayed)

    private var dismissal: GenUiStateDraftStore.TerminalAction? = null

    fun beginTerminalAction(): Boolean {
        val action = store.beginTerminalAction(record, submitted = null) ?: return false
        dismissal = action
        return true
    }

    fun beginSubmission(state: GenUiState) = store.beginTerminalAction(record, submitted = state)

    fun endTerminalAction(action: GenUiStateDraftStore.TerminalAction, succeeded: Boolean) =
        store.endTerminalAction(record, action, succeeded)

    fun endTerminalAction(succeeded: Boolean) {
        val action = dismissal ?: return
        dismissal = null
        endTerminalAction(action, succeeded)
    }

    fun attach(listener: (GenUiDraftSnapshot) -> Unit = {}) {
        if (attachedListener != null) return
        attachedListener = listener
        store.attach(record, listener)
    }

    fun dispose() {
        val listener = attachedListener ?: return
        attachedListener = null
        store.dispose(record, listener)
    }
}
