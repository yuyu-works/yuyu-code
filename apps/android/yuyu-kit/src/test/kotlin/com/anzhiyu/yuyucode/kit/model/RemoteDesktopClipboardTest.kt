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
            held = RemoteDesktopPhoneClipboard.Held(requireNotNull(stamp), text, sensitive)
        }

        override fun read(images: Boolean, physical: Boolean) = held?.also { reads += 1 }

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
        assertEquals(2, phone.reads)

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
        assertEquals(1, phone.reads)
        assertTrue(sent.isEmpty())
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
    fun `what the phone could not take is not overwritten by what it had`() {
        phone.copy("here")
        phone.takes = false
        share.receive(RemoteDesktopClipboardPart(1, 0, 1, "there"))
        for (pause in listOf({}, { share.reset() }, { share.forgetCopies() })) {
            pause()
            assertFalse(share.paste())
        }
        // A password for the lock screen can only come from here.
        share.notice("screen_locked")
        assertTrue(share.paste())
        assertEquals(listOf(RemoteDesktopInputEvent.Text("here")), typed)
        share.notice("screen_unlocked")
        assertFalse(share.paste())
        assertTrue(sent.isEmpty())

        phone.copy("newer")
        assertTrue(share.paste())
        assertEquals("newer", sent.single().text)
    }

    @Test
    fun `a stamp that cannot be read neither shares the text nor refuses it`() {
        val unfocused = object : RemoteDesktopPhoneClipboard {
            override val stamp: Long? = null
            override fun read(images: Boolean, physical: Boolean) = RemoteDesktopPhoneClipboard.Held(1L, "here", false)
            override fun write(text: String) = true
        }
        val share = RemoteDesktopClipboardShare(unfocused, { sent += it }, { typed += it }, { said += it })
        share.receive(RemoteDesktopClipboardPart(1, 0, 1, "there"))
        assertTrue(said.isEmpty())
        assertTrue(share.paste())
        assertEquals("here", sent.single().text)
    }

    @Test
    fun `parts are checked`() {
        fun parse(json: String) = RemoteDesktopClipboardPart.fromJson(YuyuJson.parseToJsonElement(json) as kotlinx.serialization.json.JsonObject)
        assertEquals(RemoteDesktopClipboardPart(3, 1, 2, "a"), parse("""{"type":"clipboard","id":3,"part":1,"parts":2,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":3,"part":2,"parts":2,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":-1,"part":0,"parts":1,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":1,"part":0,"parts":1,"text":""}"""))
        assertNull(parse("""{"type":"clipboard","id":1,"part":0,"parts":102,"text":"a"}"""))
        assertNull(parse("""{"type":"clipboard","id":1,"part":0,"parts":1000000,"text":"a"}"""))
    }

    @Test
    fun `oversized part count or cumulative length drops transfer and clears buffer for next transfer`() {
        // Part count above the cap is rejected immediately and does not block the next transfer.
        share.receive(RemoteDesktopClipboardPart(10, 0, 102, "a".repeat(10_000)))
        assertNull(phone.held)
        assertEquals(0, share.bufferedPartCount)
        assertEquals(0, share.bufferedCharCount)
        share.receive(RemoteDesktopClipboardPart(11, 0, 1, "after over-parts"))
        assertEquals("after over-parts", phone.held?.text)

        // Cumulative length crossing the cap mid-transfer drops the transfer before the last part.
        phone.held = null
        val chunk = "x".repeat(10_000)
        for (i in 0 until 100) {
            share.receive(RemoteDesktopClipboardPart(12, i, 101, chunk))
        }
        assertEquals(100, share.bufferedPartCount)
        assertEquals(REMOTE_DESKTOP_CLIPBOARD_CHARS, share.bufferedCharCount)
        // Part 100 would push total past 1,000,000 chars and must drop and clear the buffer.
        share.receive(RemoteDesktopClipboardPart(12, 100, 101, "z"))
        assertNull(phone.held)
        assertEquals(0, share.bufferedPartCount)
        assertEquals(0, share.bufferedCharCount)

        // Next normal transfer works as usual after a dropped transfer.
        share.receive(RemoteDesktopClipboardPart(13, 0, 2, "clean "))
        share.receive(RemoteDesktopClipboardPart(13, 1, 2, "recovery"))
        assertEquals("clean recovery", phone.held?.text)
    }

    @Test
    fun `mismatched parts count mid-transfer drops the transfer cleanly`() {
        share.receive(RemoteDesktopClipboardPart(20, 0, 3, "first "))
        // Changed total parts mid-stream drops the buffered transfer.
        share.receive(RemoteDesktopClipboardPart(20, 1, 5, "second "))
        share.receive(RemoteDesktopClipboardPart(20, 2, 3, "third"))
        assertNull(phone.held)

        share.receive(RemoteDesktopClipboardPart(21, 0, 1, "valid"))
        assertEquals("valid", phone.held?.text)
    }

    @Test
    fun `max length text split around surrogate pairs round-trips within part cap`() {
        val text = "a" + "\uD83D\uDE00".repeat(499_999) + "a"
        assertEquals(REMOTE_DESKTOP_CLIPBOARD_CHARS, text.length)
        val parts = RemoteDesktopClipboardPart.of(id = 30, text = text, paste = false)
        assertEquals(101, parts.size)
        for (part in parts) {
            val decoded = RemoteDesktopClipboardPart.fromJson(part.toJson())
            assertEquals(part, decoded)
            share.receive(decoded!!)
        }
        assertEquals(text, phone.held?.text)
    }

    @Test
    fun `local copy after part zero keeps the phone copy and skips writing`() {
        phone.copy("before")
        share.receive(RemoteDesktopClipboardPart(40, 0, 2, "remote "))
        phone.copy("local newer")
        share.receive(RemoteDesktopClipboardPart(40, 1, 2, "old"))
        assertEquals("local newer", phone.held?.text)
        assertTrue(said.isEmpty())
        assertTrue(share.paste())
        assertEquals("local newer", sent.last().text)

        // Also when the clipboard started empty before part zero.
        val emptyPhone = Phone()
        val freshShare = RemoteDesktopClipboardShare(emptyPhone, { sent += it }, { typed += it }, { said += it })
        freshShare.receive(RemoteDesktopClipboardPart(41, 0, 2, "remote "))
        emptyPhone.copy("fresh local")
        freshShare.receive(RemoteDesktopClipboardPart(41, 1, 2, "old"))
        assertEquals("fresh local", emptyPhone.held?.text)

        // Without a new local copy, incoming multi-part text is written as usual.
        share.receive(RemoteDesktopClipboardPart(42, 0, 2, "from "))
        share.receive(RemoteDesktopClipboardPart(42, 1, 2, "computer"))
        assertEquals("from computer", phone.held?.text)
    }

    @Test
    fun `skipped incoming text after a local copy does not mark the newer copy as older`() {
        phone.copy("stale")
        phone.takes = false
        share.receive(RemoteDesktopClipboardPart(50, 0, 1, "from computer"))
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.NOT_TAKEN), said)
        assertFalse(share.paste())

        share.receive(RemoteDesktopClipboardPart(51, 0, 2, "old "))
        phone.copy("brand new")
        share.receive(RemoteDesktopClipboardPart(51, 1, 2, "computer"))
        assertEquals("brand new", phone.held?.text)
        assertEquals(listOf(RemoteDesktopClipboardShare.Notice.NOT_TAKEN), said)
        assertTrue(share.paste())
        assertEquals("brand new", sent.single().text)
    }
}
