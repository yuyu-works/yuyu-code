package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.ui.graphics.ImageBitmap
import com.anzhiyu.yuyucode.android.app.HostModel
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Builds a versioned cache key pairing a Bot avatar filename (`avatar.jpg` / `avatar.png` /
 * `avatar.webp`) with the Bot's `updatedAt` timestamp so fixed host filenames invalidate cleanly
 * when another client replaces the photo.
 */
internal fun botAvatarVersionKey(file: String, updatedAt: Double = 0.0): String {
    val clean = file.trim()
    if (clean.isEmpty()) return ""
    val stamp = updatedAt.toLong()
    return if (stamp > 0L) "$clean@$stamp" else clean
}

/** Cache key pairing a Bot owner (`bot:<hostId>:<botId>`) with a versioned avatar key. */
internal data class BotAvatarCacheKey(
    val ownerKey: String,
    val fileKey: String,
)

/** Synchronous display state resolved for a custom Bot photo avatar during composition. */
internal sealed interface BotAvatarLoadState<out Image : Any> {
    /** A decoded picture is ready to paint on frame 1 without a placeholder. */
    data class Ready<out Image : Any>(
        val image: Image,
        val fileKey: String,
    ) : BotAvatarLoadState<Image>

    /** The requested photo is not yet decoded in memory and has not failed; draw a neutral tile. */
    data object Loading : BotAvatarLoadState<Nothing>

    /** No remote photo source exists, or loading failed without a retained photo; draw initial. */
    data object Fallback : BotAvatarLoadState<Nothing>
}

/** Result of reading a Bot's uploaded or pack avatar from its host. */
internal sealed interface BotAvatarFetchResult {
    data class Bytes(val data: ByteArray) : BotAvatarFetchResult {
        override fun equals(other: Any?): Boolean =
            this === other || (other is Bytes && data.contentEquals(other.data))

        override fun hashCode(): Int = data.contentHashCode()
    }

    /** The Bot's avatar has no picture or the payload is invalid/oversized. */
    data object Missing : BotAvatarFetchResult

    /** The host is offline or the RPC failed transiently; retry on reconnect. */
    data object Unreachable : BotAvatarFetchResult
}

/**
 * Memory and disk cache for the pictures of Bot avatars: uploads (`BotAvatar.Image`) and the still
 * image of an avatar from a pack (`BotAvatar.Pack`).
 *
 * - Cached bitmaps resolve synchronously on the first frame across screens, sizes, list scrolls,
 *   and crop-only updates.
 * - Replacing a Bot's photo (including fixed-filename replacements such as `avatar.jpg` ->
 *   `avatar.jpg`) keeps the previous bitmap visible while revalidating and updates atomically.
 * - Uploading a new photo bumps the owner generation, cancels stale in-flight fetches, and seeds
 *   memory and disk immediately without an extra host round-trip.
 * - Disk writes and deletions are serialized via [diskMutex] and partitioned by host prefix so
 *   host removal, device revocation, sign-out, and account switches purge all cached files.
 */
