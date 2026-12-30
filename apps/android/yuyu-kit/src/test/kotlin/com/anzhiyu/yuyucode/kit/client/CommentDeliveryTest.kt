package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.CommentThread
import com.anzhiyu.yuyucode.kit.model.ModelJson
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource

class CommentDeliveryTest {
    @TempDir lateinit var folder: File

    // The prior process cannot run a background confirmation on the new process's channel.
    private fun open(device: String = "phone", host: String = "computer", account: String = "account") =
        SendOnce(client, CoroutineScope(Job().apply { cancel() }), CommentDeliveryStore(folder, host, account) { device })

    private val first = """{"author":{"person":"a"},"n":4,"createdAt":12,"body":"first"}"""
    private val later = """{"author":{"person":"a"},"n":8,"createdAt":14,"body":"later"}"""
    private val old = """{"author":{"person":"a"},"n":0,"createdAt":1,"sentAt":2,"body":"old text"}"""
    private val answer = """{"author":{"person":"agent","session":"s"},"n":1,"createdAt":3,"body":"answer"}"""

    private fun thread(vararg rows: String): CommentThread = ModelJson.decodeFromString(
        CommentThread.serializer(),
        """{"id":"t","anchor":{"version":1,"path":"index.html"},"comments":[${rows.joinToString()}]}""",
    )

    private var live = thread(first)
    private val channel = FixtureChannel()
        .handle("artifacts.comments") { ModelJson.encodeToJsonElement(listOf(live)) }
        .respondOk("sessions.queue")
        .respondOk("artifacts.markSent")
    private val client = HostClient(channel)
    private val queues get() = channel.recorded.filter { it.method == "sessions.queue" }.map { it.params }
    private val marks get() = channel.recorded.filter { it.method == "artifacts.markSent" }.map { it.params }
    private fun JsonObject.text() = getValue("content").jsonArray.single().jsonObject.str("text")!!
    private suspend fun SendOnce.post(shown: CommentThread = live) =
        comments.send("doc", "Page", 1, listOf(shown, shown), "s")

    @Test
    fun `only the selected draft is queued and marked by its stored index and time`() = runTest {
        val once = SendOnce(client, backgroundScope)
        val shown = thread(old, answer, first)
        live = thread(old, answer, first, later)
        once.post(shown)
        val text = queues.single().text()
        assertTrue(text.contains("first"))
        assertFalse(text.contains("old text") || text.contains("answer") || text.contains("later"))
        val scope = marks.single().getValue("sentComments").jsonArray.single().jsonObject
        assertEquals("t", scope.str("threadId"))
        assertEquals(buildJsonObject { put("n", 4); put("createdAt", 12) }, scope.getValue("comments").jsonArray.single())
    }

