package com.anzhiyu.yuyucode.android.ui.overview

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.AgentInboxStore
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxChangedPayload
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxStoreState
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotDeliveryChoice
import com.anzhiyu.yuyucode.kit.model.BotDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.BotDeliveryStep
import com.anzhiyu.yuyucode.kit.model.BotDeliveryStepKind
import com.anzhiyu.yuyucode.kit.model.BotDeliveryStepState
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionInterrupted
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionPullRequest
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxList
import com.anzhiyu.yuyucode.kit.remote.KnownHost

class OverviewWorkbenchModelTest {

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

    private fun testHost(
        name: String,
        keyByte: Byte,
        channel: FixtureChannel = FixtureChannel(),
    ): HostModel = HostModel(
        knownHost = KnownHost(
            name = name,
            publicKey = ByteArray(32) { keyByte },
        ),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
        nowMs = { BASE_NOW_MS },
    )

    private fun session(
        id: String,
        status: SessionStatus = SessionStatus.READY,
        updatedAt: Double = (BASE_NOW_MS - 60_000L).toDouble(),
        interrupted: SessionInterrupted? = null,
        prs: List<SessionPullRequest>? = null,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/work/app",
        title = "Session $id",
        status = status,
        permissionCount = if (status == SessionStatus.AWAITING_PERMISSION) 1 else 0,
        attention = if (status == SessionStatus.AWAITING_PERMISSION) SessionAttention.PERMISSION else SessionAttention.NONE,
        createdAt = updatedAt - 10_000.0,
        updatedAt = updatedAt,
        origin = SessionOrigin.USER,
        interrupted = interrupted,
        prs = prs,
    )

    private fun permissionWaitingEntry(
        entryId: String,
        host: HostModel,
        state: HostUiState,
        sess: SessionSummary,
    ): WaitingRequestEntry {
        val tool = ToolEntry(
            id = "tool-$entryId",
            title = "Read file",
            toolKind = ToolEntry.Kind.READ,
            locations = listOf(ToolEntry.Location("src/App.kt")),
            status = ToolEntry.Status.PENDING,
        )
        val perm = PendingPermission(
            requestId = entryId,
            options = listOf(
                PendingPermission.Option(
                    id = "allow",
                    name = "Allow",
                    kind = PermissionKind.ALLOW_ONCE,
                ),
            ),
        )
        return WaitingRequestEntry(
            id = entryId,
            needItem = NeedItem(
                host = host,
                hostState = state,
                node = null,
                kind = NeedItem.Kind.Session(sess),
                parentTitle = null,
                askedAt = sess.updatedAt,
            ),
            request = ThreadRequest.Permission(tool = tool, permission = perm),
            askedAt = sess.updatedAt,
        )
    }

    private fun botDeliveryWaitingEntry(
        entryId: String,
        requestId: String,
        host: HostModel,
        state: HostUiState,
        sess: SessionSummary,
    ): WaitingRequestEntry = WaitingRequestEntry(
        id = entryId,
        needItem = NeedItem(
            host = host,
            hostState = state,
            node = null,
            kind = NeedItem.Kind.Session(sess),
            parentTitle = null,
            askedAt = sess.updatedAt,
        ),
        request = ThreadRequest.BotDelivery(
            BotDeliveryEntry(
                id = entryId,
                botId = "bot-1",
                requestId = requestId,
                title = "Worktree ready",
                projectPath = "/work/app",
                delivery = BotDelivery(summary = "Ready to ship"),
            ),
        ),
        askedAt = sess.updatedAt,
    )

    // ------------------------------------------------------------------------
    // 1. Strictly blocking-only orange badge + 3-tier Review queue parity
    // ------------------------------------------------------------------------

