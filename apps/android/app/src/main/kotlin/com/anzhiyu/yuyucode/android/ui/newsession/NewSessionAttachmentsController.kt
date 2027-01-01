package com.anzhiyu.yuyucode.android.ui.newsession

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.app.OpenShareCopies
import com.anzhiyu.yuyucode.android.app.YuyuApplication
import com.anzhiyu.yuyucode.android.share.read
import com.anzhiyu.yuyucode.android.ui.composer.ComposerAttachmentUploadRequest
import com.anzhiyu.yuyucode.android.ui.composer.EMBED_TEXT_MAX_BYTES
import com.anzhiyu.yuyucode.android.ui.composer.MAX_ATTACHMENTS_PER_MESSAGE
import com.anzhiyu.yuyucode.android.ui.composer.PendingComposerUpload
import com.anzhiyu.yuyucode.android.ui.composer.isTextAttachmentMimeType
import com.anzhiyu.yuyucode.android.ui.composer.planAttachmentBatch
import com.anzhiyu.yuyucode.android.ui.session.createImageThumbnailDataUrl
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.model.Attachment
import java.io.File
import java.util.Locale
import java.util.UUID

/** One staged attachment waiting to be uploaded with the opening message of a new session. */
internal data class NewSessionPendingAttachment(
    val id: String,
    val preview: Attachment,
    val source: LocalFile,
) {
    /** The copy kept on this device until the attachment is sent or removed. */
    data class LocalFile(
        val path: String,
        val mimeType: String,
        val name: String,
    )
}

/** Observable attachment staging state for the New Session composer. */
internal data class NewSessionAttachmentsState(
    val items: List<NewSessionPendingAttachment> = emptyList(),
    val processing: Int = 0,
    val uploadingItems: List<PendingComposerUpload> = emptyList(),
    val previewUris: Map<String, String> = emptyMap(),
    val errors: List<String> = emptyList(),
) {
    val previewAttachments: List<Attachment>
        get() = items.map { it.preview }

    val isEmpty: Boolean
        get() = items.isEmpty()

    val isNotEmpty: Boolean
        get() = items.isNotEmpty()

    val isBusy: Boolean
        get() = processing > 0
}

/** Storage boundary for reading, keeping, thumbnailing, and discarding New Session attachments. */
internal interface NewSessionAttachmentStorage {
    val sharedCopies: OpenShareCopies? get() = null
    fun readShared(file: SharedFile): Pair<ByteArray, String>
    fun discardShared(file: SharedFile)
    fun saveTemp(bytes: ByteArray, mimeType: String, name: String): NewSessionPendingAttachment.LocalFile
    fun readTemp(source: NewSessionPendingAttachment.LocalFile): ByteArray
    fun discardTemp(source: NewSessionPendingAttachment.LocalFile)
    fun createThumbnail(bytes: ByteArray, mimeType: String): String?
}

/** Keeps the copies in [root], one folder each so two files of one name keep it. */
internal class AndroidNewSessionAttachmentStorage(
    private val appContext: Context,
    private val root: File,
) : NewSessionAttachmentStorage {

    private val app get() = (appContext.applicationContext as YuyuApplication).appModel
    override val sharedCopies get() = app.openShareCopies

    override fun readShared(file: SharedFile): Pair<ByteArray, String> = file.read(appContext)

    override fun discardShared(file: SharedFile) = app.discardUnusedShareCopies(listOf(file))

    override fun saveTemp(
        bytes: ByteArray,
        mimeType: String,
        name: String,
    ): NewSessionPendingAttachment.LocalFile {
        val safeName = sanitizeStagedFileName(name)
        val folder = File(root, UUID.randomUUID().toString())
        folder.mkdirs()
        val copy = File(folder, safeName)
        copy.writeBytes(bytes)
        return NewSessionPendingAttachment.LocalFile(
            path = copy.path,
            mimeType = mimeType,
            name = safeName,
        )
    }

    override fun readTemp(source: NewSessionPendingAttachment.LocalFile): ByteArray {
        val file = File(source.path)
        val rootPrefix = root.canonicalPath + File.separator
        require(file.canonicalPath.startsWith(rootPrefix)) { "Not a managed attachment temp file" }
        return file.readBytes()
    }

    override fun discardTemp(source: NewSessionPendingAttachment.LocalFile) {
        val folder = File(source.path).parentFile ?: return
        val rootPrefix = root.canonicalPath + File.separator
        if (folder.canonicalPath.startsWith(rootPrefix)) {
            folder.deleteRecursively()
        }
    }

    override fun createThumbnail(bytes: ByteArray, mimeType: String): String? =
        createImageThumbnailDataUrl(bytes, mimeType)
}

