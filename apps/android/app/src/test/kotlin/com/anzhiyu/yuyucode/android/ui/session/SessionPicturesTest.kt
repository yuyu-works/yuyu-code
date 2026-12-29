package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.composer.loadHostComposerAttachmentBytes
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.PictureCache
import com.anzhiyu.yuyucode.kit.client.PictureStore
import com.anzhiyu.yuyucode.kit.client.SessionListDelta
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
import com.anzhiyu.yuyucode.kit.remote.SESSION_LIST_DELTA_FEATURE
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.security.MessageDigest
import java.util.Base64

class SessionPicturesTest {
    @TempDir
    lateinit var folder: File

    private val photo = ByteArray(1_000) { it.toByte() }
    private val hash = MessageDigest.getInstance("SHA-256").digest(photo).joinToString("") { "%02x".format(it) }
    private val downloads = mutableListOf<String>()
    private var sessions = listOf(summary("s1"), summary("s2"))
    private var sessionDelta: SessionListDelta? = null
    private var beforeBlob: suspend () -> Unit = {}
    private var answerBlob = false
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
        val channel = FixtureChannel(features = setOf("load", "image-refs", "tool-digests", SESSION_LIST_DELTA_FEATURE))
            .handle("attachments.add") {
                YuyuJson.encodeToJsonElement(
                    Attachment(id = "att-1", type = "image", name = "photo.jpg", mimeType = "image/jpeg"),
                )
            }
            .handle("sessions.list") {
                YuyuJson.encodeToJsonElement(
                    sessionDelta ?: SessionListDelta(revision = 1L, full = true, changed = sessions, removed = emptyList()),
                )
            }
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
                beforeBlob()
                if (method == "sessions.blob" && answerBlob) {
                    return@handle buildJsonObject {
                        put("mimeType", "image/jpeg")
                        put("bytes", Base64.getEncoder().encodeToString(photo))
                    }
                }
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
    fun forget() {
        drafts.stopWriting()
        sessionBlobCache.clear()
    }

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

        // The computer lists s2 no more while the app is away.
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

        sessionDelta = SessionListDelta(revision = 2L, full = false, changed = emptyList(), removed = listOf("s2"))
        first.refreshAll()
        assertNull(first.client.pictures.bytes(remote.id))
        assertNull(drafts.read(first.id, "s1"))
        assertNull(drafts.read(first.id, "s2"))
    }

    @Test
    fun `a full session list missing a session keeps its draft and forgets sent pictures`() = runBlocking {
        val first = host()
        first.refreshAll()
        val sent = takePhoto(first)
        first.client.queue("s1", listOf(UserContent.Ref(ContentRef.AttachmentRef(sent))))

        val draftPhoto = photo.copyOf().also { it[0] = 3 }
        val draftAttachment = Attachment(
            id = "draft-picture",
            type = "image",
            name = "Draft",
            mimeType = "image/jpeg",
        )
        first.client.pictures.keep(draftPhoto, draftAttachment.id, since = first.client.pictures.clearing)
        val draft = SessionDraft(
            text = "Keep this text",
            attachments = listOf(draftAttachment),
            unsent = listOf(
                UnsentMessage(
                    text = "Keep this queued message",
                    content = listOf(UserContent.Ref(ContentRef.AttachmentRef(draftAttachment))),
                    createdAt = 2L,
                ),
            ),
        )
        first.saveDraft("s1", draft)
        drafts.flushNow()

        sessionDelta = SessionListDelta(revision = 2L, full = true, changed = listOf(summary("s2")), removed = emptyList())
        first.refreshAll()

        assertEquals(draft, drafts.read(first.id, "s1"))
        assertNull(first.client.pictures.bytes(sent.id))
        assertArrayEquals(draftPhoto, first.client.pictures.bytes(draftAttachment.id))
    }

    @Test
    fun `an old page read after restart does not reclaim a deleted session picture`() = runBlocking {
        val first = host()
        first.refreshAll()
        val attachment = takePhoto(first)
        val content = listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment)))
        first.client.queue("s1", content)
        first.client.queue("s2", content)

        first.deleteSession("s1")
        sessions = listOf(summary("s2"))
        val reopened = host()
        reopened.refreshAll()
        val image = ConversationImage.Inline(ContentRef.Image(mimeType = "image/jpeg", blob = hash))
        assertArrayEquals(photo, loadConversationImageBytes(reopened, "s1", image))

        reopened.deleteSession("s2")
        assertNull(reopened.client.pictures.bytes(hash, "s2"))
    }

    @Test
    fun `a download that finishes after deletion leaves no picture`() = runBlocking {
        val asked = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        beforeBlob = {
            asked.complete(Unit)
            gate.await()
        }
        answerBlob = true
        val first = host()
        first.refreshAll()
        val image = ConversationImage.Inline(ContentRef.Image(mimeType = "image/jpeg", blob = hash))
        val onItsWay = async { loadConversationImageBytes(first, "s1", image) }

        asked.await()
        first.deleteSession("s1")
        gate.complete(Unit)
        assertArrayEquals(photo, onItsWay.await())

        assertNull(first.client.pictures.bytes(hash, "s1"))
    }

}
