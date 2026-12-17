package com.anzhiyu.yuyucode.android.app

import java.util.Locale
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class YuyuStringsFormatTest {
    @Test
    fun chineseTemplateDropsSpacesAroundAChineseWord() {
        assertEquals(
            "这台设备会立刻断开，要重新配对。",
            YuyuStrings.formatAppleTemplate("这台 %@ 会立刻断开，要重新配对。", Locale.SIMPLIFIED_CHINESE, "设备"),
        )
    }

    @Test
    fun latinNamesKeepTheirSpaces() {
        assertEquals(
            "这台 Pixel 会立刻断开",
            YuyuStrings.formatAppleTemplate("这台 %@ 会立刻断开", Locale.SIMPLIFIED_CHINESE, "Pixel"),
        )
    }
}
