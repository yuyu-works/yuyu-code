package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.UserContent
import java.io.File

class WorkflowNoteTest {
    @TempDir lateinit var folder: File
    private val stores = mutableListOf<DraftStore>()

    @AfterEach
    fun stopDrafts() {
        stores.forEach { it.stopWriting() }
    }

    /** What ran, as "where: words", on a host that runs each `requestId` once, as its `Sends` does. */
    private val ran = mutableListOf<String>()
    private val known = mutableSetOf<String>()
    private var lost = 0
    private var refuses = false
    private val client = HostClient(FixtureChannel(fallback = ::answer))

    private fun answer(method: String, params: JsonObject): JsonElement {
        val id = params.str("requestId")
        if (method == "sessions.checkSend") return buildJsonObject { put("sent", id in known) }
        if (refuses) throw HostRpcException("conflict", "No")
        val words = ((params["content"] as JsonArray).first() as JsonObject).str("text")
        if (id == null || known.add(id)) ran += "${params.str("sessionId")}: $words"
        if (lost > 0) {
            lost -= 1
            throw HostRpcException("host_restarted", "")
        }
        return JsonNull
    }

    /** As the page opens with it, after the app was closed too. */
    private fun note(workflow: String = "run", host: String = "mac", server: String = "one"): WorkflowNote {
        val drafts = DraftStore(File(folder, server), delayMillis = 0)
        stores += drafts
        return WorkflowNote(workflow, host) { drafts }
    }

    private suspend fun WorkflowNote.sendTo(step: String, sent: () -> Unit = {}) =
        send(clientFor = { client }, find = { WorkflowNote.Target(step) }) { targetClient, words, requestId ->
            targetClient.queue(step, listOf(UserContent.Text(words)), requestId = requestId)
            sent()
        }

    private fun write(text: String) {
        note().write(text)
        stores.last().flushNow()
    }

    @Test
    fun `stays on the device for its workflow, computer and server only`() {
        write("Keep the old name")
        assertEquals("Keep the old name", note().state.value.text)
        for (other in listOf(note(workflow = "other"), note(host = "mini"), note(server = "two"))) {
            assertEquals("", other.state.value.text)
        }
        write("")
        assertEquals("", note().state.value.text)
    }

    @Test
    fun `sent again after a lost answer it runs once`() = runBlocking {
        val first = note()
        first.write("Keep the old name")
        lost = 1
        assertTrue(runCatching { first.sendTo("step-1") }.isFailure)
        assertEquals("Keep the old name", first.state.value.text)
        // The step it went to is over, and the app was closed meanwhile.
        val again = note()
        assertNotNull(again.state.value.unsure)
        assertEquals(first.state.value.unsure, again.state.value.unsure)
        assertEquals(WorkflowNote.Target("step-1"), again.sendTo("step-2"))
        assertEquals(listOf("step-1: Keep the old name"), ran)
        assertEquals(WorkflowNote.State(), again.state.value)
        // The same words after that are another note.
        again.write("Keep the old name")
        assertEquals(WorkflowNote.Target("step-2"), again.sendTo("step-2"))
        assertEquals(listOf("step-1: Keep the old name", "step-2: Keep the old name"), ran)
    }

    @Test
    fun `one closed before the answer asks whether it arrived`() = runBlocking {
        val first = note()
        first.write("Keep the old name")
        lateinit var opened: WorkflowNote
        first.send(clientFor = { client }, find = { WorkflowNote.Target("step-1") }) { targetClient, words, requestId ->
            opened = note()
            targetClient.queue("step-1", listOf(UserContent.Text(words)), requestId = requestId)
        }
        assertEquals("Keep the old name", opened.state.value.text)
        assertNotNull(opened.state.value.unsure)
        opened.check(client, wait = { throw CancellationException() })
        assertEquals(WorkflowNote.State(), opened.state.value)
        assertEquals(listOf("step-1: Keep the old name"), ran)
    }