    @Test
    fun `orange entry badge counts strictly blocking items and ignores deliveries, inbox notices, and failures`() {
        val host = testHost("Studio", 10)
        val blockingSession = session("s-block", status = SessionStatus.AWAITING_PERMISSION)
        val deliverySession = session("s-bot", status = SessionStatus.READY)
        val botDeliveryReq = BotRequest(
            id = "req-del-1",
            botId = "bot-1",
            projectPath = "/work/app",
            status = BotRequestStatus.Delivered,
            delivery = BotDelivery(summary = "PR ready", reportedAt = BASE_NOW_MS.toDouble()),
        )
        val state = HostUiState(
            id = host.id,
            name = host.knownHost.name,
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(blockingSession, deliverySession),
            botRequests = listOf(botDeliveryReq),
            loaded = true,
        )
        val waitingEntries = listOf(
            permissionWaitingEntry("perm-1", host, state, blockingSession),
            // Thread BotDelivery for the same requestId should deduplicate & never count as blocking.
            botDeliveryWaitingEntry("bot-del-entry", "req-del-1", host, state, deliverySession),
            // Standalone Thread BotDelivery (without BotRequest) also belongs in delivery, not blocking.
            botDeliveryWaitingEntry("bot-del-orphan", "req-del-orphan", host, state, deliverySession),
        )
        val inboxState = applyAgentInboxList(
            AgentInboxStoreState(),
            host.id,
            listOf(
                AgentInboxItem(id = "inb-hand", sessionId = "s1", kind = AgentInboxKind.HAND_OFF, renderKind = AgentInboxRenderKind.QUESTION, title = "Review copy", createdAt = 1_000.0),
                AgentInboxItem(id = "inb-rep", sessionId = "s2", kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT, title = "Build log", createdAt = 2_000.0),
                AgentInboxItem(id = "inb-fail", sessionId = "s3", kind = AgentInboxKind.FAILED, renderKind = AgentInboxRenderKind.QUESTION, title = "Nightly crashed", createdAt = 3_000.0),
            ),
        )

        val groups = buildOverviewReviewGroups(
            scopedWaitingEntries = waitingEntries,
            scopedHosts = listOf(host to state),
            inboxState = inboxState,
            effectiveHostFilter = null,
            deferredBlocking = emptyMap(),
            nowMs = BASE_NOW_MS,
        )

        // Blocking tier has strictly 1 item (perm-1).
        assertEquals(1, groups.counts.blocking)
        // Delivery tier has: req-del-1 (rich BotWorktreeDelivery, deduped), bot-del-orphan, inb-hand, inb-rep = 4.
        assertEquals(4, groups.counts.delivery)
        // Failure tier has: inb-fail = 1.
        assertEquals(1, groups.counts.failure)

        // Entry orange badge strictly matches blocking count = 1, never inflated by the 5 non-blocking items.
        val blockingCount = countOverviewBlockingEntries(waitingEntries)
        assertEquals(groups.counts.blocking, blockingCount)
        assertEquals(
            OverviewBadgeState(count = 1, tone = OverviewBadgeTone.Waiting),
            computeOverviewBlockingBadgeState(blockingCount),
        )

        // When only non-blocking deliveries/inbox/failures exist, orange badge stays hidden (0 / None).
        val nonBlockingOnlyCount = countOverviewBlockingEntries(waitingEntries.drop(1))
        assertEquals(0, nonBlockingOnlyCount)
        val hiddenBadge = computeOverviewBlockingBadgeState(nonBlockingOnlyCount)
        assertFalse(hiddenBadge.visible)
        assertEquals(OverviewBadgeTone.None, hiddenBadge.tone)

        // Compact filter counts match all 6 review items (> OVERVIEW_FILTER_MIN_ITEMS).
        val filterCounts = countOverviewReviewFilters(groups.allOrdered)
        assertEquals(6, filterCounts.all)
        assertEquals(1, filterCounts.permission)
        assertEquals(4, filterCounts.delivery)
        assertEquals(1, filterCounts.failure)
        assertTrue(filterCounts.all > OVERVIEW_FILTER_MIN_ITEMS)

        host.stop()
    }

    // ------------------------------------------------------------------------
    // 2. System Alert Strip (0dp when healthy, prioritized actionable alerts)
    // ------------------------------------------------------------------------

    @Test
    fun `a limit alert names the pool that is used up, and the plan only when all are`() {
        val host = testHost("Mac", 15)
        fun alert(claude: Double, gemini: Double?): String {
            fun weekly(id: String, group: String, used: Double?) = PlanLimit(
                window = "seven_day_$id",
                label = "Weekly · $group",
                usedPercent = used,
                resetsAt = (BASE_NOW_MS + 86_400_000L).toDouble(),
            )
            val agent = AgentStatus(
                id = "antigravity",
                name = "Antigravity",
                state = "ready",
                limits = listOf(
                    weekly("gemini_models", "Gemini Models", gemini),
                    weekly("claude_and_gpt_models", "Claude and GPT models", claude),
                ),
            )
            val state = HostUiState(
                id = host.id,
                name = "Mac",
                linkVisual = HostLinkVisual.Online,
                agents = listOf(agent),
                loaded = true,
            )
            return computeOverviewSystemAlerts(
                scopedHosts = listOf(host to state),
                routinesByHost = emptyMap(),
                dismissedAlertIds = emptySet(),
                nowMs = BASE_NOW_MS,
            ).single { it.action is OverviewAlertAction.OpenUsage }.text
        }

        assertEquals("Antigravity · Claude/GPT weekly limit used up", alert(claude = 100.0, gemini = 40.0))
        assertEquals("Antigravity · Gemini weekly limit used up", alert(claude = 40.0, gemini = 100.0))
        assertEquals("Antigravity · Claude/GPT weekly limit used up", alert(claude = 100.0, gemini = null))
        assertEquals("Antigravity plan limit reached", alert(claude = 100.0, gemini = 100.0))
        assertEquals("Antigravity · Claude/GPT plan limit at 90%", alert(claude = 90.0, gemini = 40.0))
        host.stop()
    }

