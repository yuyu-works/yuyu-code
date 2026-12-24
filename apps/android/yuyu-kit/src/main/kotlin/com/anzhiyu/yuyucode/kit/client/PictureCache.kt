package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/**
 * The pictures this device sent to a host or fetched from it, kept on disk so that each comes over
 * the network at most once, after a restart too.
 *
 * A picture's file is named by the SHA-256 of its bytes, which is the host's name for it as well,
 * and what is read is checked against that name, so a damaged file counts as none. The folders of
 * all hosts share one limit, and the pictures looked at longest ago go first. An index beside the
 * files says which unsent attachments and which sessions use each picture; one that nothing uses
 * any more is deleted.
 */
class PictureCache(
    /** The host's folder; without one nothing is kept. */
    val folder: File? = null,
    private val limitBytes: Long = DEFAULT_LIMIT_BYTES,
    /** The folders holding the hosts' folders that share the limit. */
    private val sharingLimit: () -> List<File> = { listOfNotNull(folder?.parentFile) },
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    @Serializable
    private data class Picture(
        /** The attachments holding it that were not sent yet. */
        val unsent: Set<String> = emptySet(),
        /** The sessions it was sent or opened in. */
        val sessions: Set<String> = emptySet(),
    )

    @Serializable
    private data class Index(
        /** Who uses each picture, by the name of its file. */
        val pictures: Map<String, Picture> = emptyMap(),
        /**
         * Each attachment's picture, by the attachment's id. It outlives the sending, since a
         * message taken back to edit brings its attachments along.
         */
        val attachments: Map<String, String> = emptyMap(),
    ) {
        fun using(hash: String, change: (Picture) -> Picture): Index =
            copy(pictures = pictures + (hash to change(pictures[hash] ?: Picture())))
    }

    /** How many times everything was deleted. */
    private val clearings = AtomicLong()

    private val deletions = registryFor(folder)

    @Volatile
    private var stopped = false

    // ------------------------------------------------------------------------
    // Reading
    // ------------------------------------------------------------------------

    /** The picture of an attachment this device added or read, or null when it is not here. */
    suspend fun bytes(attachmentId: String): ByteArray? = reading { folder ->
        index(folder)?.attachments?.get(attachmentId)?.let { read(it, folder) }
    }

    /** The picture the host names [hash], or null when it is not here. [sessionId] uses it from now on. */
    suspend fun bytes(hash: String, sessionId: String): ByteArray? = reading { folder ->
        read(hash, folder)?.also {
            update(folder) { index ->
                if (isDeleted(sessionId)) index
                else index.using(hash) { it.copy(sessions = it.sessions + sessionId) }
            }
        }
    }

    /** Tracks a host operation so deletion can reject a late picture association without retaining old IDs. */
    internal fun beginSessionUse(sessionId: String) = synchronized(deletions) {
        deletions.uses[sessionId] = (deletions.uses[sessionId] ?: 0) + 1
    }

    internal fun finishSessionUse(sessionId: String) {
        synchronized(deletions) {
            val remaining = (deletions.uses[sessionId] ?: 1) - 1
            if (remaining <= 0) deletions.uses.remove(sessionId) else deletions.uses[sessionId] = remaining
        }
        scope.launch { pruneDeletedSessions() }
    }

    internal val retainedDeletedSessionCount: Int get() = synchronized(deletions) {
        deletions.permanent.size + deletions.temporary.count { it !in deletions.permanent }
    }

    // ------------------------------------------------------------------------
    // Keeping
    // ------------------------------------------------------------------------

    /** What [keep] is given back: a picture on its way when everything was deleted is not kept. */
    val clearing: Long get() = clearings.get()

    /** Keeps the picture of an unsent attachment, once the host took its bytes or answered with them. */
    fun keep(bytes: ByteArray, attachmentId: String, since: Long) {
        store(bytes, expecting = null, since) { index, hash ->
            index.copy(attachments = index.attachments + (attachmentId to hash))
                .using(hash) { it.copy(unsent = it.unsent + attachmentId) }
        }
    }

    /** Keeps the picture the host answered with for [hash], unless its bytes say it is another one. */
    fun keep(bytes: ByteArray, hash: String, sessionId: String, since: Long) {
        store(bytes, expecting = hash, since, sessionId = sessionId) { index, name ->
            index.using(name) { it.copy(sessions = it.sessions + sessionId) }
        }
    }

    // ------------------------------------------------------------------------
    // Who uses them
    // ------------------------------------------------------------------------

    /** The host took a message holding these attachments: their pictures are the session's from now on. */
    fun sent(attachmentIds: List<String>, sessionId: String) {
        if (isDeleted(sessionId)) return
        change { index ->
            attachmentIds.fold(index) { next, id ->
                val hash = next.attachments[id] ?: return@fold next
                next.using(hash) { it.copy(unsent = it.unsent - id, sessions = it.sessions + sessionId) }
            }
        }
    }

    /** Another session began with what this one holds, its pictures included. */
    fun copied(sessionId: String, to: String) {
        if (isDeleted(sessionId) || isDeleted(to)) return
        change { index ->
            index.copy(
                pictures = index.pictures.mapValues { (_, picture) ->
                    if (sessionId in picture.sessions) picture.copy(sessions = picture.sessions + to) else picture
                },
            )
        }
    }

    /** An attachment was taken out of its draft. */
    fun removed(attachmentId: String) = change { index ->
        val hash = index.attachments[attachmentId] ?: return@change index
        index.copy(attachments = index.attachments - attachmentId)
            .using(hash) { it.copy(unsent = it.unsent - attachmentId) }
    }

    /** Drops these sessions' picture references. Confirmed deletions stay blocked for this process. */
    fun forget(sessionIds: Set<String>, permanently: Boolean = true) {
        if (sessionIds.isEmpty()) return
        synchronized(deletions) {
            for (sessionId in sessionIds) {
                if (permanently) deletions.permanent.add(sessionId)
                else if ((deletions.uses[sessionId] ?: 0) > 0) deletions.temporary.add(sessionId)
            }
        }
        change { index ->
            index.copy(pictures = index.pictures.mapValues { (_, it) -> it.copy(sessions = it.sessions - sessionIds) })
        }
    }

    // ------------------------------------------------------------------------
    // Clearing
    // ------------------------------------------------------------------------

    /** Deletes every picture of this host without holding up the caller. */
    fun clearAll() {
        clearings.incrementAndGet()
        synchronized(deletions) { deletions.temporary.clear() }
        if (folder != null) scope.launch { folder.deleteRecursively() }
    }

    /** Keeps nothing from now on, as the folder is about to go. */
    internal fun stopWriting() {
        stopped = true
        clearings.incrementAndGet()
    }

    // ------------------------------------------------------------------------
    // On the queue
    // ------------------------------------------------------------------------

    private suspend fun reading(work: (File) -> ByteArray?): ByteArray? {
        val folder = folder ?: return null
        return withContext(queue) { work(folder) }
    }

    private fun change(change: (Index) -> Index) {
        val folder = folder ?: return
        scope.launch { update(folder, change) }
    }

    private fun store(
        bytes: ByteArray,
        expecting: String?,
        since: Long,
        sessionId: String? = null,
        use: (Index, String) -> Index,
    ) {
        val folder = folder ?: return
        if (bytes.size > limitBytes) return
        scope.launch {
            if (stopped || clearings.get() != since || (sessionId != null && isDeleted(sessionId))) return@launch
            val hash = nameOf(bytes)
            if (expecting != null && expecting != hash) return@launch
            val file = File(folder, hash)
            val existed = file.isFile
            // Without room for it the picture is fetched again the next time.
            if (!write(bytes, file)) return@launch
            touch(file)
            evict()
            if (sessionId != null && isDeleted(sessionId)) {
                val currentIndex = index(folder)
                val picture = currentIndex?.pictures?.get(hash)
                val hasNoUsers = picture == null && !existed ||
                    picture != null && picture.unsent.isEmpty() && picture.sessions.isEmpty()
                if (currentIndex != null && hasNoUsers) file.delete()
                return@launch
            }
            update(folder) { index ->
                if (sessionId != null && isDeleted(sessionId)) index else use(index, hash)
            }
        }
    }

    private fun read(hash: String, folder: File): ByteArray? {
        if (!isName(hash)) return null
        val file = File(folder, hash)
        val bytes = try {
            if (!file.isFile) return null
            file.readBytes()
        } catch (_: IOException) {
            return null
        }
        if (nameOf(bytes) != hash) {
            file.delete()
            return null
        }
        touch(file)
        return bytes
    }

    /** A picture's date is when it was last looked at, which the limit goes by. */
    private fun touch(file: File) {
        file.setLastModified(nowMs())
    }

    /**
     * The host's index, empty before its first picture and when it is damaged. Null when it is there
     * but can't be read now, which says nothing about what it holds.
     */
    private fun index(folder: File): Index? {
        val file = File(folder, INDEX_NAME)
        if (!file.exists()) return Index()
        val text = try {
            file.readText()
        } catch (_: IOException) {
            return null
        }
        return try {
            json.decodeFromString<Index>(text)
        } catch (_: SerializationException) {
            Index()
        } catch (_: IllegalArgumentException) {
            Index()
        }
    }

    /** Changes the index, and deletes the pictures nothing uses any more. */
    private fun update(folder: File, change: (Index) -> Index) {
        if (stopped) return
        val before = index(folder) ?: return
        val index = change(before)
        for ((hash, picture) in index.pictures) {
            if (picture.unsent.isEmpty() && picture.sessions.isEmpty() && isName(hash)) File(folder, hash).delete()
        }
        // Those just deleted leave the index, as do those the limit or Android took.
        val files = folder.list()?.toHashSet() ?: return
        val pictures = index.pictures.filterKeys { it in files }
        val after = Index(pictures, index.attachments.filterValues { it in pictures })
        if (after != before) write(json.encodeToString(after).toByteArray(), File(folder, INDEX_NAME))
    }

    private fun isDeleted(sessionId: String): Boolean = synchronized(deletions) {
        sessionId in deletions.permanent || sessionId in deletions.temporary
    }

    /** A temporary marker lasts only until the host operation that could bring the session back ends. */
    private fun pruneDeletedSessions() {
        synchronized(deletions) {
            deletions.temporary.removeAll { (deletions.uses[it] ?: 0) == 0 }
        }
    }

    private class SessionDeletions {
        val permanent = HashSet<String>()
        val temporary = HashSet<String>()
        val uses = HashMap<String, Int>()
    }

    /** Deletes the pictures looked at longest ago, whichever host's, until the rest fit the limit. */
    private fun evict() {
        val pictures = sharingLimit().distinct()
            .flatMap { root -> root.listFiles().orEmpty().toList() }
            .flatMap { host -> host.listFiles().orEmpty().toList() }
            .filter { isName(it.name) }
            .map { Triple(it, it.length(), it.lastModified()) }
            .sortedBy { it.third }
        var total = pictures.sumOf { it.second }
        for ((file, size, _) in pictures) {
            if (total <= limitBytes) break
            if (file.delete()) total -= size
        }
    }

    companion object {
        /** The bytes the pictures of all hosts may take together. */
        const val DEFAULT_LIMIT_BYTES: Long = 200_000_000L

        private const val INDEX_NAME = "index.json"
        /** One name for what is being written, so that a write cut short leaves no more than one file. */
        private const val WRITING_NAME = "writing.tmp"

        private val json = Json { ignoreUnknownKeys = true }
        private val deletionRegistries = ConcurrentHashMap<String, SessionDeletions>()

        private fun registryFor(folder: File?): SessionDeletions {
            if (folder == null) return SessionDeletions()
            val key = folder.toPath().toAbsolutePath().normalize().toString()
            return deletionRegistries.computeIfAbsent(key) { SessionDeletions() }
        }

        /**
         * One thread for every host's folder, so that the shared limit is counted by one at a time
         * and a picture is found as soon as the call that keeps it has returned.
         */
        private val queue = Executors.newSingleThreadExecutor { work ->
            Thread(work, "yuyu-picture-cache").apply { isDaemon = true }
        }.asCoroutineDispatcher()
        private val scope = CoroutineScope(SupervisorJob() + queue)

        /** Waits for the work already asked for. */
        internal fun awaitQueue() = runBlocking { withContext(queue) {} }

        /** Deletes [folder] in its turn and waits until it is gone. */
        internal fun deleteAndWait(folder: File) {
            runBlocking { withContext(queue) { folder.deleteRecursively() } }
        }

        private fun write(bytes: ByteArray, file: File): Boolean = try {
            val folder = file.parentFile
            folder?.mkdirs()
            val writing = File(folder, WRITING_NAME)
            writing.writeBytes(bytes)
            Files.move(writing.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            true
        } catch (_: IOException) {
            File(file.parentFile, WRITING_NAME).delete()
            false
        }

        internal fun nameOf(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

        /** Whether a hash is one: the host's word for a picture never forms a path on its own. */
        private fun isName(hash: String): Boolean =
            hash.length == 64 && hash.all { it in '0'..'9' || it in 'a'..'f' }
    }
}

/** The pictures of one server's hosts, each host's in a folder of its own under [root]. */
class PictureStore(
    private val root: File,
    private val limitBytes: Long = PictureCache.DEFAULT_LIMIT_BYTES,
    /** The roots of all servers, whose pictures share the limit. */
    private val sharingLimit: () -> List<File> = { listOf(root) },
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val caches = HashMap<String, PictureCache>()
    private var stopped = false

    /** One for each host as long as the app runs, so that clearing reaches whoever holds it. */
    @Synchronized
    fun of(hostId: String): PictureCache = caches.getOrPut(hostId) {
        val name = PictureCache.nameOf(hostId.toByteArray())
        PictureCache(File(root, name), limitBytes, sharingLimit, nowMs).also { if (stopped) it.stopWriting() }
    }

    /** Deletes a removed host's pictures. */
    fun remove(hostId: String) = of(hostId).clearAll()

    /** Deletes every host's pictures and waits until they are gone. */
    fun clearAllAndWait() {
        synchronized(this) { caches.values.toList() }.forEach { it.clearAll() }
        PictureCache.deleteAndWait(root)
    }

    /** Leaves the disk alone from now on, as the server's folders are about to go. */
    fun stopWriting() {
        synchronized(this) {
            stopped = true
            caches.values.forEach { it.stopWriting() }
        }
        // A write under way ends first.
        PictureCache.awaitQueue()
    }
}
