package com.anzhiyu.yuyucode.android.ui.home.cards

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class HomeCardLayoutTest {
    @Test fun waitingBadgeScalesUpToThirtyPercent() {
        assertEquals(20f, waitingBadgeDiameter(1f))
        assertEquals(24f, waitingBadgeDiameter(1.2f))
        assertEquals(26f, waitingBadgeDiameter(2f))
    }
}
