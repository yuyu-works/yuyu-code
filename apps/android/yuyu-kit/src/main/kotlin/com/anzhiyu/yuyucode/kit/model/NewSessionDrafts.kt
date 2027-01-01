package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/** A picture or file added to a session that has not started, with the copy of it kept on this device. */
@Serializable
data class NewSessionDraftFile(
    val attachment: Attachment,
    val path: String,
)

/** An artifact of the host that goes with a session that has not started. */
@Serializable
data class NewSessionDraftDocument(val id: String, val title: String)

/** Where a new session will start. */
@Serializable
data class NewSessionPlace(
    val hostId: String,
    /** Null when it starts without a project, or when none is chosen yet. */
    val projectPath: String? = null,
    val noProject: Boolean = false,
    val agentId: String? = null,
    /** Opaque workspace hash supplied by the host, never the account profile. */
    val accountId: String? = null,
    /** The agent picked before is not on this computer, and no other is picked yet. */
    val agentNeedsChoice: Boolean = false,
)

/** A permission picked by hand, with the computer and agent it was picked for. */
@Serializable
data class NewSessionMode(
    val hostId: String,
    val agentId: String,
    val optionId: String,
    val value: ConfigValue,
)

/** What New session holds and has not sent. */
@Serializable
data class NewSessionDraft(
    val id: String,
    /** Null when its computer was not known yet, or was removed from this device. */
    val place: NewSessionPlace? = null,
    val text: String = "",
    val files: List<NewSessionDraftFile> = emptyList(),
    val pluginMentions: List<PluginMentionRef> = emptyList(),
    val documents: List<NewSessionDraftDocument> = emptyList(),
    /** Null while the permission follows the computer's default. */
    val mode: NewSessionMode? = null,
    val ownerId: String? = null,
) {
    val isEmpty: Boolean
        get() = text.isEmpty() && files.isEmpty() && documents.isEmpty()
}

/**
 * The drafts of sessions that have not started, kept on this device until they are sent or emptied.
 * Each belongs to the computer and project it was written for. Written on a thread of its own a
 * moment after a change.
 */
