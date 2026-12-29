package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.resumeInterrupted
import com.anzhiyu.yuyucode.kit.client.resumeInterruptedIfSupported
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.OverviewFlowSummaryLayout.Mode
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class OverviewLogicTest {
    @Test
    fun taskSummaryDecodingCompatibility() {
        val modern = ModelJson.decodeFromString<TaskSummary>(
            """{
              "id":"task","projectPath":"/repo","title":"Build","workflowId":"wf","workflowName":"Multi-surface",
              "workflowShortName":"Multi","status":"running","sendBackLimit":4,
              "steps":[
                {"id":"rule","name":"Rules","displayName":"Define rules","mode":"review","state":"done","startedAt":1000},
                {"id":"web","name":"Web","state":"needs_you","startedAt":1500,"roundStartedAt":1800}
              ],
              "edges":[
                {"from":"rule","outcome":"Done","to":["web"],"taken":1},
                {"from":"web","outcome":"Changes needed","label":"Retry","to":["rule"],"back":true,"taken":1,"limit":4}
              ]
            }""",
        )
        assertEquals("Multi", modern.shownWorkflowName)
        assertEquals("Define rules", modern.steps.first().shownName)
        assertEquals("review", modern.steps.first().mode)
        assertEquals(1000.0, modern.steps.first().effectiveRoundStartedAt)
        assertEquals(1800.0, modern.steps.last().effectiveRoundStartedAt)
        assertEquals(4, modern.sendBackLimit)
        assertEquals(2, modern.edges?.size)
        val back = requireNotNull(modern.edges).last()
        assertTrue(back.isBack)
        assertEquals(1, back.takenCount)
        assertEquals("Retry", back.shownLabel)
        val legacy = ModelJson.decodeFromString<TaskSummary>(
            """{"id":"t","projectPath":"/repo","title":"Build","workflowId":"wf","workflowName":"Test",
                "steps":[{"id":"build","name":"Build","startedAt":1500}]}""",
        )
        assertNull(legacy.edges)
        assertNull(legacy.sendBackLimit)
        assertEquals("Test", legacy.shownWorkflowName)
        assertEquals("Build", legacy.steps.single().shownName)
        assertEquals(1500.0, legacy.steps.single().effectiveRoundStartedAt)
    }

    @Test
    fun sessionAutoArchivedDecoding() {
        val summary = ModelJson.decodeFromString<SessionSummary>(
            """{"id":"s","agentId":"codex","projectPath":"/repo","status":"ready","archivedAt":250,
                "autoArchived":{"at":250,"inboxItemId":"in-1"}}""",
        )
        assertEquals(250.0, summary.autoArchived?.at)
        assertEquals("in-1", summary.autoArchived?.inboxItemId)
    }

    private fun summary(ids: List<String>, edges: List<TaskSummaryEdge>?) = TaskSummary(
        id = "t", projectPath = "/repo", title = "Overview", workflowId = "wf", workflowName = "Build",
        steps = ids.map { TaskStepSummary(it, it, StepState.DONE) }, edges = edges,
    )

    private val parallel = summary(
        listOf("rule", "api", "web", "app", "load", "join", "review"),
        listOf(
            TaskSummaryEdge("rule", "Go", listOf("api", "web", "app")),
            TaskSummaryEdge("api", "Done", listOf("load")),
            TaskSummaryEdge("load", "Too slow", listOf("api"), back = true, limit = 3),
            TaskSummaryEdge("load", "Fast", listOf("join")),
            TaskSummaryEdge("web", "Done", listOf("join")),
            TaskSummaryEdge("app", "Done", listOf("join")),
            TaskSummaryEdge("join", "Pass", listOf("review")),
            TaskSummaryEdge("join", "Mismatch", listOf("rule"), back = true, limit = 3),
            TaskSummaryEdge("review", "Changes", listOf("join"), back = true, taken = 1),
        ),
    )

    private val skip = summary(
        listOf("look", "draw", "plan", "make", "check"),
        listOf(
            TaskSummaryEdge("look", "Design", listOf("draw")),
            TaskSummaryEdge("look", "Small change", listOf("make")),
            TaskSummaryEdge("draw", "Done", listOf("plan")),
            TaskSummaryEdge("plan", "Done", listOf("make")),
            TaskSummaryEdge("make", "Done", listOf("check")),
            TaskSummaryEdge("check", "Changes", listOf("make"), back = true),
        ),
    )

    private fun TaskSummary.toWorkflow() = Workflow(
        name = workflowName,
        steps = steps.map { step ->
            WorkflowStep(step.id, step.name, outcomes = edges.orEmpty().filter { it.from == step.id }.map {
                WorkflowOutcome(it.shownLabel, it.to, limit = it.limit)
            })
        },
    )

    @Test
    fun legacyFlowLayoutProducesNoEdges() {
        val flat = OverviewFlowSummaryLayout.of(summary(listOf("first", "second", "third"), null))
        assertFalse(flat.hasTopology)
        assertEquals(3, flat.nodes.size)
        assertEquals(listOf(0, 1, 2), flat.nodes.map { it.column })
        assertTrue(flat.edges.isEmpty())
    }

    @Test
    fun parallelForkAndSendBackLayout() {
        val task = summary(
            listOf("rule", "api", "web", "app", "join"),
            listOf(
                TaskSummaryEdge("rule", "Go", listOf("api", "web", "app")),
                TaskSummaryEdge("api", "Done", listOf("join")),
                TaskSummaryEdge("web", "Done", listOf("join")),
                TaskSummaryEdge("app", "Done", listOf("join")),
                TaskSummaryEdge("join", "Mismatch", listOf("rule"), back = true),
                TaskSummaryEdge("web", "Redo", listOf("rule"), back = true, taken = 1),
            ),
        )
        val compact = OverviewFlowSummaryLayout.of(task)
        val expanded = OverviewFlowSummaryLayout.of(task, Mode.EXPANDED)
        assertTrue(compact.hasTopology)
        assertEquals(5, compact.nodes.size)
        val branches = compact.nodes.filter { it.id in listOf("api", "web", "app") }
        assertEquals(setOf(1), branches.map { it.column }.toSet())
        assertEquals(3, branches.map { it.lane }.toSet().size)
        assertEquals(1, compact.edges.count { it.back })
        assertEquals(3, expanded.edges.count { it.join })
        assertEquals(setOf("Mismatch", "Redo 1/3"), expanded.edges.filter { it.back }.mapNotNull { it.label }.toSet())
    }

    @Test
    fun standardPhoneFitsThreeColumnsWithoutShrinkingLongFlowsToDots() {
        val task = summary(
            listOf("plan", "build", "review", "ship"),
            listOf(
                TaskSummaryEdge("plan", "Ready", listOf("build", "review")),
                TaskSummaryEdge("build", "Done", listOf("ship")),
                TaskSummaryEdge("review", "Done", listOf("ship")),
            ),
        )
        fun layout(width: Float) = OverviewFlowSummaryLayout.of(
            task, Mode.EXPANDED, expandedWidth = width, secondaryLabel = { "Claude Code · Running" },
        )
        assertTrue(layout(380f).width <= 380f)
        assertTrue(layout(260f).width > 260f)
        assertTrue(layout(260f).nodes.all { it.width >= 100f && !it.compactDot })
    }

    @Test
    fun branchContinuationKeepsParentLane() {
        val layout = OverviewFlowSummaryLayout.of(parallel, Mode.EXPANDED)
        val nodes = layout.nodes.associateBy { it.id }
        val load = nodes.getValue("load")
        assertEquals(nodes.getValue("api").y, load.y)
        assertTrue(load.y < nodes.getValue("web").y)
        val back = layout.edges.single { it.back && it.from == "load" }
        assertTrue(back.points[1].y < load.y)
    }

    @Test
    fun horizontalSkipBridgeRoutesAboveWithLabel() {
        val layout = OverviewFlowSummaryLayout.of(skip, Mode.EXPANDED)
        val arc = layout.edges.single { it.from == "look" && it.to == "make" }
        assertEquals("Small change", arc.label)
        assertTrue(arc.points[2].y < layout.nodes.single { it.id == "draw" }.y)
    }

    @Test
    fun horizontalBoxesGrowForLocalizedRoundLabels() {
        val task = parallel.copy(steps = parallel.steps.map {
            it.copy(name = if (it.id == "load") "Load test" else "Backend", rounds = 2)
        })
        val round = "Round 2"
        val compact = OverviewFlowSummaryLayout.of(task, roundLabel = { round })
        val legacy = OverviewFlowSummaryLayout.of(task.copy(edges = null), roundLabel = { round })
        val expanded = OverviewFlowSummaryLayout.of(task, Mode.EXPANDED, roundLabel = { round })
        fun minimum(name: String) = 16 + 15 + OverviewFlowSummaryLayout.estimatedTextWidth(name, 12f) +
            5 + OverviewFlowSummaryLayout.estimatedTextWidth(round, 10.5f)
        assertTrue(compact.nodes.single { it.id == "load" }.width >= minimum("Load test"))
        assertTrue(legacy.nodes.single { it.id == "api" }.width >= minimum("Backend"))
        assertTrue(expanded.nodes.single { it.id == "load" }.width > 125f)
        assertFalse(legacy.hasTopology)
        assertTrue(legacy.edges.isEmpty())
    }

    @Test
    fun adaptiveMetricsUseWiderColumnsOnTablet() {
        val tablet = TaskFlowLayout.Metrics.adaptive(584f, parallel.toWorkflow())
        val phone = TaskFlowLayout.Metrics.adaptive(337f, parallel.toWorkflow())
        assertTrue(tablet.narrow >= 135)
        assertTrue(tablet.narrow > phone.narrow)
        assertEquals(TaskFlowLayout.Metrics.compact.narrow, phone.narrow)
    }

    @Test
    fun verticalFlowchartKeepsParallelBranchColumnAndAvoidsBoxes() {
        for (metrics in listOf(TaskFlowLayout.Metrics.standard, TaskFlowLayout.Metrics.compact)) {
            val layout = TaskFlowLayout.of(parallel.toWorkflow(), metrics)
            val nodes = layout.nodes.associateBy { it.id }
            val api = nodes.getValue("api")
            val web = nodes.getValue("web")
            val app = nodes.getValue("app")
            val load = nodes.getValue("load")
            val join = nodes.getValue("join")
            assertEquals(api.x, load.x)
            assertEquals(api.width, load.width)
            assertTrue(load.x + load.width < web.x)
            assertEquals(api.row + 1, load.row)
            assertEquals(load.row + 1, join.row)
            val incoming = layout.edges.filter { !it.back && it.to == join.id }
            assertEquals(3, incoming.size)
            for (edge in incoming) {
                for ((a, b) in edge.points.zipWithNext()) {
                    for (node in nodes.values.filter { it.id != edge.from && it.id != edge.to }) {
                        val overlapX = maxOf(a.x, b.x) > node.x + 1 && minOf(a.x, b.x) < node.x + node.width - 1
                        val overlapY = maxOf(a.y, b.y) > node.y + 1 && minOf(a.y, b.y) < node.y + node.height - 1
                        assertFalse(overlapX && overlapY, "${edge.from} crossed ${node.id}")
                    }
                }
            }
            assertTrue(incoming.single { it.from == "web" }.points.all { it.x >= web.x })
            assertTrue(incoming.single { it.from == "app" }.points.all { it.x >= join.x && it.x <= app.x + app.width })
        }
    }

    @Test
    fun verticalFlowLabelsClearLinesBoxesAndCanvasEdges() {
        for (workflow in listOf(parallel.toWorkflow(), skip.toWorkflow())) {
            val metrics = TaskFlowLayout.Metrics.adaptive(353f, workflow)
            val layout = TaskFlowLayout.of(workflow, metrics, 38f)
            val labels = layout.edges.filter { it.back || it.outcomes == listOf("Small change") }
            for (edge in labels) {
                val frame = edge.labelFrame
                assertTrue(frame.minX >= metrics.pad - 0.5f)
                assertTrue(frame.maxX <= layout.width - metrics.pad + 0.5f)
                if (edge.outcomes.first() in listOf("Too slow", "Small change")) {
                    assertTrue(frame.maxX <= edge.label.x - 6)
                    assertTrue(layout.nodes.all { frame.maxX <= it.x - 6 })
                } else {
                    assertTrue(frame.minX >= edge.label.x + 6)
                }
                assertFalse(layout.nodes.any { it.rect.intersects(frame) })
            }
        }
    }

    @Test
    fun awayTrackerLifecycle() {
        val tracker = OverviewAwayTracker()
        fun key() = tracker.activeBatchKey(listOf("w1"), listOf("m1"))
        tracker.didLeaveForeground(0)
        tracker.didBecomeActive(899_999)
        assertNull(key())
        tracker.didLeaveForeground(1_000_000)
        tracker.didLeaveForeground(1_500_000)
        tracker.didBecomeActive(2_200_000)
        assertEquals(1_200_000L, tracker.awayDurationMs)
        tracker.dismiss(requireNotNull(key()))
        assertNull(key())
        tracker.didLeaveForeground(3_000_000)
        tracker.didBecomeActive(3_900_000)
        assertNull(key())
        assertTrue(tracker.shouldShow(listOf("w1", "w2"), listOf("m1")))
    }

    @Test
    fun waitingCountsDeduplicateAcrossSources() {
        val session = OverviewWaitingKey("mac", AgentInboxSenderKind.SESSION, "s")
        val task = OverviewWaitingKey("mac", AgentInboxSenderKind.TASK, "t")
        val routine = OverviewWaitingKey("mac", AgentInboxSenderKind.ROUTINE, "r")
        val other = routine.copy(hostId = "box")
        val handOffs = listOf(
            OverviewWaitingKey.fromInboxSender("mac", AgentInboxSender(AgentInboxSenderKind.SESSION, "step"), taskId = "t"),
            OverviewWaitingKey.fromInboxSender("mac", AgentInboxSender(AgentInboxSenderKind.ROUTINE, "r")),
            OverviewWaitingKey.fromInboxSender("box", AgentInboxSender(AgentInboxSenderKind.ROUTINE, "r")),
        )
        assertEquals(
            listOf(session, task, routine, other),
            OverviewWaitingDeduplicator.uniqueKeys(listOf(session, session, task, routine), handOffs),
        )
    }

    @Test
    fun documentExcerptExtractsOpeningParagraph() {
        val excerpt = OverviewDocumentExcerpt.extract(
            """
            # Web checkout

            Select up to **two coupons** directly on the checkout page.

            - Entry point: row above the order total
            - Incompatible coupons dim automatically

            ## Edge cases

            Refunds split proportionally.
            """.trimIndent(),
            "Web checkout",
        )
        assertFalse("# Web checkout" in excerpt)
        assertTrue("Select up to two coupons directly" in excerpt)
        assertTrue("Entry point" in excerpt)
        assertFalse("Refunds split" in excerpt)
    }

    @Test
    fun resumeInterruptedCallsHostMethod() = runTest {
        val method = "sessions.resumeInterrupted"
        val channel = FixtureChannel().respondJson(method, """{"resumed":true}""")
        val client = HostClient(channel)
        assertTrue(client.resumeInterrupted("s-cut-1"))
        assertEquals(method, channel.recorded.single().method)
        assertEquals(JsonPrimitive("s-cut-1"), channel.lastRequest!!.params["sessionId"])
        channel.respondJson(method, """{"resumed":false}""")
        assertEquals(false, client.resumeInterruptedIfSupported("s-cut-1"))
        channel.fail(method, "unknown_method")
        assertNull(client.resumeInterruptedIfSupported("s-cut-1"))
        assertFalse(client.resumeInterrupted("s-cut-1"))
        channel.fail(method, "offline")
        val failure = runCatching { client.resumeInterruptedIfSupported("s-cut-1") }.exceptionOrNull()
        assertEquals("offline", (failure as? HostRpcException)?.code)
        assertEquals(5, channel.recorded.size)
    }

    @Test
    fun deferredAnswerFlushesOnceOnBackground() = runTest {
        val coordinator = DeferredWorkflowAnswerCoordinator(this)
        var sends = 0
        var successes = 0
        assertTrue(coordinator.schedule("h/t/r", send = { sends++ }, onSuccess = { successes++ }))
        assertTrue(coordinator.isPending("h/t/r"))
        assertEquals(0, sends)
        coordinator.didEnterBackground()
        coordinator.didEnterBackground()
        assertFalse(coordinator.undo("h/t/r"))
        assertFalse(coordinator.schedule("h/t/r", send = { sends++ }))
        coordinator.flushAll()
        assertEquals(1, sends)
        assertEquals(1, successes)
        assertFalse(coordinator.isPending("h/t/r"))
        delay(6_000)
        assertEquals(1, sends)
    }

    @Test
    fun deferredAnswerUndoPreventsSend() = runTest {
        val coordinator = DeferredWorkflowAnswerCoordinator(this)
        var sends = 0
        var undoCount = 0
        coordinator.schedule("h/t/r", send = { sends++ }, onUndo = { undoCount++ })
        assertTrue(coordinator.undo("h/t/r"))
        assertFalse(coordinator.undo("h/t/r"))
        delay(6_000)
        assertEquals(1, undoCount)
        assertEquals(0, sends)
        assertFalse(coordinator.isPending("h/t/r"))
    }

    @Test
    fun deferredAnswerBackgroundFailureSurfacesOnForeground() = runTest {
        val coordinator = DeferredWorkflowAnswerCoordinator(this)
        var restored = false
        val failures = mutableListOf<String>()
        coordinator.schedule(
            "h/t/r",
            send = { error("Connection lost") },
            onFailure = { failures.add(it.message.orEmpty()) },
            onUndo = { restored = true },
        )
        coordinator.didEnterBackground()
        coordinator.flushAll()
        assertTrue(restored)
        assertFalse(coordinator.isPending("h/t/r"))
        assertTrue(failures.isEmpty())
        coordinator.didBecomeActive()
        coordinator.didBecomeActive()
        assertEquals(listOf("Connection lost"), failures)
    }
}
