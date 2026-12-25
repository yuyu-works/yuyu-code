package com.anzhiyu.yuyucode.kit.model

import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class OutputSpeedTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun computesGenerationSpeedMatchingSharedRules() {
        val sample = OutputSpeed.Sample(
            tokens = 371L,
            ms = 9_900.0,
            approx = false,
            firstTokenMs = 7_000.0,
            streamedTokens = 371L,
        )
        val rate = OutputSpeed.generationSpeed(sample)
        assertNotNull(rate)
        assertEquals(128, rate!!.roundToInt())
        assertTrue(abs(rate - (371.0 * 1000.0 / 2_900.0)) < 1e-9)
        assertEquals(rate, sample.generationSpeed())
    }

    @Test
    fun hidesGenerationSpeedWhenStreamedTokensMissingOrThresholdsFail() {
        assertNull(
            OutputSpeed.generationSpeed(
                OutputSpeed.Sample(tokens = 371L, ms = 9_900.0, firstTokenMs = 7_000.0),
            ),
        )
        assertNull(
            OutputSpeed.generationSpeed(
                OutputSpeed.Sample(
                    tokens = 371L,
                    ms = 9_900.0,
                    firstTokenMs = 7_000.0,
                    streamedTokens = 49L,
                ),
            ),
        )
        assertNull(
            OutputSpeed.generationSpeed(
                OutputSpeed.Sample(
                    tokens = 371L,
                    ms = 7_499.0,
                    firstTokenMs = 7_000.0,
                    streamedTokens = 371L,
                ),
            ),
        )
        assertNull(
            OutputSpeed.generationSpeed(
                OutputSpeed.Sample(
                    tokens = 1_000L,
                    ms = 10_000.0,
                    firstTokenMs = 1_000.0,
                    streamedTokens = 50L,
                ),
            ),
        )
        assertNull(
            OutputSpeed.generationSpeed(
                OutputSpeed.Sample(tokens = 371L, ms = 9_900.0, streamedTokens = 371L),
            ),
        )
    }

    @Test
    fun decodesNewerAndOlderHostPayloadsAndAveragesFirstToken() {
        val newer = json.decodeFromString(
            OutputSpeed.serializer(),
            """{
                "basis": "overall",
                "last": { "tokens": 371, "ms": 9900, "approx": false, "firstTokenMs": 7000, "streamedTokens": 371 },
                "recent": [{ "rate": 37.5, "approx": false, "tokens": 371 }],
                "turn": { "tokens": 371, "ms": 9900, "requests": 1, "approx": 0, "since": 1000 },
                "session": { "tokens": 1200, "ms": 24000, "requests": 3, "approx": 0 },
                "firstToken": { "ms": 15000, "requests": 3 }
            }""",
        )
        assertEquals(371L, newer.last.streamedTokens)
        assertEquals(OutputSpeed.FirstTokenTotals(ms = 15_000.0, requests = 3L), newer.firstToken)
        assertEquals(5_000.0, newer.firstToken?.averageMs)
        assertNull(OutputSpeed.FirstTokenTotals(ms = 15_000.0, requests = 0L).averageMs)

        val older = json.decodeFromString(
            OutputSpeed.serializer(),
            """{
                "last": { "tokens": 371, "ms": 9900, "approx": false, "firstTokenMs": 7000 },
                "recent": [{ "rate": 37.5, "approx": false }],
                "turn": { "tokens": 371, "ms": 9900, "requests": 1, "approx": 0 },
                "session": { "tokens": 371, "ms": 9900, "requests": 1, "approx": 0 }
            }""",
        )
        assertNull(older.last.streamedTokens)
        assertNull(older.firstToken)
        assertNull(older.last.generationSpeed())
    }
}