/**
 * Stages images, camera photos, local documents, and incoming Android share files for New Session.
 *
 * Files are validated, thumbnailed, and copied into the draft's own storage on pick, so they last
 * until sent or removed, switching target computers never leaves orphaned remote uploads, and raw
 * bytes are not retained in memory. It outlives the page: a pick still being read when the page is
 * closed is added to the draft.
 * On submit, each staged item is streamed one at a time to the selected host and rolled back on
 * failure so the user can retry or switch hosts without losing attachments.
 */
internal class NewSessionAttachmentsController(
    private val scope: CoroutineScope,
    private val storage: NewSessionAttachmentStorage,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val maxCount: Int = MAX_ATTACHMENTS_PER_MESSAGE,
    initial: List<NewSessionPendingAttachment> = emptyList(),
) {
    private val _state = MutableStateFlow(NewSessionAttachmentsState(items = initial))
    val state: StateFlow<NewSessionAttachmentsState> = _state.asStateFlow()

    var pendingImport: OpenShareCopies.Page? = null
    private val importedSharedPaths = LinkedHashSet<String>()
    private val completedUploadsLock = Any()
    private val completedUploads = LinkedHashMap<String, Attachment>()

    /** Returns the staged [Attachment] for an in-flight upload that finished while the viewer was open. */
    fun completedAttachmentForUpload(localId: String): Attachment? =
        synchronized(completedUploadsLock) { completedUploads[localId] }

    /** Reads full bytes for a staged attachment on demand from its managed cache file. */
    suspend fun readPreviewBytes(attachmentId: String): ByteArray {
        val item = _state.value.items.firstOrNull { it.id == attachmentId }
            ?: throw IllegalStateException(YuyuStrings.t("This picture can't be read."))
        return withContext(ioDispatcher) { storage.readTemp(item.source) }
    }

    /** Imports files passed through [com.anzhiyu.yuyucode.android.app.NewSessionTarget.sharedFiles] idempotently. */
    fun importSharedFiles(files: List<SharedFile>) {
        if (files.isEmpty()) return
        val fresh = files.filter { importedSharedPaths.add(it.path) }

        val cur = _state.value
        val plan = planAttachmentBatch(
            picked = fresh,
            existingCount = cur.items.size,
            uploadingCount = cur.processing,
            maxCount = maxCount,
        )
        // Register the job before releasing the navigation owner, even if the job must queue.
        val reader = storage.sharedCopies?.Page()?.also { it.hold(plan.accepted) }
        pendingImport?.release()
        pendingImport = null
        val dropped = fresh.drop(plan.accepted.size)
        if (dropped.isNotEmpty()) {
            scope.launch(ioDispatcher) {
                dropped.forEach { runCatching { storage.discardShared(it) } }
            }
        }
        val initialErrors = listOfNotNull(plan.limitMessage)
        if (plan.accepted.isEmpty()) {
            if (initialErrors.isNotEmpty()) {
                _state.update { it.copy(errors = (it.errors + initialErrors).distinct()) }
            }
            return
        }

        _state.update {
            it.copy(
                processing = it.processing + plan.accepted.size,
                errors = (it.errors + initialErrors).distinct(),
            )
        }
        var remaining = plan.accepted.size
        val copied = mutableListOf<SharedFile>()
        scope.launch {
            val batchErrors = mutableListOf<String>()
            for (file in plan.accepted) {
                val result = runCatching {
                    withContext(ioDispatcher) {
                        val (bytes, mimeType) = storage.readShared(file)
                        val saved = storage.saveTemp(bytes = bytes, mimeType = mimeType, name = file.name)
                        val thumb = storage.createThumbnail(bytes, mimeType)
                        buildPendingAttachment(
                            name = file.name,
                            mimeType = mimeType,
                            size = bytes.size,
                            thumb = thumb,
                            source = saved,
                        )
                    }
                }
                result.onSuccess { staged ->
                    copied += file
                    _state.update { it.copy(items = it.items + staged) }
                }.onFailure { err ->
                    if (err is CancellationException) throw err
                    batchErrors += err.message?.takeIf { it.isNotBlank() }
                        ?: YuyuStrings.tf("Cannot read %@.", file.name)
                }
                remaining -= 1
                _state.update { it.copy(processing = (it.processing - 1).coerceAtLeast(0)) }
            }
            if (batchErrors.isNotEmpty()) {
                _state.update { it.copy(errors = (it.errors + batchErrors).distinct()) }
            }
        }.invokeOnCompletion {
            // A cancelled job may never enter its body. Release only after the last read stops.
            reader?.release()
            if (remaining > 0) {
                _state.update { it.copy(processing = (it.processing - remaining).coerceAtLeast(0)) }
            }
            copied.forEach(storage::discardShared)
        }
    }

    /**
     * Loads, validates, thumbnails, and stages a batch of picked images, photos, or files.
     * Enforces [maxCount] and keeps valid entries when individual items fail validation.
     */
    fun addPickedBatch(
        loads: List<suspend () -> Triple<ByteArray, String, String>>,
        onAdded: () -> Unit = {},
    ) {
        addPickedRequests(
            requests = loads.map { load -> ComposerAttachmentUploadRequest(load = load) },
            onAdded = onAdded,
        )
    }

    /**
     * Stages picked attachment requests sequentially while exposing lightweight preview metadata
     * so images can be opened in the full-screen viewer while still preparing.
     */
    fun addPickedRequests(
        requests: List<ComposerAttachmentUploadRequest>,
        onAdded: () -> Unit = {},
    ) {
        if (requests.isEmpty()) {
            requests.forEach { runCatching { it.onFinished() } }
            return
        }
        val cur = _state.value
        val plan = planAttachmentBatch(
            picked = requests,
            existingCount = cur.items.size,
            uploadingCount = cur.processing,
            maxCount = maxCount,
        )
        requests.drop(plan.accepted.size).forEach { runCatching { it.onFinished() } }
        val initialErrors = listOfNotNull(plan.limitMessage)
        if (plan.accepted.isEmpty()) {
            if (initialErrors.isNotEmpty()) {
                _state.update { it.copy(errors = initialErrors) }
            }
            return
        }

        val trackedPending = plan.accepted.mapNotNull { req ->
            if (req.isImage && !req.previewUri.isNullOrBlank()) req.toPendingUpload() else null
        }
        val batchLocalIds = plan.accepted.mapTo(HashSet()) { it.localId }
        _state.update {
            it.copy(
                processing = it.processing + plan.accepted.size,
                uploadingItems = it.uploadingItems + trackedPending,
                errors = initialErrors,
            )
        }
        scope.launch {
            var remaining = plan.accepted.size
            var addedCount = 0
            val errors = initialErrors.toMutableList()
            try {
                for (request in plan.accepted) {
                    val failure = stageSingleRequest(request)
                    if (failure == null) {
                        addedCount += 1
                    } else {
                        errors += failure
                    }
                    remaining -= 1
                    _state.update { state ->
                        state.copy(
                            processing = (state.processing - 1).coerceAtLeast(0),
                            uploadingItems = state.uploadingItems.filterNot { it.localId == request.localId },
                        )
                    }
                }
            } finally {
                if (remaining > 0) {
                    _state.update { state ->
                        state.copy(
                            processing = (state.processing - remaining).coerceAtLeast(0),
                            uploadingItems = state.uploadingItems.filterNot { it.localId in batchLocalIds },
                        )
                    }
                }
            }
            if (addedCount > 0) onAdded()
            _state.update { it.copy(errors = errors.distinct()) }
        }
    }

    /** Removes a single staged attachment and deletes its local copy. */
    fun remove(id: String) {
        var removed: NewSessionPendingAttachment? = null
        _state.update { cur ->
            removed = cur.items.firstOrNull { it.id == id }
            if (removed == null) {
                cur
            } else {
                cur.copy(
                    items = cur.items.filterNot { it.id == id },
                    previewUris = cur.previewUris - id,
                )
            }
        }
        val item = removed ?: return
        CoroutineScope(SupervisorJob() + ioDispatcher).launch {
            runCatching { storage.discardTemp(item.source) }
        }
    }

    /** Records an external picker or camera error in the attachment notice banner. */
    fun reportError(message: String) {
        val cleaned = message.trim()
        if (cleaned.isEmpty()) return
        _state.update { it.copy(errors = (it.errors + cleaned).distinct()) }
    }

    /** Clears all currently shown attachment notices. */
    fun dismissErrors() {
        _state.update { it.copy(errors = emptyList()) }
    }

    /**
     * Streams staged attachments one at a time to the selected host. If any upload fails, every
     * attachment already uploaded during this call is removed from the host before rethrowing.
     */
    suspend fun uploadAll(
        items: List<NewSessionPendingAttachment>,
        upload: suspend (bytes: ByteArray, mimeType: String, name: String, thumb: String?) -> Attachment,
        rollback: suspend (attachmentId: String) -> Unit,
    ): List<Attachment> {
        if (items.isEmpty()) return emptyList()
        val uploaded = mutableListOf<Attachment>()
        try {
            for (item in items) {
                val (bytes, mimeType, name) = withContext(ioDispatcher) {
                    Triple(storage.readTemp(item.source), item.source.mimeType, item.source.name)
                }
                val thumb = item.preview.thumb ?: withContext(ioDispatcher) {
                    storage.createThumbnail(bytes, mimeType)
                }
                uploaded += upload(bytes, mimeType, name, thumb)
            }
            return uploaded
        } catch (err: Throwable) {
            withContext(NonCancellable) {
                uploaded.forEach { att -> runCatching { rollback(att.id) } }
            }
            throw err
        }
    }

    /** Clears sent attachments from state and removes their local files. */
    suspend fun markSent(sentIds: Set<String>) {
        if (sentIds.isEmpty()) return
        val sentItems = mutableListOf<NewSessionPendingAttachment>()
        _state.update { cur ->
            val (matched, kept) = cur.items.partition { it.id in sentIds }
            sentItems += matched
            cur.copy(
                items = kept,
                previewUris = cur.previewUris.filterKeys { it !in sentIds },
                errors = emptyList(),
            )
        }
        if (sentItems.isNotEmpty()) {
            withContext(ioDispatcher + NonCancellable) {
                sentItems.forEach { runCatching { storage.discardTemp(it.source) } }
            }
        }
    }

    private suspend fun stageSingleRequest(
        request: ComposerAttachmentUploadRequest,
    ): String? {
        return try {
            val (bytes, mimeType, name) = request.load()
            val (tempSource, thumb) = withContext(ioDispatcher) {
                val saved = storage.saveTemp(bytes = bytes, mimeType = mimeType, name = name)
                val previewThumb = storage.createThumbnail(bytes, mimeType)
                saved to previewThumb
            }
            val staged = buildPendingAttachment(
                name = tempSource.name,
                mimeType = mimeType,
                size = bytes.size,
                thumb = thumb,
                source = tempSource,
            )
            synchronized(completedUploadsLock) {
                completedUploads[request.localId] = staged.preview
                while (completedUploads.size > 32) {
                    val eldest = completedUploads.entries.iterator().next().key
                    completedUploads.remove(eldest)
                }
            }
            val savedUri = request.previewUri?.takeIf { request.persistPreviewUri && it.isNotBlank() }
            _state.update { state ->
                val nextUris = if (savedUri != null) {
                    state.previewUris + (staged.id to savedUri)
                } else {
                    state.previewUris
                }
                state.copy(
                    items = state.items + staged,
                    previewUris = nextUris,
                )
            }
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            e.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Failed to upload attachment")
        } finally {
            _state.update { state ->
                state.copy(
                    uploadingItems = state.uploadingItems.filterNot { it.localId == request.localId },
                )
            }
            runCatching { request.onFinished() }
        }
    }

    private fun buildPendingAttachment(
        name: String,
        mimeType: String,
        size: Int,
        thumb: String?,
        source: NewSessionPendingAttachment.LocalFile,
    ): NewSessionPendingAttachment {
        val localId = "local-${UUID.randomUUID()}"
        val normalizedMime = mimeType.trim().lowercase(Locale.ROOT)
        // 与主机端一致：仅不超过内联阈值的文本类附件归为 text，大文本文件归为 file 链接卡片。
        val kind = when {
            normalizedMime.startsWith("image/") -> "image"
            isTextAttachmentMimeType(normalizedMime) && size <= EMBED_TEXT_MAX_BYTES -> "text"
            else -> "file"
        }
        return NewSessionPendingAttachment(
            id = localId,
            preview = Attachment(
                id = localId,
                type = kind,
                name = name,
                mimeType = mimeType,
                size = size.toLong(),
                thumb = thumb,
            ),
            source = source,
        )
    }
}

