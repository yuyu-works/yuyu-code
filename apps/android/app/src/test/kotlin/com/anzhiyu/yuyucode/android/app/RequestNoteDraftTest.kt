package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.requests.RequestNote
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RequestNoteDraftTest {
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
