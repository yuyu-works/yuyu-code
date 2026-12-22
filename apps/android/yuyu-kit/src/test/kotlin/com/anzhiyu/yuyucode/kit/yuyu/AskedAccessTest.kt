package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import kotlinx.serialization.encodeToString
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What Codex asks to use, from a computer set to English, on a phone in Chinese. */
class AskedAccessTest {
    private val shownBefore = HostMessage.showsChinese

    @AfterEach
    fun restoreLanguage() {
        HostMessage.showsChinese = shownBefore
    }

    private val folder = "/Users/me/Projects/app/build/intermediates/compile/outputs/release/arm64"
    private val words = "- Network access\\n- Read /etc/hosts\\n- Write $folder"
    private val written = listOf("Network access", "Read /etc/hosts", "Write $folder")
    private val lines = listOf(
        """{"key": "codex.approval.network"}""",
        """{"key": "codex.approval.read", "params": {"path": "/etc/hosts"}}""",
        """{"key": "codex.approval.write", "params": {"path": "$folder"}}""",
    )

    /** Codex's "More permissions". */
    private fun request(vararg content: String): ToolEntry = tool(
        """
        "title": "More permissions", "toolKind": "other", "content": [${content.joinToString()}],
        "permission": {"requestId": "r:1", "risk": "safe", "options": [
            {"id": "allow_permissions_turn", "name": "Allow for this turn", "kind": "allow_once"},
            {"id": "allow_permissions_session", "name": "Allow for this session", "kind": "allow_always"},
            {"id": "reject_permissions", "name": "Deny, and keep going", "kind": "reject_once"}]}
        """,
    )

    private fun command(vararg content: String): ToolEntry = tool(
        """
        "title": "Run a command", "toolKind": "execute", "content": [${content.joinToString()}], "rawInput": "npm ci",
        "permission": {"requestId": "r:1", "risk": "safe", "options": [
            {"id": "allow_once", "name": "Allow once", "kind": "allow_once"},
            {"id": "cancel", "name": "Deny, and say what to do instead", "kind": "reject_once"}]}
        """,
    )

    /** A tool as this app keeps it, through its cache and back. */
    private fun tool(fields: String): ToolEntry {
        val received = ModelJson.decodeFromString<ToolEntry>("""{"id": "t:1", "status": "pending", $fields}""")
        return ModelJson.decodeFromString(ModelJson.encodeToString(received))
    }

    private fun text(markdown: String, lines: List<String>? = null): String {
        val list = lines?.let { """, "permissionLines": [${it.joinToString()}]""" }.orEmpty()
        return """{"type": "markdown", "markdown": "$markdown"$list}"""
    }

    @Test
    fun `lists the access in the app's language`() {
        val tools = listOf(request(text(words, lines)), command(text(words, lines)))
        for (tool in tools) {
            assertTrue(tool.asksForAccess)
            HostMessage.showsChinese = { true }
            assertEquals(listOf("网络访问", "读取 /etc/hosts", "写入 $folder"), tool.askedAccess)
            HostMessage.showsChinese = { false }
            assertEquals(written, tool.askedAccess)
        }
    }

    @Test
    fun `keeps the computer's words for what it cannot word`() {
        HostMessage.showsChinese = { true }
        // An older computer sends no list, and a newer one what this version can't read.
        val unread = listOf(
            null,
            emptyList(),
            listOf("\"network\""),
            lines + """{"key": "codex.approval.melt"}""",
            lines + """{"key": "codex.approval.write"}""",
        )
        for (list in unread) {
            assertEquals(written, request(text(words, list)).askedAccess)
            assertEquals(written, command(text(words, list)).askedAccess)
        }
    }

    @Test
    fun `tells access left unsaid from none asked`() {
        val unsaid = request()
        assertTrue(unsaid.asksForAccess && unsaid.askedAccess.isEmpty())
        assertTrue(unsaid.permission!!.asksForAccess)

        // What an agent repeats or prints of a command is no access.
        val echoed = command(text("npm ci"), text("`$ npm ci`"), text("```\\nnpm ERR!\\n```"))
        for (tool in listOf(command(), echoed)) {
            assertFalse(tool.asksForAccess)
            assertEquals(emptyList<String>(), tool.askedAccess)
        }
        val answered = request(text(words, lines)).copy(permission = null)
        assertFalse(answered.asksForAccess)
        assertEquals(emptyList<String>(), answered.askedAccess)
    }
}
