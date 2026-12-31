package com.anzhiyu.yuyucode.android.voice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.voice.VolcengineAsrClient
import com.anzhiyu.yuyucode.kit.voice.VolcengineAsrException
import com.anzhiyu.yuyucode.kit.voice.VolcengineCredentials
import com.anzhiyu.yuyucode.kit.voice.VolcengineErrorKind
import com.anzhiyu.yuyucode.kit.voice.VolcenginePolishOptions
import java.util.Locale
import kotlin.math.log10
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.DisposableHandle
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

enum class VoicePhase { IDLE, PREPARING, CONSENT, RECORDING, FINALIZING, ERROR }
enum class VoiceBackend { DEVICE, SYSTEM, VOLCENGINE }
enum class VoiceIssue { PERMISSION, UNAVAILABLE, AUDIO, NO_SPEECH, CREDENTIALS, QUOTA, NETWORK, SERVER, CLOUD_BLOCKED }

class VoicePlaybackGate(val speaking: (Boolean) -> Unit, val awaitQuiet: suspend () -> Unit)

/** Each recording owns its listeners. A late result cannot complete a subsequent recording. */
class VoiceInputController(
    context: Context,
    private val scope: CoroutineScope,
    private val account: YuyuAccount.Session?,
    private val playback: VoicePlaybackGate? = null,
    private val onResult: (String, Boolean) -> Unit,
) {
    var phase by mutableStateOf(VoicePhase.IDLE)
        private set
    var backend by mutableStateOf(VoiceBackend.DEVICE)
        private set
    var issue by mutableStateOf<VoiceIssue?>(null)
        private set
    var transcript by mutableStateOf("")
        private set
    var elapsedSeconds by mutableIntStateOf(0)
        private set
    var levels by mutableStateOf(emptyLevels)
        private set
    val canFallback: Boolean
        get() = phase == VoicePhase.ERROR && backend == VoiceBackend.VOLCENGINE && issue != VoiceIssue.PERMISSION

    private val canContinue: Boolean
        get() = if (backend == VoiceBackend.DEVICE) account?.isCurrent != false else account?.allowsCloudVoice != false

    private val app = context.applicationContext
    private val audio = app.getSystemService(AudioManager::class.java)
    private var languageTag = "en-US"
    private var current: Session? = null

    private class Session {
        var recognizer: SpeechRecognizer? = null
        @Volatile var cloud: VolcengineAsrClient? = null
        var job: Job? = null
        var timer: Job? = null
        var observer: DisposableHandle? = null
        var focus: AudioFocusRequest? = null
        val stop = CompletableDeferred<Unit>()
        var send = false
    }

    fun start(
        language: String,
        useVolcengine: Boolean,
        credentials: VolcengineCredentials? = null,
        polish: VolcenginePolishOptions = VolcenginePolishOptions(),
    ) {
        if (account?.isCurrent == false || !scope.isActive || (phase != VoicePhase.IDLE && phase != VoicePhase.ERROR)) return
        cancel()
        backend = if (useVolcengine) VoiceBackend.VOLCENGINE else VoiceBackend.DEVICE
        if (!canContinue) return fail(VoiceIssue.CLOUD_BLOCKED)
        if (inCall()) return fail(VoiceIssue.AUDIO)
        if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            permissionDenied()
            return
        }
        languageTag = when (language) {
            "zh-CN", "zh-Hans", "zh" -> "zh-CN"
            "en" -> "en-US"
            else -> if (Locale.getDefault().language == "zh") "zh-CN" else "en-US"
        }
        if (useVolcengine) {
            if (credentials?.isConfigured != true) return fail(VoiceIssue.CREDENTIALS)
            val session = begin()
            session.job = scope.launch { runVolcengine(session, credentials, polish) }
            return
        }

        val onDevice = Build.VERSION.SDK_INT >= 31 &&
            runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(app) }.getOrDefault(false)
        if (onDevice) startSystem(VoiceBackend.DEVICE) else offerSystemService()
    }

    private fun offerSystemService() {
        release()
        backend = VoiceBackend.SYSTEM
        if (!canContinue) return fail(VoiceIssue.CLOUD_BLOCKED)
        // A generic service can ignore EXTRA_PREFER_OFFLINE. Get consent for this turn first.
        phase = if (runCatching { SpeechRecognizer.isRecognitionAvailable(app) }.getOrDefault(false)) {
            VoicePhase.CONSENT
        } else {
            issue = VoiceIssue.UNAVAILABLE
            VoicePhase.ERROR
        }
    }

    fun confirmSystemConsent() {
        if (phase == VoicePhase.CONSENT && scope.isActive) startSystem(VoiceBackend.SYSTEM)
    }

    fun permissionDenied() = fail(VoiceIssue.PERMISSION)

    fun cancel() {
        release()
        phase = VoicePhase.IDLE
        issue = null
        transcript = ""
        elapsedSeconds = 0
        levels = emptyLevels
    }

    // The socket can be ahead of the main thread when the composer is removed or an error arrives.
    private fun interruptedText() = (current?.cloud?.latestTranscript ?: transcript).trim()

    /** Do not let a pending Send action outlive the foreground screen or audio focus. */
    fun interrupt() {
        if (current == null && phase != VoicePhase.CONSENT) return
        val partial = interruptedText()
        cancel()
        if (partial.isNotEmpty()) onResult(partial, false)
    }

    fun finish(send: Boolean = false) {
        val session = current ?: return
        if (phase != VoicePhase.RECORDING) return
        session.send = send
        waitForFinal(session)
        session.stop.complete(Unit)
        try {
            session.recognizer?.stopListening()
        } catch (_: RuntimeException) {
            fail(VoiceIssue.UNAVAILABLE)
        }
    }

    private fun begin(): Session {
        phase = VoicePhase.PREPARING
        val session = Session()
        current = session
        playback?.speaking?.invoke(true)
        val stop: () -> Unit = {
            scope.launch(Dispatchers.Main.immediate) { if (current === session) interrupt() }
        }
        // A policy change can stop network speech without interrupting the installed recognizer.
        session.observer = if (backend == VoiceBackend.DEVICE) account?.onEnd(stop) else account?.onCloudVoiceEnd(stop)
        return session
    }

    private fun recording(session: Session) {
        phase = VoicePhase.RECORDING
        val started = SystemClock.elapsedRealtime()
        session.timer = scope.launch {
            while (current === session && phase == VoicePhase.RECORDING) {
                delay(250)
                if (inCall()) {
                    interrupt()
                    return@launch
                }
                elapsedSeconds = ((SystemClock.elapsedRealtime() - started) / 1000).toInt()
                if (elapsedSeconds >= 60) {
                    finish()
                    return@launch
                }
            }
        }
    }

    private fun inCall() = audio?.mode?.let { it in callModes } == true

    private fun waitForFinal(session: Session) {
        if (phase == VoicePhase.FINALIZING) return
        phase = VoicePhase.FINALIZING
        session.timer?.cancel()
        session.timer = scope.launch {
            delay(10_000)
            if (current === session) {
                fail(if (backend == VoiceBackend.VOLCENGINE) VoiceIssue.NETWORK else VoiceIssue.UNAVAILABLE)
            }
        }
    }

    private fun complete(session: Session, text: String) {
        if (current !== session) return
        if (!canContinue) return interrupt()
        if (text.isBlank()) return fail(VoiceIssue.NO_SPEECH)
        val send = session.send && !inCall()
        cancel()
        onResult(text.trim(), send)
    }

    private fun fail(reason: VoiceIssue) {
        if (!canContinue && reason != VoiceIssue.CLOUD_BLOCKED) return interrupt()
        val partial = interruptedText()
        cancel()
        issue = reason
        phase = VoicePhase.ERROR
        if (partial.isNotEmpty()) onResult(partial, false)
    }

    private fun release() {
        val session = current ?: return
        current = null
        session.observer?.dispose()
        session.timer?.cancel()
        session.job?.cancel()
        session.recognizer?.let {
            runCatching { it.cancel() }
            runCatching { it.destroy() }
        }
        session.focus?.let { runCatching { audio?.abandonAudioFocusRequest(it) } }
        playback?.speaking?.invoke(false)
    }

    private fun startSystem(target: VoiceBackend) {
        backend = target
        if (!canContinue) return fail(VoiceIssue.CLOUD_BLOCKED)
        val session = begin()
        session.job = scope.launch {
            try {
                playback?.awaitQuiet?.invoke()
                if (current !== session || !canContinue) return@launch
                val recognizer = if (target == VoiceBackend.DEVICE && Build.VERSION.SDK_INT >= 31) {
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(app)
                } else {
                    SpeechRecognizer.createSpeechRecognizer(app)
                }
                session.recognizer = recognizer
                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, target == VoiceBackend.DEVICE)
                    if (Build.VERSION.SDK_INT >= 33) {
                        putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_LATENCY)
                    }
                }
                if (Build.VERSION.SDK_INT >= 34) enableInstalledLanguages(recognizer, intent)
                if (current !== session) return@launch
                if (!canContinue) return@launch interrupt()
                if (inCall()) return@launch fail(VoiceIssue.AUDIO)
                recognizer.setRecognitionListener(SystemListener(session))
                recording(session)
                recognizer.startListening(intent)
            } catch (error: CancellationException) {
                throw error
            } catch (_: SecurityException) {
                if (current === session) permissionDenied()
            } catch (_: RuntimeException) {
                if (current === session) systemUnavailable()
            }
        }
    }

    @RequiresApi(34)
    private suspend fun enableInstalledLanguages(recognizer: SpeechRecognizer, intent: Intent) {
        // Requesting a switch to an uninstalled language can fail the whole utterance.
        val supported = CompletableDeferred<List<String>>()
        try {
            recognizer.checkRecognitionSupport(intent, app.mainExecutor, object : RecognitionSupportCallback {
                override fun onSupportResult(recognitionSupport: RecognitionSupport) {
                    supported.complete(recognitionSupport.installedOnDeviceLanguages)
                }

                override fun onError(error: Int) {
                    supported.complete(emptyList())
                }
            })
        } catch (_: RuntimeException) {
            return
        }
        val languages = withTimeoutOrNull(1_000) { supported.await() } ?: return
        val chinese = languages.firstOrNull { it in listOf("zh-CN", "cmn-Hans-CN", "zh-Hans-CN") } ?: return
        val english = languages.firstOrNull { it == "en-US" } ?: return
        intent.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
        intent.putStringArrayListExtra(
            RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES,
            arrayListOf(chinese, english),
        )
    }

    private fun systemUnavailable() {
        if (backend == VoiceBackend.DEVICE && phase != VoicePhase.FINALIZING && transcript.isBlank()) {
            offerSystemService()
        } else {
            fail(VoiceIssue.UNAVAILABLE)
        }
    }

    private inner class SystemListener(private val session: Session) : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = Unit
        override fun onBeginningOfSpeech() = Unit
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEvent(eventType: Int, params: Bundle?) = Unit

        override fun onRmsChanged(rmsdB: Float) {
            if (current === session) pushLevel((rmsdB + 2f) / 12f)
        }

        override fun onEndOfSpeech() {
            if (current === session) waitForFinal(session)
        }

        override fun onError(error: Int) {
            if (current !== session) return
            when (error) {
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> permissionDenied()
                SpeechRecognizer.ERROR_AUDIO -> fail(VoiceIssue.AUDIO)
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> fail(VoiceIssue.NO_SPEECH)
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> fail(VoiceIssue.NETWORK)
                else -> systemUnavailable()
            }
        }

        override fun onPartialResults(partialResults: Bundle?) {
            if (current === session && canContinue) partialResults.topResult()?.let { transcript = it }
        }

        override fun onResults(results: Bundle?) {
            if (current === session) complete(session, results.topResult().orEmpty())
        }

        private fun Bundle?.topResult() =
            this?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull { it.isNotBlank() }
    }

    private suspend fun runVolcengine(
        session: Session,
        credentials: VolcengineCredentials,
        polish: VolcenginePolishOptions,
    ) {
        try {
            playback?.awaitQuiet?.invoke()
            val text = withContext(Dispatchers.IO) {
                val client = VolcengineAsrClient(credentials, polish)
                session.cloud = client
                try {
                    client.start(
                        account = account,
                        onPartial = { text -> scope.launch { if (current === session && canContinue) transcript = text } },
                        onError = { kind -> scope.launch { if (current === session) fail(kind.asIssue()) } },
                    )
                    capture(session, client)
                    client.finish()
                } finally {
                    client.cancel()
                }
            }
            complete(session, text)
        } catch (error: CancellationException) {
            throw error
        } catch (error: VolcengineAsrException) {
            if (current === session) fail(error.kind.asIssue())
        } catch (_: SecurityException) {
            if (current === session) permissionDenied()
        } catch (_: RuntimeException) {
            if (current === session) fail(VoiceIssue.AUDIO)
        }
    }

    // The same IO worker reads, appends and finishes. The final packet cannot overtake queued PCM.
    private suspend fun capture(session: Session, client: VolcengineAsrClient) {
        val minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0)
        if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            throw SecurityException()
        }
        val record = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(minimum, RATE / 2),
        )
        try {
            check(record.state == AudioRecord.STATE_INITIALIZED)
            withContext(Dispatchers.Main.immediate) {
                if (current !== session || !canContinue) throw CancellationException()
                check(!inCall())
                claimFocus(session)
                record.startRecording()
                check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                recording(session)
            }
            val bytes = ByteArray(RATE * 2 / 20) // 50 ms of mono PCM16
            while (true) {
                currentCoroutineContext().ensureActive()
                if (account?.allowsCloudVoice == false) throw CancellationException()
                // A stop wakes the capture worker for one last read of already buffered audio.
                val lastRead = session.stop.isCompleted
                val size = record.read(bytes, 0, bytes.size, AudioRecord.READ_NON_BLOCKING)
                currentCoroutineContext().ensureActive()
                check(size >= 0)
                if (size > 0) {
                    client.append(if (size == bytes.size) bytes else bytes.copyOf(size))
                    val level = pcmLevel(bytes, size)
                    scope.launch { if (current === session) pushLevel(level) }
                }
                if (lastRead) break
                if (size < bytes.size) withTimeoutOrNull(40) { session.stop.await() }
            }
        } finally {
            runCatching { record.stop() }
            record.release()
        }
        currentCoroutineContext().ensureActive()
    }

    private fun claimFocus(session: Session) {
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { change ->
                if (change < 0 && current === session) interrupt()
            }
            .build()
        session.focus = request
        check(audio?.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
    }

    private fun pushLevel(level: Float) {
        if (phase == VoicePhase.RECORDING && level.isFinite()) levels = levels.drop(1) + level.coerceIn(0.1f, 1f)
    }

    private companion object {
        const val RATE = 16_000
        val emptyLevels = List(22) { 0.12f }
        val callModes = setOf(AudioManager.MODE_RINGTONE, AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)

        fun pcmLevel(bytes: ByteArray, size: Int): Float {
            var power = 0.0
            for (i in 0 until size - 1 step 2) {
                val sample = (bytes[i].toInt() and 0xff) or (bytes[i + 1].toInt() shl 8)
                power += sample * sample.toDouble()
            }
            val rms = sqrt(power / (size / 2)) / 32768.0
            return ((20 * log10(rms.coerceAtLeast(0.0001)) + 55) / 50).toFloat()
        }

        fun VolcengineErrorKind.asIssue() = when (this) {
            VolcengineErrorKind.CREDENTIALS -> VoiceIssue.CREDENTIALS
            VolcengineErrorKind.QUOTA -> VoiceIssue.QUOTA
            VolcengineErrorKind.NETWORK -> VoiceIssue.NETWORK
            VolcengineErrorKind.AUDIO -> VoiceIssue.AUDIO
            VolcengineErrorKind.SERVER -> VoiceIssue.SERVER
        }
    }
}
