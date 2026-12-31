package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.remote.HexCodec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File

class RemoteDesktopClipTest {
    @TestFactory
    fun sharedVectors(): List<DynamicTest> {
        val file = File("../../../src/shared/remote/rd-clip-vectors.json")
        return Json.parseToJsonElement(file.readText()).jsonArray.map { element ->
            val row = element.jsonObject
            DynamicTest.dynamicTest(row.getValue("name").jsonPrimitive.content) {
                val decoder = ClipDecoder()
                val events = mutableListOf<String>()
                val result = runCatching {
                    for (chunk in row.getValue("chunks").jsonArray) {
                        val bytes = checkNotNull(HexCodec.decodeOrNull(chunk.jsonPrimitive.content))
                        events += decoder.push(bytes).map { it.kind.toString() + ":" + it.id }
                    }
                }
                assertEquals(row["invalid"]?.jsonPrimitive?.content == "true", result.isFailure)
                if (result.isSuccess) assertEquals(row.getValue("events").jsonArray.map { it.jsonPrimitive.content }, events)
            }
        }
    }

    @Test
    fun offerAcceptsUnsignedIdsAndChecksDimensionsBeforeAllocation() {
        val info = ClipImage("image/png", 8000, 5000)
        val offer = ClipFrame.offer(0xffffffffL, info, CLIP_MAX_BYTES, paste = true)
        val decoder = ClipDecoder()
        val frame = offer.encode().flatMap { decoder.push(byteArrayOf(it)) }.single()
        assertTrue(frame.paste)
        assertEquals(0xffffffffL, frame.id)
        assertEquals(info, frame.image())
        assertNull(frame.copy(value = CLIP_MAX_BYTES + 1L).image())
        assertNull(frame.copy(value = 0).image())
        for (bad in listOf(info.copy(width = 8001), info.copy(height = 0), info.copy(mime = "image/gif"))) {
            assertNull(ClipFrame.offer(1, bad, 1, false).image())
        }
    }

    @Test
    fun movingVideoPaysForAtMostThreeOfTenBytes() {
        var now = 0L
        val pace = ClipPace { now }
        assertTrue(pace.allow(8080))
        pace.picture(70000)
        assertFalse(pace.allow(30001))
        assertTrue(pace.allow(30000))
        assertFalse(pace.allow(1))
        pace.picture(1000000)
        assertFalse(pace.allow(32769))
        now = 301
        assertTrue(pace.allow(32769))
        pace.picture(7)
        assertFalse(pace.allow(4))
        assertTrue(pace.allow(3))
    }
}
