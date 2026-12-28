package com.anzhiyu.yuyucode.android.ui.composer

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.SharedAttachmentUpload
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionAttachmentStorage
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionAttachmentsController
import com.anzhiyu.yuyucode.android.ui.newsession.NewSessionPendingAttachment
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.Base64

class ComposerAttachmentPreviewTest {
    private val sampleThumbBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    private val sampleThumbUrl = "data:image/png;base64," + Base64.getEncoder().encodeToString(sampleThumbBytes)

    @Test
    fun `selection includes only previewable attached and uploading images in order`() {
        val pdf = Attachment(id = "att-pdf", type = "file", name = "spec.pdf", mimeType = "application/pdf")
        val pastedText = Attachment(id = "att-text", type = "text", name = "Pasted text 1", mimeType = "text/plain")
        val folder = Attachment(id = "att-dir", type = "folder", name = "src")
        val img1 = Attachment(id = "att-img-1", type = "image", name = "shot1.png", mimeType = "image/png", thumb = sampleThumbUrl)
        val failedImg = Attachment(id = "att-failed", type = "image", name = "bad.png", mimeType = "image/png", thumb = sampleThumbUrl)
        val img2 = Attachment(id = "att-img-2", type = "image", name = "shot2.jpg", mimeType = "image/jpeg", thumb = sampleThumbUrl)

        val uploadingFile = PendingComposerUpload(
            localId = "up-file",
            name = "archive.zip",
            mimeType = "application/zip",
            isImage = false,
            previewUri = "content://docs/archive.zip",
        )
        val uploadingImg = PendingComposerUpload(
            localId = "up-img-1",
            name = "camera.jpg",
            mimeType = "image/jpeg",
            isImage = true,
            previewUri = "content://media/external/images/42",
        )
        val uploadingFailed = PendingComposerUpload(
            localId = "up-failed",
            name = "broken.jpg",
            mimeType = "image/jpeg",
            isImage = true,
            previewUri = "content://media/external/images/99",
            failed = true,
        )
        val uploadingNoSource = PendingComposerUpload(
            localId = "up-empty",
            name = "pending.jpg",
            mimeType = "image/jpeg",
            isImage = true,
            previewUri = null,
            thumb = null,
        )

        val attachments = listOf(pdf, img1, pastedText, folder, failedImg, img2)
        val uploading = listOf(uploadingFile, uploadingImg, uploadingFailed, uploadingNoSource)
        val uris = mapOf("att-img-1" to "content://media/external/images/1")
        val failedIds = setOf("att-failed")

        val fromSecondAttached = buildComposerImageSelection(
            attachments = attachments,
            uploading = uploading,
            tappedAttachmentId = "att-img-2",
            localPreviewUris = uris,
            failedAttachmentIds = failedIds,
        )
        assertNotNull(fromSecondAttached)
        assertEquals(listOf("draft-att:att-img-1", "draft-att:att-img-2", "draft-up:up-img-1"), fromSecondAttached!!.items.map { it.id })
        assertEquals(1, fromSecondAttached.startIndex)
        assertEquals("content://media/external/images/1", fromSecondAttached.items[0].previewUri)

        val fromUploading = buildComposerImageSelection(
            attachments = attachments,
            uploading = uploading,
            tappedUploadId = "up-img-1",
            localPreviewUris = uris,
            failedAttachmentIds = failedIds,
        )
        assertNotNull(fromUploading)
        assertEquals(2, fromUploading!!.startIndex)
        assertEquals("draft-up:up-img-1", fromUploading.items[fromUploading.startIndex].id)

        // Non-images, pasted text, folders, failed items, and items without a readable source never open.
        assertFalse(pdf.canPreviewInComposer())
        assertFalse(pastedText.canPreviewInComposer())
        assertFalse(folder.canPreviewInComposer())
        assertFalse(uploadingFile.canPreviewInComposer())
        assertFalse(uploadingFailed.canPreviewInComposer())
        assertFalse(uploadingNoSource.canPreviewInComposer())
        assertTrue(img1.canPreviewInComposer())
        assertTrue(uploadingImg.canPreviewInComposer())

        assertNull(buildComposerImageSelection(attachments, uploading, tappedAttachmentId = "att-pdf", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedAttachmentId = "att-text", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedAttachmentId = "att-dir", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedAttachmentId = "att-failed", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedUploadId = "up-file", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedUploadId = "up-failed", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedUploadId = "up-empty", failedAttachmentIds = failedIds))
        assertNull(buildComposerImageSelection(attachments, uploading, tappedAttachmentId = "missing"))
    }

