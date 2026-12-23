package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.KeyEvent
import com.anzhiyu.yuyucode.android.ui.terminal.TERMINAL_BACKSPACE
import com.anzhiyu.yuyucode.android.ui.terminal.TERMINAL_ENTER
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RemoteDesktopTypingTest {
    private val computer = ArrayList<String>()
    private var now = 1_000L
    private val later = ArrayList<() -> Unit>()

    /** What the input method has collected, whether it tells the app, and what it does with a key. */
    private var held = ""
    private var tells = false
    private var collects = true
    private var inputMethod: (keyCode: Int, leftAlone: () -> Unit) -> Unit = ::takesKeysForLetters

    private val typing: RemoteDesktopTyping = RemoteDesktopTyping(
        collects = { collects },
        offer = { keyCode, leftAlone -> inputMethod(keyCode, leftAlone) },
        later = { _, action -> later += action },
        startOver = { collect("") },
        onText = { computer += "text $it" },
        onKey = { code, modifiers -> computer += (listOf("key", code) + modifiers).joinToString(" ") },
        now = { now },
    )

    private fun collect(letters: String) {
        held = letters
        if (tells) typing.letters = letters
    }

    private fun handOver() {
        if (held.isNotEmpty()) typing.type(held.also { collect("") })
    }

    private fun takesKeysForLetters(keyCode: Int, leftAlone: () -> Unit) {
        if (held.isEmpty()) return leftAlone()
        if (keyCode == KeyEvent.KEYCODE_DEL) collect(held.dropLast(1)) else handOver()
    }

    private fun press(code: String, vararg modifiers: RemoteDesktopModifier): List<String> {
        computer.clear()
        typing.press(code, modifiers.toList())
        later.toList().also { later.clear() }.forEach { it() }
        return computer.toList()
    }

    @Test
    fun `letters that are not on screen yet keep Backspace, Return and Escape from the computer`() {
        collect("nihao")
        assertEquals(emptyList<String>(), press("Backspace"))
        assertEquals("niha", held)
        assertEquals(listOf("text niha"), press("Enter"))
        assertEquals("", held)

        collect("nihao")
        assertEquals(emptyList<String>(), press("Escape"))
        assertEquals("", held)
        // The next word is not taken for one that Escape should drop.
        computer.clear()
        now += 50
        typing.type("\u597d")
        assertEquals(listOf("text \u597d"), computer)
    }

    @Test
    fun `without such letters the keys go to the computer`() {
        for (code in listOf("Backspace", "Enter", "Escape", "Tab", "ArrowLeft")) {
            assertEquals(listOf("key $code"), press(code))
            assertEquals(listOf("key $code META"), press(code, META))
        }
        // Those that mean nothing to a word go there in any case.
        collect("nihao")
        assertEquals(listOf("key Tab"), press("Tab"))
        assertEquals("nihao", held)
    }

    @Test
    fun `letters that the input method does tell of are treated the same`() {
        tells = true
        collect("nihao")
        assertEquals(emptyList<String>(), press("Backspace"))
        assertEquals("niha" to "niha", held to typing.letters)
        assertEquals(listOf("text niha"), press("Enter"))
        assertEquals("" to "", held to typing.letters)

        collect("nihao")
        assertEquals(emptyList<String>(), press("Escape"))
        assertEquals("" to "", held to typing.letters)

        // One that has no use for the keys loses the word, rather than send four of its letters.
        inputMethod = { _, leftAlone -> leftAlone() }
        for ((code, sent) in listOf("Backspace" to emptyList<String>(), "Enter" to listOf("text nihao"))) {
            collect("nihao")
            assertEquals(sent, press(code))
            assertEquals("" to "", held to typing.letters)
        }
    }

    @Test
    fun `an input method may leave Return alone or press it itself when it hands its letters over`() {
        val ways = listOf<(() -> Unit) -> Unit>(
            { leftAlone -> handOver(); leftAlone() },
            { leftAlone -> leftAlone(); handOver() },
            { _ -> handOver(); typing.type(TERMINAL_ENTER) },
        )
        for (way in ways) {
            inputMethod = { _, leftAlone -> way(leftAlone) }
            collect("nihao")
            assertEquals(listOf("text nihao"), press("Enter"))
            assertEquals(listOf("key Enter"), press("Enter"))
            collect("nihao")
            assertEquals(emptyList<String>(), press("Escape"))
            assertEquals(listOf("key Escape"), press("Escape"))
        }
    }

    @Test
    fun `an input method may press the key itself when it has no letters`() {
        inputMethod = { keyCode, _ ->
            typing.type(if (keyCode == KeyEvent.KEYCODE_DEL) TERMINAL_BACKSPACE else TERMINAL_ENTER)
        }
        for (code in listOf("Backspace", "Enter", "Escape")) {
            assertEquals(listOf("key $code META"), press(code, META))
        }
        // The keyboard's own keys are not mistaken for an answer.
        computer.clear()
        typing.type(TERMINAL_ENTER)
        assertEquals(listOf("text $TERMINAL_ENTER"), computer)
    }

    @Test
    fun `an input method that does nothing with the key does not hold up what is typed next`() {
        inputMethod = { _, _ -> }
        assertEquals(emptyList<String>(), press("Escape"))
        now += 500
        typing.type("a")
        assertEquals(listOf("text a"), computer)
    }

    @Test
    fun `an input method for another language is not asked`() {
        collects = false
        inputMethod = { keyCode, _ -> computer += "offered $keyCode" }
        for (code in listOf("Backspace", "Enter", "Escape")) assertEquals(listOf("key $code"), press(code))
    }

    @Test
    fun `only a language that is put together from letters has them collected`() {
        assertEquals(
            listOf("zh-CN", "zh_TW", "zh-Hant-HK", "yue-HK", "ja_JP", ""),
            listOf("zh-CN", "zh_TW", "zh-Hant-HK", "yue-HK", "ja_JP", "", "en-US", "en_GB", "de", "ko_KR", "zz")
                .filter(::collectsLetters),
        )
    }
}
