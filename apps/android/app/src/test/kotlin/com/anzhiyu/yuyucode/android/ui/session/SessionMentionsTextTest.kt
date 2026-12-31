package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.buildAnnotatedString
import com.anzhiyu.yuyucode.kit.model.HOST_MENTION_SINGLE_HEADER
import com.anzhiyu.yuyucode.kit.model.splitHostMentionsPrompt
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SessionMentionsTextTest {
    @Test
    fun `a computer mention from a saved desktop message builds a valid text range`() {
        val prompt = requireNotNull(splitHostMentionsPrompt(buildString {
            appendLine("Use [@Studio] please.")
            appendLine()
            appendLine(HOST_MENTION_SINGLE_HEADER)
            append("- [@Studio] (`host`: `local`, `name`: `Studio`, `platform`: `darwin`, `status`: `online`)")
        }))

        val message = buildAnnotatedString {
            appendTextWithHostChips(prompt.text, prompt.hostsById, Color.Black, Color.Blue, null)
        }
        val chip = message.getStringAnnotations("session", 0, message.length).single()
        assertEquals("Use ", message.text.substring(0, chip.start))
        assertTrue(message.text.substring(chip.start, chip.end).contains("Studio"))
        assertEquals(" please.", message.text.substring(chip.end))
    }
}
