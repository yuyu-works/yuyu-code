package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class SessionCostTest {

    private fun usage(cost: String): SessionUsage =
        Json.decodeFromString(SessionUsage.serializer(), """{"used":1,"size":2,"cost":$cost}""")

    @Test
    fun listsEveryCurrencyWithoutAddingThem() {
        val cost = usage("""{"amount":1.25,"currency":"CNY","others":[{"currency":"USD","amount":0.5}]}""")
        assertEquals("\u2248 ¥1.250 + $0.500", cost.billedCost(subscribed = false)?.formatted())
    }

    @Test
    fun aSubscriptionSeesOnlyAProvidersOwnPrices() {
        val custom = usage("""{"amount":1.25,"currency":"CNY","custom":true}""")
        assertEquals("\u2248 ¥1.250", custom.billedCost(subscribed = true)?.formatted())
        val reported = usage("""{"amount":1.25,"currency":"USD"}""")
        assertNull(reported.billedCost(subscribed = true))
        assertEquals("\u2248 $1.250", reported.billedCost(subscribed = false)?.formatted())
    }
}
