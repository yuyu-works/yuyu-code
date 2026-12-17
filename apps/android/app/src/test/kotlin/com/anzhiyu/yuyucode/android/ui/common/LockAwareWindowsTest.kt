package com.anzhiyu.yuyucode.android.ui.common

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class LockAwareWindowsTest {
    @Test
    fun `a dialog keeps a margin where the platform's 320dp fills the screen`() {
        assertEquals(272, dialogMaxWidthDp(320))
        assertEquals(312, dialogMaxWidthDp(360))
    }
}
