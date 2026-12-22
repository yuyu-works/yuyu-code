package com.anzhiyu.yuyucode.android.ui.genui

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerAllows
import com.anzhiyu.yuyucode.android.app.answerCall
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.LightYuyuColors
import com.anzhiyu.yuyucode.android.theme.ThemeFontPreference
import com.anzhiyu.yuyucode.android.theme.toCssFontFamily
import com.anzhiyu.yuyucode.kit.model.GenUiEntry
import com.anzhiyu.yuyucode.kit.model.GenUiMode
import com.anzhiyu.yuyucode.kit.model.GenUiStatus
import com.anzhiyu.yuyucode.kit.model.ThreadRequest

class GenUiHtmlSandboxTest {

    @Test
    fun `sandbox document injects strict CSP, theme CSS tokens, and window kettuGenUi bridge`() {
        val lightDoc = buildSandboxedGenUiDocument(
            rawHtml = "<div id='app'>Hi</div>",
            colors = LightYuyuColors,
            initialStateJson = """{"step":1}""",
            readOnly = false,
        )
        assertTrue(lightDoc.contains("Content-Security-Policy"))
        assertTrue(lightDoc.contains("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"))
        assertTrue(lightDoc.contains("color-scheme: light"))
        assertTrue(lightDoc.contains("window.kettuGenUi = bridge"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.saveState"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.submit"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.dismiss"))
        assertTrue(lightDoc.contains("KettuGenUiBridge.resize"))
        assertTrue(lightDoc.contains("readOnly: false"))

        val darkDoc = buildSandboxedGenUiDocument(
            rawHtml = "<!doctype html><html><head><title>App</title></head><body><main/></body></html>",
            colors = DarkYuyuColors,
            initialStateJson = "{}",
            readOnly = true,
        )
        assertTrue(darkDoc.contains("color-scheme: dark"))
        assertTrue(darkDoc.contains("readOnly: true"))
        assertTrue(darkDoc.contains("<title>App</title>"))
        assertTrue(darkDoc.contains("font-family: ${ThemeFontPreference.Default.toCssFontFamily()};"))

        val serifDoc = buildSandboxedGenUiDocument(
            rawHtml = "<div>Serif preview</div>",
            colors = LightYuyuColors,
            initialStateJson = "{}",
            readOnly = false,
            fontPreference = ThemeFontPreference.Serif,
        )
        assertTrue(serifDoc.contains("font-family: ${ThemeFontPreference.Serif.toCssFontFamily()};"))
        assertTrue(serifDoc.contains("serif"))

        val monoDoc = buildSandboxedGenUiDocument(
            rawHtml = "<div>Mono preview</div>",
            colors = LightYuyuColors,
            initialStateJson = "{}",
            readOnly = false,
            fontPreference = ThemeFontPreference.Monospace,
        )
        assertTrue(monoDoc.contains("font-family: ${ThemeFontPreference.Monospace.toCssFontFamily()};"))
    }

    @Test
    fun `waiting GenUi ThreadRequest supports dismiss without biometric allow prompt`() {
        val entry = GenUiEntry(
            id = "g-wait",
            mode = GenUiMode.SPEC,
            title = "Deploy Check",
            status = GenUiStatus.WAITING,
        )
        val req = ThreadRequest.GenUi(entry)
        assertNotNull(answerCall("sess-1", req, "dismiss", emptyMap()))
        assertNull(answerCall("sess-1", req, "unknown", emptyMap()))
        assertFalse(answerAllows(req, "dismiss", emptyMap()))
    }

    @Test
    fun `all GenUI UI labels translate cleanly in Simplified Chinese and English`() {
        val prev = YuyuStrings.currentLocale
        try {
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("交互界面", YuyuStrings.t("Interactive UI"))
            assertEquals("等待中", YuyuStrings.t("Waiting"))
            assertEquals("已提交", YuyuStrings.t("Submitted"))
            assertEquals("已忽略", YuyuStrings.t("Dismissed"))
            assertEquals("查看参数", YuyuStrings.t("View params"))
            assertEquals("隐藏参数", YuyuStrings.t("Hide params"))
            assertEquals("存为产物", YuyuStrings.t("Save as Artifact"))
            assertEquals("打开产物", YuyuStrings.t("Open Artifact"))
            assertEquals("定位到卡片", YuyuStrings.t("Jump to card"))

            YuyuStrings.currentLocale = "en"
            assertEquals("Interactive UI", YuyuStrings.t("Interactive UI"))
            assertEquals("Save as Artifact", YuyuStrings.t("Save as Artifact"))
        } finally {
            YuyuStrings.currentLocale = prev
        }
    }
}