    @Test
    fun `what was typed meanwhile and what was refused stay`() = runBlocking {
        val note = note()
        note.write("Keep the old name")
        note.sendTo("step-1", sent = { note.write("And the old icon") })
        assertEquals("And the old icon", note.state.value.text)
        assertNull(note.state.value.unsure)
        refuses = true
        assertTrue(runCatching { note.sendTo("step-1") }.isFailure)
        assertEquals(WorkflowNote.State(text = "And the old icon"), note.state.value)
        assertEquals(listOf("step-1: Keep the old name"), ran)
    }

    @Test
    fun `remote step queries task host, queues on worker host, and confirms receipt on worker host`() = runBlocking {
        val taskChannel = FixtureChannel().handle("tasks.get") { JsonNull }
        val taskClient = HostClient(taskChannel)

        val workerRan = mutableListOf<String>()
        val workerKnown = mutableSetOf<String>()
        var workerLost = 1
        val workerChannel = FixtureChannel(fallback = { method, params ->
            val id = params.str("requestId")
            if (method == "sessions.checkSend") {
                buildJsonObject { put("sent", id in workerKnown) }
            } else {
                val words = ((params["content"] as JsonArray).first() as JsonObject).str("text")
                if (id == null || workerKnown.add(id)) workerRan += "${params.str("sessionId")}: $words"
                if (workerLost > 0) {
                    workerLost -= 1
                    throw HostRpcException("host_restarted", "")
                }
                JsonNull
            }
        })
        val workerClient = HostClient(workerChannel)
        val clients: (String?) -> HostClient? = { hostId ->
            when (hostId) {
                null, "host-a" -> taskClient
                "host-b" -> workerClient
                else -> null
            }
        }

        val first = note(workflow = "remote", host = "host-a")
        first.write("Focus on edge cases")
        val failed = runCatching {
            first.send(
                clientFor = clients,
                find = {
                    taskChannel.request("tasks.get")
                    WorkflowNote.Target("sess-b1", "host-b")
                },
            ) { targetClient, words, requestId ->
                targetClient.queue("sess-b1", listOf(UserContent.Text(words)), requestId = requestId)
            }
        }.exceptionOrNull()
        assertNotNull(failed)
        assertEquals(listOf("tasks.get"), taskChannel.recorded.map { it.method })
        assertEquals(listOf("sessions.queue"), workerChannel.recorded.map { it.method })
        assertEquals("Focus on edge cases", first.state.value.text)
        assertEquals("sess-b1", first.state.value.unsure?.scope)
        assertEquals("host-b", first.state.value.unsure?.hostId)
        stores.last().flushNow()

        // Changing hostId generates a new requestId, keeping the same hostId reuses it.
        val stored = first.state.value.unsure!!
        assertEquals(stored.requestId, PendingSend.next(stored, stored.scope, stored.message, hostId = "host-b").requestId)
        assertNotEquals(stored.requestId, PendingSend.next(stored, stored.scope, stored.message, hostId = "host-c").requestId)

        // Closing and reopening the app confirms arrival against host-b using the persisted hostId.
        val reopened = note(workflow = "remote", host = "host-a")
        assertEquals("host-b", reopened.state.value.unsure?.hostId)
        val confirmed = reopened.send(
            clientFor = clients,
            find = { error("must confirm on host-b before querying next step") },
        ) { _, _, _ -> error("must not send a second copy") }
        assertEquals(WorkflowNote.Target("sess-b1", "host-b"), confirmed)
        assertEquals(WorkflowNote.State(), reopened.state.value)
        assertEquals(listOf("tasks.get"), taskChannel.recorded.map { it.method })
        assertEquals(listOf("sessions.queue", "sessions.checkSend"), workerChannel.recorded.map { it.method })
        assertEquals(listOf("sess-b1: Focus on edge cases"), workerRan)

        // Closing before the answer arrives also lets check() confirm on the saved hostId.
        val second = note(workflow = "remote-check", host = "host-a")
        second.write("Check after restart")
        lateinit var reopenedForCheck: WorkflowNote
        second.send(
            clientFor = clients,
            find = { WorkflowNote.Target("sess-b2", "host-b") },
        ) { targetClient, words, requestId ->
            reopenedForCheck = note(workflow = "remote-check", host = "host-a")
            targetClient.queue("sess-b2", listOf(UserContent.Text(words)), requestId = requestId)
        }
        val checkHostId = reopenedForCheck.state.value.unsure?.hostId
        assertEquals("host-b", checkHostId)
        reopenedForCheck.check(clients(checkHostId)!!, wait = { throw CancellationException() })
        assertEquals(WorkflowNote.State(), reopenedForCheck.state.value)
    }

