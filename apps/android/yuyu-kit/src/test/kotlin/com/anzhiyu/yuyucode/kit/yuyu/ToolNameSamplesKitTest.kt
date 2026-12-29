package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import java.io.File
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Verifies yuyu-kit display naming against the shared cross-platform sample fixture. */
class ToolNameSamplesKitTest {
    private val savedShowsChinese = HostMessage.showsChinese

    @AfterEach
    fun restoreLanguage() {
        HostMessage.showsChinese = savedShowsChinese
    }

    private fun loadSamples(): JsonObject {
        val text = ToolNameSamplesKitTest::class.java.getResourceAsStream("/tool-name-samples.json")
            ?.bufferedReader()
            ?.use { it.readText() }
            ?: listOf(
                File("../../src/shared/yuyu/tool-name-samples.json"),
                File("../../../src/shared/yuyu/tool-name-samples.json"),
            ).firstOrNull { it.isFile }?.readText()
            ?: error("tool-name-samples.json fixture not found")
        return ModelJson.parseToJsonElement(text).jsonObject
    }

    private fun JsonObject.stringList(key: String): List<String> =
        this[key]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()

    private fun inBothLanguages(block: (chinese: Boolean, appName: String) -> Unit) {
        for ((chinese, appName) in listOf(false to YuyuBrand.NAME, true to YuyuBrand.CHINESE_NAME)) {
            HostMessage.showsChinese = { chinese }
            block(chinese, appName)
        }
    }

    private fun assertNoKettu(actual: String, context: String) {
        assertFalse(actual.contains("kettu", ignoreCase = true), "$context: unexpected kettu in <$actual>")
    }

