package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.builtins.ListSerializer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.ZoneId
import java.util.Locale

class ProviderBalanceExpiryTest {
    private val nowMs = 1_798_200_000_000.0 // 2026-12-25T12:00:00Z
    private val futureMs = 1_798_740_000_000.0 // 2026-12-31T18:00:00Z
    private val pastMs = 1_796_126_400_000.0 // 2026-12-01T12:00:00Z
    private val utc = ZoneId.of("UTC")
    private val shanghai = ZoneId.of("Asia/Shanghai")

    @Test
    fun decodesOptionalExpiresAtField() {
        val raw = """
            [
              {"label":"加油包","amount":500,"currency":"credits","expiresAt":1798740000000},
              {"label":"组织资源包","amount":0,"currency":"credits","expiresAt":1796126400000},
              {"label":"Balance","amount":12.5,"currency":"USD"},
              {"label":"NullExpiry","amount":3,"currency":"USD","expiresAt":null}
            ]
        """.trimIndent()
        val decoded = ModelJson.decodeFromString(ListSerializer(ProviderBalance.serializer()), raw)
        assertEquals(4, decoded.size)
        assertEquals(futureMs, decoded[0].expiresAt)
        assertEquals(pastMs, decoded[1].expiresAt)
        assertNull(decoded[2].expiresAt)
        assertNull(decoded[3].expiresAt)
    }

    @Test
    fun formatsActiveExpiredAndAbsentExpiryDates() {
        val active = ProviderBalance(label = "加油包", amount = 500.0, currency = "credits", expiresAt = futureMs)
        assertEquals("Expires Dec 31, 2026", active.expiryNote(nowMs, Locale.US, utc))
        assertEquals("2026年12月31日 到期", active.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, utc))
        assertEquals("2027年1月1日 到期", active.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, shanghai))

        val expired = ProviderBalance(label = "组织资源包", amount = 0.0, currency = "credits", expiresAt = pastMs)
        assertEquals("Expired Dec 1, 2026", expired.expiryNote(nowMs, Locale.US, utc))
        assertEquals("已于 2026年12月1日 过期", expired.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, utc))

        val exactNow = ProviderBalance(label = "Boundary", amount = 10.0, currency = "credits", expiresAt = nowMs)
        assertEquals("Expired Dec 25, 2026", exactNow.expiryNote(nowMs, Locale.US, utc))

        val noExpiry = ProviderBalance(label = "Balance", amount = 10.0, currency = "USD")
        val zeroExpiry = ProviderBalance(label = "Balance", amount = 10.0, currency = "USD", expiresAt = 0.0)
        assertNull(noExpiry.expiryNote(nowMs, Locale.US, utc))
        assertNull(zeroExpiry.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, utc))
    }
}
