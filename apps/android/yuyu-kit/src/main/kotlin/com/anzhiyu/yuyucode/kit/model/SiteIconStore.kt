package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.pow

/** The outcome of asking Google's favicon service for one site host. */
sealed class SiteIconFetchResult {
    /** The service returned a valid icon payload. */
    data class Icon(val bytes: ByteArray) : SiteIconFetchResult() {
        override fun equals(other: Any?): Boolean =
            this === other || (other is Icon && bytes.contentEquals(other.bytes))

        override fun hashCode(): Int = bytes.contentHashCode()
    }

    /** The service answered without a usable icon (404, non-image, oversized, or undecodable). */
    data object Missing : SiteIconFetchResult()

    /** The service could not be reached (network error or timeout); not persisted to disk. */
    data object Unreachable : SiteIconFetchResult()
}

/**
 * Fetches and caches site icon bytes per candidate host, trying a link's full host first and
 * falling back to its registrable domain when the full host has no icon.
 */
class SiteIconStore(
    private val folder: File?,
    private val maxBytes: Int = MAX_BYTES,
    private val keptForMs: Long = KEPT_FOR_MS,
    private val noneKeptForMs: Long = NONE_KEPT_FOR_MS,
    private val retryBaseMs: Long = RETRY_BASE_MS,
    private val retryMaxMs: Long = RETRY_MAX_MS,
    private val maxMemoryEntries: Int = MAX_MEMORY_ENTRIES,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val validate: (ByteArray) -> Boolean = { it.isNotEmpty() },
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val fetch: suspend (String) -> SiteIconFetchResult,
    private val allowed: () -> Boolean = { true },
) {
    private data class CachedIcon(val bytes: ByteArray, val expiresAtMs: Long)
    private data class Failure(val atMs: Long, val count: Int)

    private sealed class DiskEntry {
        data class Icon(val bytes: ByteArray, val expiresAtMs: Long) : DiskEntry()
        data class Missing(val untilMs: Long) : DiskEntry()
    }

    private sealed class Outcome {
        data class CachedIcon(val bytes: ByteArray, val expiresAtMs: Long) : Outcome()
        data class CachedMissing(val untilMs: Long) : Outcome()
        data class FetchedIcon(val bytes: ByteArray, val atMs: Long) : Outcome()
        data class FetchedMissing(val atMs: Long) : Outcome()
        data class Unreachable(val atMs: Long) : Outcome()
    }

    private val mutex = Mutex()
    private val cached = LinkedHashMap<String, CachedIcon>(16, 0.75f, true)
    private val missingUntil = HashMap<String, Long>()
    private val failed = HashMap<String, Failure>()
    private val inFlight = HashMap<String, Deferred<ByteArray?>>()
    private var generation = 0

    /**
     * Loads icon bytes for [link], trying its full host first and falling back to its registrable
     * domain when the full host has no icon. Returns null when no candidate yields an icon.
     */
    suspend fun load(link: String): ByteArray? {
        if (!allowed()) return null
        val candidates = SiteIcon.sites(link)
        if (candidates.isEmpty()) return null
        val gen = mutex.withLock { generation }
        for (candidate in candidates) {
            val data = loadCandidate(candidate, gen)
            if (data != null) {
                return if (mutex.withLock { generation == gen }) data else null
            }
            if (mutex.withLock { generation != gen }) return null
        }
        return null
    }

    /** Returns an already-cached icon synchronously if present and unexpired, without I/O. */
    fun peekCached(link: String): ByteArray? {
        val candidates = SiteIcon.sites(link)
        if (candidates.isEmpty()) return null
        val now = nowMs()
        return synchronized(this) {
            for (candidate in candidates) {
                val entry = cached[candidate] ?: continue
                if (now < entry.expiresAtMs) return@synchronized entry.bytes
            }
            null
        }
    }

    /** Forgets all cached icons, negative cache entries, and failure backoff, and cancels in-flight loads. */
    suspend fun clear() {
        val tasks = mutex.withLock {
            generation += 1
            val pending = inFlight.values.toList()
            inFlight.clear()
            synchronized(this) {
                cached.clear()
            }
            missingUntil.clear()
            failed.clear()
            pending
        }
        tasks.forEach { it.cancel() }
    }

    private suspend fun loadCandidate(candidate: String, gen: Int): ByteArray? {
        val deferred: Deferred<ByteArray?> = mutex.withLock {
            val current = nowMs()
            synchronized(this) {
                val entry = cached[candidate]
                if (entry != null) {
                    if (current < entry.expiresAtMs) {
                        return entry.bytes
                    }
                    cached.remove(candidate)
                }
            }
            missingUntil[candidate]?.let { until ->
                if (current < until) return null
                missingUntil.remove(candidate)
            }
            inFlight[candidate]?.let { return@withLock it }
            failed[candidate]?.let { failure ->
                if (current - failure.atMs < retryDelayMs(failure.count)) {
                    return null
                }
            }
            if (!allowed()) return null
            val source = SiteIcon.serviceUrlForSite(candidate) ?: return null
            val file = folder?.let { File(it, candidate) }

            val task = scope.async {
                val checkTime = nowMs()
                val disk = if (file != null) {
                    readDiskCache(
                        file = file,
                        nowMs = checkTime,
                        maxBytes = maxBytes,
                        keptForMs = keptForMs,
                        noneKeptForMs = noneKeptForMs,
                        validate = validate,
                    )
                } else {
                    null
                }
                val outcome = if (disk != null) {
                    when (disk) {
                        is DiskEntry.Icon -> Outcome.CachedIcon(disk.bytes, disk.expiresAtMs)
                        is DiskEntry.Missing -> Outcome.CachedMissing(disk.untilMs)
                    }
                } else {
                    val result = fetch(source)
                    val doneTime = nowMs()
                    when (result) {
                        is SiteIconFetchResult.Icon -> {
                            if (result.bytes.isNotEmpty() && result.bytes.size <= maxBytes && validate(result.bytes)) {
                                Outcome.FetchedIcon(result.bytes, doneTime)
                            } else {
                                Outcome.FetchedMissing(doneTime)
                            }
                        }
                        SiteIconFetchResult.Missing -> Outcome.FetchedMissing(doneTime)
                        SiteIconFetchResult.Unreachable -> Outcome.Unreachable(doneTime)
                    }
                }
                finishCandidate(candidate, gen, outcome)
            }
            inFlight[candidate] = task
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

    private suspend fun finishCandidate(candidate: String, gen: Int, outcome: Outcome): ByteArray? = mutex.withLock {
        if (generation != gen) return@withLock null
        inFlight.remove(candidate)
        when (outcome) {
            is Outcome.CachedIcon -> {
                failed.remove(candidate)
                missingUntil.remove(candidate)
                rememberIcon(candidate, outcome.bytes, outcome.expiresAtMs)
                outcome.bytes
            }
            is Outcome.CachedMissing -> {
                failed.remove(candidate)
                missingUntil[candidate] = outcome.untilMs
                null
            }
            is Outcome.FetchedIcon -> {
                failed.remove(candidate)
                missingUntil.remove(candidate)
                rememberIcon(candidate, outcome.bytes, outcome.atMs + keptForMs)
                folder?.let { writeDiskCache(outcome.bytes, candidate, it, outcome.atMs) }
                outcome.bytes
            }
            is Outcome.FetchedMissing -> {
                failed.remove(candidate)
                missingUntil[candidate] = outcome.atMs + noneKeptForMs
                folder?.let { writeDiskCache(ByteArray(0), candidate, it, outcome.atMs) }
                null
            }
            is Outcome.Unreachable -> {
                val count = (failed[candidate]?.count ?: 0) + 1
                failed[candidate] = Failure(atMs = outcome.atMs, count = count)
                null
            }
        }
    }

    private fun rememberIcon(candidate: String, bytes: ByteArray, expiresAtMs: Long) {
        synchronized(this) {
            cached[candidate] = CachedIcon(bytes, expiresAtMs)
            while (cached.size > maxMemoryEntries) {
                val oldest = cached.entries.firstOrNull()?.key ?: break
                cached.remove(oldest)
            }
        }
    }

    private fun retryDelayMs(failures: Int): Long {
        val exponent = (failures - 1).coerceAtLeast(0).toDouble()
        return min((retryBaseMs * 2.0.pow(exponent)).toLong(), retryMaxMs)
    }

    companion object {
        /** Largest icon payload kept, matching desktop and iOS (16 KiB). */
        const val MAX_BYTES: Int = 16 * 1024

        /** How long a fetched icon is kept on disk and in memory (30 days). */
        const val KEPT_FOR_MS: Long = 30L * 86_400_000L

        /** How long a missing-icon answer (e.g. 404) is kept per candidate host (1 day). */
        const val NONE_KEPT_FOR_MS: Long = 86_400_000L

        /** Initial wait before retrying a candidate host after a transient transport failure (30 s). */
        const val RETRY_BASE_MS: Long = 30_000L

        /** Maximum backoff wait for repeated transient transport failures (10 min). */
        const val RETRY_MAX_MS: Long = 10L * 60_000L

        /** Maximum number of icon payloads held in memory at once. */
        const val MAX_MEMORY_ENTRIES: Int = 200

        /** Default OkHttp client configured with conservative timeouts for favicon fetches. */
        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(6, TimeUnit.SECONDS)
            .callTimeout(10, TimeUnit.SECONDS)
            .followRedirects(true)
            .build()

        /**
         * Builds an OkHttp-backed fetcher accepting only HTTP 200 image payloads within
         * [maxBytes] and passing [validate].
         */
        fun okHttpFetcher(
            client: OkHttpClient = defaultHttpClient(),
            maxBytes: Int = MAX_BYTES,
            validate: (ByteArray) -> Boolean = { it.isNotEmpty() },
        ): suspend (String) -> SiteIconFetchResult = { url ->
            withContext(Dispatchers.IO) {
                try {
                    val req = Request.Builder().url(url).get().build()
                    client.newCall(req).execute().use { response ->
                        val status = response.code
                        val contentType = response.header("Content-Type")?.lowercase() ?: ""
                        if (status != 200 || !contentType.startsWith("image/")) {
                            return@use SiteIconFetchResult.Missing
                        }
                        val body = response.body ?: return@use SiteIconFetchResult.Missing
                        val bytes = body.bytes()
                        if (bytes.isEmpty() || bytes.size > maxBytes || !validate(bytes)) {
                            return@use SiteIconFetchResult.Missing
                        }
                        SiteIconFetchResult.Icon(bytes)
                    }
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    SiteIconFetchResult.Unreachable
                }
            }
        }

        private fun readDiskCache(
            file: File,
            nowMs: Long,
            maxBytes: Int,
            keptForMs: Long,
            noneKeptForMs: Long,
            validate: (ByteArray) -> Boolean,
        ): DiskEntry? {
            if (!file.isFile) return null
            val modified = file.lastModified()
            if (modified <= 0L) return null
            val bytes = runCatching { file.readBytes() }.getOrNull() ?: return null
            val age = nowMs - modified
            if (bytes.isEmpty()) {
                return if (age < noneKeptForMs) DiskEntry.Missing(untilMs = modified + noneKeptForMs) else null
            }
            if (age >= keptForMs || bytes.size > maxBytes || !validate(bytes)) return null
            return DiskEntry.Icon(bytes = bytes, expiresAtMs = modified + keptForMs)
        }

        private fun writeDiskCache(bytes: ByteArray, candidate: String, folder: File, modifiedAtMs: Long) {
            runCatching {
                if (!folder.exists()) folder.mkdirs()
                val target = File(folder, candidate)
                val tmp = File(folder, "$candidate.tmp.${System.nanoTime()}")
                tmp.writeBytes(bytes)
                tmp.setLastModified(modifiedAtMs)
                if (!tmp.renameTo(target)) {
                    target.writeBytes(bytes)
                    target.setLastModified(modifiedAtMs)
                    tmp.delete()
                }
            }
        }
    }
}