    @Test
    fun `loadComposerPreviewBytes prefers local URI then host read then thumbnail fallback`() {
        runBlocking {
        val localBytes = byteArrayOf(1, 2, 3, 4)
        val hostBytes = byteArrayOf(5, 6, 7, 8)
        val att = Attachment(id = "att-1", type = "image", name = "photo.jpg", mimeType = "image/jpeg", thumb = sampleThumbUrl)

        // 1. Local URI succeeds -> host is never called.
        var hostCalls = 0
        val fromUri = loadComposerPreviewBytes(
            entry = ComposerPreviewEntry.Attached(att, previewUri = "content://media/1"),
            readUriBytes = { localBytes },
            readAttachmentBytes = {
                hostCalls++
                hostBytes
            },
        )
        assertArrayEquals(localBytes, fromUri)
        assertEquals(0, hostCalls)

        // 2. Local URI fails (e.g. expired permission) -> falls back to host read.
        val fromHost = loadComposerPreviewBytes(
            entry = ComposerPreviewEntry.Attached(att, previewUri = "content://media/expired"),
            readUriBytes = { throw IllegalStateException("permission expired") },
            readAttachmentBytes = { hostBytes },
        )
        assertArrayEquals(hostBytes, fromHost)

        // 3. Both URI and host fail (e.g. offline restored draft) -> falls back to embedded thumbnail.
        val fromThumb = loadComposerPreviewBytes(
            entry = ComposerPreviewEntry.Attached(att, previewUri = null),
            readUriBytes = { error("unused") },
            readAttachmentBytes = { throw IllegalStateException("offline") },
        )
        assertArrayEquals(sampleThumbBytes, fromThumb)
        }
    }

    @Test
    fun `uploading preview falls back to completed attachment when temporary camera URI is cleaned up`() {
        runBlocking {
        val hostBytes = byteArrayOf(9, 8, 7, 6)
        val upload = PendingComposerUpload(
            localId = "up-cam-1",
            name = "IMG_001.jpg",
            mimeType = "image/jpeg",
            isImage = true,
            previewUri = "content://camera/temp.jpg",
            thumb = null,
        )
        val completed = Attachment(id = "att-cam-1", type = "image", name = "IMG_001.jpg", mimeType = "image/jpeg")

        val bytes = loadComposerPreviewBytes(
            entry = ComposerPreviewEntry.Uploading(upload),
            readUriBytes = { throw IllegalStateException("temp file deleted") },
            readAttachmentBytes = { att ->
                assertEquals("att-cam-1", att.id)
                hostBytes
            },
            resolveCompletedAttachment = { localId -> if (localId == "up-cam-1") completed else null },
        )
        assertArrayEquals(hostBytes, bytes)

        assertThrows(IllegalStateException::class.java) {
            runBlocking {
                loadComposerPreviewBytes(
                    entry = ComposerPreviewEntry.Uploading(upload),
                    readUriBytes = { throw IllegalStateException("gone") },
                    readAttachmentBytes = { error("unused") },
                    resolveCompletedAttachment = { null },
                )
            }
        }
        }
    }

