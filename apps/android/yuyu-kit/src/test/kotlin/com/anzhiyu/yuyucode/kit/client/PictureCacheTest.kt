package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.instance.InstanceStorageLayout
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.HostCache
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.UserContent
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.Base64

/**
 * Keeps pictures as the host does (`src/agent-host/attachments.ts`): an attachment's bytes as they
 * came, and a sent one in its session under the SHA-256 of them. It counts what it is asked for.
 */
private class PictureHost(
    /** The other computer a copy of a Bot's work is made on; null for this one. */
    private val copiedTo: String? = null,
    /** Runs before the host confirms a queued message. */
    private val beforeQueue: suspend () -> Unit = {},
    /** Runs before a picture is answered, as to hold the answer up. */
    private val beforeAnswer: suspend () -> Unit = {},
) : HostChannel {
    private val attachments = HashMap<String, ByteArray>()
    private val blobs = HashMap<String, ByteArray>()
    private var made = 0

    /** How often a picture's bytes were asked for. */
    var downloads = 0
        private set

    override val events: Flow<HostEvent> = emptyFlow()

    /** Gives a session a picture this device never had, as one sent from the computer. */
    fun add(picture: ByteArray, sessionId: String) {
        blobs["$sessionId/${PictureCache.nameOf(picture)}"] = picture
    }

    override suspend fun request(
        method: String,
        params: JsonObject,
        binaryUploads: Map<String, ByteArray>,
    ): JsonElement? {
        check(method == "attachments.add")
        val id = "att-${++made}"
        attachments[id] = binaryUploads.values.single()
        return ModelJson.encodeToJsonElement(
            Attachment(id = id, type = "image", name = params.obj("source").str("name")!!, mimeType = "image/jpeg"),
        )
    }

    override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
        "attachments.read" -> answer { attachments[params.str("id")] }
        "sessions.blob" -> answer { blobs["${params.str("sessionId")}/${params.str("hash")}"] }
        "sessions.queue", "sessions.prompt", "sessions.switchAgent" -> {
            take(params["content"], params.str("sessionId")!!)
            beforeQueue()
            JsonObject(emptyMap())
        }
        "sessions.create", "sessions.fork", "sessions.delegate" -> {
            val id = "new-${++made}"
            take(params["prompt"] ?: params["content"], id)
            ModelJson.encodeToJsonElement(summary(id))
        }
        "bots.copyAsMySession" -> buildJsonObject {
            put("session", ModelJson.encodeToJsonElement(summary("copy")))
            put("hostId", copiedTo)
        }
        "bots.sendMain", "bots.sendChat" -> {
            take(params["content"], "bot-chat")
            buildJsonObject {
                put("sessionId", "bot-chat")
                put("bot", ModelJson.encodeToJsonElement(BotView(id = "bot", name = "Dev", handle = "dev")))
            }
        }
        else -> JsonNull
    }

    private fun take(content: JsonElement?, sessionId: String) {
        for (part in content as? JsonArray ?: return) {
            val id = part.obj("ref").obj("attachment").str("id") ?: continue
            attachments[id]?.let { add(it, sessionId) }
        }
    }

    private suspend fun answer(find: () -> ByteArray?): JsonElement {
        downloads++
        beforeAnswer()
        val bytes = find() ?: throw HostRpcException("not_found", "Gone")
        return buildJsonObject {
            put("mimeType", "image/jpeg")
            put("bytes", Base64.getEncoder().encodeToString(bytes))
        }
    }
}

private fun summary(id: String, origin: SessionOrigin = SessionOrigin.USER) = SessionSummary(
    id = id,
    agentId = "fake-agent",
    projectPath = "/tmp/project",
    status = SessionStatus.READY,
    origin = origin,
    createdAt = 1.0,
    updatedAt = 1.0,
)

class PictureCacheTest {
    @TempDir
    lateinit var root: File

    /** What the app has of the hosts after each start: nothing but what is on disk. */
    private fun store(limit: Long = PictureCache.DEFAULT_LIMIT_BYTES, nowMs: () -> Long = System::currentTimeMillis) =
        PictureStore(root, limitBytes = limit, nowMs = nowMs)

