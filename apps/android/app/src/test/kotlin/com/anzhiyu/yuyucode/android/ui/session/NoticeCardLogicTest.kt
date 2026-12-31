package com.anzhiyu.yuyucode.android.ui.session

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.AgentEntry
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.GitEntry
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.PlanEntry
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.android.ui.composer.resolveComposerTightestLimitWindow
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.StopReason
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.TurnEndEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.UserEntry

class NoticeCardLogicTest {

    private fun user(id: String, text: String = "hi", steered: Boolean? = null): ThreadEntry.User =
        ThreadEntry.User(UserEntry(id = id, content = listOf(UserContent.Text(text)), steered = steered))

    private fun agent(id: String, text: String = "ok"): ThreadEntry.Agent =
        ThreadEntry.Agent(AgentEntry(id = id, markdown = text))

    private fun tool(id: String, title: String = "uv run ruff check"): ThreadEntry.Tool =
        ThreadEntry.Tool(ToolEntry(id = id, title = title))

    private fun git(id: String): ThreadEntry.Git =
        ThreadEntry.Git(GitEntry(id = id, event = "commit"))

    private fun turnEnd(id: String): ThreadEntry.TurnEnd =
        ThreadEntry.TurnEnd(TurnEndEntry(id = id, stopReason = StopReason.END_TURN, durationMs = 100.0))

    private fun notice(
        id: String,
        severity: NoticeEntry.Severity = NoticeEntry.Severity.ERROR,
        title: String = "本轮对话失败",
        description: String? = "The agent process exited",
        cause: String? = null,
    ): ThreadEntry.Notice = ThreadEntry.Notice(
        NoticeEntry(
            id = id,
            severity = severity,
            title = title,
            description = description,
            cause = cause,
        ),
    )

    @Test
    fun `a cleaned up worktree keeps Retry only while the host can make it again (#418)`() {
        val work = SessionSummary(
            id = "w", agentId = "codex", projectPath = "/p", status = SessionStatus.CLOSED,
            origin = SessionOrigin.BOT_WORK, canRetryBotWorkWithAgent = true,
            lastTurn = LastTurn(LastTurn.Reason.FAILED, 1.0),
        )
        val cleaned = SessionWorktree(
            path = "/tmp/wt/bot", branch = "kettu/bot", base = "main", baseOid = "", state = "gone",
        )
        fun actions(origin: SessionOrigin, cause: String, worktree: SessionWorktree) = resolveNoticeCardActionsMap(
            entries = listOf(user("u"), notice("n", cause = cause)),
            hasOlder = false, status = SessionStatus.CLOSED, origin = origin, isOnline = true,
            botWorkRetry = work.takeIf { origin == SessionOrigin.BOT_WORK }, worktree = worktree,
        )
        // A clean worktree removed with its branch is made again from the default branch on Retry.
        val kept = actions(SessionOrigin.BOT_WORK, NoticeCauses.TURN_FAILED, cleaned).getValue("n")
        assertEquals(NoticePrimaryAction.RETRY, kept.primaryAction)
        assertTrue(kept.allowAgentSwitch)
        // The host never makes one again from a record it could not read, so nothing could run.
        val unreadable = cleaned.copy(path = "", branch = "")
        assertTrue(unreadable.isUnreadable)
        assertFalse(cleaned.isUnreadable)
        val none = emptyMap<String, NoticeCardActions>()
        assertEquals(none, actions(SessionOrigin.BOT_WORK, NoticeCauses.TURN_FAILED, unreadable))
        assertEquals(none, actions(SessionOrigin.USER, NoticeCauses.TURN_FAILED, unreadable))
        assertEquals(none, actions(SessionOrigin.USER, NoticeCauses.AGENT_STOPPED, unreadable))
    }

