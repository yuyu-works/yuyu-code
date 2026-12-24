package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.composer.loadHostComposerAttachmentBytes
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.PictureStore
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.UnsentMessage
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.security.MessageDigest

class SessionPicturesTest {
    @TempDir
    lateinit var folder: File

    private val photo = ByteArray(1_000) { it.toByte() }
    private val hash = MessageDigest.getInstance("SHA-256").digest(photo).joinToString("") { "%02x".format(it) }
    private val downloads = mutableListOf<String>()
    private var sessions = listOf(summary("s1"), summary("s2"))
    private val drafts by lazy { DraftStore(File(folder, "drafts"), delayMillis = 0L) }

    private fun summary(id: String) = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work/demo",
        status = SessionStatus.READY,
        origin = SessionOrigin.USER,
        createdAt = 1.0,
        updatedAt = 1.0,
    )

    private fun channel(): FixtureChannel {
        val channel = FixtureChannel()
            .handle("attachments.add") {
                YuyuJson.encodeToJsonElement(
                    Attachment(id = "att-1", type = "image", name = "photo.jpg", mimeType = "image/jpeg"),
                )
            }
            .handle("sessions.list") { YuyuJson.encodeToJsonElement(sessions) }
            .handle("sessions.queue") { JsonObject(emptyMap()) }
            .handle("sessions.delete") { JsonNull }
            .handle("projects.noProject") { JsonNull }
            .handle("agentProviders.listAll") { buildJsonObject {} }
        for (list in listOf("projects.list", "agents.list", "agents.options", "tasks.list", "bots.list", "providers.list")) {
            channel.handle(list) { buildJsonArray {} }
        }
        for (method in listOf("attachments.read", "sessions.blob")) {
            channel.handle(method) {
                downloads += method
                throw HostRpcException("offline", "Computer is offline")
            }
        }
        return channel
    }

    /** What the app has of the computer after each start: nothing but what is on disk. */
    private fun host(): HostModel {
        sessionBlobCache.clear()
        val known = KnownHost(name = "Studio", publicKey = ByteArray(32) { 11 })
        return HostModel(
            knownHost = known,
            channel = channel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
            drafts = drafts,
            pictures = PictureStore(folder).of(known.id),
        )
    }

    /** Takes a photo in the composer, whose file is gone once it is uploaded. */
    private suspend fun takePhoto(host: HostModel, sessionId: String = "s1"): Attachment {
        val session = SessionModel(SessionRef(host.id, sessionId), host, createThumbnail = { _, _ -> null })
        val error = session.attachNow { Triple(photo, "image/jpeg", "photo.jpg") }
        assertNull(error)
        val attachment = session.state.value.attachments.single()
        assertNull(session.state.value.attachmentPreviewUris[attachment.id])
        return attachment
    }

    @AfterEach
    fun forget() = sessionBlobCache.clear()

    @Test
    fun `a photo taken here opens in the composer without the computer`() = runBlocking {
        val attachment = takePhoto(host())
        assertArrayEquals(photo, loadHostComposerAttachmentBytes(host(), attachment, "s1"))
        assertEquals(emptyList<String>(), downloads)
    }

    @Test
    fun `a picture sent from here shows and opens in the conversation without the computer`() = runBlocking {
        val first = host()
        val attachment = takePhoto(first)
        first.client.queue("s1", listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment))))

        val sent = ConversationImage.Attached(attachment.copy(blob = hash))
        val inline = ConversationImage.Inline(ContentRef.Image(mimeType = "image/jpeg", blob = hash))
        for (image in listOf(sent, inline, ConversationImage.Attached(attachment))) {
            assertArrayEquals(photo, loadConversationImageBytes(host(), "s1", image))
            // Offline the tiles take what is kept, without asking.
            assertArrayEquals(photo, keptConversationImageBytes(host(), "s1", image))
        }
        assertEquals(emptyList<String>(), downloads)
    }

    @Test
    fun `a session deleted here or while the app was closed takes its pictures`() = runBlocking {
        val first = host()
        val attachment = takePhoto(first)
        val content = listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment)))
        first.client.queue("s1", content)
        first.client.queue("s2", content)
        first.refreshAll()

        first.deleteSession("s1")
        assertArrayEquals(photo, first.client.pictures.bytes(hash, "s2"))

        // The computer lists s2 no more.
        sessions = emptyList()
        first.refreshAll()
        assertNull(first.client.pictures.bytes(hash, "s2"))
    }

    @Test
    fun `deleting a session removes its unsent draft pictures`() = runBlocking {
        val first = host()
        first.refreshAll()
        val local = Attachment(id = "local-draft", type = "image", name = "Local", mimeType = "image/jpeg")
        val remote = Attachment(id = "remote-draft", type = "image", name = "Remote", mimeType = "image/jpeg")
        val remotePhoto = photo.copyOf().also { it[0] = 2 }
        first.client.pictures.keep(photo, local.id, since = first.client.pictures.clearing)
        first.client.pictures.keep(remotePhoto, remote.id, since = first.client.pictures.clearing)
        first.saveDraft("s1", SessionDraft(attachments = listOf(local)))
        first.saveDraft(
            "s2",
            SessionDraft(
                unsent = listOf(
                    UnsentMessage(
                        text = "Queued photo",
                        content = listOf(UserContent.Ref(ContentRef.AttachmentRef(remote))),
                        createdAt = 1L,
                    ),
                ),
            ),
        )
        drafts.flushNow()
        assertArrayEquals(photo, first.client.pictures.bytes(local.id))
        assertArrayEquals(remotePhoto, first.client.pictures.bytes(remote.id))

        first.deleteSession("s1")
        assertNull(first.client.pictures.bytes(local.id))
        assertArrayEquals(remotePhoto, first.client.pictures.bytes(remote.id))

        sessions = emptyList()
        first.refreshAll()
        assertNull(first.client.pictures.bytes(remote.id))
        assertNull(drafts.read(first.id, "s1"))
        assertNull(drafts.read(first.id, "s2"))
    }
}
