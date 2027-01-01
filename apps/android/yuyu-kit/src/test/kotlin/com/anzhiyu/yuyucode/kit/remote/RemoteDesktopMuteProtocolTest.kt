package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryOpenParams
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControlDecoder
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioFocus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAudioOutput
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMuteState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import java.nio.ByteBuffer
import kotlinx.coroutines.delay
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopMuteProtocolTest {
    private fun controlFrame(obj: JsonObject): ByteArray = RemoteDesktopBinaryCodec.encodeControlMessage(obj)

    private class ControlReader(private val stream: MuxStream) {
        private val decoder = RemoteDesktopControlDecoder()
        private val pending = ArrayDeque<JsonObject>()

        suspend fun next(): JsonObject {
            while (pending.isEmpty()) {
                val event = stream.events.receive()
                if (event is MuxStreamEvent.Data) {
                    stream.consume(event.data.size)
                    pending.addAll(decoder.push(event.data))
                }
            }
            return pending.removeFirst()
        }
    }

    @Test
    fun `audio mute request serializes exact wire payload and is not a queued setting`() {
        val muteOn = RemoteDesktopViewerToHostControl.AudioMute(true)
        val muteOff = RemoteDesktopViewerToHostControl.AudioMute(false)
        assertEquals(
            buildJsonObject {
                put("type", "audio.mute")
                put("on", true)
            },
            muteOn.toJson(),
        )
        assertEquals(
            buildJsonObject {
                put("type", "audio.mute")
                put("on", false)
            },
            muteOff.toJson(),
        )
        assertFalse(muteOn.isSetting)
        assertFalse(muteOff.isSetting)
    }

    @Test
    fun `audio mute state parses all valid states and ignores unknown fields`() {
        val expected = listOf(
            "off" to RemoteDesktopMuteState.OFF,
            "on" to RemoteDesktopMuteState.ON,
            "local" to RemoteDesktopMuteState.LOCAL,
            "unsupported" to RemoteDesktopMuteState.UNSUPPORTED,
        )
        for ((raw, state) in expected) {
            for (requested in listOf(false, true)) {
                val parsed = RemoteDesktopHostToViewerControl.fromJson(
                    buildJsonObject {
                        put("type", "audio.mute.state")
                        put("state", raw)
                        put("requested", requested)
                        put("extraField", "ignored")
                        put("extraCount", 42)
                    },
                )
                assertEquals(
                    RemoteDesktopHostToViewerControl.AudioMuteState(
                        state = state,
                        requested = requested,
                        denied = false,
                    ),
                    parsed,
                )
            }
        }

        val denied = RemoteDesktopHostToViewerControl.fromJson(
            buildJsonObject {
                put("type", "audio.mute.state")
                put("state", "off")
                put("requested", false)
                put("denied", true)
                put("futureFlag", true)
            },
        )
        assertEquals(
            RemoteDesktopHostToViewerControl.AudioMuteState(
                state = RemoteDesktopMuteState.OFF,
                requested = false,
                denied = true,
            ),
            denied,
        )
    }

    @Test
    fun `audio mute state rejects unknown state or malformed fields`() {
        val invalid = listOf(
            // Unknown or missing state
            buildJsonObject { put("type", "audio.mute.state"); put("state", "muted"); put("requested", true) },
            buildJsonObject { put("type", "audio.mute.state"); put("state", ""); put("requested", false) },
            buildJsonObject { put("type", "audio.mute.state"); put("state", 1); put("requested", false) },
            buildJsonObject { put("type", "audio.mute.state"); put("state", JsonNull); put("requested", false) },
            buildJsonObject { put("type", "audio.mute.state"); put("requested", false) },
            // Invalid or missing requested (strict boolean only)
            buildJsonObject { put("type", "audio.mute.state"); put("state", "on") },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "on"); put("requested", "true") },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "off"); put("requested", "false") },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "on"); put("requested", 1) },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "on"); put("requested", JsonNull) },
            // Invalid denied (must be absent or strict true)
            buildJsonObject { put("type", "audio.mute.state"); put("state", "off"); put("requested", false); put("denied", false) },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "off"); put("requested", false); put("denied", "true") },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "off"); put("requested", false); put("denied", 1) },
            buildJsonObject { put("type", "audio.mute.state"); put("state", "off"); put("requested", false); put("denied", JsonNull) },
        )
        for (payload in invalid) {
            assertNull(RemoteDesktopHostToViewerControl.fromJson(payload), "Should ignore $payload")
        }
    }

    @Test
    fun `binary session requires both audio listen and audio mute capabilities for send and receive`(): Unit = runBlocking {
        val cases = listOf(
            emptyList<String>() to false,
            listOf(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY) to false,
            listOf(REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY) to false,
            listOf(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY, REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY) to true,
        )
        for ((capabilities, allowed) in cases) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
            val harness = createInMemoryDataLaneHarness(scope) { incoming.trySend(it) }
            val session = RemoteDesktopBinarySession.attach(harness.lane, RemoteDesktopBinaryOpenParams())
            try {
                withTimeout(8_000L) {
                    val control = incoming.receive().accept()
                    incoming.receive().accept()
                    assertEquals(
                        RemoteDesktopBinaryInbound.Phase.LIVE,
                        (session.events.receive() as RemoteDesktopBinaryInbound.PhaseChanged).phase,
                    )

                    control.write(
                        controlFrame(
                            jsonObj(
                                "type" to "session.ready",
                                "viewerId" to session.viewerId,
                                "mode" to "control",
                                "capabilities" to JsonArray(capabilities.map(::JsonPrimitive)),
                            ),
                        ),
                    )
                    assertTrue(
                        (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
                            is RemoteDesktopHostToViewerControl.SessionReady,
                    )

                    // Inbound: unknown state is always ignored; valid audio.mute.state passes only when both caps exist.
                    control.write(
                        controlFrame(
                            buildJsonObject {
                                put("type", "audio.mute.state")
                                put("state", "future_state")
                                put("requested", true)
                            },
                        ),
                    )
                    control.write(
                        controlFrame(
                            buildJsonObject {
                                put("type", "audio.mute.state")
                                put("state", "on")
                                put("requested", true)
                                put("extra", "ok")
                            },
                        ),
                    )
                    control.write(
                        controlFrame(
                            buildJsonObject {
                                put("type", "session.pong")
                                put("id", 7)
                                put("sentAtMs", 100)
                                put("hostTimeMs", 101)
                            },
                        ),
                    )

                    val received = ArrayList<RemoteDesktopHostToViewerControl>()
                    while (received.lastOrNull() !is RemoteDesktopHostToViewerControl.SessionPong) {
                        val event = session.events.receive()
                        if (event is RemoteDesktopBinaryInbound.Control) received.add(event.message)
                    }
                    if (allowed) {
                        assertEquals(2, received.size)
                        assertEquals(
                            RemoteDesktopHostToViewerControl.AudioMuteState(
                                state = RemoteDesktopMuteState.ON,
                                requested = true,
                                denied = false,
                            ),
                            received.first(),
                        )
                    } else {
                        assertEquals(1, received.size)
                        assertTrue(received.single() is RemoteDesktopHostToViewerControl.SessionPong)
                    }

                    // Outbound: AudioMute is sent only when both caps exist; a following ping confirms ordering.
                    session.send(RemoteDesktopViewerToHostControl.AudioMute(true))
                    session.send(RemoteDesktopViewerToHostControl.SessionPing(9, 200))
                    val reader = ControlReader(control)
                    val firstSent = reader.next()
                    if (allowed) {
                        assertEquals(
                            buildJsonObject { put("type", "audio.mute"); put("on", true) },
                            firstSent,
                        )
                        val secondSent = reader.next()
                        assertEquals("session.ping", (secondSent["type"] as JsonPrimitive).content)
                    } else {
                        assertEquals("session.ping", (firstSent["type"] as JsonPrimitive).content)
                    }
                }
            } finally {
                session.close()
                harness.close()
                scope.cancel()
            }
        }
    }

    @Test
    fun `failed video candidate cannot donate audio mute capability to the next candidate`(): Unit = runBlocking {
        val hostScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
        var harness = createInMemoryDataLaneHarness(hostScope) { incoming.trySend(it) }
        val session = RemoteDesktopBinarySession("rd_mute_cand")
        try {
            withTimeout(8_000L) {
                val params = RemoteDesktopBinaryOpenParams()
                val first = async { session.openPair(harness.lane, params, owns = true, dialing = true) }
                val firstControl = incoming.receive().accept()
                val firstVideo = incoming.receive()
                firstControl.write(
                    controlFrame(
                        jsonObj(
                            "type" to "session.ready",
                            "viewerId" to session.viewerId,
                            "mode" to "control",
                            "capabilities" to JsonArray(
                                listOf(
                                    JsonPrimitive(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY),
                                    JsonPrimitive(REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY),
                                ),
                            ),
                        ),
                    ),
                )
                assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
                firstVideo.reject(HostRpcException("timeout", "Video timed out"))
                assertFalse(first.await())
                harness.close()

                harness = createInMemoryDataLaneHarness(hostScope, DataLaneRouteKind.DIRECT) { incoming.trySend(it) }
                val second = async { session.openPair(harness.lane, params, owns = true, dialing = true) }
                val secondControl = incoming.receive().accept()
                incoming.receive().accept()
                assertTrue(second.await())
                assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.PhaseChanged)

                // New candidate reports only audio.listen (no audio.mute).
                secondControl.write(
                    controlFrame(
                        jsonObj(
                            "type" to "session.ready",
                            "viewerId" to session.viewerId,
                            "mode" to "control",
                            "capabilities" to JsonArray(listOf(JsonPrimitive(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY))),
                        ),
                    ),
                )
                assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)

                session.send(RemoteDesktopViewerToHostControl.AudioMute(true))
                session.send(RemoteDesktopViewerToHostControl.SessionPing(11, 300))
                val firstSent = ControlReader(secondControl).next()
                assertEquals("session.ping", (firstSent["type"] as JsonPrimitive).content)
            }
        } finally {
            session.close()
            harness.close()
            hostScope.cancel()
        }
    }

    @Test
    fun `sound listening state tracks live audio and local playback continues while remote is muted`(): Unit = runBlocking {
        val hostScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val incoming = Channel<MuxIncomingRequest>(Channel.UNLIMITED)
        val played = Channel<ShortArray>(Channel.UNLIMITED)
        var focusChange: ((RemoteDesktopAudioFocus.State) -> Unit)? = null
        val focus = object : RemoteDesktopAudioFocus {
            override fun request(change: (RemoteDesktopAudioFocus.State) -> Unit): RemoteDesktopAudioFocus.State {
                focusChange = change
                return RemoteDesktopAudioFocus.State.GRANTED
            }

            override fun release() { focusChange = null }
        }
        val output = object : RemoteDesktopAudioOutput {
            override fun decode(payload: ByteArray) = ShortArray(1920) { (payload.single() * 600).toShort() }
            override fun play(samples: ShortArray) { played.trySend(samples) }
            override fun reset() = Unit
            override fun close() = Unit
        }
        val sound = RemoteDesktopSound(
            scope = this,
            initiallyEnabled = true,
            save = {},
            createOutput = suspend { output },
            focus = focus,
            onFailure = {},
        )
        val harness = createInMemoryDataLaneHarness(hostScope) { incoming.trySend(it) }
        val session = RemoteDesktopBinarySession.attach(harness.lane, RemoteDesktopBinaryOpenParams())
        suspend fun awaitCondition(condition: () -> Boolean) {
            while (!condition()) delay(5)
        }
        try {
            withTimeout(8_000L) {
                val control = incoming.receive().accept()
                val video = incoming.receive().accept()
                assertEquals(
                    RemoteDesktopBinaryInbound.Phase.LIVE,
                    (session.events.receive() as RemoteDesktopBinaryInbound.PhaseChanged).phase,
                )
                assertFalse(sound.listening.value)
                control.write(
                    controlFrame(
                        jsonObj(
                            "type" to "session.ready",
                            "viewerId" to session.viewerId,
                            "mode" to "control",
                            "capabilities" to JsonArray(
                                listOf(
                                    JsonPrimitive(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY),
                                    JsonPrimitive(REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY),
                                ),
                            ),
                        ),
                    ),
                )
                assertTrue(session.events.receive() is RemoteDesktopBinaryInbound.Control)
                sound.attach(session.audioPath)

                val audioStream = incoming.receive().accept()
                awaitCondition { sound.listening.value }
                assertTrue(sound.listening.value)

                // Turn remote mute on and confirm local audio and video keep flowing.
                session.send(RemoteDesktopViewerToHostControl.AudioMute(true))
                assertEquals(
                    buildJsonObject { put("type", "audio.mute"); put("on", true) },
                    ControlReader(control).next(),
                )
                control.write(
                    controlFrame(
                        buildJsonObject {
                            put("type", "audio.mute.state")
                            put("state", "on")
                            put("requested", true)
                        },
                    ),
                )
                val muteEvent = (session.events.receive() as RemoteDesktopBinaryInbound.Control).message
                assertEquals(
                    RemoteDesktopHostToViewerControl.AudioMuteState(RemoteDesktopMuteState.ON, requested = true),
                    muteEvent,
                )

                val audioFrames = ByteBuffer.allocate(51)
                repeat(3) { audioFrames.put(1).put(0).putShort(1).putInt(it).putLong(0L).put(2) }
                audioStream.write(audioFrames.array())
                assertEquals(1200, played.receive()[960].toInt())

                val videoPacket = RemoteDesktopVideoPacket(RemoteDesktopFrameKind.KEY, 0, false, true, 1u, 1uL, 16, 16, byteArrayOf(1))
                video.write(RemoteDesktopBinaryCodec.encodeVideoPacket(videoPacket))
                assertEquals(videoPacket, (session.events.receive() as RemoteDesktopBinaryInbound.Video).packet)

                // Temporary interruption (call/focus wait) drops listening without clearing sound.selected.
                checkNotNull(focusChange)(RemoteDesktopAudioFocus.State.WAITING)
                awaitCondition { !sound.listening.value }
                assertFalse(sound.listening.value)
                assertTrue(sound.selected)

                // Resuming focus reopens rd/audio and brings listening back.
                checkNotNull(focusChange)(RemoteDesktopAudioFocus.State.GRANTED)
                incoming.receive().accept()
                awaitCondition { sound.listening.value }
                assertTrue(sound.listening.value)

                // Lock screen also drops listening cleanly.
                sound.setLocked(true)
                awaitCondition { !sound.listening.value }
                assertFalse(sound.listening.value)
            }
        } finally {
            sound.attach(null)
            session.close()
            harness.close()
            hostScope.cancel()
        }
    }
}
