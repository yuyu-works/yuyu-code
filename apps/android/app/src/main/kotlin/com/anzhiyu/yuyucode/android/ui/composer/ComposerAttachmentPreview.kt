package com.anzhiyu.yuyucode.android.ui.composer

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.ViewerImage
import com.anzhiyu.yuyucode.android.ui.session.attachmentReadCacheKey
import com.anzhiyu.yuyucode.android.ui.session.canOpenInImageViewer
import com.anzhiyu.yuyucode.android.ui.session.decodeImageDataUrl
import com.anzhiyu.yuyucode.android.ui.session.imageBlobCacheKey
import com.anzhiyu.yuyucode.android.ui.session.inferImageMimeType
import com.anzhiyu.yuyucode.android.ui.session.isImageAttachment
import com.anzhiyu.yuyucode.android.ui.session.sessionBlobCache
import com.anzhiyu.yuyucode.kit.client.attachedPicture
import com.anzhiyu.yuyucode.kit.client.sessionPicture
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.FilePath
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale
import java.util.UUID

/**
 * Lightweight metadata for an attachment currently being read, prepared, or uploaded into a
 * composer draft. Holds only a URI or compact thumbnail data URL rather than full image bytes.
 */
data class PendingComposerUpload(
    val localId: String,
    val name: String,
    val mimeType: String? = null,
    val isImage: Boolean = false,
    val previewUri: String? = null,
    val thumb: String? = null,
    val failed: Boolean = false,
)

/**
 * Describes one picked attachment to load and upload into a composer draft, carrying lightweight
 * preview metadata so images can open in the full-screen viewer before upload completes.
 */
data class ComposerAttachmentUploadRequest(
    val localId: String = "up-${UUID.randomUUID()}",
    val name: String = "",
    val mimeType: String? = null,
    val isImage: Boolean = false,
    val previewUri: String? = null,
    /** Whether [previewUri] remains readable after upload completes (false for disposable camera captures). */
    val persistPreviewUri: Boolean = true,
    val load: suspend () -> Triple<ByteArray, String, String>,
    /** Optional cleanup invoked when this upload finishes, fails, or is dropped by the batch limit. */
    val onFinished: () -> Unit = {},
) {
    fun toPendingUpload(): PendingComposerUpload = PendingComposerUpload(
        localId = localId,
        name = name,
        mimeType = mimeType,
        isImage = isImage,
        previewUri = previewUri,
    )
}

internal const val COMPOSER_ATTACHED_ID_PREFIX = "draft-att:"
internal const val COMPOSER_UPLOADING_ID_PREFIX = "draft-up:"

/** One previewable unsent image in the composer strip, ready to open in the full-screen viewer. */
internal sealed class ComposerPreviewEntry {
    abstract val id: String
    abstract val name: String
    abstract val mimeType: String?
    abstract val previewUri: String?
    abstract val thumbDataUrl: String?

    /** An uploaded or locally staged attachment record in the composer strip. */
    data class Attached(
        val attachment: Attachment,
        override val previewUri: String? = null,
    ) : ComposerPreviewEntry() {
        override val id: String get() = "$COMPOSER_ATTACHED_ID_PREFIX${attachment.id}"
        override val name: String get() = attachment.name
        override val mimeType: String?
            get() = attachment.mimeType
                ?.trim()
                ?.takeIf { it.startsWith("image/", ignoreCase = true) }
                ?: inferImageMimeType(attachment.name)
        override val thumbDataUrl: String? get() = attachment.thumb
    }

    /** An image attachment currently being prepared or uploaded. */
    data class Uploading(
        val upload: PendingComposerUpload,
    ) : ComposerPreviewEntry() {
        override val id: String get() = "$COMPOSER_UPLOADING_ID_PREFIX${upload.localId}"
        override val name: String get() = upload.name
        override val mimeType: String?
            get() = upload.mimeType
                ?.trim()
                ?.takeIf { it.startsWith("image/", ignoreCase = true) }
                ?: inferImageMimeType(upload.name)
        override val previewUri: String? get() = upload.previewUri
        override val thumbDataUrl: String? get() = upload.thumb
    }
}

/** Ordered list of previewable composer images and the index matching the tapped card. */
internal data class ComposerImagePreviewSelection(
    val items: List<ComposerPreviewEntry>,
    val startIndex: Int,
)

/** Live state for an open full-screen composer image viewer, tracking the viewed page ID. */
internal data class ComposerViewerState(
    val images: List<ViewerImage>,
    val startIndex: Int,
    val activeImageId: String? = images.getOrNull(startIndex)?.id,
)

/**
 * Returns true when an attached composer record can be opened in the full-screen image viewer.
 * Non-image files, folders, and pasted text attachments are excluded.
 */
internal fun Attachment.canPreviewInComposer(previewUri: String? = null): Boolean {
    if (!isImageAttachment()) return false
    if (!previewUri.isNullOrBlank()) return true
    return canOpenInImageViewer()
}

