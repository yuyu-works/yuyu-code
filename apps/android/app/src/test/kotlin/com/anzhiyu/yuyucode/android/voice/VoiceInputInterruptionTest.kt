package com.anzhiyu.yuyucode.android.voice

import android.Manifest
import android.app.Application
import android.os.Bundle
import android.os.Looper
import android.speech.SpeechRecognizer
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.android.ui.composer.insertVoiceTranscript
import com.anzhiyu.yuyucode.android.ui.composer.programmaticDraftValue
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowSpeechRecognizer

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class VoiceInputInterruptionTest {
    private val chat = mutableStateOf<String?>("first")
    private val online = mutableStateOf(true)
    private val locked = mutableStateOf(false)
    private val drafts = mutableMapOf("first" to "start", "second" to "unrelated")
    private val sends = mutableListOf<String>()
    private lateinit var voice: VoiceInput

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
    }

    private fun withComposer(verify: LargeTextAndNarrowLayoutTest.Scene.() -> Unit) {
        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
            val owner = chat.value
            CompositionLocalProvider(LocalAppLocked provides locked.value) {
                if (owner != null) key(owner) {
                    voice = rememberVoiceInput(null, isSample = true, draftHostOnline = online.value) { words, send ->
                        val field = programmaticDraftValue(drafts.getValue(owner))
                        drafts[owner] = requireNotNull(insertVoiceTranscript(field, words)).text
                        if (send) sends.add(owner)
                    }
                }
            }
        }, verify = verify)
    }

    private fun result(text: String) = Bundle().apply {
        putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(text))
    }

    private fun listen(): ShadowSpeechRecognizer {
        voice.start()
        // The recognizer gets one second to report installed languages on Android 14+.
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_200))
        assertEquals(VoicePhase.RECORDING, voice.controller.phase)
        val recognizer = shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
        recognizer.triggerOnPartialResults(result("one"))
        recognizer.triggerOnPartialResults(result("one two"))
        assertEquals("one two", voice.controller.transcript)
        return recognizer
    }

    @Test
    fun switchingChatsWhileFinishingKeepsOnlyTheOriginalDraftAndDropsSend() = withComposer {
        listen()
        val outgoing = voice
        outgoing.controller.finish(send = true)
        drafts["first"] = "edited"
        chat.value = "second"
        settle()
        assertFalse(outgoing.active)
        assertEquals(mapOf("first" to "edited one two", "second" to "unrelated"), drafts)
        assertEquals(emptyList<String>(), sends)
    }

    @Test
    fun leavingThePageWithoutPausingTheActivityKeepsSpeech() = withComposer {
        listen()
        chat.value = null
        settle()
        assertEquals("start one two", drafts["first"])
        assertEquals(emptyList<String>(), sends)
    }

    @Test
    fun disconnectWhileWaitingForSendThenReconnectKeepsSpeechOnce() = withComposer {
        listen()
        voice.controller.finish(send = true)
        online.value = false
        settle()
        assertFalse(voice.active)
        assertEquals("start one two", drafts["first"])
        online.value = true
        settle()
        chat.value = null
        settle()
        assertEquals("start one two", drafts["first"])
        assertEquals(emptyList<String>(), sends)
    }

    @Test
    fun lockingTheAppKeepsSpeechWithoutSending() = withComposer {
        listen()
        locked.value = true
        settle()
        assertFalse(voice.active)
        assertEquals("start one two", drafts["first"])
        assertEquals(emptyList<String>(), sends)
    }

    @Test
    fun cancellationDiscardsSpeechAndCompletionInsertsOnlyTheFinalResult() = withComposer {
        listen()
        voice.cancel()
        assertEquals("start", drafts["first"])
        val recognizer = listen()
        voice.controller.finish(send = true)
        recognizer.triggerOnResults(result("  One, two!  "))
        chat.value = null
        settle()
        assertEquals("start One, two!", drafts["first"])
        assertEquals(listOf("first"), sends)
    }

    @Test
    fun audioInterruptionBeforePageExitClearsPendingSend() = withComposer {
        listen()
        voice.controller.finish(send = true)
        voice.interrupt()
        assertEquals("start one two", drafts["first"])
        chat.value = null
        settle()
        assertEquals("start one two", drafts["first"])
        assertEquals(emptyList<String>(), sends)
    }

    @Test
    fun recognitionFailureThenPageExitKeepsTheLastPartialExactlyOnce() = withComposer {
        val recognizer = listen()
        voice.controller.finish(send = true)
        recognizer.triggerOnError(SpeechRecognizer.ERROR_NETWORK_TIMEOUT)
        chat.value = null
        settle()
        assertEquals("start one two", drafts["first"])
        assertEquals(emptyList<String>(), sends)
    }
}