    private fun client(host: HostChannel, pictures: PictureCache = store().of(HOST)) = HostClient(host, pictures = pictures)

    private fun file(picture: ByteArray, host: String = HOST) =
        File(File(root, PictureCache.nameOf(host.toByteArray())), PictureCache.nameOf(picture))

    private fun holds(picture: ByteArray, host: String = HOST): Boolean {
        PictureCache.awaitQueue()
        return file(picture, host).exists()
    }

    private fun picture(byte: Int, size: Int = 1_000) = ByteArray(size) { byte.toByte() }

    private suspend fun upload(picture: ByteArray, client: HostClient): Attachment =
        client.addAttachment(picture, "image/jpeg", "Image 1", thumb = null)

    private suspend fun content(picture: ByteArray, client: HostClient): List<UserContent> =
        listOf(UserContent.Ref(ContentRef.AttachmentRef(upload(picture, client))))

    // Sent from this device

    @Test
    fun `a picture sent from this device is never downloaded`() = runBlocking {
        val host = PictureHost()
        val picture = picture(1)
        val hash = PictureCache.nameOf(picture)
        var client = client(host)
        val attachment = upload(picture, client)

        // Opened in the composer, then sent and opened in the conversation.
        assertArrayEquals(picture, client.attachedPicture(attachment.id))
        client.queue("s1", listOf(UserContent.Text("Look"), UserContent.Ref(ContentRef.AttachmentRef(attachment))))
        assertArrayEquals(picture, client.sessionPicture("s1", hash))

        // Both again after the app was started anew.
        client = client(host)
        assertArrayEquals(picture, client.attachedPicture(attachment.id))
        assertArrayEquals(picture, client.sessionPicture("s1", hash))
        assertEquals(0, host.downloads)
    }

    /** `attachments.test.ts` holds the host to the same bytes and the same name. */
    @Test
    fun `the host names a sent picture by what this device sent`() = runBlocking {
        val gif = Base64.getDecoder().decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
        val host = PictureHost()
        val client = client(host)
        upload(gif, client)
        val blob = "ef1955ae757c8b966c83248350331bd3a30f658ced11f387f8ebf05ab3368629"
        assertArrayEquals(gif, client.sessionPicture("s1", blob))
        assertEquals(0, host.downloads)
    }

    @Test
    fun `every way of sending makes the pictures the session's`() = runBlocking {
        val host = PictureHost()
        val pictures = store().of(HOST)
        val client = client(host, pictures)
        val sessions = listOf(
            client.createSession("fake-agent", null, prompt = content(picture(1), client)).id,
            client.sendBotMain("bot", "", content(picture(2), client)).sessionId,
            client.sendBotChat("bot", "c1", "", content(picture(3), client)).sessionId,
            client.delegate("s1", "fake-agent", content(picture(4), client)).id,
            "queued".also { client.queue(it, content(picture(5), client)) },
            "prompted".also { client.prompt(it, content(picture(6), client)) },
            "switched".also { client.switchAgent(it, "fake-agent", content(picture(7), client)) },
        )
        for (byte in 1..7) assertTrue(holds(picture(byte)), "picture $byte")

        // Never opened, so only the sending says whose they are.
        pictures.forget(sessions.toSet())
        for (byte in 1..7) assertFalse(holds(picture(byte)), "picture $byte")
        assertEquals(0, host.downloads)
    }

    // Fetched from the computer

    @Test
    fun `a picture only the computer has is fetched once`() = runBlocking {
        val host = PictureHost()
        val picture = picture(1)
        host.add(picture, "s1")
        assertArrayEquals(picture, client(host).sessionPicture("s1", PictureCache.nameOf(picture)))
        assertArrayEquals(picture, client(host).sessionPicture("s1", PictureCache.nameOf(picture)))
        assertEquals(1, host.downloads)
    }

