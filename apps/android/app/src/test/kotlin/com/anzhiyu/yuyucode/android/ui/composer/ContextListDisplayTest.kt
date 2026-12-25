package com.anzhiyu.yuyucode.android.ui.composer

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.ContextList
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class ContextListDisplayTest {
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
    fun formatsBuiltinMcpToolsInChineseAndDropsKettuDetail() {
        YuyuStrings.currentLocale = "zh-CN"

        val guide = formatContextListItem(
            ContextList.Item(name = "mcp__kettu__read_kettu_guide", detail = "kettu", tokens = "~310"),
        )
        assertEquals("鱼鱼 Code：read_guide", guide.name)
        assertNull(guide.detail)

        val callTool = formatContextListItem(
            ContextList.Item(name = "mcp__kettu__call_kettu_tool", detail = "kettu", tokens = "~280"),
        )
        assertEquals("鱼鱼 Code：call_tool", callTool.name)
        assertNull(callTool.detail)

        val sessions = formatContextListItem(
            ContextList.Item(name = "mcp__kettu__list_sessions", detail = "kettu", tokens = "~190"),
        )
        assertEquals("鱼鱼 Code：list_sessions", sessions.name)
        assertNull(sessions.detail)
    }

    @Test
    fun formatsBuiltinMcpToolsInEnglishAndPreservesOtherServers() {
        YuyuStrings.currentLocale = "en"

        val guide = formatContextListItem(
            ContextList.Item(name = "mcp__kettu__read_kettu_guide", detail = "kettu", tokens = "~310"),
        )
        assertEquals("Yuyu Code: read_guide", guide.name)
        assertNull(guide.detail)

        val external = formatContextListItem(
            ContextList.Item(name = "mcp__github__list_issues", detail = "github", tokens = "~120"),
        )
        assertEquals("mcp__github__list_issues", external.name)
        assertEquals("github", external.detail)
    }
}
