@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.content.ClipData
import android.content.ClipDescription
import android.net.Uri
import android.os.PersistableBundle
import android.view.InputDevice
import android.view.KeyEvent
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.anzhiyu.yuyucode.android.system.AppLockAndPrivacyTest.FakeAppLockPrefs
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.system.BiometricAuthOutcome
import com.anzhiyu.yuyucode.android.system.CLIPBOARD_EXTRA_IS_SENSITIVE
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.ClipImage
import com.anzhiyu.yuyucode.kit.model.DesktopMouseArea
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.Key
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse.Kind
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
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
import java.nio.ByteBuffer
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class RemoteDesktopClipEntryTest {
    private val png = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    )
    private var snapshot: ClipData? = null
    private var text = ""
    private var image = true
    private var privateCopy = false
    private var privateOnRead = false
    private var inspections = 0
    private var reads = 0
    private var duringRead: () -> Unit = {}
    private var denied = false
    private var unavailableImage = false
    private var opens = 0
    private var loading: CompletableDeferred<Unit>? = null
    private var storing: CompletableDeferred<Unit>? = null
    private var staging = false
    private var publications = 0
    private var texts = 0
    @Volatile private var drain: suspend () -> Unit = {}
    private val phone = object : RemoteDesktopPhoneClipboard {
        override var stamp = 1L
        override val revision get() = RemoteDesktopPhoneClipboard.Revision(stamp)
        override fun read(images: Boolean, physical: Boolean): RemoteDesktopPhoneClipboard.Held? {
            inspections++
            val types = listOfNotNull("image/png".takeIf { image }, "text/plain".takeIf { text.isNotEmpty() })
            val metadata = ClipDescription("sample", types.toTypedArray()).apply {
                extras = PersistableBundle().apply { putBoolean(CLIPBOARD_EXTRA_IS_SENSITIVE, privateCopy) }
            }
            if (!metadata.allowsPaste(images, physical)) return null
            val version = stamp
            reads++
            duringRead()
            if (denied) return null
            val load: (suspend () -> ByteArray?)? = if (image) suspend {
                opens++
                withContext(NonCancellable) { loading?.await() }
                png.takeUnless { unavailableImage }
            } else null
            snapshot?.let { clip -> return clip.forRemotePaste(version, privateCopy) { requireNotNull(load).invoke() } }
            return RemoteDesktopPhoneClipboard.Held(version, text, privateCopy || privateOnRead, load)
        }
        override fun write(text: String): Boolean {
            texts++
            stamp++
            return true
        }
        override suspend fun writeImage(
            image: ClipImage, bytes: ByteArray, current: () -> Boolean, published: (Long?) -> Unit,
        ): Boolean {
            staging = true
            withContext(NonCancellable) { storing?.await() }
            staging = false
            if (!current()) return false
            publications++
            published(++stamp)
            return true
        }
    }

    private val ui = TestScope()
    private val notices = mutableListOf<String>()
    private lateinit var controller: RemoteDesktopSessionController
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var video: MuxStream
    private lateinit var control: MuxStream
    private val decoder = RemoteDesktopControlDecoder()

    private suspend fun until(condition: () -> Boolean) {
        while (true) {
            ui.runCurrent()
            if (condition()) return
            delay(1)
        }
    }

    private val displays = JsonArray(listOf(jsonObj("index" to 0, "id" to 42, "width" to 1920, "height" to 1080)))

    private fun desktop(
        images: Boolean = true,
        clicks: Boolean = false,
        test: suspend (MuxIncomingRequest?) -> Unit,
    ) = runBlocking {
        val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
        val lane = createInMemoryDataLaneHarness(this, DataLaneRouteKind.DIRECT, drain = { drain() }) { incoming.trySend(it) }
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
                video = incoming.receive().accept()
                val capabilities = buildList {
                    if (images) add(JsonPrimitive("clipboard.image"))
                    if (clicks) add(JsonPrimitive("input.clicks"))
                }
                control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                    "type" to "session.ready", "viewerId" to session.viewerId, "mode" to "control",
                    "codec" to "h264", "width" to 1920, "height" to 1080,
                    "activeDisplayIndex" to 0, "displays" to displays,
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
            loading?.complete(Unit)
            storing?.complete(Unit)
            h.tearDown()
            lane.close()
        }
    }

    private fun sendKey(key: RemoteKey) {
        controller.screenInput.send(key.press())
    }

    private fun panel(mac: Boolean = false) =
        controller.panelShortcut(RemoteDesktopShortcut.PASTE, mac, ::sendKey)

    private var sticky = StickyModifierState()
    private fun picture(mode: RemoteDesktopTouchMode = RemoteDesktopTouchMode.DIRECT) =
        DesktopClipPicture(controller.screenInput, { sticky }, mode) { sticky = it }

    private fun hardware(code: Int, action: Int, repeat: Int = 0, meta: Int = 0, mac: Boolean = false) {
        val key = KeyEvent(1L, 2L, action, code, repeat, meta, 7, 0, 0, InputDevice.SOURCE_KEYBOARD)
        assertTrue(controller.externalKeyEvent(key, mac, { sticky }) { sticky = it })
    }

    private fun physical(mac: Boolean = false, repeat: Int = 0, action: Int = KeyEvent.ACTION_DOWN) {
        val modifier = if (mac) KeyEvent.META_META_ON else KeyEvent.META_CTRL_ON
        hardware(KeyEvent.KEYCODE_V, action, repeat, modifier, mac)
    }

    private suspend fun receive(stream: MuxStream): ByteArray {
        var event: MuxStreamEvent? = null
        until {
            event = stream.events.tryReceive().getOrNull()
            event != null
        }
        val data = (event as MuxStreamEvent.Data).data
        stream.consume(data.size)
        return data
    }

    private suspend fun expect(clip: MuxStream, kind: Int, id: Int): ByteBuffer {
        val data = ByteBuffer.wrap(receive(clip))
        assertEquals(kind, data.get(1).toInt())
        assertEquals(id, data.getInt(4))
        return data
    }

    private suspend fun hostFrame(clip: MuxStream, kind: Int, id: Int) {
        val body = when (kind) {
            1 -> """{"kind":"image","mime":"image/png","width":1,"height":1}""".encodeToByteArray()
            3 -> png
            else -> byteArrayOf()
        }
        clip.write(ByteBuffer.allocate(16 + body.size).put(1).put(kind.toByte()).putShort(0)
            .putInt(id).putInt(if (kind == 1) png.size else 0).putInt(body.size).put(body).array())
    }

    private suspend fun hostText(id: Int) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "clipboard", "id" to id, "part" to 0, "parts" to 1, "text" to "remote",
        )))
    }

    private suspend fun nextControl(): JsonObject {
        while (true) {
            val bytes = receive(control)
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
    fun physicalPasteUsesTheCombinedModifiersOnceAcrossRepeatsAndKeyUp() = desktop { request ->
        val clip = requireNotNull(request).accept()
        val shift = RemoteDesktopModifier.SHIFT
        for (mac in listOf(false, true)) {
            val primary = if (mac) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL
            for ((modifier, locked) in listOf(shift to false, RemoteDesktopModifier.ALT to false, shift to true)) {
                sticky = StickyModifierState().onTap(modifier, isDoubleTap = locked)
                val before = inspections
                physical(mac)
                physical(mac, repeat = 1)
                physical(mac, action = KeyEvent.ACTION_UP)
                hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_DOWN, mac = mac)
                hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_UP, mac = mac)
                val remaining = if (locked) listOf(shift) else emptyList()
                expectInput(Key("KeyV", modifiers = listOf(modifier, primary)))
                expectInput(Key("KeyV", modifiers = remaining + primary))
                expectInput(Key("KeyA", modifiers = remaining))
                assertEquals(before, inspections)
            }
            // Physical Ctrl maps to Command on a Mac. A matching armed key must not double it.
            for (meta in listOf(KeyEvent.META_CTRL_ON, 0)) {
                sticky = StickyModifierState().onTap(primary)
                text = "paste $mac $meta"
                phone.stamp++
                val before = reads
                hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, meta = meta, mac = mac)
                hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, 1, meta, mac)
                hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_UP, meta = meta, mac = mac)
                hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_DOWN, mac = mac)
                hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_UP, mac = mac)
                assertEquals(text, nextControl().str("text"))
                expectInput(Key("KeyA"))
                assertEquals(before + 1, reads)
            }
        }
        assertEquals(0, opens)
        assertTrue(clip.events.tryReceive().isFailure)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun windowsTapConsumesItsOwnModifiersBeforeV() = tapAndV(mac = false, clicks = false)

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun macTapConsumesItsOwnModifiersBeforeV() = tapAndV(mac = true, clicks = false)

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun countedWindowsTapsConsumeTheirModifiersBeforeV() = tapAndV(mac = false, clicks = true)

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun countedMacTapsConsumeTheirModifiersBeforeV() = tapAndV(mac = true, clicks = true)

    private fun tapAndV(mac: Boolean, clicks: Boolean) = desktop(clicks = clicks) { request ->
        val clip = requireNotNull(request).accept()
        val primary = if (mac) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL
        val shift = RemoteDesktopModifier.SHIFT
        picture().use { picture ->
            suspend fun expectTap(modifiers: List<RemoteDesktopModifier>, timed: Boolean) {
                if (clicks || timed) expectInput(MouseMove(0.5, 0.5))
                expectInput(MouseButton(
                    RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK, 0.5, 0.5,
                    modifiers, if (clicks) 1 else null,
                ))
            }

            suspend fun tapFirst(
                modifier: RemoteDesktopModifier?, paste: Boolean, shortcut: Boolean = false,
                armAfter: Boolean = false, locked: Boolean = false, timed: Boolean = false,
            ) {
                sticky = StickyModifierState()
                if (modifier != null) sticky = sticky.onTap(modifier, isDoubleTap = locked)
                val before = reads
                phone.stamp++
                text = "phone ${phone.stamp}"
                picture.tap()
                picture.advance(if (timed) 350 else 50)
                if (!clicks) assertEquals(!timed, controller.screenInput.finishPictureTap != null)
                if (armAfter) sticky = sticky.onTap(primary)
                val meta = when {
                    !shortcut -> 0
                    mac -> KeyEvent.META_META_ON
                    else -> KeyEvent.META_CTRL_ON
                }
                hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, meta = meta, mac = mac)
                if (paste) hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, 1, meta, mac)
                hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_UP, meta = meta, mac = mac)
                expectTap(listOfNotNull(modifier), timed)
                if (paste) assertEquals(text, nextControl().str("text")) else expectInput(Key("KeyV"))
                picture.advance(350)
                hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_DOWN, mac = mac)
                hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_UP, mac = mac)
                expectInput(Key("KeyA", modifiers = if (locked) listOf(primary) else emptyList()))
                assertEquals(before + (if (paste) 1 else 0), reads)
                assertEquals(reads, inspections)
            }

            tapFirst(primary, paste = false)
            tapFirst(shift, paste = true, shortcut = true)
            tapFirst(null, paste = true, armAfter = true)
            tapFirst(shift, paste = true, armAfter = true)
            tapFirst(primary, paste = true, locked = true)
            tapFirst(primary, paste = false, timed = true)

            val before = reads
            physical(mac)
            physical(mac, action = KeyEvent.ACTION_UP)
            sticky = sticky.onTap(shift)
            picture.tap()
            picture.advance(350)
            assertEquals(text, nextControl().str("text"))
            expectTap(listOf(shift), timed = true)
            sendKey(RemoteKey("KeyC"))
            expectInput(Key("KeyC"))
            assertEquals(before + 1, reads)
            assertEquals(reads, inspections)
            assertEquals(0, opens)
            assertTrue(clip.events.tryReceive().isFailure)
        }
    }

    private suspend fun drawLockScreen() {
        until { controller.uiState.value.hostWait.locked && !controller.uiState.value.canControl }
        video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(RemoteDesktopVideoPacket(
            RemoteDesktopFrameKind.KEY, 0, false, true, 3u, 3uL, 1920, 1080, buildAvccAccessUnit(64),
        )))
        until { controller.uiState.value.canControl }
        assertTrue(controller.uiState.value.hostWait.locked)
    }

    @Test
    fun lockedHostKeepsPhysicalPasteEvenAfterAnotherBanner() = desktop { request ->
        val clip = requireNotNull(request).accept()
        suspend fun notice(code: String) {
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "notice", "code" to code)))
        }
        notice("screen_locked")
        drawLockScreen()
        notice("uipi_blocked")
        until { controller.uiState.value.noticeCode == "uipi_blocked" }
        for (mac in listOf(false, true)) {
            for ((words, picture) in listOf("words" to false, "mixed" to true, "" to true)) {
                text = words
                image = picture
                phone.stamp++
                physical(mac)
                physical(mac, repeat = 1)
                physical(mac, action = KeyEvent.ACTION_UP)
                repeat(2) { expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, mac).press()) }
            }
        }
        assertEquals(0, inspections)
        assertEquals(0, reads)
        assertEquals(0, opens)
        assertTrue(clip.events.tryReceive().isFailure)
        notice("screen_unlocked")
        until { !controller.uiState.value.hostWait.locked }
        text = "after unlock"
        phone.stamp++
        physical()
        assertEquals(text, nextControl().str("text"))
        assertEquals(1, reads)
    }

    private fun leftKey() {
        val now = ui.testScheduler.currentTime
        controller.screenInput.keyDown(RemoteDesktopMouseButton.LEFT, emptyList(), now)
        controller.screenInput.keyUp(RemoteDesktopMouseButton.LEFT, now + 10)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun pasteSettlesTheLeftKeyAndPictureTapBeforeTextOrImageTarget() = desktop { request ->
        val clip = requireNotNull(request).accept()
        val input = controller.screenInput
        picture().use { picture ->
            for (touch in listOf(false, true)) {
                for (words in listOf("words", "")) {
                    text = words
                    phone.stamp++
                    if (touch) picture.tap() else leftKey()
                    picture.advance(50)
                    ui.testScheduler.advanceTimeBy(50)
                    assertEquals(touch, input.finishPictureTap != null)
                    duringRead = { assertTrue(input.finishPictureTap == null) }
                    if (touch) panel() else physical()
                    val point = if (touch) 0.5 else null
                    expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK, point, point))
                    if (words.isEmpty()) {
                        assertEquals("clipboard.target", nextControl().str("type"))
                        val id = if (touch) 3 else 1
                        assertEquals(1, expect(clip, 1, id).getShort(2).toInt())
                        controller.cancelImage()
                        expect(clip, 4, id)
                    } else {
                        assertEquals(words, nextControl().str("text"))
                    }
                    picture.advance(350)
                    ui.testScheduler.advanceTimeBy(350)
                    sendKey(RemoteKey("KeyC"))
                    expectInput(Key("KeyC"))
                }
            }
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun pasteRestartsBothClickCountsAtOne() = desktop(clicks = true) { request ->
        requireNotNull(request).accept()
        text = "between"
        picture().use { picture ->
            for (touch in listOf(false, true)) {
                repeat(2) { index ->
                    val left = RemoteDesktopMouseButton.LEFT
                    if (touch) {
                        picture.tap()
                        expectInput(MouseMove(0.5, 0.5))
                        expectInput(MouseButton(left, RemoteDesktopMouseAction.CLICK, 0.5, 0.5, clicks = 1))
                    } else {
                        leftKey()
                        expectInput(MouseButton(left, RemoteDesktopMouseAction.DOWN, clicks = 1))
                        expectInput(MouseButton(left, RemoteDesktopMouseAction.UP, clicks = 1))
                    }
                    if (index == 0) {
                        phone.stamp++
                        physical()
                        assertEquals(text, nextControl().str("text"))
                        picture.advance(50)
                        ui.testScheduler.advanceTimeBy(50)
                    }
                }
            }
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun anInterruptedTapKeepsTheSecondFinger() = secondFinger(clicks = false)

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun anInterruptedCountRestartsAtOneWithoutLosingTheSecondFinger() = secondFinger(clicks = true)

    private fun secondFinger(clicks: Boolean) = desktop(clicks = clicks) { request ->
        val clip = requireNotNull(request).accept()
        val input = controller.screenInput
        val click = MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK, 0.5, 0.5,
            clicks = if (clicks) 1 else null)
        picture(RemoteDesktopTouchMode.TRACKPAD).use { picture ->
            fun secondDown() {
                picture.tap()
                picture.advance(50)
                picture.down()
                picture.advance(20)
            }

            secondDown()
            val shift = RemoteDesktopModifier.SHIFT
            sticky = input.beforeModifier { sticky }.onTimedTap(shift, 100, null).first
            picture.up()
            picture.advance(400)
            expectInput(click)
            expectInput(click.copy(modifiers = listOf(shift)))
            assertTrue(sticky.activeModifiers().isEmpty())

            secondDown()
            loading = CompletableDeferred()
            physical()
            until { opens == 1 }
            expectInput(click)
            picture.up()
            physical(action = KeyEvent.ACTION_UP)
            if (clicks) expectInput(click)
            loading!!.complete(Unit)
            assertEquals("clipboard.target", nextControl().str("type"))
            assertEquals(0, expect(clip, 1, 1).getShort(2).toInt())
            picture.advance(400)
            if (!clicks) expectInput(click)

            secondDown()
            val ctrl = KeyEvent(1L, 2L, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_CTRL_LEFT, 0,
                KeyEvent.META_CTRL_ON, 7, 0, 0, InputDevice.SOURCE_KEYBOARD)
            assertFalse(controller.externalKeyEvent(ctrl, false, { sticky }) { sticky = it })
            expectInput(click)
            for (step in 1..9) picture.move(100f + step * 10f)
            picture.up(190f)
            assertTrue(picture.cursorX > 0.5f)
            sendKey(RemoteKey("KeyC"))
            assertEquals("mouseMove", (nextControl()["event"] as JsonObject).str("kind"))
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun losingThePictureDropsBothPendingTimers() = losePicture(clicks = false)

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun losingThePictureRestartsBothClickCounts() = losePicture(clicks = true)

    private fun losePicture(clicks: Boolean) = desktop(clicks = clicks) { request ->
        requireNotNull(request).accept()
        val left = RemoteDesktopMouseButton.LEFT
        var seq = 2u
        suspend fun change(list: JsonArray) {
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                "type" to "displays.changed", "displays" to list, "activeDisplayIndex" to 0,
            )))
        }
        suspend fun expected(touch: Boolean) {
            if (touch) {
                expectInput(MouseButton(left, RemoteDesktopMouseAction.CLICK, 0.5, 0.5, clicks = if (clicks) 1 else null))
            } else if (clicks) {
                expectInput(MouseButton(left, RemoteDesktopMouseAction.DOWN, clicks = 1))
                expectInput(MouseButton(left, RemoteDesktopMouseAction.UP, clicks = 1))
            } else expectInput(MouseButton(left, RemoteDesktopMouseAction.CLICK))
        }
        picture(RemoteDesktopTouchMode.TRACKPAD).use { picture ->
            for (empty in listOf(true, false)) for (touch in listOf(true, false)) {
                fun tap() = if (touch) picture.tap() else leftKey()
                tap()
                if (clicks) expected(touch)
                picture.advance(50)
                ui.testScheduler.advanceTimeBy(50)
                val taps = controller.screenInput.pictureTaps
                if (touch) assertTrue(taps?.last != null)
                if (empty) change(JsonArray(emptyList())) else control.write(RemoteDesktopBinaryCodec.encodeControlMessage(
                    jsonObj("type" to "notice", "code" to "no_active_display"),
                ))
                until { !controller.uiState.value.canControl }
                assertTrue(controller.screenInput.finishPictureTap == null)
                assertTrue(taps?.last == null)
                change(displays)
                until { controller.uiState.value.activeDisplay?.id == 42L && !controller.uiState.value.hostWait.active }
                for (kind in listOf(RemoteDesktopFrameKind.CONFIG, RemoteDesktopFrameKind.KEY)) {
                    val payload = if (kind == RemoteDesktopFrameKind.CONFIG) buildValidAvcC() else buildAvccAccessUnit(64)
                    seq++
                    video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(RemoteDesktopVideoPacket(
                        kind, 0, false, true, seq, seq.toULong() * 1_000_000_000uL, 1920, 1080, payload,
                    )))
                }
                until { controller.uiState.value.canControl }
                tap()
                picture.advance(400)
                ui.testScheduler.advanceTimeBy(400)
                ui.runCurrent()
                expected(touch)
                sendKey(RemoteKey("KeyC"))
                expectInput(Key("KeyC"))
            }
        }
    }

    @Test
    fun cancellingVEndsOnlyItsOwnRepeatGuardEvenAcrossTemporaryFocusLoss() = desktop { request ->
        requireNotNull(request).accept()
        fun cancel(code: Int) {
            val up = KeyEvent(1L, 2L, KeyEvent.ACTION_UP, code, 0, 0, 7, 0, KeyEvent.FLAG_CANCELED,
                InputDevice.SOURCE_KEYBOARD)
            assertTrue(controller.externalKeyEvent(up, false, { sticky }) { sticky = it })
        }
        for (mac in listOf(false, true)) for (pause in listOf(false, true)) {
            val primary = if (mac) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL
            val before = reads
            sticky = StickyModifierState().onTap(primary)
            text = "held ${++phone.stamp}"
            hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, mac = mac)
            assertEquals(text, nextControl().str("text"))
            if (pause) {
                controller.clipboardAccess.updateLock(true, { true }, temporary = true)
                controller.clipboardAccess.updateLock(false, { false })
            } else loseAndRegainFocus()
            cancel(KeyEvent.KEYCODE_A)
            hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, repeat = 1, mac = mac)
            sendKey(RemoteKey("KeyC"))
            expectInput(Key("KeyC"))
            assertEquals(before + 1, reads)
            cancel(KeyEvent.KEYCODE_V)
            hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_DOWN, mac = mac)
            hardware(KeyEvent.KEYCODE_V, KeyEvent.ACTION_UP, mac = mac)
            expectInput(Key("KeyV"))
            text = "next ${++phone.stamp}"
            physical(mac)
            physical(mac, action = KeyEvent.ACTION_UP)
            assertEquals(text, nextControl().str("text"))
            assertEquals(before + 2, reads)
        }
    }

    @Test
    fun onePhysicalPasteSurvivesEitherKeyboardFocusOrderWithoutReadingAgain() = desktop { request ->
        requireNotNull(request).accept()
        for (mac in listOf(false, true)) for (modeFirst in listOf(false, true)) {
            val before = reads
            text = "first ${++phone.stamp}"
            physical(mac)
            showKeyboard(modeFirst)
            physical(mac, repeat = 1)
            controller.onKeyboardFocusChanged(false)
            physical(mac, repeat = 2)
            physical(mac, action = KeyEvent.ACTION_UP)
            assertEquals(before + 1, reads)
            assertEquals(text, nextControl().str("text"))
            text = "new ${++phone.stamp}"
            physical(mac)
            physical(mac, action = KeyEvent.ACTION_UP)
            assertEquals(before + 2, reads)
            assertEquals(text, nextControl().str("text"))
            sendKey(RemoteKey("KeyC"))
            expectInput(Key("KeyC"))
        }
    }

    @Test
    fun newHostSharesOneImageAcrossRepeatedPresses() = desktop { request ->
        val clip = requireNotNull(request).accept()
        physical()
        physical(repeat = 1)
        physical(action = KeyEvent.ACTION_UP)
        physical(mac = true)
        until { opens == 1 }
        expect(clip, 1, 1)
        assertEquals("clipboard.target", nextControl().str("type"))
        sendKey(RemoteKey("KeyA"))
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyA")).toJson(), nextControl())
        assertEquals(2, reads)
        assertEquals(1, opens)
    }

    @Test
    fun newCopiesStayOrderedAndOnlyTheSameImageIsCoalesced() = desktop { request ->
        val clip = requireNotNull(request).accept()
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "first"
        physical()
        until { blocked.isCompleted }
        text = "second"
        phone.stamp++
        panel()
        release.complete(Unit)
        assertEquals("first", nextControl().str("text"))
        assertEquals("second", nextControl().str("text"))
        text = ""
        phone.stamp++
        loading = CompletableDeferred()
        physical()
        until { opens == 1 }
        panel()
        phone.stamp++
        physical()
        panel()
        assertEquals(6, reads)
        loading!!.complete(Unit)
        expect(clip, 1, 3)
        assertEquals(2, opens)
        assertEquals("clipboard.target", nextControl().str("type"))
    }

    @Test
    fun everyGestureReadsBeforeOnlyTheNewestImageFollowsBlockedText() = desktop { request ->
        val clip = requireNotNull(request).accept()
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "same stamp"
        physical()
        until { blocked.isCompleted }
        panel()
        text = "new text"
        physical(mac = true)
        text = ""
        phone.stamp++
        panel()
        phone.stamp++
        physical()
        panel()
        assertEquals(6, reads)
        assertEquals(0, opens)
        release.complete(Unit)
        assertEquals("same stamp", nextControl().str("text"))
        assertEquals("same stamp", nextControl().str("text"))
        assertEquals("new text", nextControl().str("text"))
        assertEquals("clipboard.target", nextControl().str("type"))
        expect(clip, 1, 3)
        assertEquals(1, opens)
        assertTrue(clip.events.tryReceive().isFailure)
    }

    private fun mixedCopy(alternate: String, first: String = "", sensitive: Boolean = false) = ClipData(
        ClipDescription("sample", arrayOf("text/plain", "image/png")).apply {
            extras = PersistableBundle().apply { putBoolean(CLIPBOARD_EXTRA_IS_SENSITIVE, sensitive) }
        },
        ClipData.Item(first),
    ).apply {
        addItem(ClipData.Item(Uri.parse("content://sample/picture")))
        addItem(ClipData.Item(alternate))
    }

    @Test
    fun privateMixedCopyOnlyTypesTheFirstItemFromThePanel() = desktop { request ->
        val clip = requireNotNull(request).accept()
        val paste = shortcutKey(RemoteDesktopShortcut.PASTE, false).press()
        text = "alternate"
        for ((before, after) in listOf(true to true, false to true, true to false)) {
            privateCopy = before
            phone.stamp++
            snapshot = mixedCopy(text, sensitive = after)
            panel()
            expectInput(paste)
            physical()
            expectInput(paste)
            phone.stamp++
            snapshot = mixedCopy(text, first = "explicit", sensitive = after)
            panel()
            expectInput(RemoteDesktopInputEvent.Text("explicit"))
            physical()
            expectInput(paste)
        }
        privateCopy = false
        phone.stamp++
        snapshot = mixedCopy(text)
        panel()
        assertEquals(text, nextControl().str("text"))
        assertEquals(0, opens)
        assertTrue(clip.events.tryReceive().isFailure)
    }

    @Test
    fun emptyPrimaryUsesOtherTextOrStartsTheImageWithoutHoldingInput() = desktop { request ->
        val clip = requireNotNull(request).accept()
        snapshot = mixedCopy("second item")
        physical()
        assertEquals("second item", nextControl().str("text"))
        assertEquals(0, opens)
        phone.stamp++
        snapshot = mixedCopy("")
        loading = CompletableDeferred()
        val start = ui.testScheduler.currentTime
        panel()
        until { opens == 1 }
        assertEquals(start, ui.testScheduler.currentTime)
        sendKey(RemoteKey("KeyB"))
        val click = RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK)
        controller.sendInput(click)
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyB")).toJson(), nextControl())
        assertEquals(RemoteDesktopViewerToHostControl.Input(click).toJson(), nextControl())
        loading!!.complete(Unit)
        expect(clip, 1, 1)
    }

    @Test
    fun returningWindowFocusCannotRestoreThePendingPaste() = desktop { request ->
        val clip = requireNotNull(request).accept()
        loading = CompletableDeferred()
        physical()
        until { opens == 1 }
        controller.clipboardAccess.onWindowFocusChanged(false)
        controller.clipboardAccess.onWindowFocusChanged(true)
        loading!!.complete(Unit)
        assertEquals(0, expect(clip, 1, 1).getShort(2).toInt())
        assertEquals("clipboard.target", nextControl().str("type"))
        controller.cancelImage()
        expect(clip, 4, 1)
        panel()
        assertEquals(1, expect(clip, 1, 3).getShort(2).toInt())
        controller.clipboardAccess.onWindowFocusChanged(false)
        controller.clipboardAccess.onWindowFocusChanged(true)
        expect(clip, 4, 3)
        assertEquals(0, expect(clip, 1, 5).getShort(2).toInt())
        assertEquals(2, opens)
    }

    private fun loseAndRegainFocus() {
        controller.clipboardAccess.onWindowFocusChanged(false)
        controller.clipboardAccess.onWindowFocusChanged(true)
    }

    @Test
    fun aFocusChangeDuringReadDropsFallbackAndTextButCanStillStoreAnImage() = desktop { request ->
        val clip = requireNotNull(request).accept()
        duringRead = ::loseAndRegainFocus
        denied = true
        physical()
        denied = false
        text = "wrong target"
        panel()
        text = ""
        phone.stamp++
        physical()
        assertEquals("clipboard.target", nextControl().str("type"))
        assertEquals(0, expect(clip, 1, 1).getShort(2).toInt())
        assertEquals(3, reads)
        assertEquals(1, opens)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun deferredClicksKeepEarlierTextAndPasteKeysOnEitherSideOfTheTimer() = desktop { request ->
        requireNotNull(request).accept()
        picture().use { picture ->
            for (touch in listOf(false, true)) {
                for (timerFirst in listOf(false, true)) {
                    val blocked = CompletableDeferred<Unit>()
                    val release = CompletableDeferred<Unit>()
                    drain = { blocked.complete(Unit); release.await() }
                    text = "before click"
                    phone.stamp++
                    if (touch) physical() else panel()
                    until { blocked.isCompleted }
                    denied = true
                    physical()
                    physical(action = KeyEvent.ACTION_UP)
                    denied = false
                    if (touch) picture.tap() else leftKey()
                    fun expire() {
                        picture.advance(350)
                        ui.testScheduler.advanceTimeBy(350)
                        ui.runCurrent()
                    }
                    if (timerFirst) expire()
                    release.complete(Unit)
                    assertEquals(text, nextControl().str("text"))
                    expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, false).press())
                    if (!timerFirst) expire()
                    if (touch) expectInput(MouseMove(0.5, 0.5))
                    val point = if (touch) 0.5 else null
                    expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.CLICK, point, point))
                    sendKey(RemoteKey("KeyC"))
                    expectInput(Key("KeyC"))
                }
            }
        }
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun liftedPictureTapMakesALoadingImageStoreOnlyBeforeTheClickFires() = desktop { request ->
        val clip = requireNotNull(request).accept()
        picture().use { picture ->
            loading = CompletableDeferred()
            physical()
            until { opens == 1 }
            picture.tap()
            assertTrue(controller.screenInput.finishPictureTap != null)
            loading!!.complete(Unit)
            assertEquals("clipboard.target", nextControl().str("type"))
            assertEquals(0, expect(clip, 1, 1).getShort(2).toInt())
        }
    }

    @Test
    fun returningFocusDoesNotReleaseQueuedPasteKeysOrText() = desktop { request ->
        requireNotNull(request).accept()
        sendKey(RemoteKey("KeyA"))
        assertEquals("input", nextControl().str("type"))
        for (source in listOf("denied", "unavailable", "text", "explicit")) {
            val blocked = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            drain = { blocked.complete(Unit); release.await() }
            denied = source == "denied"
            unavailableImage = source == "unavailable"
            privateCopy = source == "explicit"
            text = if (privateCopy || source == "text") "wrong target" else ""
            phone.stamp++
            if (privateCopy) panel() else physical()
            until { blocked.isCompleted }
            loseAndRegainFocus()
            release.complete(Unit)
            sendKey(RemoteKey("KeyB"))
            assertEquals(source, RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyB")).toJson(), nextControl())
        }
    }

    @Test
    fun anUnreadableImageLosesItsFallbackOnBlurButNotOnRelease() = desktop { request ->
        requireNotNull(request).accept()
        unavailableImage = true
        loading = CompletableDeferred()
        panel()
        until { opens == 1 }
        loseAndRegainFocus()
        loading!!.complete(Unit)
        ui.runCurrent()
        loading = CompletableDeferred()
        phone.stamp++
        physical()
        until { opens == 2 }
        physical(action = KeyEvent.ACTION_UP)
        loading!!.complete(Unit)
        val key = shortcutKey(RemoteDesktopShortcut.PASTE, false)
        assertEquals(RemoteDesktopViewerToHostControl.Input(
            RemoteDesktopInputEvent.Key(key.code, modifiers = key.modifiers),
        ).toJson(), nextControl())
        sendKey(RemoteKey("KeyC"))
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyC")).toJson(), nextControl())
    }

    private val paired = listOf(
        RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.DOWN),
        RemoteDesktopInputEvent.Key("KeyA", RemoteDesktopKeyAction.UP),
        RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOWN),
        RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP),
        RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.CLICK),
    )

    @Test
    fun ordinaryReleasesKeepEarlierPairsAndClicksInOrderBehindText() = desktop { request ->
        requireNotNull(request).accept()
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "first"
        physical()
        until { blocked.isCompleted }
        paired.forEach(controller::sendInput)
        physical(action = KeyEvent.ACTION_UP)
        physical()
        release.complete(Unit)
        assertEquals("first", nextControl().str("text"))
        for (event in paired) assertEquals(RemoteDesktopViewerToHostControl.Input(event).toJson(), nextControl())
        assertEquals("first", nextControl().str("text"))
    }

    @Test
    fun backgroundDropsUnsentPairsButReleasesWhatTheHostReceived() = desktop { request ->
        requireNotNull(request).accept()
        val held = RemoteDesktopInputEvent.Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
        controller.sendInput(held)
        assertEquals(RemoteDesktopViewerToHostControl.Input(held).toJson(), nextControl())
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        paired.forEach(controller::sendInput)
        until { blocked.isCompleted }
        denied = true
        physical()
        controller.setLifecyclePaused(true)
        controller.setLifecyclePaused(false)
        until { controller.uiState.value.canControl }
        release.complete(Unit)
        val up = held.copy(action = RemoteDesktopKeyAction.UP)
        assertEquals(RemoteDesktopViewerToHostControl.Input(up).toJson(), nextControl())
        sendKey(RemoteKey("KeyC"))
        assertEquals(RemoteDesktopViewerToHostControl.Input(RemoteDesktopInputEvent.Key("KeyC")).toJson(), nextControl())
    }

    private suspend fun expectInput(event: RemoteDesktopInputEvent) {
        assertEquals(RemoteDesktopViewerToHostControl.Input(event).toJson(), nextControl())
    }

    private fun showKeyboard(modeFirst: Boolean) {
        var shown = false
        if (!modeFirst) controller.onKeyboardFocusChanged(true)
        controller.openKeyboard { shown = true }
        if (modeFirst) controller.onKeyboardFocusChanged(true)
        assertTrue(shown)
    }

    @Test
    fun windowsKeyboardWithdrawsOnlyUnsentHeldV() = keyboardWithV(mac = false)

    @Test
    fun macKeyboardWithdrawsOnlyUnsentHeldV() = keyboardWithV(mac = true)

    private fun keyboardWithV(mac: Boolean) = desktop { request ->
        requireNotNull(request).accept()
        val primary = if (mac) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL
        val meta = if (mac) KeyEvent.META_META_ON else KeyEvent.META_CTRL_ON
        val shift = RemoteDesktopModifier.SHIFT
        val held = Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
        for (modeFirst in listOf(true, false)) for (source in listOf("hardware", "armed", "denied")) {
            val mask = if (source == "hardware") meta or KeyEvent.META_SHIFT_ON else meta
            val expected = when (source) {
                "hardware" -> listOf(primary, shift)
                "armed" -> listOf(shift, primary)
                else -> listOf(primary)
            }
            fun v(action: Int, repeat: Int = 0) {
                if (source == "armed" && action == KeyEvent.ACTION_DOWN && repeat == 0) {
                    sticky = sticky.onTap(shift)
                }
                hardware(KeyEvent.KEYCODE_V, action, repeat, mask, mac)
            }

            controller.screenInput.send(held)
            expectInput(held)
            mouse(Kind.BUTTON, 1, 100f)
            expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOWN, 0.25, 0.5))
            val blocked = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            drain = { blocked.complete(Unit); release.await() }
            text = "first"
            phone.stamp++
            panel()
            until { blocked.isCompleted }
            val before = reads
            denied = source == "denied"
            v(KeyEvent.ACTION_DOWN)
            v(KeyEvent.ACTION_UP)
            v(KeyEvent.ACTION_DOWN)
            v(KeyEvent.ACTION_DOWN, 1)
            showKeyboard(modeFirst)
            assertTrue(controller.screenInput.mouse.pressing)
            v(KeyEvent.ACTION_DOWN, 2)
            v(KeyEvent.ACTION_UP)
            assertEquals(before + (if (denied) 2 else 0), reads)
            denied = false
            text = "second"
            phone.stamp++
            panel()
            mouse(Kind.MOVE, 1, 300f)
            mouse(Kind.BUTTON, 0, 300f)
            sendKey(RemoteKey("KeyC"))
            release.complete(Unit)
            assertEquals("first", nextControl().str("text"))
            expectInput(Key("KeyV", modifiers = expected))
            expectInput(held.copy(action = RemoteDesktopKeyAction.UP))
            assertEquals("second", nextControl().str("text"))
            expectInput(MouseMove(0.75, 0.5))
            expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP))
            expectInput(Key("KeyC"))
        }

        // A sealed fallback still belongs to its original target, even after focus returns.
        for (blur in listOf(true, false)) {
            val blocked = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            drain = { blocked.complete(Unit); release.await() }
            denied = true
            physical(mac)
            physical(mac, action = KeyEvent.ACTION_UP)
            until { blocked.isCompleted }
            if (blur) loseAndRegainFocus() else {
                control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                    "type" to "notice", "code" to "screen_locked",
                )))
                until { controller.uiState.value.hostWait.locked }
            }
            release.complete(Unit)
            if (!blur) drawLockScreen()
            sendKey(RemoteKey("KeyC"))
            expectInput(Key("KeyC"))
        }
    }

    @Test
    fun keyboardModeThenFieldFocusDropsOnlyUnpairedKeysDuringRead() = keyboardDuringRead(true)

    @Test
    fun fieldFocusThenKeyboardModeDropsOnlyUnpairedKeysDuringRead() = keyboardDuringRead(false)

    private fun keyboardDuringRead(modeFirst: Boolean) = desktop { request ->
        requireNotNull(request).accept()
        val input = controller.screenInput
        val shift = Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
        input.send(shift)
        expectInput(shift)
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "first"
        panel()
        until { blocked.isCompleted }
        duringRead = {
            hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_DOWN)
            hardware(KeyEvent.KEYCODE_A, KeyEvent.ACTION_UP)
            paired.forEach(input::send)
            hardware(KeyEvent.KEYCODE_ENTER, KeyEvent.ACTION_DOWN)
            hardware(KeyEvent.KEYCODE_ENTER, KeyEvent.ACTION_DOWN, repeat = 1)
            input.send(Key("NumpadEnter", RemoteDesktopKeyAction.DOWN))
            showKeyboard(modeFirst)
            hardware(KeyEvent.KEYCODE_ENTER, KeyEvent.ACTION_DOWN, repeat = 2)
            hardware(KeyEvent.KEYCODE_ENTER, KeyEvent.ACTION_UP)
            input.send(Key("NumpadEnter", RemoteDesktopKeyAction.UP))
        }
        text = "second"
        phone.stamp++
        panel()
        release.complete(Unit)
        sendKey(RemoteKey("KeyC"))
        assertEquals("first", nextControl().str("text"))
        expectInput(Key("KeyA"))
        for (event in paired) expectInput(event)
        expectInput(shift.copy(action = RemoteDesktopKeyAction.UP))
        assertEquals("second", nextControl().str("text"))
        expectInput(Key("KeyC"))
    }

    private var pointer = TrackpadViewportState()
    private fun mouse(kind: Kind, mask: Int, x: Float, shift: Boolean = false) {
        val area = DesktopMouseArea(0f, 0f, 400f, 400f, 0f, 0f, 400f, 400f)
        val input = controller.screenInput
        pointer = input.mouse.handle(
            kind, mask, x, 200f, 10L, pointer, area, controller.acceptsPointer, input.takesClicks(),
            modifiers = if (shift) listOf(RemoteDesktopModifier.SHIFT) else emptyList(),
            beforeTakeover = input.finishPictureTap,
        )
    }

    private fun pasteBetweenMouseClicks(clicks: Boolean) = desktop(clicks = clicks) { request ->
        requireNotNull(request).accept()
        text = "between"
        val left = RemoteDesktopMouseButton.LEFT
        suspend fun click(count: Int) {
            mouse(Kind.BUTTON, 1, 100f)
            mouse(Kind.BUTTON, 0, 100f)
            val told = count.takeIf { clicks }
            expectInput(MouseButton(left, RemoteDesktopMouseAction.DOWN, 0.25, 0.5, clicks = told))
            expectInput(MouseButton(left, RemoteDesktopMouseAction.UP, clicks = told))
        }
        click(1)
        physical()
        assertEquals(text, nextControl().str("text"))
        click(1)
        // Without a paste in between, the next one still makes a double click of the last two.
        click(2)
        if (!clicks) expectInput(MouseButton(left, RemoteDesktopMouseAction.DOUBLE_CLICK, 0.25, 0.5))
        sendKey(RemoteKey("KeyC"))
        expectInput(Key("KeyC"))
    }

    @Test
    fun aPasteBetweenTwoMouseClicksKeepsBothSingle() = pasteBetweenMouseClicks(clicks = true)

    @Test
    fun aPasteBetweenTwoMouseClicksMakesNoDoubleClickOnAnOlderHost() = pasteBetweenMouseClicks(clicks = false)

    @Test
    fun keyboardHandoffKeepsTheDragUntilTheActualMouseUp() = desktop { request ->
        requireNotNull(request).accept()
        mouse(Kind.BUTTON, 1, 100f)
        expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOWN, 0.25, 0.5))
        mouse(Kind.MOVE, 1, 200f)
        controller.openKeyboard { assertTrue(controller.screenInput.mouse.pressing) }
        controller.onKeyboardFocusChanged(true)
        mouse(Kind.MOVE, 1, 300f)
        mouse(Kind.BUTTON, 0, 300f)
        sendKey(RemoteKey("KeyC"))
        expectInput(MouseMove(0.75, 0.5))
        expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP))
        expectInput(Key("KeyC"))
    }

    @Test
    fun mouseExitAndCancellationReleaseOnlyTheMouseAndKeepShift() = desktop { request ->
        requireNotNull(request).accept()
        val input = controller.screenInput
        val shift = Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
        input.send(shift)
        expectInput(shift)
        for (exit in listOf(true, false)) {
            mouse(Kind.BUTTON, 2, 100f, shift = true)
            if (exit) mouse(Kind.EXIT, 2, 100f) else input.mouse.cancel()
            assertFalse(input.mouse.pressing)
            mouse(Kind.BUTTON, 0, 100f)
            mouse(Kind.ENTER, 0, 300f, shift = true)
            mouse(Kind.BUTTON, 1, 300f, shift = true)
            mouse(Kind.BUTTON, 0, 300f)
            val modifiers = listOf(RemoteDesktopModifier.SHIFT)
            expectInput(MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.DOWN, 0.25, 0.5, modifiers))
            expectInput(MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.UP))
            expectInput(MouseMove(0.75, 0.5))
            expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.DOWN, 0.75, 0.5, modifiers))
            expectInput(MouseButton(RemoteDesktopMouseButton.LEFT, RemoteDesktopMouseAction.UP))
        }
        val up = shift.copy(action = RemoteDesktopKeyAction.UP)
        input.send(up)
        expectInput(up)
        sendKey(RemoteKey("KeyC"))
        expectInput(Key("KeyC"))
    }

    @Test
    fun mouseExitAndReentryKeepAnOfferedImageOnItsOriginalTarget() = desktop { request ->
        val clip = requireNotNull(request).accept()
        mouse(Kind.BUTTON, 2, 100f)
        expectInput(MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.DOWN, 0.25, 0.5))
        physical()
        assertEquals("clipboard.target", nextControl().str("type"))
        assertEquals(1, expect(clip, 1, 1).getShort(2).toInt())
        mouse(Kind.EXIT, 2, 100f)
        mouse(Kind.ENTER, 0, 300f)
        expectInput(MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.UP))
        hostFrame(clip, 2, 1)
        var event: MuxStreamEvent? = null
        until {
            ui.testScheduler.advanceTimeBy(4L)
            event = clip.events.tryReceive().getOrNull()
            event != null
        }
        val data = (event as MuxStreamEvent.Data).data
        clip.consume(data.size)
        val content = ByteBuffer.wrap(data)
        assertEquals(3, content.get(1).toInt())
        assertEquals(1, content.getInt(4))
        assertEquals(1, opens)
    }

    @Test
    fun realWindowBlurReleasesHeldKeysAndButtonsAndDropsQueuedClicks() = desktop { request ->
        requireNotNull(request).accept()
        val input = controller.screenInput
        val shift = Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
        input.send(shift)
        mouse(Kind.BUTTON, 2, 100f)
        expectInput(shift)
        expectInput(MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.DOWN, 0.25, 0.5))
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        paired.forEach(input::send)
        until { blocked.isCompleted }
        loseAndRegainFocus()
        assertFalse(input.mouse.pressing)
        mouse(Kind.BUTTON, 0, 100f)
        input.send(shift.copy(action = RemoteDesktopKeyAction.UP))
        sendKey(RemoteKey("KeyC"))
        release.complete(Unit)
        expectInput(MouseButton(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseAction.UP))
        expectInput(shift.copy(action = RemoteDesktopKeyAction.UP))
        expectInput(Key("KeyC"))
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

    private fun toggleViewOnly() {
        controller.onToggleViewOnly({ error("Unexpected denial") }, {})
        assertEquals(RemoteDesktopMode.CONTROL, controller.uiState.value.mode)
    }

    @Test
    fun panelViewOnlyInterruptsReadsRequestsAndPublication() = desktop { request ->
        val clip = requireNotNull(request).accept()
        loading = CompletableDeferred()
        panel()
        until { opens == 1 }
        toggleViewOnly()
        toggleViewOnly()
        loading!!.complete(Unit)
        panel()
        expect(clip, 1, 3)
        assertEquals("clipboard.target", nextControl().str("type"))
        toggleViewOnly()
        expect(clip, 4, 3)
        hostFrame(clip, 2, 3)
        hostText(11)
        hostFrame(clip, 1, 12)
        expect(clip, 4, 12)
        assertEquals(0, texts)
        assertEquals(2, reads)
        toggleViewOnly()
        hostFrame(clip, 2, 3)
        storing = CompletableDeferred()
        hostFrame(clip, 1, 13)
        expect(clip, 2, 13)
        hostFrame(clip, 3, 13)
        until { staging }
        toggleViewOnly()
        expect(clip, 4, 13)
        toggleViewOnly()
        storing!!.complete(Unit)
        until { !staging }
        assertEquals(0, publications)
        hostFrame(clip, 1, 14)
        expect(clip, 2, 14)
        hostFrame(clip, 3, 14)
        until { publications == 1 }
        panel()
        assertEquals("input", nextControl().str("type"))
        assertEquals(2, opens)
    }

    @Test
    fun viewOnlyDropsQueuedTextWithoutClosingControl() = desktop { request ->
        requireNotNull(request).accept()
        sendKey(RemoteKey("KeyA"))
        assertEquals("input", nextControl().str("type"))
        val blocked = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        drain = { blocked.complete(Unit); release.await() }
        text = "queued"
        panel()
        until { blocked.isCompleted }
        toggleViewOnly()
        toggleViewOnly()
        release.complete(Unit)
        sendKey(RemoteKey("KeyB"))
        assertEquals("input", nextControl().str("type"))
        panel()
        assertEquals(text, nextControl().str("text"))
    }

    @Test
    fun lockedDirectSessionRejectsLateOffersAndInterruptedWrites() = desktop { request ->
        val clip = requireNotNull(request).accept()
        var now = 1_000L
        var confirmed = true
        val lock = AppLockController(
            prefs = FakeAppLockPrefs(
                mutableMapOf(AppLockController.KEY_LOCK_APP to true),
                mutableMapOf(AppLockController.KEY_LOCK_DELAY_SECONDS to 5),
            ),
            authenticateOutcome = { _, _, _, done ->
                done(if (confirmed) BiometricAuthOutcome.Confirmed else BiometricAuthOutcome.Cancelled)
            },
            nowMs = { now },
        )
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry.createUnsafe(this)
        }
        var systemBlocked = false
        val soundLocks = mutableListOf<Boolean>()
        val observer = DesktopSoundLifecycle(owner.lifecycle, lock, { systemBlocked }, controller.clipboardAccess) {
            soundLocks += it
        }
        val watch = observer.watch(ui.backgroundScope)
        owner.lifecycle.addObserver(observer)
        suspend fun rejectLateCopy(id: Int) {
            val before = reads
            assertFalse(controller.pasteFromPhone())
            assertEquals(before, reads)
            hostText(id)
            hostFrame(clip, 1, id)
            expect(clip, 4, id)
            assertEquals(0, texts)
            assertEquals(0, publications)
            assertTrue(controller.uiState.value.canControl)
        }
        try {
            lock.unlockInternal(null, "Unlock")
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
            ui.runCurrent()
            assertFalse(soundLocks.last())
            toggleViewOnly()
            assertFalse(soundLocks.last())
            toggleViewOnly()

            panel()
            expect(clip, 1, 1)
            assertEquals("clipboard.target", nextControl().str("type"))
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            assertFalse(soundLocks.last())
            expect(clip, 4, 1)
            hostFrame(clip, 2, 1)
            rejectLateCopy(10)
            lock.onEnterBackground()
            now += 6_000
            lock.onEnterForeground()
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
            confirmed = false
            lock.unlockInternal(null, "Unlock")
            assertTrue(lock.locked.value)
            rejectLateCopy(11)
            confirmed = true
            lock.unlockInternal(null, "Unlock")
            ui.runCurrent()

            storing = CompletableDeferred()
            hostFrame(clip, 1, 12)
            expect(clip, 2, 12)
            hostFrame(clip, 3, 12)
            until { staging }
            // The cover is live even before the lock collector runs.
            lock.onEnterBackground()
            assertFalse(controller.pasteFromPhone())
            owner.lifecycle.currentState = Lifecycle.State.STARTED
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
            expect(clip, 4, 12)
            rejectLateCopy(13)
            now += 6_000
            lock.onEnterForeground()
            rejectLateCopy(14)
            lock.unlockInternal(null, "Unlock")
            ui.runCurrent()
            storing!!.complete(Unit)
            until { !staging }
            assertEquals(0, publications)

            panel()
            expect(clip, 1, 3)
            assertEquals("clipboard.target", nextControl().str("type"))
            systemBlocked = true
            assertFalse(controller.pasteFromPhone())
            observer.lock()
            expect(clip, 4, 3)
            hostFrame(clip, 2, 3)
            observer.refresh()
            rejectLateCopy(15)
            systemBlocked = false
            observer.refresh()
            hostFrame(clip, 2, 3)
            hostFrame(clip, 1, 16)
            expect(clip, 2, 16)
            hostFrame(clip, 3, 16)
            until { publications == 1 }
            hostText(17)
            until { texts == 1 }
            assertFalse(soundLocks.last())
        } finally {
            watch.cancel()
            owner.lifecycle.removeObserver(observer)
        }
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

    private suspend fun hostMode(mode: String, holder: String?) {
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "mode.changed", "viewerId" to session.viewerId, "mode" to mode,
            "activeController" to holder?.let { jsonObj("viewerId" to it) },
        )))
        until { controller.uiState.value.activeController?.viewerId == holder }
        assertEquals(mode == "control", controller.uiState.value.canControl)
    }

    private val shortcut = Key("KeyV", modifiers = listOf(RemoteDesktopModifier.CTRL))

    @Test
    fun controlWonBackSendsTheSameImageAgain() = desktop { request ->
        val clip = requireNotNull(request).accept()
        for (id in listOf(1, 3)) {
            panel()
            expect(clip, 1, id)
            assertEquals("clipboard.target", nextControl().str("type"))
            hostFrame(clip, 2, id)
            var content: MuxStreamEvent? = null
            until {
                ui.testScheduler.advanceTimeBy(4L)
                content = clip.events.tryReceive().getOrNull()
                content != null
            }
            assertEquals(3, (content as MuxStreamEvent.Data).data[1].toInt())
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
                "type" to "clipboard.image", "id" to id, "status" to "stored",
            )))
            until { notices.size == (id + 1) / 2 }
            // While control stays here, the computer pastes what it already has.
            panel()
            expectInput(shortcut)
            hostMode("view", "other")
            hostMode("control", session.viewerId)
        }
        assertEquals(2, opens)
    }

    @Test
    fun onlyControlWonBackSendsTheSameTextAgain() = desktop(images = false) {
        text = "words"
        panel()
        assertEquals(text, nextControl().str("text"))
        hostMode("control", session.viewerId)
        panel()
        expectInput(shortcut)
        // Locked on this phone only, so nobody else could copy anything there.
        toggleViewOnly()
        hostMode("control", null)
        toggleViewOnly()
        panel()
        expectInput(shortcut)
        hostMode("view", "other")
        hostMode("control", session.viewerId)
        panel()
        assertEquals(text, nextControl().str("text"))
    }

    private fun physicalPress(mac: Boolean) {
        physical(mac)
        physical(mac, action = KeyEvent.ACTION_UP)
    }

    private fun copyThere(mac: Boolean, code: Int = KeyEvent.KEYCODE_C) {
        val meta = if (mac) KeyEvent.META_META_ON else KeyEvent.META_CTRL_ON
        hardware(code, KeyEvent.ACTION_DOWN, meta = meta, mac = mac)
        hardware(code, KeyEvent.ACTION_UP, meta = meta, mac = mac)
    }

    /** The key comes right after whatever was sent before it, which has left whole by then. */
    private suspend fun expectNothingElse() {
        sendKey(RemoteKey("KeyA"))
        expectInput(Key("KeyA"))
    }

    private suspend fun expectItsOwnCopy(mac: Boolean) {
        for (paste in listOf<() -> Unit>({ physicalPress(mac) }, { panel(mac) })) {
            paste()
            expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, mac).press())
            expectNothingElse()
        }
    }

    @Test
    fun aCopyFromTheComputerIsPastedFromItsOwnClipboard() = desktop { request ->
        requireNotNull(request).accept()
        image = false
        for (mac in listOf(false, true)) {
            val before = texts
            hostText(before + 1)
            until { texts == before + 1 }
            text = "remote"
            expectItsOwnCopy(mac)
            // The next cut has not come here yet, and then turns out too long to come at all.
            copyThere(mac, KeyEvent.KEYCODE_X)
            expectInput(Key("KeyX", modifiers = shortcutKey(RemoteDesktopShortcut.COPY, mac).modifiers))
            expectItsOwnCopy(mac)
            val told = notices.size
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "clipboard.long")))
            until { notices.size == told + 1 }
            expectItsOwnCopy(mac)
        }
    }

    @Test
    fun aCopyFromThePhoneGoesThereOnce() = desktop { request ->
        requireNotNull(request).accept()
        image = false
        for (mac in listOf(false, true)) for (fromPanel in listOf(false, true)) {
            text = "phone ${++phone.stamp}"
            if (fromPanel) panel(mac) else physicalPress(mac)
            assertEquals(text, nextControl().str("text"))
            expectNothingElse()
            expectItsOwnCopy(mac)
        }
    }

    @Test
    fun aCopyThereOutdatesThePhonesForTheKeyboardOnly() = desktop { request ->
        val clip = requireNotNull(request).accept()
        for (mac in listOf(false, true)) {
            val copy = shortcutKey(RemoteDesktopShortcut.COPY, mac).press()
            val paste = shortcutKey(RemoteDesktopShortcut.PASTE, mac).press()
            image = false
            text = "old ${++phone.stamp}"
            val before = inspections
            copyThere(mac)
            assertEquals(before, inspections)
            physicalPress(mac)
            expectInput(copy)
            expectInput(paste)
            panel(mac)
            assertEquals(text, nextControl().str("text"))
            text = "new ${++phone.stamp}"
            physicalPress(mac)
            assertEquals(text, nextControl().str("text"))
            text = ""
            image = true
            phone.stamp++
            copyThere(mac)
            physicalPress(mac)
            expectInput(copy)
            expectInput(paste)
            expectNothingElse()
        }
        assertEquals(0, opens)
        assertTrue(clip.events.tryReceive().isFailure)
    }

    @Test
    fun controlWonBackForgetsBothTheSharedTextAndTheCopyThere() = desktop { request ->
        requireNotNull(request).accept()
        image = false
        text = "words"
        copyThere(mac = false)
        expectInput(shortcutKey(RemoteDesktopShortcut.COPY, false).press())
        hostMode("view", "other")
        hostMode("control", session.viewerId)
        physicalPress(mac = false)
        assertEquals(text, nextControl().str("text"))
        expectNothingElse()
        expectItsOwnCopy(mac = false)
        hostMode("view", "other")
        hostMode("control", session.viewerId)
        panel()
        assertEquals(text, nextControl().str("text"))
    }

    @Test
    fun onlyTheComputersOwnCopyShortcutOutdatesThePhonesCopy() = desktop { request ->
        requireNotNull(request).accept()
        image = false

        // Mac: Ctrl+C / Ctrl+X sent to the Mac (e.g. terminal interrupt) must keep the phone's copy.
        for ((keyCode, name) in listOf(KeyEvent.KEYCODE_C to "KeyC", KeyEvent.KEYCODE_X to "KeyX")) {
            text = "mac ctrl $name ${++phone.stamp}"
            sticky = StickyModifierState().onTap(RemoteDesktopModifier.CTRL)
            hardware(keyCode, KeyEvent.ACTION_DOWN, mac = true)
            hardware(keyCode, KeyEvent.ACTION_UP, mac = true)
            expectInput(Key(name, modifiers = listOf(RemoteDesktopModifier.CTRL)))
            physicalPress(mac = true)
            assertEquals(text, nextControl().str("text"))
            expectNothingElse()
        }

        // Mac: Command+C and Command+X use the Mac's own clipboard.
        for ((keyCode, name) in listOf(KeyEvent.KEYCODE_C to "KeyC", KeyEvent.KEYCODE_X to "KeyX")) {
            text = "mac cmd $name ${++phone.stamp}"
            hardware(keyCode, KeyEvent.ACTION_DOWN, meta = KeyEvent.META_META_ON, mac = true)
            hardware(keyCode, KeyEvent.ACTION_UP, meta = KeyEvent.META_META_ON, mac = true)
            expectInput(Key(name, modifiers = listOf(RemoteDesktopModifier.META)))
            physicalPress(mac = true)
            expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, mac = true).press())
            expectNothingElse()
        }

        // Mac with external Ctrl->Command swap: physical Ctrl+C arrives as Command+C, so use the Mac's copy.
        text = "mac swapped ${++phone.stamp}"
        hardware(KeyEvent.KEYCODE_C, KeyEvent.ACTION_DOWN, meta = KeyEvent.META_CTRL_ON, mac = true)
        hardware(KeyEvent.KEYCODE_C, KeyEvent.ACTION_UP, meta = KeyEvent.META_CTRL_ON, mac = true)
        expectInput(Key("KeyC", modifiers = listOf(RemoteDesktopModifier.META)))
        physicalPress(mac = true)
        expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, mac = true).press())
        expectNothingElse()

        // Windows/Linux: Ctrl+C and Ctrl+X use the computer's own clipboard.
        for ((keyCode, name) in listOf(KeyEvent.KEYCODE_C to "KeyC", KeyEvent.KEYCODE_X to "KeyX")) {
            text = "win ctrl $name ${++phone.stamp}"
            hardware(keyCode, KeyEvent.ACTION_DOWN, meta = KeyEvent.META_CTRL_ON, mac = false)
            hardware(keyCode, KeyEvent.ACTION_UP, meta = KeyEvent.META_CTRL_ON, mac = false)
            expectInput(Key(name, modifiers = listOf(RemoteDesktopModifier.CTRL)))
            physicalPress(mac = false)
            expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, mac = false).press())
            expectNothingElse()
        }

        // Windows/Linux: Win+C is not a copy shortcut, so paste still sends the phone's copy.
        text = "win meta ${++phone.stamp}"
        sticky = StickyModifierState().onTap(RemoteDesktopModifier.META)
        hardware(KeyEvent.KEYCODE_C, KeyEvent.ACTION_DOWN, mac = false)
        hardware(KeyEvent.KEYCODE_C, KeyEvent.ACTION_UP, mac = false)
        expectInput(Key("KeyC", modifiers = listOf(RemoteDesktopModifier.META)))
        physicalPress(mac = false)
        assertEquals(text, nextControl().str("text"))
        expectNothingElse()

        // Windows/Linux with external Command->Ctrl swap: physical Meta+C arrives as Ctrl+C, so use the host's copy.
        text = "win swapped ${++phone.stamp}"
        hardware(KeyEvent.KEYCODE_C, KeyEvent.ACTION_DOWN, meta = KeyEvent.META_META_ON, mac = false)
        hardware(KeyEvent.KEYCODE_C, KeyEvent.ACTION_UP, meta = KeyEvent.META_META_ON, mac = false)
        expectInput(Key("KeyC", modifiers = listOf(RemoteDesktopModifier.CTRL)))
        physicalPress(mac = false)
        expectInput(shortcutKey(RemoteDesktopShortcut.PASTE, mac = false).press())
        expectNothingElse()
    }

    @Test
    fun splitScreenFocusLossDropsIncomingTextAndKeepsLocalCopy() = desktop { request ->
        requireNotNull(request).accept()
        image = false

        suspend fun flushControl() {
            val told = notices.size
            control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj("type" to "clipboard.long")))
            until { notices.size == told + 1 }
        }

        // Unfocused in split-screen: incoming remote text must not overwrite what was just copied in the other window.
        val beforeTexts = texts
        controller.clipboardAccess.onWindowFocusChanged(false)
        text = "copied in other window"
        phone.stamp++
        hostText(30)
        flushControl()
        assertEquals(beforeTexts, texts)
        controller.clipboardAccess.onWindowFocusChanged(true)
        physicalPress(mac = false)
        assertEquals("copied in other window", nextControl().str("text"))
        expectNothingElse()

        // Multi-part remote text interrupted by switching to the other split-screen window and back must not write.
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "clipboard", "id" to 31, "part" to 0, "parts" to 2, "text" to "old ",
        )))
        flushControl()
        controller.clipboardAccess.onWindowFocusChanged(false)
        text = "copied during split"
        phone.stamp++
        controller.clipboardAccess.onWindowFocusChanged(true)
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "clipboard", "id" to 31, "part" to 1, "parts" to 2, "text" to "remote",
        )))
        flushControl()
        assertEquals(beforeTexts, texts)

        // With focus held and no new local copy, multi-part incoming text writes as usual.
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "clipboard", "id" to 32, "part" to 0, "parts" to 2, "text" to "clean ",
        )))
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "clipboard", "id" to 32, "part" to 1, "parts" to 2, "text" to "remote",
        )))
        until { texts == beforeTexts + 1 }
    }
}
