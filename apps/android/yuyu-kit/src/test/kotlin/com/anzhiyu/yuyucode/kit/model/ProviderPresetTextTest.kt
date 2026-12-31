package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ProviderPresetTextTest {
    private val preset = ModelJson.decodeFromString<ProviderPreset>(
        """{
          "id":"yuyu","name":"YUYU.API","zhName":"鱼鱼API",
          "description":"Dual-route","zhDescription":"双线加速",
          "consoleName":"API Console","zhConsoleName":"鱼鱼控制台"
        }""",
    )

    @Test
    fun usesAppLanguageWithoutLimitingSearch() {
        assertEquals("鱼鱼API", preset.displayName(true))
        assertEquals("双线加速", preset.displayDescription(true))
        assertEquals("鱼鱼控制台", preset.displayConsoleName(true))
        assertEquals("YUYU.API", preset.displayName(false))
        assertEquals("Dual-route", preset.displayDescription(false))
        assertEquals("API Console", preset.displayConsoleName(false))
        assertTrue(preset.matchesSearch("鱼鱼"))
        assertTrue(preset.matchesSearch("yuyu.api"))
    }

    @Test
    fun fallsBackForAbsentOrEmptyTranslations() {
        val missing = ProviderPreset(id = "x", name = "X", consoleName = "Console")
        assertEquals("X", missing.displayName(true))
        assertEquals("X", missing.displayConsoleName(true))
        assertNull(missing.displayDescription(true))
        val empty = preset.copy(zhName = "", zhDescription = "", zhConsoleName = "", consoleName = "")
        assertEquals("YUYU.API", empty.displayName(true))
        assertEquals("Dual-route", empty.displayDescription(true))
        assertEquals("YUYU.API", empty.displayConsoleName(true))
        assertEquals("YUYU.API", empty.displayConsoleName(false))
        assertEquals("鱼鱼API", preset.copy(zhConsoleName = "").displayConsoleName(true))
    }

    @Test
    fun padsOnlyLatinOrDigitEdgesInChineseSentences() {
        assertEquals("鱼鱼API ", consoleInText("鱼鱼API", true))
        assertEquals(" API控制台", consoleInText("API控制台", true))
        assertEquals(" 360 ", consoleInText("360", true))
        assertEquals("鱼鱼控制台", consoleInText("鱼鱼控制台", true))
        assertEquals("API", consoleInText("API", false))
        assertEquals("", consoleInText("", true))
    }

    @Test
    fun importOnlyLocalizesTheDefaultName() {
        val link = ProviderImportLink(presetId = preset.id)
        assertEquals("鱼鱼API", ProviderImportGuard.resolveImport(link, listOf(preset), true).name)
        val named = link.copy(name = "YUYU.API")
        assertEquals("YUYU.API", ProviderImportGuard.resolveImport(named, listOf(preset), true).name)
    }
}
