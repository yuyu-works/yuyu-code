package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class VoiceDraftInsertionTest {
    @Test
    fun interruptedSpeechStaysInTheOriginalBoundDraftAfterSwitchingServers(@TempDir dir: File) {
        val computer = KnownHost("Work", ByteArray(32) { 1 }, accountId = "first")
        val original = DraftStore(File(dir, "old"))
        val other = DraftStore(File(dir, "new"))
        fun model(store: DraftStore) = HostModel(
            knownHost = computer, channel = FixtureChannel(), dispatcher = Dispatchers.Unconfined, drafts = store,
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
            original.flushNow()
            assertEquals("other server", new.sessionModel("thread").state.value.draft)
            assertEquals("edited words", original.read(old.id, "thread")?.text)
            assertEquals(listOf("local.txt"), original.read(old.id, "thread")?.files)
            val reopened = model(original)
            try {
                assertEquals("unsent words", reopened.botComposer("bot", "chat").state.value.draft)
            } finally {
                reopened.stop()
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
