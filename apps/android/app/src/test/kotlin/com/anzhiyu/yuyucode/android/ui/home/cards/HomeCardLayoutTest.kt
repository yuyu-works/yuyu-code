package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.ui.text.AnnotatedString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class HomeCardLayoutTest {
    @Test fun waitingBadgeScalesUpToThirtyPercent() {
        assertEquals(20f, waitingBadgeDiameter(1f))
        assertEquals(24f, waitingBadgeDiameter(1.2f))
        assertEquals(26f, waitingBadgeDiameter(2f))
    }

    @Test fun archiveSwipeUsesOnlyTheVisibleCardWidth() {
        assertEquals(336f * 0.62f, homeArchiveDistance(360, 12, 144f, 72f))
        assertEquals(homeArchiveDistance(336, 0, 144f, 72f), homeArchiveDistance(360, 12, 144f, 72f))
        assertEquals(144f + 72f * 0.45f, homeArchiveDistance(240, 12, 144f, 72f))
    }

    @Test fun narrowBotDetailDropsOnlyTheWholeTotal() {
        val full = AnnotatedString("9 running · 1 needs you · 46 chats")
        assertEquals(full, botDetailText(full, 240, 240))
        assertEquals("9 running · 1 needs you", botDetailText(full, 240, 239).text)
        assertEquals("46 chats", botDetailText(AnnotatedString("46 chats"), 90, 50).text)
    }
}