/**
 * Returns true when an in-progress composer upload is a non-failed image with a readable local
 * URI or prepared thumbnail.
 */
internal fun PendingComposerUpload.canPreviewInComposer(): Boolean {
    if (failed) return false
    val normalizedMime = mimeType?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }
    val imageLike = isImage ||
        (normalizedMime != null && normalizedMime.startsWith("image/")) ||
        ((normalizedMime == null || normalizedMime == "application/octet-stream" || normalizedMime == "*/*") &&
            FilePath.isImage(name))
    if (!imageLike) return false
    return !previewUri.isNullOrBlank() || decodeImageDataUrl(thumb) != null
}

/**
 * Collects all previewable composer images in strip order (attached images followed by uploading
 * images) and resolves the starting index for the tapped card. Returns null if the tapped item is
 * not a previewable image (for example a file, pasted text, or failed upload).
 */
internal fun buildComposerImageSelection(
    attachments: List<Attachment>,
    uploading: List<PendingComposerUpload> = emptyList(),
    tappedAttachmentId: String? = null,
    tappedUploadId: String? = null,
    localPreviewUris: Map<String, String> = emptyMap(),
    failedAttachmentIds: Set<String> = emptySet(),
): ComposerImagePreviewSelection? {
    if (tappedAttachmentId.isNullOrBlank() && tappedUploadId.isNullOrBlank()) return null

    val entries = buildList<ComposerPreviewEntry> {
        for (att in attachments) {
            if (att.id in failedAttachmentIds) continue
            val uri = localPreviewUris[att.id]?.trim()?.takeIf { it.isNotEmpty() }
            if (att.canPreviewInComposer(previewUri = uri)) {
                add(ComposerPreviewEntry.Attached(attachment = att, previewUri = uri))
            }
        }
        for (up in uploading) {
            if (up.canPreviewInComposer()) {
                add(ComposerPreviewEntry.Uploading(upload = up))
            }
        }
    }
    if (entries.isEmpty()) return null

    val startIndex = when {
        !tappedAttachmentId.isNullOrBlank() -> entries.indexOfFirst {
            it is ComposerPreviewEntry.Attached && it.attachment.id == tappedAttachmentId
        }
        !tappedUploadId.isNullOrBlank() -> entries.indexOfFirst {
            it is ComposerPreviewEntry.Uploading && it.upload.localId == tappedUploadId
        }
        else -> -1
    }
    if (startIndex < 0) return null
    return ComposerImagePreviewSelection(items = entries, startIndex = startIndex)
}

/**
 * Loads full-resolution bytes for one [ComposerPreviewEntry] on demand without retaining full
 * image payloads in composer state: prefers a local URI when available, falls back to reading
 * from the host or staged file, and finally falls back to the embedded thumbnail when offline.
 */
internal suspend fun loadComposerPreviewBytes(
    entry: ComposerPreviewEntry,
    readUriBytes: suspend (String) -> ByteArray,
    readAttachmentBytes: suspend (Attachment) -> ByteArray,
    resolveCompletedAttachment: (localId: String) -> Attachment? = { null },
): ByteArray {
    var lastError: Throwable? = null

    val uri = entry.previewUri?.trim()?.takeIf { it.isNotEmpty() }
    if (uri != null) {
        try {
            return readUriBytes(uri)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            lastError = e
        }
    }

    when (entry) {
        is ComposerPreviewEntry.Attached -> {
            try {
                return readAttachmentBytes(entry.attachment)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                lastError = e
            }
        }
        is ComposerPreviewEntry.Uploading -> {
            val completed = resolveCompletedAttachment(entry.upload.localId)
            if (completed != null) {
                try {
                    return readAttachmentBytes(completed)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    lastError = e
                }
            }
        }
    }

    val thumbBytes = decodeImageDataUrl(entry.thumbDataUrl)
    if (thumbBytes != null) return thumbBytes

    throw lastError ?: IllegalStateException(YuyuStrings.t("This picture can't be read."))
}

/** Builds [ViewerImage] pages for [ImageViewerDialog] from a [ComposerImagePreviewSelection]. */
internal fun buildComposerViewerGallery(
    selection: ComposerImagePreviewSelection,
    readUriBytes: suspend (String) -> ByteArray,
    readAttachmentBytes: suspend (Attachment) -> ByteArray,
    resolveCompletedAttachment: (localId: String) -> Attachment? = { null },
): Pair<List<ViewerImage>, Int> {
    val images = selection.items.map { entry ->
        ViewerImage(
            id = entry.id,
            mimeType = entry.mimeType,
            title = entry.name.takeIf { it.isNotBlank() },
            previewBytes = decodeImageDataUrl(entry.thumbDataUrl),
            load = {
                loadComposerPreviewBytes(
                    entry = entry,
                    readUriBytes = readUriBytes,
                    readAttachmentBytes = readAttachmentBytes,
                    resolveCompletedAttachment = resolveCompletedAttachment,
                )
            },
        )
    }
    return images to selection.startIndex
}

