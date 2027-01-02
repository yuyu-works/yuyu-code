package com.anzhiyu.yuyucode.android.ui.home.cards

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w500dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class HomeCardSwipeTest {
    @Test
    fun newRowComposesOnlyOnce() = withSwipeRow(initialWidth = 360.dp) {
        // Measure and settle additional frames; onSizeChanged must not trigger a second composition.
        draw()
        advance(64)
        advance(64)
        assertEquals(1, contentCompositions)
    }

    @Test
    fun archiveDistanceFollowsWidthChanges() = withSwipeRow(initialWidth = 360.dp) {
        // At 360 dp with 12 dp inset and two 72 dp trailing actions, full = 336 * 0.62 = 208.32 px.
        swipeLeft(startX = 320f, distance = 200f, release = true)
        assertEquals(0, archived)
        assertEquals("row-1", opened.value)

        opened.value = null
        repeat(35) { advance(16) }

        // Narrowing to 260 dp lowers full to max(176.4, 236 * 0.62) = 176.4 px.
        setWidth(260.dp)
        swipeLeft(startX = 240f, distance = 200f, release = true)
        assertEquals(1, archived)
        repeat(35) { advance(16) }

        // Widening to 460 dp raises full to 436 * 0.62 = 270.32 px.
        setWidth(460.dp)
        swipeLeft(startX = 440f, distance = 240f, release = true)
        assertEquals(1, archived)
        assertEquals("row-1", opened.value)

        opened.value = null
        repeat(35) { advance(16) }

        swipeLeft(startX = 440f, distance = 300f, release = true)
        assertEquals(2, archived)
    }

    @Test
    fun cancelledGestureNeverArchives() = withSwipeRow(initialWidth = 360.dp) {
        // Drag past full archive distance, verify the release prompt shows, then cancel.
        swipeLeft(startX = 330f, distance = 300f, release = false)
        assertTrue(hasText(YuyuStrings.t("Release to archive")))
        touch(MotionEvent.ACTION_CANCEL, Offset(30f, 36f))
        assertEquals(0, archived)
        assertNull(opened.value)
    }

    @Test
    fun wideningMidSwipeCancelsIt() = withSwipeRow(initialWidth = 360.dp) {
        // 240 px passes full at 360 dp (208.32 px) but not at 460 dp (270.32 px).
        swipeLeft(startX = 320f, distance = 240f, release = false)
        repeat(4) { advance(16) } // The drawn position trails the finger by a frame or two.
        assertTrue(hasText(YuyuStrings.t("Release to archive")))
        setWidth(460.dp)
        assertSwipeCancelled(Offset(80f, 36f))

        assertArchivesOnlyPastFull(startX = 440f, short = 240f, long = 300f)
    }

    @Test
    fun narrowingMidSwipeCancelsIt() = withSwipeRow(initialWidth = 460.dp) {
        swipeLeft(startX = 440f, distance = 300f, release = false)
        repeat(4) { advance(16) } // The drawn position trails the finger by a frame or two.
        assertTrue(hasText(YuyuStrings.t("Release to archive")))
        setWidth(260.dp)
        // The row springs back while the finger is still down.
        repeat(35) { advance(16) }
        assertFalse(hasText(YuyuStrings.t("Release to archive")))
        assertSwipeCancelled(Offset(140f, 36f))

        // Full at 260 dp is 176.4 px.
        assertArchivesOnlyPastFull(startX = 240f, short = 160f, long = 200f)
    }

    private fun Harness.assertSwipeCancelled(finger: Offset) {
        touch(MotionEvent.ACTION_UP, finger)
        assertEquals(0, archived)
        assertNull(opened.value)
        repeat(35) { advance(16) }
        assertFalse(hasText("Delete"))
    }

    private fun Harness.assertArchivesOnlyPastFull(startX: Float, short: Float, long: Float) {
        swipeLeft(startX = startX, distance = short, release = true)
        assertEquals(0, archived)
        assertEquals("row-1", opened.value)
        opened.value = null
        repeat(35) { advance(16) }

        swipeLeft(startX = startX, distance = long, release = true)
        assertEquals(1, archived)
    }

    private class Harness(
        private val root: View,
        val opened: MutableState<String?>,
        private val getArchived: () -> Int,
        private val getCompositions: () -> Int,
        val setWidth: (Dp) -> Unit,
        val draw: () -> Unit,
        val advance: (Long) -> Unit,
    ) {
        val archived: Int get() = getArchived()
        val contentCompositions: Int get() = getCompositions()
        private var down = 0L

        fun touch(type: Int, point: Offset, delay: Long = 16) {
            val now = SystemClock.uptimeMillis()
            if (type == MotionEvent.ACTION_DOWN) down = now
            val finger = MotionEvent.PointerProperties().apply { toolType = MotionEvent.TOOL_TYPE_FINGER; id = 0 }
            val position = MotionEvent.PointerCoords().apply { x = point.x; y = point.y; pressure = 1f; size = 1f }
            val event = MotionEvent.obtain(
                down, now, type, 1, arrayOf(finger), arrayOf(position),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                root.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
            advance(delay)
        }

        fun swipeLeft(startX: Float, distance: Float, release: Boolean) {
            val y = 36f
            touch(MotionEvent.ACTION_DOWN, Offset(startX, y))
            val steps = 12
            for (step in 1..steps) {
                val x = startX - distance * (step.toFloat() / steps)
                touch(MotionEvent.ACTION_MOVE, Offset(x, y))
            }
            if (release) {
                touch(MotionEvent.ACTION_UP, Offset(startX - distance, y))
            }
        }

        fun hasText(expected: String): Boolean {
            fun walk(node: SemanticsNode): Boolean {
                val texts = node.config.getOrNull(SemanticsProperties.Text).orEmpty()
                if (texts.any { it.text == expected }) return true
                return node.children.any(::walk)
            }
            return walk((root as RootForTest).semanticsOwner.unmergedRootSemanticsNode)
        }
    }

    private fun withSwipeRow(initialWidth: Dp, test: Harness.() -> Unit) {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val frames = BroadcastFrameClock()
        val context = Dispatchers.Main.immediate + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            var widthDp by mutableStateOf(initialWidth)
            val opened = mutableStateOf<String?>(null)
            var archived = 0
            var compositions = 0
            val leading = listOf(
                SwipeRowAction(YuyuIcon.Mail, "Unread", Color.Blue) {},
            )
            val delete = SwipeRowAction(YuyuIcon.Trash, "Delete", Color.Red) {}
            val archive = SwipeRowAction(YuyuIcon.Archive, "Archive", Color.Cyan) { archived++ }

            activity.setContent(recomposer) {
                Box(Modifier.width(widthDp)) {
                    HomeCardSwipe(
                        key = "row-1",
                        opened = opened,
                        leading = leading,
                        delete = delete,
                        archive = archive,
                        horizontalInset = 12.dp,
                    ) {
                        compositions++
                        Box(Modifier.fillMaxWidth().height(72.dp))
                    }
                }
            }

            val window = activity.window.decorView as ViewGroup
            val main = shadowOf(Looper.getMainLooper())
            fun advance(millis: Long) {
                main.idleFor(Duration.ofMillis(millis))
                Snapshot.sendApplyNotifications()
                frames.sendFrame(SystemClock.uptimeMillis() * 1_000_000)
                main.idle()
            }
            fun draw() {
                advance(64)
                fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
                window.measure(exact(500), exact(640))
                window.layout(0, 0, 500, 640)
                advance(16)
            }
            draw()
            val root = window.descendants.filterIsInstance<RootForTest>().single() as View
            Harness(
                root = root,
                opened = opened,
                getArchived = { archived },
                getCompositions = { compositions },
                setWidth = { next ->
                    widthDp = next
                    draw()
                },
                draw = ::draw,
                advance = ::advance,
            ).test()
        } finally {
            controller.close()
            recomposer.cancel()
            job.cancel()
        }
    }
}
