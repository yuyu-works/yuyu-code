package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.jsonObj
import java.nio.ByteBuffer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ComputerLiveTest {
    private val viewerId = "8b24c3c2-4a65-4c2a-b912-43a7b13a97d2"
    private val epoch = "fd563ab0-d1ca-4979-95e6-bf7f44de8b05"
    private val grant = "eb3b6e81-4202-414a-939d-8d6e538f7701"

    // Same 640 x 480 JPEG header as the host and iOS tests.
    private val jpeg = listOf(255, 216, 255, 224, 0, 4, 1, 2, 255, 192, 0, 11, 8, 1, 224, 2, 128, 1, 1, 17, 0, 255, 217)
        .map { it.toByte() }.toByteArray()
    private val header = jsonObj(
        "type" to "frame", "rev" to 2, "epoch" to epoch, "seq" to 1, "width" to 640, "height" to 480,
        "mime" to "image/jpeg", "bytes" to jpeg.size,
    )
    private val success = jsonObj("type" to "result", "id" to 1, "ok" to true, "controlId" to grant, "rev" to 3)

    private fun record(json: JsonObject): ByteArray {
        val data = json.toString().encodeToByteArray()
        return ByteBuffer.allocate(4 + data.size).putInt(data.size).put(data).array()
    }

    private fun command(data: ByteArray?): JsonObject {
        requireNotNull(data)
        assertEquals(data.size - 4, ByteBuffer.wrap(data).int)
        return Json.parseToJsonElement(data.decodeToString(4)) as JsonObject
    }

    private fun status(
        rev: Long,
        state: String = "streaming",
        viewer: String = viewerId,
        actions: List<String> = listOf("click", "type"),
    ) =
        requireNotNull(ComputerLiveStatus.fromJson(jsonObj(
            "type" to "computer.live.status", "requestId" to "req", "viewerId" to viewer,
            "rev" to rev, "state" to state, "retryable" to true, "actions" to actions,
        )))

    private fun image(rev: Long, seq: Long, target: String = epoch) =
        ComputerLiveFrame(rev, target, seq, 640, 480, jpeg.copyOf())

    private fun accepted(rev: Long = 3) = ComputerLiveResult(1, true, controlId = grant, rev = rev)

    @Test
    fun `decodes fragmented and coalesced records and preserves safe counters above 32 bits`() {
        val wire = record(header) + jpeg + record(success)
        val expected = listOf(image(2, 1), accepted())
        val decoder = ComputerLiveDecoder()
        assertEquals(expected, wire.flatMap { decoder.push(byteArrayOf(it)) })
        assertEquals(expected, decoder.push(wire))
        val large = 9_007_199_254_740_991L
        val packet = record(JsonObject(header + jsonObj("seq" to large))) + jpeg
        assertEquals(image(2, large), decoder.push(packet).single())
        assertFalse(image(2, 1).toString().contains(epoch))
        assertFalse(accepted().toString().contains(grant))
    }

    @Test
    fun `fails closed on invalid lengths UTF-8 JSON dimensions and grants`() {
        val malformed = mutableListOf(
            byteArrayOf(0, 0, 0, 0), byteArrayOf(0, 0, -128, 1), byteArrayOf(0, 0, 0, 1, -1),
            record(header) + ByteArray(jpeg.size),
            record(header) + jpeg.copyOf().also { it[it.lastIndex] = 0 },
            record(JsonObject(success + jsonObj("ok" to false))),
            record(JsonObject(success + jsonObj("ok" to "true"))),
            record(JsonObject(success + jsonObj("controlId" to "bad"))),
            record(JsonObject(success - "rev")),
        )
        for (change in listOf(
            "width" to 639, "width" to 1281, "height" to 0, "bytes" to 196609, "bytes" to 0,
            "mime" to "image/png", "epoch" to "0-0-0-0-0", "seq" to 0, "seq" to "1",
            "rev" to 9_007_199_254_740_992L, "v" to 2, "type" to "click",
        )) {
            malformed.add(record(JsonObject(header + jsonObj(change))) + jpeg)
        }
        for (bytes in malformed) {
            val decoder = ComputerLiveDecoder()
            assertThrows(ComputerLiveException::class.java) { decoder.push(bytes) }
            assertThrows(ComputerLiveException::class.java) { decoder.push(record(success)) }
        }
    }

    @Test
    fun `requires a displayed frame and an acknowledged new control revision`() {
        val viewer = ComputerLiveViewer("req")
        viewer.receive(status(1, "ready"))
        viewer.receive(image(2, 1))
        assertNull(viewer.frame)
        viewer.receive(status(2))
        assertEquals(image(2, 1), viewer.frame)
        assertNull(viewer.takeOver())
        assertEquals(jsonObj("type" to "ack", "seq" to 1, "epoch" to epoch), command(viewer.ack(image(2, 1))))
        assertNull(viewer.ack(image(2, 1)))
        assertEquals(jsonObj("type" to "takeOver", "id" to 1, "seq" to 1, "epoch" to epoch), command(viewer.takeOver()))
        assertTrue(viewer.pending)
        assertNull(viewer.takeOver())
        viewer.receive(accepted())
        assertTrue(viewer.hasControl)
        assertFalse(viewer.canClick)
        viewer.receive(image(3, 2))
        assertNull(viewer.frame)
        viewer.receive(status(3))
        assertFalse(viewer.canClick)
        assertNull(viewer.ack(image(2, 1)))
        assertNotNull(viewer.ack(image(3, 2)))
        assertTrue(viewer.canClick && viewer.canType)
        assertNull(viewer.click(1.0, 0.0))
        assertNull(viewer.click(0.0, Double.NaN))
        assertNull(viewer.click(-0.1, 0.5))
        assertNull(viewer.type(""))
        assertNull(viewer.type("\u9c7c".repeat(1366)))
        assertEquals(jsonObj(
            "type" to "click", "id" to 2, "epoch" to epoch, "seq" to 2, "controlId" to grant,
            "u" to 0.75, "v" to 0.5,
        ), command(viewer.click(0.75, 0.5)))
        assertNull(viewer.type("test"))
        viewer.receive(ComputerLiveResult(2, true))
        assertNull(viewer.type("test"))
        viewer.receive(image(3, 3))
        viewer.ack(image(3, 3))
        val text = "\u9c7c".repeat(1365) + "!"
        assertEquals(jsonObj(
            "type" to "type", "id" to 3, "epoch" to epoch, "seq" to 3, "controlId" to grant, "text" to text,
        ), command(viewer.type(text)))
        viewer.receive(ComputerLiveResult(3, false, "stale_frame"))
        assertFalse(viewer.canClick)
        assertEquals("stale_frame", viewer.reason)
        assertEquals(jsonObj("type" to "refresh"), command(viewer.refresh()))
        viewer.receive(image(3, 4))
        viewer.ack(image(3, 4))
        assertTrue(viewer.canClick)
        assertNull(viewer.reason)
    }

    private fun claiming() = ComputerLiveViewer("req").apply {
        receive(this@ComputerLiveTest.status(2))
        receive(image(2, 1))
        ack(image(2, 1))
        takeOver()
    }

    @Test
    fun `rejects stale or foreign status and never restores control after revocation`() {
        val viewer = claiming()
        viewer.receive(status(3))
        viewer.receive(image(3, 2))
        viewer.ack(image(3, 2))
        assertFalse(viewer.canType)
        viewer.receive(accepted())
        assertTrue(viewer.canType)
        assertTrue(viewer.receive(status(3)))
        assertFalse(viewer.receive(status(3, actions = emptyList())))
        assertFalse(viewer.receive(status(1)))
        assertFalse(viewer.receive(status(4, viewer = grant)))
        assertFalse(viewer.receive(image(2, 7)))
        assertFalse(viewer.receive(image(3, 1)))
        assertEquals(image(3, 2), viewer.frame)
        assertNotNull(viewer.type("test"))
        assertEquals(2L, viewer.pendingId)
        viewer.revoke()
        assertNull(viewer.pendingId)
        assertFalse(viewer.hasControl)
        assertFalse(viewer.receive(ComputerLiveResult(2, true)))
        viewer.receive(status(4, actions = emptyList()))
        assertFalse(viewer.receive(accepted()))
        assertNull(viewer.frame)
        assertFalse(viewer.controlling)
        viewer.receive(status(5, "ended"))
        assertFalse(viewer.receive(image(6, 8)))
        assertFalse(viewer.receive(status(6)))
        assertEquals(ComputerLiveStatus.State.ENDED, viewer.status?.state)
    }

    @Test
    fun `filters invalid metadata and binds late takeover replies to their original target`() {
        val denied = jsonObj(
            "type" to "computer.live.status", "requestId" to "req", "rev" to 1, "state" to "unavailable",
            "reason" to "forbidden", "retryable" to false,
        )
        assertEquals("forbidden", ComputerLiveStatus.fromJson(denied)?.reason)
        assertEquals("unknown", computerLiveReasonCode("untrusted details"))
        for (change in listOf(
            "state" to "ready", "viewerId" to "bad", "actions" to listOf("other"),
            "rev" to 1e80, "retryable" to "false",
        )) {
            assertNull(ComputerLiveStatus.fromJson(JsonObject(denied + jsonObj(change))))
        }
        assertFalse(ComputerLiveViewer("other").receive(status(2)))
        val viewer = claiming()
        viewer.receive(accepted(2))
        assertFalse(viewer.canTakeOver)
        assertEquals("stale_frame", viewer.reason)
        viewer.receive(image(2, 2))
        viewer.ack(image(2, 2))
        viewer.takeOver()
        viewer.receive(image(3, 3, viewerId))
        viewer.receive(status(3))
        viewer.ack(image(3, 3, viewerId))
        assertFalse(viewer.receive(ComputerLiveResult(2, true, controlId = grant, rev = 3)))
        assertFalse(viewer.hasControl)
        assertFalse(viewer.canClick)
    }
}
