package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** Sponsored presets keep a category of their own instead of passing for official vendors. */
class YuyuPresetCategoryTest {
    @Test
    fun `partner presets are not official`() {
        assertEquals(ProviderPresetCategory.PARTNER, ProviderPresetCategory.fromRaw("partner"))
        assertEquals(ProviderPresetCategory.OFFICIAL, ProviderPresetCategory.fromRaw("something-new"))
    }
}
