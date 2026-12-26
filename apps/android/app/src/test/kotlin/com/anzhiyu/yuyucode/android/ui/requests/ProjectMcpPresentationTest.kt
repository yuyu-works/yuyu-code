package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.ProjectMcpEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class ProjectMcpPresentationTest {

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
    fun `folderTrust asks to trust folder for the agent, explains hooks and commands, and offers only Trust and Skip`() {
        val entry = ProjectMcpEntry(
            id = "pm-1",
            servers = emptyList(),
            folderTrust = true,
        )

        YuyuStrings.currentLocale = "zh-CN"
        val zh = buildProjectMcpPresentation(entry, sessionAgentName = "Kiro")
        assertEquals(ProjectMcpMode.FOLDER_TRUST, zh.mode)
        assertEquals("让 Kiro 信任这个文件夹？", zh.title)
        assertTrue(zh.explanation!!.contains("不再每条命令都询问"))
        assertTrue(zh.explanation!!.contains("Hook"))
        assertEquals("信任", zh.primaryLabel)
        assertNull(zh.secondaryLabel)
        assertEquals("跳过", zh.declineLabel)
        assertFalse(zh.title.contains("MCP"))

        YuyuStrings.currentLocale = "en"
        val en = buildProjectMcpPresentation(entry, sessionAgentName = "Kiro")
        assertEquals("Trust this folder for Kiro?", en.title)
        assertTrue(en.explanation!!.contains("hooks"))
        assertEquals("Trust", en.primaryLabel)
        assertNull(en.secondaryLabel)
        assertEquals("Skip", en.declineLabel)
    }

    @Test
    fun `instructions mode explains unloaded instruction files and offers Trust and Skip only`() {
        val entry = ProjectMcpEntry(
            id = "pm-2",
            servers = emptyList(),
            files = listOf("AGENTS.md"),
            instructions = true,
        )

        YuyuStrings.currentLocale = "zh-CN"
        val zh = buildProjectMcpPresentation(entry)
        assertEquals(ProjectMcpMode.INSTRUCTIONS, zh.mode)
        assertEquals("信任这个文件夹的指令？", zh.title)
        assertTrue(zh.explanation!!.contains("AGENTS.md"))
        assertEquals("信任", zh.primaryLabel)
        assertNull(zh.secondaryLabel)
        assertEquals("跳过", zh.declineLabel)
    }

    @Test
    fun `requestHeadline uses folderTrust presentation instead of 0 MCP servers`() {
        YuyuStrings.currentLocale = "zh-CN"
        val req = ThreadRequest.ProjectMcp(
            ProjectMcpEntry(id = "pm-3", servers = emptyList(), folderTrust = true),
        )
        assertEquals("让 Kiro 信任这个文件夹？", requestHeadline(req, sessionAgentName = "Kiro"))
    }
}