    @Test
    fun `own samples rename built-in titles in English and Chinese`() {
        val own = loadSamples().getValue("own").jsonArray
        assertTrue(own.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in own) {
                val sample = el.jsonObject
                val title = sample.getValue("title").jsonPrimitive.content
                val tools = sample.stringList("tools")
                val shown = YuyuBrand.displayToolTitle(title, chinese)
                assertNoKettu(shown, "own($title, zh=$chinese)")
                assertTrue(shown.contains(appName), "own($title, zh=$chinese): missing <$appName> in <$shown>")
                for (tool in tools) {
                    assertTrue(shown.contains(tool), "own($title, zh=$chinese): missing <$tool> in <$shown>")
                }
            }
        }
    }

    @Test
    fun `joined titles use listed names and keep other names and lists intact`() {
        val others = loadSamples().stringList("flatOthers")
        assertTrue(others.isNotEmpty())
        inBothLanguages { chinese, _ ->
            for (title in others + "kettu_list_sessions,  kettu_notes_add") {
                assertEquals(title, YuyuBrand.displayToolTitle(title, chinese))
            }
            for (title in listOf("mcp_kettu_ notes_add", "mcp__kettu_\tlist_sessions")) {
                assertEquals(title, YuyuBrand.displayToolTitle(title, chinese))
            }
            val multiline = "kettu.list_sessions,\ngithub.search"
            assertEquals(multiline, YuyuBrand.displayApprovalScript(multiline, chinese))
            for (prefix in listOf("kettu_", "mcp_kettu_", "mcp__kettu_")) {
                for (tool in listOf("list_sessions", "find_tools", "read_kettu_guide")) {
                    assertEquals(YuyuBrand.builtinToolTitle(tool, chinese), YuyuBrand.displayToolTitle(prefix + tool, chinese))
                }
            }
            for (prefix in listOf("kettu_", "mcp_kettu_")) {
                val plugin = prefix + "tidy__sort"
                assertEquals("tidy__sort", YuyuBrand.joinedToolName(plugin))
                assertEquals(plugin, YuyuBrand.displayToolTitle(plugin, chinese))
            }
            for (title in listOf("mcp__kettu_tidy__sort", "mcp__kettu_notes__add", "mcp__kettu_notes__list_sessions")) {
                assertNull(YuyuBrand.joinedToolName(title))
                assertEquals(title, YuyuBrand.displayToolTitle(title, chinese))
            }
            for (prefix in listOf("kettu: ", "kettu：", "mcp__kettu__", "kettu.", "kettu/")) {
                assertEquals(
                    YuyuBrand.builtinToolTitle("a_tool_added_later", chinese),
                    YuyuBrand.displayToolTitle(prefix + "a_tool_added_later", chinese),
                )
            }
        }
    }

    @Test
    fun `list samples rename built-in entries and preserve third-party entries`() {
        val lists = loadSamples().getValue("lists").jsonArray
        assertTrue(lists.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in lists) {
                val sample = el.jsonObject
                val title = sample.getValue("title").jsonPrimitive.content
                val tools = sample.stringList("tools")
                val keeps = sample.stringList("keeps")
                val shown = YuyuBrand.displayToolTitle(title, chinese)
                assertNoKettu(shown, "lists($title, zh=$chinese)")
                assertTrue(shown.contains(appName), "lists($title, zh=$chinese): missing <$appName> in <$shown>")
                for (tool in tools) {
                    assertTrue(shown.contains(tool), "lists($title, zh=$chinese): missing <$tool> in <$shown>")
                }
                for (keep in keeps) {
                    assertTrue(shown.contains(keep), "lists($title, zh=$chinese): missing <$keep> in <$shown>")
                }
            }
        }
    }

    @Test
    fun `other samples keep original text and never add app name`() {
        val others = loadSamples().getValue("others").jsonArray
        assertTrue(others.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in others) {
                val sample = el.jsonObject
                val title = sample.getValue("title").jsonPrimitive.content
                val keeps = sample.stringList("keeps")
                val shown = YuyuBrand.displayToolTitle(title, chinese)
                assertFalse(shown.contains(appName), "others($title, zh=$chinese): unexpected <$appName> in <$shown>")
                for (keep in keeps) {
                    assertTrue(shown.contains(keep), "others($title, zh=$chinese): missing <$keep> in <$shown>")
                }
            }
        }
    }

    @Test
    fun `strict displayToolTitle renames only unambiguous mcp__kettu__ and kettu colon forms`() {
        inBothLanguages { chinese, appName ->
            for (strictTitle in listOf("mcp__kettu__browser_tabs", "kettu: browser_tabs", "kettu：browser_tabs")) {
                val shown = YuyuBrand.displayToolTitle(strictTitle, chinese, strict = true)
                assertNoKettu(shown, "strict($strictTitle, zh=$chinese)")
                assertTrue(shown.contains(appName))
                assertTrue(shown.contains("browser_tabs"))
            }
            for (ambiguous in listOf("kettu_sync", "kettu/log", "kettu.log", "kettu.dev", "read_kettu_guide", "call_kettu_tool")) {
                assertEquals(ambiguous, YuyuBrand.displayToolTitle(ambiguous, chinese, strict = true))
            }
        }
    }

    @Test
    fun `grant samples rename built-in displayName while keeping raw id, revocation, and wire round-trip`() {
        val grants = loadSamples().getValue("grants").jsonArray
        assertTrue(grants.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in grants) {
                val sample = el.jsonObject
                val server = sample.getValue("server").jsonPrimitive.content
                val tool = sample.getValue("tool").jsonPrimitive.content
                val shows = sample.stringList("shows")
                val keeps = sample.stringList("keeps")

                val grant = BotGrant.McpTool(server = server, tool = tool)
                val shown = grant.displayName
                if (shows.isNotEmpty()) {
                    assertNoKettu(shown, "grants($server/$tool, zh=$chinese)")
                    assertTrue(shown.contains(appName), "grants($server/$tool, zh=$chinese): missing <$appName> in <$shown>")
                    for (expected in shows) {
                        assertTrue(shown.contains(expected), "grants($server/$tool, zh=$chinese): missing <$expected> in <$shown>")
                    }
                }
                if (keeps.isNotEmpty()) {
                    assertFalse(shown.contains(appName), "grants($server/$tool, zh=$chinese): unexpected <$appName> in <$shown>")
                    for (keep in keeps) {
                        assertTrue(shown.contains(keep), "grants($server/$tool, zh=$chinese): missing <$keep> in <$shown>")
                    }
                }
                // Matching, revocation, and wire serialization keep raw server/tool identifiers.
                assertEquals(server, grant.server)
                assertEquals(tool, grant.tool)
                assertEquals("mcp_tool:$server\u0000$tool", grant.id)
                val wire = grant.toJsonObject()
                assertEquals(server, wire["server"]?.jsonPrimitive?.content)
                assertEquals(tool, wire["tool"]?.jsonPrimitive?.content)
            }

            // Two grants with the same tool name on different servers revoke and round-trip independently.
            val ownGrant = BotGrant.McpTool(server = "kettu", tool = "search")
            val externalGrant = BotGrant.McpTool(server = "github", tool = "search")
            val both = listOf<BotGrant>(ownGrant, externalGrant)
            assertEquals(listOf<BotGrant>(externalGrant), BotGrant.removing(both, ownGrant.id))
            assertEquals(listOf<BotGrant>(ownGrant), BotGrant.removing(both, externalGrant.id))
            val encoded = ModelJson.encodeToString(both)
            assertEquals(both, ModelJson.decodeFromString<List<BotGrant>>(encoded))
        }
    }

    @Test
    fun `template samples rename built-in slots while keeping params untouched`() {
        val templates = loadSamples().getValue("templates").jsonArray
        assertTrue(templates.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in templates) {
                val sample = el.jsonObject
                val key = sample.getValue("key").jsonPrimitive.content
                val params = sample.getValue("params").jsonObject
                val shows = sample.stringList("shows")
                val keeps = sample.stringList("keeps")

                val message = HostMessage(key = key, params = params)
                val rendered = message.text
                assertNotNull(rendered, "templates($key, zh=$chinese): null text")
                val actual = rendered!!
                if (shows.isNotEmpty()) {
                    assertNoKettu(actual, "templates($key, zh=$chinese)")
                    assertTrue(actual.contains(appName), "templates($key, zh=$chinese): missing <$appName> in <$actual>")
                    for (expected in shows) {
                        assertTrue(actual.contains(expected), "templates($key, zh=$chinese): missing <$expected> in <$actual>")
                    }
                }
                if (keeps.isNotEmpty()) {
                    assertFalse(actual.contains(appName), "templates($key, zh=$chinese): unexpected <$appName> in <$actual>")
                    for (keep in keeps) {
                        assertTrue(actual.contains(keep), "templates($key, zh=$chinese): missing <$keep> in <$actual>")
                    }
                }
                // Params remain untouched for protocol or inspection uses.
                assertEquals(params, message.params)

                if (key == "permission.allowBotMcpDescription") {
                    val option = PendingPermission.Option(
                        id = "allow-bot",
                        name = "Always allow",
                        kind = PermissionKind.ALLOW_ALWAYS,
                        description = "fallback",
                        descriptionTemplate = message,
                    )
                    assertEquals(actual, option.shownDescription)
                }
            }
        }
    }

    @Test
    fun `HostMessage renames only allowlisted MCP message keys and leaves SSH server aliases intact`() {
        val guideMsg = HostMessage(
            key = "codex.approval.mcpToolTitle",
            params = JsonObject(mapOf("server" to JsonPrimitive("kettu"), "tool" to JsonPrimitive("read_kettu_guide"))),
        )
        val forkMsg = HostMessage(
            key = "codex.approval.mcpToolTitle",
            params = JsonObject(mapOf("server" to JsonPrimitive("kettu-fork"), "tool" to JsonPrimitive("read_kettu_guide"))),
        )
        val codexElicit = HostMessage(
            key = "codex.approval.elicitationTitle",
            params = JsonObject(mapOf("server" to JsonPrimitive("kettu"))),
        )
        val sshMsg = HostMessage(
            key = "attention.botSshAccess",
            params = JsonObject(mapOf("bot" to JsonPrimitive("Ops"), "server" to JsonPrimitive("kettu"))),
        )
        val wantsBuiltin = HostMessage(
            key = "attention.wantsToUse",
            params = JsonObject(mapOf("tool" to JsonPrimitive("kettu.a_tool_added_later, github.search_issues"))),
        )
        val wantsCmd = HostMessage(
            key = "attention.wantsToUse",
            params = JsonObject(mapOf("tool" to JsonPrimitive("cat ~/kettu/notes.md"))),
        )
        val elicitationForm = HostMessage(
            key = "elicitation.formTitle",
            params = JsonObject(mapOf("server" to JsonPrimitive("kettu"))),
        )
        val elicitationUrl = HostMessage(
            key = "elicitation.urlTitle",
            params = JsonObject(mapOf("server" to JsonPrimitive("kettu"))),
        )
        val mcpNotice = HostMessage(
            key = "notice.mcp.failed",
            params = JsonObject(mapOf("server" to JsonPrimitive("kettu"))),
        )

        HostMessage.showsChinese = { false }
        assertEquals("Yuyu Code: read_guide", guideMsg.text)
        assertEquals("kettu", guideMsg.params["server"]?.jsonPrimitive?.content)
        assertEquals("read_kettu_guide", guideMsg.params["tool"]?.jsonPrimitive?.content)
        assertEquals("kettu-fork: read_kettu_guide", forkMsg.text)
        assertEquals("Yuyu Code asks to continue", codexElicit.text)
        assertEquals("Ops wants access to the server kettu", sshMsg.text)
        assertEquals("Wants to use Yuyu Code: a_tool_added_later, github: search_issues", wantsBuiltin.text)
        assertEquals("Wants to use cat ~/kettu/notes.md", wantsCmd.text)
        assertEquals("Yuyu Code needs some details", elicitationForm.text)
        assertEquals("Yuyu Code asks you to open a page", elicitationUrl.text)
        assertEquals("Yuyu Code did not connect", mcpNotice.text)

        HostMessage.showsChinese = { true }
        assertEquals("鱼鱼 Code：read_guide", guideMsg.text)
        assertEquals("kettu-fork：read_kettu_guide", forkMsg.text)
        assertEquals("鱼鱼 Code 请求继续", codexElicit.text)
        assertEquals("「Ops」请求访问服务器「kettu」", sshMsg.text)
        assertEquals("想使用 鱼鱼 Code：a_tool_added_later, github: search_issues", wantsBuiltin.text)
        assertEquals("想使用 cat ~/kettu/notes.md", wantsCmd.text)
        assertEquals("鱼鱼 Code 需要一些信息", elicitationForm.text)
        assertEquals("鱼鱼 Code 请求打开一个网页", elicitationUrl.text)
        assertEquals("鱼鱼 Code 没有连上", mcpNotice.text)
    }

    @Test
    fun `displayServerName recognizes exact built-in server id only`() {
        inBothLanguages { chinese, appName ->
            assertEquals(appName, YuyuBrand.displayServerName("kettu", chinese))
            assertEquals("kettu-kettu", YuyuBrand.displayServerName("kettu-kettu", chinese))
            assertEquals("kettu-kettu-2", YuyuBrand.displayServerName("kettu-kettu-2", chinese))
            assertEquals("kettu-fork", YuyuBrand.displayServerName("kettu-fork", chinese))
            assertEquals("mykettu", YuyuBrand.displayServerName("mykettu", chinese))
            assertEquals("github", YuyuBrand.displayServerName("github", chinese))
        }
    }

    @Test
    fun `builtinSkillIds match shared tool-name-samples builtinSkills`() {
        val expected = loadSamples().stringList("builtinSkills")
        assertTrue(expected.isNotEmpty())
        assertEquals(expected, YuyuBrand.BUILTIN_SKILL_IDS)
    }

    @Test
    fun `builtinSkillName workflowSkillName and workflowServerName rename only built-in identifiers`() {
        inBothLanguages { chinese, appName ->
            assertEquals("yuyu-artifacts", YuyuBrand.builtinSkillName("kettu-artifacts"))
            assertEquals("yuyu-future-builtin", YuyuBrand.builtinSkillName("kettu-future-builtin"))
            assertEquals("my-kettu-tool", YuyuBrand.builtinSkillName("my-kettu-tool"))
            assertEquals("code-review", YuyuBrand.builtinSkillName("code-review"))

            for (known in listOf("kettu-artifacts", "yuyu-artifacts", "Kettu-Artifacts", "Yuyu-Artifacts")) {
                assertTrue(YuyuBrand.isBuiltinSkill(known), "expected built-in: $known")
                assertEquals("yuyu-artifacts", YuyuBrand.workflowSkillName(known))
            }
            for (unknown in listOf("kettu-release-notes", "kettu-x", "yuyu-foo", "my-kettu-tool", "code-review")) {
                assertFalse(YuyuBrand.isBuiltinSkill(unknown), "expected non-built-in: $unknown")
                assertEquals(unknown, YuyuBrand.workflowSkillName(unknown))
            }

            assertEquals(appName, YuyuBrand.workflowServerName("kettu", chinese))
            assertEquals(appName, YuyuBrand.workflowServerName("Kettu", chinese))
            assertEquals("kettu-fork", YuyuBrand.workflowServerName("kettu-fork", chinese))
            assertEquals("github", YuyuBrand.workflowServerName("github", chinese))
        }
    }

    @Test
    fun `displayToolTitle strict mode supports explicit comma-separated tool lists`() {
        inBothLanguages { chinese, appName ->
            val sep = if (chinese) "：" else ": "
            assertEquals(
                "$appName${sep}list_sessions, mcp__github__list_issues",
                YuyuBrand.displayToolTitle("mcp__kettu__list_sessions, mcp__github__list_issues", chinese, strict = true),
            )
            assertEquals(
                "$appName${sep}read_guide, $appName${sep}call_tool",
                YuyuBrand.displayToolTitle("mcp__kettu__read_kettu_guide, kettu: call_kettu_tool", chinese, strict = true),
            )
            for (verbatim in listOf(
                "mcp__kettu__list_sessions, kettu_sync",
                "mcp__kettu__list_sessions, kettu/log",
                "kettu/log",
                "kettu_sync",
                "echo kettu: x",
                "mcp__github__list_issues",
                "mcp__github__kettu_search",
                "mcp__github__kettu_search,  mcp__github__other",
            )) {
                assertEquals(verbatim, YuyuBrand.displayToolTitle(verbatim, chinese, strict = true))
            }
        }
    }

    @Test
    fun `displaySideChatStepTitle renames only Codex built-in other steps`() {
        inBothLanguages { chinese, appName ->
            val sep = if (chinese) "：" else ": "
            assertEquals(
                "$appName${sep}read_guide",
                YuyuBrand.displaySideChatStepTitle("other", "kettu read_kettu_guide", chinese),
            )
            assertEquals(
                "$appName${sep}list_sessions",
                YuyuBrand.displaySideChatStepTitle("other", "kettu list_sessions", chinese),
            )
            assertEquals("kettu status", YuyuBrand.displaySideChatStepTitle("run", "kettu status", chinese))
            assertEquals("kettu log", YuyuBrand.displaySideChatStepTitle("read", "kettu log", chinese))
            assertEquals("kettu status --short", YuyuBrand.displaySideChatStepTitle("other", "kettu status --short", chinese))
            assertEquals("github list_issues", YuyuBrand.displaySideChatStepTitle("other", "github list_issues", chinese))
        }
    }
}
