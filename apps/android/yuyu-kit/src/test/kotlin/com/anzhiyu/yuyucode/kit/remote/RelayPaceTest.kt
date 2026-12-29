package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File
import kotlin.math.ceil

@OptIn(ExperimentalCoroutinesApi::class)
class RelayPaceTest {
    private fun JsonElement.rows(): List<List<Long>> = jsonArray.map { row ->
        row.jsonArray.map { it.jsonPrimitive.long }
    }

    @TestFactory
    fun sharedTraces(): List<DynamicTest> {
        val file = File("../../../src/shared/remote/relay-pace-vectors.json")
        val cases = Json.parseToJsonElement(file.readText()).jsonObject.getValue("cases").jsonArray
        return cases.map { element ->
            val trace = element.jsonObject
            DynamicTest.dynamicTest(trace.getValue("name").jsonPrimitive.content) {
                runTest {
                    val line = trace.getValue("line").rows()
                    val pieces = mutableListOf<List<Long>>()
                    val delays = mutableListOf<Long>()
                    var free = 0.0
                    lateinit var queue: UploadQueue
                    queue = UploadQueue(Any(), this, { currentTime }, true, ConnectionPings()) {
                        val wait = ceil(maxOf(0.0, free - currentTime)).toLong() + 40
                        delays += wait
                        launch {
                            delay(wait)
                            queue.pong(null, null)
                        }
                        true
                    }
                    for ((id, upload) in trace.getValue("uploads").rows().withIndex()) {
                        val (start, size) = upload
                        delay(start - currentTime)
                        queue.run(id, 1) { null }
                        var left = size.toInt()
                        while (left > 0) {
                            val bytes = queue.acquire(id, left)
                            assertTrue(bytes in 1..left)
                            pieces.add(listOf(currentTime, bytes.toLong()))
                            left -= bytes

                            // Drain this piece across as many rate changes or pauses as it spans.
                            free = maxOf(free, currentTime.toDouble())
                            var remaining = bytes.toDouble()
                            while (remaining > 0) {
                                val i = line.indexOfLast { it.first() <= free }
                                val rate = line[i].last()
                                val until = line.getOrNull(i + 1)?.first()?.toDouble() ?: Double.POSITIVE_INFINITY
                                val sent = minOf(remaining, (until - free) * rate)
                                remaining -= sent
                                free = if (remaining > 0) until else free + sent / rate
                            }
                        }
                        queue.posted(id)
                        queue.release(id)
                    }
                    queue.close()
                    assertEquals(trace.getValue("pieces").rows(), pieces)
                    assertEquals(trace.getValue("delays").jsonArray.map { it.jsonPrimitive.long }, delays)
                }
            }
        }
    }

    @Test
    fun `the joined tier controls both frame size and ping traffic`() = runTest {
        val relay = HostReach.Relay("https://example.org", null)
        val main = relay.pacesUploads(3, null) { CloudRelayTier.MAIN }
        val paid = relay.pacesUploads(3, RelayGroup.OFFICIAL) { CloudRelayTier.COMMUNITY }
        val knownPaid = relay.pacesUploads(3, null) { CloudRelayTier.OFFICIAL }
        val old = relay.pacesUploads(2, RelayGroup.COMMUNITY) { CloudRelayTier.COMMUNITY }
        val direct = HostReach.Direct(DirectAddress("192.0.2.1", 8080)).pacesUploads(3, null) { error("direct") }
        for (paced in listOf(main, paid, knownPaid, old, direct)) {
            assertFalse(paced)
            val queue = UploadQueue(Any(), this, { currentTime }, paced, ConnectionPings()) { error("unexpected ping") }
            queue.run(1, 1) { null }
            assertEquals(65512, queue.acquire(1, 65513))
            assertEquals(1, queue.acquire(1, 1))
            assertEquals(0L, currentTime)
            queue.close()
        }
        assertTrue(relay.pacesUploads(3, null) { CloudRelayTier.COMMUNITY })
        assertTrue(relay.copy(own = true).pacesUploads(3, null) { error("own") })
    }

    @Test
    fun `a previous socket owner and an earlier keepalive cannot answer an upload probe`() = runTest {
        val probes = ConnectionPings()
        val first = UploadQueue(Any(), this, { currentTime }, true, probes) { true }
        first.run(1, 1) { null }
        first.acquire(1, 100_000)
        first.close()
        assertEquals(0, first.acquire(1, 100_000))

        val queue = UploadQueue(Any(), this, { currentTime }, true, probes) { true }
        val times = PathTimes { currentTime }
        val path = PathPings(times, "relay", { currentTime }, { true }, { _, _ -> }, {})
        queue.ping(path)
        queue.run(2, 1) { null }
        queue.acquire(2, 100_000)
        launch {
            delay(10)
            queue.pong(path, null)
            delay(10)
            queue.pong(path, null)
        }
        assertEquals(8185, queue.acquire(2, 100_000))
        assertEquals(8185, queue.acquire(2, 100_000))
        assertEquals(98L, currentTime)
        queue.pong(path, null)
        assertEquals(16377, queue.acquire(2, 100_000))
        queue.close()
    }

    @Test
    fun `upload probes never count as path samples and a concurrent keepalive is held`() = runTest {
        val times = PathTimes { currentTime }
        val queue = UploadQueue(Any(), this, { currentTime }, true, ConnectionPings()) { true }
        lateinit var path: PathPings
        path = PathPings(times, "relay", { currentTime }, { queue.ping(path) }, { _, _ -> }, {})
        queue.run(1, 1) { null }
        queue.acquire(1, 100_000)
        path.ping()
        delay(150)
        queue.pong(path, null)
        delay(20)
        queue.pong(path, null)
        assertNull(times.rtt("relay"))
        queue.release(1)
        delay(PathPings.HOLD_MS + 1)
        path.ping()
        delay(25)
        queue.pong(path, null)
        assertEquals(25.0, times.rtt("relay"))
        queue.close()
    }

    @Test
    fun `a long drain reduces the next piece even without a ping reply during the wait`() {
        val rate = RelayPace()
        rate.take(100_000, 0) { rate.pinged(0) }
        rate.answered(40)
        rate.drained(262_144, 100, 10_100)
        assertEquals(2041, rate.take(100_000, 10_100) {})
    }
}
