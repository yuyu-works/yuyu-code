@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.content.ClipDescription
import android.os.PersistableBundle
import android.view.InputDevice
import android.view.KeyEvent
import com.anzhiyu.yuyucode.android.system.CLIPBOARD_EXTRA_IS_SENSITIVE
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControlDecoder
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.DataLaneRouteKind
import com.anzhiyu.yuyucode.kit.remote.MuxIncomingRequest
import com.anzhiyu.yuyucode.kit.remote.MuxStream
import com.anzhiyu.yuyucode.kit.remote.MuxStreamEvent
import com.anzhiyu.yuyucode.kit.remote.createInMemoryDataLaneHarness
import java.util.Base64
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class RemoteDesktopClipEntryTest {
    private val png = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    )
    private var text = ""
    private var image = true
    private var privateCopy = false
    private var privateOnRead = false
    private var inspections = 0
    private var reads = 0
    private var opens = 0
    private val phone = object : RemoteDesktopPhoneClipboard {
        override var stamp = 1L
        override val revision get() = RemoteDesktopPhoneClipboard.Revision(stamp)
        override fun pasteStamp(images: Boolean, physical: Boolean): Long? {
            inspections++
            val types = listOfNotNull("image/png".takeIf { image }, "text/plain".takeIf { text.isNotEmpty() })
            val metadata = ClipDescription("sample", types.toTypedArray()).apply {
                extras = PersistableBundle().apply { putBoolean(CLIPBOARD_EXTRA_IS_SENSITIVE, privateCopy) }
            }
            return stamp.takeIf { metadata.allowsPaste(images, physical) }
        }
        override fun read(): RemoteDesktopPhoneClipboard.Held {
            reads++
            val load: (suspend () -> ByteArray?)? = if (image) ({ opens++; png }) else null
            return RemoteDesktopPhoneClipboard.Held(text, privateCopy || privateOnRead, load)
        }
        override fun write(text: String) = true
    }

    private val ui = TestScope()
    private val notices = mutableListOf<String>()
    private lateinit var controller: RemoteDesktopSessionController
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var control: MuxStream
    private val decoder = RemoteDesktopControlDecoder()

    private suspend fun until(condition: () -> Boolean) {
        while (true) {
            ui.runCurrent()
            if (condition()) return
            delay(1)
        }
    }

    private fun desktop(images: Boolean = true, test: suspend (MuxIncomingRequest?) -> Unit) = runBlocking {
        val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
        val lane = createInMemoryDataLaneHarness(this, DataLaneRouteKind.DIRECT) { incoming.trySend(it) }
        val h = ui.createHarness(phoneClipboard = phone, onToast = { notices += it })
        try {
            withTimeout(15_000) {
                requireNotNull(h.transport).openSession = { params ->
                    session = RemoteDesktopBinarySession.attach(lane.lane, params)
                    RealRemoteDesktopBinarySessionHandle(session)
                }
                controller = h.controller
                controller.start()
                ui.runCurrent()
                control = incoming.receive().accept()
                val video = incoming.receive().accept()
                val capabilities = if (images) listOf(JsonPrimitive("clipboard.image")) else emptyList()
                control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                    "type" to "session.ready", "viewerId" to session.viewerId, "mode" to "control",
                    "codec" to "h264", "width" to 1920, "height" to 1080,
                    "clipboard" to true, "capabilities" to JsonArray(capabilities),
                )))
                until { controller.uiState.value.sharesClipboard }
                for ((index, kind) in listOf(RemoteDesktopFrameKind.CONFIG, RemoteDesktopFrameKind.KEY).withIndex()) {
                    val payload = if (index == 0) buildValidAvcC() else buildAvccAccessUnit(64)
                    video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(RemoteDesktopVideoPacket(
                        kind, 0, false, true, index.toUInt() + 1u, 1uL, 1920, 1080, payload,
                    )))
                }
                until { controller.uiState.value.canControl }
                test(if (images) incoming.receive() else null)
            }
        } finally {
            h.tearDown()
            lane.close()
        }
    }

    private fun sendKey(key: RemoteKey) {
        controller.sendInput(RemoteDesktopInputEvent.Key(key.code, modifiers = key.modifiers))
    }

    private fun panel(mac: Boolean = false) =
        controller.panelShortcut(RemoteDesktopShortcut.PASTE, mac, ::sendKey)

    private fun physical(mac: Boolean = false, repeat: Int = 0, action: Int = KeyEvent.ACTION_DOWN) {
        val modifier = if (mac) KeyEvent.META_META_ON else KeyEvent.META_CTRL_ON
        val key = KeyEvent(1L, 2L, action, KeyEvent.KEYCODE_V, repeat, modifier, 7, 0, 0, InputDevice.SOURCE_KEYBOARD)
        assertTrue(controller.externalKeyEvent(key, mac, ::sendKey))
    }

    private suspend fun nextControl(): JsonObject {
        while (true) {
            val bytes = (control.events.receive() as MuxStreamEvent.Data).data
            control.consume(bytes.size)
            val message = decoder.push(bytes).single()
            if (message.str("type") in listOf("input", "clipboard", "clipboard.target")) return message
        }
    }

    @Test
    fun oldHostForwardsEveryPressWithoutInspectingThePhone() = desktop(images = false) {
        for (mac in listOf(true, false)) {
            for (copy in listOf("new words", "")) {
                text = copy
                phone.stamp++
                physical(mac)
                physical(mac, repeat = 1)
                physical(mac, action = KeyEvent.ACTION_UP)
                val key = shortcutKey(RemoteDesktopShortcut.PASTE, mac)
                val event = RemoteDesktopInputEvent.Key(key.code, modifiers = key.modifiers)
                repeat(2) { assertEquals(RemoteDesktopViewerToHostControl.Input(event).toJson(), nextControl()) }
            }
        }
        assertEquals(0, inspections)
        assertEquals(0, reads)
        assertEquals(0, opens)
        text = "panel"
        phone.stamp++
        panel()
        assertEquals("panel", nextControl().str("text"))
        assertEquals(1, reads)
    }

    @Test
    fun newHostSharesOneImageAcrossRepeatedPresses() = desktop { request ->
        val clip = requireNotNull(request).accept()
        physical()
        physical(repeat = 1)
        physical(action = KeyEvent.ACTION_UP)
        physical(mac = true)
        until { opens == 1 }
        until { clip.events.tryReceive().getOrNull()?.let { (it as MuxStreamEvent.Data).data[1].toInt() == 1 } == true }
        assertEquals("clipboard.target", nextControl().str("type"))
        sendKey(RemoteKey("KeyA"))
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyA")).toJson(), nextControl())
        assertEquals(1, reads)
        assertEquals(1, opens)
    }

    @Test
    fun physicalPasteChecksPrivateCopiesBeforeAndAfterReading() = desktop { request ->
        val clip = requireNotNull(request).accept()
        val key = shortcutKey(RemoteDesktopShortcut.PASTE, false)
        val hostPaste = RemoteDesktopViewerToHostControl.Input(
            RemoteDesktopInputEvent.Key(key.code, modifiers = key.modifiers),
        ).toJson()
        for ((words, picture) in listOf("private" to false, "private" to true, "" to true)) {
            text = words
            image = picture
            phone.stamp++
            privateCopy = true
            val before = reads
            physical()
            assertEquals(hostPaste, nextControl())
            assertEquals(before, reads)
            privateCopy = false
            privateOnRead = true
            physical()
            assertEquals(hostPaste, nextControl())
            assertEquals(before + 1, reads)
            privateOnRead = false
        }
        assertEquals(0, opens)
        assertTrue(clip.events.tryReceive().isFailure)
        text = "explicit"
        privateCopy = true
        panel()
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Text(text)).toJson(), nextControl())
        phone.stamp++
        privateCopy = false
        text = "public"
        physical()
        assertEquals(text, nextControl().str("text"))
        assertEquals(0, opens)
    }

    private fun brokenPath(reject: Boolean) = desktop { request ->
        val path = checkNotNull(session.clipPath)
        if (reject) requireNotNull(request).reject() else {
            val clip = requireNotNull(request).accept()
            clip.write(ByteArray(16))
            until { clip.isClosed }
        }
        until { path.isClosed }
        panel()
        physical()
        ui.runCurrent()
        assertEquals(2, notices.size)
        assertEquals(0, opens)
        text = "normal"
        phone.stamp++
        panel()
        sendKey(RemoteKey("KeyA"))
        assertEquals("clipboard", nextControl().str("type"))
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyA")).toJson(), nextControl())
        assertTrue(controller.uiState.value.canControl)
    }

    @Test fun rejectedPathConsumesBothPastes() = brokenPath(true)
    @Test fun malformedPathConsumesBothPastes() = brokenPath(false)
}
