package com.anzhiyu.yuyucode.android.share

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Lifecycle state of a locally queued share waiting for a computer to come online. */
@Serializable
enum class PendingBotShareState {
    QUEUED,
    SENDING,
    FAILED,

    /** Saved for the Bot's draft: its chat takes it over, and nothing sends it from here. */
    DRAFT,
}

/** One shared payload queued locally on Android until its target computer reconnects. */
@Serializable
data class PendingBotShare(
    val id: String = UUID.randomUUID().toString(),
    val accountId: String? = null,
    val hostId: String,
    val hostName: String,
    val botId: String,
    val botName: String,
    val text: String,
    val sharedFiles: List<SharedFile> = emptyList(),
    val createdAtMs: Long,
    val state: PendingBotShareState = PendingBotShareState.QUEUED,
    val lastError: String? = null,
)

/** Persistence backend for [PendingBotShareStore] (file-backed in production, in-memory in tests). */
interface PendingBotShareStorage {
    fun read(): List<PendingBotShare>
    fun write(items: List<PendingBotShare>)

    /** Keeps later writes off the disk, as the folder is about to be deleted. */
    fun close() {}
}

/** Atomic JSON file storage under the app's private files directory. */
class FilePendingBotShareStorage(private val file: File) : PendingBotShareStorage {
    @Serializable
    private data class Snapshot(
        val version: Int = 1,
        val items: List<PendingBotShare> = emptyList(),
    )

    @Volatile
    private var closed = false

    override fun close() {
        closed = true
    }

    override fun read(): List<PendingBotShare> = readOrNull().orEmpty()

    internal fun readOrNull(): List<PendingBotShare>? {
        if (!file.isFile) return if (Files.notExists(file.toPath())) emptyList() else null
        return runCatching {
            val raw = file.readText(Charsets.UTF_8)
            val decoded = YuyuJson.decodeFromString(Snapshot.serializer(), raw)
            decoded.items.takeIf { decoded.version == 1 }
        }.getOrNull()
    }

    override fun write(items: List<PendingBotShare>) {
        if (closed) return
        file.parentFile?.mkdirs()
        val encoded = YuyuJson.encodeToString(Snapshot.serializer(), Snapshot(version = 1, items = items))
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(encoded, Charsets.UTF_8)
        runCatching {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        }.recoverCatching {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }.getOrThrow()
    }
}

internal const val DEFAULT_UNCERTAIN_SHARE_ERROR: String =
    "May have already been sent. Check the conversation before retrying."

/**
 * Persistent local outbox for shares sent to a Personal Agent or Bot while its computer is offline.
 * All mutations flush atomically to [storage] before exposing the updated [items] state.
 */