    @Test
    fun `a session whose worktree is gone says what can still run in it (#418)`() {
        val gone = SessionWorktree(
            path = "/tmp/wt/s", branch = "yuyu/s", base = "main", baseOid = "", state = "gone",
        )
        val unreadable = gone.copy(path = "", branch = "")
        val retry = NoticeCardActions(primaryAction = NoticePrimaryAction.RETRY)
        fun next(
            origin: SessionOrigin,
            worktree: SessionWorktree,
            onNotice: NoticeCardActions? = null,
            archived: Boolean = false,
        ) = worktreeGoneNext(
            SessionSummary(
                id = "s", agentId = "codex", projectPath = "/p", status = SessionStatus.CLOSED,
                origin = origin, worktree = worktree,
            ),
            isArchived = archived,
            noticeActionsById = onNotice?.let { mapOf("n" to it) }.orEmpty(),
        )
        // The next message makes a new worktree, so the composer stays.
        assertEquals(WorktreeGoneNext.MESSAGE, next(SessionOrigin.USER, gone))
        assertEquals(WorktreeGoneNext.MESSAGE, next(SessionOrigin.USER, gone, retry))
        assertEquals(WorktreeGoneNext.NOTHING, next(SessionOrigin.USER, unreadable))
        // Bot work has no composer, so only its failed turn can go on.
        assertEquals(WorktreeGoneNext.RETRY, next(SessionOrigin.BOT_WORK, gone, retry))
        assertEquals(
            WorktreeGoneNext.RETRY, next(SessionOrigin.BOT_WORK, gone, NoticeCardActions(allowAgentSwitch = true)),
        )
        assertEquals(null, next(SessionOrigin.BOT_WORK, gone))
        assertEquals(WorktreeGoneNext.NOTHING, next(SessionOrigin.BOT_WORK, unreadable))
        assertEquals(null, next(SessionOrigin.USER, gone, archived = true))
        assertEquals(null, next(SessionOrigin.USER, unreadable, archived = true))
        assertEquals(null, next(SessionOrigin.SUBAGENT, gone))
        assertEquals(null, next(SessionOrigin.USER, gone.copy(state = "missing")))
    }

    @Test
    fun `only the current marked account or model failure offers an inline switch`() {
        val turn = LastTurn(LastTurn.Reason.FAILED, 1.0, switchAgentNoticeId = "n")
        fun actions(last: LastTurn?, cause: String = NoticeCauses.TURN_FAILED) = resolveNoticeCardActionsMap(
            entries = listOf(user("u"), notice("n", cause = cause)),
            hasOlder = false, status = SessionStatus.READY, origin = SessionOrigin.USER,
            isOnline = true, lastTurn = last,
        ).getValue("n")
        assertTrue(actions(turn).allowAgentSwitch)
        assertFalse(actions(null).allowAgentSwitch)
        assertFalse(actions(turn.copy(switchAgentNoticeId = "old")).allowAgentSwitch)
        assertFalse(actions(turn.copy(reason = LastTurn.Reason.LIMIT)).allowAgentSwitch)
        assertFalse(actions(turn, NoticeCauses.PROTOCOL_CONVERSION_FAILED).allowAgentSwitch)
    }

    @Test
    fun `a quota stop without a live reading or reset still produces the limit card`() {
        val limit = LastTurn.Limit("quota", "Quota", "Antigravity")
        val turn = LastTurn(LastTurn.Reason.LIMIT, 1.0, limit = limit)
        fun reached(last: LastTurn, pending: String? = null) = resolveComposerTightestLimitWindow(
            "antigravity", pending, emptyList(), null, "gemini", emptyList(), 3.0, lastTurn = last,
        )?.reached == true
        assertTrue(reached(turn))
        assertFalse(reached(turn, "codex"))
        assertFalse(reached(turn.copy(reason = LastTurn.Reason.FAILED)))
        assertFalse(reached(turn.copy(limit = limit.copy(resetsAt = 2.0))))
    }

