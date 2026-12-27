package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class RemoteDesktopClipboardTest {
    private class Phone : RemoteDesktopPhoneClipboard {
        override var stamp: Long? = null
        var held: RemoteDesktopPhoneClipboard.Held? = null
        var reads = 0
        var takes = true

        fun copy(text: String, sensitive: Boolean = false) {
            stamp = (stamp ?: 0) + 1
            held = RemoteDesktopPhoneClipboard.Held(text, sensitive)
        }

        override fun read() = held.also { reads += 1 }

        override fun write(text: String): Boolean {
            if (takes) copy(text)
            return takes
        }
    }

    private val phone = Phone()
    private val sent = mutableListOf<RemoteDesktopClipboardPart>()
    private val typed = mutableListOf<RemoteDesktopInputEvent>()
    private val said = mutableListOf<RemoteDesktopClipboardShare.Notice>()
    private val share = RemoteDesktopClipboardShare(phone, { sent += it }, { typed += it }, { said += it })

    @Test
    fun `what was copied here is pasted once, then the computer pastes what it has`() {
        phone.copy("from the phone")
        assertTrue(share.paste())
        assertEquals(listOf(RemoteDesktopClipboardPart(0, 0, 1, "from the phone", paste = true)), sent)
        assertFalse(share.paste())
        assertEquals(1, phone.reads)

        phone.copy("something else")
        assertTrue(share.paste())
        assertEquals("something else", sent.last().text)
    }

    @Test
    fun `locked pastes are typed until unlock`() {
        phone.copy("phone")
        share.notice("screen_locked")
        assertTrue(share.paste())
        share.notice("encoder_fallback")
        assertTrue(share.paste())
        assertTrue(sent.isEmpty())
        assertEquals(List(2) { RemoteDesktopInputEvent.Text("phone") }, typed)

        share.notice("screen_unlocked")
        assertTrue(share.paste())
        assertEquals(RemoteDesktopClipboardPart.of(0, "phone", paste = true), sent)
        assertFalse(share.paste())
    }

    @Test
    fun `locking forgets shared and incomplete copies`() {
        share.receive(RemoteDesktopClipboardPart(0, 0, 1, "shared"))
        share.receive(RemoteDesktopClipboardPart(1, 0, 2, "start"))
        share.notice("screen_locked")
        share.receive(RemoteDesktopClipboardPart(2, 0, 1, "late"))
        share.notice("screen_unlocked")
        share.receive(RemoteDesktopClipboardPart(1, 1, 2, "end"))
        assertEquals("shared", phone.held?.text)
        assertTrue(share.paste())
        assertEquals(RemoteDesktopClipboardPart.of(0, "shared", paste = true), sent)
    }

    @Test
    fun `a locked paste fits text events and unlock sends all parts`() {
        val text = "界".repeat(1_299) + "\uD83D\uDE00" + "界".repeat(9_000)
        phone.copy(text)
        share.notice("screen_locked")
        assertTrue(share.paste())
        assertTrue(sent.isEmpty())
        val pieces = typed.map { (it as RemoteDesktopInputEvent.Text).text }
        assertEquals(text, pieces.joinToString(""))
        assertTrue(pieces.all { it.toByteArray().size <= 4_096 })

        share.notice("screen_unlocked")
        assertTrue(share.paste())
        assertEquals(RemoteDesktopClipboardPart.of(0, text, paste = true), sent)
    }

    @Test
    fun `what was copied there is here, and does not go back`() {
        share.receive(RemoteDesktopClipboardPart(7, 0, 2, "from "))
        assertNull(phone.held)
        share.receive(RemoteDesktopClipboardPart(7, 1, 2, "there"))
        assertEquals("from there", phone.held?.text)
        assertFalse(share.paste())
        assertEquals(0, phone.reads)
    }

    @Test
    fun `a new connection may hold something else`() {
        phone.copy("text")
        share.paste()
        share.reset()
        assertTrue(share.paste())
        assertEquals(2, sent.size)
    }

    @Test
    fun `a new connection starts unlocked`() {
        share.notice("screen_locked")
        share.reset()
        phone.copy("phone")
        assertTrue(share.paste())
        assertEquals(RemoteDesktopClipboardPart.of(0, "phone", paste = true), sent)
    }

    @Test
    fun `without a text the computer pastes what it has`() {
        assertFalse(share.paste())
        assertEquals(0, phone.reads)
    }

    @Test
    fun `a sensitive text is typed and never sent`() {
        phone.copy("p".repeat(1_300) + "w", sensitive = true)
        assertTrue(share.paste())
        assertTrue(share.paste())
        assertTrue(sent.isEmpty())
        assertEquals(listOf(1_300, 1, 1_300, 1), typed.map { (it as RemoteDesktopInputEvent.Text).text.length })
    }

    @Test
    fun `long texts go in whole parts and end at the limit`() {
        val text = "x".repeat(9_999) + "\uD83D\uDE00".repeat(6_000)
        phone.copy(text)
        share.paste()
        assertEquals(text, sent.joinToString("") { it.text })
        assertTrue(sent.none { it.text.length > 10_000 || it.text.last().isHighSurrogate() })
        assertTrue(sent.all { it.parts == sent.size && it.paste })

        phone.copy("x".repeat(REMOTE_DESKTOP_CLIPBOARD_CHARS + 1))
        assertTrue(share.paste())
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.TOO_LONG), said)
    }

    @Test
    fun `a text the phone does not take is told`() {
        phone.takes = false
        share.receive(RemoteDesktopClipboardPart(1, 0, 1, "text"))
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.NOT_TAKEN), said)
    }

    @Test
    fun `parts are checked`() {
        fun parse(json: String) = RemoteDesktopClipboardPart.fromJson(YuyuJson.parseToJsonElement(json) as kotlinx.serialization.json.JsonObject)
        assertEquals(RemoteDesktopClipboardPart(3, 1, 2, "a"), parse("""{"type":"clipboard","id":3,"part":1,"parts":2,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":3,"part":2,"parts":2,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":-1,"part":0,"parts":1,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":1,"part":0,"parts":1,"text":""}"""))
    }
}
