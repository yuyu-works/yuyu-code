package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w402dp-h874dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopShortcutMakerTest {
    @Test
    fun recordingTheSameKeyAgainKeepsOnlyManualShift() {
        val draft = mutableStateOf(ShortcutDraft())
        val sent = mutableListOf<RemoteShortcutKey>()
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
            ShortcutMaker(draft.value, mac = true, onChange = { draft.value = it }, onSend = {
                sent += it.resolve(mac = true)
            })
        }) {
            fun click(label: String) {
                assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
            }
            fun record(text: String) {
                // The key recorder precedes the optional name field.
                val field = allNodes().first { it.config.getOrNull(SemanticsActions.SetText) != null }
                assertTrue(field.config[SemanticsActions.SetText].action!!.invoke(AnnotatedString(text)))
                settle()
            }
            for ((shifted, plain, code) in listOf(Triple("?", "/", "Slash"), Triple("+", "=", "Equal"))) {
                for (manual in listOf(false, true)) {
                    draft.value = ShortcutDraft()
                    settle()
                    if (manual) click(YuyuStrings.t("Shift"))
                    record(shifted)
                    assertEquals(RemoteShortcutKey(code, listOf(SHIFT)), draft.value.item()?.resolve(true))
                    record(plain)
                    click(YuyuStrings.t("Try on the computer"))
                    val expected = RemoteShortcutKey(code, if (manual) listOf(SHIFT) else emptyList())
                    assertEquals(expected, sent.single())
                    assertEquals(expected, draft.value.item()?.resolve(true))
                    sent.clear()
                }
            }
        }
    }
}