    @Test
    fun `mark retry queues only the additional reply even after the other sheet sends`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("artifacts.markSent", "host_offline")
        repeat(2) { assertTrue(runCatching { once.post() }.isFailure) }
        assertEquals(1, queues.size)
        assertEquals(2, marks.size)
        channel.respondOk("artifacts.markSent")
        live = thread(first, later)
        once.post()
        assertEquals(2, queues.size)
        assertFalse(queues.last().text().contains("first"))
        assertTrue(queues.last().text().contains("later"))
        assertEquals(2, marks.last().getValue("sentComments").jsonArray.single().jsonObject.getValue("comments").jsonArray.size)
        val stale = live
        live = live.copy(sentAt = 20.0)
        once.post(stale)
        assertEquals(2, queues.size)
    }

    @Test
    fun `a mark retry includes only delivered drafts still pending after another device marks some`() = runTest {
        val once = SendOnce(client, backgroundScope)
        live = thread(first, later)
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { once.post() }.isFailure)
        val shown = live
        live = thread(first.replace("\"n\":4", "\"n\":4,\"sentAt\":20"), later, first.replace("\"n\":4", "\"n\":9"))
        channel.respondOk("artifacts.markSent")
        once.post(shown)
        assertEquals(1, queues.size)
        assertEquals(2, marks.size)
        val scope = marks.last().getValue("sentComments").jsonArray.single().jsonObject
        assertEquals(buildJsonObject { put("n", 8); put("createdAt", 14) }, scope.getValue("comments").jsonArray.single())
    }

    @Test
    fun `an indexed mark does not delay a new reply on the other sheet`() = runTest {
        val once = SendOnce(client, backgroundScope)
        val marking = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        channel.handle("artifacts.markSent") {
            marking.complete(Unit)
            release.await()
            JsonNull
        }
        channel.handle("artifacts.reply") { ModelJson.encodeToJsonElement(thread(first, later)) }
        val sending = async { once.post() }
        marking.await()
        val reply = async { once.comments.reply("doc", "t", "later") }
        testScheduler.runCurrent()
        try {
            assertTrue(reply.isCompleted)
            assertEquals(1, channel.recorded.count { it.method == "artifacts.reply" })
        } finally {
            release.complete(Unit)
        }
        sending.await()
        reply.await()
        assertTrue(marks.single().containsKey("sentComments"))
    }

    @Test
    fun `the two sheets share one send and a local reply waits for a legacy mark`() = runTest {
        val once = SendOnce(client, backgroundScope)
        live = thread(first.replace("\"n\":4,", ""))
        val marking = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        channel.handle("artifacts.markSent") {
            marking.complete(Unit)
            release.await()
            live = live.copy(sentAt = 22.0)
            JsonNull
        }
        channel.handle("artifacts.reply") { ModelJson.encodeToJsonElement(live) }
        val shown = live
        val firstSend = async { once.post(shown) }
        marking.await()
        val secondSend = async { once.post(shown) }
        val reply = async { once.comments.reply("doc", "t", "new reply") }
        testScheduler.runCurrent()
        assertTrue(channel.recorded.none { it.method == "artifacts.reply" })
        release.complete(Unit)
        firstSend.await()
        secondSend.await()
        reply.await()
        assertEquals(1, queues.size)
        assertFalse(marks.single().containsKey("sentComments"))
    }

    @Test
    fun `a legacy host marks only a reread unchanged thread`() = runTest {
        val once = SendOnce(client, backgroundScope)
        val a = first.replace("\"n\":4,", "")
        val b = later.replace("\"n\":8,", "")
        live = thread(a)
        channel.handle("sessions.queue") {
            live = thread(a, b)
            JsonNull
        }
        once.post()
        assertTrue(marks.isEmpty())
        once.post()
        assertEquals(2, queues.size)
        assertFalse(queues.last().text().contains("first"))
        assertTrue(queues.last().text().contains("later"))
        assertFalse(marks.single().containsKey("sentComments"))
    }

    @Test
    fun `legacy marking tolerates an agent reply but requires the same user comments`() = runTest {
        val once = SendOnce(client, backgroundScope)
        val user = first.replace("\"n\":4,", "")
        val agent = answer.replace("\"n\":1,", "")
        live = thread(user)
        channel.handle("sessions.queue") {
            live = thread(user, agent)
            JsonNull
        }
        once.post()
        assertEquals(1, marks.size)
        assertFalse(marks.single().containsKey("sentComments"))

        live = thread(user, agent, later.replace("\"n\":8,", ""))
        channel.handle("sessions.queue") {
            live = thread(user.replace("first", "edited"), agent, later.replace("\"n\":8,", ""))
            JsonNull
        }
        once.post()
        assertEquals(2, queues.size)
        assertEquals(1, marks.size)
    }

    @Test
    fun `a shorter legacy selection can retry marking without resending an earlier prefix`() = runTest {
        val once = SendOnce(client, backgroundScope)
        val a = first.replace("\"n\":4,", "")
        val b = later.replace("\"n\":8,", "")
        live = thread(a, b)
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { once.post() }.isFailure)
        channel.respondOk("artifacts.markSent")
        once.post(thread(a))
        assertEquals(1, queues.size)
        assertEquals(2, marks.size)
    }

    @Test
    fun `a lost receipt is reconciled before sending a changed selection`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("sessions.queue", "timeout")
        channel.respondJson("sessions.checkSend", """{"sent":true}""")
        assertTrue(runCatching { once.post() }.isFailure)
        live = thread(first, later)
        channel.respondOk("sessions.queue")
        once.post()
        testScheduler.runCurrent()
        assertEquals(2, queues.size)
        assertFalse(queues.last().text().contains("first"))
        assertTrue(queues.last().text().contains("later"))
    }

    @Test
    fun `a pending or incomplete receipt holds a changed selection until the first send settles`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("sessions.queue", "timeout")
        assertTrue(runCatching { once.post() }.isFailure)
        live = thread(first, later)
        channel.respondOk("sessions.queue")
        for (receipt in listOf("""{"sent":false,"pending":true}""", "{}", """{"sent":"false"}""")) {
            channel.respondJson("sessions.checkSend", receipt)
            assertTrue(runCatching { once.post() }.isFailure)
            assertEquals(1, queues.size)
            assertTrue(marks.isEmpty())
        }
        channel.respondJson("sessions.checkSend", """{"sent":true}""")
        once.post()
        assertEquals(2, queues.size)
        assertFalse(queues.last().text().contains("first"))
        assertTrue(queues.last().text().contains("later"))
    }

    @Test
    fun `a confirmed missing queue permits a changed retry`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("sessions.queue", "timeout")
        channel.respondJson("sessions.checkSend", """{"sent":false}""")
        assertTrue(runCatching { once.post() }.isFailure)
        live = thread(first, later)
        channel.respondOk("sessions.queue")
        once.post()
        assertEquals(2, queues.map { it.str("requestId") }.toSet().size)
        assertTrue(queues.last().text().contains("first"))
        assertTrue(queues.last().text().contains("later"))
    }

    @ParameterizedTest
    @ValueSource(strings = ["unknown_method", "method_not_found"])
    fun `retrying on a host without receipts reuses the saved request ID`(code: String) = runTest {
        channel.fail("sessions.queue", "timeout")
        assertTrue(runCatching { open().post() }.exceptionOrNull() is HostRpcException)
        val requestId = queues.single().str("requestId")!!
        assertTrue(marks.isEmpty())
        channel.fail("sessions.checkSend", code)
        channel.respondOk("sessions.queue")
        assertTrue(open().post())
        val check = channel.recorded.single { it.method == "sessions.checkSend" }
        assertEquals(requestId, check.params.str("requestId"))
        assertEquals(listOf(requestId, requestId), queues.map { it.str("requestId") })
        assertEquals(1, marks.size)
    }

    @Test
    fun `background confirmation stops on an unknown method without resending`() = runTest {
        val once = SendOnce(client, backgroundScope, wait = {})
        channel.fail("sessions.queue", "timeout")
        channel.fail("sessions.checkSend", "unknown_method")
        assertTrue(runCatching { once.post() }.exceptionOrNull() is HostRpcException)
        testScheduler.runCurrent()
        assertEquals(1, channel.recorded.count { it.method == "sessions.checkSend" })
        assertEquals(1, queues.size)
        assertTrue(marks.isEmpty())
    }

    @ParameterizedTest
    @ValueSource(strings = ["missing", "negative", "fractional"])
    fun `an invalid indexed draft cannot block other threads`(problem: String) = runTest {
        val draft = thread(later).comments.single()
        val invalid = when (problem) {
            "missing" -> draft.copy(n = null)
            "negative" -> draft.copy(n = -1)
            else -> draft.copy(createdAt = 3.5)
        }
        val other = thread(old).copy(id = "u", comments = thread(old).comments + invalid)
        channel.handle("artifacts.comments") { ModelJson.encodeToJsonElement(listOf(live, other)) }
        val once = SendOnce(client, backgroundScope)
        assertTrue(once.comments.send("doc", "Page", 1, listOf(live, other), "s"))
        assertFalse(queues.single().text().contains("later"))
        assertEquals(JsonPrimitive("t"), marks.single().getValue("threadIds").jsonArray.single())
    }

    @Test
    fun `an unreadable neighbor cannot block an intact thread or erase its own receipt`() = runTest {
        val once = SendOnce(client, backgroundScope)
        val other = thread(later).copy(id = "u")
        var damaged = false
        channel.handle("artifacts.comments") {
            buildJsonArray {
                add(ModelJson.encodeToJsonElement(live))
                if (damaged) add(buildJsonObject { put("id", "u"); put("anchor", JsonNull) })
                else add(ModelJson.encodeToJsonElement(other))
                add(JsonNull)
            }
        }
        channel.handle("sessions.queue") {
            damaged = true
            JsonNull
        }
        assertTrue(once.comments.send("doc", "Page", 1, listOf(live, other), "s"))
        assertEquals(JsonPrimitive("t"), marks.single().getValue("threadIds").jsonArray.single())
        damaged = false
        assertTrue(once.post(other))
        assertEquals(1, queues.size)
        assertEquals(JsonPrimitive("u"), marks.last().getValue("threadIds").jsonArray.single())
    }

    @Test
    fun `unknown receipts retain the request identity and malformed reads never mark`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("sessions.queue", "timeout")
        assertTrue(runCatching { once.post() }.isFailure)
        // yuyu: An unknown result needs another check, not another queue call.
        channel.fail("sessions.checkSend", "timeout")
        assertTrue(runCatching { once.post() }.exceptionOrNull() is UnconfirmedComments)
        assertEquals(1, queues.size)
        channel.respondJson("sessions.checkSend", """{"sent":false}""")
        channel.handle("sessions.queue") {
            channel.respondJson("artifacts.comments", """{"unavailable":true}""")
            JsonNull
        }
        assertTrue(runCatching { once.post() }.isFailure)
        assertEquals(2, queues.size)
        assertEquals(1, queues.map { it.str("requestId") }.toSet().size)
        assertTrue(marks.isEmpty())
    }

    @Test
    fun `a malformed background receipt cannot mark an unconfirmed send`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("sessions.queue", "timeout")
        channel.respondJson("sessions.checkSend", """{"sent":"true"}""")
        assertTrue(runCatching { once.post() }.isFailure)
        testScheduler.runCurrent()
        assertTrue(marks.isEmpty())
        assertEquals(1, queues.size)
    }

    @Test
    fun `a pending queue is not sent again even if the selection is unchanged`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("sessions.queue", "timeout")
        assertTrue(runCatching { once.post() }.isFailure)
        channel.respondOk("sessions.queue")
        channel.respondJson("sessions.checkSend", """{"pending":true,"sent":false}""")
        assertTrue(runCatching { once.post() }.isFailure)
        assertEquals(1, queues.size)
        assertTrue(marks.isEmpty())
    }

    @Test
    fun `switching the selected session only marks the original receipt`() = runTest {
        val once = SendOnce(client, backgroundScope)
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { once.post() }.isFailure)
        channel.respondOk("artifacts.markSent")
        once.comments.send("doc", "Page", 1, listOf(live), "other")
        assertEquals(1, queues.size)
        assertEquals(listOf("s", "s"), marks.map { it.str("sessionId") })
    }

    @Test
    fun `a new sender checks the original queue after a restart even if the target changed`() = runTest {
        channel.fail("sessions.queue", "timeout")
        assertTrue(runCatching { open().post() }.isFailure)
        val requestId = queues.single().str("requestId")
        channel.respondJson("sessions.checkSend", """{"sent":true}""")
        channel.respondOk("sessions.queue")
        open().comments.send("doc", "Page", 1, listOf(live), "other")
        assertEquals(1, queues.size)
        val check = channel.recorded.first { it.method == "sessions.checkSend" }
        assertEquals(requestId, check.params.str("requestId"))
        assertEquals("s", check.params.str("scope"))
        assertEquals("s", marks.single().str("sessionId"))
    }

    @Test
    fun `reservations are durable before queueing and uncertain replies only prompt a check`() = runTest {
        channel.handle("sessions.queue") { params ->
            val record = folder.walkTopDown().single { it.extension == "comments" }.readText()
            assertTrue(record.contains(params.str("requestId")!!))
            assertFalse(record.contains("first") || record.contains("index.html"))
            throw HostRpcException("timeout", "timeout")
        }
        assertTrue(runCatching { open().post() }.exceptionOrNull() is HostRpcException)
        channel.respondOk("sessions.queue")
        for (result in listOf("""{"pending":true,"sent":false}""", "{}", """{"sent":"true"}""")) {
            channel.respondJson("sessions.checkSend", result)
            assertTrue(runCatching { open().post() }.exceptionOrNull() is UnconfirmedComments)
            assertEquals(1, queues.size)
            assertTrue(marks.isEmpty())
        }
        channel.respondJson("sessions.checkSend", """{"sent":false}""")
        open().post()
        assertEquals(2, queues.size)
        assertEquals(1, queues.map { it.str("requestId") }.toSet().size)
        assertEquals(1, marks.size)
        assertTrue(folder.walkTopDown().none { it.isFile })
    }

    @Test
    fun `a confirmed queue survives a failed mark and never moves an earlier draft to a new session`() = runTest {
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { open().post() }.isFailure)
        channel.respondOk("artifacts.markSent")
        live = thread(first, later)
        open().comments.send("doc", "Page", 1, listOf(live), "other")
        assertEquals(2, queues.size)
        assertFalse(queues.last().text().contains("first"))
        assertTrue(queues.last().text().contains("later"))
        assertEquals(listOf("s", "s", "other"), marks.map { it.str("sessionId") })
        assertEquals(listOf(4, 4, 8), marks.map {
            it.getValue("sentComments").jsonArray.single().jsonObject.getValue("comments")
                .jsonArray.single().jsonObject.getValue("n").toString().toInt()
        })
        assertTrue(folder.walkTopDown().none { it.isFile })
    }

    @Test
    fun `a computer that signs in after pairing stores new receipts under its live account`() = runTest {
        var account: String? = null
        val store = CommentDeliveryStore(folder, "computer", null, currentAccount = { account }) { "phone" }
        val once = SendOnce(client, backgroundScope, store)
        channel.handle("artifacts.reply") { ModelJson.encodeToJsonElement(live) }
        once.comments.reply("doc", "t", "reply before sign-in")
        account = "account"
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { once.post() }.isFailure)
        channel.respondOk("artifacts.markSent")
        assertTrue(open().post())
        assertEquals(1, queues.size)
        assertEquals(2, marks.size)
    }

    @Test
    fun `changing accounts between receipt checks stops the foreground retry`() = runTest {
        var account: String? = "one"
        val store = CommentDeliveryStore(folder, "computer", account, currentAccount = { account }) { "phone" }
        val once = SendOnce(client, CoroutineScope(Job().apply { cancel() }), store)
        val other = thread(later).copy(id = "u")
        channel.handle("artifacts.comments") { ModelJson.encodeToJsonElement(listOf(live, other)) }
        channel.fail("sessions.queue", "timeout")
        assertTrue(runCatching { once.post() }.isFailure)
        assertTrue(runCatching { once.post(other) }.isFailure)
        assertEquals(2, queues.size)
        channel.handle("sessions.checkSend") {
            account = "two"
            buildJsonObject { put("sent", false) }
        }
        assertTrue(runCatching { once.comments.send("doc", "Page", 1, listOf(live, other), "s") }.isFailure)
        assertEquals(1, channel.recorded.count { it.method == "sessions.checkSend" })
        assertEquals(2, channel.recorded.count { it.method == "artifacts.comments" })
    }

    @Test
    fun `a late receipt check does not run under another computer account`() = runTest {
        var account: String? = "one"
        val store = CommentDeliveryStore(folder, "computer", account, currentAccount = { account }) { "phone" }
        val once = SendOnce(client, backgroundScope, store)
        channel.fail("sessions.queue", "timeout")
        channel.respondJson("sessions.checkSend", """{"sent":true}""")
        assertTrue(runCatching { once.post() }.isFailure)
        account = "two"
        testScheduler.runCurrent()
        assertTrue(channel.recorded.none { it.method == "sessions.checkSend" })
        assertTrue(marks.isEmpty())
    }

    @Test
    fun `other devices accounts and hosts never claim an earlier receipt`() = runTest {
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { open().post() }.isFailure)
        channel.respondOk("artifacts.markSent")
        open(device = "other").post()
        open(account = "other").post()
        open(host = "other").post()
        assertEquals(4, queues.size)
        open().post()
        assertEquals(4, queues.size)
        assertEquals(5, marks.size)
    }

    @ParameterizedTest
    @ValueSource(strings = [
        "broken", "", "[]",
        """[{"send":{"requestId":"id","scope":"s","message":"msg"},"received":true,
            "threads":[{"id":"t","comments":[],"legacyCount":-1,"legacyFingerprint":"hash"}]}]""",
    ])
    fun `an invalid reservation is replaced by a durable new receipt`(contents: String) = runTest {
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { open().post() }.exceptionOrNull() is HostRpcException)
        val file = folder.walkTopDown().single { it.extension == "comments" }
        file.writeText(contents)

        // Leave the mark outstanding so a restart must recover the new receipt.
        assertTrue(runCatching { open().post() }.exceptionOrNull() is HostRpcException)
        assertEquals(2, queues.size)
        val saved = CommentDeliveryStore(folder, "computer", "account") { "phone" }.load("doc").single()
        assertTrue(saved.received)
        assertEquals(queues.last().str("requestId"), saved.send.requestId)
        assertNotEquals(queues.first().str("requestId"), saved.send.requestId)
        channel.respondOk("artifacts.markSent")
        assertTrue(open().post())
        assertEquals(2, queues.size)
        assertFalse(file.exists())
    }

    @Test
    fun `a damaged thread in one saved batch preserves the other delivered threads`() = runTest {
        val other = thread(later).copy(id = "u")
        channel.handle("artifacts.comments") { ModelJson.encodeToJsonElement(listOf(live, other)) }
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { open().comments.send("doc", "Page", 1, listOf(live, other), "s") }.isFailure)
        val file = folder.walkTopDown().single { it.extension == "comments" }
        val batch = ModelJson.parseToJsonElement(file.readText()).jsonArray.single().jsonObject
        val threads = batch.getValue("threads").jsonArray
        assertEquals(2, threads.size)
        val damaged = buildJsonArray {
            add(threads.first())
            add(buildJsonObject { put("id", "u") })
        }
        file.writeText(buildJsonArray { add(JsonObject(batch + ("threads" to damaged))) }.toString())
        channel.respondOk("artifacts.markSent")
        assertTrue(open().post())
        assertEquals(1, queues.size)
        assertEquals(JsonPrimitive("t"), marks.last().getValue("threadIds").jsonArray.single())
    }

    @Test
    fun `a damaged reservation cannot discard a neighboring confirmed delivery`() = runTest {
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { open().post() }.isFailure)
        val file = folder.walkTopDown().single { it.extension == "comments" }
        file.writeText(file.readText().dropLast(1) + """,{"broken":true}]""")
        channel.respondOk("artifacts.markSent")
        assertTrue(open().post())
        assertEquals(1, queues.size)
        assertEquals(2, marks.size)
        assertFalse(file.exists())
    }

    @Test
    fun `an unreadable reservation blocks a new send`() = runTest {
        channel.fail("artifacts.markSent", "host_offline")
        assertTrue(runCatching { open().post() }.isFailure)
        val file = folder.walkTopDown().single { it.extension == "comments" }
        assertTrue(file.delete())
        assertTrue(file.mkdir())
        assertTrue(runCatching { open().post() }.exceptionOrNull() is CommentStorageFailure)
        assertEquals(1, queues.size)
        assertTrue(file.isDirectory)
    }
}