    @Test
    fun `a picture that arrives after its session was deleted is not kept`() = runBlocking {
        val asked = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val host = PictureHost {
            asked.complete(Unit)
            gate.await()
        }
        val picture = picture(7)
        host.add(picture, "s1")
        val pictures = store().of(HOST)
        val client = client(host, pictures)
        val onItsWay = async { client.sessionPicture("s1", PictureCache.nameOf(picture)) }

        asked.await()
        pictures.forget(setOf("s1"))
        PictureCache.awaitQueue()
        assertEquals(1, pictures.retainedDeletedSessionCount)
        gate.complete(Unit)
        assertArrayEquals(picture, onItsWay.await())
        PictureCache.awaitQueue()
        assertFalse(holds(picture))
        assertEquals(0, pictures.retainedDeletedSessionCount)
    }

    @Test
    fun `a confirmed send after deletion removes the unsent picture`() = runBlocking {
        val asked = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val host = PictureHost(beforeQueue = {
            asked.complete(Unit)
            gate.await()
        })
        val pictures = store().of(HOST)
        val client = client(host, pictures)
        val image = picture(71)
        val attachment = upload(image, client)
        val onItsWay = async {
            client.queue("s1", listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment))))
        }

        asked.await()
        pictures.forget(setOf("s1"))
        PictureCache.awaitQueue()
        assertEquals(1, pictures.retainedDeletedSessionCount)
        gate.complete(Unit)
        onItsWay.await()
        PictureCache.awaitQueue()

        assertFalse(holds(image))
        assertEquals(0, pictures.retainedDeletedSessionCount)
    }

    @Test
    fun `reading a deleted session does not reclaim a shared picture after a restart`() = runBlocking {
        val pictures = store().of(HOST)
        val host = PictureHost()
        val client = client(host, pictures)
        val image = picture(8)
        val attachment = upload(image, client)
        client.queue("s1", listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment))))
        client.queue("s2", listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment))))

        pictures.forget(setOf("s1"))
        assertArrayEquals(image, client.sessionPicture("s1", PictureCache.nameOf(image)))
        val reopened = store().of(HOST)
        assertArrayEquals(image, client(host, reopened).sessionPicture("s1", PictureCache.nameOf(image)))
        reopened.forget(setOf("s2"))

        assertFalse(holds(image))
        assertEquals(0, reopened.retainedDeletedSessionCount)
    }

    @Test
    fun `reading another session picture does not keep it from being fetched for that session`() = runBlocking {
        val pictures = store().of(HOST)
        val host = PictureHost()
        val client = client(host, pictures)
        val image = picture(9)
        val attachment = upload(image, client)
        client.queue("s1", listOf(UserContent.Ref(ContentRef.AttachmentRef(attachment))))
        PictureCache.awaitQueue()
        host.add(image, "s2")

        assertArrayEquals(image, client.sessionPicture("s2", PictureCache.nameOf(image)))
        pictures.forget(setOf("s1"))
        assertFalse(holds(image))
        assertArrayEquals(image, client.sessionPicture("s2", PictureCache.nameOf(image)))
        assertEquals(1, host.downloads)
        assertTrue(holds(image))
        pictures.forget(setOf("s2"))

        assertFalse(holds(image))
        assertEquals(0, pictures.retainedDeletedSessionCount)
    }

    @Test
    fun `an omitted index picture is associated when read`() = runBlocking {
        val pictures = store().of(HOST)
        val client = client(PictureHost(), pictures)
        val image = picture(10)
        pictures.keep(image, "a10", since = pictures.clearing)
        PictureCache.awaitQueue()
        File(file(image).parentFile, "index.json").writeText("{}")

        assertArrayEquals(image, client.sessionPicture("s1", PictureCache.nameOf(image)))
        pictures.forget(setOf("s1"))

        assertFalse(holds(image))
        assertEquals(0, pictures.retainedDeletedSessionCount)
    }

    @Test
    fun `a picture whose file was damaged is fetched again`() = runBlocking {
        val host = PictureHost()
        val picture = picture(1)
        val client = client(host)
        client.queue("s1", content(picture, client))
        assertTrue(holds(picture))
        file(picture).writeBytes(picture.copyOf().also { it[10] = 9 })

        val hash = PictureCache.nameOf(picture)
        assertArrayEquals(picture, client.sessionPicture("s1", hash))
        assertEquals(1, host.downloads)
        // What came is kept in the damaged one's place.
        assertArrayEquals(picture, client.sessionPicture("s1", hash))
        assertEquals(1, host.downloads)
    }

    @Test
    fun `a picture is kept only under its own name`() = runBlocking {
        val pictures = store().of(HOST)
        val picture = picture(1)
        val other = PictureCache.nameOf(picture(2))
        pictures.keep(picture, hash = other, sessionId = "s1", since = pictures.clearing)
        pictures.keep(picture, hash = "../outside", sessionId = "s1", since = pictures.clearing)
        assertNull(pictures.bytes(other, "s1"))
        assertFalse(holds(picture))

        // The host's word for a picture is never followed out of the folder, not even to delete it.
        pictures.keep(picture(3), attachmentId = "a1", since = pictures.clearing)
        val outside = File(root, "outside").apply { writeBytes(picture) }
        assertNull(pictures.bytes("../outside", "s1"))
        assertTrue(outside.exists())
    }

    // What goes, and when

    @Test
    fun `all hosts share one limit and the longest unseen go first`() = runBlocking {
        assertEquals(200_000_000L, PictureCache.DEFAULT_LIMIT_BYTES)
        var now = 1_000_000L
        val store = store(limit = 3_000) { now }
        val mini = store.of("mini")
        val laptop = store.of("laptop")
        suspend fun later() {
            PictureCache.awaitQueue()
            now += 60_000
        }
        mini.keep(picture(1), "a1", since = 0)
        later()
        laptop.keep(picture(2), "a2", since = 0)
        later()
        mini.keep(picture(3), "a3", since = 0)
        later()
        // The first is looked at again, which leaves the laptop's as the longest unseen.
        assertArrayEquals(picture(1), mini.bytes("a1"))
        later()
        mini.keep(picture(4), "a4", since = 0)

        assertFalse(holds(picture(2), "laptop"))
        assertNull(laptop.bytes("a2"))
        for (byte in listOf(1, 3, 4)) assertArrayEquals(picture(byte), mini.bytes("a$byte"))
    }

    @Test
    fun `the servers' pictures share the limit too`() = runBlocking {
        val folders = InstanceStorageLayout.Companion
        File(root, "instances/company").mkdirs()
        var now = 1_000_000L
        fun store(at: File) = PictureStore(at, 1_500, { folders.allPicturesDirs(root) }) { now }
        val official = store(File(root, "pictures")).of(HOST)
        val company = store(File(root, "instances/company/pictures")).of(HOST)
        official.keep(picture(1), "a1", since = 0)
        PictureCache.awaitQueue()
        now += 60_000
        company.keep(picture(2), "a2", since = 0)
        assertNull(official.bytes("a1"))
        assertArrayEquals(picture(2), company.bytes("a2"))
    }

    @Test
    fun `clearing takes every picture and the one on its way`() = runBlocking {
        val asked = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val host = PictureHost {
            asked.complete(Unit)
            gate.await()
        }
        host.add(picture(2), "s1")
        val store = store()
        val client = client(host, store.of(HOST))
        upload(picture(1), client)
        store.of("other").keep(picture(3), "a3", since = 0)
        assertTrue(holds(picture(1)))

        val onItsWay = async { client.sessionPicture("s1", PictureCache.nameOf(picture(2))) }
        asked.await()
        store.clearAllAndWait()
        assertFalse(file(picture(1)).exists())
        assertFalse(file(picture(3), "other").exists())
        gate.complete(Unit)
        assertArrayEquals(picture(2), onItsWay.await())
        assertFalse(holds(picture(2)))

        // New ones are kept again.
        upload(picture(4), client)
        assertTrue(holds(picture(4)))
    }

    @Test
    fun `removing a computer leaves another's copy of the same picture`() = runBlocking {
        val store = store()
        store.of("mini").keep(picture(1), "a1", since = 0)
        store.of("laptop").keep(picture(1), "a1", since = 0)
        assertTrue(holds(picture(1), "mini"))
        store.remove("mini")
        assertFalse(holds(picture(1), "mini"))
        assertNull(store.of("mini").bytes("a1"))
        assertArrayEquals(picture(1), store.of("laptop").bytes("a1"))
    }

    @Test
    fun `nothing is written once a server's folders are about to go`() {
        val store = store()
        val pictures = store.of(HOST)
        val before = pictures.clearing
        store.stopWriting()
        pictures.keep(picture(1), "a1", since = before)
        pictures.keep(picture(2), "a2", since = pictures.clearing)
        store.of("other").keep(picture(3), "a3", since = store.of("other").clearing)
        PictureCache.awaitQueue()
        assertEquals(emptyList<String>(), root.list()!!.toList())
    }

    @Test
    fun `a deleted session takes only the pictures no other uses`() = runBlocking {
        val pictures = store().of(HOST)
        val client = client(PictureHost(), pictures)
        val (own, shared, forked, unsent) = (1..4).map { picture(it) }
        client.queue("s1", content(forked, client))
        val forks = listOf(client.fork("s1").id, client.forkSession("s1", entryId = "a-1").id)
        client.queue("s1", content(own, client))
        client.queue("s1", content(shared, client))
        client.queue("s2", content(shared, client))
        val draft = upload(unsent, client)

        pictures.forget(setOf("s1"))
        assertFalse(holds(own))
        assertTrue(holds(shared))
        assertTrue(holds(forked))
        assertTrue(holds(unsent))
        assertEquals(0, pictures.retainedDeletedSessionCount)

        pictures.forget(setOf("s2", forks[0]))
        assertFalse(holds(shared))
        assertTrue(holds(forked))
        pictures.forget(setOf(forks[1]))
        assertFalse(holds(forked))
        assertTrue(holds(unsent))

        // A picture taken out of its draft before it was sent has no one left either.
        client.removeAttachment(draft.id)
        assertFalse(holds(unsent))
        assertEquals(0, pictures.retainedDeletedSessionCount)
    }

    /** A copy made on another computer uses nothing kept for this one. */
    @Test
    fun `a copy of a Bot's work keeps the pictures of the deleted session`() = runBlocking {
        for (copiedTo in listOf(null, "other-host")) {
            val pictures = store().of(HOST)
            val client = client(PictureHost(copiedTo = copiedTo), pictures)
            val source = if (copiedTo == null) "s-local" else "s-other-host"
            client.queue(source, content(picture(1), client))
            val copy = client.copyBotWorkAsMySession(source)

            pictures.forget(setOf(source))
            assertEquals(copiedTo == null, holds(picture(1)))
            pictures.forget(setOf(copy.session.id))
            assertFalse(holds(picture(1)))
        }
    }

    @Test
    fun `an index that cannot be read deletes nothing`() = runBlocking {
        val pictures = store().of(HOST)
        val picture = picture(1)
        pictures.keep(picture, "a1", since = 0)
        pictures.sent(listOf("a1"), "s1")
        assertTrue(holds(picture))
        val index = File(file(picture).parentFile, "index.json")
        val saved = index.readText()

        // What stands in its place can't be read, and says nothing about what the index holds.
        index.delete()
        index.mkdir()
        pictures.forget(setOf("s1"))
        assertTrue(holds(picture))
        index.delete()
        index.writeText(saved)
        assertArrayEquals(picture, pictures.bytes("a1"))

        // Damaged, it knows no owners, and the pictures are still found by their names.
        index.writeText("{")
        assertArrayEquals(picture, pictures.bytes(PictureCache.nameOf(picture), "s1"))
        pictures.forget(setOf("s1"))
        assertNull(pictures.bytes("a1"))
        assertFalse(holds(picture))
    }

    @Test
    fun `only sessions the host would list count as deleted`() {
        val cache = HostCache()
        cache.loadSessions(
            listOf(
                summary("kept"),
                summary("gone"),
                summary("routine", SessionOrigin.ROUTINE),
                summary("newer", SessionOrigin.UNKNOWN),
            ),
        )
        val before = cache.summaries
        cache.loadSessions(listOf(summary("kept")))
        assertEquals(setOf("gone"), cache.deletedSessions(before))
    }

    private companion object {
        const val HOST = "host-1"
    }
}
