package com.anzhiyu.yuyucode.android.voice

import android.Manifest
import android.app.Application
import android.os.Looper
import androidx.activity.compose.setContent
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
import org.robolectric.shadows.ShadowSpeechRecognizer
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w1024dp-h768dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(ExperimentalMaterial3Api::class)
class TabletVoicePlaybackTest {
    @Test
    fun newSessionShortcutWaitsForPlaybackAndClosingTheSheetReleasesIt() {
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val activity = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        val lock = AppLockController(activity.get())
        val main = shadowOf(Looper.getMainLooper())
        val quiet = CompletableDeferred<Unit>()
        val changes = mutableListOf<Boolean>()
        val shown = mutableStateOf(false)
        lateinit var voice: VoiceInput
        try {
            activity.get().setContent {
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
            main.idle()
            val action = checkNotNull(matchTabletKeyStroke(Key.N, isCtrl = true, isShift = false, isAlt = false))
            assertTrue(dispatchTabletShortcut(action, TabletKeyboardShortcutHandlers(newSession = { shown.value = true })))
            main.idleFor(1, TimeUnit.SECONDS)
            voice.start(systemOnce = true)
            main.idleFor(1500, TimeUnit.MILLISECONDS)
            assertEquals(listOf(true), changes)
            assertEquals(VoicePhase.PREPARING, voice.controller.phase)
            quiet.complete(Unit)
            main.idleFor(1500, TimeUnit.MILLISECONDS)
            assertEquals(VoicePhase.RECORDING, voice.controller.phase)
            shown.value = false
            main.idleFor(1, TimeUnit.SECONDS)
            assertEquals(listOf(true, false), changes)
            assertEquals(VoicePhase.IDLE, voice.controller.phase)
        } finally {
            activity.close()
        }
    }
}