class PendingBotShareStore(
    private val storage: PendingBotShareStorage,
    private val uncertainDeliveryMessage: String = DEFAULT_UNCERTAIN_SHARE_ERROR,
) {
    private val lock = Any()
    private val _items = MutableStateFlow(recoverOnLoad(storage.read()))
    val items: StateFlow<List<PendingBotShare>> = _items.asStateFlow()

    /**
     * Any item left in [PendingBotShareState.SENDING] across a process restart has an ambiguous
     * outcome because `bots.sendMain` carries no idempotency key; recover it as [PendingBotShareState.FAILED]
     * so reconnect never silently double-sends.
     */
    private fun recoverOnLoad(raw: List<PendingBotShare>): List<PendingBotShare> {
        var changed = false
        val normalized = raw.map { item ->
            if (item.state == PendingBotShareState.SENDING) {
                changed = true
                item.copy(
                    state = PendingBotShareState.FAILED,
                    lastError = item.lastError?.takeIf { it.isNotBlank() } ?: uncertainDeliveryMessage,
                )
            } else {
                item
            }
        }.sortedBy { it.createdAtMs }
        if (changed) {
            runCatching { storage.write(normalized) }
        }
        return normalized
    }

    fun snapshot(): List<PendingBotShare> = _items.value

    // A failed move to persistent storage can leave a draft pointing at the incoming copy.
    // The empty fallback used when loading the outbox cannot authorize deleting that copy.
    internal fun savedCopyPaths(): Set<String>? {
        val saved = if (storage is FilePendingBotShareStorage) storage.readOrNull() else storage.read()
        return saved?.flatMapTo(HashSet()) { share -> share.sharedFiles.map { it.path } }
    }

    /**
     * Ends the outbox with its server, whose folder is deleted next: a send still under way then no
     * longer writes the share back into it.
     */
    fun close() {
        synchronized(lock) { storage.close() }
    }

    fun forBot(hostId: String, botId: String): List<PendingBotShare> =
        _items.value.filter { it.hostId == hostId && it.botId == botId }

    fun enqueue(item: PendingBotShare): PendingBotShare {
        synchronized(lock) {
            val next = (_items.value.filterNot { it.id == item.id } + item).sortedBy { it.createdAtMs }
            storage.write(next)
            _items.value = next
            return item
        }
    }

    fun markSending(id: String): PendingBotShare? = updateItem(id) {
        it.copy(state = PendingBotShareState.SENDING, lastError = null)
    }

    fun markQueued(id: String, error: String? = null): PendingBotShare? = updateItem(id) {
        it.copy(state = PendingBotShareState.QUEUED, lastError = error)
    }

    fun markFailed(id: String, error: String): PendingBotShare? = updateItem(id) {
        it.copy(state = PendingBotShareState.FAILED, lastError = error)
    }

    /** Changes a [PendingBotShareState.DRAFT] item, dropping it once it holds nothing more to move. */
    fun updateDraft(id: String, transform: (PendingBotShare) -> PendingBotShare) {
        synchronized(lock) {
            val next = _items.value.mapNotNull { item ->
                if (item.id != id || item.state != PendingBotShareState.DRAFT) {
                    item
                } else {
                    transform(item).takeUnless { it.text.isBlank() && it.sharedFiles.isEmpty() }
                }
            }
            if (next == _items.value) return
            storage.write(next)
            _items.value = next
        }
    }

    fun remove(id: String): PendingBotShare? {
        synchronized(lock) {
            val removed = _items.value.firstOrNull { it.id == id } ?: return null
            val next = _items.value.filterNot { it.id == id }
            storage.write(next)
            _items.value = next
            return removed
        }
    }

    /** Removes [id] only when it is not actively [PendingBotShareState.SENDING]. */
    fun removeIfNotSending(id: String): PendingBotShare? {
        synchronized(lock) {
            val target = _items.value.firstOrNull { it.id == id } ?: return null
            if (target.state == PendingBotShareState.SENDING) return null
            val next = _items.value.filterNot { it.id == id }
            storage.write(next)
            _items.value = next
            return target
        }
    }

    fun pruneForHost(hostId: String): List<PendingBotShare> {
        synchronized(lock) {
            val removed = _items.value.filter { it.hostId == hostId }
            if (removed.isEmpty()) return emptyList()
            val next = _items.value.filterNot { it.hostId == hostId }
            storage.write(next)
            _items.value = next
            return removed
        }
    }

    fun pruneForBot(hostId: String, botId: String): List<PendingBotShare> {
        synchronized(lock) {
            val removed = _items.value.filter { it.hostId == hostId && it.botId == botId }
            if (removed.isEmpty()) return emptyList()
            val next = _items.value.filterNot { it.hostId == hostId && it.botId == botId }
            storage.write(next)
            _items.value = next
            return removed
        }
    }

    fun pruneMissingBots(hostId: String, validBotIds: Set<String>): List<PendingBotShare> {
        synchronized(lock) {
            val removed = _items.value.filter { it.hostId == hostId && it.botId !in validBotIds }
            if (removed.isEmpty()) return emptyList()
            val next = _items.value.filterNot { it.hostId == hostId && it.botId !in validBotIds }
            storage.write(next)
            _items.value = next
            return removed
        }
    }

    /**
     * Removes the queued shares of any account but [activeAccountId] after sign-out or account switch, and
     * keeps those queued without one. When [activeAccountId] is null (signed out), clears all previously
     * queued shares so nothing leaks into a subsequent session or account.
     */
    fun pruneForAccountChange(activeAccountId: String?): List<PendingBotShare> {
        synchronized(lock) {
            val removed = if (activeAccountId == null) {
                _items.value
            } else {
                _items.value.filter { it.accountId != null && it.accountId != activeAccountId }
            }
            if (removed.isEmpty()) return emptyList()
            val removedIds = removed.mapTo(HashSet()) { it.id }
            val next = _items.value.filterNot { it.id in removedIds }
            storage.write(next)
            _items.value = next
            return removed
        }
    }

    private fun updateItem(id: String, transform: (PendingBotShare) -> PendingBotShare): PendingBotShare? {
        synchronized(lock) {
            var updated: PendingBotShare? = null
            val next = _items.value.map { item ->
                if (item.id == id) {
                    transform(item).also { updated = it }
                } else {
                    item
                }
            }
            if (updated == null) return null
            storage.write(next)
            _items.value = next
            return updated
        }
    }
}