internal class BotAvatarImageStore<Image : Any>(
    private val maxMemoryEntries: Int = 64,
    private val maxBytes: Int = MAX_BOT_AVATAR_BYTES,
    private val diskTtlMs: Long = DEFAULT_DISK_TTL_MS,
    private val transientBackoffMs: Long = TRANSIENT_BACKOFF_MS,
    private val missingBackoffMs: Long = MISSING_BACKOFF_MS,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val decodeDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + ioDispatcher),
    private val decode: (ByteArray) -> Image?,
    initialDiskDir: File? = null,
) {
    private data class CachedEntry<Image : Any>(
        val image: Image,
        val bytesHash: String?,
    )

    private data class OwnerPicture<Image : Any>(
        val fileKey: String,
        val image: Image,
        val bytesHash: String?,
    )

    private data class FailureEntry(
        val retryAfterMs: Long,
        val permanent: Boolean,
    )

    private data class InFlightEntry<Image : Any>(
        val deferred: Deferred<Image?>,
        val isRevalidate: Boolean,
    )

    private data class GenerationStamp(
        val globalGen: Long,
        val prefixGen: Long,
        val ownerGen: Long,
    )

    // Lock hierarchy: diskMutex -> lock (never acquire diskMutex while holding lock).
    private val diskMutex = Mutex()
    private val lock = Any()

    @Volatile
    private var diskDir: File? = initialDiskDir

    private val latestByOwner = HashMap<String, OwnerPicture<Image>>()
    private val memory = object : LinkedHashMap<BotAvatarCacheKey, CachedEntry<Image>>(16, 0.75f, true) {
        override fun removeEldestEntry(
            eldest: MutableMap.MutableEntry<BotAvatarCacheKey, CachedEntry<Image>>?,
        ): Boolean {
            if (size <= maxMemoryEntries) return false
            if (eldest != null) {
                val owner = eldest.key.ownerKey
                if (latestByOwner[owner]?.fileKey == eldest.key.fileKey) {
                    latestByOwner.remove(owner)
                }
            }
            return true
        }
    }

    private val failures = HashMap<BotAvatarCacheKey, FailureEntry>()
    private val inFlight = HashMap<BotAvatarCacheKey, InFlightEntry<Image>>()
    private val ownerGenerations = HashMap<String, Long>()
    private val prefixGenerations = HashMap<String, Long>()
    private var globalGeneration: Long = 0L
    private var pendingDiskClear: Job? = null

    private val versionCounter = AtomicLong(0L)
    private val _version = MutableStateFlow(0L)
    val version: StateFlow<Long> = _version.asStateFlow()

    private val retryCounter = AtomicLong(0L)
    private val _retryEpoch = MutableStateFlow(0L)
    val retryEpoch: StateFlow<Long> = _retryEpoch.asStateFlow()

    fun attachDiskDir(dir: File?) {
        diskDir = dir
    }

    /** Resolves the immediate display state for [ownerKey]/[fileKey] without performing I/O. */
    fun resolve(ownerKey: String?, fileKey: String?): BotAvatarLoadState<Image> {
        val owner = ownerKey?.trim()?.takeIf { it.isNotEmpty() }
        val file = fileKey?.trim()?.takeIf { it.isNotEmpty() }
        if (owner == null || file == null) return BotAvatarLoadState.Fallback
        val key = BotAvatarCacheKey(owner, file)
        return synchronized(lock) {
            memory[key]?.let { return@synchronized BotAvatarLoadState.Ready(it.image, file) }
            val failure = failures[key]
            val previous = latestByOwner[owner]
            if (previous != null && (failure == null || !failure.permanent)) {
                return@synchronized BotAvatarLoadState.Ready(previous.image, previous.fileKey)
            }
            if (failure != null) {
                return@synchronized BotAvatarLoadState.Fallback
            }
            BotAvatarLoadState.Loading
        }
    }

    fun peek(ownerKey: String, fileKey: String): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty()) return null
        return synchronized(lock) { memory[BotAvatarCacheKey(owner, file)]?.image }
    }

    internal fun retainedOwnerCount(): Int = synchronized(lock) { latestByOwner.size }

    internal fun memoryEntryCount(): Int = synchronized(lock) { memory.size }

    /** Launches background disk hydration on this store's scope when [ownerKey]/[fileKey] is cold. */
    fun launchWarmFromDisk(ownerKey: String, fileKey: String) {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty()) return
        if (peek(owner, file) != null) return
        scope.launch {
            warmFromDisk(owner, file)
        }
    }

    /** Hydrates a cached photo from disk into memory without querying the host. */
    suspend fun warmFromDisk(ownerKey: String, fileKey: String): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty()) return null
        val key = BotAvatarCacheKey(owner, file)
        val stamp = synchronized(lock) {
            memory[key]?.let { return it.image }
            captureStampLocked(owner)
        }
        val bytes = readDiskBytes(owner, file) ?: return null
        val bytesHash = sha256Hex(bytes)
        val decoded = withContext(decodeDispatcher) { decode(bytes) } ?: return null
        val stored = synchronized(lock) {
            if (!isCurrentLocked(owner, stamp)) return@synchronized false
            putMemoryLocked(key, decoded, bytesHash)
            true
        }
        if (stored) bumpVersion()
        return if (stored) decoded else null
    }

    /**
     * Ensures [ownerKey]/[fileKey] is decoded in memory: checks memory, then disk, then invokes
     * [fetch], deduplicating concurrent callers into a single in-flight request.
     */
    suspend fun load(
        ownerKey: String,
        fileKey: String,
        fetch: suspend () -> BotAvatarFetchResult,
    ): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty()) return null
        val key = BotAvatarCacheKey(owner, file)

        val deferred: Deferred<Image?> = synchronized(lock) {
            memory[key]?.let { return it.image }
            inFlight[key]?.let { return@synchronized it.deferred }
            val failure = failures[key]
            if (failure != null && nowMs() < failure.retryAfterMs) {
                return null
            }
            val stamp = captureStampLocked(owner)
            var created: InFlightEntry<Image>? = null
            val task = scope.async {
                try {
                    loadInternal(key, stamp, skipDisk = false, fetch = fetch)
                } finally {
                    synchronized(lock) {
                        if (inFlight[key] === created) {
                            inFlight.remove(key)
                        }
                    }
                }
            }
            val entry = InFlightEntry(deferred = task, isRevalidate = false)
            created = entry
            inFlight[key] = entry
            task
        }

        return try {
            deferred.await()
        } catch (ce: CancellationException) {
            coroutineContext.ensureActive()
            null
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Revalidates [ownerKey]/[fileKey] directly against [fetch] without clearing [latestByOwner],
     * so the previously decoded photo stays visible with zero placeholder flash:
     * - If the fetched bytes match the currently displayed photo's hash, reuses the existing bitmap
     *   under [fileKey] without re-decoding.
     * - If the fetched bytes changed, decodes and swaps atomically and updates disk.
     * - If [fetch] returns [BotAvatarFetchResult.Missing], evicts the stale cached photo.
     * - If [fetch] returns [BotAvatarFetchResult.Unreachable], keeps the cached photo visible and
     *   marks [key] for retry on reconnect.
     */
    suspend fun revalidate(
        ownerKey: String,
        fileKey: String,
        fetch: suspend () -> BotAvatarFetchResult,
    ): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty()) return null
        val key = BotAvatarCacheKey(owner, file)

        val toCancel = ArrayList<Deferred<Image?>>()
        val deferred: Deferred<Image?> = synchronized(lock) {
            val existingSame = inFlight[key]
            if (existingSame != null && existingSame.isRevalidate) {
                return@synchronized existingSame.deferred
            }
            val iter = inFlight.entries.iterator()
            while (iter.hasNext()) {
                val (otherKey, otherEntry) = iter.next()
                if (otherKey.ownerKey == owner) {
                    toCancel.add(otherEntry.deferred)
                    iter.remove()
                }
            }
            if (toCancel.isNotEmpty()) {
                bumpOwnerGenLocked(owner)
            }
            val stamp = captureStampLocked(owner)
            var created: InFlightEntry<Image>? = null
            val task = scope.async {
                try {
                    loadInternal(key, stamp, skipDisk = true, fetch = fetch)
                } finally {
                    synchronized(lock) {
                        if (inFlight[key] === created) {
                            inFlight.remove(key)
                        }
                    }
                }
            }
            val entry = InFlightEntry(deferred = task, isRevalidate = true)
            created = entry
            inFlight[key] = entry
            task
        }
        toCancel.forEach { it.cancel() }

        return try {
            deferred.await()
        } catch (ce: CancellationException) {
            coroutineContext.ensureActive()
            null
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Immediately populates memory and disk cache with freshly uploaded image [rawBytes] so the
     * UI renders the updated photo on frame 1 without flashing or issuing a follow-up RPC.
     *
     * Bumps [ownerGenerations] and cancels in-flight fetches for [ownerKey] up front so an earlier
     * `load` or `warmFromDisk` cannot overwrite the newly uploaded picture.
     */
    suspend fun seed(ownerKey: String, fileKey: String, rawBytes: ByteArray): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty() || rawBytes.isEmpty() || rawBytes.size > maxBytes) {
            return null
        }
        val key = BotAvatarCacheKey(owner, file)
        val toCancel: List<Deferred<Image?>>
        val stamp: GenerationStamp
        synchronized(lock) {
            bumpOwnerGenLocked(owner)
            toCancel = cancelInFlightForOwnerLocked(owner)
            stamp = captureStampLocked(owner)
        }
        toCancel.forEach { it.cancel() }

        val bytesHash = sha256Hex(rawBytes)
        val decoded = withContext(decodeDispatcher) { decode(rawBytes) } ?: return null
        val stored = synchronized(lock) {
            if (!isCurrentLocked(owner, stamp)) return@synchronized false
            putMemoryLocked(key, decoded, bytesHash)
            true
        }
        if (!stored) return null
        bumpVersion()
        if (diskDir != null) {
            scope.launch(ioDispatcher) {
                writeDiskAndPruneOlderFiles(owner, file, rawBytes, stamp)
            }
        }
        return decoded
    }

    /**
     * Moves an already-cached photo for [ownerKey] to [newFileKey] without re-decoding or hitting
     * the host (used when a local crop-only or non-avatar update bumps `BotView.updatedAt`).
     */
    fun retagVersion(ownerKey: String, newFileKey: String): Boolean {
        val owner = ownerKey.trim()
        val targetFile = newFileKey.trim()
        if (owner.isEmpty() || targetFile.isEmpty()) return false
        val oldFileKey: String
        val stamp: GenerationStamp
        synchronized(lock) {
            val existing = latestByOwner[owner] ?: return false
            if (existing.fileKey == targetFile) return true
            oldFileKey = existing.fileKey
            stamp = captureStampLocked(owner)
            putMemoryLocked(
                key = BotAvatarCacheKey(owner, targetFile),
                image = existing.image,
                bytesHash = existing.bytesHash,
            )
        }
        bumpVersion()
        val dir = diskDir
        if (dir != null) {
            scope.launch(ioDispatcher) {
                retagDiskFile(dir, owner, oldFileKey, targetFile, stamp)
            }
        }
        return true
    }

    /** Marks transient failures matching [ownerPrefix] eligible for immediate retry without blinking. */
    fun retryUnreachable(ownerPrefix: String? = null): Boolean {
        var changed = false
        synchronized(lock) {
            for (entry in failures.entries) {
                if (entry.value.permanent) continue
                if (ownerPrefix != null && !entry.key.ownerKey.startsWith(ownerPrefix)) continue
                if (entry.value.retryAfterMs > 0L) {
                    entry.setValue(entry.value.copy(retryAfterMs = 0L))
                    changed = true
                }
            }
        }
        if (changed) {
            _retryEpoch.value = retryCounter.incrementAndGet()
        }
        return changed
    }

    /** Evicts all memory entries, in-flight requests, failure records, and disk files for [ownerKey]. */
    fun evictOwner(ownerKey: String) {
        val owner = ownerKey.trim()
        if (owner.isEmpty()) return
        val toCancel: List<Deferred<Image?>>
        val mutated: Boolean
        val stamp: GenerationStamp
        synchronized(lock) {
            bumpOwnerGenLocked(owner)
            stamp = captureStampLocked(owner)
            val removedMemory = memory.keys.removeAll { it.ownerKey == owner }
            val removedLatest = latestByOwner.remove(owner) != null
            val removedFailures = failures.keys.removeAll { it.ownerKey == owner }
            toCancel = cancelInFlightForOwnerLocked(owner)
            mutated = removedMemory || removedLatest || removedFailures || toCancel.isNotEmpty()
        }
        toCancel.forEach { it.cancel() }
        if (mutated) bumpVersion()
        val diskPrefix = ownerDiskPrefix(owner)
        val dir = diskDir
        if (dir != null) {
            scope.launch(ioDispatcher) {
                awaitPendingDiskClear()
                diskMutex.withLock {
                    deleteDiskFilesMatching(dir) { name ->
                        name.startsWith(diskPrefix) && synchronized(lock) {
                            isCurrentLocked(owner, stamp) && memory.keys.none { it.ownerKey == owner }
                        }
                    }
                }
            }
        }
    }

    /**
     * Evicts all memory entries, in-flight requests, failure records, and disk files whose owner
     * starts with [prefix] (e.g., `"bot:<hostId>:"`), including disk files for Bots that were
     * never loaded into memory during the current process.
     */
    fun evictOwnerPrefix(prefix: String) {
        val clean = prefix.trim()
        if (clean.isEmpty()) return
        val toCancel: List<Deferred<Image?>>
        val mutated: Boolean
        val expectedGlobalGen: Long
        val expectedPrefixGen: Long
        synchronized(lock) {
            bumpPrefixGenLocked(clean)
            expectedGlobalGen = globalGeneration
            expectedPrefixGen = prefixGenLocked(clean)
            val removedMemory = memory.keys.removeAll { it.ownerKey.startsWith(clean) }
            val removedLatest = latestByOwner.keys.removeAll { it.startsWith(clean) }
            val removedFailures = failures.keys.removeAll { it.ownerKey.startsWith(clean) }
            ownerGenerations.keys.removeAll { it.startsWith(clean) }
            toCancel = inFlight.entries
                .filter { it.key.ownerKey.startsWith(clean) }
                .map { it.value.deferred }
            inFlight.keys.removeAll { it.ownerKey.startsWith(clean) }
            mutated = removedMemory || removedLatest || removedFailures || toCancel.isNotEmpty()
        }
        toCancel.forEach { it.cancel() }
        if (mutated) bumpVersion()
        val diskPrefix = scopePrefixHash(clean)
        val dir = diskDir
        if (dir != null) {
            scope.launch(ioDispatcher) {
                awaitPendingDiskClear()
                diskMutex.withLock {
                    deleteDiskFilesMatching(dir) { name ->
                        name.startsWith(diskPrefix) && synchronized(lock) {
                            globalGeneration == expectedGlobalGen &&
                                prefixGenLocked(clean) == expectedPrefixGen &&
                                memory.keys.none { it.ownerKey.startsWith(clean) }
                        }
                    }
                }
            }
        }
    }

    /** Releases memory-only decoded bitmaps under memory pressure while keeping disk cache intact. */
    fun trimMemory() {
        val mutated = synchronized(lock) {
            val hadEntries = memory.isNotEmpty() || latestByOwner.isNotEmpty()
            memory.clear()
            latestByOwner.clear()
            hadEntries
        }
        if (mutated) {
            bumpVersion()
            _retryEpoch.value = retryCounter.incrementAndGet()
        }
    }

    fun clear() {
        val toCancel: List<Deferred<Image?>>
        val mutated: Boolean
        val expectedGlobalGen: Long
        val dir = diskDir
        val clearJob: Job?
        synchronized(lock) {
            globalGeneration += 1L
            expectedGlobalGen = globalGeneration
            ownerGenerations.clear()
            prefixGenerations.clear()
            mutated = memory.isNotEmpty() || latestByOwner.isNotEmpty() || failures.isNotEmpty() || inFlight.isNotEmpty()
            memory.clear()
            latestByOwner.clear()
            failures.clear()
            toCancel = inFlight.values.map { it.deferred }
            inFlight.clear()
            clearJob = if (dir != null) {
                val previousClear = pendingDiskClear
                scope.launch(ioDispatcher, start = CoroutineStart.LAZY) {
                    previousClear?.join()
                    diskMutex.withLock {
                        val shouldWipe = synchronized(lock) { globalGeneration == expectedGlobalGen }
                        if (!shouldWipe) return@withLock
                        deleteDiskFilesMatching(dir) { true }
                    }
                }.also { job ->
                    pendingDiskClear = job
                    job.invokeOnCompletion {
                        synchronized(lock) {
                            if (pendingDiskClear === job) {
                                pendingDiskClear = null
                            }
                        }
                    }
                }
            } else {
                null
            }
        }
        toCancel.forEach { it.cancel() }
        clearJob?.start()
        if (mutated) bumpVersion()
    }

    private suspend fun loadInternal(
        key: BotAvatarCacheKey,
        stamp: GenerationStamp,
        skipDisk: Boolean,
        fetch: suspend () -> BotAvatarFetchResult,
    ): Image? {
        if (!skipDisk) {
            val diskBytes = readDiskBytes(key.ownerKey, key.fileKey)
            if (diskBytes != null) {
                val bytesHash = sha256Hex(diskBytes)
                val decoded = withContext(decodeDispatcher) { decode(diskBytes) }
                if (decoded != null) {
                    val stored = synchronized(lock) {
                        if (!isCurrentLocked(key.ownerKey, stamp)) return@synchronized false
                        putMemoryLocked(key, decoded, bytesHash)
                        true
                    }
                    if (stored) bumpVersion()
                    return if (stored) decoded else null
                }
            }
        }

        val result = try {
            fetch()
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            BotAvatarFetchResult.Unreachable
        }

        return when (result) {
            is BotAvatarFetchResult.Bytes -> {
                if (result.data.isEmpty() || result.data.size > maxBytes) {
                    handleMissing(key, stamp, evictRetained = skipDisk)
                    return null
                }
                val newHash = sha256Hex(result.data)
                var stale = false
                val reused = synchronized(lock) {
                    if (!isCurrentLocked(key.ownerKey, stamp)) {
                        stale = true
                        return@synchronized null
                    }
                    val existing = latestByOwner[key.ownerKey]
                    if (existing != null && existing.bytesHash == newHash) {
                        putMemoryLocked(key, existing.image, newHash)
                        existing.image
                    } else {
                        null
                    }
                }
                if (stale) return null
                if (reused != null) {
                    bumpVersion()
                    writeDiskAndPruneOlderFiles(key.ownerKey, key.fileKey, result.data, stamp)
                    return reused
                }

                val decoded = withContext(decodeDispatcher) { decode(result.data) }
                if (decoded != null) {
                    val stored = synchronized(lock) {
                        if (!isCurrentLocked(key.ownerKey, stamp)) return@synchronized false
                        putMemoryLocked(key, decoded, newHash)
                        true
                    }
                    if (!stored) return null
                    bumpVersion()
                    writeDiskAndPruneOlderFiles(key.ownerKey, key.fileKey, result.data, stamp)
                    decoded
                } else {
                    handleMissing(key, stamp, evictRetained = skipDisk)
                    null
                }
            }
            BotAvatarFetchResult.Missing -> {
                handleMissing(key, stamp, evictRetained = true)
                null
            }
            BotAvatarFetchResult.Unreachable -> {
                recordFailure(key, stamp, permanent = false)
                null
            }
        }
    }

    private suspend fun handleMissing(
        key: BotAvatarCacheKey,
        stamp: GenerationStamp,
        evictRetained: Boolean,
    ) {
        val recorded = synchronized(lock) {
            if (!isCurrentLocked(key.ownerKey, stamp)) return@synchronized false
            if (evictRetained) {
                memory.keys.removeAll { it.ownerKey == key.ownerKey }
                latestByOwner.remove(key.ownerKey)
            }
            failures[key] = FailureEntry(retryAfterMs = nowMs() + missingBackoffMs, permanent = true)
            true
        }
        if (!recorded) return
        bumpVersion()
        if (evictRetained) {
            val dir = diskDir
            if (dir != null) {
                val diskPrefix = ownerDiskPrefix(key.ownerKey)
                withContext(ioDispatcher) {
                    awaitPendingDiskClear()
                    diskMutex.withLock {
                        deleteDiskFilesMatching(dir) { name ->
                            name.startsWith(diskPrefix) && synchronized(lock) {
                                isCurrentLocked(key.ownerKey, stamp) &&
                                    memory.keys.none { it.ownerKey == key.ownerKey }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun recordFailure(
        key: BotAvatarCacheKey,
        stamp: GenerationStamp,
        permanent: Boolean,
    ) {
        val backoff = if (permanent) missingBackoffMs else transientBackoffMs
        val recorded = synchronized(lock) {
            if (!isCurrentLocked(key.ownerKey, stamp)) return@synchronized false
            failures[key] = FailureEntry(retryAfterMs = nowMs() + backoff, permanent = permanent)
            true
        }
        if (recorded) bumpVersion()
    }

    private fun putMemoryLocked(key: BotAvatarCacheKey, image: Image, bytesHash: String?) {
        memory.keys.removeAll { it.ownerKey == key.ownerKey && it != key }
        failures.keys.removeAll { it.ownerKey == key.ownerKey }
        memory[key] = CachedEntry(image = image, bytesHash = bytesHash)
        latestByOwner[key.ownerKey] = OwnerPicture(fileKey = key.fileKey, image = image, bytesHash = bytesHash)
    }

    private fun cancelInFlightForOwnerLocked(ownerKey: String): List<Deferred<Image?>> {
        val cancelled = inFlight.entries
            .filter { it.key.ownerKey == ownerKey }
            .map { it.value.deferred }
        inFlight.keys.removeAll { it.ownerKey == ownerKey }
        return cancelled
    }

    private fun ownerGenLocked(ownerKey: String): Long = ownerGenerations[ownerKey] ?: 0L

    private fun bumpOwnerGenLocked(ownerKey: String) {
        ownerGenerations[ownerKey] = ownerGenLocked(ownerKey) + 1L
    }

    private fun prefixGenLocked(prefix: String): Long = prefixGenerations[prefix] ?: 0L

    private fun bumpPrefixGenLocked(prefix: String) {
        prefixGenerations[prefix] = prefixGenLocked(prefix) + 1L
    }

    private fun captureStampLocked(ownerKey: String): GenerationStamp = GenerationStamp(
        globalGen = globalGeneration,
        prefixGen = prefixGenLocked(scopePrefix(ownerKey)),
        ownerGen = ownerGenLocked(ownerKey),
    )

    private fun isCurrentLocked(ownerKey: String, stamp: GenerationStamp): Boolean =
        globalGeneration == stamp.globalGen &&
            prefixGenLocked(scopePrefix(ownerKey)) == stamp.prefixGen &&
            ownerGenLocked(ownerKey) == stamp.ownerGen

    private fun bumpVersion() {
        _version.value = versionCounter.incrementAndGet()
    }

    private suspend fun awaitPendingDiskClear() {
        while (true) {
            val pending = synchronized(lock) { pendingDiskClear } ?: return
            pending.join()
        }
    }

    private suspend fun readDiskBytes(ownerKey: String, fileKey: String): ByteArray? {
        val dir = diskDir ?: return null
        val file = File(dir, diskFileName(ownerKey, fileKey))
        return withContext(ioDispatcher) {
            awaitPendingDiskClear()
            diskMutex.withLock {
                if (!file.isFile) return@withLock null
                val modified = file.lastModified()
                if (modified <= 0L || nowMs() - modified >= diskTtlMs) return@withLock null
                val bytes = runCatching { file.readBytes() }.getOrNull() ?: return@withLock null
                if (bytes.isEmpty() || bytes.size > maxBytes) null else bytes
            }
        }
    }

    private suspend fun writeDiskAndPruneOlderFiles(
        ownerKey: String,
        fileKey: String,
        bytes: ByteArray,
        stamp: GenerationStamp,
    ) {
        val dir = diskDir ?: return
        val targetName = diskFileName(ownerKey, fileKey)
        val ownerPrefix = ownerDiskPrefix(ownerKey)
        val writtenAt = nowMs()
        withContext(ioDispatcher) {
            awaitPendingDiskClear()
            diskMutex.withLock {
                if (!synchronized(lock) { isCurrentLocked(ownerKey, stamp) }) {
                    return@withLock
                }
                runCatching {
                    if (!dir.exists()) dir.mkdirs()
                    val target = File(dir, targetName)
                    val tmp = File(dir, "$targetName.tmp.${System.nanoTime()}")
                    tmp.writeBytes(bytes)
                    tmp.setLastModified(writtenAt)
                    if (!tmp.renameTo(target)) {
                        target.writeBytes(bytes)
                        target.setLastModified(writtenAt)
                        tmp.delete()
                    }
                    if (!synchronized(lock) { isCurrentLocked(ownerKey, stamp) }) {
                        target.delete()
                    } else {
                        deleteDiskFilesMatching(dir) { name ->
                            name.startsWith(ownerPrefix) && name != targetName
                        }
                    }
                }
            }
        }
    }

    private suspend fun retagDiskFile(
        dir: File,
        ownerKey: String,
        oldFileKey: String,
        newFileKey: String,
        stamp: GenerationStamp,
    ) {
        val oldName = diskFileName(ownerKey, oldFileKey)
        val newName = diskFileName(ownerKey, newFileKey)
        if (oldName == newName) return
        val ownerPrefix = ownerDiskPrefix(ownerKey)
        val writtenAt = nowMs()
        awaitPendingDiskClear()
        diskMutex.withLock {
            if (!synchronized(lock) { isCurrentLocked(ownerKey, stamp) }) return@withLock
            runCatching {
                val oldFile = File(dir, oldName)
                if (!oldFile.isFile) return@runCatching
                val newFile = File(dir, newName)
                if (!oldFile.renameTo(newFile)) {
                    val bytes = oldFile.readBytes()
                    val tmp = File(dir, "$newName.tmp.${System.nanoTime()}")
                    tmp.writeBytes(bytes)
                    tmp.setLastModified(writtenAt)
                    if (!tmp.renameTo(newFile)) {
                        newFile.writeBytes(bytes)
                        tmp.delete()
                    }
                }
                newFile.setLastModified(writtenAt)
                if (!synchronized(lock) { isCurrentLocked(ownerKey, stamp) }) {
                    newFile.delete()
                } else {
                    deleteDiskFilesMatching(dir) { name ->
                        name.startsWith(ownerPrefix) && name != newName
                    }
                }
            }
        }
    }

    private fun deleteDiskFilesMatching(dir: File, predicate: (String) -> Boolean) {
        runCatching {
            val children = dir.listFiles() ?: return@runCatching
            for (child in children) {
                if (child.isFile && predicate(child.name)) {
                    child.delete()
                }
            }
        }
    }

    companion object {
        const val MAX_BOT_AVATAR_BYTES: Int = 2 * 1024 * 1024
        const val DEFAULT_DISK_TTL_MS: Long = 30L * 86_400_000L
        const val TRANSIENT_BACKOFF_MS: Long = 30_000L
        const val MISSING_BACKOFF_MS: Long = 10L * 60_000L

        internal fun scopePrefix(ownerKey: String): String {
            val lastColon = ownerKey.lastIndexOf(':')
            return if (lastColon >= 0) ownerKey.substring(0, lastColon + 1) else ""
        }

        internal fun scopePrefixHash(prefix: String): String =
            if (prefix.isEmpty()) "" else "${sha256Hex(prefix).take(12)}_"

        internal fun ownerDiskPrefix(ownerKey: String): String =
            "${scopePrefixHash(scopePrefix(ownerKey))}${sha256Hex(ownerKey).take(16)}_"

        internal fun diskFileName(ownerKey: String, fileKey: String): String =
            "${ownerDiskPrefix(ownerKey)}${sha256Hex(fileKey).take(32)}.img"

        private fun sha256Hex(value: String): String =
            sha256Hex(value.toByteArray(Charsets.UTF_8))

        private fun sha256Hex(bytes: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            val chars = CharArray(digest.size * 2)
            val hex = "0123456789abcdef"
            for (i in digest.indices) {
                val v = digest[i].toInt() and 0xFF
                chars[i * 2] = hex[v ushr 4]
                chars[i * 2 + 1] = hex[v and 0x0F]
            }
            return String(chars)
        }
    }
}

/** Extracts raw image bytes from a `data:image/...;base64,...` URI within [maxBytes]. */
internal fun extractBotAvatarDataUrlBytes(
    dataUrl: String,
    maxBytes: Int = BotAvatarImageStore.MAX_BOT_AVATAR_BYTES,
): ByteArray? {
    val trimmed = dataUrl.trim()
    val comma = trimmed.indexOf(',')
    if (comma <= 0) return null
    val header = trimmed.substring(0, comma)
    if (!header.startsWith("data:image/", ignoreCase = true)) return null
    if (!header.contains(";base64", ignoreCase = true)) return null
    return decodeBotAvatarBase64Bytes(trimmed.substring(comma + 1), maxBytes)
}

/** Decodes base64-encoded image bytes within [maxBytes], returning null when empty or oversized. */
internal fun decodeBotAvatarBase64Bytes(
    dataBase64: String,
    maxBytes: Int = BotAvatarImageStore.MAX_BOT_AVATAR_BYTES,
): ByteArray? {
    val encoded = dataBase64.trim()
    if (encoded.isEmpty()) return null
    if (encoded.length > (maxBytes / 3 + 4) * 4 + 256) return null
    val bytes = runCatching { Base64.getMimeDecoder().decode(encoded) }.getOrNull() ?: return null
    if (bytes.isEmpty() || bytes.size > maxBytes) return null
    return bytes
}

/** Largest SVG drawn, the host's own limit for a pack image. */
internal const val BOT_AVATAR_SVG_MAX_BYTES: Int = 128 * 1024

/** Side an SVG avatar is drawn to; the largest one on screen is under 100 dp. */
private const val BOT_AVATAR_SVG_SIDE_PX: Int = 384

/** Whether [bytes] are markup rather than a raster image, none of which starts with `<`. */
private fun isMarkup(bytes: ByteArray): Boolean {
    val start = if (bytes.size > 2 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()) 3 else 0
    for (i in start until bytes.size) {
        val char = bytes[i].toInt()
        if (char == ' '.code || char in 9..13) continue
        return char == '<'.code
    }
    return false
}

/**
 * Reads an avatar that is an SVG. One comes from an avatar pack and is not trusted: it goes through
 * the allowlist parser of the project icons, which refuses scripts, embedded pages and entities, and
 * drops references that leave the file. Only shapes are drawn, so nothing runs and nothing is fetched.
 */
internal fun parseBotAvatarSvg(bytes: ByteArray): ParsedProjectIconSvg? =
    ProjectIconSvgParser.parse(bytes, BOT_AVATAR_SVG_MAX_BYTES)

private fun decodeBotAvatarPicture(bytes: ByteArray): ImageBitmap? =
    if (isMarkup(bytes)) {
        parseBotAvatarSvg(bytes)?.let { rasterizeProjectIconSvg(it, BOT_AVATAR_SVG_SIDE_PX) }
    } else {
        decodeAvatarBitmap(bytes)
    }

/** Process-wide registry for the decoded pictures of uploaded and pack avatars. */
internal object BotAvatarRegistry {
    const val CACHE_DIR: String = "bot_avatars"

    private val backgroundScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    internal var store: BotAvatarImageStore<ImageBitmap> = createDefaultStore()
        private set

    private fun createDefaultStore(): BotAvatarImageStore<ImageBitmap> = BotAvatarImageStore(
        maxMemoryEntries = 64,
        scope = backgroundScope,
        decode = ::decodeBotAvatarPicture,
    )

    internal fun installForTest(testStore: BotAvatarImageStore<ImageBitmap>) {
        store = testStore
    }

    internal fun resetForTest() {
        store.clear()
        store = createDefaultStore()
    }

    val version: StateFlow<Long> get() = store.version
    val retryEpoch: StateFlow<Long> get() = store.retryEpoch

    fun attach(cacheDir: File) {
        store.attachDiskDir(File(cacheDir, CACHE_DIR))
    }

    fun hostPrefix(hostId: String): String = "bot:$hostId:"

    fun ownerKey(hostId: String, botId: String): String = "${hostPrefix(hostId)}$botId"

    fun resolve(hostId: String, botId: String, versionKey: String): BotAvatarLoadState<ImageBitmap> =
        store.resolve(ownerKey(hostId, botId), versionKey)

    suspend fun load(host: HostModel, botId: String, versionKey: String): ImageBitmap? {
        val cleanKey = versionKey.trim()
        if (cleanKey.isEmpty()) return null
        return store.load(ownerKey(host.id, botId), cleanKey) {
            host.readBotAvatarResult(botId)
        }
    }

    suspend fun revalidate(host: HostModel, botId: String, versionKey: String): ImageBitmap? {
        val cleanKey = versionKey.trim()
        if (cleanKey.isEmpty()) return null
        return store.revalidate(ownerKey(host.id, botId), cleanKey) {
            host.readBotAvatarResult(botId)
        }
    }

    fun warmFromDisk(hostId: String, botId: String, versionKey: String) {
        val cleanKey = versionKey.trim()
        if (cleanKey.isEmpty()) return
        store.launchWarmFromDisk(ownerKey(hostId, botId), cleanKey)
    }

    fun retagVersion(hostId: String, botId: String, newVersionKey: String): Boolean {
        val cleanKey = newVersionKey.trim()
        if (cleanKey.isEmpty()) return false
        return store.retagVersion(ownerKey(hostId, botId), cleanKey)
    }

    suspend fun seedBase64(hostId: String, botId: String, versionKey: String, dataBase64: String): Boolean {
        val cleanKey = versionKey.trim()
        if (cleanKey.isEmpty()) return false
        val bytes = withContext(Dispatchers.Default) { decodeBotAvatarBase64Bytes(dataBase64) }
            ?: return false
        return store.seed(ownerKey(hostId, botId), cleanKey, bytes) != null
    }

    fun evictBot(hostId: String, botId: String) {
        store.evictOwner(ownerKey(hostId, botId))
    }

    fun evictHost(hostId: String) {
        store.evictOwnerPrefix(hostPrefix(hostId))
    }

    fun retryUnreachable(hostId: String) {
        store.retryUnreachable(ownerPrefix = hostPrefix(hostId))
    }

    fun trimMemory() {
        store.trimMemory()
    }

    fun clear() {
        store.clear()
    }
}