/**
 * Holds remote attachment records uploaded by one New Session screen so a retry after an
 * unanswered `sessions.create` reuses the same host attachment IDs without re-uploading or
 * deleting files the host may already have attached to the created session.
 *
 * Entries are keyed by [NewSessionPendingAttachment.id] (never by filename). Remote copies are
 * removed on deterministic host refusal, attachment edits, host switches, or leaving the screen
 * without sending.
 */
internal class NewSessionUploadedAttachments(
    private val discardRemote: (host: HostModel, attachmentId: String) -> Unit = { host, id ->
        host.discardAttachment(id)
    },
) {
    private var host: HostModel? = null
    private val byItemId = LinkedHashMap<String, Attachment>()
    private var newlyUploadedIds: List<String> = emptyList()
    private var inFlight: Boolean = false
    private var disposed: Boolean = false

    /**
     * Resolves remote [Attachment] records in [items] order for [targetHost], reusing kept
     * records for matching pending item IDs and uploading only missing items.
     */
    suspend fun resolveForSubmit(
        targetHost: HostModel,
        items: List<NewSessionPendingAttachment>,
        uploadMissing: suspend (List<NewSessionPendingAttachment>) -> List<Attachment>,
    ): List<Attachment> {
        inFlight = true
        newlyUploadedIds = emptyList()
        try {
            if (host != null && host?.id != targetHost.id) {
                discardAll()
            }
            val wantedIds = items.map { it.id }
            if (byItemId.isNotEmpty() && byItemId.keys.toList() != wantedIds) {
                discardAll()
            }
            if (items.isEmpty()) return emptyList()
            val missing = items.filter { it.id !in byItemId }
            if (missing.isNotEmpty()) {
                val uploaded = uploadMissing(missing)
                require(uploaded.size == missing.size) { "Attachment upload count mismatch" }
                host = targetHost
                missing.zip(uploaded).forEach { (item, attachment) ->
                    byItemId[item.id] = attachment
                }
                newlyUploadedIds = missing.map { it.id }
            }
            return items.map { byItemId.getValue(it.id) }
        } catch (err: Throwable) {
            inFlight = false
            newlyUploadedIds = emptyList()
            if (disposed) discardAll()
            throw err
        }
    }

    /** Drops kept records without deleting them on the host once `sessions.create` succeeded. */
    fun markSent() {
        inFlight = false
        newlyUploadedIds = emptyList()
        host = null
        byItemId.clear()
    }

    /**
     * Finalizes a failed submit attempt. Keeps remote records when `sessions.create` may have
     * reached the host; deletes them on deterministic host refusal, and rolls back only newly
     * uploaded records if failure happened before `sessions.create` ran.
     */
    fun onSubmitFailure(
        error: Throwable,
        createAttempted: Boolean,
        keepUnsure: Boolean = false,
    ) {
        inFlight = false
        val addedThisTry = newlyUploadedIds
        newlyUploadedIds = emptyList()
        if (createAttempted) {
            if (!PendingSend.mayHaveArrived(error) && !keepUnsure) {
                discardAll()
            }
            return
        }
        if (addedThisTry.isNotEmpty()) {
            val target = host
            val removed = addedThisTry.mapNotNull { id -> byItemId.remove(id)?.id }
            if (byItemId.isEmpty()) host = null
            if (target != null) {
                removed.forEach { id -> discardRemote(target, id) }
            }
        }
        if (disposed) {
            discardAll()
        }
    }

    /** Discards kept remote uploads when the staged attachment list changes. */
    fun onStagedItemsChanged(currentItemIds: List<String>) {
        if (inFlight || byItemId.isEmpty()) return
        if (byItemId.keys.toList() != currentItemIds) {
            discardAll()
        }
    }

    /** Discards kept remote uploads when the selected computer changes. */
    fun onHostChanged(selectedHostId: String?) {
        if (inFlight) return
        val keptHostId = host?.id ?: return
        if (selectedHostId != null && selectedHostId != keptHostId) {
            discardAll()
        }
    }

    /** Called when the owning New Session screen leaves composition. */
    fun dispose() {
        disposed = true
        if (!inFlight) {
            discardAll()
        }
    }

    /** Deletes every kept remote upload on its host and clears local state. */
    fun discardAll() {
        val target = host
        val ids = byItemId.values.map { it.id }
        host = null
        byItemId.clear()
        newlyUploadedIds = emptyList()
        if (target != null) {
            ids.forEach { id -> discardRemote(target, id) }
        }
    }
}

/** Keeps staged filenames safe for storage without stripping readable extensions. */
internal fun sanitizeStagedFileName(raw: String): String {
    val safe = raw.trim().replace('/', '-').replace('\\', '-').replace(':', '-')
    return if (safe.trim('.').isBlank()) "Attachment" else safe
}