    @Test
    fun `a used up window stops the session with no reset known, but not over extra usage (#399)`() {
        val weekly = PlanLimit("seven_day", "Weekly", 100.0, 20.0, PlanLimit.State.REACHED, observedAt = 1.0)
        val stopped = LastTurn(
            LastTurn.Reason.LIMIT, 5.0, limit = LastTurn.Limit("seven_day", "Weekly", "Claude", 20.0),
        )
        fun reached(limit: PlanLimit, last: LastTurn? = null) = resolveComposerTightestLimitWindow(
            "claude-code", null,
            listOf(AgentStatus(id = "claude-code", name = "Claude", state = "ready", limits = listOf(limit))),
            null, "opus", emptyList(), 10.0, lastTurn = last,
        )?.reached == true
        assertTrue(reached(weekly))
        assertTrue(reached(weekly.copy(resetsAt = null)))
        assertFalse(reached(weekly.copy(resetsAt = 9.0)))
        assertFalse(reached(weekly.copy(extraUsage = true)))
        // The turn that ran into the window outlasts an older reading, unless extra usage takes over.
        val before = weekly.copy(usedPercent = 90.0, state = PlanLimit.State.OK)
        assertFalse(reached(before))
        assertTrue(reached(before, stopped))
        assertFalse(reached(before.copy(extraUsage = true), stopped))
    }

    @Test
    fun `of several used up windows the card names the last to reset (#399)`() {
        val session = PlanLimit("five_hour", "5-hour", 100.0, 20.0, PlanLimit.State.REACHED, observedAt = 1.0)
        val weekly = PlanLimit("seven_day", "Weekly", null, 90.0, PlanLimit.State.REACHED, observedAt = 1.0)
        fun shown(vararg limits: PlanLimit) = resolveComposerTightestLimitWindow(
            "claude-code", null,
            listOf(AgentStatus(id = "claude-code", name = "Claude", state = "ready", limits = limits.toList())),
            null, "opus", emptyList(), 10.0,
        )?.takeIf { it.reached }?.limit
        assertEquals(weekly, shown(session, weekly))
        assertEquals(weekly.copy(resetsAt = null), shown(session, weekly.copy(resetsAt = null)))
        assertEquals(session, shown(session, weekly.copy(extraUsage = true)))
    }

    @Test
    fun `resolveNoticePresentation maps semantic causes without exposing raw cause names`() {
        assertEquals(
            NoticePresentation(NoticeVisualTone.WARNING, NoticeIconKind.WALLET),
            resolveNoticePresentation(
                NoticeEntry(
                    id = "n-credit",
                    severity = NoticeEntry.Severity.ERROR,
                    title = "Out of credit",
                    cause = NoticeCauses.OUT_OF_CREDIT,
                ),
            ),
        )
        assertEquals(
            NoticePresentation(NoticeVisualTone.WARNING, NoticeIconKind.WARNING),
            resolveNoticePresentation(
                NoticeEntry(
                    id = "n-upd-block",
                    severity = NoticeEntry.Severity.WARNING,
                    title = "Could not resume",
                    cause = NoticeCauses.UPDATE_RESUME_BLOCKED,
                ),
            ),
        )
        assertEquals(
            NoticePresentation(NoticeVisualTone.INFO, NoticeIconKind.PAUSE),
            resolveNoticePresentation(
                NoticeEntry(
                    id = "n-paused",
                    severity = NoticeEntry.Severity.INFO,
                    title = "Reports paused",
                    cause = NoticeCauses.REPORTS_PAUSED,
                ),
            ),
        )
        assertEquals(
            NoticePresentation(NoticeVisualTone.INFO, NoticeIconKind.INFO),
            resolveNoticePresentation(
                NoticeEntry(
                    id = "n-resumed",
                    severity = NoticeEntry.Severity.INFO,
                    title = "Resumed",
                    cause = NoticeCauses.UPDATE_RESUMED,
                ),
            ),
        )
        assertEquals(
            NoticePresentation(NoticeVisualTone.ERROR, NoticeIconKind.ERROR),
            resolveNoticePresentation(
                NoticeEntry(
                    id = "n-stopped",
                    severity = NoticeEntry.Severity.WARNING,
                    title = "Agent stopped",
                    cause = NoticeCauses.AGENT_STOPPED,
                ),
            ),
        )
        assertEquals(
            NoticePresentation(NoticeVisualTone.ERROR, NoticeIconKind.ERROR),
            resolveNoticePresentation(
                NoticeEntry(
                    id = "n-failed",
                    severity = NoticeEntry.Severity.ERROR,
                    title = "本轮对话失败",
                    cause = NoticeCauses.TURN_FAILED,
                ),
            ),
        )
    }

