package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.ui.graphics.ImageBitmap
import com.anzhiyu.yuyucode.android.app.HostModel
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Cache key pairing a Bot owner (`bot:<hostId>:<botId>`) with a specific uploaded file key. */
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

/** Result of reading a Bot's custom uploaded avatar from its host. */
internal sealed interface BotAvatarFetchResult {
    data class Bytes(val data: ByteArray) : BotAvatarFetchResult {
        override fun equals(other: Any?): Boolean =
            this === other || (other is Bytes && data.contentEquals(other.data))

        override fun hashCode(): Int = data.contentHashCode()
    }

    /** The Bot has no custom avatar or the payload is invalid/oversized. */
    data object Missing : BotAvatarFetchResult

    /** The host is offline or the RPC failed transiently; retry on reconnect. */
    data object Unreachable : BotAvatarFetchResult
}

/**
 * Memory and disk cache for custom uploaded Bot avatars (`BotAvatar.Image`).
 *
 * - Cached bitmaps resolve synchronously on the first frame across screens, sizes, list scrolls,
 *   and crop-only updates.
 * - Replacing a Bot's photo keeps the previous bitmap visible until the replacement decodes, and
 *   uploading a new photo seeds the cache immediately without an extra host round-trip.
 * - Disk persistence lets cached Bot photos load on restart even while the host is offline.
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
    private data class OwnerPicture<Image : Any>(
        val fileKey: String,
        val image: Image,
    )

    private data class FailureEntry(
        val retryAfterMs: Long,
        val permanent: Boolean,
    )

    private val lock = Any()

    @Volatile
    private var diskDir: File? = initialDiskDir

    private val memory = object : LinkedHashMap<BotAvatarCacheKey, Image>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<BotAvatarCacheKey, Image>?): Boolean =
            size > maxMemoryEntries
    }

    private val latestByOwner = HashMap<String, OwnerPicture<Image>>()
    private val failures = HashMap<BotAvatarCacheKey, FailureEntry>()
    private val inFlight = HashMap<BotAvatarCacheKey, Deferred<Image?>>()
    private val ownerGenerations = HashMap<String, Long>()
    private var globalGeneration: Long = 0L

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
            memory[key]?.let { return@synchronized BotAvatarLoadState.Ready(it, file) }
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
        return synchronized(lock) { memory[BotAvatarCacheKey(owner, file)] }
    }

    /** Hydrates a cached photo from disk into memory without querying the host. */
    suspend fun warmFromDisk(ownerKey: String, fileKey: String): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty()) return null
        val key = BotAvatarCacheKey(owner, file)
        val (startGlobalGen, startOwnerGen) = synchronized(lock) {
            memory[key]?.let { return it }
            globalGeneration to ownerGenLocked(owner)
        }
        val bytes = readDiskBytes(owner, file) ?: return null
        val decoded = withContext(decodeDispatcher) { decode(bytes) } ?: return null
        val stored = synchronized(lock) {
            if (!isCurrentLocked(owner, startGlobalGen, startOwnerGen)) return@synchronized false
            putMemoryLocked(key, decoded)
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
            memory[key]?.let { return it }
            inFlight[key]?.let { return@synchronized it }
            val failure = failures[key]
            if (failure != null && nowMs() < failure.retryAfterMs) {
                return null
            }
            val startGlobalGen = globalGeneration
            val startOwnerGen = ownerGenLocked(owner)
            var created: Deferred<Image?>? = null
            val task = scope.async {
                try {
                    loadInternal(key, startGlobalGen, startOwnerGen, fetch)
                } finally {
                    synchronized(lock) {
                        if (inFlight[key] === created) {
                            inFlight.remove(key)
                        }
                    }
                }
            }
            created = task
            inFlight[key] = task
            task
        }

        return try {
            deferred.await()
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            null
        }
    }

    /**
     * Immediately populates memory and disk cache with freshly uploaded image [rawBytes] so the
     * UI renders the updated photo on frame 1 without flashing or issuing a follow-up RPC.
     */
    suspend fun seed(ownerKey: String, fileKey: String, rawBytes: ByteArray): Image? {
        val owner = ownerKey.trim()
        val file = fileKey.trim()
        if (owner.isEmpty() || file.isEmpty() || rawBytes.isEmpty() || rawBytes.size > maxBytes) {
            return null
        }
        val key = BotAvatarCacheKey(owner, file)
        val (startGlobalGen, startOwnerGen) = synchronized(lock) {
            globalGeneration to ownerGenLocked(owner)
        }
        val decoded = withContext(decodeDispatcher) { decode(rawBytes) } ?: return null
        val stored = synchronized(lock) {
            if (!isCurrentLocked(owner, startGlobalGen, startOwnerGen)) return@synchronized false
            putMemoryLocked(key, decoded)
            true
        }
        if (!stored) return null
        bumpVersion()
        writeDiskAndPruneOlderFiles(owner, file, rawBytes, startGlobalGen, startOwnerGen)
        return decoded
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
        val expectedOwnerGen: Long
        synchronized(lock) {
            bumpOwnerGenLocked(owner)
            expectedOwnerGen = ownerGenLocked(owner)
            val removedMemory = memory.keys.removeAll { it.ownerKey == owner }
            val removedLatest = latestByOwner.remove(owner) != null
            val removedFailures = failures.keys.removeAll { it.ownerKey == owner }
            toCancel = inFlight.entries
                .filter { it.key.ownerKey == owner }
                .map { it.value }
            inFlight.keys.removeAll { it.ownerKey == owner }
            mutated = removedMemory || removedLatest || removedFailures || toCancel.isNotEmpty()
        }
        toCancel.forEach { it.cancel() }
        if (mutated) bumpVersion()
        val prefix = ownerFilePrefix(owner)
        val dir = diskDir
        if (dir != null) {
            scope.launch(ioDispatcher) {
                deleteDiskFilesMatching(dir) { name ->
                    name.startsWith(prefix) && synchronized(lock) {
                        ownerGenLocked(owner) == expectedOwnerGen &&
                            memory.keys.none { it.ownerKey == owner }
                    }
                }
            }
        }
    }

    fun clear() {
        val toCancel: List<Deferred<Image?>>
        val mutated: Boolean
        val expectedGlobalGen: Long
        synchronized(lock) {
            globalGeneration += 1L
            expectedGlobalGen = globalGeneration
            ownerGenerations.clear()
            mutated = memory.isNotEmpty() || latestByOwner.isNotEmpty() || failures.isNotEmpty() || inFlight.isNotEmpty()
            memory.clear()
            latestByOwner.clear()
            failures.clear()
            toCancel = inFlight.values.toList()
            inFlight.clear()
        }
        toCancel.forEach { it.cancel() }
        if (mutated) bumpVersion()
        val dir = diskDir
        if (dir != null) {
            scope.launch(ioDispatcher) {
                deleteDiskFilesMatching(dir) {
                    synchronized(lock) { globalGeneration == expectedGlobalGen && memory.isEmpty() }
                }
            }
        }
    }

    private suspend fun loadInternal(
        key: BotAvatarCacheKey,
        startGlobalGen: Long,
        startOwnerGen: Long,
        fetch: suspend () -> BotAvatarFetchResult,
    ): Image? {
        val diskBytes = readDiskBytes(key.ownerKey, key.fileKey)
        if (diskBytes != null) {
            val decoded = withContext(decodeDispatcher) { decode(diskBytes) }
            if (decoded != null) {
                val stored = synchronized(lock) {
                    if (!isCurrentLocked(key.ownerKey, startGlobalGen, startOwnerGen)) return@synchronized false
                    putMemoryLocked(key, decoded)
                    true
                }
                if (stored) bumpVersion()
                return if (stored) decoded else null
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
                val decoded = if (result.data.isNotEmpty() && result.data.size <= maxBytes) {
                    withContext(decodeDispatcher) { decode(result.data) }
                } else {
                    null
                }
                if (decoded != null) {
                    val stored = synchronized(lock) {
                        if (!isCurrentLocked(key.ownerKey, startGlobalGen, startOwnerGen)) return@synchronized false
                        putMemoryLocked(key, decoded)
                        true
                    }
                    if (!stored) return null
                    bumpVersion()
                    writeDiskAndPruneOlderFiles(
                        key.ownerKey,
                        key.fileKey,
                        result.data,
                        startGlobalGen,
                        startOwnerGen,
                    )
                    decoded
                } else {
                    recordFailure(key, startGlobalGen, startOwnerGen, permanent = true)
                    null
                }
            }
            BotAvatarFetchResult.Missing -> {
                recordFailure(key, startGlobalGen, startOwnerGen, permanent = true)
                null
            }
            BotAvatarFetchResult.Unreachable -> {
                recordFailure(key, startGlobalGen, startOwnerGen, permanent = false)
                null
            }
        }
    }

    private fun recordFailure(
        key: BotAvatarCacheKey,
        startGlobalGen: Long,
        startOwnerGen: Long,
        permanent: Boolean,
    ) {
        val backoff = if (permanent) missingBackoffMs else transientBackoffMs
        val recorded = synchronized(lock) {
            if (!isCurrentLocked(key.ownerKey, startGlobalGen, startOwnerGen)) return@synchronized false
            failures[key] = FailureEntry(retryAfterMs = nowMs() + backoff, permanent = permanent)
            true
        }
        if (recorded) bumpVersion()
    }

    private fun putMemoryLocked(key: BotAvatarCacheKey, image: Image) {
        memory[key] = image
        latestByOwner[key.ownerKey] = OwnerPicture(fileKey = key.fileKey, image = image)
        failures.remove(key)
    }

    private fun ownerGenLocked(ownerKey: String): Long = ownerGenerations[ownerKey] ?: 0L

    private fun bumpOwnerGenLocked(ownerKey: String) {
        ownerGenerations[ownerKey] = ownerGenLocked(ownerKey) + 1L
    }

    private fun isCurrentLocked(ownerKey: String, startGlobalGen: Long, startOwnerGen: Long): Boolean =
        globalGeneration == startGlobalGen && ownerGenLocked(ownerKey) == startOwnerGen

    private fun bumpVersion() {
        _version.value = versionCounter.incrementAndGet()
    }

    private suspend fun readDiskBytes(ownerKey: String, fileKey: String): ByteArray? {
        val dir = diskDir ?: return null
        val file = File(dir, diskFileName(ownerKey, fileKey))
        return withContext(ioDispatcher) {
            if (!file.isFile) return@withContext null
            val modified = file.lastModified()
            if (modified <= 0L || nowMs() - modified >= diskTtlMs) return@withContext null
            val bytes = runCatching { file.readBytes() }.getOrNull() ?: return@withContext null
            if (bytes.isEmpty() || bytes.size > maxBytes) null else bytes
        }
    }

    private suspend fun writeDiskAndPruneOlderFiles(
        ownerKey: String,
        fileKey: String,
        bytes: ByteArray,
        startGlobalGen: Long,
        startOwnerGen: Long,
    ) {
        val dir = diskDir ?: return
        val targetName = diskFileName(ownerKey, fileKey)
        val ownerPrefix = ownerFilePrefix(ownerKey)
        val writtenAt = nowMs()
        withContext(ioDispatcher) {
            if (!synchronized(lock) { isCurrentLocked(ownerKey, startGlobalGen, startOwnerGen) }) {
                return@withContext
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
                if (!synchronized(lock) { isCurrentLocked(ownerKey, startGlobalGen, startOwnerGen) }) {
                    target.delete()
                } else {
                    deleteDiskFilesMatching(dir) { name ->
                        name.startsWith(ownerPrefix) && name != targetName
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

        internal fun ownerFilePrefix(ownerKey: String): String = "${sha256Hex(ownerKey).take(16)}_"

        internal fun diskFileName(ownerKey: String, fileKey: String): String =
            "${ownerFilePrefix(ownerKey)}${sha256Hex(fileKey).take(32)}.img"

        private fun sha256Hex(value: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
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

/** Process-wide registry for decoded custom Bot photo avatars. */
internal object BotAvatarRegistry {
    const val CACHE_DIR: String = "bot_avatars"

    private val backgroundScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    internal val store = BotAvatarImageStore<ImageBitmap>(
        maxMemoryEntries = 64,
        scope = backgroundScope,
        decode = { bytes -> decodeAvatarBitmap(bytes) },
    )

    val version: StateFlow<Long> get() = store.version
    val retryEpoch: StateFlow<Long> get() = store.retryEpoch

    fun attach(cacheDir: File) {
        store.attachDiskDir(File(cacheDir, CACHE_DIR))
    }

    fun ownerKey(hostId: String, botId: String): String = "bot:$hostId:$botId"

    fun resolve(hostId: String, botId: String, file: String): BotAvatarLoadState<ImageBitmap> =
        store.resolve(ownerKey(hostId, botId), file)

    suspend fun load(host: HostModel, botId: String, file: String): ImageBitmap? {
        val cleanFile = file.trim()
        if (cleanFile.isEmpty()) return null
        return store.load(ownerKey(host.id, botId), cleanFile) {
            host.readBotAvatarResult(botId)
        }
    }

    fun warmFromDisk(hostId: String, botId: String, file: String) {
        val cleanFile = file.trim()
        if (cleanFile.isEmpty()) return
        val owner = ownerKey(hostId, botId)
        if (store.peek(owner, cleanFile) != null) return
        backgroundScope.launch {
            store.warmFromDisk(owner, cleanFile)
        }
    }

    suspend fun seedBase64(hostId: String, botId: String, file: String, dataBase64: String) {
        val bytes = decodeBotAvatarBase64Bytes(dataBase64) ?: return
        store.seed(ownerKey(hostId, botId), file, bytes)
    }

    fun evictBot(hostId: String, botId: String) {
        store.evictOwner(ownerKey(hostId, botId))
    }

    fun retryUnreachable(hostId: String) {
        store.retryUnreachable(ownerPrefix = "bot:$hostId:")
    }

    fun clear() {
        store.clear()
    }
}
