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
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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

    @Test
    fun aLongPermissionReasonGrowsTheCardOrScrollsWithItsButtonsInView() {
        val denied = RemoteDesktopFailure.PermissionsMissing
        val waiting = RemoteDesktopSessionUiState(
            phase = RemoteDesktopSessionUiState.Phase.Live,
            viewerId = "viewer",
            permissionLost = true,
        )
        for (locale in listOf("en", "zh-CN")) for (height in listOf(540, 240)) for (ended in listOf(false, true)) {
            LargeTextAndNarrowLayoutTest().withScene(360, height, 1.3f, locale = locale, content = {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (ended) {
                        SessionEndedCard(
                            isClosed = false,
                            headline = YuyuStrings.t("Couldn't connect to remote desktop"),
                            detail = denied.localizedMessage(),
                            onClose = {},
                            onReconnect = {},
                            switchFailure = {},
                        )
                    } else {
                        ConnectingOverlayCard(text = denied.localizedMessage(), showProgress = false) {
                            DesktopPictureActions(waiting, onWake = null, onReconnect = {})
                        }
                    }
                }
            }) {
                val buttons = if (ended) listOf("Close", "Reconnect") else listOf("Retry")
                fun assertButtons() = buttons.forEach { assertButtonOnScreen(YuyuStrings.t(it)) }
                assertButtons()
                if (height == 540) {
                    assertTextUnclipped(denied.localizedMessage())
                } else if (locale == "en") {
                    assertNotNull(scroller())
                    scrollToEnd()
                    assertButtons()
                }
            }
        }
    }
}
