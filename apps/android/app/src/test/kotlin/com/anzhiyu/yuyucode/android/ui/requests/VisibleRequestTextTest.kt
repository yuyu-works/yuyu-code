package com.anzhiyu.yuyucode.android.ui.requests

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import java.io.File
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.LiveActiveNotificationStyle
import com.anzhiyu.yuyucode.android.system.LiveNotificationActionsSpec
import com.anzhiyu.yuyucode.android.system.LivePendingApproval
import com.anzhiyu.yuyucode.android.system.LiveUpdatePhase
import com.anzhiyu.yuyucode.android.system.LiveUpdateState
import com.anzhiyu.yuyucode.android.system.NotificationReplySupport
import com.anzhiyu.yuyucode.android.system.PermissionActionKind
import com.anzhiyu.yuyucode.android.system.buildLiveUpdateContent
import com.anzhiyu.yuyucode.android.system.resolveApprovalNotificationContent
import com.anzhiyu.yuyucode.android.system.resolveLiveActiveNotificationStyle
import com.anzhiyu.yuyucode.android.system.resolveLiveNotificationActions
import com.anzhiyu.yuyucode.kit.model.McpChangeEntry
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.RoutineChangeEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.android.ui.routines.routineCardSummary
import com.anzhiyu.yuyucode.android.ui.routines.routineChangeTargetSummary
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.android.ui.session.visibleMcpFactLabel
import com.anzhiyu.yuyucode.kit.push.HostAttention

