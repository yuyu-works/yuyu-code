package com.anzhiyu.yuyucode.android.ui.common

import com.anzhiyu.yuyucode.kit.terminal.ShellBlock
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class MarkdownShellCommandTest {

    @Test
    fun `unclosed streaming shell block does not expose a runnable command`() {
        val block = ShellBlock.of("rm -rf /tmp/demo", "sh")
        assertNull(runnableShellCommand(block, closed = false))
        assertEquals("rm -rf /tmp/demo", runnableShellCommand(block, closed = true))

        val incomplete = ShellBlock.of("$ rm -r build &&", "console")
        assertNull(runnableShellCommand(incomplete, closed = false))
        assertNull(runnableShellCommand(incomplete, closed = true))
    }

    @Test
    fun `MarkdownCodeCard gates Run and Put in terminal on the block being closed`() {
        val file = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/common/MarkdownAndRichViews.kt")
        assertTrue(file.isFile)
        val text = file.readText()
        val cardStart = text.indexOf("fun MarkdownCodeCard(")
        assertTrue(cardStart >= 0)
        val runIdx = text.indexOf("ShellCommandAction.RUN", cardStart)
        assertTrue(runIdx > cardStart)
        val guardSlice = text.substring(maxOf(cardStart, runIdx - 700), runIdx)
        assertFalse(
            Regex("command\\.run\\?\\.let\\b").containsMatchIn(guardSlice),
            "MarkdownCodeCard must not offer Run while the fenced block is still streaming (closed == false)",
        )
        assertTrue(
            "closed" in guardSlice,
            "MarkdownCodeCard must check `closed` before showing Run / Put in terminal",
        )
    }

    @Test
    fun `MarkdownCodeCard wraps runnable command bar lines instead of hiding them behind horizontalScroll`() {
        val file = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/common/MarkdownAndRichViews.kt")
        assertTrue(file.isFile)
        val text = file.readText()
        val barStart = text.indexOf("if (isCommandBar) {")
        assertTrue(barStart >= 0, "isCommandBar branch not found")
        val barEnd = text.indexOf("return\n    }", barStart)
        assertTrue(barEnd > barStart, "isCommandBar branch end not found")
        val barBlock = text.substring(barStart, barEnd)

        assertFalse(
            "horizontalScroll(" in barBlock,
            "Runnable command bar must wrap long commands so users see the whole line before tapping Run",
        )
        assertTrue(
            "softWrap = true" in barBlock,
            "Runnable command bar must explicitly enable softWrap",
        )
        assertTrue(
            "visibleRequestText(" in barBlock,
            "Runnable command bar must expose hidden/padded characters via visibleRequestText",
        )
    }
}
