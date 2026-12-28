package com.anzhiyu.yuyucode.android.ui.changes

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.FileDiffTooLargeReason
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class LargeFileDiffUiTest {
    private val originalLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = originalLocale
    }

    @Test
    fun `explains each tooLargeReason distinctly in English and Chinese and keeps legacy wording`() {
        YuyuStrings.currentLocale = "en"
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.DIFF_TOO_LARGE).contains("256 KB"))
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.LONG_LINES).contains("4,000"))
        assertEquals(
            "One side of this change is over 1 MB, so it is only described here.",
            fileDiffTooLargeMessage(FileDiffTooLargeReason.FILE_TOO_LARGE),
        )
        assertTrue(fileDiffPartialPatchNotice().contains("1 MB"))
        assertEquals("Show more (1 line left)", fileDiffShowMoreLinesLabel(1))
        assertEquals("Show more (120 lines left)", fileDiffShowMoreLinesLabel(120))

        YuyuStrings.currentLocale = "zh-CN"
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.DIFF_TOO_LARGE).contains("256 KB"))
        assertTrue(fileDiffTooLargeMessage(FileDiffTooLargeReason.LONG_LINES).contains("4,000"))
        assertEquals(
            "这处更改有一侧超过 1 MB，这里只作说明。",
            fileDiffTooLargeMessage(FileDiffTooLargeReason.FILE_TOO_LARGE),
        )
        assertTrue(fileDiffPartialPatchNotice().contains("1 MB"))
        assertEquals("显示更多（剩余 120 行）", fileDiffShowMoreLinesLabel(120))
    }
}
