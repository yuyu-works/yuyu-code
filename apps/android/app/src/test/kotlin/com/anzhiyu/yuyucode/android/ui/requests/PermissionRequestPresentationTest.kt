package com.anzhiyu.yuyucode.android.ui.requests

import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.answerCall
import com.anzhiyu.yuyucode.android.app.batchPermissionAnswerSpec
import com.anzhiyu.yuyucode.android.system.CachedPendingApproval
import com.anzhiyu.yuyucode.android.system.LivePendingApproval
import com.anzhiyu.yuyucode.android.system.PendingWidgetApprovalCache
import com.anzhiyu.yuyucode.android.ui.bots.botWorkPermission
import com.anzhiyu.yuyucode.android.ui.overview.isInboxEntryBatchEligible
import com.anzhiyu.yuyucode.android.ui.overview.resolveInboxRowTitle
import com.anzhiyu.yuyucode.android.ui.swarm.permissionApproval
import com.anzhiyu.yuyucode.android.widget.WidgetSessionItem
import com.anzhiyu.yuyucode.android.widget.resolveWidgetRequest
import com.anzhiyu.yuyucode.android.widget.resolveWidgetSessionApproval
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ContentDigest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.ToolInputDigest
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

/**
 * What a request would do and what the agent says about it never trade places, and Allow is
 * offered only where all of it can be read.
 */
class PermissionRequestPresentationTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        PendingWidgetApprovalCache.clear()
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
        PendingWidgetApprovalCache.clear()
    }

    private fun request(
        input: String? = SHORT,
        description: String? = null,
        reason: String? = null,
        label: String? = null,
        title: String = TITLE,
        kind: ToolEntry.Kind = ToolEntry.Kind.EXECUTE,
        paths: List<String> = emptyList(),
        content: List<ToolContent> = emptyList(),
        digest: ToolInputDigest? = null,
        id: String = "r1",
        risk: PermissionRisk = PermissionRisk.SAFE,
    ) = ThreadRequest.Permission(
        tool = ToolEntry(
            id = "tool-$id",
            title = title,
            toolKind = kind,
            rawInput = input,
            rawInputDigest = digest,
            description = description,
            label = label,
            locations = paths.map { ToolEntry.Location(it) },
            content = content,
        ),
        permission = PendingPermission(
            requestId = id,
            options = listOf(
                PendingPermission.Option("allow-$id", "Allow once", PermissionKind.ALLOW_ONCE),
                PendingPermission.Option("deny-$id", "Deny", PermissionKind.REJECT_ONCE),
            ),
            risk = risk,
            reason = reason,
        ),
    )

    private fun entry(request: ThreadRequest): WaitingRequestEntry {
        val host = HostModel(
            knownHost = KnownHost(name = "Test", publicKey = ByteArray(32) { 1 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val state = HostUiState(id = "h1", name = "Test")
        val session = SessionSummary(id = "s1", agentId = "claude-code", projectPath = "/work", status = SessionStatus.READY)
        return WaitingRequestEntry(
            id = "e1",
            needItem = NeedItem(host, state, null, NeedItem.Kind.Session(session), null, 0.0),
            request = request,
            askedAt = 0.0,
        )
    }

    private fun rowTitle(request: ThreadRequest) =
        resolveInboxRowTitle(entry(request), RequestStore.Snapshot()).first

    @Test
    fun commandContextRequiresReview() {
        val plain = request(input = "pwd")
        assertTrue(buildPermissionRequestPresentation(plain).offersAllowOnce)
        for (input in listOf(
            """{"command":"pwd","cwd":"/demo/sub"}""",
            """{"command":"pwd","env":{"NODE_ENV":"demo","API_TOKEN":"sample"}}""",
            """{"command":"pwd","remote":{"host":"demo"}}""",
            "{",
        )) {
            val encoded = JsonPrimitive(input)
            val wire = Json.parseToJsonElement(
                """{"kind":"tool","id":"t","title":"Run","toolKind":"execute","rawInput":"pwd","commandInput":$encoded}""",
            )
            val req = plain.copy(tool = (ThreadEntry.fromJson(wire.jsonObject) as ThreadEntry.Tool).entry)
            val shown = buildPermissionRequestPresentation(req)
            assertFalse(shown.offersAllowOnce)
            assertFalse(isInboxEntryBatchEligible(entry(req)))
            assertNull(widget(null, listOf(req)).allowOptionId)
            assertNull(permissionApproval(req, "e1", "tester", "s1", 0L).approveOptionId)
            assertFalse(shown.headline.contains("demo"))
            assertFalse(shown.inputText.orEmpty().contains("sample"))
            if (input != "{") assertTrue(shown.inputText.orEmpty().contains("demo"))
        }
    }

    @Test
    fun commandReviewKeepsTheCommandWhenPathsReplaceIt() {
        for ((kind, paths, target) in listOf(
            Triple(ToolEntry.Kind.READ, listOf("/demo/file"), "/demo/file"),
            Triple(ToolEntry.Kind.READ, emptyList(), "cat file"),
            Triple(ToolEntry.Kind.SEARCH, listOf("/demo/file"), "cat file"),
        )) {
            val tool = request(input = "cat file", kind = kind, paths = paths).tool.copy(
                commandInput = """{"command":"cat file","cwd":"/demo/sub","env":{"DEMO_TOKEN":"sample"}}""",
            )
            val shown = buildPermissionRequestPresentation(tool)
            assertEquals(target, shown.targetText)
            val detail = requireNotNull(shown.inputText)
            assertEquals(target != "cat file", detail.contains("cat file"))
            assertTrue(detail.contains("/demo/sub"))
            assertFalse(detail.contains("sample"))
            assertFalse(shown.offersAllowOnce)
            assertEquals(AllowStep.SHOW, allowStep(shown, inOwnSession = true, folded = true))
            assertEquals(AllowStep.ANSWER, allowStep(shown, inOwnSession = true))
        }
    }

    @Test
    fun selfContainedCommandsStillRequireFullReview() {
        for ((kind, command, paths) in listOf(
            Triple(ToolEntry.Kind.READ, "\"cat file\"", listOf("/demo/file")),
            Triple(ToolEntry.Kind.SEARCH, "\"rg word\"", emptyList()),
            Triple(ToolEntry.Kind.READ, """["ls","a b"]""", emptyList()),
        )) {
            val plain = request(input = null, kind = kind, paths = paths)
            val input = """{"command":$command,"cwd":"/demo/sub","env":{"DEMO_TOKEN":"sample"}}"""
            val req = plain.copy(tool = plain.tool.copy(commandInput = input))
            val shown = buildPermissionRequestPresentation(req)
            assertFalse(shown.textMissing)
            assertFalse(shown.inputCut)
            assertTrue(shown.inputText.orEmpty().contains(command))
            assertTrue(shown.inputText.orEmpty().contains("/demo/sub"))
            assertFalse(shown.inputText.orEmpty().contains("sample"))
            assertFalse(shown.headline.contains("/demo/sub"))
            assertFalse(shown.offersAllowOnce)
            assertFalse(isInboxEntryBatchEligible(entry(req)))
            assertEquals(AllowStep.SHOW, allowStep(shown, inOwnSession = true, folded = true))
        }
    }

    @Test
    fun missingCommandFieldsAndReferencesCannotUseTheTitle() {
        val full = """{"command":"ls","cwd":"/demo"}"""
        val plain = request(input = null, kind = ToolEntry.Kind.READ, title = "ls")
        for (input in listOf(
            """{"cwd":"/demo"}""", """{"command":"ls"}""", """{"command":[" "],"cwd":"/demo"}""",
            """{"command":"ls","cwd":" "}""", """{"command":["ls",2],"cwd":"/demo"}""",
            """{"command":"ls","cwd":"/token=sample"}""",
            """{"command":{"prefix":"sh -c ","suffix":""},"cwd":"/demo"}""",
            """{"command":{"lengths":[2]},"cwd":"/demo"}""", full + "\n{\"env\":\"sample\n…",
        )) {
            val shown = buildPermissionRequestPresentation(plain.tool.copy(commandInput = input))
            assertFalse(shown.inputText.orEmpty().contains("sample"))
            assertEquals(AllowStep.OPEN, allowStep(shown, inOwnSession = true))
        }
        val inconsistent = plain.tool.copy(
            rawInput = "ls", commandInput = """{"command":{"lengths":[1,1]},"cwd":"/demo"}""",
        )
        assertTrue(buildPermissionRequestPresentation(inconsistent).incompleteContext)
        val digested = plain.tool.copy(commandInput = full, rawInputDigest = ToolInputDigest(size = 100, lines = 2))
        assertTrue(buildPermissionRequestPresentation(digested).incompleteContext)
    }

    @Test
    fun commandContextExpandsStoredArgumentsAndHidesClippedTails() {
        val plain = request(input = "echo a b")
        fun shown(input: String) = buildPermissionRequestPresentation(plain.copy(tool = plain.tool.copy(commandInput = input)))
        val args = shown("""{"command":{"lengths":[4,3]},"cwd":"/demo"}""")
        assertTrue(args.inputText.orEmpty().contains("""["echo","a b"]"""))
        val wrapped = shown("""{"command":{"prefix":"sh -c ","suffix":""},"cwd":"/demo"}""" + "\n{\"env\":\"sample\n…")
        assertTrue(wrapped.inputText.orEmpty().contains("sh -c echo a b"))
        assertFalse(wrapped.inputText.orEmpty().contains("sample"))
        assertEquals(AllowStep.OPEN, allowStep(wrapped, inOwnSession = true))
    }

    @Test
    fun fileRequestsKeepAllTargetsForReview() {
        val notice = LivePendingApproval(allowOnce = HostAttention.AllowOnce("r1", "allow-r1"), summary = TITLE)
        for (input in listOf("""{"changes":["a.ts","b.ts"]}""", """{"source":"a.ts","destination":"a.ts "}""")) {
            val req = request(
                input = input,
                kind = ToolEntry.Kind.EDIT,
                content = listOf(ToolContent.Diff(path = "a.ts", oldText = "a", newText = "b")),
            )
            val shown = buildPermissionRequestPresentation(req)
            assertEquals(input, shown.inputText)
            assertFalse(buildPermissionRequestPresentation(request(input = input, kind = ToolEntry.Kind.EDIT)).fitsOneLine)
            assertFalse(buildPermissionRequestPresentation(request(input = input, kind = ToolEntry.Kind.MOVE)).fitsOneLine)
            assertNull(notice.heldTo(listOf(req)).allowOnce)
            assertFalse(isInboxEntryBatchEligible(entry(req)))
            assertNull(widget(null, listOf(req)).allowOptionId)
            assertEquals(AllowStep.SHOW, allowStep(shown, inOwnSession = true, folded = true))
            assertEquals(AllowStep.ANSWER, allowStep(shown, inOwnSession = true, folded = false))
        }
    }

    @Test
    fun `the command is shown with a description, a reason, both or none`() {
        for ((description, reason) in listOf(null to null, WORDS to null, null to WHY, WORDS to WHY)) {
            val req = request(description = description, reason = reason, label = "Tidy up")
            val shown = buildPermissionRequestPresentation(req)
            assertEquals(SHORT, shown.targetText)
            assertEquals(listOfNotNull("Tidy up", description, reason), shown.agentWords)
            assertEquals(SHORT, requestHeadline(req))
            assertEquals(SHORT, rowTitle(req))

            val approval = permissionApproval(req, "e1", "tester", "s1", 0L)
            assertEquals(SHORT, approval.title)
            assertNull(approval.ask)
            assertEquals(req, approval.permission)
        }
    }

    @Test
    fun `a Bot's work request shows the command, and its reason apart`() {
        val req = request(reason = WHY)
        val work = ThreadRequest.BotWorkRequest(
            BotWorkRequestEntry(
                id = "w1",
                workSessionTitle = "Work session",
                toolTitle = TITLE,
                toolKind = ToolEntry.Kind.EXECUTE,
                rawInput = MULTI,
                permission = req.permission,
                reason = WORDS,
            ),
        )
        val shown = buildPermissionRequestPresentation(botWorkPermission(work.entry)!!)
        assertEquals(MULTI, shown.targetText)
        assertEquals(listOf(WORDS, WHY), shown.agentWords)
        assertEquals("pnpm build ↵ rm -r out", requestHeadline(work))
    }

    @Test
    fun `a command of several lines says so on one line and keeps its whole text`() {
        val req = request(input = MULTI, description = WORDS)
        assertEquals(MULTI, buildPermissionRequestPresentation(req).targetText)
        assertEquals("pnpm build ↵ rm -r out", rowTitle(req))
        assertEquals("pnpm build ↵ rm -r out", requestHeadline(req))
    }

    @Test
    fun `a first line that is a comment does not hide the lines after it`() {
        val req = request(input = "\n# list files\nrm -r out")
        assertEquals("# list files ↵ rm -r out", rowTitle(req))
        assertFalse(buildPermissionRequestPresentation(req).fitsOneLine)
    }

    @Test
    fun `a long command keeps all of its text`() {
        val long = "echo " + "a".repeat(5_000) + " end"
        val shown = buildPermissionRequestPresentation(request(input = long, reason = WHY))
        assertEquals(long, shown.targetText)
        assertTrue(shown.line.length < 400 && shown.line.endsWith("…"))
        assertFalse(shown.fitsOneLine)
    }

    @Test
    fun `with no command text the title is not shown as the command`() {
        val none = request(input = null, title = "pnpm test", description = WORDS)
        val shown = buildPermissionRequestPresentation(none)
        assertNull(shown.targetText)
        assertEquals(listOf(WORDS, "pnpm test"), shown.agentWords)
        assertEquals("The computer didn’t send the command itself.", permissionTextNotSent(shown))
        assertEquals("The computer didn’t send the command", requestHeadline(none))
        assertEquals("The computer didn’t send the command", rowTitle(none))
        assertFalse(shown.offersAllowOnce)
        assertFalse(isInboxEntryBatchEligible(entry(none)))

        val sized = request(input = null, title = "pnpm test", digest = ToolInputDigest(size = 4096, lines = 80))
        assertEquals(
            "The computer didn’t send the command itself, only its size: 80 lines, 4 KB.",
            permissionTextNotSent(buildPermissionRequestPresentation(sized)),
        )
    }

    @Test
    fun `a request with no text is allowed only in its own session, after a second question`() {
        for (kind in listOf(
            ToolEntry.Kind.EXECUTE, ToolEntry.Kind.READ, ToolEntry.Kind.EDIT,
            ToolEntry.Kind.DELETE, ToolEntry.Kind.MOVE, ToolEntry.Kind.FETCH,
        )) {
            val none = request(input = null, kind = kind)
            val shown = buildPermissionRequestPresentation(none)
            assertEquals(AllowStep.CONFIRM, allowStep(shown, inOwnSession = true), "$kind")
            assertEquals(AllowStep.OPEN, allowStep(shown, inOwnSession = false), "$kind")
            assertFalse(isInboxEntryBatchEligible(entry(none)), "$kind")
            assertNull(widget(null, listOf(none)).allowOptionId, "$kind")
            val approval = permissionApproval(none, "e1", "tester", "s1", 0L)
            assertNull(approval.approveOptionId, "$kind")
            assertEquals("deny-r1", approval.rejectOptionId, "$kind")
        }
        assertEquals("allow-r1", permissionApproval(request(), "e1", "tester", "s1", 0L).approveOptionId)
        assertEquals(AllowStep.ANSWER, allowStep(buildPermissionRequestPresentation(request()), inOwnSession = false))
    }

    @Test
    fun `a tool called without input shows its name and is allowed as usual`() {
        val call = request(input = null, title = "tracker: list", kind = ToolEntry.Kind.OTHER)
        val shown = buildPermissionRequestPresentation(call)
        assertFalse(shown.textMissing)
        assertEquals("tracker: list", requestHeadline(call))
        assertEquals("", shown.detail)
        for (own in listOf(true, false)) assertEquals(AllowStep.ANSWER, allowStep(shown, own))
        assertTrue(isInboxEntryBatchEligible(entry(call)))
        assertEquals("allow-r1", widget(null, listOf(call)).allowOptionId)
        assertEquals("allow-r1", permissionApproval(call, "e1", "tester", "s1", 0L).approveOptionId)
    }

    @Test
    fun `an edit shows its files, a fetch its address and a tool call its name and input`() {
        val edit = buildPermissionRequestPresentation(
            request(input = "{}", title = "Fix a typo", kind = ToolEntry.Kind.EDIT, paths = listOf("a.txt", "b.txt")),
        )
        assertEquals("a.txt\nb.txt", edit.targetText)
        assertEquals("{}", edit.inputText)
        assertFalse(edit.fitsOneLine)

        val diffOnly = request(
            input = null,
            title = "Fix a typo",
            kind = ToolEntry.Kind.EDIT,
            content = listOf(ToolContent.Diff(path = "c.txt", oldText = "a", newText = "b")),
        )
        assertEquals("Edit file · c.txt", requestHeadline(diffOnly))

        val fetch = request(input = "https://example.com/a", title = "Read the docs", kind = ToolEntry.Kind.FETCH)
        assertEquals("https://example.com/a", rowTitle(fetch))

        val call = request(input = """{"id":7}""", title = "tracker: close", kind = ToolEntry.Kind.OTHER, label = "Look")
        assertEquals("""tracker: close · {"id":7}""", requestHeadline(call))
        assertEquals(listOf("Look"), buildPermissionRequestPresentation(call).agentWords)
        assertFalse(isInboxEntryBatchEligible(entry(call)))
    }

    @Test
    fun `only a request its row shows whole can be allowed with others`() {
        assertTrue(isInboxEntryBatchEligible(entry(request(description = WORDS))))
        for (input in listOf(MULTI, "a && b", "a || b", "a; b", "a | b", "a\rb", "x".repeat(61))) {
            assertFalse(isInboxEntryBatchEligible(entry(request(input = input))), input)
            assertFalse(buildPermissionRequestPresentation(request(input = input)).offersAllowOnce, input)
        }
    }

    @Test
    fun commandPrivacy() {
        val file = java.io.File("../../ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/command-privacy.json")
        val fixture = Json.parseToJsonElement(file.readText()).jsonObject
        for (group in listOf("visible", "hidden")) {
            val env = fixture.getValue(group).jsonObject
            val tool = request(input = "pwd").tool.copy(commandInput = """{"command":"pwd","env":$env}""")
            val review = requireNotNull(buildPermissionRequestPresentation(tool).inputText)
            env.keys.forEach { assertTrue("\"$it\"" in review) }
            assertFalse("hidden" in review)
            if (group == "visible") env.values.forEach { assertTrue(it.toString() in review) }
            assertEquals(group == "hidden", "<redacted>" in review)
        }
        val command = (fixture.getValue("command") as JsonPrimitive).content
        val preview = fixture.getValue("preview") as JsonPrimitive
        val original = request(input = command)
        val req = original.copy(permission = Json.decodeFromString<PendingPermission>(
            """{"requestId":"r1","commandPreview":$preview,"options":[{"id":"allow","kind":"allow_once","name":"Allow"}]}""",
        ))
        assertEquals(command, buildPermissionRequestPresentation(req).targetText)
        val standalone = request(input = null).tool.copy(commandInput = """{"command":"API_TOKEN=sample pwd","cwd":"/demo"}""")
        assertTrue("API_TOKEN=sample pwd" in buildPermissionRequestPresentation(standalone).inputText.orEmpty())
        val shown = widget(null, listOf(req))
        assertEquals(preview.content, shown.summary)
        assertNull(shown.allowOptionId)
        val live = LivePendingApproval(summary = "Run", denyRequestId = "r1").heldTo(listOf(req))
        assertEquals(preview.content, live.summary)
    }

    private fun widget(
        live: LivePendingApproval?,
        waiting: List<ThreadRequest>,
        cached: CachedPendingApproval? = null,
    ) = resolveWidgetRequest(live, waiting, cached, fallbackSummary = "session text")

    @Test
    fun `the widget shows the command and offers Allow once only for a whole one`() {
        val short = widget(null, listOf(request(label = "Tidy up", description = WORDS)))
        assertEquals(SHORT, short.summary)
        assertEquals("allow-r1", short.allowOptionId)

        for (input in listOf(MULTI, "x".repeat(61), null)) {
            val shown = widget(null, listOf(request(input = input, label = "Tidy up")))
            assertEquals("r1", shown.requestId)
            assertNull(shown.allowOptionId)
            assertFalse("Tidy up" in shown.summary)
        }
        assertNull(widget(null, listOf(request(risk = PermissionRisk.DESTRUCTIVE))).allowOptionId)
        assertNull(widget(null, listOf(request(input = "https://a.b", kind = ToolEntry.Kind.FETCH))).allowOptionId)
    }

    @Test
    fun `the widget never pairs one request's text with another's option`() {
        val live = LivePendingApproval(summary = "Wants to run a script", denyRequestId = "r2")
        val shown = widget(live, listOf(request()), CachedPendingApproval("h1", "s1", "r1", "allow-r1", SHORT))
        assertEquals("r2", shown.requestId)
        assertNull(shown.allowOptionId)
    }

    @Test
    fun `the widget offers Open only when the request has not been loaded yet`() {
        val live = LivePendingApproval(
            allowOnce = HostAttention.AllowOnce("r1", "allow-r1"),
            summary = SHORT,
            denyRequestId = "r1",
        )
        val cached = CachedPendingApproval("h1", "s1", "r1", "allow-r1", SHORT)
        assertNull(widget(live, emptyList(), cached).allowOptionId)
        assertNull(widget(null, emptyList(), cached).allowOptionId)

        // Even with a cached allow option, a widget row without its own loaded requestId cannot quick-allow.
        PendingWidgetApprovalCache.put(cached)
        val unloadedRow = resolveWidgetSessionApproval(
            WidgetSessionItem(
                title = "S",
                hostName = "H",
                waiting = true,
                hostId = "h1",
                sessionId = "s1",
                summary = SHORT,
                requestId = null,
                allowOptionId = null,
            ),
        )
        assertFalse(unloadedRow.canQuickAllowOnce)
    }

    @Test
    fun `a widget row does not take back an option its own request withholds`() {
        PendingWidgetApprovalCache.put(CachedPendingApproval("h1", "s1", "r1", "allow-r1", SHORT))
        fun row(summary: String, option: String?) = resolveWidgetSessionApproval(
            WidgetSessionItem(
                title = "S",
                hostName = "H",
                waiting = true,
                hostId = "h1",
                sessionId = "s1",
                summary = summary,
                requestId = "r1",
                allowOptionId = option,
            ),
        )
        assertFalse(row("pnpm build ↵ rm -r out", null).canQuickAllowOnce)
        assertFalse(row("ls\u2026", "allow-r1").canQuickAllowOnce)
        assertFalse(row("x".repeat(41), "allow-r1").canQuickAllowOnce)
        assertFalse(row("中".repeat(21), "allow-r1").canQuickAllowOnce)
        assertFalse(row("", "allow-r1").canQuickAllowOnce)
        assertFalse(row("ls\u202E", "allow-r1").canQuickAllowOnce)
        assertEquals("ls[U+202E]", row("ls\u202E", "allow-r1").summary)
        assertTrue(row(SHORT, "allow-r1").canQuickAllowOnce)
    }

    @Test
    fun `a notice is held to the request once it is loaded`() {
        val notice = LivePendingApproval(
            allowOnce = HostAttention.AllowOnce("r1", "allow-r1"),
            summary = "Wants to run pnpm test",
        )
        assertEquals(notice.copy(allowOnce = null, denyRequestId = "r1"), notice.heldTo(emptyList()))
        assertEquals(notice.copy(summary = SHORT), notice.heldTo(listOf(request())))
        val original = request()
        for (permission in listOf(
            original.permission.copy(mustAsk = true),
            original.permission.copy(risk = PermissionRisk.RISKY),
            original.permission.copy(risk = PermissionRisk.DESTRUCTIVE),
            original.permission.copy(clippedDetails = listOf("command")),
        )) {
            val guarded = ThreadRequest.Permission(original.tool, permission)
            assertFalse(buildPermissionRequestPresentation(guarded).offersAllowOnce)
            assertNull(notice.heldTo(listOf(guarded)).allowOnce)
        }
        assertEquals(
            notice.copy(allowOnce = null, denyRequestId = "r1"),
            notice.heldTo(listOf(request(input = MULTI, id = "r2"))),
        )

        val several = notice.heldTo(listOf(request(input = MULTI)))
        assertNull(several.allowOnce)
        assertEquals("pnpm build ↵ rm -r out", several.summary)
        assertEquals("r1", several.denyRequestId)

        val none = notice.heldTo(listOf(request(input = null, title = "pnpm test")))
        assertNull(none.allowOnce)
        assertEquals("The computer didn’t send the command", none.summary)

        val base = request(
            content = listOf(
                ToolContent.Markdown(
                    markdown = "Network access",
                    permissionLines = listOf(HostMessage("access.network")),
                ),
            ),
        )
        val asksAccess = base.copy(tool = base.tool.copy(permission = base.permission))
        val withAccess = notice.heldTo(listOf(asksAccess))
        assertNull(withAccess.allowOnce)
        assertEquals("r1", withAccess.denyRequestId)
    }

    @Test
    fun `a Bot's work request in a Live Update or widget shows its command, not its title`() {
        fun work(input: String?) = ThreadRequest.BotWorkRequest(
            BotWorkRequestEntry(
                id = "w1",
                workSessionTitle = "Work session",
                toolTitle = TITLE,
                toolKind = ToolEntry.Kind.EXECUTE,
                rawInput = input,
                permission = request().permission,
            ),
        )
        val notice = LivePendingApproval(allowOnce = HostAttention.AllowOnce("r1", "allow-r1"), summary = TITLE)
        val held = notice.heldTo(listOf(work(SHORT)))
        assertEquals(SHORT, held.summary)
        assertEquals(notice.allowOnce, held.allowOnce)
        val shown = widget(notice, listOf(work(SHORT)))
        assertEquals(SHORT, shown.summary)
        assertEquals("allow-r1", shown.allowOptionId)

        for (input in listOf(null, MULTI)) {
            assertNull(notice.heldTo(listOf(work(input))).allowOnce)
            assertNull(widget(notice, listOf(work(input))).allowOptionId)
            assertFalse(TITLE in widget(notice, listOf(work(input))).summary)
        }
        // The widget offers nothing for a work session that the computer did not offer.
        assertNull(widget(null, listOf(work(SHORT))).allowOptionId)
    }

    @Test
    fun `a request with only Always allow cannot be batch selected or silently allowed always`() {
        val alwaysOnly = request().copy(
            permission = PendingPermission(
                requestId = "r-always",
                options = listOf(
                    PendingPermission.Option("always-1", "Always allow", PermissionKind.ALLOW_ALWAYS),
                    PendingPermission.Option("deny-1", "Deny", PermissionKind.REJECT_ONCE),
                ),
            ),
        )
        assertFalse(isInboxEntryBatchEligible(entry(alwaysOnly)))
        assertNull(batchPermissionAnswerSpec(alwaysOnly.permission, allow = true))
        assertEquals("reject_once", batchPermissionAnswerSpec(alwaysOnly.permission, allow = false)?.first)
    }

    @Test
    fun `folded requests must show all before allow, while unfolded and short ones answer directly`() {
        val longCmd = (1..12).joinToString("\n") { "echo line-$it" }
        val longShown = buildPermissionRequestPresentation(request(input = longCmd))
        assertFalse(longShown.inputCut)
        assertEquals(AllowStep.SHOW, allowStep(longShown, inOwnSession = true, folded = true))
        assertEquals(AllowStep.SHOW, allowStep(longShown, inOwnSession = false, folded = true))
        assertEquals(AllowStep.ANSWER, allowStep(longShown, inOwnSession = true, folded = false))
        assertEquals(AllowStep.ANSWER, allowStep(longShown, inOwnSession = false, folded = false))

        val shortShown = buildPermissionRequestPresentation(request(input = SHORT))
        assertEquals(AllowStep.ANSWER, allowStep(shortShown, inOwnSession = true, folded = false))
        assertEquals(AllowStep.ANSWER, allowStep(shortShown, inOwnSession = false, folded = false))

        val missingShown = buildPermissionRequestPresentation(request(input = null))
        assertEquals(AllowStep.CONFIRM, allowStep(missingShown, inOwnSession = true, folded = true))
        assertEquals(AllowStep.OPEN, allowStep(missingShown, inOwnSession = false, folded = true))
    }

    @Test
    fun clippedEditsCanOnlyBeAllowedOnceIncludingWhenForwardedByABot() {
        val edit = request(kind = ToolEntry.Kind.EDIT, paths = listOf("notes.md"), input = null)
        val always = PendingPermission.Option("session", "Allow all edits", PermissionKind.ALLOW_ALWAYS)
        val full = edit.copy(permission = edit.permission.copy(
            options = edit.permission.options + always,
            clippedDetails = emptyList(),
        ))
        val marked = full.copy(permission = full.permission.copy(clippedDetails = listOf("content")))
        val cut = full.copy(tool = full.tool.copy(rawInput = "x".repeat(64 * 1024) + "\n…"))
        val work = ThreadRequest.BotWorkRequest(
            BotWorkRequestEntry(
                id = "work", workSessionTitle = "Editing", toolTitle = "Edit",
                toolKind = ToolEntry.Kind.EDIT, permission = marked.permission,
            ),
        )
        val chosen = mapOf("optionId" to always.id)
        assertTrue(answerCall("s", full, "allow_always", chosen) != null)
        for (request in listOf(marked, cut, work)) {
            assertNull(answerCall("s", request, "allow_always", chosen))
            assertNull(answerCall("s", request, "allow_once", chosen))
            assertTrue(answerCall("s", request, "allow_once", emptyMap()) != null)
            assertTrue(answerCall("s", request, "reject_once", emptyMap()) != null)
        }
        val noOnce = marked.copy(permission = marked.permission.copy(options = listOf(always)))
        assertNull(answerCall("s", noOnce, "allow_once", emptyMap()))
    }

    @Test
    fun `empty clipping marks cover details without hiding truncated raw input`() {
        val cut = "a".repeat(64 * 1024) + "\n…"
        val edit = request(kind = ToolEntry.Kind.EDIT, paths = listOf(cut), input = null)
        assertTrue(buildPermissionRequestPresentation(edit).inputCut)
        val complete = edit.copy(permission = edit.permission.copy(clippedDetails = emptyList()))
        assertFalse(buildPermissionRequestPresentation(complete).inputCut)
        val rawCut = complete.copy(tool = complete.tool.copy(rawInput = cut))
        assertTrue(buildPermissionRequestPresentation(rawCut).inputCut)
        val command = request()
        val marked = command.copy(permission = command.permission.copy(clippedDetails = listOf("content")))
        assertTrue(buildPermissionRequestPresentation(marked).inputCut)
    }

    @Test
    fun `a host-truncated input over 64 KiB ending in newline ellipsis is treated as unseen`() {
        val cut = "a".repeat(64 * 1024) + "\n\u2026"
        val req = request(input = cut)
        val shown = buildPermissionRequestPresentation(req)
        assertTrue(shown.inputCut)
        assertFalse(shown.fitsOneLine)
        assertFalse(shown.offersAllowOnce)
        assertEquals(AllowStep.OPEN, allowStep(shown, inOwnSession = false, folded = true))
        assertEquals(AllowStep.OPEN, allowStep(shown, inOwnSession = false, folded = false))
        assertEquals(AllowStep.CONFIRM, allowStep(shown, inOwnSession = true, folded = false))
        assertFalse(isInboxEntryBatchEligible(entry(req)))
        assertNull(permissionApproval(req, "e1", "tester", "s1", 0L).approveOptionId)
        assertEquals(
            "The computer only sent part of the command, so you can\u2019t see all of it.",
            allowUnseenMessage(shown),
        )
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(
            "电脑只发来了命令的前半部分，你看不到全部内容。",
            allowUnseenMessage(shown),
        )
        YuyuStrings.currentLocale = "en"

        // An EDIT tool with a short path whose JSON rawInput was truncated by the host is also cut.
        val cutEdit = request(input = cut, kind = ToolEntry.Kind.EDIT, paths = listOf("a.txt"))
        val editShown = buildPermissionRequestPresentation(cutEdit)
        assertTrue(editShown.inputCut)
        assertFalse(editShown.fitsOneLine)
        assertEquals(AllowStep.OPEN, allowStep(editShown, inOwnSession = false))
        assertEquals(AllowStep.CONFIRM, allowStep(editShown, inOwnSession = true))
        assertEquals(
            "The computer only sent part of what this request would do, so you can\u2019t see all of it.",
            allowUnseenMessage(editShown),
        )
    }

    @Test
    fun `digested edit approval with only file path counts as textMissing and cannot one-tap allow`() {
        val digestedInput = request(
            input = null,
            kind = ToolEntry.Kind.EDIT,
            paths = listOf("src/auth/login.kt"),
            digest = ToolInputDigest(size = 2048, lines = 42),
        )
        val shownInput = buildPermissionRequestPresentation(digestedInput)
        assertEquals("src/auth/login.kt", shownInput.targetText)
        assertTrue(shownInput.textMissing, "Omitted rawInput on EDIT must count as textMissing even when path is present")
        assertFalse(shownInput.fitsOneLine)
        assertFalse(shownInput.offersAllowOnce)
        assertEquals(AllowStep.OPEN, allowStep(shownInput, inOwnSession = false))
        assertEquals(AllowStep.CONFIRM, allowStep(shownInput, inOwnSession = true))
        assertFalse(isInboxEntryBatchEligible(entry(digestedInput)))
        assertNull(widget(null, listOf(digestedInput)).allowOptionId)

        val digestedContent = request(
            input = null,
            kind = ToolEntry.Kind.EDIT,
            paths = listOf("src/auth/login.kt"),
            content = listOf(ToolContent.Digest(ContentDigest(of = ContentDigest.Of.DIFF, size = 1024, lines = 25, path = "src/auth/login.kt"))),
        )
        val shownContent = buildPermissionRequestPresentation(digestedContent)
        assertTrue(shownContent.textMissing, "Digested ToolContent on EDIT must count as textMissing")
        assertEquals(AllowStep.OPEN, allowStep(shownContent, inOwnSession = false))
        assertEquals(AllowStep.CONFIRM, allowStep(shownContent, inOwnSession = true))
    }

    private companion object {
        const val SHORT = "pnpm test"
        const val MULTI = "pnpm build\nrm -r out"
        const val TITLE = "Check the project"
        const val WORDS = "Runs the checks"
        const val WHY = "Needs your permission level"
    }
}
