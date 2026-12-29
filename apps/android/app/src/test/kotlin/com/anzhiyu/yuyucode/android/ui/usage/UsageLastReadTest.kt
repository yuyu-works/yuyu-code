package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.PlanStatus
import java.time.Instant
import java.time.ZoneId
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class UsageLastReadTest {
    private val previousLocale = YuyuStrings.currentLocale
    private val zone = ZoneId.of("Asia/Shanghai")
    private fun at(value: String) = Instant.parse(value).toEpochMilli().toDouble()

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun `the phone's midnight changes the date label even within the same UTC day`() {
        val read = at("2026-12-29T06:30:00Z")
        val before = at("2026-12-29T15:59:59Z")
        val after = at("2026-12-29T16:00:00Z")
        for (locale in listOf("zh", "en")) {
            YuyuStrings.currentLocale = locale
            val sameDay = UsageReadClock(before, zone, use24 = true)
            val nextDay = UsageReadClock(after, zone, use24 = true)
            val zh = locale == "zh"
            assertEquals(if (zh) "上次读取 14:30" else "Last read 14:30", sameDay.lastRead(read, offline = false))
            assertEquals(if (zh) "已离线 · 上次读取 14:30" else "Offline · Last read 14:30",
                sameDay.lastRead(read, offline = true))
            assertEquals(if (zh) "上次读取 12-29 14:30" else "Last read Dec 29, 14:30",
                nextDay.lastRead(read, offline = false))
            assertEquals(if (zh) "已离线 · 上次读取 12-29 14:30" else "Offline · Last read Dec 29, 14:30",
                nextDay.lastRead(read, offline = true))
        }
    }

    @Test
    fun `the clock follows the system hour cycle and the app language`() {
        val now = at("2027-01-03T00:00:00Z")
        val read = at("2027-01-02T06:30:00Z")
        YuyuStrings.currentLocale = "zh"
        assertEquals("上次读取 01-02 下午2:30", UsageReadClock(now, zone, use24 = false).lastRead(read, offline = false))
        YuyuStrings.currentLocale = "en"
        val clock = UsageReadClock(now, zone, use24 = false)
        assertEquals("Last read Jan 2, 2:30 PM", clock.lastRead(read, offline = false))
        assertEquals("Last read 12:00 AM", clock.lastRead(at("2027-01-02T16:00:00Z"), offline = false))
    }

    @Test
    fun `a merged plan uses the computer that supplied the reading`() {
        YuyuStrings.currentLocale = "en"
        val now = at("2026-12-29T06:30:00Z")
        val clock = UsageReadClock(now, zone, use24 = true)
        val a = PlanCardHostRef("a", "Mac", null, "codex", "Codex", null, true, true, false, false)
        val b = a.copy(hostId = "b", isOnline = false)
        val plan = PlanCardItem(
            cardKey = "plan", agentId = "codex", title = "Codex", subtitle = null, planTier = null,
            limits = emptyList(), balances = emptyList(), resets = null, readAt = now,
            primaryHostId = "b", hosts = listOf(a, b), status = PlanStatus(), harness = "codex",
        )
        assertEquals("Offline · Last read 14:30", plan.lastRead(clock))
        assertEquals("Last read 14:30", plan.copy(primaryHostId = "a").lastRead(clock))
        assertNull(plan.copy(readAt = null).lastRead(clock))
    }
}