    @Test
    fun `formatNoticeCopyText includes title and description only and never raw cause`() {
        val entry = NoticeEntry(
            id = "n-1",
            severity = NoticeEntry.Severity.ERROR,
            title = "本轮对话失败",
            description = "The agent process exited",
            cause = NoticeCauses.TURN_FAILED,
        )
        val copied = formatNoticeCopyText(entry)
        assertEquals("本轮对话失败\nThe agent process exited", copied)
        assertFalse(copied.contains("turn_failed"))

        val titleOnly = NoticeEntry(
            id = "n-2",
            severity = NoticeEntry.Severity.ERROR,
            title = "没能切换到完全访问",
            description = "   ",
            cause = NoticeCauses.AGENT_STOPPED,
        )
        assertEquals("没能切换到完全访问", formatNoticeCopyText(titleOnly))
    }

    @Test
    fun `multiple historical error cards only offer Retry on the trailing retryable turn_failed notice`() {
        // Reproduces the reported Android screenshot timeline:
        // mode-switch error (cause=null) -> earlier turn_failed -> approved tool -> latest turn_failed.
        val entries = listOf(
            user("u-1", "Run tests"),
            notice("n-mode", title = "没能切换到完全访问", description = "The agent connection closed", cause = null),
            notice("n-old-fail", cause = NoticeCauses.TURN_FAILED),
            tool("t-1"),
            notice("n-latest-fail", cause = NoticeCauses.TURN_FAILED),
        )

        val actions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )

