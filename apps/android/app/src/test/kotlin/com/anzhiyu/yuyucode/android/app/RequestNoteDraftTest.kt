package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.requests.RequestNote
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.OpenRequests
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RequestNoteDraftTest {
    @Test
    fun reopeningTheEditorRestoresAnExplicitChoiceEvenForAnEmptyNote() = runTest {
        val inbox = AgentInboxStore(this)
        fun editor() = RequestNote(inbox, "host", "session", "request")
        val first = editor()
        first.noteMode = true
        assertTrue(editor().noteMode)
        first.text = "keep this"
        first.noteMode = false
        assertFalse(editor().noteMode)
        assertEquals("keep this", editor().text)
        assertFalse(RequestNote(inbox, "host", "session", "other").noteMode)
    }

    @Test
    fun requestAndInboxEditOneNoteUntilTheComputerAcceptsIt() = runTest {
        val inbox = AgentInboxStore(this)
        val key = "blocking:host/session::req::ask"
        val note = RequestNote(inbox, "host", "session", "ask")
        note.text = "try again"
        val sent = inbox.draft("host", key, blocking = true)
        assertEquals("try again", sent.text)

        // A failed optimistic answer brings the request back without consuming its draft.
        val reopened = RequestNote(inbox, "host", "session", "ask")
        assertTrue(reopened.noteMode)
        assertEquals("try again", reopened.text)
        inbox.editDraft("host", key, blocking = true) { it.copy(text = "new instructions") }
        assertEquals("new instructions", note.text)

        // A late acknowledgement must not remove text re-entered since the first send.
        reopened.text = "try again"
        inbox.consumeBlockingNote("host", key, sent)
        assertEquals("try again", note.text)
        inbox.consumeBlockingNote("host", key, inbox.draft("host", key, blocking = true))
        assertEquals("", reopened.text)
    }

    @Test
    fun aBotRequestUsesTheSessionDraftBeforeItsSummaryArrives() = runTest {
        val host = HostModel(
            knownHost = KnownHost(name = "Test", publicKey = ByteArray(32) { 1 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val item = NeedItem(
                host = host,
                hostState = host.state.value,
                node = null,
                kind = NeedItem.Kind.BotMain(BotView(id = "bot", name = "Test"), "chat", null),
                parentTitle = null,
                askedAt = 1.0,
            )
            val tool = Json.parseToJsonElement(
                """{"kind":"tool","id":"tool","title":"Check","permission":{"requestId":"ask","options":[]}}""",
            ).jsonObject
            val snapshot = RequestStore.Snapshot(
                asksByKey = mapOf("${host.id}/chat" to OpenRequests(entries = listOf(tool))),
            )
            val entry = expandWaitingRequestEntries(listOf(item), emptyMap(), snapshot).single()
            val inbox = AgentInboxStore(this)
            val note = RequestNote(inbox, host.id, "chat", requireNotNull(entry.request).answerKey)
            note.text = "keep this note"
            assertEquals(note.text, inbox.draft(host.id, "blocking:${entry.id}", blocking = true).text)
        } finally {
            host.stop()
        }
    }

    @Test
    fun notesAreScopedToTheComputerSessionAndAnswerKey() = runTest {
        val inbox = AgentInboxStore(this)
        val first = RequestNote(inbox, "host", "s", "one")
        first.text = "private"
        val second = RequestNote(inbox, "other", "s", "one")
        assertEquals("", second.text)
        assertEquals("", RequestNote(inbox, "host", "s", "two").text)
        assertEquals("", RequestNote(inbox, "host", "s2", "one").text)
        second.text = "separate"
        inbox.removeHost("host")
        assertEquals("", first.text)
        assertEquals("separate", second.text)
    }
}
