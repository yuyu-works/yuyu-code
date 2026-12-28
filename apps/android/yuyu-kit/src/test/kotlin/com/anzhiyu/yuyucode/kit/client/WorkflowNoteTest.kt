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
        send(client, find = { step }) { words, requestId ->
            client.queue(step, listOf(UserContent.Text(words)), requestId = requestId)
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
        assertEquals("step-1", again.sendTo("step-2"))
        assertEquals(listOf("step-1: Keep the old name"), ran)
        assertEquals(WorkflowNote.State(), again.state.value)
        // The same words after that are another note.
        again.write("Keep the old name")
        assertEquals("step-2", again.sendTo("step-2"))
        assertEquals(listOf("step-1: Keep the old name", "step-2: Keep the old name"), ran)
    }

    @Test
    fun `one closed before the answer asks whether it arrived`() = runBlocking {
        val first = note()
        first.write("Keep the old name")
        lateinit var opened: WorkflowNote
        first.send(client, find = { "step-1" }) { words, requestId ->
            opened = note()
            client.queue("step-1", listOf(UserContent.Text(words)), requestId = requestId)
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
}