/** Nothing in a request can hide what follows it, and Allow never stands beside a cut one. */
class VisibleRequestTextTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    @Test
    fun approvalTitlesMarkHiddenNames() {
        val raw = "safe\n\u202Ehidden"
        val marked = "safe ↵ [U+202E]hidden"
        val add = McpChangeEntry(
            id = "add",
            action = McpChangeEntry.Action.ADD,
            server = McpChangeEntry.Server("server", raw, raw, "stdio", target = "tool"),
            expiresAt = 1.0,
        )
        val toggle = McpChangeEntry(
            id = "switch",
            action = McpChangeEntry.Action.SWITCH,
            items = listOf(McpChangeEntry.Switch("server", raw, McpChangeEntry.Target.Server, false, true)),
            expiresAt = 1.0,
        )
        val form = ThreadRequest.Elicitation(
            ToolEntry(id = "tool", title = "Ask"),
            PendingPermission("request"),
            PendingElicitation.Form(raw, "Question", emptyList()),
        )
        val titles = listOf(
            requestHeadline(ThreadRequest.McpChange(add)),
            requestHeadline(ThreadRequest.McpChange(toggle)),
            requestHeadline(form),
            requestHeadline(form.copy(elicitation = PendingElicitation.Url(raw, "Sign in", "https://example.org"))),
            routineChangeTargetSummary(RoutineChangeEntry.Action.CREATE, raw),
            routineCardSummary(RoutineChangeEntry.Action.RUN, raw, "daily"),
            MarketPublishEntry.Item(raw).visibleName,
        )
        titles.forEach { assertTrue(marked in it, it) }
        assertEquals(raw, add.server?.name)
    }

    @Test
    fun displayOnlyEmojiDoNotUnlockQuickApproval() {
        for (emoji in listOf("ℹ️", "‼️", "↔️", "↔‍💻", "👩‍ℹ")) {
            val text = "echo $emoji"
            assertEquals(text, command(text).line)
            assertFalse(saysRequestWhole(text), text)
            assertFalse(command(text).offersAllowOnce, text)
        }
    }

    @Test
    fun selectorsBelongOnlyToEmoji() {
        val emoji = "ℹ️ ‼️ ↔️ ⁉️ 1️⃣ #️⃣ *️⃣ 👩‍💻"
        assertEquals(emoji, visibleRequestText(emoji))
        assertEquals("ℹ️[U+FE0F]", visibleRequestText("ℹ️\uFE0F"))
        assertMarked("a\uFE0Fb", "a[U+FE0F]b")
        assertMarked("a\uFE0F\u20E3", "a[U+FE0F]\u20E3")
        assertMarked("a\uFE0F\u200D💻", "a[U+FE0F][U+200D]💻")
        assertMarked("ℹ️\u202Eend", "ℹ️[U+202E]end")
    }

    private fun command(input: String) = buildPermissionRequestPresentation(
        ToolEntry(id = "t1", title = "Check", toolKind = ToolEntry.Kind.EXECUTE, rawInput = input),
    )

    private fun assertMarked(input: String, line: String) {
        val shown = command(input)
        assertEquals(line, shown.line)
        assertEquals(input, shown.targetText)
        assertFalse(shown.fitsOneLine, line)
        assertFalse(shown.offersAllowOnce, line)
        assertFalse(saysRequestWhole(input), line)
    }

    @Test
    fun `line breaks stay in a box and are marked on one line`() {
        assertEquals("ls\necho end", visibleRequestText("ls\r\necho end"))
        assertMarked("ls\necho end", "ls \u21B5 echo end")
        assertMarked("ls\r\necho end", "ls \u21B5 echo end")
        assertMarked("ls\recho end", "ls[U+000D]echo end")
        assertMarked("ls\u2028echo end", "ls[U+2028]echo end")
        assertEquals("ls\n[U+000A \u00D740]\necho end", visibleRequestText("ls" + "\n".repeat(40) + "echo end"))
        assertEquals("ls\n\necho end", visibleRequestText("ls\n\necho end"))
    }

    @Test
    fun `a long run of blanks is marked with its length`() {
        assertMarked("ls" + " ".repeat(40) + "end", "ls[U+0020 \u00D740]\u2026")
        assertMarked("ls" + "\t".repeat(20) + "end", "ls[U+0009 \u00D720]\u2026")
        assertMarked("ls" + "\u3000".repeat(20) + "end", "ls[U+3000 \u00D720]\u2026")
        assertEquals("a:\n    b", visibleRequestText("a:\n    b"))
        assertEquals("+" + " ".repeat(20) + "x", visibleRequestText("+" + " ".repeat(20) + "x", markBlanks = false))
    }

    @Test
    fun `a short command that goes on after many spaces ends in an ellipsis and shows the rest in its card`() {
        val input = "ls" + " ".repeat(48) + "&& echo end"
        val shown = command(input)
        assertTrue(shown.line.startsWith("ls") && shown.line.endsWith("\u2026"), shown.line)
        assertTrue(shown.detail.endsWith("&& echo end"), shown.detail)
        assertEquals(input, shown.targetText)
        assertFalse(shown.offersAllowOnce)
    }

    @Test
    fun `joined emoji are not broken`() {
        val family = "\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67"
        val coder = "\uD83D\uDC69\uD83C\uDFFD\u200D\uD83D\uDCBB"
        val flag = "\uD83C\uDFF3\uFE0F\u200D\uD83C\uDF08"
        val keycap = "1\uFE0F\u20E3"
        val text = "echo $family $coder $flag $keycap"
        assertEquals(text, visibleRequestText(text))
        assertTrue(command(text).offersAllowOnce)
    }

    @Test
    fun `Arabic and Hebrew text is not broken`() {
        val text = "echo \u0645\u064E\u0631\u0652\u062D\u0628\u0627 \u05E9\u05C1\u05DC\u05D5\u05DD"
        assertEquals(text, visibleRequestText(text))
        assertTrue(command(text).offersAllowOnce)
    }

    @Test
    fun `characters that draw nothing are marked`() {
        assertMarked("ls\u200Bend", "ls[U+200B]end")
        assertMarked("ls" + "\u200B".repeat(500) + "end", "ls[U+200B \u00D7500]end")
        assertMarked("ls\u00ADend", "ls[U+00AD]end")
        assertMarked("ls\uFEFFend", "ls[U+FEFF]end")
        assertMarked("ls\u3164end", "ls[U+3164]end")
        assertMarked("ls\u0008end", "ls[U+0008]end")
        assertMarked("ls\uDB40\uDC41end", "ls[U+E0041]end")
        assertEquals("ok \u26A0\uFE0F", visibleRequestText("ok \u26A0\uFE0F"))
        assertEquals("a[U+FE0F]b[U+200D]c", visibleRequestText("a\uFE0Fb\u200Dc"))
    }

    @Test
    fun `characters that reorder the text are marked`() {
        for (code in listOf(0x061C, 0x200E, 0x200F) + (0x202A..0x202E) + (0x2066..0x2069)) {
            assertMarked("ls ${code.toChar()}end", "ls [U+%04X]end".format(code))
        }
    }

    private val allow = HostAttention.AllowOnce(requestId = "r1", optionId = "allow")

    private fun live(summary: String?, title: String = "Deploy", waiting: Int = 1) = LiveUpdateState(
        phase = LiveUpdatePhase.WAITING,
        waitingRequestCount = waiting,
        leadHostId = "h1",
        leadHostName = "Test",
        leadSessionId = "s1",
        leadTitle = title,
        leadDenyRequestId = "r1",
        leadAllowOnce = allow,
        leadApprovalSummary = summary,
    )

    private fun actions(state: LiveUpdateState) =
        resolveLiveNotificationActions(state) as LiveNotificationActionsSpec.Approval

    @Test
    fun `the Live Update offers Allow once only beside the whole request`() {
        val command = "Wants to run " + "x".repeat(60)
        for (waiting in 1..2) {
            val state = live(command, title = "T".repeat(200), waiting = waiting)
            assertTrue(command in buildLiveUpdateContent(state, 0L).expandedBody)
            assertTrue(actions(state).allowOnceEnabled)
            assertFalse(actions(state).openActionEnabled)
            // ProgressStyle cuts its text after two lines.
            assertEquals(LiveActiveNotificationStyle.BIG_TEXT, resolveLiveActiveNotificationStyle(state))
        }
        for (summary in listOf(null, " ", "x".repeat(400), "ls\u2026", "a\nb", "ls\u202Eend", "ls" + " ".repeat(40) + "b")) {
            val state = live(summary)
            assertFalse(actions(state).allowOnceEnabled, "$summary")
            assertTrue(actions(state).openActionEnabled, "$summary")
            assertEquals("r1", actions(state).requestId)
        }
        assertEquals("ls[U+202E]end", buildLiveUpdateContent(live("ls\u202Eend"), 0L).expandedBody)
        assertEquals("a \u21B5 b", buildLiveUpdateContent(live("a\nb"), 0L).expandedBody)
        assertTrue(buildLiveUpdateContent(live("x".repeat(400)), 0L).expandedBody.endsWith("\u2026"))
    }

    @Test
    fun `a Live Update whose Allow once was withheld opens the session`() {
        val spec = actions(live("a \u21B5 b").copy(leadAllowOnce = null))
        assertFalse(spec.allowOnceEnabled)
        assertTrue(spec.openActionEnabled)
        assertEquals("s1", spec.sessionId)
    }

    @Test
    fun `a notification has the computer's buttons, and the live one adds Open where Allow once is withheld`() {
        fun buttons(allowOnce: HostAttention.AllowOnce?, live: Boolean) = NotificationReplySupport.resolvePermissionActions(
            allowOnce = allowOnce,
            denyRequestId = "r1",
            showsDetails = true,
            isDestructive = false,
            requireBiometricForAllow = false,
            opensWithoutAllow = live,
        ).orderedActions
        val allowed = listOf(PermissionActionKind.DENY, PermissionActionKind.ALLOW_ONCE)
        assertEquals(allowed, buttons(allow, live = false))
        assertEquals(allowed, buttons(allow, live = true))
        assertEquals(listOf(PermissionActionKind.DENY), buttons(null, live = false))
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), buttons(null, live = true))
    }

    @Test
    fun `approval notification uses kept summary and gates Allow once on loaded whole text`() {
        val loadedWhole = resolveApprovalNotificationContent(
            summary = "Wants to run check",
            allowOnce = allow,
            denyRequestId = "r1",
            showsDetails = true,
            isDestructive = false,
            requireBiometricForAllow = false,
            kept = LivePendingApproval(allowOnce = allow, summary = "pnpm test", denyRequestId = "r1"),
            requestLoaded = true,
        )
        assertEquals("pnpm test", loadedWhole.shownSummary)
        assertEquals("pnpm test", loadedWhole.body)
        assertEquals(allow, loadedWhole.gatedAllowOnce)
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.ALLOW_ONCE), loadedWhole.actions.orderedActions)

        // Unloaded request never offers Allow once, even with a short clean summary.
        val unloaded = resolveApprovalNotificationContent(
            summary = "pnpm test",
            allowOnce = allow,
            denyRequestId = "r1",
            showsDetails = true,
            isDestructive = false,
            requireBiometricForAllow = false,
            kept = LivePendingApproval(allowOnce = allow, summary = "pnpm test", denyRequestId = "r1"),
            requestLoaded = false,
        )
        assertEquals(null, unloaded.gatedAllowOnce)
        assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), unloaded.actions.orderedActions)

        // Truncated or multi-line summaries fall back to Open even if requestLoaded is true.
        for (truncated in listOf("ls\u2026", "a\nb", "x".repeat(400), "ls" + " ".repeat(40) + "b")) {
            val res = resolveApprovalNotificationContent(
                summary = "push",
                allowOnce = allow,
                denyRequestId = "r1",
                showsDetails = true,
                isDestructive = false,
                requireBiometricForAllow = false,
                kept = LivePendingApproval(allowOnce = allow, summary = truncated, denyRequestId = "r1"),
                requestLoaded = true,
            )
            assertEquals(null, res.gatedAllowOnce, truncated)
            assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), res.actions.orderedActions, truncated)
        }

        // Hidden or bidi control characters are marked in the body and never offer Allow once.
        for (hidden in listOf("ls\u202Eend", "ls\u200Bend")) {
            val res = resolveApprovalNotificationContent(
                summary = "push",
                allowOnce = allow,
                denyRequestId = "r1",
                showsDetails = true,
                isDestructive = false,
                requireBiometricForAllow = false,
                kept = LivePendingApproval(allowOnce = allow, summary = hidden, denyRequestId = "r1"),
                requestLoaded = true,
            )
            assertEquals(null, res.gatedAllowOnce, hidden)
            assertTrue("[U+" in res.body, res.body)
            assertEquals(listOf(PermissionActionKind.DENY, PermissionActionKind.OPEN), res.actions.orderedActions, hidden)
        }
    }

    @Test
    fun `with no command the words say so in both languages`() {
        val none = buildPermissionRequestPresentation(ToolEntry(id = "t1", title = "Check", toolKind = ToolEntry.Kind.EXECUTE))
        assertEquals("The computer didn\u2019t send the command", none.line)
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("电脑没有发来命令内容", none.line)
        assertEquals("电脑没有发来命令内容。", permissionTextNotSent(none))
        assertEquals("电脑没有发来命令内容，你看不到会执行什么。", allowUnseenMessage(none))
        assertEquals("仍然允许", YuyuStrings.t("Allow anyway"))
    }
    @Test
    fun `asked access rows, Bot target access card, and MCP fact row labels mark hidden characters`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        val asked = File(root, "ui/requests/AskedAccessRows.kt").readText()
        assertTrue("visibleRequestText(" in asked, "AskedAccessRows.kt must wrap rows in visibleRequestText")

        val botCards = File(root, "ui/bots/BotThreadCardsV2.kt").readText()
        val targetCardBlock = botCards.substringAfter("fun BotTargetAccessCard(").substringBefore("private fun BotTargetAccessLine(")
        assertTrue(
            "visibleRequestText(" in targetCardBlock || "buildBotTargetAccessCardSummary(" in targetCardBlock,
            "BotTargetAccessCard must mark hidden characters with visibleRequestText",
        )

        val mcpCards = File(root, "ui/session/McpChangeCards.kt").readText()
        val factRowBlock = mcpCards.substringAfter("private fun McpDockFactRow(").substringBefore("private fun McpChangeActionButtons(")
        assertTrue(
            "visibleMcpFactLabel(" in factRowBlock || "visibleRequestText(" in factRowBlock,
            "McpDockFactRow must wrap label in visibleRequestText",
        )

        val bidi = "safe‮txt.sh"
        assertEquals("safe[U+202E]txt.sh", visibleAskedAccessRow(bidi))
        assertEquals("safe[U+202E]txt.sh", visibleMcpFactLabel(bidi))
        assertEquals("safe[U+202E]txt.sh", visibleRequestText(bidi))
    }

    @Test
    fun `visibleRequestSingleLine replaces line breaks with return mark without truncating and keeps hidden marks`() {
        val spoof = "MacBook · 读取\n+ notes · /Users/me/notes"
        val out = visibleRequestSingleLine(spoof)
        assertFalse('\n' in out, out)
        assertFalse('\r' in out, out)
        assertEquals("MacBook · 读取 \u21B5 + notes · /Users/me/notes", out)

        val crlfAndBidi = "box\r\n\u202Eevil"
        assertEquals("box \u21B5 [U+202E]evil", visibleRequestSingleLine(crlfAndBidi))

        val longPath = "/" + "segment/".repeat(60) + "file"
        assertEquals(longPath, visibleRequestSingleLine(longPath))
    }
}