    @Test
    fun `computeOverviewSystemAlerts stays empty when healthy and surfaces prioritized anomalies`() {
        val healthyHost = testHost("HealthyMac", 11)
        val healthyState = HostUiState(
            id = healthyHost.id,
            name = "HealthyMac",
            linkVisual = HostLinkVisual.Online,
            agents = listOf(
                AgentStatus(
                    id = "claude",
                    name = "Claude",
                    state = "ready",
                    limits = listOf(
                        PlanLimit(
                            window = "5h",
                            label = "5-hour",
                            usedPercent = 84.0,
                            resetsAt = (BASE_NOW_MS + 3_600_000L).toDouble(),
                            observedAt = BASE_NOW_MS.toDouble(),
                        ),
                    ),
                ),
            ),
            loaded = true,
        )
        assertTrue(
            computeOverviewSystemAlerts(
                scopedHosts = listOf(healthyHost to healthyState),
                routinesByHost = emptyMap(),
                dismissedAlertIds = emptySet(),
                nowMs = BASE_NOW_MS,
                appUpdateReadyVersion = null,
            ).isEmpty(),
        )

        val offlineHost = testHost("OfflineBox", 12)
        val offlineState = HostUiState(
            id = offlineHost.id,
            name = "OfflineBox",
            linkVisual = HostLinkVisual.Offline,
            sessions = listOf(session("s-running", status = SessionStatus.RUNNING)),
            loaded = true,
        )
        val alertHost = testHost("WorkMac", 13)
        val alertState = HostUiState(
            id = alertHost.id,
            name = "WorkMac",
            linkVisual = HostLinkVisual.Online,
            agents = listOf(
                AgentStatus(
                    id = "codex",
                    name = "Codex",
                    state = "ready",
                    signIn = "required",
                ),
                AgentStatus(
                    id = "claude",
                    name = "Claude",
                    state = "ready",
                    limits = listOf(
                        PlanLimit(
                            window = "5h",
                            label = "5-hour",
                            usedPercent = 96.0,
                            resetsAt = (BASE_NOW_MS + 3_600_000L).toDouble(),
                            state = PlanLimit.State.WARNING,
                            observedAt = BASE_NOW_MS.toDouble(),
                        ),
                    ),
                ),
            ),
            updateReadyVersion = "0.2.0",
            loaded = true,
        )

        val alerts = computeOverviewSystemAlerts(
            scopedHosts = listOf(alertHost to alertState, offlineHost to offlineState),
            routinesByHost = emptyMap(),
            dismissedAlertIds = emptySet(),
            nowMs = BASE_NOW_MS,
            appUpdateReadyVersion = "0.0.35",
        )
        // Alerts: sign-in, offline-with-work, quota >= 85%, app update ready (or host update ready).
        assertEquals(4, alerts.size)
        assertTrue(alerts.any { it.action is OverviewAlertAction.OpenAgents })
        assertTrue(alerts.any { it.action is OverviewAlertAction.ReconnectHosts })
        assertTrue(alerts.any { it.action is OverviewAlertAction.OpenUsage && it.tone == OverviewAlertTone.Danger })
        assertTrue(alerts.any { it.action is OverviewAlertAction.OpenAppUpdate })

        // Dismissing alerts removes them cleanly.
        val afterDismiss = computeOverviewSystemAlerts(
            scopedHosts = listOf(alertHost to alertState, offlineHost to offlineState),
            routinesByHost = emptyMap(),
            dismissedAlertIds = alerts.map { it.id }.toSet(),
            nowMs = BASE_NOW_MS,
            appUpdateReadyVersion = "0.0.35",
        )
        assertTrue(afterDismiss.isEmpty())

        healthyHost.stop()
        offlineHost.stop()
        alertHost.stop()
    }

    /** Whether Overview asks to sign in a signed-out agent its computer reports with [fields]. */
    private fun asksToSignIn(fields: String): Boolean {
        val host = testHost("WorkMac", 16)
        val agent = YuyuJson.decodeFromString(
            AgentStatus.serializer(),
            """{"id":"claude-code","name":"Claude Code","state":"ready","signIn":"required"$fields}""",
        )
        val alerts = computeOverviewSystemAlerts(
            scopedHosts = listOf(
                host to HostUiState(
                    id = host.id,
                    name = "WorkMac",
                    linkVisual = HostLinkVisual.Online,
                    agents = listOf(agent),
                    loaded = true,
                ),
            ),
            routinesByHost = emptyMap(),
            dismissedAlertIds = emptySet(),
            nowMs = BASE_NOW_MS,
        )
        host.stop()
        return alerts.any { it.action is OverviewAlertAction.OpenAgents }
    }

