package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.Manifest
import android.app.Application
import android.os.Bundle
import android.os.Looper
import android.speech.SpeechRecognizer
import android.view.ViewGroup
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.ui.files.FileEditorReloadTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.android.voice.VoiceInput
import com.anzhiyu.yuyucode.android.voice.VoicePhase
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import java.time.Duration
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowSpeechRecognizer

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE,
    shadows = [FileEditorReloadTest.DialogResources::class])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopVoiceFocusTest {
    private class Permission : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry: ActivityResultRegistry get() = this
        private var request: Int? = null

        override fun <I, O> onLaunch(
            requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?,
        ) {
            assertEquals(Manifest.permission.RECORD_AUDIO, input)
            assertNull(request)
            request = requestCode
        }

        fun allow() = assertTrue(dispatchResult(requireNotNull(request), true))
    }

    @Test
    fun microphoneGrantStartsOnceAndPreviewSurvivesAnotherVisiblePause() = runTest {
        val app = RuntimeEnvironment.getApplication()
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        for ((route, end) in listOf(
            RemoteDesktopRouteKind.DIRECT to "stop",
            RemoteDesktopRouteKind.P2P to "screen lock",
            RemoteDesktopRouteKind.RD_RELAY to "view only",
            RemoteDesktopRouteKind.DIRECT to "app lock",
            RemoteDesktopRouteKind.P2P to "disconnect",
        )) {
            shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO)
            val h = createHarness(paused = true)
            val c = h.controller
            val page = RemoteDesktopFocusTest.Page(c)
            val permission = Permission()
            val sessions = requireNotNull(h.transport).openedSessions
            try {
                page.resume()
                runCurrent()
                val stream = sessions.single()
                bringToLive(stream, route)
                renderVideo(stream)
                lateinit var voice: VoiceInput
                lateinit var preview: MutableState<String?>
                var keyboardClosed = false
                var acceptsInput = true
                LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                    CompositionLocalProvider(LocalLifecycleOwner provides page, LocalActivityResultRegistryOwner provides permission) {
                        val session by c.uiState.collectAsState()
                        acceptsInput = c.clipboardAccess.acceptsInput
                        val binding = rememberDesktopVoice(null, true, session.viewerId, session.canControl) {
                            keyboardClosed = true
                        }
                        voice = binding.first
                        preview = binding.second
                    }
                }) {
                    voice.startOrAsk(app)
                    settle()
                    val window = requireNotNull(ShadowDialog.getLatestDialog()?.window).decorView as ViewGroup
                    val dialog = LargeTextAndNarrowLayoutTest.Scene(window, 411, 891, BroadcastFrameClock())
                    val label = dialog.allNodes().single { node ->
                        node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Continue" } == true
                    }
                    assertTrue(dialog.clickableAncestor(label).config[SemanticsActions.OnClick].action!!.invoke())
                    page.pause()
                    settle()
                    assertFalse(acceptsInput)
                    assertTrue(voice.waitingForGrant)
                    assertTrue(c.uiState.value.canControl)
                    c.screenInput.send(RemoteDesktopInputEvent.Text("blocked"))
                    assertFalse(stream.sentMessages.any { it is RemoteDesktopViewerToHostControl.Input })
                    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
                    val grantFirst = route != RemoteDesktopRouteKind.P2P
                    if (grantFirst) permission.allow()
                    assertFalse(voice.active)
                    page.resume()
                    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_200))
                    assertEquals(VoicePhase.RECORDING, voice.controller.phase)
                    assertFalse(voice.waitingForGrant)
                    val mic = requireNotNull(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
                    if (!grantFirst) permission.allow()
                    assertSame(mic, ShadowSpeechRecognizer.getLatestSpeechRecognizer())
                    shadowOf(mic).triggerOnResults(Bundle().apply {
                        putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("keep this"))
                    })
                    settle()
                    assertEquals("keep this", preview.value)
                    page.pause()
                    settle()
                    assertEquals("keep this", preview.value)
                    page.resume()
                    runCurrent()
                    settle()
                    assertEquals("keep this", preview.value)
                    assertFalse(keyboardClosed)
                    assertFalse(stream.isClosed)
                    assertEquals(1, sessions.size)
                    assertFalse(stream.sentMessages.any { it is RemoteDesktopViewerToHostControl.VideoPause })

                    when (end) {
                        "stop" -> page.lifecycle.currentState = Lifecycle.State.CREATED
                        "screen lock" -> page.observer.lock()
                        "app lock" -> {
                            page.appLock.setLockApp(true)
                            page.appLock.setLockDelaySeconds(0)
                            page.appLock.onEnterBackground()
                            page.appLock.onEnterForeground()
                            page.observer.refresh()
                        }
                        "disconnect" -> stream.emit(RemoteDesktopBinaryInbound.Closed("disabled", false, route))
                        "view only" -> stream.emit(RemoteDesktopBinaryInbound.Control(
                            RemoteDesktopHostToViewerControl.ModeChanged(stream.viewerId, RemoteDesktopMode.VIEW, null)))
                    }
                    runCurrent()
                    settle()
                    assertTrue(keyboardClosed)
                    assertNull(preview.value)
                }
            } finally {
                h.tearDown()
            }
        }
    }
}
