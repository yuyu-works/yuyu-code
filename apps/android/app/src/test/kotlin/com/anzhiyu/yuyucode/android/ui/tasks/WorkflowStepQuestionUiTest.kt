package com.anzhiyu.yuyucode.android.ui.tasks

import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.workflow.stepRows
import com.anzhiyu.yuyucode.android.ui.workflow.stepSession
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.TaskQuestionSessionLookup
import com.anzhiyu.yuyucode.android.app.isUnpairedTaskQuestionReply
import com.anzhiyu.yuyucode.android.app.resolveStepSessionRoute
import com.anzhiyu.yuyucode.android.app.resolveTaskQuestionSession
import com.anzhiyu.yuyucode.android.app.resolveTaskQuestionSessionTarget
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeNeedsYouAggregator
import com.anzhiyu.yuyucode.android.ui.home.HomeNeedsYouHostData
import com.anzhiyu.yuyucode.android.ui.requests.taskNeedSummaryLine
import com.anzhiyu.yuyucode.android.ui.session.parseStepCheckCardModel
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import com.anzhiyu.yuyucode.kit.model.Pace
import com.anzhiyu.yuyucode.kit.model.RoundState
import com.anzhiyu.yuyucode.kit.model.RoundView
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskStepSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowStep

class WorkflowStepQuestionUiTest {
    private val initialLocale = YuyuStrings.currentLocale

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = initialLocale
    }

    private fun sampleTaskSummary(
        question: String? = "Should we keep the existing bottom bar height?",
        stepHostId: String? = null,
        sessionId: String? = "sess-step-1",
    ): TaskSummary = TaskSummary(
        id = "task-q1",
        projectPath = "/work/app",
        title = "Refine compact bottom bar layout",
        workflowId = "wf-ui",
        workflowName = "Design & Implement",
        status = TaskStatus.RUNNING,
        steps = listOf(
            TaskStepSummary(
                id = "design",
                name = "Design Review",
                state = StepState.NEEDS_YOU,
                question = question,
                rounds = 1,
                agentId = "claude-code",
                sessionId = sessionId,
                hostId = stepHostId,
                startedAt = 1_000.0,
            ),
        ),
        at = 1,
        needsYou = true,
        needKinds = if (question != null) listOf("question") else listOf("asking"),
        createdAt = 1_000.0,
        updatedAt = 2_000.0,
    )

    private fun sampleTaskView(
        question: String? = "Should we keep the existing bottom bar height?",
        stepHostId: String? = null,
        sessionId: String = "sess-step-1",
    ): TaskView {
        val summary = sampleTaskSummary(question = question, stepHostId = stepHostId, sessionId = sessionId)
        return TaskView(
            summary = summary,
            text = "Refine compact bottom bar layout",
            pace = Pace.BALANCED,
            workflow = Workflow(
                name = "Design & Implement",
                steps = listOf(WorkflowStep(id = "design", name = "Design Review")),
            ),
            workflowHash = "hash-1",
            rounds = listOf(
                RoundView(
                    id = "r1",
                    stepId = "design",
                    n = 1,
                    state = RoundState.WORKING,
                    sessionId = sessionId,
                    asking = true,
                    awaitingUser = question != null,
                    question = question,
                    startedAt = 1_000.0,
                ),
            ),
            needs = listOf(
                TaskNeed.Asking(
                    stepId = "design",
                    roundId = "r1",
                    sessionId = sessionId,
                    hostId = stepHostId,
                    question = question,
                ),
            ),
        )
    }

    @Test
    fun `HomeNeedsYou lists task waiting on step question with preview and opens step session`() {
        val task = sampleTaskSummary(
            question = "Should we keep the existing bottom bar height,\nor collapse labels above 1.5x?",
        )

        val items = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-local",
                    hostName = "Studio Mac",
                    tasks = listOf(task),
                ),
            ),
        )

        assertEquals(1, items.size)
        val item = items.single()
        assertEquals("Refine compact bottom bar layout", item.title)
        assertEquals(
            "Should we keep the existing bottom bar height, or collapse labels above 1.5x?",
            item.summary,
        )
        assertEquals(
            AppRoute.Session(SessionRef("host-local", "sess-step-1")),
            item.destination,
        )
    }

    @Test
    fun `workflow page uses the current round computer before the step computer`() {
        val view = sampleTaskView(stepHostId = "step-host")
        val state = HostUiState(id = "local", name = "Local")
        fun target(run: TaskView) = run.summary.stepRows(run, state, away = false, changed = false).single()
        assertEquals("step-host", target(view).hostId)
        val elsewhere = view.copy(rounds = listOf(view.rounds.single().copy(hostId = "round-host", sessionId = "other")))
        val row = target(elsewhere)
        assertEquals("round-host", row.hostId)
        assertEquals("other", elsewhere.stepSession(row.id))
    }

    @Test
    fun `resolveTaskQuestionSessionTarget routes paired remote step host and falls back when absent or unpaired`() {
        val localTask = sampleTaskSummary(question = "Pick option A or B?")
        val localView = sampleTaskView(question = "Pick option A or B?")
        assertEquals(
            SessionRef("host-a", "sess-step-1"),
            resolveTaskQuestionSessionTarget("host-a", localTask, localView, setOf("host-a")),
        )

        val remoteTask = sampleTaskSummary(question = "Pick option A or B?", stepHostId = "host-b")
        val remoteView = sampleTaskView(question = "Pick option A or B?", stepHostId = "host-b")
        assertEquals(
            SessionRef("host-b", "sess-step-1"),
            resolveTaskQuestionSessionTarget("host-a", remoteTask, remoteView, setOf("host-a", "host-b")),
        )
        assertNull(
            resolveTaskQuestionSessionTarget("host-a", remoteTask, remoteView, setOf("host-a")),
        )

        val legacyTask = sampleTaskSummary(question = null)
        val legacyView = sampleTaskView(question = null)
        assertNull(resolveTaskQuestionSessionTarget("host-a", legacyTask, legacyView, setOf("host-a")))

        // HomeNeedsYou falls back to Task route when question is absent (pre-0.1.103 / permission prompt)
        val legacyItems = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-a",
                    hostName = "Studio Mac",
                    tasks = listOf(legacyTask),
                ),
            ),
        )
        assertEquals(AppRoute.Task(TaskRef("host-a", "task-q1")), legacyItems.single().destination)
    }

    @Test
    fun `resolveTaskQuestionSession distinguishes unpaired remote host from absent question`() {
        val remoteTask = sampleTaskSummary(question = "Pick option A or B?", stepHostId = "host-b")
        val remoteView = sampleTaskView(question = "Pick option A or B?", stepHostId = "host-b")
        val legacyTask = sampleTaskSummary(question = null, stepHostId = "host-b")
        val legacyView = sampleTaskView(question = null, stepHostId = "host-b")

        assertEquals(
            TaskQuestionSessionLookup.Ready(SessionRef("host-b", "sess-step-1")),
            resolveTaskQuestionSession("host-a", remoteTask, remoteView, setOf("host-a", "host-b")),
        )
        assertEquals(
            TaskQuestionSessionLookup.UnpairedHost("host-b", "sess-step-1"),
            resolveTaskQuestionSession("host-a", remoteTask, remoteView, setOf("host-a")),
        )
        assertEquals(
            TaskQuestionSessionLookup.UnpairedHost("host-b", "sess-step-1"),
            resolveTaskQuestionSession("host-a", remoteTask, view = null, knownHostIds = setOf("host-a")),
        )
        assertEquals(
            TaskQuestionSessionLookup.None,
            resolveTaskQuestionSession("host-a", legacyTask, legacyView, setOf("host-a")),
        )
        assertEquals(
            TaskQuestionSessionLookup.None,
            resolveTaskQuestionSession("host-a", legacyTask, view = null, knownHostIds = setOf("host-a")),
        )

        val hostA = HostModel(
            knownHost = KnownHost(name = "Home", publicKey = ByteArray(32) { 0x11 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val stateA = HostUiState(id = hostA.id, name = "Home")
            val stateB = HostUiState(id = "host-b", name = "Worker")
            val needAsking = NeedItem(
                host = hostA,
                hostState = stateA,
                node = null,
                kind = NeedItem.Kind.Task(remoteTask),
                parentTitle = null,
                askedAt = 1.0,
            )
            assertTrue(needAsking.isUnpairedTaskQuestionReply(mapOf(hostA.id to stateA), remoteView))
            assertFalse(needAsking.isUnpairedTaskQuestionReply(mapOf(hostA.id to stateA, "host-b" to stateB), remoteView))

            val needLegacy = needAsking.copy(kind = NeedItem.Kind.Task(legacyTask))
            assertFalse(needLegacy.isUnpairedTaskQuestionReply(mapOf(hostA.id to stateA), legacyView))
        } finally {
            hostA.stop()
        }
    }

    @Test
    fun `resolveStepSessionRoute returns null only for unpaired remote step hosts`() {
        assertEquals(
            AppRoute.Session(SessionRef("host-a", "s-1")),
            resolveStepSessionRoute("host-a", null, "s-1") { false },
        )
        assertEquals(
            AppRoute.Session(SessionRef("host-a", "s-1")),
            resolveStepSessionRoute("host-a", "host-a", "s-1") { false },
        )
        assertEquals(
            AppRoute.Session(SessionRef("host-b", "s-1")),
            resolveStepSessionRoute("host-a", "host-b", "s-1") { it == "host-b" },
        )
        assertNull(resolveStepSessionRoute("host-a", "host-b", "s-1") { false })
    }

    @Test
    fun `taskNeedTitle and taskNeedSummaryLine match desktop EN and ZH copy when question present and preserve legacy when absent`() {
        val viewWithQuestion = sampleTaskView(question = "Line one\nLine two")
        val needWithQuestion = viewWithQuestion.needs.single()
        val viewLegacy = sampleTaskView(question = null)
        val needLegacy = viewLegacy.needs.single()
        val agents = listOf(AgentStatus(id = "claude-code", name = "Claude Code", state = "ready"))

        YuyuStrings.currentLocale = "en"
        assertEquals(
            "Waiting for you · Design Review",
            taskNeedTitle(needWithQuestion, viewWithQuestion, agents, "en"),
        )
        assertEquals(
            "Open session to reply",
            YuyuStrings.t("Open session to reply"),
        )
        assertEquals(
            "Line one Line two",
            taskNeedSummaryLine(needWithQuestion, viewWithQuestion, viewWithQuestion.summary, connected = true),
        )
        assertEquals(
            "the agent in Design Review is asking you",
            taskNeedTitle(needLegacy, viewLegacy, agents, "en"),
        )
        assertEquals(
            "Reading what it waits for…",
            taskNeedSummaryLine(null, viewLegacy, viewLegacy.summary, connected = true),
        )
        assertEquals(
            "Waiting for you",
            taskNeedSummaryLine(null, viewLegacy, viewLegacy.summary, connected = false),
        )

        YuyuStrings.currentLocale = "zh-Hans"
        assertEquals(
            "等你回复 · Design Review",
            taskNeedTitle(needWithQuestion, viewWithQuestion, agents, "zh-Hans"),
        )
        assertEquals(
            "打开会话回复",
            YuyuStrings.t("Open session to reply"),
        )
    }

    @Test
    fun `parseStepCheckCardModel renders report_step waiting_for_user and next kind user in EN and ZH`() {
        val question = "Should we keep the existing height?"
        val askingTool = ToolEntry(
            id = "tool-1",
            title = "mcp__kettu__report_step",
            status = ToolEntry.Status.COMPLETED,
            rawInput = """{"waiting_for_user":"$question"}""",
            structured = buildJsonObject {
                put("accepted", true)
                put(
                    "checks",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("check", "step_open")
                                put("ok", true)
                            },
                        )
                    },
                )
                put(
                    "next",
                    buildJsonObject {
                        put("kind", "user")
                    },
                )
            },
        )

        YuyuStrings.currentLocale = "en"
        val enModel = parseStepCheckCardModel(askingTool)
        assertEquals("Waiting for you", enModel.headerTitle)
        assertEquals(question, enModel.waitingForUserQuestion)
        assertFalse(enModel.showStatusTag)
        assertEquals("Reply here and the step goes on.", enModel.nextLineText)
        assertTrue(enModel.checkLines.isEmpty())

        YuyuStrings.currentLocale = "zh-Hans"
        val zhModel = parseStepCheckCardModel(askingTool)
        assertEquals("等你回复", zhModel.headerTitle)
        assertEquals("在这里回复后，这一步会接着做。", zhModel.nextLineText)
        assertFalse(zhModel.showStatusTag)

        // Regular report_step with outcome remains unchanged.
        YuyuStrings.currentLocale = "en"
        val normalTool = ToolEntry(
            id = "tool-2",
            title = "mcp__kettu__report_step",
            status = ToolEntry.Status.COMPLETED,
            rawInput = """{"outcome":"Done"}""",
            structured = buildJsonObject {
                put("accepted", true)
                put(
                    "next",
                    buildJsonObject {
                        put("kind", "review")
                    },
                )
            },
        )
        val normalModel = parseStepCheckCardModel(normalTool)
        assertEquals("Report step · Done", normalModel.headerTitle)
        assertNull(normalModel.waitingForUserQuestion)
        assertTrue(normalModel.showStatusTag)
        assertNull(normalModel.nextLineText)
    }

    @Test
    fun `HomeChild waits reflects step question on latest round only`() {
        val step = TaskStepSummary(
            id = "design",
            name = "Design Review",
            state = StepState.RUNNING,
            question = "Which variant?",
            rounds = 2,
            sessionId = "sess-2",
        )
        assertTrue(HomeChild(step = step, isLatestRound = true).waits)
        assertFalse(HomeChild(step = step, isLatestRound = false).waits)
    }
}
