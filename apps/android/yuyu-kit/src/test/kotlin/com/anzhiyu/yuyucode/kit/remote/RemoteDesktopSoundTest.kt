package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFailure
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFocus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioOutput
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVoicePlayback
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class RemoteDesktopSoundTest {
    private val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
    private lateinit var connection: InMemoryDataLaneHarness
    private lateinit var session: RemoteDesktopBinarySession
    private lateinit var control: MuxStream
    private lateinit var video: MuxStream
    private lateinit var sound: RemoteDesktopSound
    private var saved = false
    private val failures = mutableListOf<RemoteDesktopAudioFailure>()
    private val outputCount = AtomicInteger()
    @Volatile private var onClose: () -> Unit = {}
    private val played = Channel<ShortArray>(Channel.UNLIMITED)
    private var initialFocus = RemoteDesktopAudioFocus.State.GRANTED
    private var focusChange: ((RemoteDesktopAudioFocus.State) -> Unit)? = null
    private val focus = object : RemoteDesktopAudioFocus {
        override fun request(change: (RemoteDesktopAudioFocus.State) -> Unit): RemoteDesktopAudioFocus.State {
            focusChange = change
            return initialFocus
        }

        override fun release() { focusChange = null }
    }

    private fun output(): RemoteDesktopAudioOutput = object : RemoteDesktopAudioOutput {
        init { check(outputCount.incrementAndGet() == 1) }
        override fun decode(payload: ByteArray) = ShortArray(1920) { (payload.single() * 800).toShort() }
        override fun play(samples: ShortArray) { played.trySend(samples) }
        override fun reset() = Unit
        override fun close() {
            onClose()
            outputCount.decrementAndGet()
        }
    }

    private fun exercise(
        enabled: Boolean = false,
        supported: Boolean = true,
        block: suspend CoroutineScope.() -> Unit,
    ): Unit = runBlocking {
        val host = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        saved = enabled
        sound = RemoteDesktopSound(
            scope = this, initiallyEnabled = enabled, save = { saved = it },
            createOutput = if (supported) suspend { output() } else null, focus = focus,
            onFailure = { failures.add(it) },
        )
        try {
            withTimeout(10_000) {
                connection = createInMemoryDataLaneHarness(host) { incoming.trySend(it) }
                block()
            }
        } finally {
            sound.attach(null)
            if (::session.isInitialized) session.close()
            if (::connection.isInitialized) connection.close()
            host.cancel()
        }
    }

    private suspend fun ready(audio: Boolean) {
        val capabilities = if (audio) listOf(JsonPrimitive("audio.listen")) else emptyList()
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "session.ready", "viewerId" to session.viewerId, "mode" to "view",
            "capabilities" to JsonArray(capabilities),
        )))
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
        sound.attach(session.audioPath)
    }

    private suspend fun open(audio: Boolean = true, readyFirst: Boolean = false) {
        session = RemoteDesktopBinarySession.attach(connection.lane)
        val first = incoming.receive()
        assertEquals("rd/control", (first.target as LaneTarget.Plugin).channel)
        control = first.accept()
        val second = incoming.receive()
        assertEquals("rd/video", (second.target as LaneTarget.Plugin).channel)
        if (readyFirst) {
            ready(audio)
            assertFalse(sound.visible)
        }
        video = second.accept()
        assertEquals(RemoteDesktopBinaryInbound.Phase.LIVE, (session.events.receive() as RemoteDesktopBinaryInbound.PhaseChanged).phase)
        sound.attach(session.audioPath)
        if (!readyFirst) ready(audio)
    }

    private suspend fun audioRequest(): MuxIncomingRequest {
        val request = incoming.receive()
        assertEquals(LaneTarget.Plugin(RemoteDesktopBinaryConstants.PLUGIN_ID, "rd/audio"), request.target)
        assertEquals(jsonObj("viewerId" to session.viewerId, "v" to 1), request.meta)
        return request
    }

    private suspend fun awaitCondition(condition: () -> Boolean) {
        while (!condition()) delay(5)
    }

    private suspend fun assertPair() {
        awaitCondition { connection.hostMux.activeCount == 2 && connection.lane.activeStreams == 2 && outputCount.get() == 0 }
        assertFalse(session.isClosed)
        session.send(RemoteDesktopViewerToHostControl.VideoPause(false))
        assertTrue(control.events.receive() is MuxStreamEvent.Data)
        val packet = RemoteDesktopVideoPacket(RemoteDesktopFrameKind.KEY, 0, false, true, 1u, 1uL, 16, 16, byteArrayOf(1))
        video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(packet))
        assertEquals(packet, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet)
    }

    @Test
    fun oldComputerKeepsOnlyTheOriginalPair() = exercise(enabled = true) {
        open(audio = false)
        sound.toggle()
        assertFalse(sound.visible)
        assertTrue(incoming.tryReceive().isFailure)
        assertPair()
    }

    @Test
    fun noDecoderHidesSoundEvenWithSavedChoice() = exercise(enabled = true, supported = false) {
        open()
        assertFalse(sound.visible)
        assertPair()
        sound.decoderAvailable { output() }
        assertTrue(sound.selected)
        audioRequest().accept()
    }

    @Test
    fun viewOnlyTapsCancelPendingAndLiveStreams() = exercise {
        open(readyFirst = true)
        assertTrue(sound.visible)
        assertFalse(sound.selected)
        assertPair()
        sound.toggle()
        val pending = audioRequest()
        sound.toggle()
        assertPair()
        assertTrue(pending.accept().isClosed)
        repeat(5) { sound.toggle() }
        val stream = audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        assertTrue(saved)
        assertEquals(3, connection.lane.activeStreams)
        repeat(3) { sound.toggle() }
        assertPair()
        assertTrue(stream.isClosed)
        assertFalse(saved)
        assertTrue(failures.isEmpty())
    }

    @Test
    fun rejectionCloseAndMalformedBytesNeverEndVideoOrControl() = exercise {
        open()
        sound.toggle()
        audioRequest().reject(HostRpcException("audio_unsupported", "unsupported"))
        awaitCondition { !sound.selected }
        assertEquals(listOf(RemoteDesktopAudioFailure.UNSUPPORTED), failures)
        assertPair()
        sound.toggle()
        audioRequest().accept().cancel(HostRpcException("audio_denied", "denied"))
        awaitCondition { !sound.selected }
        assertEquals(RemoteDesktopAudioFailure.DENIED, failures.last())
        assertPair()
        sound.toggle()
        val start = System.nanoTime()
        audioRequest().accept().write(ByteArray(16))
        audioRequest().reject(HostRpcException("audio_failed", "failed"))
        assertTrue(System.nanoTime() - start >= 950_000_000L)
        awaitCondition { !sound.selected }
        assertEquals(3, failures.size)
        assertEquals(RemoteDesktopAudioFailure.FAILED, failures.last())
        assertFalse(saved)
        delay(1100)
        assertTrue(incoming.tryReceive().isFailure)
        assertPair()
        sound.toggle()
        audioRequest().accept().end()
        awaitCondition { !sound.selected }
        assertTrue(saved)
        assertEquals(3, failures.size)
        assertPair()
    }

    @Test
    fun unrecognizedErrorsNotifyOnceWithoutReopeningOrStoppingThePair() = exercise {
        open()
        for (step in 0..2) {
            sound.toggle()
            val request = audioRequest()
            when (step) {
                0 -> request.reject(HostRpcException("timeout", "Open timed out"))
                1 -> request.accept().cancel(HostRpcException("unavailable", "Stream ended"))
                else -> {
                    val stream = request.accept()
                    awaitCondition { outputCount.get() == 1 }
                    stream.cancel(HostRpcException("another_error", "Unknown stream error"))
                }
            }
            awaitCondition { !sound.selected }
            assertFalse(sound.selected)
            assertFalse(saved)
            assertEquals(List(step + 1) { RemoteDesktopAudioFailure.FAILED }, failures)
            assertPair()
            assertTrue(incoming.tryReceive().isFailure)
        }
        delay(1100)
        assertTrue(incoming.tryReceive().isFailure)
        assertEquals(3, failures.size)
    }

    @Test
    fun cleanCancelKeepsPreferenceWithoutErrorOrRetry() = exercise(enabled = true) {
        open()
        val stream = audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        stream.cancel()
        awaitCondition { !sound.selected }
        assertPair()
        delay(1100)
        assertTrue(saved)
        assertTrue(failures.isEmpty())
        assertTrue(incoming.tryReceive().isFailure)
    }

    @Test
    fun laneLossWhileOpeningDoesNotReportAnAudioError() = exercise(enabled = true) {
        open()
        audioRequest()
        connection.close()
        awaitCondition { session.isClosed }
        sound.awaitQuiet()
        assertTrue(saved)
        assertTrue(failures.isEmpty())
    }

    @Test
    fun closingDuringRetryCannotReopenTheOldViewer() = exercise(enabled = true) {
        open()
        val old = session.viewerId
        val audio = audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        audio.cancel(HostRpcException("audio_failed", "capture stopped"))
        assertPair()
        session.close()
        sound.attach(null)
        open()
        assertNotEquals(old, session.viewerId)
        val current = audioRequest().accept()
        delay(1100)
        assertTrue(incoming.tryReceive().isFailure)
        assertFalse(current.isClosed)
        assertTrue(failures.isEmpty())
        assertTrue(sound.selected)
    }

    @Test
    fun closingSessionWhileOpeningCancelsOnlyPendingAudio() = exercise(enabled = true) {
        open()
        val pending = audioRequest()
        session.close()
        awaitCondition { connection.hostMux.activeCount == 0 && connection.lane.activeStreams == 0 }
        assertTrue(pending.accept().isClosed)
        assertFalse(connection.lane.isClosed)
        assertTrue(failures.isEmpty())
    }

    @Test
    fun silenceAndDisplayChangesKeepTheSameSoundStream() = exercise(enabled = true) {
        open()
        val stream = audioRequest().accept()
        session.send(RemoteDesktopViewerToHostControl.SessionSelectDisplay(1))
        assertTrue(control.events.receive() is MuxStreamEvent.Data)
        control.write(RemoteDesktopBinaryCodec.encodeControlMessage(jsonObj(
            "type" to "displays.changed", "displays" to JsonArray(emptyList()), "activeDisplayIndex" to 1,
        )))
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
        sound.attach(session.audioPath)
        delay(1200)
        assertFalse(stream.isClosed)
        assertTrue(incoming.tryReceive().isFailure)
        assertTrue(failures.isEmpty())
        val frames = ByteBuffer.allocate(51)
        repeat(3) { frames.put(1).put(0).putShort(1).putInt(it).putLong(0L).put(1) }
        stream.write(frames.array())
        assertEquals(800, played.receive()[960].toInt())
        session.close()
        awaitCondition { stream.isClosed && outputCount.get() == 0 }
        assertFalse(connection.lane.isClosed)
    }

    @Test
    fun failedVideoCandidateCannotDonateItsCapabilityOrViewerId() = exercise(enabled = true) {
        session = RemoteDesktopBinarySession("rd_original")
        val params = RemoteDesktopBinaryOpenParams()
        val first = async { session.openPair(connection.lane, params, owns = true, dialing = true) }
        control = incoming.receive().accept()
        val pendingVideo = incoming.receive()
        ready(true)
        val previous = session.viewerId
        assertFalse(sound.visible)
        pendingVideo.reject(HostRpcException("timeout", "Video timed out"))
        assertFalse(first.await())
        connection.close()

        val host = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            connection = createInMemoryDataLaneHarness(host, DataLaneRouteKind.DIRECT) { incoming.trySend(it) }
            val second = async { session.openPair(connection.lane, params, owns = true, dialing = true) }
            control = incoming.receive().accept()
            video = incoming.receive().accept()
            assertTrue(second.await())
            assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.PhaseChanged)
            sound.attach(session.audioPath)
            assertFalse(sound.visible)
            assertNotEquals(previous, session.viewerId)
            ready(true)
            audioRequest().accept()
            awaitCondition { outputCount.get() == 1 }
            video.cancel()
            awaitCondition { session.isClosed && outputCount.get() == 0 }
            assertTrue(saved)
            assertTrue(failures.isEmpty())
        } finally {
            host.cancel()
        }
    }

    @Test
    fun newLineUsesItsOwnViewerAndRespectsOff() = exercise(enabled = true) {
        open()
        val first = session.viewerId
        val old = audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        connection.close()
        assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Closed)
        sound.attach(null)
        awaitCondition { old.isClosed && outputCount.get() == 0 }
        assertTrue(saved)
        assertTrue(failures.isEmpty())
        val host = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            connection = createInMemoryDataLaneHarness(host, DataLaneRouteKind.DIRECT) { incoming.trySend(it) }
            open(readyFirst = true)
            assertNotEquals(first, session.viewerId)
            audioRequest().accept()
            sound.toggle()
            assertPair()
            session.close()
            sound.attach(null)
            open()
            assertFalse(sound.selected)
            assertPair()
        } finally {
            host.cancel()
        }
    }

    @Test
    fun oneMuxWriteKeepsTheFirstWordWhenTheBufferOverflows() = exercise(enabled = true) {
        open()
        val audio = audioRequest().accept()
        val frames = ByteBuffer.allocate(11 * 17)
        (listOf(1, 0) + (2..10)).forEachIndexed { index, level ->
            frames.put(1).put(0).putShort(1).putInt(index).putLong(index * 20_000L).put(level.toByte())
        }
        audio.write(frames.array())
        for (level in 1..10) assertEquals(level * 800, played.receive()[960].toInt())
        sound.toggle()
        assertPair()
    }

    @Test
    fun sheetMicrophoneWaitsForStreamAndOutputThenResumesOnlyOnce() = exercise(enabled = true) {
        val desktop = RemoteDesktopVoicePlayback()
        val remove = desktop.register(sound::setSpeaking, sound::awaitQuiet)
        val releasing = CountDownLatch(1)
        val release = CountDownLatch(1)
        try {
            open()
            val original = audioRequest().accept()
            awaitCondition { outputCount.get() == 1 }
            onClose = {
                releasing.countDown()
                check(release.await(5, TimeUnit.SECONDS))
            }
            desktop.setSpeaking(true)
            val microphone = async(start = CoroutineStart.UNDISPATCHED) { desktop.awaitQuiet() }
            awaitCondition { releasing.count == 0L }
            assertFalse(microphone.isCompleted)
            release.countDown()
            microphone.await()
            assertEquals(0, outputCount.get())
            assertPair()
            assertTrue(original.isClosed)
            desktop.setSpeaking(true)
            desktop.setSpeaking(false)
            assertTrue(incoming.tryReceive().isFailure)
            desktop.setSpeaking(false)
            audioRequest().accept()
            awaitCondition { outputCount.get() == 1 }
            assertTrue(incoming.tryReceive().isFailure)
            desktop.setSpeaking(true)
            desktop.awaitQuiet()
            sound.headphonesRemoved()
            desktop.setSpeaking(false)
            assertFalse(saved)
            assertPair()
            assertTrue(incoming.tryReceive().isFailure)
        } finally {
            release.countDown()
            remove()
        }
    }

    @Test
    fun foregroundLockAndVoiceEachReleaseAndResume() = exercise(enabled = true) {
        open()
        audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        sound.setActive(false)
        assertPair()
        sound.setLocked(true)
        sound.setActive(true)
        assertPair()
        sound.setLocked(false)
        audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        sound.setLocked(true)
        assertPair()
        sound.setLocked(false)
        audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        sound.setSpeaking(true)
        sound.awaitQuiet()
        assertEquals(0, outputCount.get())
        assertPair()
        sound.setSpeaking(false)
        audioRequest().accept()
        assertTrue(saved)
    }

    @Test
    fun phoneCallDelaysStartAndUnplugDuringInterruptionStaysOff() = exercise(enabled = true) {
        initialFocus = RemoteDesktopAudioFocus.State.WAITING
        open()
        assertPair()
        assertTrue(incoming.tryReceive().isFailure)
        checkNotNull(focusChange)(RemoteDesktopAudioFocus.State.GRANTED)
        audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        val call = checkNotNull(focusChange)
        call(RemoteDesktopAudioFocus.State.WAITING)
        assertPair()
        assertTrue(sound.selected)
        sound.headphonesRemoved()
        call(RemoteDesktopAudioFocus.State.GRANTED)
        assertFalse(sound.selected)
        assertFalse(saved)
        assertPair()
    }

    @Test
    fun exclusivePlaybackResumesButUnplugStaysOff() = exercise(enabled = true) {
        open()
        audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        checkNotNull(focusChange)(RemoteDesktopAudioFocus.State.WAITING)
        assertPair()
        assertTrue(sound.selected)
        checkNotNull(focusChange)(RemoteDesktopAudioFocus.State.GRANTED)
        audioRequest().accept()
        awaitCondition { outputCount.get() == 1 }
        val stale = checkNotNull(focusChange)
        sound.headphonesRemoved()
        stale(RemoteDesktopAudioFocus.State.GRANTED)
        assertFalse(saved)
        assertFalse(sound.selected)
        assertPair()
    }
}
