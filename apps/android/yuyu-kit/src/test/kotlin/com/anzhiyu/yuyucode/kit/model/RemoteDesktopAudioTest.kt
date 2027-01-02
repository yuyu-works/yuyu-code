package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.remote.HexCodec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

class RemoteDesktopAudioTest {
    @TestFactory
    fun sharedVectors(): List<DynamicTest> {
        val file = File("../../../src/shared/remote/rd-audio-vectors.json")
        val cases = Json.parseToJsonElement(file.readText()).jsonObject.getValue("cases").jsonArray
        return cases.map { element ->
            val row = element.jsonObject
            DynamicTest.dynamicTest(row.getValue("name").jsonPrimitive.content) {
                val stream = RemoteDesktopAudioStreamDecoder()
                val packets = mutableListOf<RemoteDesktopAudioPacket>()
                val result = runCatching {
                    for (chunk in row.getValue("chunks").jsonArray) {
                        packets += stream.push(checkNotNull(HexCodec.decodeOrNull(chunk.jsonPrimitive.content)))
                    }
                }
                assertEquals(row["error"]?.jsonPrimitive?.content, result.exceptionOrNull()?.message)
                if (result.isFailure) {
                    assertThrows(IllegalArgumentException::class.java) { stream.push(frame(1)) }
                }
                val expected = row.getValue("packets").jsonArray
                assertEquals(expected.size, packets.size)
                for ((i, packet) in packets.withIndex()) {
                    val fields = expected[i].jsonObject
                    assertEquals(fields.getValue("flags").jsonPrimitive.content, packet.flags.toString())
                    assertEquals(fields.getValue("seq").jsonPrimitive.content, packet.seq.toString())
                    assertEquals(fields.getValue("timestampUs").jsonPrimitive.content, packet.timestampUs.toString())
                    assertEquals(fields.getValue("payload").jsonPrimitive.content, HexCodec.encode(packet.payload))
                }
            }
        }
    }

    @Test
    fun liveOpusConfigurationHasNoSeekOrSkip() {
        val csd = remoteDesktopOpusConfig()
        assertEquals("4f707573486561640102000080bb0000000000", HexCodec.encode(csd[0]))
        assertEquals(3, csd.size)
        for (bytes in csd.drop(1)) {
            assertEquals(8, bytes.size)
            assertEquals(0L, ByteBuffer.wrap(bytes).order(ByteOrder.nativeOrder()).long)
        }
    }

    private fun frame(seq: Int, level: Int = 10, flags: Int = 0) =
        ByteBuffer.allocate(17).put(1).put(flags.toByte()).putShort(1).putInt(seq)
            .putLong(0L).put(level.toByte()).array()

    private val played = mutableListOf<ShortArray>()
    private var resets = 0
    private val decoded = mutableListOf<Int>()
    private val buffer = RemoteDesktopAudioBuffer(object : RemoteDesktopAudioOutput {
        override fun decode(payload: ByteArray): ShortArray {
            val level = payload.single().toInt()
            decoded += level
            return ShortArray(1920) { (level * 100).toShort() }
        }
        override fun reset() { resets++ }
        override fun play(samples: ShortArray) { played.add(samples) }
        override fun close() = Unit
    })

    @Test
    fun prefillWrapGapAndRestart() {
        buffer.receive(frame(-1), 0)
        buffer.receive(frame(0), 20)
        buffer.receive(frame(-1), 21)
        buffer.tick()
        assertTrue(played.isEmpty())
        buffer.receive(frame(2), 60)
        repeat(4) { buffer.tick() }
        assertEquals(listOf(1000, 1000, 0, 1000), played.map { it[960].toInt() })
        assertEquals(0, played[1].last().toInt())
        assertEquals(0, played[3].first().toInt())
        buffer.receive(frame(3) + frame(4) + frame(5), 80)
        buffer.receive(frame(0, flags = 129), 5000)
        assertFalse(buffer.canPlay)
        assertEquals(1, resets)
        buffer.receive(frame(1) + frame(2), 5020)
        assertTrue(buffer.canPlay)
        assertEquals(60, buffer.targetMs)
    }