    @Test
    fun `unpaired or offline worker host keeps draft without unsure marker`() = runBlocking {
        val taskClient = HostClient(FixtureChannel())
        val offlineWorker = HostClient(FixtureChannel().fail("sessions.queue", "offline", "Computer is offline"))

        // Unpaired worker rejected inside find() leaves draft intact and writes no unsure marker.
        val unpaired = note(workflow = "unpaired", host = "host-a")
        unpaired.write("Hold deployment")
        val unpairedError = runCatching {
            unpaired.send(
                clientFor = { if (it == null || it == "host-a") taskClient else null },
                find = { throw IllegalStateException("Target computer is not paired on this device.") },
            ) { _, _, _ -> error("must not run") }
        }.exceptionOrNull()
        assertTrue(unpairedError is IllegalStateException)
        assertEquals(WorkflowNote.State(text = "Hold deployment", unsure = null), unpaired.state.value)
        stores.last().flushNow()
        assertNull(note(workflow = "unpaired", host = "host-a").state.value.unsure)

        // Offline worker throws offline before sending, so PendingSend.failed clears unsure.
        val offline = note(workflow = "offline", host = "host-a")
        offline.write("Check worker logs")
        val offlineError = runCatching {
            offline.send(
                clientFor = { if (it == "host-b") offlineWorker else taskClient },
                find = { WorkflowNote.Target("sess-b1", "host-b") },
            ) { targetClient, words, requestId ->
                targetClient.queue("sess-b1", listOf(UserContent.Text(words)), requestId = requestId)
            }
        }.exceptionOrNull()
        assertTrue(offlineError is HostRpcException && offlineError.code == "offline")
        assertEquals(WorkflowNote.State(text = "Check worker logs", unsure = null), offline.state.value)
        stores.last().flushNow()
        val reopenedOffline = note(workflow = "offline", host = "host-a")
        assertEquals("Check worker logs", reopenedOffline.state.value.text)
        assertNull(reopenedOffline.state.value.unsure)
    }

    @Test
    fun `legacy draft without hostId decodes and checks task host`() = runBlocking {
        val seed = note(workflow = "legacy", host = "host-a", server = "legacy-server")
        seed.write("Keep the old name")
        stores.last().flushNow()
        val file = File(folder, "legacy-server").walkTopDown().single { it.isFile && it.extension == "json" }
        val fingerprint = PendingSend.message(listOf(UserContent.Text("Keep the old name")))
        file.writeText(
            "{\"version\":1,\"draft\":{\"text\":\"Keep the old name\"," +
                "\"pending\":{\"requestId\":\"req-legacy\",\"scope\":\"step-1\"," +
                "\"message\":\"$fingerprint\",\"options\":\"\",\"unsure\":true}}}",
            Charsets.UTF_8,
        )

        val reopened = note(workflow = "legacy", host = "host-a", server = "legacy-server")
        assertEquals("Keep the old name", reopened.state.value.text)
        val pending = reopened.state.value.unsure
        assertNotNull(pending)
        assertEquals("req-legacy", pending?.requestId)
        assertEquals("step-1", pending?.scope)
        assertNull(pending?.hostId)

        known += "req-legacy"
        val confirmed = reopened.send(
            clientFor = { id ->
                assertNull(id)
                client
            },
            find = { error("already confirmed on task host") },
        ) { _, _, _ -> error("already confirmed on task host") }
        assertEquals(WorkflowNote.Target("step-1", null), confirmed)
        assertEquals(WorkflowNote.State(), reopened.state.value)
    }
}