/** Outcome of attempting to deliver a single [PendingBotShare] to a host. */
sealed class PendingBotShareDeliveryResult {
    data class Sent(val sessionId: String) : PendingBotShareDeliveryResult()
    data class RetryWhenOnline(val reason: String? = null) : PendingBotShareDeliveryResult()
    data class PermanentFailure(val reason: String) : PendingBotShareDeliveryResult()
}

/** Outcome of submitting a share from [ShareActivity] directly to a Bot. */
sealed class SubmitBotShareOutcome {
    data class Sent(val sessionId: String) : SubmitBotShareOutcome()
    data class QueuedOffline(val item: PendingBotShare) : SubmitBotShareOutcome()
    data class Failed(val item: PendingBotShare, val reason: String) : SubmitBotShareOutcome()
}

/**
 * Classifies whether a pre-send error (before `bots.sendMain` is dispatched) should keep the share
 * queued for reconnect. Once `bots.sendMain` has been dispatched, ambiguous transport errors must
 * NOT auto-retry because `bots.sendMain` has no client idempotency key.
 */
internal fun isTransientShareError(error: Throwable, hostOnline: Boolean): Boolean {
    if (!hostOnline) return true
    if (error is HostRpcException) {
        return error.code in setOf(
            "offline",
            "host_restarted",
            "timeout",
            "disconnected",
            "unavailable",
        )
    }
    return false
}

/**
 * Classifies an error thrown after `bots.sendMain` was invoked: ambiguous transport/disconnect
 * failures may already have reached the host and must surface as user-confirmed failure rather
 * than silently auto-retrying.
 */
internal fun isAmbiguousPostSendError(error: Throwable, hostOnline: Boolean): Boolean =
    isTransientShareError(error, hostOnline)

/**
 * Serializes delivery of locally queued shares per host so reconnect bursts never double-send.
 */
