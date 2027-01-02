package com.anzhiyu.yuyucode.android.voice

import android.Manifest
import android.app.Application
import android.os.Bundle
import android.os.Looper
import android.speech.SpeechRecognizer
import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSpeechRecognizer

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceInputControllerTest {
    @Test
    fun microphoneWaitsForDesktopPlaybackAndCancellationReleasesIt() = runTest {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        try {
            val quiet = CompletableDeferred<Unit>()
            val changes = mutableListOf<Boolean>()
            val gate = VoicePlaybackGate({ changes.add(it) }, { quiet.await() })
            val voice = VoiceInputController(app, backgroundScope, null, gate) { _, _ -> }
            voice.start("en", false)
            advanceTimeBy(1500)
            assertEquals(VoicePhase.PREPARING, voice.phase)
            assertEquals(listOf(true), changes)
            quiet.complete(Unit)
            advanceTimeBy(1001)
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(VoicePhase.RECORDING, voice.phase)
            voice.cancel()
            assertEquals(listOf(true, false), changes)
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test
    fun endingTheOwnerKeepsOnlyTheDisplayedWordsOnceAndNeverSends() = interrupted(resultInFlight = false)

    @Test
    fun aLateFinalResultCannotReplaceTheDisplayedWordsOrSend() = interrupted(resultInFlight = true)

    private fun interrupted(resultInFlight: Boolean) = runTest {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        try {
            val account = YuyuAccount(
                AccountService(baseUrl = "https://account.invalid", fetcher = { error("Unexpected HTTP") }),
                AccountStore(MemorySecretStore()), AccountClientInfo("Phone", "Android", "arm64", "1"),
            )
            val kept = mutableListOf<Pair<String, Boolean>>()
            val voice = VoiceInputController(app, backgroundScope, account.voiceSessions.value) { text, send ->
                kept += text to send
            }
            fun result(text: String) = Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(text))
            }
            for (cancel in listOf(true, false)) {
                voice.start("en", false)
                // The synthetic service never answers the installed-language check.
                advanceTimeBy(1_001L)
                shadowOf(Looper.getMainLooper()).idle()
                assertEquals(VoicePhase.RECORDING, voice.phase)
                val service = shadowOf(requireNotNull(ShadowSpeechRecognizer.getLatestSpeechRecognizer()))
                val partial = if (cancel) "discard" else "keep"
                service.triggerOnPartialResults(result(partial))
                assertEquals(partial, voice.transcript)
                if (cancel) {
                    voice.cancel()
                } else {
                    voice.finish(send = true)
                    account.endVoice()
                    if (resultInFlight) service.triggerOnResults(result("late"))
                }
                runCurrent()
                assertEquals(VoicePhase.IDLE, voice.phase)
                assertEquals("", voice.transcript)
                voice.interrupt()
            }
            assertEquals(listOf("keep" to false), kept)
        } finally {
            Dispatchers.resetMain()
        }
    }
}
