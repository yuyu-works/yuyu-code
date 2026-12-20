package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class VoiceDraftInsertionTest {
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