class PendingBotShareDispatcher(
    val store: PendingBotShareStore,
    private val isHostOnline: (hostId: String) -> Boolean,
    private val deliver: suspend (PendingBotShare) -> PendingBotShareDeliveryResult,
    private val discardFiles: (List<SharedFile>) -> Unit,
    private val onDelivered: (PendingBotShare, sessionId: String) -> Unit = { _, _ -> },
    private val onFailed: (PendingBotShare, reason: String) -> Unit = { _, _ -> },
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val uncertainDeliveryMessage: String = DEFAULT_UNCERTAIN_SHARE_ERROR,
) {
    private val hostMutexes = ConcurrentHashMap<String, Mutex>()
    private val draftMutex = Mutex()

    private fun mutexFor(hostId: String): Mutex = hostMutexes.computeIfAbsent(hostId) { Mutex() }

    /**
     * Submits a new share directly when online, or queues it in [store] when offline. Enqueueing
     * and immediate delivery happen inside the per-host mutex so a concurrent [flushHost] cannot
     * steal the item and cause a false [SubmitBotShareOutcome.QueuedOffline]. The outcome goes to the
     * caller, which tells the user, and not to [onDelivered] or [onFailed].
     */
    suspend fun submit(
        hostId: String,
        hostName: String,
        botId: String,
        botName: String,
        text: String,
        sharedFiles: List<SharedFile>,
        accountId: String? = null,
    ): SubmitBotShareOutcome = mutexFor(hostId).withLock {
        val item = PendingBotShare(
            accountId = accountId,
            hostId = hostId,
            hostName = hostName,
            botId = botId,
            botName = botName,
            text = text,
            sharedFiles = sharedFiles,
            createdAtMs = nowMs(),
            state = PendingBotShareState.QUEUED,
        )
        store.enqueue(item)
        if (!isHostOnline(hostId)) {
            return@withLock SubmitBotShareOutcome.QueuedOffline(item)
        }
        when (val res = deliverOne(item.id, announce = false)) {
            is SingleOutcome.Sent -> SubmitBotShareOutcome.Sent(res.sessionId)
            is SingleOutcome.Queued -> SubmitBotShareOutcome.QueuedOffline(res.item)
            is SingleOutcome.Failed -> SubmitBotShareOutcome.Failed(res.item, res.reason)
            SingleOutcome.Missing -> SubmitBotShareOutcome.Failed(item, uncertainDeliveryMessage)
        }
    }

    /** Drains all [PendingBotShareState.QUEUED] items for [hostId] sequentially once it comes online. */
    suspend fun flushHost(hostId: String): Int {
        if (!isHostOnline(hostId)) return 0
        // A draft's file that did not get through before, as when the connection broke off, gets another go.
        store.snapshot().filter { it.hostId == hostId }.forEach { clearDraftError(it.id) }
        return mutexFor(hostId).withLock {
            var sentCount = 0
            while (isHostOnline(hostId)) {
                val next = store.snapshot()
                    .firstOrNull { it.hostId == hostId && it.state == PendingBotShareState.QUEUED }
                    ?: break
                when (deliverOne(next.id)) {
                    is SingleOutcome.Sent -> sentCount += 1
                    is SingleOutcome.Queued -> break
                    is SingleOutcome.Failed -> continue
                    SingleOutcome.Missing -> continue
                }
            }
            sentCount
        }
    }

    /** Retries a single failed or queued pending share on user request inside the per-host mutex. */
    suspend fun retry(id: String): SubmitBotShareOutcome? {
        val hostId = store.snapshot().firstOrNull { it.id == id }?.hostId ?: return null
        return mutexFor(hostId).withLock {
            val current = store.snapshot().firstOrNull { it.id == id } ?: return@withLock null
            if (current.state == PendingBotShareState.SENDING) return@withLock null
            if (current.state == PendingBotShareState.DRAFT) {
                clearDraftError(id)
                return@withLock null
            }
            store.markQueued(id, error = null)
            if (!isHostOnline(hostId)) {
                val queued = store.snapshot().firstOrNull { it.id == id } ?: current
                return@withLock SubmitBotShareOutcome.QueuedOffline(queued)
            }
            when (val res = deliverOne(id)) {
                is SingleOutcome.Sent -> SubmitBotShareOutcome.Sent(res.sessionId)
                is SingleOutcome.Queued -> SubmitBotShareOutcome.QueuedOffline(res.item)
                is SingleOutcome.Failed -> SubmitBotShareOutcome.Failed(res.item, res.reason)
                SingleOutcome.Missing -> null
            }
        }
    }

    /** Keeps a share for a Bot's draft. It lasts as the outbox does: past a computer that is away and past a restart. */
    fun saveForDraft(item: PendingBotShare) {
        store.enqueue(item.copy(state = PendingBotShareState.DRAFT))
    }

    private fun clearDraftError(id: String) = store.updateDraft(id) { it.copy(lastError = null) }

    /**
     * Moves what was saved for a Bot's draft into its open chat: the text at once, each file when [attach]
     * says the computer has it, by returning null. A file stays here until then, so a computer that is away
     * or a chat closed halfway loses none.
     */
    suspend fun moveDrafts(
        hostId: String,
        botId: String,
        addText: (String) -> Unit,
        attach: suspend (SharedFile) -> String?,
    ) = draftMutex.withLock {
        val waiting = store.forBot(hostId, botId)
            .filter { it.state == PendingBotShareState.DRAFT && it.lastError == null }
        for (item in waiting) {
            if (item.text.isNotBlank()) {
                addText(item.text.trim())
                store.updateDraft(item.id) { it.copy(text = "") }
            }
            for (file in item.sharedFiles) {
                if (!isHostOnline(hostId)) break
                val error = attach(file)
                if (error != null) {
                    if (isHostOnline(hostId)) store.updateDraft(item.id) { it.copy(lastError = error) }
                    break
                }
                store.updateDraft(item.id) { it.copy(sharedFiles = it.sharedFiles - file) }
                discardFiles(listOf(file))
            }
        }
    }

    /**
     * Cancels a queued or failed pending share (refusing in-flight SENDING items) and deletes its files. The
     * files in [keep] stay: without room for copies, the outbox holds the share page's own.
     */
    fun cancel(id: String, keep: List<SharedFile> = emptyList()): Boolean {
        val removed = store.removeIfNotSending(id) ?: return false
        discardFiles(removed.sharedFiles - keep.toSet())
        return true
    }

    /** Removes all pending shares for a deleted computer and cleans up cached files. */
    fun removeHost(hostId: String) {
        val removed = store.pruneForHost(hostId)
        removed.forEach { discardFiles(it.sharedFiles) }
    }

    /** Removes all pending shares targeting a deleted or migrated Bot and cleans up cached files. */
    fun removeBot(hostId: String, botId: String) {
        val removed = store.pruneForBot(hostId, botId)
        removed.forEach { discardFiles(it.sharedFiles) }
    }

    /** Prunes pending shares targeting Bots that no longer exist on [hostId] after list sync. */
    fun pruneMissingBots(hostId: String, validBotIds: Set<String>) {
        val removed = store.pruneMissingBots(hostId, validBotIds)
        removed.forEach { discardFiles(it.sharedFiles) }
    }

    /** Clears pending shares that do not match [activeAccountId] on sign-out or account switch. */
    fun pruneForAccountChange(activeAccountId: String?) {
        val removed = store.pruneForAccountChange(activeAccountId)
        removed.forEach { discardFiles(it.sharedFiles) }
    }

    private sealed class SingleOutcome {
        data class Sent(val sessionId: String) : SingleOutcome()
        data class Queued(val item: PendingBotShare) : SingleOutcome()
        data class Failed(val item: PendingBotShare, val reason: String) : SingleOutcome()
        data object Missing : SingleOutcome()
    }

    private suspend fun deliverOne(id: String, announce: Boolean = true): SingleOutcome {
        val current = store.markSending(id) ?: return SingleOutcome.Missing
        val outcome = try {
            deliver(current)
        } catch (e: CancellationException) {
            store.markFailed(id, error = uncertainDeliveryMessage)
            throw e
        } catch (e: Throwable) {
            val reason = if (isAmbiguousPostSendError(e, isHostOnline(current.hostId))) {
                uncertainDeliveryMessage
            } else {
                e.message?.takeIf { it.isNotBlank() } ?: "Send failed"
            }
            PendingBotShareDeliveryResult.PermanentFailure(reason)
        }
        return when (outcome) {
            is PendingBotShareDeliveryResult.Sent -> {
                store.remove(id)
                discardFiles(current.sharedFiles)
                if (announce) onDelivered(current, outcome.sessionId)
                SingleOutcome.Sent(outcome.sessionId)
            }
            is PendingBotShareDeliveryResult.RetryWhenOnline -> {
                val updated = store.markQueued(id, error = outcome.reason) ?: current
                SingleOutcome.Queued(updated)
            }
            is PendingBotShareDeliveryResult.PermanentFailure -> {
                val updated = store.markFailed(id, error = outcome.reason) ?: current
                if (announce) onFailed(updated, outcome.reason)
                SingleOutcome.Failed(updated, outcome.reason)
            }
        }
    }
}

/**
 * The shares Home lists by computer, for those of [hosts] a Bot can be handed work on. One that only waits to join
 * a draft is listed while its computer is away or once that failed, since the Bot's chat takes it over otherwise.
 */
internal fun pendingSharesForHome(
    shares: List<PendingBotShare>,
    hosts: List<HostUiState>,
    nowMs: Long = System.currentTimeMillis(),
): List<Pair<String, List<PendingBotShare>>> = hosts.filter { it.supportsPersonalAgent }.mapNotNull { host ->
    val online = host.effectiveLinkVisual(nowMs) == HostLinkVisual.Online
    shares.filter {
        it.hostId == host.id && (it.state != PendingBotShareState.DRAFT || !online || it.lastError != null)
    }.takeIf { it.isNotEmpty() }?.let { host.id to it }
}
