package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.dashboardUsageTotal
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.UsageCalendar
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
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
}
