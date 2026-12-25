package com.anzhiyu.yuyucode.android.ui.overview

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException

class OverviewDecisionNoteDeliveryTest {

    @Test
    fun `allowed note queues then steers without sending now`() = runTest {
        val channel = FixtureChannel()
            .handle("sessions.queue") { buildJsonObject { put("itemId", "q-allow") } }
            .respondOk("sessions.steer")
            .respondOk("sessions.sendNow")

        val result = deliverOverviewDecisionNote(HostClient(channel), "s-1", "  please continue  ", allows = true)

        assertTrue(result.delivered)
        assertNull(result.pendingItemId)
        assertEquals(listOf("sessions.queue", "sessions.steer"), channel.recorded.map { it.method })
        val queue = channel.recorded.first().params!!.jsonObject
        assertEquals("s-1", queue["sessionId"]!!.jsonPrimitive.content)
        assertEquals("please continue", queue["content"]!!.jsonArray.single().jsonObject["text"]!!.jsonPrimitive.content)
    }

    @Test
    fun `rejected note queues then sends now`() = runTest {
        val channel = FixtureChannel()
            .handle("sessions.queue") { buildJsonObject { put("itemId", "q-deny") } }
            .respondOk("sessions.sendNow")
            .respondOk("sessions.steer")

        val result = deliverOverviewDecisionNote(HostClient(channel), "s-1", "please stop", allows = false)

        assertTrue(result.delivered)
        assertEquals(listOf("sessions.queue", "sessions.sendNow"), channel.recorded.map { it.method })
        assertEquals("q-deny", channel.recorded.last().params!!.jsonObject["itemId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `busy or restricted steer leaves the allowed note queued without failure`() = runTest {
        for (code in listOf("busy", "restricted")) {
            val channel = FixtureChannel()
                .handle("sessions.queue") { buildJsonObject { put("itemId", "q-$code") } }
                .handle("sessions.steer") { throw HostRpcException(code, code) }

            val result = deliverOverviewDecisionNote(HostClient(channel), "s-1", "note", allows = true)

            assertTrue(result.delivered, code)
            assertEquals(listOf("sessions.queue", "sessions.steer"), channel.recorded.map { it.method }, code)
        }
    }

    @Test
    fun `allow and deny notes are delivered when dispatch returns not_found`() = runTest {
        for (allows in listOf(true, false)) {
            val method = if (allows) "sessions.steer" else "sessions.sendNow"
            val channel = FixtureChannel()
                .handle("sessions.queue") { buildJsonObject { put("itemId", "q-not-found") } }
                .handle(method) { throw HostRpcException("not_found", "The note is no longer queued") }

            val result = deliverOverviewDecisionNote(HostClient(channel), "s-1", "note", allows)

            assertTrue(result.delivered, method)
            assertEquals(1, channel.recorded.count { it.method == "sessions.queue" }, method)
            assertEquals(1, channel.recorded.count { it.method == method }, method)
        }
    }

    @Test
    fun `retry treats not_found as delivered without queueing the note again`() = runTest {
        for (allows in listOf(true, false)) {
            var dispatchCount = 0
            val method = if (allows) "sessions.steer" else "sessions.sendNow"
            val channel = FixtureChannel()
                .handle("sessions.queue") { buildJsonObject { put("itemId", "q-retry-not-found") } }
                .handle(method) {
                    dispatchCount += 1
                    if (dispatchCount == 1) throw HostRpcException("offline", "Host unreachable")
                    throw HostRpcException("not_found", "The note is no longer queued")
                }

            val first = deliverOverviewDecisionNote(HostClient(channel), "s-1", "note", allows)
            assertFalse(first.delivered, method)
            assertEquals("q-retry-not-found", first.pendingItemId, method)

            val retry = deliverOverviewDecisionNote(
                HostClient(channel), "s-1", "note", allows, pendingItemId = first.pendingItemId,
            )

            assertTrue(retry.delivered, method)
            assertEquals(1, channel.recorded.count { it.method == "sessions.queue" }, method)
            assertEquals(2, channel.recorded.count { it.method == method }, method)
        }
    }

    @Test
    fun `a failed dispatch retries its existing queue item without adding a second note`() = runTest {
        var failSteer = true
        val channel = FixtureChannel()
            .handle("sessions.queue") { buildJsonObject { put("itemId", "q-retry") } }
            .handle("sessions.steer") {
                if (failSteer) throw HostRpcException("offline", "Host unreachable")
                JsonNull
            }

        val first = deliverOverviewDecisionNote(HostClient(channel), "s-1", "note", allows = true)
        assertFalse(first.delivered)
        assertEquals("q-retry", first.pendingItemId)

        failSteer = false
        val retry = deliverOverviewDecisionNote(
            HostClient(channel),
            "s-1",
            "note",
            allows = true,
            pendingItemId = first.pendingItemId,
        )

        assertTrue(retry.delivered)
        assertEquals(1, channel.recorded.count { it.method == "sessions.queue" })
        assertEquals(2, channel.recorded.count { it.method == "sessions.steer" })
    }

    @Test
    fun `a queue retry reuses its request id when the first receipt is lost`() = runTest {
        var failQueue = true
        val channel = FixtureChannel()
            .handle("sessions.queue") {
                if (failQueue) throw HostRpcException("offline", "Queue receipt was lost")
                buildJsonObject { put("itemId", "q-retry") }
            }
            .respondOk("sessions.steer")

        val first = deliverOverviewDecisionNote(HostClient(channel), "s-1", "note", allows = true)
        assertFalse(first.delivered)
        assertNull(first.pendingItemId)
        val requestId = first.pendingRequestId ?: error("A failed queue must retain its request ID")

        failQueue = false
        val retry = deliverOverviewDecisionNote(
            HostClient(channel),
            "s-1",
            "note",
            allows = true,
            pendingRequestId = requestId,
        )

        assertTrue(retry.delivered)
        assertEquals(2, channel.recorded.count { it.method == "sessions.queue" })
        assertEquals(
            channel.recorded.filter { it.method == "sessions.queue" }
                .map { it.params["requestId"]!!.jsonPrimitive.content },
            listOf(requestId, requestId),
        )
    }
}
