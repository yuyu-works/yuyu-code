package com.anzhiyu.yuyucode.android.voice

import android.Manifest
import android.app.Application
import android.content.res.Resources
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import com.anzhiyu.yuyucode.android.app.AppLockGate
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.testing.ActivityFrames
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.main.TabletKeyboardShortcutHandlers
import com.anzhiyu.yuyucode.android.ui.main.dispatchTabletShortcut
import com.anzhiyu.yuyucode.android.ui.main.matchTabletKeyStroke
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowSpeechRecognizer

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w1024dp-h768dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [TabletVoicePlaybackTest.SheetResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(ExperimentalMaterial3Api::class)
class TabletVoicePlaybackTest {
    // The real sheet reads these accessibility labels even without a packaged resource table.
    @Implements(Resources::class)
    class SheetResources {
        @RealObject lateinit var resources: Resources

        @Implementation
        protected fun getString(id: Int): String = when (id) {
            androidx.compose.ui.R.string.close_sheet -> "Close sheet"
            androidx.compose.material3.R.string.m3c_bottom_sheet_pane_title -> "Bottom sheet"
            androidx.compose.material3.R.string.m3c_bottom_sheet_collapse_description -> "Collapse"
            androidx.compose.material3.R.string.m3c_bottom_sheet_dismiss_description -> "Dismiss"
            androidx.compose.material3.R.string.m3c_bottom_sheet_expand_description -> "Expand"
            else -> resources.getText(id).toString()
        }
    }

    @Test
    fun newSessionShortcutWaitsForPlaybackAndClosingTheSheetReleasesIt() {
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val activity = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        val lock = AppLockController(activity.get())
        val quiet = CompletableDeferred<Unit>()
        val changes = mutableListOf<Boolean>()
        val shown = mutableStateOf(false)
        lateinit var voice: VoiceInput
        try {
            val frames = ActivityFrames(activity.get()) {
                AppLockGate(lock, activity.get()) {
                    val desktop = checkNotNull(LocalDesktopPlayback.current)
                    DisposableEffect(desktop) {
                        val remove = desktop.register({ changes.add(it) }, { quiet.await() })
                        onDispose { remove() }
                    }
                    if (shown.value) {
                        ModalBottomSheet(onDismissRequest = { shown.value = false }) {
                            // Same draft path as NewSessionScreen, without a page-specific gate.
                            voice = rememberVoiceInput(null, isSample = false, draftHostOnline = true) { _, _ -> }
                            Spacer(Modifier.height(240.dp))
                        }
                    }
                }
            }
            frames.advance(16)
            val action = checkNotNull(matchTabletKeyStroke(Key.N, isCtrl = true, isShift = false, isAlt = false))
            assertTrue(dispatchTabletShortcut(action, TabletKeyboardShortcutHandlers(newSession = { shown.value = true })))
            assertTrue(shown.value)
            frames.advance(1_000)
            voice.start(systemOnce = true)
            frames.advance(1_500)
            assertEquals(listOf(true), changes)
            assertEquals(VoicePhase.PREPARING, voice.controller.phase)
            quiet.complete(Unit)
            frames.advance(1_500)
            assertEquals(VoicePhase.RECORDING, voice.controller.phase)
            shown.value = false
            frames.advance(1_000)
            assertEquals(listOf(true, false), changes)
            assertEquals(VoicePhase.IDLE, voice.controller.phase)
        } finally {
            activity.close()
        }
    }
}
