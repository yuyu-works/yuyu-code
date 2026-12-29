package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.LivePendingApproval
import com.anzhiyu.yuyucode.android.system.NoticeWords
import com.anzhiyu.yuyucode.android.ui.composer.formatContextListItem
import com.anzhiyu.yuyucode.android.ui.home.cards.currentWorkText
import com.anzhiyu.yuyucode.android.ui.marketplace.builtinServerDisplayTitle
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.displayElicitationServer
import com.anzhiyu.yuyucode.android.ui.requests.formatBotGrantDialogTarget
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.requests.resolveBotGrantDisplay
import com.anzhiyu.yuyucode.android.widget.resolveWidgetRequest
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.ContextList
import com.anzhiyu.yuyucode.kit.model.FromYuyuEvent
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.SessionActivity
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.push.AttentionParts
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.shownDescription
import java.io.File
import kotlinx.serialization.json.Json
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
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

/** Verifies Android app display surfaces against the shared tool-name sample fixture and fixed leaks. */
class ToolNameSamplesAppTest {
    private lateinit var savedLocale: String
    private lateinit var savedShowsChinese: () -> Boolean

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
        savedShowsChinese = HostMessage.showsChinese
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
        HostMessage.showsChinese = savedShowsChinese
    }

    private fun loadSamples(): JsonObject {
        val file = listOf(
            File("../../../src/shared/yuyu/tool-name-samples.json"),
            File("../../src/shared/yuyu/tool-name-samples.json"),
        ).firstOrNull { it.isFile }
            ?: error("src/shared/yuyu/tool-name-samples.json fixture not found from ${File(".").absolutePath}")
        return ModelJson.parseToJsonElement(file.readText()).jsonObject
    }

    private fun JsonObject.stringList(key: String): List<String> =
        this[key]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()

    private fun inBothLanguages(block: (chinese: Boolean, appName: String) -> Unit) {
        for ((locale, chinese, appName) in listOf(
            Triple("en", false, YuyuBrand.NAME),
            Triple("zh-CN", true, YuyuBrand.CHINESE_NAME),
        )) {
            YuyuStrings.currentLocale = locale
            HostMessage.showsChinese = YuyuStrings::isChinese
            block(chinese, appName)
        }
    }

    private fun assertNoKettu(actual: String, context: String) {
        assertFalse(actual.contains("kettu", ignoreCase = true), "$context: unexpected kettu in <$actual>")
    }

    @Test
    fun `own samples rename built-in titles across thread, Bot, and permission cards`() {
        val own = loadSamples().getValue("own").jsonArray
        assertTrue(own.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in own) {
                val sample = el.jsonObject
                val title = sample.getValue("title").jsonPrimitive.content
                val tools = sample.stringList("tools")

                val entry = ToolEntry(id = "t1", title = title, toolKind = ToolEntry.Kind.OTHER)
                val workReq = BotWorkRequestEntry(id = "w1", toolTitle = title)
                val botReq = BotRequest(id = "r1", botId = "b1", waitingTitle = title)
                val permHeadline = buildPermissionRequestPresentation(entry).headline

                for ((surface, shown) in listOf(
                    "McpCall.displayTitle" to McpCall.displayTitle(title),
                    "ToolEntry.displayTitle" to entry.displayTitle,
                    "BotWorkRequestEntry.displayTitle" to workReq.displayTitle,
                    "BotRequest.shownWaitingTitle" to requireNotNull(botReq.shownWaitingTitle),
                    "permission.headline" to permHeadline,
                )) {
                    assertNoKettu(shown, "$surface($title, zh=$chinese)")
                    assertTrue(shown.contains(appName), "$surface($title, zh=$chinese): missing <$appName> in <$shown>")
                    for (tool in tools) {
                        assertTrue(shown.contains(tool), "$surface($title, zh=$chinese): missing <$tool> in <$shown>")
                    }
                }
                // Tool matching keeps using the raw upstream wire id.
                assertEquals(McpCall.KETTU, McpCall.of(title)?.singleOrNull()?.server)
            }
            assertTrue(ToolNames.isStepCheckTool(ToolEntry(id = "step", title = "kettu: report_step")))
            assertEquals("read_kettu_guide", McpCall.of("kettu: read_kettu_guide")?.singleOrNull()?.tool)
        }
    }

    @Test
    fun `list samples rename mixed dotted script calls in tool rows and running work text`() {
        val lists = loadSamples().getValue("lists").jsonArray
        assertTrue(lists.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in lists) {
                val sample = el.jsonObject
                val title = sample.getValue("title").jsonPrimitive.content
                val tools = sample.stringList("tools")
                val keeps = sample.stringList("keeps")

                val entry = ToolEntry(id = "t1", title = title, toolKind = ToolEntry.Kind.OTHER)
                val session = SessionSummary(
                    id = "s1",
                    agentId = "opencode",
                    projectPath = "/work",
                    status = SessionStatus.RUNNING,
                    activity = SessionActivity(
                        entryId = "e1",
                        toolKind = ToolEntry.Kind.OTHER,
                        title = title,
                        startedAt = 0.0,
                    ),
                )

                for ((surface, shown) in listOf(
                    "McpCall.displayTitle" to McpCall.displayTitle(title),
                    "ToolEntry.displayTitle" to entry.displayTitle,
                    "SessionSummary.currentWorkText" to requireNotNull(session.currentWorkText()),
                )) {
                    assertNoKettu(shown, "$surface($title, zh=$chinese)")
                    assertTrue(shown.contains(appName), "$surface($title, zh=$chinese): missing <$appName> in <$shown>")
                    for (tool in tools) {
                        assertTrue(shown.contains(tool), "$surface($title, zh=$chinese): missing <$tool> in <$shown>")
                    }
                    for (keep in keeps) {
                        assertTrue(shown.contains(keep), "$surface($title, zh=$chinese): missing <$keep> in <$shown>")
                    }
                }

                // Thread tool rows and live work-group headers also never expose kettu.
                val resolved = ToolNames.resolve(entry, done = false).name
                val humanized = humanizeToolTitle(entry)
                for ((surface, shown) in listOf("ToolNames.resolve" to resolved, "humanizeToolTitle" to humanized)) {
                    assertNoKettu(shown, "$surface($title, zh=$chinese)")
                    for (keep in keeps) {
                        assertTrue(shown.contains(keep), "$surface($title, zh=$chinese): missing <$keep> in <$shown>")
                    }
                }
            }
        }
    }

    @Test
    fun `other samples stay untouched and never show app name`() {
        val others = loadSamples().getValue("others").jsonArray
        assertTrue(others.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in others) {
                val sample = el.jsonObject
                val title = sample.getValue("title").jsonPrimitive.content
                val keeps = sample.stringList("keeps")

                val entry = ToolEntry(id = "t1", title = title, toolKind = ToolEntry.Kind.OTHER)
                val session = SessionSummary(
                    id = "s1",
                    agentId = "claude-code",
                    projectPath = "/work",
                    status = SessionStatus.RUNNING,
                    activity = SessionActivity(
                        entryId = "e1",
                        toolKind = ToolEntry.Kind.OTHER,
                        title = title,
                        startedAt = 0.0,
                    ),
                )
                for ((surface, shown) in listOf(
                    "McpCall.displayTitle" to McpCall.displayTitle(title),
                    "ToolEntry.displayTitle" to entry.displayTitle,
                    "SessionSummary.currentWorkText" to requireNotNull(session.currentWorkText()),
                    "permission.headline" to buildPermissionRequestPresentation(entry).headline,
                )) {
                    assertFalse(shown.contains(appName), "$surface($title, zh=$chinese): unexpected <$appName> in <$shown>")
                    for (keep in keeps) {
                        assertTrue(shown.contains(keep), "$surface($title, zh=$chinese): missing <$keep> in <$shown>")
                    }
                }
            }
        }
    }

    @Test
    fun `grant samples rename built-in grants across display helpers while keeping raw revocation ids`() {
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
                for ((surface, shown) in listOf(
                    "BotGrant.displayName" to grant.displayName,
                    "resolveBotGrantDisplay" to resolveBotGrantDisplay(grant).title,
                    "formatBotGrantDialogTarget" to formatBotGrantDialogTarget(grant),
                )) {
                    if (shows.isNotEmpty()) {
                        assertNoKettu(shown, "$surface($server/$tool, zh=$chinese)")
                        assertTrue(shown.contains(appName), "$surface($server/$tool, zh=$chinese): missing <$appName> in <$shown>")
                        for (expected in shows) {
                            assertTrue(shown.contains(expected), "$surface($server/$tool, zh=$chinese): missing <$expected> in <$shown>")
                        }
                    }
                    if (keeps.isNotEmpty()) {
                        assertFalse(shown.contains(appName), "$surface($server/$tool, zh=$chinese): unexpected <$appName> in <$shown>")
                        for (keep in keeps) {
                            assertTrue(shown.contains(keep), "$surface($server/$tool, zh=$chinese): missing <$keep> in <$shown>")
                        }
                    }
                }
                // Revocation and list keys continue using raw server and tool identifiers.
                assertEquals("mcp_tool:$server\u0000$tool", grant.id)
                assertTrue(BotGrant.removing(listOf(grant), grant.id).isEmpty())
            }
        }
    }

    @Test
    fun `template samples rename built-in server and tool slots in tool, Bot, and permission descriptions`() {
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
                val toolEntry = ToolEntry(id = "t1", title = "raw fallback", titleTemplate = message)
                val workReq = BotWorkRequestEntry(id = "w1", toolTitle = "raw fallback", toolTitleTemplate = message)
                val botReq = BotRequest(id = "r1", botId = "b1", waitingTitle = "raw fallback", waitingTitleTemplate = message)
                val option = PendingPermission.Option(
                    id = "o1",
                    name = "Allow",
                    kind = PermissionKind.ALLOW_ALWAYS,
                    description = "raw fallback",
                    descriptionTemplate = message,
                )

                for ((surface, shown) in listOf(
                    "ToolEntry.displayTitle" to toolEntry.displayTitle,
                    "BotWorkRequestEntry.displayTitle" to workReq.displayTitle,
                    "BotRequest.shownWaitingTitle" to requireNotNull(botReq.shownWaitingTitle),
                    "Option.shownDescription" to requireNotNull(option.shownDescription),
                )) {
                    if (shows.isNotEmpty()) {
                        assertNoKettu(shown, "$surface($key, zh=$chinese)")
                        assertTrue(shown.contains(appName), "$surface($key, zh=$chinese): missing <$appName> in <$shown>")
                        for (expected in shows) {
                            assertTrue(shown.contains(expected), "$surface($key, zh=$chinese): missing <$expected> in <$shown>")
                        }
                    }
                    if (keeps.isNotEmpty()) {
                        assertFalse(shown.contains(appName), "$surface($key, zh=$chinese): unexpected <$appName> in <$shown>")
                        for (keep in keeps) {
                            assertTrue(shown.contains(keep), "$surface($key, zh=$chinese): missing <$keep> in <$shown>")
                        }
                    }
                }
                assertEquals(params, message.params)
            }
        }
    }

    @Test
    fun `notifications rename built-in tools in AttentionParts Use and older-host permission fallbacks`() {
        inBothLanguages { chinese, appName ->
            val useTabs = NoticeWords.of(
                HostAttention(
                    kind = HostAttention.Kind.PERMISSION,
                    sessionId = "s1",
                    title = "Session",
                    body = "Wants to use kettu: browser_tabs",
                    parts = AttentionParts.Use("kettu: browser_tabs"),
                ),
            )
            assertNoKettu(useTabs.body, "NoticeWords.Use(browser_tabs, zh=$chinese)")
            assertTrue(useTabs.body.contains(appName))
            assertTrue(useTabs.body.contains("browser_tabs"))

            val useGuide = NoticeWords.of(
                HostAttention(
                    kind = HostAttention.Kind.PERMISSION,
                    sessionId = "s1",
                    title = "Session",
                    body = "Wants to use mcp__kettu__read_kettu_guide",
                    parts = AttentionParts.Use("mcp__kettu__read_kettu_guide"),
                ),
            )
            assertNoKettu(useGuide.body, "NoticeWords.Use(read_kettu_guide, zh=$chinese)")
            assertTrue(useGuide.body.contains("read_guide"))

            // Shell commands and file paths stay verbatim.
            val cmdNotice = NoticeWords.of(
                HostAttention(
                    kind = HostAttention.Kind.PERMISSION,
                    sessionId = "s1",
                    title = "Session",
                    body = "Wants to run kettu browser_tabs --help",
                    parts = AttentionParts.Run("kettu browser_tabs --help"),
                ),
            )
            assertTrue(cmdNotice.body.contains("kettu browser_tabs --help"))
            assertFalse(cmdNotice.body.contains(appName))

            // Older-host fallback without parts renames permission bodies only.
            val legacyPerm = NoticeWords.of(
                HostAttention(
                    kind = HostAttention.Kind.PERMISSION,
                    sessionId = "s1",
                    title = "Session",
                    body = "Wants to use kettu: browser_tabs",
                    parts = null,
                ),
            )
            assertNoKettu(legacyPerm.body, "NoticeWords.legacyPerm(zh=$chinese)")
            assertTrue(legacyPerm.body.contains(appName))

            val legacyReply = NoticeWords.of(
                HostAttention(
                    kind = HostAttention.Kind.TURN_ENDED,
                    sessionId = "s1",
                    title = "Session",
                    body = "Explain what kettu: browser_tabs does",
                    parts = null,
                ),
            )
            assertEquals("Explain what kettu: browser_tabs does", legacyReply.body)
        }
    }

    @Test
    fun `Live Updates and widgets rename built-in tools in pending summaries while keeping commands intact`() {
        inBothLanguages { chinese, appName ->
            val fromRaw = LivePendingApproval(summary = "Wants to use kettu: browser_tabs", denyRequestId = "r1")
            val fromTitle = LivePendingApproval(summary = "mcp__kettu__call_kettu_tool", denyRequestId = "r2")
            val fromTemplate = LivePendingApproval(
                summary = "Wants to use kettu: browser_click",
                summaryTemplate = HostMessage(
                    key = "attention.wantsToUse",
                    params = JsonObject(mapOf("tool" to JsonPrimitive("kettu: browser_click"))),
                ),
                denyRequestId = "r3",
            )
            val fromCmd = LivePendingApproval(summary = "cat ~/kettu/notes.md", denyRequestId = "r4")

            assertNoKettu(requireNotNull(fromRaw.shownSummary), "LivePendingApproval.raw(zh=$chinese)")
            assertTrue(fromRaw.shownSummary!!.contains(appName))
            assertTrue(fromRaw.shownSummary!!.contains("browser_tabs"))

            assertNoKettu(requireNotNull(fromTitle.shownSummary), "LivePendingApproval.title(zh=$chinese)")
            assertTrue(fromTitle.shownSummary!!.contains("call_tool"))

            assertNoKettu(requireNotNull(fromTemplate.shownSummary), "LivePendingApproval.template(zh=$chinese)")
            assertTrue(fromTemplate.shownSummary!!.contains(appName))
            assertTrue(fromTemplate.shownSummary!!.contains("browser_click"))

            assertEquals("cat ~/kettu/notes.md", fromCmd.shownSummary)

            // Glance widget reads shownSummary when the request has not been loaded yet.
            val widget = resolveWidgetRequest(
                live = fromRaw,
                waiting = emptyList(),
                cached = null,
                fallbackSummary = "fallback",
            )
            assertNoKettu(widget.summary, "resolveWidgetRequest(zh=$chinese)")
            assertTrue(widget.summary.contains(appName))
            assertNull(widget.allowOptionId)
        }
    }

    @Test
    fun `humanizeToolTitle renames mixed dotted lists, wrapped names, and labels`() {
        inBothLanguages { chinese, appName ->
            val mixed = humanizeToolTitle(ToolEntry(id = "t1", title = "kettu.a_tool_added_later, github.search_issues"))
            assertNoKettu(mixed, "humanizeToolTitle.mixed(zh=$chinese)")
            assertTrue(mixed.contains(appName))
            assertTrue(mixed.contains("a_tool_added_later"))
            assertTrue(mixed.contains("github: search_issues"))

            val wrapped = humanizeToolTitle(ToolEntry(id = "t2", title = "mcp_kettu_a_tool_added_later"))
            assertNoKettu(wrapped, "humanizeToolTitle.wrapped(zh=$chinese)")
            assertTrue(wrapped.contains(appName))
            assertTrue(wrapped.contains("a_tool_added_later"))

            val labeled = humanizeToolTitle(ToolEntry(id = "t3", title = "Run", label = "kettu: a_tool_added_later"))
            assertNoKettu(labeled, "humanizeToolTitle.labeled(zh=$chinese)")
            assertTrue(labeled.contains(appName))

            val command = humanizeToolTitle(ToolEntry(id = "t4", title = "cat ~/kettu/notes.md"))
            assertEquals("cat ~/kettu/notes.md", command)
        }
    }

    @Test
    fun `formatContextListItem renames built-in MCP servers and tools without touching memory files`() {
        inBothLanguages { chinese, appName ->
            val agyBuiltin = formatContextListItem(
                item = ContextList.Item(name = "kettu", detail = null, tokens = "~1.2k"),
                listName = if (chinese) "MCP 工具" else "MCP tools",
            )
            assertEquals(appName, agyBuiltin.name)
            assertNull(agyBuiltin.detail)

            val codexBuiltin = formatContextListItem(
                item = ContextList.Item(name = "kettu-kettu", detail = null, tokens = "~1.2k"),
                listName = "MCP tools",
            )
            assertEquals(appName, codexBuiltin.name)

            val bareTool = formatContextListItem(
                item = ContextList.Item(name = "browser_tabs", detail = "kettu", tokens = "~200"),
                listName = "MCP tools",
            )
            assertNoKettu(bareTool.name, "formatContextListItem.bareTool(zh=$chinese)")
            assertTrue(bareTool.name.contains(appName))
            assertTrue(bareTool.name.contains("browser_tabs"))
            assertNull(bareTool.detail)

            val bareGuide = formatContextListItem(
                item = ContextList.Item(name = "read_kettu_guide", detail = "kettu", tokens = "~250"),
                listName = "MCP tools",
            )
            assertNoKettu(bareGuide.name, "formatContextListItem.bareGuide(zh=$chinese)")
            assertTrue(bareGuide.name.contains(appName))
            assertTrue(bareGuide.name.contains("read_guide"))
            assertNull(bareGuide.detail)

            val thirdParty = formatContextListItem(
                item = ContextList.Item(name = "kettu-fork", detail = null, tokens = "~300"),
                listName = "MCP tools",
            )
            assertEquals("kettu-fork", thirdParty.name)

            val memoryFile = formatContextListItem(
                item = ContextList.Item(name = "kettu", detail = "~/kettu/notes.md", tokens = "~100"),
                listName = "Memory files",
            )
            assertEquals("kettu", memoryFile.name)
            assertEquals("~/kettu/notes.md", memoryFile.detail)
        }
    }

    @Test
    fun `elicitation cards and work-asks dividers rename exact built-in server id only`() {
        inBothLanguages { _, appName ->
            assertEquals(appName, displayElicitationServer("kettu"))
            assertEquals("kettu-fork", displayElicitationServer("kettu-fork"))
            assertEquals("Linear", displayElicitationServer("Linear"))

            val tool = ToolEntry(id = "e1", title = "Elicit")
            val perm = PendingPermission(requestId = "req-1")
            val formReq = ThreadRequest.Elicitation(
                tool = tool,
                permission = perm,
                elicitation = PendingElicitation.Form(server = "kettu", message = "Details", fields = emptyList()),
            )
            val urlReq = ThreadRequest.Elicitation(
                tool = tool,
                permission = perm,
                elicitation = PendingElicitation.Url(server = "kettu", message = "Sign in", url = "https://example.com"),
            )
            val forkReq = ThreadRequest.Elicitation(
                tool = tool,
                permission = perm,
                elicitation = PendingElicitation.Form(server = "kettu-fork", message = "Details", fields = emptyList()),
            )
            assertEquals(appName, requestHeadline(formReq))
            assertEquals(appName, requestHeadline(urlReq))
            assertEquals("kettu-fork", requestHeadline(forkReq))

            val builtinAsk = formatWorkAsksAction(FromYuyuEvent.WorkAsks(ask = "elicitation", label = "kettu"))
            assertNoKettu(builtinAsk, "formatWorkAsksAction.builtin")
            assertTrue(builtinAsk.contains(appName))

            val forkAsk = formatWorkAsksAction(FromYuyuEvent.WorkAsks(ask = "elicitation", label = "kettu-fork"))
            assertTrue(forkAsk.contains("kettu-fork"))
            assertFalse(forkAsk.contains(appName))
        }
    }

    @Test
    fun `builtinServerDisplayTitle localizes legacy and English built-in server headings`() {
        inBothLanguages { _, appName ->
            assertEquals(appName, builtinServerDisplayTitle(null))
            assertEquals(appName, builtinServerDisplayTitle(""))
            assertEquals(appName, builtinServerDisplayTitle("Kettu"))
            assertEquals(appName, builtinServerDisplayTitle("kettu"))
            assertEquals(appName, builtinServerDisplayTitle("Yuyu Code"))
            assertEquals("Custom MCP", builtinServerDisplayTitle("Custom MCP"))
        }
    }

    @Test
    fun `buildSessionExportJson exports displayTitle for built-in tools while keeping commands verbatim`() {
        inBothLanguages { chinese, appName ->
            val entries = listOf(
                ThreadEntry.Tool(ToolEntry(id = "t1", title = "mcp__kettu__read_kettu_guide")),
                ThreadEntry.Tool(ToolEntry(id = "t2", title = "cat ~/kettu/notes.md", toolKind = ToolEntry.Kind.EXECUTE)),
            )
            val json = buildSessionExportJson(
                sessionId = "s-1",
                title = "Demo",
                hostName = "Studio",
                agentId = "claude-code",
                agentName = "Claude Code",
                entries = entries,
            )
            val messages = Json.parseToJsonElement(json).jsonObject.getValue("messages").jsonArray
            val firstTitle = messages[0].jsonObject.getValue("title").jsonPrimitive.content
            val secondTitle = messages[1].jsonObject.getValue("title").jsonPrimitive.content
            assertNoKettu(firstTitle, "exportJson.builtin(zh=$chinese)")
            assertTrue(firstTitle.contains(appName))
            assertTrue(firstTitle.contains("read_guide"))
            assertEquals("cat ~/kettu/notes.md", secondTitle)
        }
    }

    @Test
    fun `unsupported link notice key localizes without exposing upstream name`() {
        YuyuStrings.currentLocale = "en"
        val en = YuyuStrings.t("Unsupported Kettu link.")
        assertNotNull(en)
        assertNoKettu(en, "unsupportedLink.en")
        assertEquals("Unsupported Yuyu Code link.", en)

        YuyuStrings.currentLocale = "zh-CN"
        val zh = YuyuStrings.t("Unsupported Kettu link.")
        assertNoKettu(zh, "unsupportedLink.zh")
        assertEquals("不支持的鱼鱼 Code 链接。", zh)
    }
}