        assertEquals(setOf("n-latest-fail"), actions.keys)
        assertEquals(
            NoticeCardActions(
                primaryAction = NoticePrimaryAction.RETRY,
                showUsageAction = false,
                showCopyDetails = true,
            ),
            actions["n-latest-fail"],
        )
    }

    @Test
    fun `non-retryable error notice without cause never shows Retry even at tail`() {
        val entries = listOf(
            user("u-1"),
            notice(
                id = "n-mode",
                severity = NoticeEntry.Severity.ERROR,
                title = "没能切换到完全访问",
                description = "The agent connection closed",
                cause = null,
            ),
        )

        val actions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )

        assertTrue(actions.isEmpty())
    }

    @Test
    fun `turn_failed followed by newer work or turn completion is no longer retryable`() {
        val followedByAgent = listOf(
            user("u-1"),
            notice("n-fail", cause = NoticeCauses.TURN_FAILED),
            agent("a-1"),
        )
        val followedByTurnEnd = listOf(
            user("u-1"),
            notice("n-fail", cause = NoticeCauses.TURN_FAILED),
            turnEnd("te-1"),
        )
        val followedByNewUser = listOf(
            user("u-1"),
            notice("n-fail", cause = NoticeCauses.TURN_FAILED),
            user("u-2", "another prompt"),
        )

        for (timeline in listOf(followedByAgent, followedByTurnEnd, followedByNewUser)) {
            val actions = resolveNoticeCardActionsMap(
                entries = timeline,
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                isOnline = true,
            )
            assertTrue(actions.isEmpty(), "Expected no retry action for timeline: $timeline")
        }
    }

    @Test
    fun `a late plan keeps the retry card only on a host that accepts its target`() {
        val entries = listOf(
            user("q"), notice("n", cause = NoticeCauses.TURN_FAILED), ThreadEntry.Plan(PlanEntry("plan")),
        )
        fun actions(supported: Boolean) = resolveNoticeCardActionsMap(
            entries, hasOlder = false, status = SessionStatus.READY, origin = SessionOrigin.USER,
            isOnline = true, allowLatePlan = supported,
        )
        assertTrue(actions(false).isEmpty())
        assertEquals(NoticePrimaryAction.RETRY, actions(true)["n"]?.primaryAction)
    }

    @Test
    fun `trailing turn_failed still offers Retry when followed only by git, info notices or a workflow's result`() {
        val entries = listOf(
            user("u-1"),
            notice("n-fail", cause = NoticeCauses.TURN_FAILED),
            notice("n-info", severity = NoticeEntry.Severity.INFO, title = "Note", cause = null),
            git("g-1"),
            ThreadEntry.TaskDelivery(TaskDeliveryEntry("d-1", "t-1", "Export audit", TaskDeliveryEntry.Status.DONE)),
        )

        val actions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = false,
            status = SessionStatus.CLOSED,
            origin = SessionOrigin.USER,
            isOnline = true,
        )

        assertEquals(setOf("n-fail"), actions.keys)
        assertEquals(NoticePrimaryAction.RETRY, actions["n-fail"]?.primaryAction)
    }

    @Test
    fun `paged thread without opening user prompt offers Retry only when hasOlder is true`() {
        val entries = listOf(
            tool("t-1"),
            notice("n-fail", cause = NoticeCauses.TURN_FAILED),
        )

        val pagedActions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = true,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )
        assertEquals(setOf("n-fail"), pagedActions.keys)
        assertEquals(NoticePrimaryAction.RETRY, pagedActions["n-fail"]?.primaryAction)

        val unpagedActions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )
        assertTrue(unpagedActions.isEmpty())
    }

    @Test
    fun `out_of_credit at tail offers Retry, View usage, and Copy details`() {
        val entries = listOf(
            user("u-1"),
            notice(
                id = "n-credit",
                severity = NoticeEntry.Severity.ERROR,
                title = "Out of credit",
                description = "Add billing credit at https://example.com/billing",
                cause = NoticeCauses.OUT_OF_CREDIT,
            ),
        )

        val actions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )

        assertEquals(
            mapOf(
                "n-credit" to NoticeCardActions(
                    primaryAction = NoticePrimaryAction.RETRY,
                    showUsageAction = true,
                    showCopyDetails = true,
                ),
            ),
            actions,
        )
    }

    @Test
    fun `agent_stopped and update_resume_blocked offer Resume only on latest turn of user sessions`() {
        for (cause in listOf(NoticeCauses.AGENT_STOPPED, NoticeCauses.UPDATE_RESUME_BLOCKED)) {
            val entries = listOf(
                user("u-1"),
                agent("a-1", "partial output"),
                notice("n-cut", cause = cause),
                user("u-steered", "extra hint", steered = true),
            )

            val userActions = resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                isOnline = true,
            )
            assertEquals(
                mapOf(
                    "n-cut" to NoticeCardActions(
                        primaryAction = NoticePrimaryAction.RESUME,
                        showUsageAction = false,
                        showCopyDetails = true,
                    ),
                ),
                userActions,
            )

            // Non-user sessions (e.g. bot_main, subagent) do not show Resume.
            val botActions = resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.BOT_MAIN,
                isOnline = true,
            )
            assertTrue(botActions.isEmpty())

            // Starting a newer non-steered user turn clears Resume from the older notice.
            val nextTurnActions = resolveNoticeCardActionsMap(
                entries = entries + user("u-2", "Continue"),
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                isOnline = true,
            )
            assertTrue(nextTurnActions.isEmpty())
        }
    }

    @Test
    fun `newer turn_failed supersedes earlier agent_stopped and vice versa without duplicate actions`() {
        val stoppedThenFailed = listOf(
            user("u-1"),
            notice("n-stopped", cause = NoticeCauses.AGENT_STOPPED),
            notice("n-failed", cause = NoticeCauses.TURN_FAILED),
        )
        val actions1 = resolveNoticeCardActionsMap(
            entries = stoppedThenFailed,
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )
        assertEquals(setOf("n-failed"), actions1.keys)
        assertEquals(NoticePrimaryAction.RETRY, actions1["n-failed"]?.primaryAction)

        val failedThenStopped = listOf(
            user("u-1"),
            notice("n-failed", cause = NoticeCauses.TURN_FAILED),
            notice("n-stopped", cause = NoticeCauses.AGENT_STOPPED),
        )
        val actions2 = resolveNoticeCardActionsMap(
            entries = failedThenStopped,
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )
        assertEquals(setOf("n-stopped"), actions2.keys)
        assertEquals(NoticePrimaryAction.RESUME, actions2["n-stopped"]?.primaryAction)
    }

    @Test
    fun `running, offline, archived, and subagent sessions suppress notice recovery actions`() {
        val entries = listOf(
            user("u-1"),
            notice("n-fail", cause = NoticeCauses.TURN_FAILED),
        )

        assertTrue(
            resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.RUNNING,
                origin = SessionOrigin.USER,
                isOnline = true,
            ).isEmpty(),
        )
        assertTrue(
            resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.AWAITING_PERMISSION,
                origin = SessionOrigin.USER,
                isOnline = true,
            ).isEmpty(),
        )
        assertTrue(
            resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                isOnline = false,
            ).isEmpty(),
        )
        assertTrue(
            resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                isOnline = true,
                isArchived = true,
            ).isEmpty(),
        )
        assertTrue(
            resolveNoticeCardActionsMap(
                entries = entries,
                hasOlder = false,
                status = SessionStatus.READY,
                origin = SessionOrigin.SUBAGENT,
                isOnline = true,
            ).isEmpty(),
        )
    }

    @Test
    fun `MCP notice cards map all why values and stay available while running or historical (#2456)`() {
        val held = ThreadEntry.Notice(
            NoticeEntry(
                id = "n-held",
                severity = NoticeEntry.Severity.WARNING,
                title = "Context7 has 2 tools held",
                mcpServer = NoticeEntry.McpServer("io.github.upstash/context7", NoticeEntry.McpServer.Why.HELD),
            ),
        )
        val key = ThreadEntry.Notice(
            NoticeEntry(
                id = "n-key",
                severity = NoticeEntry.Severity.WARNING,
                title = "Linear needs a key",
                mcpServer = NoticeEntry.McpServer("linear", NoticeEntry.McpServer.Why.KEY),
            ),
        )
        val signIn = ThreadEntry.Notice(
            NoticeEntry(
                id = "n-sign-in",
                severity = NoticeEntry.Severity.WARNING,
                title = "GitHub needs sign-in",
                mcpServer = NoticeEntry.McpServer("github", NoticeEntry.McpServer.Why.SIGN_IN),
            ),
        )
        val failed = ThreadEntry.Notice(
            NoticeEntry(
                id = "n-failed",
                severity = NoticeEntry.Severity.WARNING,
                title = "Sentry failed",
                mcpServer = NoticeEntry.McpServer("sentry", NoticeEntry.McpServer.Why.FAILED),
            ),
        )
        val unknownWhy = ThreadEntry.Notice(
            NoticeEntry(
                id = "n-other",
                severity = NoticeEntry.Severity.WARNING,
                title = "Future reason",
                mcpServer = NoticeEntry.McpServer("future", NoticeEntry.McpServer.Why.OTHER),
            ),
        )
        val blankId = ThreadEntry.Notice(
            NoticeEntry(
                id = "n-blank",
                severity = NoticeEntry.Severity.WARNING,
                title = "Blank server id",
                mcpServer = NoticeEntry.McpServer("   ", NoticeEntry.McpServer.Why.HELD),
            ),
        )
        val plainOld = notice("n-plain", severity = NoticeEntry.Severity.WARNING, title = "Old host notice", cause = null)

        val entries = listOf(held, key, signIn, failed, unknownWhy, blankId, plainOld, user("u-1"), agent("a-1"))
        val runningActions = resolveNoticeCardActionsMap(
            entries = entries,
            hasOlder = false,
            status = SessionStatus.RUNNING,
            origin = SessionOrigin.USER,
            isOnline = true,
        )

        assertEquals(setOf("n-held", "n-key", "n-sign-in", "n-failed", "n-other"), runningActions.keys)
        assertEquals(NoticeMcpServerAction("io.github.upstash/context7", "Review changes"), runningActions["n-held"]?.mcpServerAction)
        assertEquals(NoticeMcpServerAction("linear", "Fill in"), runningActions["n-key"]?.mcpServerAction)
        assertEquals(NoticeMcpServerAction("github", "Sign in"), runningActions["n-sign-in"]?.mcpServerAction)
        assertEquals(NoticeMcpServerAction("sentry", "Open server"), runningActions["n-failed"]?.mcpServerAction)
        assertEquals(NoticeMcpServerAction("future", "Open server"), runningActions["n-other"]?.mcpServerAction)
        assertTrue(runningActions.getValue("n-held").hasAnyAction)
        assertEquals(null, runningActions.getValue("n-held").primaryAction)
        assertFalse(runningActions.getValue("n-held").showCopyDetails)

        // Existing recovery actions stay untouched alongside MCP notices.
        val withFailure = resolveNoticeCardActionsMap(
            entries = listOf(held, user("u-1"), notice("n-err", cause = NoticeCauses.TURN_FAILED)),
            hasOlder = false,
            status = SessionStatus.READY,
            origin = SessionOrigin.USER,
            isOnline = true,
        )
        assertEquals(setOf("n-held", "n-err"), withFailure.keys)
        assertEquals(NoticePrimaryAction.RETRY, withFailure.getValue("n-err").primaryAction)
        assertEquals(null, withFailure.getValue("n-err").mcpServerAction)
        assertEquals(NoticeMcpServerAction("io.github.upstash/context7", "Review changes"), withFailure.getValue("n-held").mcpServerAction)
    }

    @Test
    fun `groupSessionTimeline hides legacy backgroundEnded notices while keeping ordinary notices and work separation`() {
        val entries = listOf(
            user("u1", "run check"),
            tool("t1", "pnpm test"),
            agent("a1", "Waiting on tests."),
            turnEnd("e1"),
            ThreadEntry.Notice(
                NoticeEntry(
                    id = "n-bg",
                    severity = NoticeEntry.Severity.INFO,
                    title = "Background task ended",
                    backgroundEnded = true,
                ),
            ),
            tool("t2", "pnpm lint"),
            notice(id = "n-warn", severity = NoticeEntry.Severity.WARNING, title = "Keep visible"),
            agent("a2", "All green."),
            turnEnd("e2"),
        )
        val items = groupSessionTimeline(entries, suggestions = emptyList())
        assertFalse(items.any { it is SessionTimelineItem.Entry && it.entry.id == "n-bg" })
        assertTrue(items.any { it is SessionTimelineItem.Entry && it.entry.id == "n-warn" })
        val workGroups = items.filterIsInstance<SessionTimelineItem.WorkGroup>()
        assertEquals(listOf(listOf("t1"), listOf("t2")), workGroups.map { g -> g.steps.map { it.id } })
    }
}
