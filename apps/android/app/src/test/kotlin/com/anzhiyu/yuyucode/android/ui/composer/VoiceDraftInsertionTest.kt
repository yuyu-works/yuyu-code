package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class VoiceDraftInsertionTest {
    @Test
    fun interruptedSpeechReportsAnUnwritableDirectory(@TempDir dir: File) = runBlocking {
        val file = File(dir, "not-a-directory")
        file.writeText("keep")
        expectWriteFailure(DraftStore(file))
        assertEquals("keep", file.readText())
    }

    @Test
    fun failedSpeechIsNotFlushedWithAnotherAccountsDraft(@TempDir dir: File) = runBlocking {
        val blocked = File(dir, "drafts").apply { writeText("not a folder") }
        val store = DraftStore(blocked, delayMillis = 60_000)
        val computer = KnownHost("A", ByteArray(32) { 1 }, accountId = "first")
        val other = KnownHost("B", ByteArray(32) { 2 }, accountId = "second")
        val old = HostModel(
            knownHost = computer, channel = FixtureChannel(), deviceCache = null,
            dispatcher = Dispatchers.Unconfined, drafts = store,
        )
        val previous = SessionDraft("unsent", files = listOf("original.txt"))
        try {
            old.saveDraft("thread", previous)
            val session = old.sessionModel("thread")
            val bot = old.botComposer("bot", "chat")
            val draft = VoiceDraft(old, { session.state.value.draft }, session::saveInterruptedVoice)
            val chat = VoiceDraft(old, { bot.state.value.draft }, bot::saveInterruptedVoice)
            assertFalse(draft.keep("first", computer, "first words"))
            assertFalse(chat.keep("first", computer, "bot words"))
            assertEquals("unsent", session.state.value.draft)
            assertEquals("", bot.state.value.draft)
            assertEquals(previous, old.readDraft("thread"))
            assertNull(old.readDraft("bot-chat:bot:chat"))

            assertTrue(blocked.delete())
            store.save(other.id, "other", SessionDraft("another account"))
            store.flushNow()
            val reopened = DraftStore(blocked)
            try {
                assertEquals("another account", reopened.read(other.id, "other")?.text)
                assertEquals(previous, reopened.read(old.id, "thread"))
                assertNull(reopened.read(old.id, "bot-chat:bot:chat"))
            } finally {
                reopened.stopWriting()
            }
        } finally {
            old.stop()
            store.stopWriting()
        }
    }

    @Test
    fun interruptedSpeechReportsAStoppedStore(@TempDir dir: File) = runBlocking {
        val store = DraftStore(dir)
        store.stopWriting()
        expectWriteFailure(store)
        assertTrue(dir.listFiles().orEmpty().isEmpty())
    }

    private suspend fun expectWriteFailure(store: DraftStore) {
        val computer = KnownHost("Work", ByteArray(32) { 1 }, accountId = "first")
        val old = HostModel(
            knownHost = computer, channel = FixtureChannel(), deviceCache = null,
            dispatcher = Dispatchers.Unconfined, drafts = store,
        )
        try {
            val session = old.sessionModel("thread")
            val bot = old.botComposer("bot", "chat")
            val draft = VoiceDraft(old, { session.state.value.draft }, session::saveInterruptedVoice)
            val chat = VoiceDraft(old, { bot.state.value.draft }, bot::saveInterruptedVoice)
            old.stop()
            assertFalse(draft.keep("first", computer, "words"))
            assertFalse(chat.keep("first", computer, "words"))
        } finally {
            old.stop()
            store.stopWriting()
        }
    }

    @Test
    fun interruptedSpeechStaysInTheOriginalBoundDraftAfterSwitchingServers(@TempDir dir: File) = runBlocking {
        val computer = KnownHost("Work", ByteArray(32) { 1 }, accountId = "first")
        val original = DraftStore(File(dir, "old"))
        val other = DraftStore(File(dir, "new"))
        fun model(store: DraftStore) = HostModel(
            knownHost = computer, channel = FixtureChannel(), deviceCache = null,
            dispatcher = Dispatchers.Unconfined, drafts = store,
        )
        val old = model(original)
        val new = model(other)
        try {
            old.saveDraft("thread", SessionDraft("old", files = listOf("local.txt")))
            val session = old.sessionModel("thread")
            val bot = old.botComposer("bot", "chat")
            val draft = VoiceDraft(old, { session.state.value.draft }, session::saveInterruptedVoice)
            val chat = VoiceDraft(old, { bot.state.value.draft }, bot::saveInterruptedVoice)
            session.updateDraft("edited")
            bot.updateDraft("unsent")
            old.stop()
            new.sessionModel("thread").updateDraft("other server")
            assertFalse(draft.keep(null, computer.copy(accountId = null), "wrong"))
            assertFalse(draft.keep("first", computer.copy(accountId = "second"), "wrong"))
            assertFalse(draft.keep("second", computer, "wrong"))
            assertFalse(draft.keep("first", null, "wrong"))
            val unavailable = VoiceDraft(old, { "original" }) { throw java.io.IOException("Unavailable") }
            assertFalse(unavailable.keep("first", computer, "words"))
            assertTrue(draft.keep("first", computer, "words"))
            assertTrue(chat.keep("first", computer, "words"))
            assertEquals("other server", new.sessionModel("thread").state.value.draft)
            // Reopen without flushing the old store. A pending edit is not yet a successful save.
            val fresh = DraftStore(original.folder)
            val reopened = model(fresh)
            try {
                assertEquals("edited words", fresh.read(old.id, "thread")?.text)
                assertEquals(listOf("local.txt"), fresh.read(old.id, "thread")?.files)
                assertEquals("unsent words", reopened.botComposer("bot", "chat").state.value.draft)
            } finally {
                reopened.stop()
                fresh.stopWriting()
            }
            old.stopSavingDrafts()
            assertFalse(draft.keep("first", computer, "removed"))
        } finally {
            new.stop()
            for (store in listOf(original, other)) {
                store.flushNow()
                store.stopWriting()
            }
        }
    }

    @Test
    fun insertsAtCaretAndEndsImeComposition() {
        val field = TextFieldValue("runagain", selection = TextRange(3), composition = TextRange(0, 3))
        val updated = requireNotNull(insertVoiceTranscript(field, "  tests  "))
        assertEquals("run tests again", updated.text)
        assertEquals(TextRange(9), updated.selection)
        assertNull(updated.composition)
    }

    @Test
    fun preservesUnicodeAndExistingSeparators() {
        val field = programmaticDraftValue("🔎查，\nthen check", 3)
        val updated = requireNotNull(insertVoiceTranscript(field, "看CI结果"))
        assertEquals("🔎查看CI结果，\nthen check", updated.text)
        assertEquals(TextRange(8), updated.selection)
        assertEquals("Ready. Go!", insertVoiceTranscript(programmaticDraftValue("Ready."), "Go!")?.text)
        assertEquals("do\nit", insertVoiceTranscript(programmaticDraftValue("do\n"), "it")?.text)
    }

    @Test
    fun keepsSelectedTextAndNewerExternalEdits() {
        val field = TextFieldValue("keep me", selection = TextRange(7, 5))
        assertEquals("keep me too", insertVoiceTranscript(field, "too")?.text)
        assertEquals("shared draft too", insertVoiceTranscript(field, "too", "shared draft")?.text)
    }

    @Test
    fun ignoresSilenceEvenIfTheDraftIsSendable() {
        assertNull(insertVoiceTranscript(programmaticDraftValue("do not send"), " \n"))
        assertEquals("first", insertVoiceTranscript(TextFieldValue(), "first")?.text)
    }
}
