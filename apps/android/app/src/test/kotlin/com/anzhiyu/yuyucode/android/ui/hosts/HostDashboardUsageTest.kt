package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.dashboardUsageTotal
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import com.anzhiyu.yuyucode.kit.model.UsageTotal
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class HostDashboardUsageTest {
    @Test
    fun dashboardDropsYesterdayEvenWhenTheReadFinishesAfterMidnight() = runTest {
        val calendar = UsageCalendar()
        val day = calendar.day(1_766_001_000_000.0)
        val midnight = calendar.addDays(1, day)
        var now = midnight - 1
        val client = HostClient(object : HostChannel {
            override val events = emptyFlow<HostEvent>()
            override suspend fun request(method: String, params: JsonObject) = when (method) {
                "usage.total" -> {
                    now = midnight
                    YuyuJson.parseToJsonElement("""{"total":42}""")
                }
                else -> error("unexpected method $method")
            }
        })

        val reading = day to requireNotNull(client.dashboardUsageTotal(day, now))
        assertEquals(42L, reading.dashboardTotalAt(midnight - 1)?.total)
        assertNull(reading.dashboardTotalAt(now))
    }

    @Test
    fun dashboardUsageUsesUsageCalendarBoundsAndRereadsAfterMidnight() = runTest {
        val calendar = UsageCalendar(ZoneId.of("America/New_York"))
        val day1 = calendar.day(1_766_001_000_000.0)
        val day2 = calendar.addDays(1, day1)
        val day3 = calendar.addDays(1, day2)
        var now = day2.toLong() - 5_000L
        val requestedRanges = mutableListOf<Pair<Double, Double>>()
        val readings = mutableListOf<Pair<Double, UsageTotal>?>()
        val client = HostClient(object : HostChannel {
            override val events = emptyFlow<HostEvent>()
            override suspend fun request(method: String, params: JsonObject) = when (method) {
                "usage.total" -> {
                    val from = params.getValue("from").jsonPrimitive.double
                    val to = params.getValue("to").jsonPrimitive.double
                    requestedRanges += from to to
                    val total = if (from == day1) 42 else 7
                    YuyuJson.parseToJsonElement("""{"total":$total}""")
                }
                else -> error("unexpected method $method")
            }
        })

        var waits = 0
        try {
            collectDashboardTodayUsage(
                calendar = calendar,
                nowMs = { now },
                waitMs = { ms ->
                    waits += 1
                    if (waits == 1) {
                        assertEquals(5_000L, ms)
                        now += ms
                    } else {
                        throw CancellationException("stop after day 2")
                    }
                },
                fetch = { from, to -> client.dashboardUsageTotal(from, to) },
                onReading = { readings += it },
            )
        } catch (_: CancellationException) {
            // Expected termination after second day load.
        }

        assertEquals(listOf(day1 to day2, day2 to day3), requestedRanges)
        assertEquals(3, readings.size)
        assertEquals(day1, readings[0]?.first)
        assertEquals(42L, readings[0]?.second?.total)
        assertNull(readings[1])
        assertEquals(day2, readings[2]?.first)
        assertEquals(7L, readings[2]?.second?.total)
    }

    @Test
    fun dashboardUsageDropsLateReplyArrivingAfterMidnightAndLoadsNewDay() = runTest {
        val calendar = UsageCalendar(ZoneId.of("UTC"))
        val day1 = calendar.day(1_766_001_000_000.0)
        val day2 = calendar.addDays(1, day1)
        val day3 = calendar.addDays(1, day2)
        var now = day2.toLong() - 1L
        val requestedRanges = mutableListOf<Pair<Double, Double>>()
        val readings = mutableListOf<Pair<Double, UsageTotal>?>()
        val client = HostClient(object : HostChannel {
            override val events = emptyFlow<HostEvent>()
            override suspend fun request(method: String, params: JsonObject) = when (method) {
                "usage.total" -> {
                    val from = params.getValue("from").jsonPrimitive.double
                    val to = params.getValue("to").jsonPrimitive.double
                    requestedRanges += from to to
                    if (from == day1) {
                        now = day2.toLong()
                        YuyuJson.parseToJsonElement("""{"total":42}""")
                    } else {
                        YuyuJson.parseToJsonElement("""{"total":9}""")
                    }
                }
                else -> error("unexpected method $method")
            }
        })

        try {
            collectDashboardTodayUsage(
                calendar = calendar,
                nowMs = { now },
                waitMs = { throw CancellationException("stop after day 2") },
                fetch = { from, to -> client.dashboardUsageTotal(from, to) },
                onReading = { readings += it },
            )
        } catch (_: CancellationException) {
            // Expected termination once day 2 reading settles.
        }

        assertEquals(listOf(day1 to day2, day2 to day3), requestedRanges)
        assertEquals(2, readings.size)
        assertNull(readings[0])
        assertEquals(day2, readings[1]?.first)
        assertEquals(9L, readings[1]?.second?.total)
    }
}
