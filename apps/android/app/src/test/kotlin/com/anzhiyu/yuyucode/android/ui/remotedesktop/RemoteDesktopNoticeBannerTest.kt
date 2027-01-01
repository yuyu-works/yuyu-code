package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.view.ViewGroup
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.files.FileEditorReloadTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest.Scene
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [FileEditorReloadTest.DialogResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopNoticeBannerTest {
    private fun live(code: String?) = RemoteDesktopSessionUiState(
        phase = RemoteDesktopSessionUiState.Phase.Live,
        viewerId = "viewer",
        hasRenderedVideo = true,
        noticeCode = code,
        noticeMessage = code?.let { localizedNoticeMessage(it, "Studio") },
    )

    @Test
    fun onlyTheMissingPermissionNoticeOpensTheWholeText() {
        val session = mutableStateOf(live("permission_lost"))
        var dismissed = 0
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            NoticeBanner(session.value) { dismissed++ }
        }) {
            fun banner() = findTextNode(requireNotNull(session.value.bannerMessage)).first
            for (close in listOf("button", "recovery")) {
                session.value = live("permission_lost")
                settle()
                val row = clickableAncestor(banner())
                assertEquals(Role.Button, row.config[SemanticsProperties.Role])
                assertTrue(row.config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                val dialog = requireNotNull(ShadowDialog.getLatestDialog())
                assertTrue(dialog.isShowing)
                val window = requireNotNull(dialog.window).decorView as ViewGroup
                val card = Scene(window, 411, 891, BroadcastFrameClock())
                card.findTextNode(RemoteDesktopFailure.PermissionsMissing.localizedMessage())
                if (close == "button") {
                    val ok = card.clickableAncestor(card.findTextNode(YuyuStrings.t("OK")).first)
                    assertTrue(ok.config[SemanticsActions.OnClick].action!!.invoke())
                } else {
                    session.value = live(null)
                }
                settle()
                assertFalse(close, dialog.isShowing)
            }
            assertEquals(0, dismissed)

            for (code in listOf("screen_locked", "uipi_blocked", "encoder_fallback")) {
                session.value = live(code)
                settle()
                val text = banner()
                assertTrue(code, runCatching { clickableAncestor(text) }.isFailure)
            }
        }
    }
}
