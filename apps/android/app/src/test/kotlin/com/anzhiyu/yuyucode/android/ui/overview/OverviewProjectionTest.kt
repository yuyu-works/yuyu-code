package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.ui.text.font.FontWeight
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.LightYuyuColors
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.HandedDocument
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.OverviewBucket as Bucket
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskNote
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowStep
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class OverviewProjectionTest {
    private val host = HostModel(
        knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 11 }),
        channel = FixtureChannel(),
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )
    private val step = TaskStepSummary(
        "build", "Build", StepState.NEEDS_YOU, rounds = 1, sessionId = "s-build", startedAt = 1_000.0,
    )
    private val task = TaskSummary(
        id = "task-1", projectPath = "/work/app", title = "Ship feature",
        workflowId = "wf-1", workflowName = "Feature flow", status = TaskStatus.RUNNING,
        steps = listOf(step), needsYou = true, needKinds = listOf("asking"),
        createdAt = 1_000.0, updatedAt = 2_000.0,
    )

    @AfterEach
    fun tearDown() {
        host.stop()
    }

    private fun state(t: TaskSummary, sessions: List<SessionSummary> = emptyList()) = HostUiState(
        id = host.id, name = host.knownHost.name, linkVisual = HostLinkVisual.Online,
        sessions = sessions, tasks = listOf(t), loaded = true,
    )

    private fun project(state: HostUiState, vararg entries: WaitingRequestEntry) =
        projectOverview(listOf(host to state), RequestStore.Snapshot(), entries.toList(), emptyList())

    @Test
    fun onlyStepsNeedingAnAnswerUseTheAttentionTint() {
        for (colors in listOf(LightYuyuColors, DarkYuyuColors)) {
            assertEquals(colors.attTint, colors.overviewStatusTint(Bucket.WAITING))
            assertEquals(colors.subtle, colors.overviewStatusTint(Bucket.RUNNING))
            val running = colors.overviewStepStyle(StepState.RUNNING)
            assertEquals(colors.card, running.fill)
            assertEquals(colors.lineStrong, running.border)
            assertEquals(FontWeight.SemiBold, running.weight)
            for (state in listOf(StepState.NOT_REACHED, StepState.WAITING)) {
                val pending = colors.overviewStepStyle(state)
                assertEquals(colors.subtle, pending.fill)
                assertEquals(colors.line, pending.border)
            }
            assertEquals(colors.attTint, colors.overviewStepStyle(StepState.NEEDS_YOU).fill)
            assertEquals(colors.successTint, colors.overviewStepStyle(StepState.DONE).fill)
            assertEquals(colors.dangerTint, colors.overviewStepStyle(StepState.ERROR).fill)
            for (state in StepState.entries) {
                val style = colors.overviewStepStyle(state)
                assertEquals(style.copy(border = colors.control), colors.overviewStepStyle(state, selected = true))
            }
        }
    }

    @Test
    fun workflowDetailsSkipOnlyRepeatedTitlesAndStepNames() {
        val running = task.copy(
            title = "导出快捷键", workflowName = "导出快捷键", needsYou = false, needKinds = emptyList(),
            steps = listOf(step.copy(name = "实现", state = StepState.RUNNING)),
        )
        val work = project(state(running)).active.single { it.task != null }
        val name = running.overviewFocus()?.shownName
        assertEquals("实现", work.activity)
        assertNull(work.activity.workflowDetailLine(work.title, name))
        assertNull(" 实现 ".workflowDetailLine(work.title, name))
        assertNull(work.title.workflowDetailLine(work.title, name))
        assertNull(running.overviewFooter(work.title))
        assertEquals("实现快捷键", "实现快捷键".workflowDetailLine(work.title, name))
        assertEquals("实现", "实现".workflowDetailLine(work.title, "审查"))
        assertEquals("发布", running.copy(workflowName = "发布").overviewFooter(work.title))
        assertEquals("导出快捷键 · main", running.copy(branch = "main").overviewFooter(work.title))
    }

    @Test
    fun computerFilterScopesBatchTargetsAndAwayReportsButKeepsTheRemoteBotOwner() {
        val remote = HostModel(
            knownHost = KnownHost(name = "Laptop", publicKey = ByteArray(32) { 12 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val bot = BotView(id = "bot", name = "Builder")
            val dispatch = BotRequest(
                id = "job", botId = bot.id, title = "Remote build", targetHostId = remote.id,
                sessionId = "remote-session", status = BotRequestStatus.Running,
                createdAt = 1_000.0, updatedAt = 2_000.0,
            )
            val home = state(task).copy(bots = listOf(bot), botRequests = listOf(dispatch))
            val laptop = state(task.copy(status = TaskStatus.CANCELLED, needsYou = false))
                .copy(id = remote.id, name = remote.knownHost.name)
            val hosts = listOf(host to home, remote to laptop)
            val node = buildOverviewNodes(listOf(host to home)).single()
            val request = WaitingRequestEntry(
                "review", NeedItem(host, home, node, NeedItem.Kind.Task(task), null, 2_000.0), askedAt = 2_000.0,
            )
            val message = AgentInboxItem(
                "report", "s", title = "Finished", unread = true, autoArchiveSummary = true,
                kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT,
            )
            val thread = InboxSenderThread(host.id, message.effectiveSender, message, emptyList(), false, true)
            fun scoped(id: String?) = projectOverview(
                hosts, RequestStore.Snapshot(), listOf(request), listOf(thread), hostFilter = id,
            )
            val target = scoped(remote.id)
            assertEquals(listOf(remote.id), target.active.filter { it.canArchive }.map { it.host.id })
            assertTrue(target.active.all { it.host === remote })
            assertTrue(target.waiting.isEmpty())
            assertTrue(target.reports.isEmpty())
            assertEquals(host, target.active.single { it.job?.botId == bot.id }.job?.botHost)
            val source = scoped(host.id)
            assertEquals(host, source.active.single().host)
            assertEquals(listOf(thread), source.reports)
            assertEquals(setOf(host, remote), scoped(null).active.map { it.host }.toSet())
            assertEquals(scoped(null).active, scoped("removed").active)
        } finally {
            remote.stop()
        }
    }

    @Test
    fun humanReviewWaitsWithOrWithoutARequestRow() {
        val review = TaskStepSummary("review", "Review", StepState.NEEDS_YOU, rounds = 1)
        val t = task.copy(needKinds = listOf("review"), steps = listOf(step.copy(state = StepState.DONE), review))
        val state = state(t)
        val node = buildOverviewNodes(listOf(host to state)).single()
        assertTrue(node.ownWaits)
        assertTrue(node.needsYou)
        assertFalse(node.running)
        val request = WaitingRequestEntry(
            "review", NeedItem(host, state, node, NeedItem.Kind.Task(t), null, 2_000.0), askedAt = 2_000.0,
        )
        val waiting = project(state, request).waiting.single()
        assertEquals("blocking:review", waiting.waiting?.parentId)
        val fallback = project(state).waiting.single()
        assertNull(fallback.waiting)
        for (row in listOf(waiting, fallback)) {
            assertEquals(YuyuStrings.tf("%@ is waiting for you", "Review"), row.activity)
            assertEquals(listOf(StepState.DONE, StepState.NEEDS_YOU), row.task?.steps?.map { it.state })
        }
    }

    @Test
    fun aStepPermissionCountsOnceAndPointsToTheStepRequest() {
        val session = SessionSummary(
            id = "s-build", agentId = "claude-code", projectPath = "/work/app", title = "Build",
            status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1, attention = SessionAttention.PERMISSION,
            origin = SessionOrigin.TASK, createdAt = 1_000.0, updatedAt = 2_000.0,
        )
        val state = state(task, listOf(session))
        val node = buildOverviewNodes(listOf(host to state)).single()
        assertFalse(node.ownWaits)
        assertTrue(node.needsYou)
        val request = WaitingRequestEntry(
            "permission", NeedItem(host, state, node, NeedItem.Kind.Session(session), null, 2_000.0),
            request = ThreadRequest.Permission(ToolEntry("run", "Run tests"), PendingPermission("permission")),
            askedAt = 2_000.0,
        )
        val row = project(state, request).active.single()
        assertEquals(Bucket.WAITING, row.bucket)
        assertEquals(task.id, row.task?.id)
        assertEquals("blocking:permission", row.waiting?.parentId)
        assertEquals("Run tests", row.activity)
        assertEquals(YuyuStrings.tf("%@ is waiting for you", "Build"), project(state).waiting.single().activity)
    }

    @Test
    fun staleWaitingRowsCannotOverrideLiveRunningOrFinishedTasks() {
        val previous = state(task)
        val node = buildOverviewNodes(listOf(host to previous)).single()
        val stale = WaitingRequestEntry(
            "old", NeedItem(host, previous, node, NeedItem.Kind.Task(task), null, 1_500.0), askedAt = 1_500.0,
        )
        val working = task.copy(
            steps = listOf(step.copy(state = StepState.RUNNING)), needsYou = false, running = true, needKinds = null,
        )
        val active = project(state(working), stale).active.single()
        assertNull(active.waiting)
        assertEquals(Bucket.RUNNING, active.bucket)
        assertEquals("Build", active.activity)
        val finished = working.copy(
            steps = listOf(step.copy(state = StepState.DONE)), status = TaskStatus.DONE, running = false,
        )
        val idle = project(state(finished), stale)
        assertTrue(idle.active.isEmpty())
        assertNull(idle.items.single().waiting)
        assertEquals(Bucket.IDLE, idle.items.single().bucket)
    }

    @Test
    fun earlierOpenHandOffWinsOverANewerReportFromTheSameSender() {
        val open = AgentInboxItem(
            "open", "s-build", taskId = task.id, title = "Review", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.APPROVAL,
        )
        val report = open.copy(id = "report", kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT)
        val thread = InboxSenderThread(host.id, open.effectiveSender, report, listOf(open), false, true)
        val working = task.copy(
            needsYou = false, running = true, needKinds = null, steps = listOf(step.copy(state = StepState.RUNNING)),
        )
        val hosts = listOf(host to state(working))
        val projection = projectOverview(hosts, RequestStore.Snapshot(), emptyList(), listOf(thread))
        assertEquals("inbox:open", projection.waiting.single().waiting?.parentId)
        val muted = projectOverview(hosts, RequestStore.Snapshot(), emptyList(), listOf(thread.copy(isMuted = true)))
        assertTrue(muted.waiting.isEmpty())
    }

    @Test
    fun resumeOnlyAppliesToStoppedUserSessions() {
        val stopped = SessionSummary(
            id = "s", agentId = "claude-code", projectPath = "/work/app", status = SessionStatus.READY,
            lastTurn = LastTurn(LastTurn.Reason.CANCELLED, 1_000.0),
        )
        val state = state(task, listOf(stopped))
        val row = project(state).items.single { it.session?.id == stopped.id }
        assertTrue(row.canResume)
        assertFalse(row.canStop)
        assertFalse(row.copy(session = stopped.copy(origin = SessionOrigin.BOT_WORK)).canResume)
        assertFalse(row.copy(session = stopped.copy(status = SessionStatus.RUNNING)).canResume)
        assertFalse(project(state).items.single { it.task != null }.canResume)
    }

    @Test
    fun partialArchiveLetsTheFailureDialogUndoOnlySuccessesAndOnlyOnce() {
        val session = SessionSummary(
            id = "done", agentId = "codex", projectPath = "/work/app", status = SessionStatus.READY,
        )
        val done = project(state(task, listOf(session))).items.single { it.session != null }
        val failed = done.copy(id = "other", title = "Offline")
        val restored = mutableListOf<String>()
        val results = listOf(done to null, failed to "Disconnected")
        val batch = OverviewBatchResult(OverviewAction.ARCHIVE, results) { restored.add(it.id) }
        assertEquals(listOf("Offline — Disconnected"), batch.failure?.messages)
        val dialogUndo = requireNotNull(batch.failure?.undo)
        dialogUndo()
        batch.undo?.invoke()
        assertEquals(listOf(done.id), restored)
        assertNull(OverviewBatchResult(OverviewAction.STOP, results) {}.failure?.undo)
        assertNull(OverviewBatchResult(OverviewAction.ARCHIVE, listOf(failed to "Disconnected")) {}.failure?.undo)
    }

    @Test
    fun aSecondActionOnDifferentWorkIsNotDroppedAsADoubleTap() {
        val guard = OverviewActionGuard()
        assertTrue(guard.start(OverviewAction.ARCHIVE, setOf("a", "b"), 1_000L))
        assertFalse(guard.start(OverviewAction.ARCHIVE, setOf("b", "a"), 1_300L))
        assertTrue(guard.start(OverviewAction.ARCHIVE, setOf("c"), 1_350L))
        assertTrue(guard.start(OverviewAction.RESUME, setOf("d"), 1_400L))
        assertTrue(guard.start(OverviewAction.RESUME, setOf("d"), 2_000L))
    }

    @Test
    fun queuedArchiveRechecksWaitingAndRunningDescendantsBeforeClosingTheTree() {
        val parent = SessionSummary(
            id = "parent", agentId = "codex", projectPath = "/work/app", status = SessionStatus.READY,
        )
        val child = parent.copy(id = "child", parentId = parent.id)
        val nested = child.copy(id = "agent", parentId = child.id, origin = SessionOrigin.SUBAGENT)
        val row = project(state(task, listOf(parent, child))).items.single { it.session?.id == parent.id }
        fun eligible(live: SessionSummary, extra: SessionSummary) =
            row.canArchiveSession(live, state(task, listOf(live, child, extra)))
        assertTrue(eligible(parent, nested))
        assertFalse(eligible(parent.copy(permissionCount = 1), nested))
        assertFalse(eligible(parent.copy(lastTurn = LastTurn(LastTurn.Reason.CANCELLED, 5_000.0)), nested))
        assertFalse(eligible(parent, nested.copy(status = SessionStatus.RUNNING)))
        assertFalse(eligible(parent, nested.copy(permissionCount = 1)))
        assertTrue(eligible(parent, nested.copy(parentId = "unrelated", status = SessionStatus.RUNNING)))
        assertTrue(eligible(parent, nested.copy(archivedAt = 500.0, permissionCount = 1)))
    }

    @Test
    fun stoppedWorkflowsRemainAvailableForArchiveButNeverResume() {
        val stopped = task.copy(status = TaskStatus.CANCELLED, running = false, needsYou = false)
        val row = project(state(stopped)).active.single()
        assertEquals(Bucket.STOPPED, row.bucket)
        assertFalse(row.canResume)
        assertFalse(row.canStop)
        assertTrue(row.canArchive)
        assertTrue(project(state(stopped.copy(archivedAt = 3_000.0))).items.isEmpty())
    }

    @Test
    fun sendBackAcceptsDocumentCommentsWithoutRequiringADuplicateNote() {
        val need = TaskNeed.Review("build", "r")
        val round = RoundView("r", "build", 1, document = HandedDocument("doc", 2, "Plan"))
        val view = TaskView(
            task.copy(needKinds = listOf("review")), "Please review", Pace.BALANCED,
            workflow = Workflow(name = "Flow", steps = listOf(WorkflowStep("build", "Build"))),
            workflowHash = "v1", rounds = listOf(round), needs = listOf(need),
        )
        assertTrue(view.canSendBack(need, null))
        assertFalse(view.canSendBack(TaskNeed.Review("build", "other"), null))
        val plain = view.copy(rounds = listOf(round.copy(document = null)))
        assertFalse(plain.canSendBack(need, "  "))
        assertTrue(plain.canSendBack(need, "Change the date"))
    }

    @Test
    fun deferredAnswersRequireTheExactRoundAndDecisionStillOnScreen() {
        val need = TaskNeed.Review("build", "r")
        val round = RoundView("r", "build", 1)
        val seen = TaskView(
            task.copy(needKinds = listOf("review")), "Please review", Pace.BALANCED,
            workflow = Workflow(name = "Flow", steps = listOf(WorkflowStep("build", "Build"))),
            workflowHash = "v1", rounds = listOf(round), needs = listOf(need),
        )
        assertTrue(isCurrentWorkflowAnswer(seen, seen, need))
        val other = TaskStepSummary("docs", "Docs", StepState.RUNNING)
        val parallel = seen.copy(summary = seen.summary.copy(steps = listOf(step, other), updatedAt = 3_000.0))
        assertTrue(isCurrentWorkflowAnswer(seen, parallel, need))
        val changed = listOf(
            seen.copy(summary = seen.summary.copy(branch = "other")),
            seen.copy(summary = seen.summary.copy(steps = listOf(step.copy(sessionId = "other")))),
            seen.copy(text = "Different work"),
            seen.copy(workflowHash = "v2"),
            seen.copy(notes = listOf(TaskNote(3_000.0, "Hold"))),
            seen.copy(rounds = listOf(round.copy(note = "New review"))),
            seen.copy(needs = listOf(TaskNeed.Person("build", "r"))),
            seen.copy(summary = task.copy(status = TaskStatus.DONE)),
            seen.copy(needs = emptyList()),
        )
        for (live in changed) assertFalse(isCurrentWorkflowAnswer(seen, live, need))
    }
}