    @Test
    fun jitterGrowsToTwoHundredAndRecovers() {
        buffer.receive(frame(0), 0)
        buffer.receive(frame(1), 60)
        assertEquals(100, buffer.targetMs)
        buffer.receive(frame(2), 500)
        assertEquals(200, buffer.targetMs)
        for (i in 3..8) buffer.receive(frame(i), 500L + (i - 2) * 20)
        assertFalse(buffer.canPlay)
        buffer.receive(frame(9), 640)
        assertTrue(buffer.canPlay)
        for (i in 10..52) buffer.receive(frame(i), 500L + (i - 2) * 20)
        assertEquals(180, buffer.targetMs)
        repeat(20) { buffer.tick() }
        assertEquals(10, played.size)
    }

    @Test
    fun jitterDuringPlaybackFadesOutAndRefillsBeforeUnderrun() {
        for (i in 0..2) buffer.receive(frame(i), i * 20L)
        buffer.tick()
        buffer.receive(frame(3), 90)
        assertEquals(100, buffer.targetMs)
        buffer.tick()
        assertEquals(0, played.last().last().toInt())
        assertFalse(buffer.canPlay)
        for (i in 4..6) buffer.receive(frame(i), i * 20L + 30)
        assertTrue(buffer.canPlay)
        buffer.tick()
        assertEquals(0, played.last().first().toInt())
        assertTrue(buffer.canPlay)
    }

    private fun expectSpeech(levels: List<Int>) {
        repeat(12) { buffer.tick() }
        assertEquals(levels.map { it * 100 }, played.map { it[960].toInt() })
        assertFalse(buffer.canPlay)
    }

    @Test
    fun joinedBurstDropsQuietSecondFrameAndKeepsAllTenVoicedFrames() {
        val levels = listOf(8, 0) + (9..17)
        buffer.receive(levels.mapIndexed { index, level -> frame(index, level) }.reduce { a, b -> a + b }, 0)
        expectSpeech((8..17).toList())
        assertEquals(levels, decoded)
    }

    @Test
    fun separatePacketsPreferQuietEvenWhenJitterTargetIsFull() {
        val levels = listOf(8, 1) + (9..17)
        levels.forEachIndexed { index, level -> buffer.receive(frame(index, level), if (index == 0) 0L else 500L) }
        assertEquals(200, buffer.targetMs)
        expectSpeech((8..17).toList())
        assertEquals(levels, decoded)
    }

    @Test
    fun separateBurstDropsMissingPacketPaddingBeforeSpeech() {
        buffer.receive(frame(0, 8), 0)
        for (seq in 2..10) buffer.receive(frame(seq, seq + 7), 0)
        expectSpeech((8..17).toList())
        assertEquals((8..17).toList(), decoded)
    }

    @Test
    fun newestQuietPacketCannotDisplaceOlderSpeech() {
        for (seq in 0..9) buffer.receive(frame(seq, seq + 8), 0)
        buffer.receive(frame(10, 0), 0)
        expectSpeech((8..17).toList())
        assertEquals((8..17).toList() + 0, decoded)
    }

    @Test
    fun onlySpeechDropsOldestAndAdvancesDecoderInOrder() {
        for (seq in 0..10) buffer.receive(frame(seq, seq + 8), 0)
        expectSpeech((9..18).toList())
        assertEquals((8..18).toList(), decoded)
    }

    @Test
    fun catchesUpAtQuietFramesWithoutSpeedingUpSpeech() {
        buffer.receive(frame(0, 8) + frame(1, 0) + frame(2, 9) + frame(3, 0) + frame(4) + frame(5), 0)
        repeat(3) { buffer.tick() }
        assertEquals(listOf(800, 900, 0), played.map { it[960].toInt() })
    }
}
