package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.applying
import com.anzhiyu.yuyucode.kit.push.masterOffUpdate
import com.anzhiyu.yuyucode.kit.push.masterOnUpdate
import com.anzhiyu.yuyucode.kit.push.rememberedAlertKindsBeforeMasterOff
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class PlanLimitNotificationsTest {
    @Test
    fun `an unreported plan limit is offered off only on a known supported computer`() {
        val choices = NotificationChoices()
        for (version in listOf("0.2.14", "v0.2.14+100", "0.2.18", "0.2.19-beta", "1.0.0")) {
            assertEquals(false, choices.planLimitsSwitch(version))
        }
        for (version in listOf(null, "", "unknown", "0.0.0", "0.0.0-dev", "0.2", "0.2.13")) {
            assertNull(choices.planLimitsSwitch(version))
            for (value in listOf(false, true)) {
                assertEquals(value, choices.copy(planLimits = value).planLimitsSwitch(version))
            }
        }
    }

    @Test
    fun `offering the switch keeps an unset preference out of both master updates`() {
        val choices = NotificationChoices()
        assertEquals(false, choices.planLimitsSwitch("0.2.14"))
        val remembered = choices.rememberedAlertKindsBeforeMasterOff()
        val off = choices.masterOffUpdate()
        val on = choices.applying(off).masterOnUpdate(remembered)
        for (update in listOf(off, on)) {
            assertFalse("planLimits" in requireNotNull(update.toJson().obj("choices")))
        }
    }
}
