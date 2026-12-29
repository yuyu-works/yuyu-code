package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class SubscriptionNotificationsTest {
    @Test
    fun `hide the preference on the release that stores it without sending reminders`() {
        for (enabled in listOf(true, false)) {
            val choices = NotificationChoices(subscriptionExpiry = enabled)
            for (version in listOf("0.2.14", "0.2.15", "0.2.16", "0.2.17", "v0.2.17", "0.2.17+2550")) {
                assertNull(choices.subscriptionExpirySwitch(version))
            }
            for (version in listOf("0.0.0", null, "0.2.18", "0.2.19")) {
                assertEquals(enabled, choices.subscriptionExpirySwitch(version))
            }
        }
    }

    @Test
    fun `a missing preference never enables the switch`() {
        val choices = NotificationChoices()
        for (version in listOf("0.2.14", "0.2.15", "0.2.16", "0.2.17", "0.0.0", null, "0.2.18")) {
            assertNull(choices.subscriptionExpirySwitch(version))
        }
    }
}