    @Test
    fun `buildComposerViewerGallery preserves order, start index, titles, and lazy loading`() {
        runBlocking {
        val img1 = Attachment(id = "att-1", type = "image", name = "first.png", mimeType = "image/png", thumb = sampleThumbUrl)
        val img2 = PendingComposerUpload(
            localId = "up-2",
            name = "second.jpg",
            mimeType = "image/jpeg",
            isImage = true,
            previewUri = "content://media/2",
        )
        val selection = buildComposerImageSelection(
            attachments = listOf(img1),
            uploading = listOf(img2),
            tappedUploadId = "up-2",
        )!!
        val (gallery, startIndex) = buildComposerViewerGallery(
            selection = selection,
            readUriBytes = { byteArrayOf(42, 43) },
            readAttachmentBytes = { byteArrayOf(10, 11) },
        )
        assertEquals(2, gallery.size)
        assertEquals(1, startIndex)
        assertEquals("draft-att:att-1", gallery[0].id)
        assertEquals("first.png", gallery[0].title)
        assertNull(gallery[0].bytes)
        assertArrayEquals(sampleThumbBytes, gallery[0].previewBytes)
        assertEquals("draft-up:up-2", gallery[1].id)
        assertEquals("second.jpg", gallery[1].title)
        assertNull(gallery[1].bytes)
        assertArrayEquals(byteArrayOf(42, 43), gallery[1].load())
        assertArrayEquals(byteArrayOf(10, 11), gallery[0].load())
        }
    }

    @Test
    fun `new session controller exposes uploading preview metadata while in flight and reads staged bytes on demand`() {
        runBlocking {
        val gate = CompletableDeferred<Unit>()
        val rawBytes = byteArrayOf(11, 22, 33, 44)
        var cleanedUp = false
        val saved = LinkedHashMap<String, ByteArray>()
        val storage = object : NewSessionAttachmentStorage {
            override fun readShared(file: SharedFile): Pair<ByteArray, String> = error("unused")
            override fun discardShared(file: SharedFile) {}
            override fun saveTemp(bytes: ByteArray, mimeType: String, name: String): NewSessionPendingAttachment.LocalFile {
                val path = "/fake/$name"
                saved[path] = bytes
                return NewSessionPendingAttachment.LocalFile(path = path, mimeType = mimeType, name = name)
            }
            override fun readTemp(source: NewSessionPendingAttachment.LocalFile): ByteArray = saved.getValue(source.path)
            override fun discardTemp(source: NewSessionPendingAttachment.LocalFile) {
                saved.remove(source.path)
            }
            override fun createThumbnail(bytes: ByteArray, mimeType: String): String = sampleThumbUrl
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val controller = NewSessionAttachmentsController(
                scope = scope,
                storage = storage,
                ioDispatcher = Dispatchers.Unconfined,
            )
            val galleryReq = ComposerAttachmentUploadRequest(
                localId = "up-ns-1",
                name = "diagram.png",
                mimeType = "image/png",
                isImage = true,
                previewUri = "content://media/external/images/77",
                persistPreviewUri = true,
                load = {
                    gate.await()
                    Triple(rawBytes, "image/png", "diagram.png")
                },
            )
            val cameraReq = ComposerAttachmentUploadRequest(
                localId = "up-ns-cam",
                name = "photo.jpg",
                mimeType = "image/jpeg",
                isImage = true,
                previewUri = "content://camera/tmp.jpg",
                persistPreviewUri = false,
                load = {
                    gate.await()
                    Triple(byteArrayOf(55, 66), "image/jpeg", "photo.jpg")
                },
                onFinished = { cleanedUp = true },
            )
            controller.addPickedRequests(listOf(galleryReq, cameraReq))

            // While staging is suspended, both images are already previewable via their local URIs.
            val midState = controller.state.value
            assertEquals(2, midState.processing)
            assertEquals(listOf("up-ns-1", "up-ns-cam"), midState.uploadingItems.map { it.localId })
            val midSelection = buildComposerImageSelection(
                attachments = midState.previewAttachments,
                uploading = midState.uploadingItems,
                tappedUploadId = "up-ns-cam",
            )
            assertNotNull(midSelection)
            assertEquals(1, midSelection!!.startIndex)

            gate.complete(Unit)

            val doneState = controller.state.value
            assertEquals(0, doneState.processing)
            assertTrue(doneState.uploadingItems.isEmpty())
            assertEquals(2, doneState.items.size)
            assertTrue(cleanedUp)

            val stagedGalleryId = doneState.items[0].id
            val stagedCameraId = doneState.items[1].id
            assertEquals("content://media/external/images/77", doneState.previewUris[stagedGalleryId])
            assertNull(doneState.previewUris[stagedCameraId])
            assertEquals(stagedCameraId, controller.completedAttachmentForUpload("up-ns-cam")?.id)
            assertArrayEquals(rawBytes, controller.readPreviewBytes(stagedGalleryId))
            assertArrayEquals(byteArrayOf(55, 66), controller.readPreviewBytes(stagedCameraId))

            controller.remove(stagedGalleryId)
            assertNull(controller.state.value.previewUris[stagedGalleryId])
        } finally {
            scope.cancel()
        }
        }
    }

