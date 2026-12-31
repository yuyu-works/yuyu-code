package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopPictureActionsTest {
    @Test
    fun wakeOnlyDimsWhileItCoolsDownAndNeitherButtonMoves() {
        val asleep = RemoteDesktopSessionUiState(
            phase = RemoteDesktopSessionUiState.Phase.Live,
            viewerId = "viewer",
            hostWait = RemoteDesktopHostWait(display = "display_asleep"),
        )
        val state = mutableStateOf(asleep)
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                val wake: (() -> Unit)? = if (state.value.offersWake(false)) ({}) else null
                DesktopPictureActions(state.value, wake) {}
            }
        }) {
            fun button(label: String, enabled: Boolean): Rect {
                val node = clickableAncestor(findTextNode(label).first)
                assertEquals(label, enabled, node.config.getOrNull(SemanticsProperties.Disabled) == null)
                return node.boundsInRoot
            }
            fun show(wake: DisplayWake) {
                state.value = asleep.copy(wake = wake)
                settle()
            }
            val alone = button("Wake", enabled = true)
            show(DisplayWake.REQUESTED)
            assertEquals(alone, button("Wake", enabled = false))
            assertEquals(false, hasText("Retry"))

            show(DisplayWake.TIMED_OUT)
            val wake = button("Wake", enabled = true)
            val retry = button("Retry", enabled = true)
            show(DisplayWake.REQUESTED_AGAIN)
            assertEquals(wake, button("Wake", enabled = false))
            assertEquals(retry, button("Retry", enabled = true))
        }
    }
}
