package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest.Scene
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_LITERAL_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutEntry
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlinx.serialization.json.JsonPrimitive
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
    @Test fun compactPhone() = clickPicture(320, 568, true)
    @Test fun splitScreen() = clickPicture(360, 400, false)
    @Test fun tabletWindow() = clickPicture(800, 820, true)

    @Test
    fun emptyHandRendersNoStripAndKeepsLatencyTappableAcrossRotation() =
        withDesktop(640, 360, true, 1920, 1080) {
            val copyDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Copy"))
            assertTrue(scene.allNodes().none {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(copyDesc) == true
            })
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
    fun jpegHandShortcutsWorkWithoutASurfaceForNamedAndUnnamedItems() {
        val unnamed = RemoteShortcutEntry.Custom(
            id = "u-00000001",
            name = null,
            key = RemoteShortcutKey("KeyK", listOf(RemoteDesktopModifier.CTRL, RemoteDesktopModifier.SHIFT)),
            hand = true,
        )
        val entries = listOf(RemoteShortcutEntry.Preset("copy", hand = true), unnamed)
        withDesktop(360, 640, true, handShortcuts = entries) {
            val copyDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Copy"))
            val copyButton = scene.allNodes().single {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(copyDesc) == true
            }
            tap(copyButton.boundsInRoot.center)
            val copyKey = checkNotNull(RemoteShortcut.presetKey("copy", mac = false))
            assertEquals(copyKey.events().map { it.toJson() }, inputs())

            val symbolDesc = YuyuStrings.tf("Shortcut, %@", "Ctrl+Shift+K")
            val customButton = scene.allNodes().single {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(symbolDesc) == true
            }
            tap(customButton.boundsInRoot.center)
            assertEquals(
                (copyKey.events() + unnamed.key.events()).map { it.toJson() },
                inputs(),
            )
        }
    }

    @Test
    fun controlsPanelShowsShortcutsSectionAndManageOpensManagerSheet() {
        val entries = listOf(RemoteShortcutEntry.Preset("save", hand = true))
        withDesktop(393, 852, true, handShortcuts = entries) {
            tap(toolbar().last().center)
            assertTrue(panelOpen())
            // Panel shows fixed 4 + hand item and Manage for the computer owner.
            val copyDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Copy"))
            val saveDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Save"))
            assertTrue(scene.allNodes().any {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(copyDesc) == true
            })
            assertTrue(scene.allNodes().any {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(saveDesc) == true
            })
            val manage = scene.assertButtonOnScreen(YuyuStrings.t("Manage"))
            assertTrue(manage.config.getOrNull(SemanticsActions.OnClick) != null)
            assertTrue(manage.config.getOrNull(SemanticsProperties.Disabled) == null)
        }
    }

    @Test
    fun losingAndRegainingControlDoesNotReopenShortcutsSheet() {
        val sheetMarker = "Shortcut manager sheet open"
        withDesktop(
            393, 852, mouse = true,
            handShortcuts = listOf(RemoteShortcutEntry.Preset("save", hand = true)),
            shortcutSheet = { _, _, _ -> Text(sheetMarker) },
        ) {
            tap(toolbar().last().center)
            assertTrue(panelOpen())
            val readsBeforeManage = channel.recorded.count { it.method == "settings.get" }
            val manage = scene.assertButtonOnScreen(YuyuStrings.t("Manage"))
            tap(manage.boundsInRoot.center)
            scene.settle {
                scene.hasText(sheetMarker) &&
                    channel.recorded.count { it.method == "settings.get" } == readsBeforeManage + 1
            }
            assertTrue(scene.hasText(sheetMarker))

            // Another device takes over -> control lost -> sheet closes cleanly.
            assertTrue(channel.tryEmitEvent("remoteDesktop.modeChanged", buildJsonObject {
                put("viewerId", "screen")
                put("mode", "view")
                put("activeController", buildJsonObject {
                    put("viewerId", "other")
                    put("deviceId", "ipad")
                    put("deviceName", "iPad")
                })
            }))
            scene.settle { !scene.hasText(sheetMarker) }
            assertFalse(scene.hasText(sheetMarker))

            // Regaining control must not pop the shortcuts sheet back open on its own.
            assertTrue(channel.tryEmitEvent("remoteDesktop.modeChanged", buildJsonObject {
                put("viewerId", "screen")
                put("mode", "control")
            }))
            scene.settle()
            assertFalse(scene.hasText(sheetMarker))

            // Opening Controls -> Manage again re-opens the sheet and triggers a fresh settings read.
            tap(toolbar().last().center)
            assertTrue(panelOpen())
            val readsBeforeReopen = channel.recorded.count { it.method == "settings.get" }
            val manageAgain = scene.assertButtonOnScreen(YuyuStrings.t("Manage"))
            tap(manageAgain.boundsInRoot.center)
            scene.settle {
                scene.hasText(sheetMarker) &&
                    channel.recorded.count { it.method == "settings.get" } == readsBeforeReopen + 1
            }
            assertTrue(scene.hasText(sheetMarker))
        }
    }

    @Test
    fun controlsPanelShortcutsDisableWhileWaitingForPictureOrLocked() {
        val copyDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Copy"))
        fun Desktop.copyPanelButton() = scene.allNodes().single {
            it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(copyDesc) == true
        }
        val jpegBase64 = ByteArrayOutputStream().let { bytes ->
            assertTrue(Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, bytes))
            Base64.getEncoder().encodeToString(bytes.toByteArray())
        }

        withDesktop(
            393, 852, mouse = true,
            handShortcuts = listOf(RemoteShortcutEntry.Preset("save", hand = true)),
            beforeFrame = {
                // Waiting for the first picture disables panel shortcuts.
                tap(toolbar().last().center)
                assertTrue(panelOpen())
                val waiting = copyPanelButton()
                assertTrue(waiting.config.getOrNull(SemanticsProperties.Disabled) != null)
                assertEquals(YuyuStrings.t("Unavailable"), waiting.config.getOrNull(SemanticsProperties.StateDescription))
                tap(waiting.boundsInRoot.center)
                assertTrue(inputs().isEmpty())
            },
        ) {
            // Once the first frame arrives, panel shortcuts become enabled.
            assertTrue(copyPanelButton().config.getOrNull(SemanticsProperties.Disabled) == null)

            // Host locks screen and sends a fresh lock-screen frame: state.canControl stays true
            // (Voice input remains enabled), while session.allowsShortcuts becomes false so panel
            // shortcuts must dim and disable together with the hand strip.
            val acksBeforeLock = channel.recorded.count { it.method == "remoteDesktop.ack" }
            assertTrue(channel.tryEmitEvent("remoteDesktop.notice", buildJsonObject {
                put("viewerId", "screen")
                put("code", "screen_locked")
                put("afterSeq", 1)
            }))
            assertTrue(channel.tryEmitEvent("remoteDesktop.frame", buildJsonObject {
                put("viewerId", "screen")
                put("kind", "jpeg")
                put("seq", 2)
                put("width", 1024)
                put("height", 768)
                put("data", jpegBase64)
            }))
            scene.settle { channel.recorded.count { it.method == "remoteDesktop.ack" } > acksBeforeLock }
            scene.settle()
            val voiceLabel = YuyuStrings.t("Voice input")
            val voiceText = scene.textNodes().entries.first { (_, layout) ->
                val rendered = layout.layoutInput.text.text
                rendered.replace('\n', ' ') == voiceLabel || rendered.replace("\n", "") == voiceLabel
            }.key
            val voiceTile = scene.clickableAncestor(voiceText)
            assertTrue(voiceTile.config.getOrNull(SemanticsProperties.Disabled) == null)
            val locked = copyPanelButton()
            assertTrue(locked.config.getOrNull(SemanticsProperties.Disabled) != null)
            assertEquals(YuyuStrings.t("Unavailable"), locked.config.getOrNull(SemanticsProperties.StateDescription))
            tap(locked.boundsInRoot.center)
            assertTrue(inputs().isEmpty())

            // Unlocking re-enables panel shortcuts and sends the combination.
            assertTrue(channel.tryEmitEvent("remoteDesktop.notice", buildJsonObject {
                put("viewerId", "screen")
                put("code", "screen_unlocked")
            }))
            scene.settle { copyPanelButton().config.getOrNull(SemanticsProperties.Disabled) == null }
            tap(copyPanelButton().boundsInRoot.center)
            val copyKey = checkNotNull(RemoteShortcut.presetKey("copy", mac = false))
            assertEquals(copyKey.events().map { it.toJson() }, inputs())
        }
    }

    @Test
    fun macCtrlShortcutsDisableWithoutLiteralAndSendLiteralWhenSupported() {
        val entries = listOf(
            RemoteShortcutEntry.Preset("copy", hand = true),
            RemoteShortcutEntry.Preset("allWindows", hand = true),
        )
        val missionDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Mission Control"))
        val copyDesc = YuyuStrings.tf("Shortcut, %@", YuyuStrings.t("Copy"))

        // Without input.literal: Mission Control (Ctrl+Up) is disabled in both strip and Controls panel;
        // Copy (Cmd+C) and the bottom toolbar's All windows button send without literal.
        withDesktop(
            393, 852, mouse = false, mac = true,
            capabilities = listOf("input.clicks"),
            handShortcuts = entries,
        ) {
            val disabledStrip = scene.allNodes().single {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(missionDesc) == true
            }
            assertTrue(disabledStrip.config.getOrNull(SemanticsProperties.Disabled) != null)
            assertEquals(YuyuStrings.t("Unavailable"), disabledStrip.config.getOrNull(SemanticsProperties.StateDescription))
            tap(disabledStrip.boundsInRoot.center)
            assertTrue(inputs().isEmpty())

            // Controls panel also disables Mission Control.
            tap(toolbar().last().center)
            assertTrue(panelOpen())
            scene.allNodes().firstOrNull {
                it.config.getOrNull(SemanticsProperties.HorizontalScrollAxisRange) != null &&
                    it.config.getOrNull(SemanticsActions.ScrollBy) != null &&
                    it.children.any { child ->
                        child.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(missionDesc) == true
                    }
            }?.config?.getOrNull(SemanticsActions.ScrollBy)?.action?.invoke(500f, 0f)
            scene.settle()
            val disabledPanel = scene.allNodes().single {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(missionDesc) == true
            }
            assertTrue(disabledPanel.config.getOrNull(SemanticsProperties.Disabled) != null)
            assertEquals(YuyuStrings.t("Unavailable"), disabledPanel.config.getOrNull(SemanticsProperties.StateDescription))
            tap(disabledPanel.boundsInRoot.center)
            assertTrue(inputs().isEmpty())
            tap(toolbar().last().center)
            assertFalse(panelOpen())

            // Bottom toolbar All windows stays tappable and sends without literal.
            tap(toolbar().first().center)
            val toolbarEvent = inputs().single()
            assertEquals("ArrowUp", toolbarEvent.getValue("code").jsonPrimitive.content)
            assertFalse("literal" in toolbarEvent)

            // Non-Ctrl Mac shortcut (Copy) stays enabled and sends without literal.
            val copyButton = scene.allNodes().single {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(copyDesc) == true
            }
            tap(copyButton.boundsInRoot.center)
            val copyEvents = inputs().drop(1)
            assertEquals(4, copyEvents.size)
            assertTrue(copyEvents.all { "literal" !in it })
        }

        // With input.literal: Mission Control is enabled and tags every DOWN/UP edge with literal=true.
        withDesktop(
            393, 852, mouse = false, mac = true,
            capabilities = listOf("input.clicks", REMOTE_DESKTOP_LITERAL_CAPABILITY),
            handShortcuts = entries,
        ) {
            val enabledStrip = scene.allNodes().single {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(missionDesc) == true
            }
            assertTrue(enabledStrip.config.getOrNull(SemanticsProperties.Disabled) == null)
            tap(enabledStrip.boundsInRoot.center)
            val expected = checkNotNull(RemoteShortcut.presetKey("allWindows", mac = true))
                .events(literal = true).map { it.toJson() }
            assertEquals(expected, inputs())
            assertTrue(inputs().all { it["literal"] == JsonPrimitive(true) })
        }
    }

    @Test
    fun portraitTabletKeepsAllFourButtons() = stableToolbar(800, 820, 580f)

    @Test
    fun unfoldedWindowKeepsAllFourButtons() = stableToolbar(640, 700, 500f)

    @Test
    fun squareWindowKeepsAllFourButtons() = stableToolbar(640, 640, 500f)

    private fun stableToolbar(width: Int, height: Int, x: Float) {
        val hand = listOf(RemoteShortcutEntry.Preset("copy", hand = true))
        for (entries in listOf(emptyList(), hand)) {
            withDesktop(width, height, true, handShortcuts = entries) {
                val before = toolbar()
                val center = before.last().center
                assertEquals(x, center.x, 1f)
                assertEquals(expectedToolbarY(), center.y, 1f)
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
        }
    }

    @Test
    fun foldingAndRotatingWithControlsOpenRepositionsAllFourButtons() = withDesktop(800, 820, true) {
        tap(toolbar().last().center)
        for (size in listOf(640 to 700, 700 to 640, 640 to 640, 360 to 640, 800 to 820)) {
            resize(size)
            assertTrue(panelOpen())
            val buttons = toolbar()
            assertEquals(expectedToolbarY(), buttons.last().center.y, 1f)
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
        assertEquals(50.25f, center.y, 1f)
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
        lateinit var before: List<Rect>
        withDesktop(800, 820, true, beforeFrame = {
            before = toolbar()
            tap(before.last().center)
            assertTrue(panelOpen())
        }) {
            assertEquals(before, toolbar())
            val point = before.last().center
            assertSameControlsTap(point)
            assertEquals(Offset(580f, expectedToolbarY()), point)
        }
    }

    @Test
    fun anUnobstructedReadingStillOpensControls() = withDesktop(402, 874, true, 1920, 1080) {
        val reading = scene.assertButtonOnScreen(YuyuStrings.tf("%@ ms", "24"))
        tap(reading.boundsInRoot.center)
        assertTrue(panelOpen())
        assertTrue(inputs().isEmpty())
    }

    private fun clickPicture(width: Int, height: Int, mouse: Boolean) =
        withDesktop(width, height, mouse) { assertPictureTap(image().boundsInRoot.center) }

    private class Desktop(
        val scene: Scene,
        val root: View,
        val channel: FixtureChannel,
        private val readActualHeight: () -> Float,
        private val readBottomInset: () -> Float,
        val resize: (Pair<Int, Int>) -> Unit = {},
    ) {
        val actualHeight: Float get() = readActualHeight()
        val bottomInset: Float get() = readBottomInset()
        fun expectedToolbarY(): Float = actualHeight - bottomInset - RemoteDesktopMetrics.TOOLBAR_HEIGHT / 2f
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
        fun assertSameControlsTap(point: Offset) {
            val before = toolbar()
            repeat(2) { index ->
                tap(point)
                assertEquals(index == 1, panelOpen())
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
        mac: Boolean = false,
        capabilities: List<String> = listOf("input.clicks"),
        handShortcuts: List<RemoteShortcutEntry> = emptyList(),
        beforeFrame: (Desktop.() -> Unit)? = null,
        shortcutSheet: (@Composable (Boolean, DesktopShortcutList, () -> Unit) -> Unit)? = null,
        check: Desktop.() -> Unit,
    ) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val tablet = minOf(width, height) >= 600
        RemoteDesktopPrefs(app.context, tablet).apply {
            touchMode = RemoteDesktopTouchMode.DIRECT
            setMouseKeysShown(touchMode, mouse)
            showsLatency = true
        }
        val encoded = RemoteShortcut.encode(handShortcuts).toString()
        val capsJson = capabilities.joinToString(",") { "\"$it\"" }
        val channel = FixtureChannel()
            .respondJson("settings.get", """{"remoteDesktop":{"enabled":true,"shortcuts":{"mac":$encoded,"windows":$encoded}}}""")
            .respondJson("remoteDesktop.open", """{"viewerId":"screen","mode":"control","codec":"jpeg",
                "width":$videoWidth,"height":$videoHeight,"capabilities":[$capsJson]}""")
            .respondOk("remoteDesktop.input").respondOk("remoteDesktop.ack").respondOk("remoteDesktop.close")
        val host = HostModel(
            KnownHost(
                name = "Studio",
                publicKey = ByteArray(32) { 1 },
                platform = if (mac) "darwin" else "win32",
            ),
            channel,
            deviceCache = null,
            app = app,
        )
        try {
            lateinit var root: View
            var actualHeight = 0f
            var bottomInset = 0f
            val size = mutableStateOf(width to height)
            // Allow the same live desktop to rotate within a fixed Robolectric window.
            val edge = maxOf(width, height)
            LargeTextAndNarrowLayoutTest().withScene(edge, edge, 1f, windowFocused = true, content = {
                root = LocalView.current
                val (w, h) = size.value
                val config = Configuration(LocalConfiguration.current).apply {
                    screenWidthDp = w
                    screenHeightDp = h
                    smallestScreenWidthDp = minOf(w, h)
                }
                Box(Modifier.fillMaxSize()) {
                    BoxWithConstraints(Modifier.size(w.dp, h.dp)) {
                        actualHeight = maxHeight.value
                        CompositionLocalProvider(LocalConfiguration provides config) {
                            bottomInset = rememberClosedBottomSafeClearanceDp().value
                            if (shortcutSheet != null) {
                                RemoteDesktopScreen(app, host, onBack = {}, shortcutSheet = shortcutSheet)
                            } else {
                                RemoteDesktopScreen(app, host, onBack = {})
                            }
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
                val desktop = Desktop(this, root, channel, { actualHeight }, { bottomInset }) {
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
                if (handShortcuts.isNotEmpty()) {
                    settle { channel.recorded.any { it.method == "settings.get" } }
                }
                settle()
                desktop.check()
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
