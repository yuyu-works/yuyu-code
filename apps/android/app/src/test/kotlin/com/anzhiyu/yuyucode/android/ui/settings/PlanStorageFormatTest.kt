package com.anzhiyu.yuyucode.android.ui.settings

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.YuyuStrings

class PlanStorageFormatTest {

    @Test
    fun `formatPlanStorage keeps zero as 0 and formats small non-zero usage in KB or MB`() {
        val gib = 1L shl 30
        val sep = if (YuyuStrings.isChinese()) " / " else " of "
        assertEquals("0${sep}1 GB", formatPlanStorage(0L, gib))
        assertEquals("1 KB${sep}1 GB", formatPlanStorage(1024L, gib))
        assertEquals("15.2 MB${sep}1 GB", formatPlanStorage((15.2 * (1L shl 20)).toLong(), gib))
        assertEquals("0.2${sep}1 GB", formatPlanStorage((0.2 * gib).toLong(), gib))
    }
}
