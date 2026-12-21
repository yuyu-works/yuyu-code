package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.BotAvatarOutfit
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotAvatarSet
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotAvatarAccessibilityTest {

    private fun withLocale(locale: String, block: () -> Unit) {
        val previous = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = locale
        try {
            block()
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }

    private fun repoRoot(): File {
        var dir = File(System.getProperty("user.dir") ?: ".").canonicalFile
        repeat(6) {
            if (File(dir, "src/shared/locales/en/bots.json").isFile) return dir
            dir = dir.parentFile ?: return@repeat
        }
        error("Could not locate repository root from ${System.getProperty("user.dir")}")
    }

    private fun desktopAvatarCatalog(lang: String, file: String) =
        Json.parseToJsonElement(File(repoRoot(), "src/shared/locales/$lang/$file").readText())
            .jsonObject
            .getValue("avatar")
            .jsonObject

    @Test
    fun paletteSetOutfitAndCharacterLabelsMatchDesktopCatalogInBothLanguages() {
        for ((locale, lang) in listOf("en" to "en", "zh-CN" to "zh-CN")) {
            val bots = desktopAvatarCatalog(lang, "bots.json")
            val yuyu = desktopAvatarCatalog(lang, "yuyu.json")
            val desktopPalettes = bots.getValue("palettes").jsonObject
            val desktopSets = yuyu.getValue("sets").jsonObject
            val desktopOutfits = yuyu.getValue("outfits").jsonObject
            val desktopPlush = yuyu.getValue("plush").jsonObject

            withLocale(locale) {
                assertEquals(
                    bots.getValue("paletteLabel").jsonPrimitive.content,
                    BotFigureText.palette.shown(),
                )
                val paletteLabels = BotAvatarPalette.entries.map { pal ->
                    val label = pal.displayLabel()
                    assertEquals(desktopPalettes.getValue(pal.rawValue).jsonPrimitive.content, label)
                    assertNotEquals(pal.rawValue, label)
                    label
                }
                assertEquals(BotAvatarPalette.entries.size, paletteLabels.toSet().size)

                for (set in BotAvatarSet.entries) {
                    assertEquals(desktopSets.getValue(set.rawValue).jsonPrimitive.content, set.displayLabel())
                }
                for (outfit in BotAvatarOutfit.entries) {
                    assertEquals(desktopOutfits.getValue(outfit.rawValue).jsonPrimitive.content, outfit.displayLabel())
                }
                for (preset in BotAvatarPreset.ALL_PRESETS) {
                    assertTrue(preset.displayLabel(BotAvatarSet.GEO).isNotBlank())
                    assertEquals(
                        desktopPlush.getValue(preset.rawValue).jsonPrimitive.content,
                        preset.displayLabel(BotAvatarSet.BLOB),
                    )
                }
            }
        }
    }

    @Test
    fun paletteSwatchAndPickerSemanticsExposeLocalizedNamesAndSelectedState() {
        for (locale in listOf("en", "zh-CN")) {
            withLocale(locale) {
                val groupConfig = SemanticsConfiguration().apply {
                    botPaletteGroupSemantics()
                }
                assertEquals(
                    listOf(BotFigureText.palette.shown()),
                    groupConfig.getOrNull(SemanticsProperties.ContentDescription),
                )

                for (palette in BotAvatarPalette.entries) {
                    for (isSelected in listOf(false, true)) {
                        val swatchConfig = SemanticsConfiguration().apply {
                            botPaletteSwatchSemantics(palette, isSelected = isSelected)
                        }
                        assertEquals(
                            listOf(palette.displayLabel()),
                            swatchConfig.getOrNull(SemanticsProperties.ContentDescription),
                        )
                        assertEquals(Role.RadioButton, swatchConfig.getOrNull(SemanticsProperties.Role))
                        assertEquals(isSelected, swatchConfig.getOrNull(SemanticsProperties.Selected))
                    }
                }

                for (isSelected in listOf(false, true)) {
                    val presetConfig = SemanticsConfiguration().apply {
                        botPresetCellSemantics(isSelected = isSelected)
                    }
                    assertEquals(Role.Button, presetConfig.getOrNull(SemanticsProperties.Role))
                    assertEquals(isSelected, presetConfig.getOrNull(SemanticsProperties.Selected))
                    assertNull(presetConfig.getOrNull(SemanticsProperties.ContentDescription))

                    val outfitConfig = SemanticsConfiguration().apply {
                        botOutfitChipSemantics(isSelected = isSelected)
                    }
                    assertEquals(Role.RadioButton, outfitConfig.getOrNull(SemanticsProperties.Role))
                    assertEquals(isSelected, outfitConfig.getOrNull(SemanticsProperties.Selected))
                    assertNull(outfitConfig.getOrNull(SemanticsProperties.ContentDescription))
                }
            }
        }
    }
}
