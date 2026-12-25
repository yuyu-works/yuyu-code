package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.ExtensionChangeEntry
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class ExtensionPreviewTest {

    private lateinit var savedLocale: String

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
    }

    @Test
    fun `plugin install preview includes allowedTools row in both English and Chinese`() {
        val entry = ExtensionChangeEntry(
            id = "ext-1",
            action = "install",
            install = ExtensionChangeEntry.Install(
                kind = "plugin",
                title = "Deploy Assistant",
                sourceLabel = "Marketplace",
                trust = "community",
                risk = "high",
                allowedTools = listOf("Bash(git *)", "WebFetch"),
            ),
            items = emptyList(),
            expiresAt = 1000.0,
            outcome = null,
        )

        YuyuStrings.currentLocale = "en"
        val enRows = entry.previewRows()
        val enAllowed = enRows.firstOrNull { it.first == "Allowed without asking" }
        assertTrue(enAllowed != null, "Plugin preview must include allowedTools row: $enRows")
        assertEquals("Bash(git *), WebFetch", enAllowed!!.second)

        YuyuStrings.currentLocale = "zh-CN"
        val zhRows = entry.previewRows()
        val zhAllowed = zhRows.firstOrNull { it.first == "装完后不再询问的工具" }
        assertTrue(zhAllowed != null, "Chinese plugin preview must include allowedTools row: $zhRows")
        assertEquals("Bash(git *), WebFetch", zhAllowed!!.second)
    }

    @Test
    fun `skill install preview still includes allowedTools row`() {
        YuyuStrings.currentLocale = "en"
        val entry = ExtensionChangeEntry(
            id = "ext-2",
            action = "install",
            install = ExtensionChangeEntry.Install(
                kind = "skill",
                title = "Lint Helper",
                sourceLabel = "Marketplace",
                trust = "official",
                risk = "normal",
                allowedTools = listOf("Read"),
            ),
            items = emptyList(),
            expiresAt = 1000.0,
            outcome = null,
        )
        val rows = entry.previewRows()
        assertTrue(rows.any { it.first == "Allowed without asking" && it.second == "Read" })
    }
}