class NewSessionDraftStore(
    folder: File,
    private val delayMillis: Long = 1_000L,
) {
    @Serializable
    private data class Envelope(val version: Int, val drafts: List<NewSessionDraft>)

    /** Copies of the pictures and files added, one folder each. */
    val filesFolder = File(folder, "files")
    private val saved = File(folder, "drafts.json")
    private val lock = Any()

    /** The draft changed last comes last. An emptied one stays while the app runs, so its page can tell. */
    private val drafts = mutableListOf<NewSessionDraft>()
    private var loaded = false
    private var pendingClaim: ((NewSessionDraft) -> NewSessionDraft)? = null
    private val removedHosts = mutableSetOf<String>()
    private var changed = false
    private var scheduled = false
    private var isStopped = false

    private val executor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "kettu-new-session-drafts").apply { isDaemon = true }
    }

    /** Reads the drafts ahead of the first page, and removes copies no draft has. */
    fun warmUpAsync(now: Long = System.currentTimeMillis()) {
        executor.execute {
            synchronized(lock) { if (isStopped) return@execute }
            val paths = referencedFilePaths() ?: return@execute
            val used = paths.mapNotNullTo(HashSet()) { File(it).parentFile }
            // One just copied may not be in its draft yet.
            filesFolder.listFiles().orEmpty()
                .filter { it !in used && now - it.lastModified() > UNUSED_FILE_MILLIS }
                .forEach { it.deleteRecursively() }
        }
    }

    fun read(id: String, ownerId: String? = null): NewSessionDraft? = synchronized(lock) {
        load()
        drafts.firstOrNull { it.id == id && it.ownerId == ownerId }
    }

    fun claim(ownerId: String, pairedOwners: Map<String, String>): Map<String, String> = synchronized(lock) {
        fun assign(draft: NewSessionDraft): NewSessionDraft {
            if (draft.ownerId != null) return draft
            val owner = draft.place?.hostId?.let(pairedOwners::get) ?: ownerId
            return draft.copy(ownerId = owner)
        }
        if (!load() && pendingClaim == null) pendingClaim = ::assign
        val claimed = mutableMapOf<String, String>()
        drafts.replaceAll { draft ->
            val next = assign(draft)
            if (next !== draft) claimed[draft.id] = requireNotNull(next.ownerId)
            next
        }
        if (loaded && claimed.isNotEmpty()) schedule()
        claimed
    }

    /** Protect both saved and pending copies. An unreadable index cannot authorize cleanup. */
    fun referencedFilePaths(): Set<String>? {
        val savedDrafts = readFromDisk() ?: return null
        val current = synchronized(lock) {
            load(savedDrafts)
            drafts.toList()
        }
        return (savedDrafts.asSequence() + current.asSequence())
            .filterNot { it.isEmpty }
            .flatMap { it.files.asSequence() }
            .map { it.path }
            .filter { it.isNotBlank() }
            .toSet()
    }

    /**
     * The draft changed last that belongs where a page opens: on any computer when [hostId] is null,
     * in any project unless [projectPath] or [noProject] asks for one place.
     */
    fun latest(
        hostId: String? = null, projectPath: String? = null, noProject: Boolean = false, ownerId: String? = null,
    ): NewSessionDraft? =
        synchronized(lock) {
            load()
            drafts.lastOrNull { draft ->
                val place = draft.place
                when {
                    draft.isEmpty || draft.ownerId != ownerId -> false
                    projectPath != null -> place?.projectPath == projectPath && (hostId == null || place.hostId == hostId)
                    noProject -> place?.noProject == true && (hostId == null || place.hostId == hostId)
                    else -> hostId == null || place == null || place.hostId == hostId
                }
            }
        }

    /** Changes a draft, or begins it. */
    fun edit(id: String, ownerId: String? = null, change: (NewSessionDraft) -> NewSessionDraft) {
        synchronized(lock) {
            load()
            val before = drafts.firstOrNull { it.id == id }
            if (before != null && before.ownerId != ownerId) return
            val after = change(before ?: NewSessionDraft(id, ownerId = ownerId)).copy(ownerId = ownerId)
            if (after == before) return
            drafts.remove(before)
            drafts.add(after)
            schedule()
        }
    }

    /** Keeps what was written for a computer removed from this device, for whichever is picked next. */
    fun removeHost(hostId: String) {
        synchronized(lock) {
            if (!load()) removedHosts.add(hostId)
            if (drafts.none { it.place?.hostId == hostId }) return
            drafts.replaceAll { if (it.place?.hostId == hostId) it.withoutHost() else it }
            schedule()
        }
    }

    /** Writes what changed now, without waiting, as the app goes to the background. */
    fun flush() {
        executor.execute { write() }
    }

    /** Writes what changed and waits for it. */
    fun flushNow() {
        executor.submit { write() }.get()
    }

    /** Keeps what is yet to be written, and all that comes later, off the disk, as the folder is about to go. */
    fun stopWriting() {
        synchronized(lock) {
            isStopped = true
            changed = false
        }
        // A write under way ends first.
        executor.submit {}.get()
    }

    private fun schedule() {
        if (isStopped) return
        changed = true
        if (scheduled) return
        scheduled = true
        executor.schedule({ write() }, delayMillis, TimeUnit.MILLISECONDS)
    }

    private fun NewSessionDraft.withoutHost() = copy(place = null, pluginMentions = emptyList(), documents = emptyList())

    private fun load(savedDrafts: List<NewSessionDraft>? = null, writing: Boolean = false): Boolean {
        if (loaded) return true
        val disk = savedDrafts ?: readFromDisk(allowCorrupt = writing) ?: return false
        val edited = drafts.mapTo(HashSet()) { it.id }
        val restored = disk.filterNot { it.id in edited }.map { original ->
            val claimed = pendingClaim?.invoke(original) ?: original
            val draft = if (claimed.place?.hostId in removedHosts) claimed.withoutHost() else claimed
            if (draft !== original) changed = true
            draft
        }
        drafts.addAll(0, restored)
        pendingClaim = null
        removedHosts.clear()
        loaded = true
        if (changed && !writing) schedule()
        return true
    }

    private fun readFromDisk(allowCorrupt: Boolean = false): List<NewSessionDraft>? {
        val text = try {
            if (Files.notExists(saved.toPath())) return emptyList()
            saved.readText()
        } catch (_: IOException) {
            return null
        } catch (_: SecurityException) {
            return null
        }
        val envelope = try {
            ModelJson.decodeFromString<Envelope>(text)
        } catch (_: IllegalArgumentException) {
            return if (allowCorrupt) emptyList() else null
        }
        return envelope.takeIf { it.version == VERSION }?.drafts
    }

    private fun write() {
        val kept = synchronized(lock) {
            scheduled = false
            if (isStopped || (!changed && pendingClaim == null && removedHosts.isEmpty())) return
            if (!load(writing = changed) || !changed) return
            changed = false
            drafts.filterNot { it.isEmpty }
        }
        val written = runCatching {
            saved.parentFile?.mkdirs()
            val tmp = File(saved.parentFile, "${saved.name}.tmp")
            tmp.writeText(ModelJson.encodeToString(Envelope(VERSION, kept)))
            Files.move(tmp.toPath(), saved.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
        // Tried again with the next change, or as the app goes to the background.
        if (written.isFailure) synchronized(lock) { if (!isStopped) changed = true }
    }

    private companion object {
        const val VERSION = 1
        const val UNUSED_FILE_MILLIS = 24L * 60 * 60 * 1000
    }
}
