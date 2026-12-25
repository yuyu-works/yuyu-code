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
              {"label":"Add-on credits","amount":500,"currency":"credits","expiresAt":1798740000000},
              {"label":"Org resource pack","amount":0,"currency":"credits","expiresAt":1796126400000},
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
        val active = ProviderBalance(label = "Add-on credits", amount = 500.0, currency = "credits", expiresAt = futureMs)
        assertEquals("Expires Dec 31, 2026", active.expiryNote(nowMs, Locale.US, utc))
        assertEquals("2026年12月31日 到期", active.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, utc))
        assertEquals("2027年1月1日 到期", active.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, shanghai))

        val expired = ProviderBalance(label = "Org resource pack", amount = 0.0, currency = "credits", expiresAt = pastMs)
        assertEquals("Expired Dec 1, 2026", expired.expiryNote(nowMs, Locale.US, utc))
        assertEquals("已于 2026年12月1日 过期", expired.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, utc))

        val exactNow = ProviderBalance(label = "Balance", amount = 10.0, currency = "credits", expiresAt = nowMs)
        assertEquals("Expired Dec 25, 2026", exactNow.expiryNote(nowMs, Locale.US, utc))

        val noExpiry = ProviderBalance(label = "Balance", amount = 10.0, currency = "USD")
        val zeroExpiry = ProviderBalance(label = "Balance", amount = 10.0, currency = "USD", expiresAt = 0.0)
        assertNull(noExpiry.expiryNote(nowMs, Locale.US, utc))
        assertNull(zeroExpiry.expiryNote(nowMs, Locale.SIMPLIFIED_CHINESE, utc))
    }

    @Test
    fun translatesDesktopBalanceLabelsAndPreservesUnknownNames() {
        val expected = listOf(
            Triple("Balance", "Balance", "余额"),
            Triple("Prepaid balance", "Prepaid balance", "预付余额"),
            Triple("Extra usage", "Extra usage", "额外用量"),
            Triple("Add-on credits", "Add-on credits", "加购积分"),
            Triple("Org resource pack", "Org resource pack", "组织资源包"),
            Triple("Dedicated credits", "Dedicated credits", "专属积分"),
            Triple("Workspace AI Credits", "Workspace AI Credits", "Workspace AI 积分"),
            Triple("Recharge balance", "Recharge balance", "充值余额"),
            Triple("Bonus balance", "Bonus balance", "赠送余额"),
            Triple("Bonus credits", "Bonus credits", "赠送积分"),
            Triple("Paid overage on", "Paid overage on · charges so far", "已开启超额付费 · 目前费用"),
        )
        for ((raw, en, zh) in expected) {
            assertEquals(zh, localizedBalanceLabel(raw, Locale.SIMPLIFIED_CHINESE))
            assertEquals(en, localizedBalanceLabel(raw, Locale.US))
        }
        assertEquals("G1 credits", localizedBalanceLabel("G1 credits", Locale.SIMPLIFIED_CHINESE))
        assertEquals("G1 credits", localizedBalanceLabel("G1 credits", Locale.US))
    }

    @Test
    fun localizesBalanceUnitsAndFormatsAmountsLikeDesktopPlanBalance() {
        val addOn = ProviderBalance(label = "Add-on credits", amount = 500.0, currency = "credits", expiresAt = futureMs)
        assertEquals("加购积分", addOn.localizedLabel(Locale.SIMPLIFIED_CHINESE))
        assertEquals("500 积分", addOn.formattedAmount(Locale.SIMPLIFIED_CHINESE))
        assertEquals("Add-on credits", addOn.localizedLabel(Locale.US))
        assertEquals("500 credits", addOn.formattedAmount(Locale.US))

        val requests = ProviderBalance(label = "Extra usage", amount = 1200.0, currency = "requests")
        assertEquals("1,200 高级请求", requests.formattedAmount(Locale.SIMPLIFIED_CHINESE))
        assertEquals("1,200 premium requests", requests.formattedAmount(Locale.US))

        val custom = ProviderBalance(label = "G1 credits", amount = 12.5, currency = "tokens")
        assertEquals("12.5 tokens", custom.formattedAmount(Locale.SIMPLIFIED_CHINESE))
        assertEquals("12.5 tokens", custom.formattedAmount(Locale.US))

        val threeLetterNonCurrency = ProviderBalance(label = "Custom", amount = 500.0, currency = "pts")
        assertEquals("500 pts", threeLetterNonCurrency.formattedAmount(Locale.SIMPLIFIED_CHINESE))

        val usd = ProviderBalance(label = "Balance", amount = 12.5, currency = "USD")
        assertEquals("$12.50", usd.formattedAmount(Locale.US))
    }
}