    @Test
    fun `an agent with a usable model provider is not asked to sign in`() {
        assertFalse(asksToSignIn(""","hasUsableProvider":true"""))
    }

    @Test
    fun `an agent whose official source is off is not asked to sign in`() {
        assertFalse(asksToSignIn(""","officialDisabled":true"""))
    }

    @Test
    fun `a signed-out agent with only its official account is asked to sign in`() {
        assertTrue(asksToSignIn(""","officialDisabled":false"""))
    }

    @Test
    fun `a signed-out agent none of whose providers can be used is asked to sign in`() {
        assertTrue(asksToSignIn(""","officialDisabled":false,"hasUsableProvider":false"""))
    }

    @Test
    fun `a signed-out agent on a computer that reports neither field is asked to sign in`() {
        assertTrue(asksToSignIn(""))
    }

    // ------------------------------------------------------------------------
    // 3. Panorama live jobs & 24-hour recent deliveries
    // ------------------------------------------------------------------------

    @Test
    fun `buildOverviewLiveJobs classifies workflow states, deduplicates step sessions, and includes interrupted sessions`() {
        val host = testHost("Mini", 14)
        val stepSession = session("s-step", status = SessionStatus.RUNNING)
        val standaloneRunning = session("s-free", status = SessionStatus.RUNNING)
        val interruptedSession = session(
            "s-int",
            status = SessionStatus.READY,
            interrupted = SessionInterrupted(
                at = BASE_NOW_MS - 30_000L,
                reason = "restart",
                waitingForUser = true,
            ),
        )
        val runningTask = TaskSummary(
            id = "task-1",
            projectPath = "/work/app",
            title = "Ship release",
            workflowId = "wf-rel",
            workflowName = "Release",
            status = TaskStatus.RUNNING,
            steps = listOf(
                TaskStepSummary(id = "st1", name = "Build", state = StepState.DONE, sessionId = "s-done"),
                TaskStepSummary(id = "st2", name = "Test", state = StepState.RUNNING, sessionId = "s-step"),
            ),
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val pausedTask = runningTask.copy(id = "task-err", title = "Broken flow", error = true, steps = emptyList())
        val state = HostUiState(
            id = host.id,
            name = "Mini",
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(stepSession, standaloneRunning, interruptedSession),
            tasks = listOf(runningTask, pausedTask),
            loaded = true,
        )
        val routines = mapOf(
            host.id to listOf(
                Routine(
                    id = "rt-1",
                    name = "Nightly audit",
                    prompt = "Audit open PRs",
                    agentId = "codex",
                    trigger = RoutineTrigger(schedule = Schedule.CronExpr("0 9 * * *")),
                    enabled = true,
                    activeRun = RoutineRun(
                        id = "run-1",
                        routineId = "rt-1",
                        trigger = RunTrigger.ScheduleTrigger,
                        status = RunStatus.Running,
                        startedAt = (BASE_NOW_MS - 30_000L).toDouble(),
                    ),
                ),
            ),
        )

        val jobs = buildOverviewLiveJobs(
            scopedHosts = listOf(host to state),
            routinesByHost = routines,
        )
        // s-step must be deduplicated because it belongs to task-1.
        assertFalse(jobs.any { it.id == "session:${host.id}/s-step" })
        assertEquals(OverviewLiveJobState.Running, jobs.first { it.id == "task:${host.id}/task-1" }.state)
        assertEquals(OverviewLiveJobState.Paused, jobs.first { it.id == "task:${host.id}/task-err" }.state)
        assertTrue(jobs.first { it.id == "session:${host.id}/s-int" }.canResume)
        assertTrue(jobs.any { it.id == "routine:${host.id}/rt-1:run-1" })
        host.stop()
    }

    @Test
    fun `runningLiveJobs counts only actively running jobs, excluding waiting paused interrupted and queued`() {
        val host = testHost("Mini", 16)
        val runningSession = SessionSummary(
            id = "s-run",
            agentId = "codex",
            projectPath = "/work/app",
            title = "Working session",
            status = SessionStatus.RUNNING,
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val interruptedSession = SessionSummary(
            id = "s-paused",
            agentId = "codex",
            projectPath = "/work/app",
            title = "Cut off session",
            status = SessionStatus.READY,
            interrupted = SessionInterrupted(at = BASE_NOW_MS, reason = "restart"),
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val waitingSession = SessionSummary(
            id = "s-wait",
            agentId = "codex",
            projectPath = "/work/app",
            title = "Waiting session",
            status = SessionStatus.AWAITING_PERMISSION,
            permissionCount = 1,
            attention = SessionAttention.PERMISSION,
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val queuedBot = BotRequest(
            id = "req-q",
            botId = "b1",
            title = "Queued Bot job",
            status = BotRequestStatus.Queued,
            createdAt = BASE_NOW_MS.toDouble() - 5_000.0,
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val stuckTask = TaskSummary(
            id = "t-stuck",
            projectPath = "/work/app",
            title = "Stuck flow",
            workflowId = "wf-1",
            workflowName = "Release",
            status = TaskStatus.RUNNING,
            needsYou = true,
            error = true,
            steps = listOf(
                TaskStepSummary(id = "st1", name = "Build", state = StepState.DONE),
                TaskStepSummary(id = "st2", name = "Docs", state = StepState.RUNNING),
                TaskStepSummary(id = "st3", name = "Merge", state = StepState.ERROR),
            ),
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val queuedRoutine = Routine(
            id = "rt-q",
            name = "Queued audit",
            prompt = "Audit",
            agentId = "codex",
            trigger = RoutineTrigger(schedule = Schedule.CronExpr("0 9 * * *")),
            enabled = true,
            activeRun = RoutineRun(
                id = "run-q",
                routineId = "rt-q",
                trigger = RunTrigger.ScheduleTrigger,
                status = RunStatus.Queued,
                startedAt = BASE_NOW_MS.toDouble() - 10_000.0,
            ),
        )
        val state = HostUiState(
            id = host.id,
            name = "Mini",
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(runningSession, interruptedSession, waitingSession),
            tasks = listOf(stuckTask),
            botRequests = listOf(queuedBot),
            loaded = true,
        )

        val jobs = buildOverviewLiveJobs(
            scopedHosts = listOf(host to state),
            routinesByHost = mapOf(host.id to listOf(queuedRoutine)),
        )
        assertEquals(6, jobs.size)
        assertEquals(OverviewLiveJobState.Queued, jobs.first { it.id == "botreq:${host.id}/req-q" }.state)
        assertEquals(OverviewLiveJobState.NeedsYou, jobs.first { it.id == "task:${host.id}/t-stuck" }.state)
        assertEquals("Merge", jobs.first { it.id == "task:${host.id}/t-stuck" }.statusLine)
        assertEquals(OverviewLiveJobState.Paused, jobs.first { it.id == "session:${host.id}/s-paused" }.state)
        assertEquals(OverviewLiveJobState.NeedsYou, jobs.first { it.id == "session:${host.id}/s-wait" }.state)
        assertEquals(OverviewLiveJobState.Queued, jobs.first { it.id == "routine:${host.id}/rt-q:run-q" }.state)

        val running = runningLiveJobs(jobs)
        assertEquals(listOf("session:${host.id}/s-run"), running.map { it.id })
        host.stop()
    }

    @Test
    fun `OverviewInboxModel recognizes decoded SessionInterrupted objects and legacy boolean for live jobs and offline alerts`() {
        val onlineHost = testHost("OnlineMac", 17)
        val offlineHost = testHost("OfflineMac", 18)

        val decodedObjectInterrupted = YuyuJson.decodeFromString<SessionSummary>(
            """
            {
              "id": "s-obj",
              "agentId": "codex",
              "projectPath": "/work/app",
              "title": "Interrupted by update",
              "status": "ready",
              "createdAt": 1764999900000,
              "updatedAt": 1764999940000,
              "interrupted": {
                "at": 1764999950000,
                "reason": "update",
                "waitingForUser": true,
                "fromVersion": "0.1.84",
                "futureField": "tolerated"
              }
            }
            """.trimIndent(),
        )
        val decodedLegacyTrue = YuyuJson.decodeFromString<SessionSummary>(
            """
            {
              "id": "s-legacy-true",
              "agentId": "codex",
              "projectPath": "/work/app",
              "title": "Legacy cached interrupted",
              "status": "ready",
              "createdAt": 1764999900000,
              "updatedAt": 1764999940000,
              "interrupted": true
            }
            """.trimIndent(),
        )
        val decodedLegacyFalse = YuyuJson.decodeFromString<SessionSummary>(
            """
            {
              "id": "s-legacy-false",
              "agentId": "codex",
              "projectPath": "/work/app",
              "title": "Not interrupted",
              "status": "ready",
              "createdAt": 1764999900000,
              "updatedAt": 1764999940000,
              "interrupted": false
            }
            """.trimIndent(),
        )

        assertTrue(decodedObjectInterrupted.isInterrupted)
        assertTrue(decodedLegacyTrue.isInterrupted)
        assertFalse(decodedLegacyFalse.isInterrupted)

        val onlineState = HostUiState(
            id = onlineHost.id,
            name = "OnlineMac",
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(decodedObjectInterrupted, decodedLegacyTrue, decodedLegacyFalse),
            loaded = true,
        )
        val jobs = buildOverviewLiveJobs(
            scopedHosts = listOf(onlineHost to onlineState),
            routinesByHost = emptyMap(),
        )
        assertEquals(2, jobs.size)
        val objJob = jobs.first { it.id == "session:${onlineHost.id}/s-obj" }
        assertEquals(OverviewLiveJobState.Paused, objJob.state)
        assertTrue(objJob.canResume)
        val legacyJob = jobs.first { it.id == "session:${onlineHost.id}/s-legacy-true" }
        assertEquals(OverviewLiveJobState.Paused, legacyJob.state)
        assertTrue(legacyJob.canResume)
        assertFalse(jobs.any { it.id == "session:${onlineHost.id}/s-legacy-false" })

        val offlineState = HostUiState(
            id = offlineHost.id,
            name = "OfflineMac",
            linkVisual = HostLinkVisual.Offline,
            sessions = listOf(decodedObjectInterrupted),
            loaded = true,
        )
        val alerts = computeOverviewSystemAlerts(
            scopedHosts = listOf(offlineHost to offlineState),
            routinesByHost = emptyMap(),
            dismissedAlertIds = emptySet(),
            nowMs = BASE_NOW_MS,
            appUpdateReadyVersion = null,
        )
        assertTrue(alerts.any { it.action is OverviewAlertAction.ReconnectHosts })

        onlineHost.stop()
        offlineHost.stop()
    }

    @Test
    fun `buildRecentDeliveries24h includes only last-24h PRs, done tasks, and completed Bot deliveries`() {
        val host = testHost("Studio", 15)
        val recentPr = SessionPullRequest(
            url = "https://github.com/KettuAI/android/pull/294",
            owner = "KettuAI",
            repo = "android",
            number = 294,
            state = "open",
        )
        val s1 = session("s-1", updatedAt = (BASE_NOW_MS - 60_000L).toDouble(), prs = listOf(recentPr))
        val s2 = session("s-2", updatedAt = (BASE_NOW_MS - 120_000L).toDouble(), prs = listOf(recentPr))
        val sOld = session(
            "s-old",
            updatedAt = (BASE_NOW_MS - OVERVIEW_RECENTLY_ACTIVE_WINDOW_MS - 60_000L).toDouble(),
            prs = listOf(recentPr.copy(number = 100, url = "https://github.com/KettuAI/android/pull/100")),
        )
        val doneTask = TaskSummary(
            id = "t-done",
            projectPath = "/work/app",
            title = "Release checklist",
            workflowId = "wf-1",
            workflowName = "Release",
            status = TaskStatus.DONE,
            updatedAt = (BASE_NOW_MS - 90_000L).toDouble(),
        )
        val pendingBotDelivery = BotRequest(
            id = "bot-pending",
            botId = "bot-1",
            projectPath = "/work/app",
            status = BotRequestStatus.Delivered,
            delivery = BotDelivery(summary = "Still waiting in review", reportedAt = BASE_NOW_MS.toDouble()),
        )
        val completedBotDelivery = BotRequest(
            id = "bot-merged",
            botId = "bot-1",
            projectPath = "/work/app",
            status = BotRequestStatus.Delivered,
            delivery = BotDelivery(
                summary = "Merged PR #294",
                reportedAt = (BASE_NOW_MS - 30_000L).toDouble(),
                choice = BotDeliveryChoice.MERGE,
                cleanedAt = (BASE_NOW_MS - 20_000L).toDouble(),
                steps = listOf(BotDeliveryStep(kind = BotDeliveryStepKind.MERGE, state = BotDeliveryStepState.DONE)),
            ),
        )
        val state = HostUiState(
            id = host.id,
            name = "Studio",
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(s1, s2, sOld),
            tasks = listOf(doneTask),
            botRequests = listOf(pendingBotDelivery, completedBotDelivery),
            loaded = true,
        )

        val deliveries = buildRecentDeliveries24h(
            scopedHosts = listOf(host to state),
            nowMs = BASE_NOW_MS,
        )
        // Expected: 1 deduped recent PR + 1 done task + 1 completed Bot delivery (pending Bot delivery & old PR excluded).
        assertEquals(3, deliveries.size)
        assertEquals(1, deliveries.count { it.kind == OverviewDeliveryRow.Kind.PR })
        assertEquals(1, deliveries.count { it.kind == OverviewDeliveryRow.Kind.TASK })
        assertEquals(1, deliveries.count { it.kind == OverviewDeliveryRow.Kind.BOT })
        assertEquals(OverviewDeliveryRow.State.MERGED, deliveries.first { it.kind == OverviewDeliveryRow.Kind.BOT }.state)
        host.stop()
    }

    // ------------------------------------------------------------------------
    // 4. AgentInboxStore optimistic update + rollback + live events
    // ------------------------------------------------------------------------

    @Test
    fun `AgentInboxStore handles load, live events, optimistic answer rollback, and host removal`() = runBlocking {
        var failAnswer = false
        val channel = FixtureChannel()
            .handle("agentInbox.list") {
                buildJsonObject {
                    put(
                        "items",
                        buildJsonArray {
                            add(
                                buildJsonObject {
                                    put("id", "inb-1")
                                    put("sessionId", "s-1")
                                    put("kind", "hand_off")
                                    put("renderKind", "question")
                                    put("title", "Pick API shape")
                                    put("status", "open")
                                    put("unread", true)
                                    put("createdAt", 1000.0)
                                    put("updatedAt", 1000.0)
                                },
                            )
                        },
                    )
                }
            }
            .handle("agentInbox.answer") {
                if (failAnswer) throw HostRpcException("internal_error", "Host offline")
                buildJsonObject {
                    put(
                        "item",
                        buildJsonObject {
                            put("id", "inb-1")
                            put("sessionId", "s-1")
                            put("kind", "hand_off")
                            put("renderKind", "question")
                            put("title", "Pick API shape")
                            put("status", "done")
                            put("unread", false)
                            put("createdAt", 1000.0)
                            put("updatedAt", 2000.0)
                        },
                    )
                }
            }

        val host = testHost("Lab", 16, channel)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val store = AgentInboxStore(scope = scope, nowMs = { BASE_NOW_MS })

        store.load(host)
        assertEquals(1, store.state.value.hostItems(host.id).size)
        assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)

        // When answer RPC fails, optimistic DONE state rolls back to OPEN.
        failAnswer = true
        val failed = store.answer(host, "inb-1", AgentInboxAnswer.Response(text = "Use REST"))
        assertTrue(failed.isFailure)
        assertEquals(AgentInboxStatus.OPEN, store.state.value.itemFor(host.id, "inb-1")?.status)

        // When answer RPC succeeds, item settles in DONE.
        failAnswer = false
        val ok = store.answer(host, "inb-1", AgentInboxAnswer.Response(text = "Use REST"))
        assertTrue(ok.isSuccess)
        assertEquals(AgentInboxStatus.DONE, store.state.value.itemFor(host.id, "inb-1")?.status)

        // Live event insertion + host removal clears state cleanly.
        val liveItem = AgentInboxItem(
            id = "inb-2",
            sessionId = "s-2",
            kind = AgentInboxKind.REPORT,
            renderKind = AgentInboxRenderKind.REPORT,
            title = "Done",
            createdAt = 2000.0,
        )
        store.receive(host.id, AgentInboxChangedPayload(item = liveItem))
        assertEquals(2, store.state.value.hostItems(host.id).size)

        store.removeHost(host.id)
        assertEquals(0, store.state.value.hostItems(host.id).size)

        scope.cancel()
        host.stop()
    }

    // ------------------------------------------------------------------------
    // 5. What a batch may allow
    // ------------------------------------------------------------------------

    @Test
    fun `a batch leaves out a request for more access`() {
        val host = testHost("Studio", 15)
        val waiting = session("s-access", status = SessionStatus.AWAITING_PERMISSION)
        val state = HostUiState(
            id = host.id,
            name = host.knownHost.name,
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(waiting),
            loaded = true,
        )
        val read = permissionWaitingEntry("perm-1", host, state, waiting)
        assertTrue(isInboxEntryBatchEligible(read))

        val permission = PendingPermission(
            requestId = "perm-2",
            risk = PermissionRisk.SAFE,
            options = listOf(
                PendingPermission.Option(
                    id = "allow_permissions_turn",
                    name = "Allow for this turn",
                    kind = PermissionKind.ALLOW_ONCE,
                ),
            ),
        )
        val access = ToolEntry(id = "tool-perm-2", title = "More permissions", permission = permission)
        assertFalse(isInboxEntryBatchEligible(read.copy(request = ThreadRequest.Permission(access, permission))))
    }

    @Test
    fun `a command is whole where it may be allowed and marked where it is cut`() {
        val host = testHost("Studio", 16)
        val waiting = session("s-command", status = SessionStatus.AWAITING_PERMISSION)
        val state = HostUiState(
            id = host.id,
            name = host.knownHost.name,
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(waiting),
            loaded = true,
        )
        val read = permissionWaitingEntry("perm-1", host, state, waiting)
        fun asking(command: String): ToolEntry {
            val asked = read.request as ThreadRequest.Permission
            return asked.tool.copy(toolKind = ToolEntry.Kind.EXECUTE, rawInput = command)
        }
        fun row(tool: ToolEntry): OverviewReviewRowPresentation {
            val permission = PendingPermission(requestId = "perm-1", risk = PermissionRisk.SAFE)
            val entry = read.copy(request = ThreadRequest.Permission(tool, permission))
            val item = OverviewReviewItem.Blocking("perm-1", entry, host, state, BASE_NOW_MS, deferred = false)
            return buildReviewRowPresentation(item, emptyMap(), RequestStore.Snapshot(), emptyMap(), showHost = false)
        }

        val script = (1..99).joinToString("\n") { "printf 'line $it\\n'" } + "\nprintf 'the last line\\n'"
        val long = asking("\n$script\n")
        assertFalse(row(long).batchEligible)
        assertTrue(row(long).title.startsWith("printf 'line 1\\n' ↵"))
        assertTrue(row(long).title.endsWith("…"))
        assertEquals(row(long).title, row(long).wholeTitle)
        assertEquals(script, permissionDetail(long))

        val short = asking("npm test\n")
        assertTrue(row(short).batchEligible)
        assertEquals("npm test", row(short).title)
        assertEquals("npm test", row(short).wholeTitle)
        assertEquals("npm test", permissionDetail(short))
    }

    @Test
    fun `cross-host Bot dispatch from host A to host B counts once, scopes to target host, and keeps open and stop host IDs intact`() {
        val hostA = testHost("Mac", 21)
        val hostB = testHost("Linux", 22)
        val bot = BotView(id = "bot-a", name = "Deployer")
        val remoteDispatch = BotRequest(
            id = "req-remote",
            botId = bot.id,
            title = "Deploy on Linux",
            targetHostId = hostB.id,
            targetHostName = "Linux",
            sessionId = "s-remote",
            status = BotRequestStatus.Running,
            createdAt = BASE_NOW_MS.toDouble(),
            updatedAt = BASE_NOW_MS.toDouble(),
        )
        val remoteSession = session(
            id = "s-remote",
            status = SessionStatus.RUNNING,
        ).copy(origin = SessionOrigin.BOT_WORK)
        val stateA = HostUiState(
            id = hostA.id,
            name = "Mac",
            linkVisual = HostLinkVisual.Online,
            bots = listOf(bot),
            botRequests = listOf(remoteDispatch),
            loaded = true,
        )
        val stateB = HostUiState(
            id = hostB.id,
            name = "Linux",
            linkVisual = HostLinkVisual.Online,
            sessions = listOf(remoteSession),
            loaded = true,
        )
        val allHosts = listOf(hostA to stateA, hostB to stateB)

        // All computers view deduplicates the home-A request and target-B session into one running job on B.
        val allJobs = buildOverviewLiveJobs(
            scopedHosts = allHosts,
            routinesByHost = emptyMap(),
            allHosts = allHosts,
            hostFilter = null,
        )
        assertEquals(1, allJobs.size)
        assertEquals(1, runningLiveJobs(allJobs).size)
        assertEquals(hostB.id, allJobs[0].host.id)
        assertEquals(hostA.id, allJobs[0].botHost?.id)
        assertEquals("s-remote", allJobs[0].sessionId)
        assertTrue(allJobs[0].canStop)

        // Filtering by target host B shows the job; filtering by home host A excludes it.
        val onlyB = buildOverviewLiveJobs(
            scopedHosts = listOf(hostB to stateB),
            routinesByHost = emptyMap(),
            allHosts = allHosts,
            hostFilter = hostB.id,
        )
        assertEquals(1, onlyB.size)
        assertEquals(hostB.id, onlyB[0].host.id)
        assertEquals(hostA.id, onlyB[0].botHost?.id)

        val onlyA = buildOverviewLiveJobs(
            scopedHosts = listOf(hostA to stateA),
            routinesByHost = emptyMap(),
            allHosts = allHosts,
            hostFilter = hostA.id,
        )
        assertTrue(onlyA.isEmpty())

        // Waiting target session on host B downgrades the dispatch to NeedsYou (0 running).
        val waitingStateB = stateB.copy(
            sessions = listOf(remoteSession.copy(status = SessionStatus.AWAITING_PERMISSION)),
        )
        val waitingAll = listOf(hostA to stateA, hostB to waitingStateB)
        val waitingJobs = buildOverviewLiveJobs(
            scopedHosts = waitingAll,
            routinesByHost = emptyMap(),
            allHosts = waitingAll,
            hostFilter = null,
        )
        assertEquals(1, waitingJobs.size)
        assertEquals(OverviewLiveJobState.NeedsYou, waitingJobs[0].state)
        assertEquals(0, runningLiveJobs(waitingJobs).size)
        assertFalse(waitingJobs[0].canStop)
    }

    companion object {
        private const val BASE_NOW_MS = 1_765_000_000_000L
    }
}
