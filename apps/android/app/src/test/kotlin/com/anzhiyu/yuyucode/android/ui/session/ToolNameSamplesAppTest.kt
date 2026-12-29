package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.LiveNotificationActionsSpec
import com.anzhiyu.yuyucode.android.system.LivePendingApproval
import com.anzhiyu.yuyucode.android.system.LiveSessionSnapshot
import com.anzhiyu.yuyucode.android.system.LiveUpdateReducer
import com.anzhiyu.yuyucode.android.system.NoticeWords
import com.anzhiyu.yuyucode.android.system.buildLiveUpdateContent
import com.anzhiyu.yuyucode.android.system.resolveApprovalNotificationContent
import com.anzhiyu.yuyucode.android.system.resolveLiveNotificationActions
import com.anzhiyu.yuyucode.android.ui.composer.formatContextListItem
import com.anzhiyu.yuyucode.android.ui.home.cards.currentWorkText
import com.anzhiyu.yuyucode.android.ui.marketplace.builtinServerDisplayTitle
import com.anzhiyu.yuyucode.android.ui.marketplace.workflowMcpUseState
import com.anzhiyu.yuyucode.android.ui.marketplace.workflowSkillUseState
import com.anzhiyu.yuyucode.android.ui.requests.OrderedPermissionOption
import com.anzhiyu.yuyucode.android.ui.requests.PermissionActionRole
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.displayElicitationServer
import com.anzhiyu.yuyucode.android.ui.requests.distinctPermissionOptionsByLabel
import com.anzhiyu.yuyucode.android.ui.requests.formatBotGrantDialogTarget
import com.anzhiyu.yuyucode.android.ui.requests.localizedPermissionOptionLabel
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.requests.resolveBotGrantDisplay
import com.anzhiyu.yuyucode.android.ui.requests.visualTextUnits
import com.anzhiyu.yuyucode.android.widget.resolveWidgetRequest
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.ContextList
import com.anzhiyu.yuyucode.kit.model.FromYuyuEvent
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.MarketSkill
import com.anzhiyu.yuyucode.kit.model.SideChatEntry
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
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.shownDescription
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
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