    @Test
    fun `attachShared clears uploadingAttachments after thumbnail-producing image finishes or fails`() {
        runBlocking {
        val successGate = CompletableDeferred<Unit>()
        val failGate = CompletableDeferred<Unit>()
        var uploadCall = 0
        val channel = FixtureChannel()
            .handle("attachments.add") {
                uploadCall += 1
                if (uploadCall == 1) {
                    successGate.await()
                    YuyuJson.encodeToJsonElement(
                        Attachment(
                            id = "att-shared-1",
                            type = "image",
                            name = "shared.png",
                            mimeType = "image/png",
                            thumb = sampleThumbUrl,
                        ),
                    )
                } else {
                    failGate.await()
                    throw IllegalStateException("upload failed")
                }
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 11 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val session = SessionModel(
            ref = SessionRef(hostId = host.id, sessionId = "sess-shared-1"),
            host = host,
            createThumbnail = { _, _ -> sampleThumbUrl },
        )
        try {
            session.attachShared(
                listOf(
                    SharedAttachmentUpload(load = { Triple(sampleThumbBytes, "image/png", "shared.png") }),
                    SharedAttachmentUpload(load = { Triple(sampleThumbBytes, "image/png", "shared-fail.png") }),
                ),
            )

            // First upload is in flight with a generated thumbnail -> visible in uploadingAttachments.
            assertEquals(2, session.state.value.uploading)
            assertEquals(1, session.state.value.uploadingAttachments.size)
            assertEquals("shared.png", session.state.value.uploadingAttachments.single().name)

            // First upload finishes; second upload starts and is now in flight.
            successGate.complete(Unit)
            assertEquals(1, session.state.value.uploading)
            assertEquals(listOf("att-shared-1"), session.state.value.attachments.map { it.id })
            assertEquals(listOf("shared-fail.png"), session.state.value.uploadingAttachments.map { it.name })

            // Second upload fails -> uploadingAttachments must be completely empty.
            failGate.complete(Unit)
            assertEquals(0, session.state.value.uploading)
            assertTrue(session.state.value.uploadingAttachments.isEmpty())
            assertEquals(listOf("att-shared-1"), session.state.value.attachments.map { it.id })
        } finally {
            host.stop()
        }
        }
    }

    @Test
    fun `attachPicked cancellation clears dynamically tracked uploadingAttachments`() {
        runBlocking {
        val uploadGate = CompletableDeferred<Unit>()
        val channel = FixtureChannel()
            .handle("attachments.add") {
                uploadGate.await()
                YuyuJson.encodeToJsonElement(
                    Attachment(id = "att-never", type = "image", name = "mystery.png", mimeType = "image/png"),
                )
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 12 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val session = SessionModel(
            ref = SessionRef(hostId = host.id, sessionId = "sess-cancel-1"),
            host = host,
            createThumbnail = { _, _ -> sampleThumbUrl },
        )
        try {
            // Untyped request starts outside trackedPending and is discovered as an image inside uploadReturningError.
            val req = ComposerAttachmentUploadRequest(
                localId = "up-dyn-1",
                name = "mystery",
                mimeType = "application/octet-stream",
                isImage = false,
                previewUri = null,
                load = { Triple(sampleThumbBytes, "image/png", "mystery.png") },
            )
            session.attachPicked(listOf(req))
            assertEquals(listOf("up-dyn-1"), session.state.value.uploadingAttachments.map { it.localId })

            // Disposing cancels the session scope mid-upload -> finally must remove dynamically added localId.
            session.dispose()
            assertEquals(0, session.state.value.uploading)
            assertTrue(session.state.value.uploadingAttachments.isEmpty())
        } finally {
            host.stop()
        }
        }
    }

    @Test
    fun `reconcileComposerViewerState keeps successful uploads open and closes or prunes dead entries`() {
        val img1 = Attachment(id = "att-1", type = "image", name = "one.png", mimeType = "image/png", thumb = sampleThumbUrl)
        val img2 = Attachment(id = "att-2", type = "image", name = "two.png", mimeType = "image/png", thumb = sampleThumbUrl)
        val up3 = PendingComposerUpload(
            localId = "up-3",
            name = "three.jpg",
            mimeType = "image/jpeg",
            isImage = true,
            previewUri = "content://media/3",
        )
        val selection = buildComposerImageSelection(
            attachments = listOf(img1, img2),
            uploading = listOf(up3),
            tappedUploadId = "up-3",
        )!!
        val initial = buildComposerViewerState(
            selection = selection,
            readUriBytes = { sampleThumbBytes },
            readAttachmentBytes = { sampleThumbBytes },
        )
        assertEquals(2, initial.startIndex)
        assertEquals("draft-up:up-3", initial.activeImageId)

        // 1. Uploading image completes normally into attachments -> viewer stays open without losing place.
        val completed3 = Attachment(id = "att-3", type = "image", name = "three.jpg", mimeType = "image/jpeg", thumb = sampleThumbUrl)
        val afterComplete = reconcileComposerViewerState(
            current = initial,
            attachments = listOf(img1, img2, completed3),
            uploading = emptyList(),
            resolveCompletedAttachment = { localId -> if (localId == "up-3") completed3 else null },
        )
        assertNotNull(afterComplete)
        assertEquals(listOf("draft-att:att-1", "draft-att:att-2", "draft-up:up-3"), afterComplete!!.images.map { it.id })
        assertEquals("draft-up:up-3", afterComplete.activeImageId)

        // 2. Non-active attachment before the active page is removed -> pruned and startIndex shifts cleanly.
        val afterPruneFirst = reconcileComposerViewerState(
            current = afterComplete,
            attachments = listOf(img2, completed3),
            uploading = emptyList(),
            resolveCompletedAttachment = { localId -> if (localId == "up-3") completed3 else null },
        )
        assertNotNull(afterPruneFirst)
        assertEquals(listOf("draft-att:att-2", "draft-up:up-3"), afterPruneFirst!!.images.map { it.id })
        assertEquals(1, afterPruneFirst.startIndex)
        assertEquals("draft-up:up-3", afterPruneFirst.activeImageId)

        // 3. Previously completed attachment is later removed/evicted while still being viewed -> viewer closes.
        assertNull(
            reconcileComposerViewerState(
                current = afterPruneFirst,
                attachments = listOf(img2),
                uploading = emptyList(),
                resolveCompletedAttachment = { localId -> if (localId == "up-3") completed3 else null },
            ),
        )

        // 4. Currently viewed in-flight upload fails -> viewer closes immediately.
        assertNull(
            reconcileComposerViewerState(
                current = initial,
                attachments = listOf(img1, img2),
                uploading = emptyList(),
                resolveCompletedAttachment = { null },
            ),
        )

        // 5. Non-active in-flight upload fails while viewing img1 -> failed upload is pruned, viewer stays on img1.
        val viewingFirst = initial.copy(startIndex = 0, activeImageId = "draft-att:att-1")
        val afterFailedOther = reconcileComposerViewerState(
            current = viewingFirst,
            attachments = listOf(img1, img2),
            uploading = emptyList(),
            resolveCompletedAttachment = { null },
        )
        assertNotNull(afterFailedOther)
        assertEquals(listOf("draft-att:att-1", "draft-att:att-2"), afterFailedOther!!.images.map { it.id })
        assertEquals(0, afterFailedOther.startIndex)
        assertEquals("draft-att:att-1", afterFailedOther.activeImageId)

        // 6. Currently viewed attached image is removed or evicted by host -> viewer closes.
        assertNull(
            reconcileComposerViewerState(
                current = afterFailedOther,
                attachments = listOf(img2),
                uploading = emptyList(),
            ),
        )

        // 7. All attachments cleared (e.g. message sent) -> viewer closes.
        assertNull(
            reconcileComposerViewerState(
                current = afterFailedOther,
                attachments = emptyList(),
                uploading = emptyList(),
            ),
        )
    }
}
