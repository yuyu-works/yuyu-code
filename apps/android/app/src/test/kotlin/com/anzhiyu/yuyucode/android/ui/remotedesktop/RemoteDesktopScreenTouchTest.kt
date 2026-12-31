package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest.Scene
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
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
    fun anUnobstructedReadingStillOpensControls() = withDesktop(402, 874, true, 1920, 1080) {
        val reading = scene.assertButtonOnScreen(YuyuStrings.tf("%@ ms", "24"))
        tap(reading.boundsInRoot.center)
        assertTrue(panelOpen())
        assertTrue(inputs().isEmpty())
    }

    private fun clickPicture(width: Int, height: Int, mouse: Boolean, y: Float) =
        withDesktop(width, height, mouse) {
            val point = Offset(24f, y)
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

    private class Desktop(val scene: Scene, val root: View, val channel: FixtureChannel) {
        fun image() = scene.allNodes().single {
            it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Studio") == true
        }
        fun panelOpen() = scene.allNodes().any {
            it.config.getOrNull(SemanticsProperties.PaneTitle) == YuyuStrings.t("Controls (remote desktop)")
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
        check: Desktop.() -> Unit,
    ) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val tablet = minOf(width, height) >= 600
        RemoteDesktopPrefs(app.context, tablet).apply {
            touchMode = RemoteDesktopTouchMode.DIRECT
            setMouseKeysShown(touchMode, mouse)
            setShortcutsShown(width > height, true)
            showsLatency = true
        }
        val channel = FixtureChannel()
            .respondJson("remoteDesktop.open", """{"viewerId":"screen","mode":"control","codec":"jpeg",
                "width":$videoWidth,"height":$videoHeight,"capabilities":["input.clicks"]}""")
            .respondOk("remoteDesktop.input").respondOk("remoteDesktop.ack").respondOk("remoteDesktop.close")
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null, app = app)
        try {
            lateinit var root: View
            LargeTextAndNarrowLayoutTest().withScene(width, height, 1f, content = {
                root = LocalView.current
                val config = Configuration(LocalConfiguration.current).apply {
                    screenWidthDp = width
                    screenHeightDp = height
                    smallestScreenWidthDp = minOf(width, height)
                }
                CompositionLocalProvider(LocalConfiguration provides config) {
                    RemoteDesktopScreen(app, host, onBack = {})
                }
            }) {
                val bytes = ByteArrayOutputStream()
                assertTrue(Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, bytes))
                assertTrue(channel.tryEmitEvent("remoteDesktop.stats", buildJsonObject {
                    put("viewerId", "screen")
                    put("rttMs", 24)
                }))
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
                Desktop(this, root, channel).check()
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