/** Verifies Android app display surfaces against the shared tool-name sample fixture and rules 1-5. */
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
        return Json.parseToJsonElement(file.readText()).jsonObject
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
    fun `joined names retain their full titles in rows and permission text`() {
        val titles = loadSamples().stringList("flatOthers")
        assertTrue(titles.isNotEmpty())
        inBothLanguages { chinese, _ ->
            val prefix = if (chinese) "想使用 " else "Wants to use "
            for (title in titles) {
                val entry = ToolEntry(id = "t", title = title)
                val session = SessionSummary(
                    id = "s",
                    agentId = "opencode",
                    projectPath = "/work",
                    status = SessionStatus.RUNNING,
                    activity = SessionActivity(entryId = "t", toolKind = entry.toolKind, title = title, startedAt = 0.0),
                )
                assertEquals(title, entry.displayTitle)
                assertEquals(title, session.currentWorkText())
                assertEquals(title, ToolNames.ofMcp(entry)?.name)
                assertEquals(title, humanizeToolTitle(entry))
                assertEquals(title, buildPermissionRequestPresentation(entry).headline)
                assertEquals(prefix + title, McpCall.permissionBody(prefix + title))
            }
            assertEquals(McpCall("kettu", "notes_add", direct = true), McpCall.of("kettu_notes_add")?.single())
            assertNull(McpCall.of("mcp_kettu_notes_add"))
            assertNull(McpCall.of("mcp__kettu_notes_add"))
            for (joined in listOf("kettu_", "mcp_kettu_")) {
                val title = joined + "tidy__sort"
                val entry = ToolEntry(id = "p", title = title)
                assertEquals("Sort", ToolNames.ofMcp(entry)?.name)
                assertEquals("Tidy", ToolNames.ofMcp(entry)?.target)
                assertEquals(title, entry.displayTitle)
                assertEquals(title, buildPermissionRequestPresentation(entry).headline)
                val mixed = entry.copy(title = "$title, mcp__github__search")
                assertEquals("Tidy: Sort, github: search", ToolNames.ofMcp(mixed)?.name)
            }
            val item = ContextList.Item(name = "mcp_kettu_notes_add", detail = "kettu", tokens = "~200")
            assertEquals(McpCall.builtinTitle("notes_add"), formatContextListItem(item).name)
            assertEquals(item.name, formatContextListItem(item.copy(detail = null)).name)
        }
    }

    @Test
    fun `collapsed SSH rows show the localized action and the requested target`() {
        inBothLanguages { chinese, _ ->
            fun checkRow(tool: String, input: String, target: String, english: String, translated: String) {
                for (prefix in listOf("mcp_kettu_", "kettu_", "mcp__kettu__", "kettu: ")) {
                    val entry = ToolEntry(id = "ssh", title = prefix + tool, rawInput = input)
                    assertEquals(target, toolTargetSummary(entry, projectFolder = "/work"), entry.title)
                    assertEquals(if (chinese) translated else english, humanizeToolTitle(entry), entry.title)
                }
            }

            checkRow(
                "ssh_list_servers", """{"group":"build"}""", "build",
                "List managed SSH servers", "列出托管 SSH 服务器",
            )
            checkRow(
                "ssh_request_access", """{"servers":["alpha","beta"]}""", "alpha, beta",
                "Request SSH access", "申请 SSH 访问授权",
            )
            checkRow(
                "ssh_read_file", """{"path":"/srv/config.json"}""", "/srv/config.json",
                "Read remote SSH file", "读取远程 SSH 文件",
            )
            checkRow(
                "ssh_exec", """{"command":"ls /srv"}""", "ls /srv",
                "Run SSH command", "执行 SSH 命令",
            )
        }
    }

    @Test
    fun `collapsed rows show wrapped tool names and input summaries`() {
        inBothLanguages { chinese, appName ->
            val separator = if (chinese) "：" else ": "
            val input = """{"title":"Report"}"""
            val artifact = ToolEntry(id = "artifact", title = "mcp_kettu_create_artifact", rawInput = input)
            assertEquals("$appName${separator}create_artifact", humanizeToolTitle(artifact))
            assertEquals(input, toolTargetSummary(artifact, projectFolder = "/work"))

            val wrapped = artifact.copy(title = "mcp__kettu_create_artifact")
            assertEquals("$appName${separator}create_artifact", wrapped.displayTitle)
            assertEquals(input, toolTargetSummary(wrapped, projectFolder = "/work"))

            val other = artifact.copy(title = "mcp_kettu_notes_add")
            assertEquals(other.title, humanizeToolTitle(other))
            assertEquals(other.title, other.displayTitle)
        }
    }

    @Test
    fun `explicit server names keep their tool row targets`() {
        val others = loadSamples().getValue("others").jsonArray.map { it.jsonObject.getValue("title").jsonPrimitive.content }
        assertTrue("mcp__kettu_notes__add" in others)
        assertTrue("mcp__kettu_notes__list_sessions" in others)
        inBothLanguages { _, _ ->
            for ((server, tool) in listOf("kettu_notes" to "add", "kettu_notes" to "list_sessions", "kettu_tidy" to "sort")) {
                val title = "mcp__${server}__$tool"
                val entry = ToolEntry(id = "t", title = title)
                assertEquals(McpCall(server, tool, direct = true), McpCall.of(title)?.single())
                assertEquals(title, entry.displayTitle)
                assertEquals(title, buildPermissionRequestPresentation(entry).headline)
                val row = requireNotNull(ToolNames.ofMcp(entry))
                assertEquals("$server:", row.name)
                assertEquals(tool, row.target)
                assertTrue(row.mono)
                val mixed = entry.copy(title = "$title, mcp__github__search")
                assertEquals("$server: $tool, github: search", ToolNames.ofMcp(mixed)?.name)
            }
        }
    }

    @Test
    fun `a short Chinese label cannot shorten the request shown for approval`() {
        YuyuStrings.currentLocale = "zh-CN"
        val suffix = "x".repeat(90)
        val title = "mcp__kettu_$suffix"
        val shown = buildPermissionRequestPresentation(ToolEntry(id = "t", title = title))
        assertEquals(title, shown.line)
        assertEquals(101, shown.line.length)
        assertEquals("鱼鱼 Code：$suffix", shown.toolLineForLayout)
        assertEquals(98, shown.toolLineForLayout?.length)
        assertFalse(shown.fitsOneLine)
        assertFalse(shown.offersAllowOnce)
        assertTrue(shown.copy(toolName = title.dropLast(1)).fitsOneLine)
        assertFalse(shown.copy(toolName = "Tool…").fitsOneLine)
        assertFalse(shown.copy(toolName = "Tool", toolLineForLayout = "Tool…").fitsOneLine)
    }

    @Test
    fun `approval titles name listed script calls and retain their line measurements`() {
        inBothLanguages { _, _ ->
            val listed = McpCall.builtinTitle("list_sessions")
            for ((title, expected) in listOf(
                "kettu.list_sessions, github.search" to "$listed, github.search",
                "kettu.json, kettu.list_sessions" to "kettu.json, $listed",
                "kettu.json" to "kettu.json",
                "kettu.notes_add" to "kettu.notes_add",
                "kettu.list_sessions, search" to "kettu.list_sessions, search",
                "kettu_list_sessions" to listed,
                "kettu_notes_add" to "kettu_notes_add",
            )) {
                val shown = buildPermissionRequestPresentation(ToolEntry(id = "t", title = title, label = title))
                assertEquals(expected, shown.headline)
                assertTrue(shown.agentWords.isEmpty())
                assertTrue(shown.fitsOneLine)
                assertTrue(shown.offersAllowOnce)
            }
            val long = ToolEntry(id = "long", title = "kettu_" + "x".repeat(93))
            val shown = buildPermissionRequestPresentation(long)
            assertEquals(long.title, shown.headline)
            assertFalse(shown.fitsOneLine)
            assertFalse(shown.offersAllowOnce)

            val widgetTitle = "kettu_" + "x".repeat(32)
            val request = ThreadRequest.Permission(
                tool = ToolEntry(id = "widget", title = widgetTitle),
                permission = PendingPermission(
                    requestId = "r",
                    options = listOf(PendingPermission.Option("allow", "Allow once", PermissionKind.ALLOW_ONCE)),
                ),
            )
            val widget = resolveWidgetRequest(null, listOf(request), null, "fallback")
            assertEquals(widgetTitle, widget.summary)
            assertNull(widget.allowOptionId)
            val short = request.copy(tool = request.tool.copy(title = "kettu_notes_add"))
            assertEquals("allow", resolveWidgetRequest(null, listOf(short), null, "fallback").allowOptionId)
        }
    }

    @Test
    fun `approval measurements include tool slots in nested titles`() {
        inBothLanguages { chinese, _ ->
            for (nested in listOf(false, true)) {
                val prefix = (if (nested) "A · " else "") + (if (chinese) "想使用 " else "Wants to use ")
                fun entry(size: Int): ToolEntry {
                    val name = "kettu_" + "x".repeat(size)
                    val use = """{"key":"attention.wantsToUse","params":{"tool":"$name"}}"""
                    val message = if (nested) """{"key":"joined.dot","params":{"first":"A","rest":$use}}""" else use
                    val template = requireNotNull(HostMessage.fromJson(Json.parseToJsonElement(message)))
                    val kind = if (nested) ToolEntry.Kind.THINK else ToolEntry.Kind.OTHER
                    return ToolEntry(id = "t", title = "Tool", titleTemplate = template, toolKind = kind)
                }
                val long = entry(99 - prefix.length - "kettu_".length)
                val shown = buildPermissionRequestPresentation(long)
                assertTrue(shown.headline.startsWith(prefix + "kettu_"))
                assertEquals(99, shown.headline.length)
                assertFalse(shown.fitsOneLine)
                assertFalse(shown.offersAllowOnce)

                val small = entry(38 - visualTextUnits(prefix) - "kettu_".length)
                val request = ThreadRequest.Permission(
                    tool = small,
                    permission = PendingPermission(
                        requestId = "r",
                        options = listOf(PendingPermission.Option("allow", "Allow once", PermissionKind.ALLOW_ONCE)),
                    ),
                )
                val widget = resolveWidgetRequest(null, listOf(request), null, "fallback")
                assertEquals(38, visualTextUnits(widget.summary))
                assertNull(widget.allowOptionId)
            }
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
    fun `kind samples obey Rule 1 across ToolEntry, BotWorkRequestEntry, humanizeToolTitle, and ToolNames`() {
        val kinds = loadSamples().getValue("kinds").jsonArray
        assertTrue(kinds.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in kinds) {
                val sample = el.jsonObject
                val kindRaw = sample.getValue("kind").jsonPrimitive.content
                val kind = ToolEntry.Kind.fromRaw(kindRaw)
                val title = sample.getValue("title").jsonPrimitive.content
                val rawInput = sample["rawInput"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.contentOrNull
                val shows = sample.stringList("shows")
                val keeps = sample.stringList("keeps")

                val entry = ToolEntry(id = "t1", title = title, toolKind = kind, rawInput = rawInput)
                val workReq = BotWorkRequestEntry(id = "w1", toolTitle = title, toolKind = kind, rawInput = rawInput)

                for ((surface, shown) in listOf(
                    "ToolEntry.displayTitle" to entry.displayTitle,
                    "BotWorkRequestEntry.displayTitle" to workReq.displayTitle,
                )) {
                    if (shows.isNotEmpty()) {
                        assertNoKettu(shown, "$surface($kindRaw/$title, zh=$chinese)")
                        assertTrue(shown.contains(appName), "$surface($kindRaw/$title, zh=$chinese): missing <$appName> in <$shown>")
                        for (expected in shows) {
                            assertTrue(shown.contains(expected), "$surface($kindRaw/$title, zh=$chinese): missing <$expected> in <$shown>")
                        }
                    }
                    if (keeps.isNotEmpty()) {
                        assertEquals(title, shown, "$surface($kindRaw/$title, zh=$chinese)")
                        assertFalse(shown.contains(appName), "$surface($kindRaw/$title, zh=$chinese): unexpected <$appName> in <$shown>")
                        for (keep in keeps) {
                            assertTrue(shown.contains(keep), "$surface($kindRaw/$title, zh=$chinese): missing <$keep> in <$shown>")
                        }
                    }
                }

                val humanized = humanizeToolTitle(entry)
                val resolved = ToolNames.resolve(entry, done = true)
                if (shows.isNotEmpty()) {
                    assertNoKettu(humanized, "humanizeToolTitle($kindRaw/$title, zh=$chinese)")
                    assertNoKettu(resolved.name, "ToolNames.resolve($kindRaw/$title, zh=$chinese)")
                }
                if (keeps.isNotEmpty()) {
                    assertEquals(title, humanized, "humanizeToolTitle($kindRaw/$title, zh=$chinese)")
                    assertFalse(humanized.contains(appName))
                    assertEquals(title, resolved.target, "ToolNames.resolve.target($kindRaw/$title, zh=$chinese)")
                    assertFalse(resolved.name.contains(appName))
                }

                if (rawInput == null) {
                    val session = SessionSummary(
                        id = "s1",
                        agentId = "claude-code",
                        projectPath = "/work",
                        status = SessionStatus.RUNNING,
                        activity = SessionActivity(entryId = "e1", toolKind = kind, title = title, startedAt = 0.0),
                    )
                    val workText = requireNotNull(session.currentWorkText())
                    if (shows.isNotEmpty()) {
                        assertNoKettu(workText, "currentWorkText($kindRaw/$title, zh=$chinese)")
                        assertTrue(workText.contains(appName))
                        for (expected in shows) assertTrue(workText.contains(expected))
                    }
                    if (keeps.isNotEmpty()) {
                        assertEquals(title, workText, "currentWorkText($kindRaw/$title, zh=$chinese)")
                        assertFalse(workText.contains(appName))
                    }
                }
            }
        }
    }

    @Test
    fun `body samples obey Rule 2 across permissionBody, unloaded LivePendingApproval, and notifications`() {
        val bodies = loadSamples().getValue("bodies").jsonArray
        assertTrue(bodies.isNotEmpty())
        inBothLanguages { chinese, appName ->
            for (el in bodies) {
                val sample = el.jsonObject
                val body = sample.getValue("body").jsonPrimitive.content
                val shows = sample.stringList("shows")
                val keeps = sample.stringList("keeps")

                val permBody = McpCall.permissionBody(body)
                val unloadedLive = requireNotNull(LivePendingApproval(summary = body, denyRequestId = "r1").shownSummary)
                val noticeFallback = NoticeWords.of(
                    HostAttention(
                        kind = HostAttention.Kind.PERMISSION,
                        sessionId = "s1",
                        title = "Session",
                        body = body,
                        parts = null,
                    ),
                ).body
                val unloadedNotif = resolveApprovalNotificationContent(
                    summary = body,
                    allowOnce = null,
                    denyRequestId = "r1",
                    showsDetails = true,
                    isDestructive = false,
                    requireBiometricForAllow = false,
                    requestLoaded = false,
                ).body

                for ((surface, shown) in listOf(
                    "McpCall.permissionBody" to permBody,
                    "LivePendingApproval.shownSummary" to unloadedLive,
                    "NoticeWords.of" to noticeFallback,
                    "resolveApprovalNotificationContent" to unloadedNotif,
                )) {
                    if (shows.isNotEmpty()) {
                        assertNoKettu(shown, "$surface($body, zh=$chinese)")
                        assertTrue(shown.contains(appName), "$surface($body, zh=$chinese): missing <$appName> in <$shown>")
                        for (expected in shows) {
                            assertTrue(shown.contains(expected), "$surface($body, zh=$chinese): missing <$expected> in <$shown>")
                        }
                    }
                    if (keeps.isNotEmpty()) {
                        assertEquals(body, shown, "$surface($body, zh=$chinese)")
                        assertFalse(shown.contains(appName), "$surface($body, zh=$chinese): unexpected <$appName> in <$shown>")
                        for (keep in keeps) {
                            assertTrue(shown.contains(keep), "$surface($body, zh=$chinese): missing <$keep> in <$shown>")
                        }
                    }
                }
            }
        }
    }

    @Test
    fun `context samples obey Rule 3 in formatContextListItem and isolate kettu-kettu to usage lists`() {
        val contextSamples = loadSamples().getValue("context").jsonArray
        assertTrue(contextSamples.isNotEmpty())
        inBothLanguages { chinese, appName ->
            val listName = if (chinese) "MCP 工具" else "MCP tools"
            for (el in contextSamples) {
                val sample = el.jsonObject
                val name = sample.getValue("name").jsonPrimitive.content
                val server = sample["server"]?.takeIf { it !is JsonNull }?.jsonPrimitive?.contentOrNull
                val shows = sample.stringList("shows")
                val keeps = sample.stringList("keeps")

                val row = formatContextListItem(
                    item = ContextList.Item(name = name, detail = server, tokens = "~200"),
                    listName = listName,
                )
                if (shows.isNotEmpty()) {
                    assertNoKettu(row.name, "context($name/$server, zh=$chinese)")
                    assertTrue(row.name.contains(appName), "context($name/$server, zh=$chinese): missing <$appName> in <${row.name}>")
                    for (expected in shows) {
                        assertTrue(row.name.contains(expected), "context($name/$server, zh=$chinese): missing <$expected> in <${row.name}>")
                    }
                    assertNull(row.detail, "context($name/$server, zh=$chinese): expected null detail")
                }
                if (keeps.isNotEmpty()) {
                    assertEquals(name, row.name, "context($name/$server, zh=$chinese)")
                    assertEquals(server, row.detail, "context($name/$server, zh=$chinese)")
                    assertFalse(row.name.contains(appName))
                    assertFalse(row.detail.orEmpty().contains(appName))
                    val combined = listOfNotNull(row.name, row.detail).joinToString(" ")
                    for (keep in keeps) {
                        assertTrue(combined.contains(keep), "context($name/$server, zh=$chinese): missing <$keep> in <$combined>")
                    }
                }
            }

            // Codex kettu-kettu(-N) aliases count as built-in ONLY in usage/context MCP lists.
            assertEquals(
                appName,
                formatContextListItem(ContextList.Item(name = "kettu", detail = null, tokens = "~1k"), listName).name,
            )
            assertEquals(
                appName,
                formatContextListItem(ContextList.Item(name = "kettu-kettu", detail = null, tokens = "~1k"), listName).name,
            )
            assertEquals(
                appName,
                formatContextListItem(ContextList.Item(name = "kettu-kettu-2", detail = null, tokens = "~1k"), listName).name,
            )
            val codexDetailRow = formatContextListItem(
                ContextList.Item(name = "browser_tabs", detail = "kettu-kettu-2", tokens = "~200"),
                listName,
            )
            assertNoKettu(codexDetailRow.name, "context.codexDetail(zh=$chinese)")
            assertTrue(codexDetailRow.name.contains(appName))
            assertTrue(codexDetailRow.name.contains("browser_tabs"))
            assertNull(codexDetailRow.detail)

            // Non-MCP lists such as Memory files stay verbatim even when named kettu.
            val memoryFile = formatContextListItem(
                item = ContextList.Item(name = "kettu", detail = "~/kettu/notes.md", tokens = "~100"),
                listName = "Memory files",
            )
            assertEquals("kettu", memoryFile.name)
            assertEquals("~/kettu/notes.md", memoryFile.detail)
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
    fun `loaded commands after heldTo stay verbatim with Allow once across notification, Live Updates, and widget`() {
        inBothLanguages { chinese, appName ->
            val allow = HostAttention.AllowOnce(requestId = "r1", optionId = "allow-r1")

            for (cmd in listOf("kettu/log", "kettu_sync", "mcp__kettu__sync")) {
                val req = ThreadRequest.Permission(
                    tool = ToolEntry(id = "t-cmd", title = cmd, toolKind = ToolEntry.Kind.EXECUTE, rawInput = cmd),
                    permission = PendingPermission(
                        requestId = "r1",
                        options = listOf(
                            PendingPermission.Option("allow-r1", "Allow once", PermissionKind.ALLOW_ONCE),
                            PendingPermission.Option("deny-r1", "Deny", PermissionKind.REJECT_ONCE),
                        ),
                    ),
                )
                val notice = LivePendingApproval(allowOnce = allow, summary = "Wants to run $cmd", denyRequestId = "r1")
                val held = notice.heldTo(listOf(req))
                assertEquals(cmd, held.summary, "held.summary($cmd, zh=$chinese)")
                assertEquals(cmd, held.shownSummary, "held.shownSummary($cmd, zh=$chinese)")
                assertEquals(allow, held.allowOnce, "held.allowOnce($cmd, zh=$chinese)")

                // System notification keeps raw command and keeps Allow once.
                val notif = resolveApprovalNotificationContent(
                    summary = "Wants to run $cmd",
                    allowOnce = allow,
                    denyRequestId = "r1",
                    showsDetails = true,
                    isDestructive = false,
                    requireBiometricForAllow = false,
                    kept = held,
                    requestLoaded = true,
                )
                assertEquals(cmd, notif.shownSummary, "notif.shownSummary($cmd, zh=$chinese)")
                assertEquals(cmd, notif.body, "notif.body($cmd, zh=$chinese)")
                assertEquals(allow, notif.gatedAllowOnce, "notif.gatedAllowOnce($cmd, zh=$chinese)")

                // Live Updates keep raw command and keep Allow once enabled.
                val state = LiveUpdateReducer().reduce(
                    sessions = listOf(
                        LiveSessionSnapshot(
                            hostId = "h1",
                            hostName = "Studio",
                            sessionId = "s1",
                            agentId = "claude-code",
                            agentName = "Claude Code",
                            title = "Work",
                            status = SessionStatus.AWAITING_PERMISSION,
                            permissionCount = 1,
                            turnStartedAtMs = 1_000L,
                            choices = NotificationChoices(),
                            pendingApproval = held,
                        ),
                    ),
                    appInForeground = false,
                    showLockScreenDetails = true,
                    nowMs = 5_000L,
                )
                val liveContent = buildLiveUpdateContent(state, nowMs = 5_000L)
                val liveActions = resolveLiveNotificationActions(state) as LiveNotificationActionsSpec.Approval
                assertEquals(cmd, state.leadApprovalSummary, "live.leadApprovalSummary($cmd, zh=$chinese)")
                assertTrue(cmd in liveContent.expandedBody, "live.expandedBody($cmd, zh=$chinese): <${liveContent.expandedBody}>")
                assertFalse(liveContent.expandedBody.contains(appName))
                assertTrue(liveActions.allowOnceEnabled, "live.allowOnceEnabled($cmd, zh=$chinese)")

                // Widget keeps raw command and keeps Allow once.
                val widget = resolveWidgetRequest(
                    live = notice,
                    waiting = listOf(req),
                    cached = null,
                    fallbackSummary = "fallback",
                )
                assertEquals(cmd, widget.summary, "widget.summary($cmd, zh=$chinese)")
                assertEquals("allow-r1", widget.allowOptionId, "widget.allowOptionId($cmd, zh=$chinese)")
            }

            // Loaded built-in MCP tool request shows app name and preserves dev's Allow once action.
            val mcpReq = ThreadRequest.Permission(
                tool = ToolEntry(id = "t-mcp", title = "kettu: browser_tabs", toolKind = ToolEntry.Kind.OTHER, rawInput = null),
                permission = PendingPermission(
                    requestId = "r1",
                    options = listOf(
                        PendingPermission.Option("allow-r1", "Allow once", PermissionKind.ALLOW_ONCE),
                        PendingPermission.Option("deny-r1", "Deny", PermissionKind.REJECT_ONCE),
                    ),
                ),
            )
            val mcpNotice = LivePendingApproval(allowOnce = allow, summary = "Wants to use kettu: browser_tabs", denyRequestId = "r1")
            val mcpHeld = mcpNotice.heldTo(listOf(mcpReq))
            val mcpShown = requireNotNull(mcpHeld.shownSummary)
            assertNoKettu(mcpShown, "mcpHeld.shownSummary(zh=$chinese)")
            assertTrue(mcpShown.contains(appName))
            assertTrue(mcpShown.contains("browser_tabs"))
            assertEquals(allow, mcpHeld.allowOnce)

            val mcpNotif = resolveApprovalNotificationContent(
                summary = "Wants to use kettu: browser_tabs",
                allowOnce = allow,
                denyRequestId = "r1",
                showsDetails = true,
                isDestructive = false,
                requireBiometricForAllow = false,
                kept = mcpHeld,
                requestLoaded = true,
            )
            assertEquals(mcpShown, mcpNotif.body)
            assertEquals(allow, mcpNotif.gatedAllowOnce)

            val mcpLiveState = LiveUpdateReducer().reduce(
                sessions = listOf(
                    LiveSessionSnapshot(
                        hostId = "h1",
                        hostName = "Studio",
                        sessionId = "s1",
                        agentId = "claude-code",
                        agentName = "Claude Code",
                        title = "Work",
                        status = SessionStatus.AWAITING_PERMISSION,
                        permissionCount = 1,
                        turnStartedAtMs = 1_000L,
                        choices = NotificationChoices(),
                        pendingApproval = mcpHeld,
                    ),
                ),
                appInForeground = false,
                showLockScreenDetails = true,
                nowMs = 5_000L,
            )
            val mcpLiveContent = buildLiveUpdateContent(mcpLiveState, nowMs = 5_000L)
            val mcpLiveActions = resolveLiveNotificationActions(mcpLiveState) as LiveNotificationActionsSpec.Approval
            assertEquals(mcpShown, mcpLiveState.leadApprovalSummary)
            assertTrue(mcpShown in mcpLiveContent.expandedBody)
            assertTrue(mcpLiveActions.allowOnceEnabled)

            val mcpWidget = resolveWidgetRequest(
                live = mcpNotice,
                waiting = listOf(mcpReq),
                cached = null,
                fallbackSummary = "fallback",
            )
            assertEquals(mcpShown, mcpWidget.summary)
            assertEquals("allow-r1", mcpWidget.allowOptionId)
        }
    }

    @Test
    fun `approval button labels obey Rule 4 and deduplicate on raw labels per Rule 5`() {
        inBothLanguages { chinese, appName ->
            val ruleMeta = Json.parseToJsonElement(
                """
                {"label": {"key": "permission.allowAlways"},
                 "changes": [{"label": {"key": "permission.addRules"},
                              "place": {"key": "permission.place.project"},
                              "items": ["`mcp__kettu__read_kettu_guide`"]}]}
                """,
            ).jsonObject
            val withMeta = PendingPermission.Option(
                id = "opt-meta",
                name = "Always allow `mcp__kettu__read_kettu_guide` in this project",
                kind = PermissionKind.ALLOW_ALWAYS,
                ruleMeta = ruleMeta,
            )
            val metaLabel = localizedPermissionOptionLabel(withMeta)
            assertNoKettu(metaLabel, "button.ruleMeta(zh=$chinese)")
            assertTrue(metaLabel.contains("`$appName"))
            assertTrue(metaLabel.contains("read_guide`"))

            val rawMcp = PendingPermission.Option(
                id = "opt-raw",
                name = "Always allow `mcp__kettu__browser_click` in this project",
                kind = PermissionKind.ALLOW_ALWAYS,
            )
            val rawLabel = localizedPermissionOptionLabel(rawMcp)
            assertNoKettu(rawLabel, "button.raw(zh=$chinese)")
            assertTrue(rawLabel.contains("`$appName"))
            assertTrue(rawLabel.contains("browser_click`"))

            // Command prefixes, non-mcp__kettu__ spans, and third-party servers stay verbatim.
            for (verbatim in listOf(
                "Always allow `kettu_sync`",
                "Always allow `kettu: browser_tabs`",
                "Always allow `mcp__kettu-fork__browser_click`",
                "Always allow `mcp__github__kettu_search`",
            )) {
                val opt = PendingPermission.Option(id = "o", name = verbatim, kind = PermissionKind.ALLOW_ALWAYS)
                assertEquals(verbatim, localizedPermissionOptionLabel(opt), "button.verbatim($verbatim, zh=$chinese)")
                assertFalse(localizedPermissionOptionLabel(opt).contains(appName))
            }

            // Rule 5: deduplication compares raw option labels, not display-renamed labels.
            val optGuideRaw = PendingPermission.Option("o1", "Always allow `mcp__kettu__read_kettu_guide`", PermissionKind.ALLOW_ALWAYS)
            val optGuideAlias = PendingPermission.Option("o2", "Always allow `mcp__kettu__read_guide`", PermissionKind.ALLOW_ALWAYS)
            val deduped = distinctPermissionOptionsByLabel(
                listOf(
                    OrderedPermissionOption(optGuideRaw, PermissionActionRole.Secondary),
                    OrderedPermissionOption(optGuideAlias, PermissionActionRole.Secondary),
                ),
            )
            assertEquals(2, deduped.size)
        }
    }

    @Test
    fun `notifications rename AttentionParts Use and leave commands and questions verbatim`() {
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

            // Shell commands and questions stay verbatim.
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

            val questionFallback = NoticeWords.of(
                HostAttention(
                    kind = HostAttention.Kind.PERMISSION,
                    sessionId = "s1",
                    title = "Session",
                    body = "Asks: kettu: browser_tabs",
                    parts = null,
                ),
            )
            assertEquals("Asks: kettu: browser_tabs", questionFallback.body)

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
    fun `humanizeToolTitle renames mixed dotted lists, wrapped names, and labels`() {
        inBothLanguages { chinese, appName ->
            val mixed = humanizeToolTitle(ToolEntry(id = "t1", title = "kettu.a_tool_added_later, github.search_issues"))
            assertNoKettu(mixed, "humanizeToolTitle.mixed(zh=$chinese)")
            assertTrue(mixed.contains(appName))
            assertTrue(mixed.contains("a_tool_added_later"))
            assertTrue(mixed.contains("github: search_issues"))

            val wrapped = humanizeToolTitle(ToolEntry(id = "t2", title = "mcp_kettu_list_sessions"))
            assertNoKettu(wrapped, "humanizeToolTitle.wrapped(zh=$chinese)")
            assertTrue(wrapped.contains(appName))
            assertTrue(wrapped.contains("list_sessions"))
            val other = "mcp_kettu_a_tool_added_later"
            assertEquals(other, humanizeToolTitle(ToolEntry(id = "other", title = other)))

            val labeled = humanizeToolTitle(ToolEntry(id = "t3", title = "Run", label = "kettu: a_tool_added_later"))
            assertNoKettu(labeled, "humanizeToolTitle.labeled(zh=$chinese)")
            assertTrue(labeled.contains(appName))

            val command = humanizeToolTitle(ToolEntry(id = "t4", title = "cat ~/kettu/notes.md"))
            assertEquals("cat ~/kettu/notes.md", command)
        }
    }

    @Test
    fun `elicitation cards rename exact built-in server id while work-asks elicitation message stays verbatim`() {
        inBothLanguages { _, appName ->
            assertEquals(appName, displayElicitationServer("kettu"))
            assertEquals("kettu-kettu", displayElicitationServer("kettu-kettu"))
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

            // WorkAsks elicitation label carries the server's question message, not a server id: keep verbatim.
            val msgKettu = formatWorkAsksAction(FromYuyuEvent.WorkAsks(ask = "elicitation", label = "kettu"))
            assertTrue(msgKettu.contains("kettu"))
            assertFalse(msgKettu.contains(appName))

            val msgFile = formatWorkAsksAction(FromYuyuEvent.WorkAsks(ask = "elicitation", label = "kettu.log"))
            assertTrue(msgFile.contains("kettu.log"))
            assertFalse(msgFile.contains(appName))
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
    fun `buildSessionExportJson preserves raw tool titles regardless of UI language`() {
        inBothLanguages { chinese, appName ->
            val entries = listOf(
                ThreadEntry.Tool(ToolEntry(id = "t1", title = "mcp__kettu__read_kettu_guide")),
                ThreadEntry.Tool(ToolEntry(id = "t2", title = "kettu/log", toolKind = ToolEntry.Kind.EXECUTE)),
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
            assertEquals("mcp__kettu__read_kettu_guide", firstTitle, "exportJson.raw(zh=$chinese)")
            assertFalse(firstTitle.contains(appName))
            assertEquals("kettu/log", secondTitle, "exportJson.cmd(zh=$chinese)")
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

    @Test
    fun `pluginDenialDisplayRequest brands only explicit built-in MCP tool ids`() {
        inBothLanguages { chinese, appName ->
            val sep = if (chinese) "：" else ": "
            assertEquals(
                "$appName${sep}list_sessions",
                pluginDenialDisplayRequest("mcp__kettu__list_sessions"),
            )
            assertEquals(
                "$appName${sep}browser_navigate",
                pluginDenialDisplayRequest("kettu: browser_navigate"),
            )
            assertEquals(
                "$appName${sep}list_sessions, mcp__github__list_issues",
                pluginDenialDisplayRequest("mcp__kettu__list_sessions, mcp__github__list_issues"),
            )
            for (verbatim in listOf(
                "kettu/log",
                "kettu_sync",
                "echo kettu: x",
                "mcp__github__list_issues",
                "mcp__kettu__list_sessions, kettu_sync",
            )) {
                assertEquals(verbatim, pluginDenialDisplayRequest(verbatim))
            }
        }
    }

    @Test
    fun `sideChatStepDisplayTitle renames Codex other steps and leaves commands verbatim`() {
        inBothLanguages { chinese, appName ->
            val sep = if (chinese) "：" else ": "
            assertEquals(
                "$appName${sep}read_guide",
                sideChatStepDisplayTitle(SideChatEntry.Step(kind = "other", title = "kettu read_kettu_guide")),
            )
            assertEquals(
                "kettu status",
                sideChatStepDisplayTitle(SideChatEntry.Step(kind = "run", title = "kettu status")),
            )
        }
    }

    @Test
    fun `workflow use state marks built-in kettu server and skills ready while respecting user library`() {
        inBothLanguages { _, appName ->
            val empty = MarketSettings()
            val builtinServer = workflowMcpUseState("kettu", empty, emptyMap())
            assertEquals(appName, builtinServer.displayName)
            assertTrue(builtinServer.ready)

            val builtinServerUpper = workflowMcpUseState("Kettu", empty, emptyMap())
            assertEquals(appName, builtinServerUpper.displayName)
            assertTrue(builtinServerUpper.ready)

            val missingServer = workflowMcpUseState("github", empty, emptyMap())
            assertEquals("github", missingServer.displayName)
            assertFalse(missingServer.ready)

            for (known in listOf("kettu-artifacts", "yuyu-artifacts", "Kettu-Artifacts", "Yuyu-Artifacts")) {
                val builtinSkill = workflowSkillUseState(known, empty)
                assertEquals("yuyu-artifacts", builtinSkill.displayName)
                assertTrue(builtinSkill.ready)
            }

            for (unknown in listOf("kettu-release-notes", "kettu-x", "yuyu-foo", "my-kettu-tool")) {
                val missingSkill = workflowSkillUseState(unknown, empty)
                assertEquals(unknown, missingSkill.displayName)
                assertFalse(missingSkill.ready)
            }

            val shadowedOff = MarketSettings(
                skills = listOf(
                    MarketSkill(id = "local:kettu-artifacts", name = "kettu-artifacts", source = "local", on = false),
                ),
            )
            val shadowedOffRow = workflowSkillUseState("kettu-artifacts", shadowedOff)
            assertEquals("kettu-artifacts", shadowedOffRow.displayName)
            assertFalse(shadowedOffRow.ready)

            val shadowedOn = MarketSettings(
                skills = listOf(
                    MarketSkill(id = "local:kettu-artifacts", name = "kettu-artifacts", source = "local", on = true),
                ),
            )
            val shadowedOnRow = workflowSkillUseState("kettu-artifacts", shadowedOn)
            assertEquals("kettu-artifacts", shadowedOnRow.displayName)
            assertTrue(shadowedOnRow.ready)
        }
    }
}
