package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest.Scene
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopScreenTouchTest {
    @Test fun compactPhone() = clickPicture(320, 568, true, 28f)
    @Test fun splitScreen() = clickPicture(360, 400, false, 22f)
    @Test fun tabletWindow() = clickPicture(800, 820, true, 32f)

    @Test
    fun jpegShortcutsWorkWithoutASurface() = withDesktop(360, 640, true) {
        val label = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Copy"))
        val button = scene.allNodes().single {
            it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(label) == true
        }
        tap(button.boundsInRoot.center)
        val copy = RemoteShortcut.defaults.single { it.id == "copy" }
        assertEquals(copy.resolve(false).events().map { it.toJson() }, inputs())
    }

    @Test
    fun shortcutsOffKeepsTheReadingTappableAcrossRotation() =
        withDesktop(640, 360, true, 1920, 1080, shortcuts = false) {
            val point = Offset(24f, 24f)
            for (size in listOf(640 to 360, 360 to 640, 640 to 360)) {
                resize(size)
                if (size.first == 640) assertTrue(image().boundsInRoot.contains(point))
                val label = scene.assertButtonOnScreen(YuyuStrings.tf("%@ ms", "24"))
                assertTrue(label.boundsInRoot.contains(point))
                tap(point)
                assertTrue(panelOpen())
                tap(scene.assertButtonOnScreen(YuyuStrings.t("Controls (remote desktop)")).boundsInRoot.center)
                assertFalse(panelOpen())
                assertTrue(inputs().isEmpty())
            }
        }

    @Test
    fun shortcutsOnWithoutRoomStillGivesThePictureTheTap() =
        withDesktop(640, 360, true, 1920, 1080) { assertPictureTap(Offset(24f, 24f)) }

    @Test
    fun poorNetworkAndReconnectUseTheSwitchEvenWithNoStrip() {
        val screen = remoteDesktopLayout(RemoteDesktopLayoutInput(640f, 360f, Rect(0f, 0f, 640f, 360f)))
        val enabled = mutableStateOf(false)
        val reconnecting = mutableStateOf(false)
        fun reading() = if (reconnecting.value) YuyuStrings.t("Reconnecting…")
            else YuyuStrings.tf("Poor network, %@ ms", "4000")
        var opened = 0
        var background = 0
        lateinit var root: View
        LargeTextAndNarrowLayoutTest().withScene(640, 360, 1f, content = {
            root = LocalView.current
            Box(Modifier.fillMaxSize()) {
                Box(Modifier.fillMaxSize().clickable { background++ })
                DesktopLatencyLabel(
                    text = reading(),
                    poor = !reconnecting.value, shortcutsShown = enabled.value, desktop = screen,
                    mouseKeysShown = false, drawn = { screen.picture }, onOpen = { opened++ },
                )
            }
        }) {
            val desktop = Desktop(this, root, FixtureChannel())
            for (retry in listOf(false, true)) {
                reconnecting.value = retry
                enabled.value = false
                settle()
                assertTrue(assertButtonOnScreen(reading()).boundsInRoot.contains(Offset(24f, 24f)))
                desktop.tap(Offset(24f, 24f))
                assertEquals(background + 1, opened)
                enabled.value = true
                settle()
                desktop.tap(Offset(24f, 24f))
                assertEquals(opened, background)
            }
        }
    }

    @Test
    fun portraitTabletKeepsAllFourButtons() = stableToolbar(800, 820, 750f, 774f)

    @Test
    fun unfoldedWindowKeepsAllFourButtons() = stableToolbar(640, 700, 600f, 654f)

    @Test
    fun squareWindowKeepsAllFourButtons() = stableToolbar(640, 640, 600f, 594f)

    private fun stableToolbar(width: Int, height: Int, x: Float, y: Float) =
        withDesktop(width, height, true) {
            val before = toolbar()
            val center = before.last().center
            assertEquals(x, center.x, 1f)
            assertEquals(y, center.y, 1f)
            for (startOpen in listOf(false, true)) {
                if (startOpen) tap(center)
                assertEquals(startOpen, panelOpen())
                val point = toolbar().last().center
                repeat(2) { index ->
                    tap(point)
                    assertEquals(if (index == 0) !startOpen else startOpen, panelOpen())
                    assertEquals(before, toolbar())
                    assertFalse(keyboardOpen())
                    assertTrue(inputs().isEmpty())
                }
            }
        }

    @Test
    fun foldingAndRotatingWithControlsOpenRepositionsAllFourButtons() = withDesktop(800, 820, true) {
        tap(toolbar().last().center)
        for (size in listOf(640 to 700, 700 to 640, 640 to 640, 360 to 640, 800 to 820)) {
            resize(size)
            assertTrue(panelOpen())
            val buttons = toolbar()
            assertEquals(size.second - 46f, buttons.last().center.y, 1f)
            val point = buttons.last().center
            tap(point)
            assertFalse(panelOpen())
            assertEquals(buttons, toolbar())
            tap(point)
            assertTrue(panelOpen())
            assertEquals(buttons, toolbar())
            assertTrue(inputs().isEmpty())
        }
    }

    @Test
    fun twoTapsOnControlsOnlyOpenAndCloseThePanel() = withDesktop(874, 402, true, 1728, 1117) {
        val reading = YuyuStrings.tf("%@ ms", "24")
        val controls = YuyuStrings.t("Controls (remote desktop)")
        val center = scene.assertButtonOnScreen(controls).boundsInRoot.center
        assertEquals(836f, center.x, 1f)
        assertEquals(104.5f, center.y, 1f)
        val label = scene.assertButtonOnScreen(reading).boundsInRoot
        tap(center)
        assertTrue(panelOpen())
        assertTrue(scene.textNodes().none { (node, text) ->
            text.layoutInput.text.text == reading && node.boundsInRoot.overlaps(label)
        })
        tap(center)
        assertFalse(panelOpen())
        assertFalse(keyboardOpen())
        assertEquals(center, scene.assertButtonOnScreen(controls).boundsInRoot.center)
        assertTrue(inputs().isEmpty())
    }

    @Test
    fun firstFrameWhileControlsAreOpenKeepsTheOriginalTap() {
        // The enabled tablet reserves the left half even before the first frame.
        for (enabled in listOf(true, false)) {
            lateinit var before: List<Rect>
            withDesktop(800, 820, true, shortcuts = enabled, beforeFrame = {
                before = toolbar()
                tap(before.last().center)
                assertTrue(panelOpen())
            }) {
                assertEquals(before, toolbar())
                val point = before.last().center
                assertSameControlsTap(point)
                assertEquals(Offset(if (enabled) 750f else 580f, 774f), point)
            }
        }
    }

    @Test
    fun shortcutSwitchMovesAllFourButtonsInsideControlsOnly() = withDesktop(800, 820, true, shortcuts = false) {
        val original = toolbar()
        val off = Offset(580f, 774f)
        val on = Offset(750f, 774f)
        tap(off)
        toggle("Show shortcuts", true)
        assertTrue(toolbar().zip(original).all { (now, old) -> now != old })
        assertSameControlsTap(on)
        toggle("Show shortcuts", false)
        assertEquals(original, toolbar())
        assertSameControlsTap(off)
    }

    @Test
    fun hidingLatencyKeepsTheOriginalLandscapeTap() = withDesktop(874, 402, true, 1728, 1117) {
        val before = toolbar()
        val point = Offset(836f, 104.5f)
        tap(point)
        toggle("Show latency", false)
        assertEquals(before, toolbar())
        assertSameControlsTap(point)
    }

    @Test
    fun fixedReadingSlotFitsLargeToolbarLabelsOnAShortPhone() {
        val layout = remoteDesktopLayout(RemoteDesktopLayoutInput(
            568f, 320f, Rect(124f, 0f, 444f, 320f), fontScale = 1.3f, showShortcuts = true,
        ))
        LargeTextAndNarrowLayoutTest().withScene(568, 320, 1.3f, content = {
            Box(Modifier.fillMaxSize()) {
                RemoteDesktopToolbar(layout, canControl = true, controlsOpen = false, modifiersArmed = false, onTap = {})
            }
        }) {
            assertButtonOnScreen(if (hasText("All windows")) "All windows" else "All\nwindows")
        }
    }

    @Test
    fun toolbarOnlyMovesOnResizeOrInsetChange() {
        fun window(width: Float, height: Float, reading: Float) = RemoteDesktopLayoutInput(
            width, height, computeLetterboxRect(width, height, 1728, 1117).bounds,
            insetBottom = 14f, latencyHeight = reading, showShortcuts = true,
        )
        val screen = mutableStateOf(window(874f, 402f, 48f))
        val open = mutableStateOf(false)
        lateinit var layout: RemoteDesktopLayout
        LargeTextAndNarrowLayoutTest().withScene(874, 402, 1f, content = {
            layout = remoteDesktopLayout(screen.value, stripAvailable = !open.value)
        }) {
            for ((height, reading) in listOf(402f to 48f, 402f to 88f, 402f to 0f, 320f to 88f)) {
                screen.value = window(874f, height, reading)
                settle()
                val before = layout
                val controls = before.targets.getValue(RemoteDesktopControl.CONTROLS)
                if (height == 320f) assertTrue(checkNotNull(before.latency).left < before.picture.left)
                open.value = true
                settle()
                assertEquals(before.toolbar, layout.toolbar)
                assertTrue(layout.targets.getValue(RemoteDesktopControl.CONTROLS).contains(controls.center))
                assertFalse(layout.targets.getValue(RemoteDesktopControl.KEYBOARD).contains(controls.center))
                assertTrue(layout.latency == null && layout.shortcuts == null)
                open.value = false
                screen.value = window(874f, 402f, 0f)
                settle()
                assertEquals(62f, layout.toolbar.top, 0f)
            }
            screen.value = window(874f, 402f, 48f)
            settle()
            open.value = true
            settle()
            screen.value = window(834f, 402f, 48f)
            settle()
            assertEquals(62f, layout.toolbar.top, 0f)
            assertTrue(layout.latency == null && layout.shortcuts == null)
            screen.value = window(820f, 402f, 0f)
            settle()
            assertEquals(820f, layout.toolbar.right, 0f)
            assertEquals(62f, layout.toolbar.top, 0f)
            screen.value = window(402f, 874f, 0f)
            settle()
            assertFalse(layout.sideways)
            assertEquals(796f, layout.toolbar.top, 0f)
            screen.value = screen.value.copy(insetLeft = 12f, insetRight = 8f, insetBottom = 30f)
            settle()
            assertEquals(Rect(12f, 780f, 394f, 844f), layout.toolbar)
            screen.value = window(874f, 402f, 0f).copy(insetTop = 16f)
            settle()
            assertEquals(78f, layout.toolbar.top, 0f)
            screen.value = screen.value.copy(insetTop = 24f)
            settle()
            assertEquals(86f, layout.toolbar.top, 0f)
        }
    }

    @Test
    fun anUnobstructedReadingStillOpensControls() = withDesktop(402, 874, true, 1920, 1080) {
        val reading = scene.assertButtonOnScreen(YuyuStrings.tf("%@ ms", "24"))
        tap(reading.boundsInRoot.center)
        assertTrue(panelOpen())
        assertTrue(inputs().isEmpty())
    }

    private fun clickPicture(width: Int, height: Int, mouse: Boolean, y: Float) =
        withDesktop(width, height, mouse) { assertPictureTap(Offset(24f, y)) }

    private class Desktop(
        val scene: Scene,
        val root: View,
        val channel: FixtureChannel,
        val resize: (Pair<Int, Int>) -> Unit = {},
    ) {
        fun assertPictureTap(point: Offset) {
            val picture = image().boundsInRoot
            assertTrue("$point outside $picture", picture.contains(point))
            tap(point)
            assertFalse(panelOpen())
            val click = inputs().single { it["kind"]?.jsonPrimitive?.content == "mouseButton" }
            assertEquals("left", click.getValue("button").jsonPrimitive.content)
            assertEquals("click", click.getValue("action").jsonPrimitive.content)
            assertEquals(((point.x - picture.left) / picture.width).toDouble(), click.getValue("x").jsonPrimitive.double, 0.01)
            assertEquals(((point.y - picture.top) / picture.height).toDouble(), click.getValue("y").jsonPrimitive.double, 0.01)
        }

        fun image() = scene.allNodes().single {
            it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Studio") == true
        }
        fun panelOpen() = scene.allNodes().any {
            it.config.getOrNull(SemanticsProperties.PaneTitle) == YuyuStrings.t("Controls (remote desktop)")
        }
        fun toolbar() = listOf("All windows", "Desktop (remote desktop)", "Keyboard", "Controls (remote desktop)").map {
            val label = YuyuStrings.t(it)
            val text = scene.textNodes().values.first { node ->
                val rendered = node.layoutInput.text.text
                rendered.replace('\n', ' ') == label || rendered.replace("\n", "") == label
            }
            scene.assertButtonOnScreen(text.layoutInput.text.text).boundsInRoot
        }
        fun toggle(key: String, on: Boolean) {
            assertTrue(panelOpen())
            scene.scrollToEnd()
            fun row() = scene.assertButtonOnScreen(YuyuStrings.t(key))
            tap(row().boundsInRoot.center)
            assertEquals(if (on) ToggleableState.On else ToggleableState.Off, row().config[SemanticsProperties.ToggleableState])
        }
        fun assertSameControlsTap(point: Offset) {
            val before = toolbar()
            assertTrue(panelOpen())
            assertTrue(before.last().contains(point))
            for (open in listOf(false, true)) {
                tap(point)
                assertEquals(open, panelOpen())
                assertEquals(before, toolbar())
                assertFalse(keyboardOpen())
                assertTrue(inputs().isEmpty())
            }
        }
        fun keyboardOpen() = scene.allNodes().any {
            it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(YuyuStrings.t("Hide keyboard")) == true
        }
        fun inputs() = channel.recorded.filter { it.method == "remoteDesktop.input" }
            .map { it.params.getValue("event").jsonObject }

        // Let Compose hit-test all the overlays above the picture before the gesture detector runs.
        fun tap(point: Offset) {
            val start = SystemClock.uptimeMillis()
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                val finger = MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }
                val at = MotionEvent.PointerCoords().apply { x = point.x; y = point.y; pressure = 1f; size = 1f }
                val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, 1, arrayOf(finger), arrayOf(at),
                    0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
                try { root.dispatchTouchEvent(event) } finally { event.recycle() }
                scene.draw()
            }
            scene.settle()
        }
    }

    private fun withDesktop(
        width: Int,
        height: Int,
        mouse: Boolean,
        videoWidth: Int = 1024,
        videoHeight: Int = 768,
        shortcuts: Boolean = true,
        beforeFrame: (Desktop.() -> Unit)? = null,
        check: Desktop.() -> Unit,
    ) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val tablet = minOf(width, height) >= 600
        RemoteDesktopPrefs(app.context, tablet).apply {
            touchMode = RemoteDesktopTouchMode.DIRECT
            setMouseKeysShown(touchMode, mouse)
            setShortcutsShown(false, shortcuts)
            setShortcutsShown(true, shortcuts)
            showsLatency = true
        }
        val channel = FixtureChannel()
            .respondJson("remoteDesktop.open", """{"viewerId":"screen","mode":"control","codec":"jpeg",
                "width":$videoWidth,"height":$videoHeight,"capabilities":["input.clicks"]}""")
            .respondOk("remoteDesktop.input").respondOk("remoteDesktop.ack").respondOk("remoteDesktop.close")
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null, app = app)
        try {
            lateinit var root: View
            val size = mutableStateOf(width to height)
            // Allow the same live desktop to rotate within a fixed Robolectric window.
            val edge = maxOf(width, height)
            LargeTextAndNarrowLayoutTest().withScene(edge, edge, 1f, content = {
                root = LocalView.current
                val (w, h) = size.value
                val config = Configuration(LocalConfiguration.current).apply {
                    screenWidthDp = w
                    screenHeightDp = h
                    smallestScreenWidthDp = minOf(w, h)
                }
                Box(Modifier.fillMaxSize()) {
                    Box(Modifier.size(w.dp, h.dp)) {
                        CompositionLocalProvider(LocalConfiguration provides config) {
                            RemoteDesktopScreen(app, host, onBack = {})
                        }
                    }
                }
            }) {
                val bytes = ByteArrayOutputStream()
                assertTrue(Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, bytes))
                assertTrue(channel.tryEmitEvent("remoteDesktop.stats", buildJsonObject {
                    put("viewerId", "screen")
                    put("rttMs", 24)
                }))
                val desktop = Desktop(this, root, channel) {
                    size.value = it
                    settle()
                }
                if (beforeFrame != null) {
                    settle()
                    desktop.beforeFrame()
                }
                assertTrue(channel.tryEmitEvent("remoteDesktop.frame", buildJsonObject {
                    put("viewerId", "screen")
                    put("kind", "jpeg")
                    put("seq", 1)
                    put("width", videoWidth)
                    put("height", videoHeight)
                    put("data", Base64.getEncoder().encodeToString(bytes.toByteArray()))
                }))
                settle { channel.recorded.any { it.method == "remoteDesktop.ack" } }
                settle()
                desktop.check()
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
