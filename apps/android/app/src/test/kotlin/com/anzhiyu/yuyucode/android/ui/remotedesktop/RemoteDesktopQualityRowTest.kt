package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopSessionUiState.Phase
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopQualityRowTest {
    @Test
    fun allFourChoicesDimAndRejectTouchesUntilTheViewerIsLive() {
        val state = mutableStateOf(RemoteDesktopSessionUiState(viewerId = "viewer"))
        val taps = mutableListOf<RemoteDesktopQuality>()
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            DesktopQualityRow(411f, state.value, { taps += it })
        }) {
            fun checkRow(enabled: Boolean) {
                settle()
                val nodes = allNodes()
                val group = nodes.single { it.config.getOrNull(SemanticsProperties.SelectableGroup) != null }
                val dimmed = group.layoutInfo.getModifierInfo().any { it.modifier == Modifier.alpha(0.4f) }
                assertEquals(!enabled, dimmed)
                val cells = nodes.filter { it.config.getOrNull(SemanticsProperties.Role) == Role.RadioButton }
                assertEquals(4, cells.size)
                for (cell in cells) {
                    assertEquals(!enabled, cell.config.getOrNull(SemanticsProperties.Disabled) != null)
                    assertEquals(false, cell.config.getOrNull(SemanticsProperties.Selected))
                    tap(cell)
                    draw()
                }
                settle()
                if (!enabled) assertTrue(taps.isEmpty())
            }
            for (phase in listOf(Phase.Connecting, Phase.ConnectingP2p, Phase.Reconnecting, Phase.Closed("done"))) {
                state.value = state.value.copy(phase = phase)
                checkRow(false)
            }
            // The replacement streams may already be live while the old image is still on screen.
            for (waiting in listOf(true, false)) {
                state.value = state.value.copy(phase = Phase.Live, reconnecting = waiting, hasRenderedVideo = true)
                taps.clear()
                checkRow(true)
                assertEquals(
                    listOf(RemoteDesktopQuality.SMOOTH, RemoteDesktopQuality.AUTO, RemoteDesktopQuality.CRISP, RemoteDesktopQuality.NATIVE),
                    taps,
                )
            }
        }
    }

    private fun tap(cell: SemanticsNode) {
        val root = requireNotNull(cell.root) as View
        val at = cell.boundsInRoot.center
        val now = SystemClock.uptimeMillis()
        val finger = MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }
        val coords = MotionEvent.PointerCoords().apply { x = at.x; y = at.y; pressure = 1f; size = 1f }
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(
                now, now, action, 1, arrayOf(finger), arrayOf(coords), 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                root.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
        }
    }
}