/** Builds initial live [ComposerViewerState] for an open composer [ImageViewerDialog]. */
internal fun buildComposerViewerState(
    selection: ComposerImagePreviewSelection,
    readUriBytes: suspend (String) -> ByteArray,
    readAttachmentBytes: suspend (Attachment) -> ByteArray,
    resolveCompletedAttachment: (localId: String) -> Attachment? = { null },
): ComposerViewerState {
    val (images, startIndex) = buildComposerViewerGallery(
        selection = selection,
        readUriBytes = readUriBytes,
        readAttachmentBytes = readAttachmentBytes,
        resolveCompletedAttachment = resolveCompletedAttachment,
    )
    return ComposerViewerState(
        images = images,
        startIndex = startIndex,
        activeImageId = images.getOrNull(startIndex)?.id,
    )
}

/**
 * Reconciles an open composer [ComposerViewerState] against the current composer attachments and
 * in-flight uploads:
 * - Keeps `draft-att:<id>` while `<id>` remains a live previewable attachment.
 * - Keeps `draft-up:<localId>` while `<localId>` is still uploading or has completed into a live
 *   attachment (so successful uploads keep the viewer open without jumping or resetting zoom).
 * - Prunes entries that were removed, failed, or evicted, and returns `null` (dismissing the
 *   viewer) when no previewable images remain or the currently viewed image is no longer valid.
 */
internal fun reconcileComposerViewerState(
    current: ComposerViewerState,
    attachments: List<Attachment>,
    uploading: List<PendingComposerUpload> = emptyList(),
    localPreviewUris: Map<String, String> = emptyMap(),
    failedAttachmentIds: Set<String> = emptySet(),
    resolveCompletedAttachment: (localId: String) -> Attachment? = { null },
): ComposerViewerState? {
    val liveAttachmentIds = attachments
        .asSequence()
        .filter { att ->
            att.id !in failedAttachmentIds &&
                att.canPreviewInComposer(
                    previewUri = localPreviewUris[att.id]?.trim()?.takeIf { it.isNotEmpty() },
                )
        }
        .mapTo(HashSet()) { it.id }
    val liveUploadIds = uploading
        .asSequence()
        .filter { it.canPreviewInComposer() }
        .mapTo(HashSet()) { it.localId }

    val kept = current.images.filter { image ->
        when {
            image.id.startsWith(COMPOSER_ATTACHED_ID_PREFIX) -> {
                image.id.removePrefix(COMPOSER_ATTACHED_ID_PREFIX) in liveAttachmentIds
            }
            image.id.startsWith(COMPOSER_UPLOADING_ID_PREFIX) -> {
                val localId = image.id.removePrefix(COMPOSER_UPLOADING_ID_PREFIX)
                if (localId in liveUploadIds) {
                    true
                } else {
                    val completedId = resolveCompletedAttachment(localId)?.id
                    completedId != null && completedId in liveAttachmentIds
                }
            }
            else -> false
        }
    }
    if (kept.isEmpty()) return null

    val activeId = current.activeImageId ?: current.images.getOrNull(current.startIndex)?.id
    if (activeId != null && kept.none { it.id == activeId }) {
        return null
    }
    if (kept.size == current.images.size) {
        return current
    }
    val nextStartIndex = activeId
        ?.let { id -> kept.indexOfFirst { it.id == id } }
        ?.takeIf { it >= 0 }
        ?: current.startIndex.coerceIn(0, kept.lastIndex)
    return current.copy(
        images = kept,
        startIndex = nextStartIndex,
        activeImageId = activeId ?: kept[nextStartIndex].id,
    )
}

/**
 * Reads an uploaded composer attachment's full bytes from this device, or else from
 * the host (its session's for attachments restored into the draft from a sent message).
 */
internal suspend fun loadHostComposerAttachmentBytes(
    host: HostModel,
    attachment: Attachment,
    sessionId: String? = null,
): ByteArray {
    var lastError: Throwable? = null
    if (attachment.id.isNotBlank()) {
        val key = attachmentReadCacheKey(host.id, attachment.id)
        sessionBlobCache.get(key)?.let { return it }
        try {
            return host.client.attachedPicture(attachment.id).also { sessionBlobCache.put(key, it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            lastError = e
        }
    }
    val hash = attachment.blob?.takeIf { it.isNotBlank() }
    val sid = sessionId?.takeIf { it.isNotBlank() }
    if (hash != null && sid != null) {
        val blobKey = imageBlobCacheKey(host.id, sid, hash)
        sessionBlobCache.get(blobKey)?.let { return it }
        try {
            return host.client.sessionPicture(sid, hash).also { sessionBlobCache.put(blobKey, it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            lastError = e
        }
    }
    val fallbackThumb = withContext(Dispatchers.Default) { decodeImageDataUrl(attachment.thumb) }
    if (fallbackThumb != null) return fallbackThumb
    throw lastError ?: IllegalStateException(YuyuStrings.t("This picture can't be read."))
}
