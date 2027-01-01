package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.WorkflowContinueOutcome
import com.anzhiyu.yuyucode.kit.client.WorkflowStepActionTimeoutException
import com.anzhiyu.yuyucode.kit.client.WorkflowStepActions
import com.anzhiyu.yuyucode.kit.client.cancelTask
import com.anzhiyu.yuyucode.kit.client.continueInterruptedWorkflow
import com.anzhiyu.yuyucode.kit.client.dismissInterrupted
import com.anzhiyu.yuyucode.kit.client.allowSendBack
import com.anzhiyu.yuyucode.kit.client.extendCircuitBreaker
import com.anzhiyu.yuyucode.kit.client.hostDetails
import com.anzhiyu.yuyucode.kit.client.reopenRound
import com.anzhiyu.yuyucode.kit.client.retriggerStep
import com.anzhiyu.yuyucode.kit.client.retryStep
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.client.taskSessions
import com.anzhiyu.yuyucode.kit.client.tasks
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str

class WorkflowTaskRecoveryTest {
    private fun sampleWorkflow(): Workflow = Workflow(
        name = "Parallel Flow",
        steps = listOf(
            WorkflowStep(id = "design", name = "Design"),
            WorkflowStep(id = "backend", name = "Backend API"),
            WorkflowStep(id = "mobile", name = "Mobile UI"),
        ),
    )

    private fun sampleSummary(
        status: TaskStatus = TaskStatus.RUNNING,
        error: Boolean = false,
        needsYou: Boolean = false,
        archivedAt: Double? = null,
        fromSessionId: String? = "sess-origin",
        steps: List<TaskStepSummary> = listOf(
            TaskStepSummary(
                id = "design",
                name = "Design",
                state = StepState.DONE,
                rounds = 1,
                agentId = "claude-code",
                sessionId = "sess-design",
                startedAt = 1_000.0,
                endedAt = 2_000.0,
            ),
            TaskStepSummary(
                id = "backend",
                name = "Backend API",
                state = StepState.ERROR,
                rounds = 2,
                agentId = "codex",
                sessionId = "sess-backend-r2",
                roundSessions = listOf(
                    StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-backend-r1", agentId = "codex"),
                    StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-backend-r2", agentId = "codex"),
                ),
                startedAt = 2_100.0,
            ),
        ),
    ): TaskSummary = TaskSummary(
        id = "task-1",
        projectPath = "/work/app",
        title = "Ship feature",
        workflowId = "wf-1",
        workflowName = "Parallel Flow",
        status = status,
        steps = steps,
        needsYou = needsYou,
        error = error,
        archivedAt = archivedAt,
        createdAt = 1_000.0,
        updatedAt = 3_000.0,
        from = fromSessionId?.let { TaskFrom(it) },
    )

    private fun sampleView(
        summary: TaskSummary,
        rounds: List<RoundView> = emptyList(),
        needs: List<TaskNeed> = emptyList(),
        waiting: List<WaitingView> = emptyList(),
    ): TaskView = TaskView(
        summary = summary,
        text = "Implement workflow recovery",
        pace = Pace.BALANCED,
        workflow = sampleWorkflow(),
        workflowHash = "hash-1",
        rounds = rounds,
        waiting = waiting,
        needs = needs,
        from = summary.from,
    )

    @Test
    fun sendBackIgnoresUnrelatedNotesButRechecksTheWaitingRound() {
        val need = TaskNeed.Stuck("backend", "r2", StuckReason.SEND_BACK_LIMIT)
        val round = RoundView("r2", "backend", 2)
        val shown = sampleView(sampleSummary(), listOf(round), listOf(need))
        val noted = shown.copy(
            summary = shown.summary.copy(updatedAt = 4_000.0),
            notes = listOf(TaskNote(4_000.0, "FYI")),
        )
        assertEquals(SendBackCheck.READY, shown.checkSendBack(need, noted))
        for (edited in listOf(round.copy(generatedTitle = "New title"), round.copy(note = "FYI"))) {
            assertEquals(SendBackCheck.READY, shown.checkSendBack(need, shown.copy(rounds = listOf(edited))))
        }
        for (moved in listOf(
            noted.copy(needs = emptyList()),
            noted.copy(needs = listOf(need.copy(roundId = "r3"))),
            noted.copy(summary = noted.summary.copy(status = TaskStatus.DONE)),
        )) {
            assertEquals(SendBackCheck.MOVED, shown.checkSendBack(need, moved))
        }
        for (changed in listOf(
            noted.copy(summary = noted.summary.copy(id = "another")),
            noted.copy(workflowHash = "hash-2"),
            noted.copy(workflow = shown.workflow.copy(name = "Other")),
            noted.copy(needs = listOf(need, need)),
            noted.copy(needs = listOf(need.copy(reason = StuckReason.NO_REPORT))),
            noted.copy(rounds = emptyList()),
            noted.copy(rounds = listOf(round.copy(stepId = "other"))),
        )) {
            assertEquals(SendBackCheck.CHANGED, shown.checkSendBack(need, changed))
        }
    }

    @Test
    fun `buildWorkflowStepRows preserves distinct historical round sessions and single-session steps`() {
        val task = sampleSummary(
            steps = listOf(
                TaskStepSummary(
                    id = "design",
                    name = "Design",
                    state = StepState.DONE,
                    rounds = 1,
                    agentId = "claude-code",
                    sessionId = "sess-design",
                    startedAt = 1_000.0,
                ),
                TaskStepSummary(
                    id = "backend",
                    name = "Backend API",
                    state = StepState.ERROR,
                    rounds = 2,
                    agentId = "codex",
                    sessionId = "sess-backend-r2",
                    roundSessions = listOf(
                        StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-backend-r1", agentId = "codex"),
                        StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-backend-r2", agentId = "codex"),
                    ),
                    startedAt = 2_000.0,
                ),
                TaskStepSummary(
                    id = "approval",
                    name = "Person gate",
                    state = StepState.NEEDS_YOU,
                    rounds = 1,
                    agentId = null,
                    sessionId = null,
                    startedAt = 2_500.0,
                ),
                TaskStepSummary(
                    id = "unstarted",
                    name = "Deploy",
                    state = StepState.NOT_REACHED,
                    rounds = 0,
                ),
            ),
        )

        val rows = buildWorkflowStepRows(task)
        assertEquals(4, rows.size)
        assertEquals("sess-design", rows[0].sessionId)
        assertNull(rows[0].roundNumber)
        assertTrue(rows[0].isLatestRound)

        assertEquals("sess-backend-r1", rows[1].sessionId)
        assertEquals(1, rows[1].roundNumber)
        assertFalse(rows[1].isLatestRound)

        assertEquals("sess-backend-r2", rows[2].sessionId)
        assertEquals(2, rows[2].roundNumber)
        assertTrue(rows[2].isLatestRound)

        assertEquals("task-1/approval", rows[3].id)
        assertNull(rows[3].sessionId)
        assertTrue(rows[3].isLatestRound)

        assertEquals(
            listOf("sess-design", "sess-backend-r1", "sess-backend-r2"),
            allTaskStepSessionIds(task),
        )
    }

    @Test
    fun `stuck running task identifies stopped step, session, and uses tasks retry`() {
        val summary = sampleSummary(status = TaskStatus.RUNNING, error = true, needsYou = true)
        val view = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STUCK, sessionId = "sess-backend-r2"),
            ),
            needs = listOf(
                TaskNeed.Stuck(stepId = "backend", roundId = "r2", reason = StuckReason.NO_REPORT, detail = "Exited early"),
            ),
        )

        val result = resolveWorkflowTaskInterruption(summary, view, hostVersion = "0.1.40")
        assertNotNull(result)
        assertEquals(WorkflowInterruptionKind.STUCK, result!!.kind)
        assertEquals("backend", result.stepId)
        assertEquals("Backend API", result.stepName)
        assertEquals("sess-backend-r2", result.stepSessionId)
        assertEquals(WorkflowContinueAction.RETRY_STEP, result.continueAction)
    }

    @Test
    fun `manual restart of a cancelled task gates continue on tasks retriggerStep host version and runtime support`() {
        val summary = sampleSummary(status = TaskStatus.CANCELLED)
        val view = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(id = "r1", stepId = "design", n = 1, state = RoundState.DONE, sessionId = "sess-design", startedAt = 1_000.0),
                RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STOPPED, sessionId = "sess-backend-r2", startedAt = 2_100.0),
            ),
        )

        // Older computer (< 0.1.0): shows stopped step + session, hides Continue.
        val oldHost = resolveWorkflowTaskInterruption(summary, view, allowStopped = true, hostVersion = "0.0.99")
        assertNotNull(oldHost)
        assertEquals(WorkflowInterruptionKind.CANCELLED, oldHost!!.kind)
        assertEquals("Backend API", oldHost.stepName)
        assertEquals("sess-backend-r2", oldHost.stepSessionId)
        assertNull(oldHost.continueAction)

        // Unknown host version: conservatively hides Continue.
        val unknownHost = resolveWorkflowTaskInterruption(summary, view, allowStopped = true, hostVersion = null)
        assertNull(unknownHost?.continueAction)

        // Supported host (>= 0.1.0, e.g. 0.1.104): offers Continue via tasks.retriggerStep.
        val supportedHost = resolveWorkflowTaskInterruption(summary, view, allowStopped = true, hostVersion = "0.1.104")
        assertEquals(WorkflowContinueAction.RETRIGGER_STEP, supportedHost?.continueAction)

        // A development placeholder cannot establish support.
        val devHost = resolveWorkflowTaskInterruption(summary, view, allowStopped = true, hostVersion = "0.0.0")
        assertNull(devHost?.continueAction)
        assertFalse(WorkflowHostCapabilities.supportsRetriggerRequestId("0.2.13"))
        assertTrue(WorkflowHostCapabilities.supportsRetriggerRequestId("0.2.14"))
        assertFalse(WorkflowHostCapabilities.supportsRetriggerRequestId("0.2.14-beta"))

        // Runtime unknown_method rejection hides Continue immediately.
        val rejected = resolveWorkflowTaskInterruption(
            summary,
            view,
            hostVersion = "0.1.104",
            allowStopped = true,
            unsupportedMethods = setOf(WorkflowHostCapabilities.METHOD_RETRIGGER_STEP),
        )
        assertNull(rejected?.continueAction)
    }

    @Test
    fun `cancelled workflow has no active needs or automatic recovery`() {
        val summary = sampleSummary(status = TaskStatus.CANCELLED)
        val view = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(id = "r1", stepId = "design", n = 1, state = RoundState.DONE, sessionId = "sess-design", startedAt = 1_000.0),
                RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STOPPED, sessionId = "sess-backend-r2", startedAt = 2_100.0),
            ),
        )

        // Only explicit recovery surfaces opt in to stopped tasks.
        assertNull(resolveWorkflowTaskInterruption(summary, view, hostVersion = "0.0.99"))
        assertFalse(WorkflowHostCapabilities.supportsRetriggerRequestId("0.2.13"))
        assertTrue(WorkflowHostCapabilities.supportsRetriggerRequestId("0.2.14"))
        assertFalse(WorkflowHostCapabilities.supportsRetriggerRequestId("0.2.14-beta"))
        assertNull(
            resolveWorkflowTaskInterruption(
                summary, view, hostVersion = "0.1.104",
                unsupportedMethods = setOf(WorkflowHostCapabilities.METHOD_RETRIGGER_STEP),
            ),
        )
        assertNull(resolveWorkflowTaskInterruption(summary, view, hostVersion = "0.1.76"))
        assertNull(resolveWorkflowTaskInterruption(summary, view, hostVersion = null))
        assertNull(resolveWorkflowTaskInterruption(summary, view, hostVersion = "0.1.104"))
        assertNull(resolveWorkflowTaskInterruption(summary, view, hostVersion = "0.0.0"))
        assertFalse(shouldFetchOwningWorkflowTaskView(summary, isOnline = true, isArchived = false, stoppedDismissed = true))
        assertTrue(activeWorkflowNeeds(view).isEmpty())
        val stale = sampleView(summary = summary.copy(status = TaskStatus.RUNNING), rounds = view.rounds)
        assertNull(resolveWorkflowTaskInterruption(summary, stale, hostVersion = "0.2.18"))
    }

    @Test
    fun `heldByUser decodes stopped, talking, unknown values as talking, and null or missing as null`() {
        val stepStopped = ModelJson.decodeFromString<TaskStepSummary>(
            """{ "id": "review", "name": "Review", "state": "running", "rounds": 1, "heldByUser": "stopped" }""",
        )
        assertEquals(HeldByUser.STOPPED, stepStopped.heldByUser)

        val stepTalking = ModelJson.decodeFromString<TaskStepSummary>(
            """{ "id": "review", "name": "Review", "state": "running", "rounds": 1, "heldByUser": "talking" }""",
        )
        assertEquals(HeldByUser.TALKING, stepTalking.heldByUser)

        val stepUnknown = ModelJson.decodeFromString<TaskStepSummary>(
            """{ "id": "review", "name": "Review", "state": "running", "rounds": 1, "heldByUser": "paused_future_mode" }""",
        )
        assertEquals(HeldByUser.TALKING, stepUnknown.heldByUser)

        val stepNull = ModelJson.decodeFromString<TaskStepSummary>(
            """{ "id": "review", "name": "Review", "state": "running", "rounds": 1, "heldByUser": null }""",
        )
        assertNull(stepNull.heldByUser)

        val stepMissing = ModelJson.decodeFromString<TaskStepSummary>(
            """{ "id": "review", "name": "Review", "state": "running", "rounds": 1 }""",
        )
        assertNull(stepMissing.heldByUser)

        val roundStopped = ModelJson.decodeFromString<RoundView>(
            """{ "id": "r1", "stepId": "review", "n": 1, "state": "working", "heldByUser": "stopped" }""",
        )
        assertEquals(HeldByUser.STOPPED, roundStopped.heldByUser)

        val roundTalking = ModelJson.decodeFromString<RoundView>(
            """{ "id": "r2", "stepId": "review", "n": 2, "state": "working", "heldByUser": "talking" }""",
        )
        assertEquals(HeldByUser.TALKING, roundTalking.heldByUser)

        val roundUnknown = ModelJson.decodeFromString<RoundView>(
            """{ "id": "r3", "stepId": "review", "n": 3, "state": "working", "heldByUser": "custom_hold" }""",
        )
        assertEquals(HeldByUser.TALKING, roundUnknown.heldByUser)

        val roundAbsent = ModelJson.decodeFromString<RoundView>(
            """{ "id": "r4", "stepId": "review", "n": 4, "state": "working" }""",
        )
        assertNull(roundAbsent.heldByUser)
    }

    @Test
    fun `resolveWorkflowStepTrayState handles held stopped, held talking, workflow stopped, and non-step sessions`() {
        val heldStoppedSummary = sampleSummary(
            status = TaskStatus.RUNNING,
            steps = listOf(
                TaskStepSummary(
                    id = "backend",
                    name = "Backend API",
                    state = StepState.RUNNING,
                    rounds = 2,
                    sessionId = "sess-backend-r2",
                    heldByUser = HeldByUser.STOPPED,
                    roundSessions = listOf(
                        StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-backend-r1"),
                        StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-backend-r2"),
                    ),
                ),
            ),
        )
        val stepRef = SessionTaskRef(taskId = "task-1", stepId = "backend", roundId = "r2")
        val trayStopped = resolveWorkflowStepTrayState(heldStoppedSummary, "sess-backend-r2", stepRef)
        assertNotNull(trayStopped)
        assertEquals(WorkflowStepTrayKind.HELD_STOPPED, trayStopped!!.kind)
        assertEquals("Backend API", trayStopped.stepName)
        assertEquals("sess-origin", trayStopped.originSessionId)

        // Origin session never shows the step tray.
        assertNull(resolveWorkflowStepTrayState(heldStoppedSummary, "sess-origin", null))

        // Historical round session does not show the active step's held tray.
        val oldRef = SessionTaskRef(taskId = "task-1", stepId = "backend", roundId = "r1")
        assertNull(resolveWorkflowStepTrayState(heldStoppedSummary, "sess-backend-r1", oldRef))

        // Held + idle -> shown; held + running turn -> hidden (prevents retrying into a live turn).
        assertNull(resolveWorkflowStepTrayState(heldStoppedSummary, "sess-backend-r2", stepRef, isTurnRunning = true))

        // Talking state: idle -> shown; running turn -> hidden.
        val heldTalkingSummary = heldStoppedSummary.copy(
            steps = listOf(heldStoppedSummary.steps.single().copy(heldByUser = HeldByUser.TALKING)),
        )
        val trayTalking = resolveWorkflowStepTrayState(heldTalkingSummary, "sess-backend-r2", stepRef, isTurnRunning = false)
        assertEquals(WorkflowStepTrayKind.HELD_TALKING, trayTalking?.kind)
        assertNull(resolveWorkflowStepTrayState(heldTalkingSummary, "sess-backend-r2", stepRef, isTurnRunning = true))

        // Workflow stopped (CANCELLED) stays visible even while chatting (isTurnRunning = true),
        // and leaves originSessionId null when started without an originating session.
        val stoppedNoOrigin = sampleSummary(status = TaskStatus.CANCELLED, fromSessionId = null)
        val trayWorkflowStopped = resolveWorkflowStepTrayState(stoppedNoOrigin, "sess-backend-r2", stepRef, isTurnRunning = false)
        assertNotNull(trayWorkflowStopped)
        assertEquals(WorkflowStepTrayKind.WORKFLOW_STOPPED, trayWorkflowStopped!!.kind)
        assertNull(trayWorkflowStopped.originSessionId)

        val trayWorkflowStoppedRunning = resolveWorkflowStepTrayState(stoppedNoOrigin, "sess-backend-r2", stepRef, isTurnRunning = true)
        assertNotNull(trayWorkflowStoppedRunning)
        assertEquals(WorkflowStepTrayKind.WORKFLOW_STOPPED, trayWorkflowStoppedRunning!!.kind)
    }

    @Test
    fun `held step never raises stuck or interrupted cards or active task needs`() {
        val summary = sampleSummary(
            status = TaskStatus.RUNNING,
            error = true,
            needsYou = true,
            steps = listOf(
                TaskStepSummary(
                    id = "backend",
                    name = "Backend API",
                    state = StepState.ERROR,
                    rounds = 2,
                    agentId = "codex",
                    sessionId = "sess-backend-r2",
                    heldByUser = HeldByUser.STOPPED,
                ),
            ),
        )
        val view = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(
                    id = "r2",
                    stepId = "backend",
                    n = 2,
                    state = RoundState.WORKING,
                    sessionId = "sess-backend-r2",
                    heldByUser = HeldByUser.STOPPED,
                ),
            ),
            needs = listOf(
                TaskNeed.Stuck(stepId = "backend", roundId = "r2", reason = StuckReason.NO_REPORT),
            ),
        )

        assertTrue(activeWorkflowNeeds(view).isEmpty())
        assertNull(resolveWorkflowTaskInterruption(summary, view, hostVersion = "0.1.104"))
        assertNull(resolveWorkflowTaskInterruption(summary, null, hostVersion = "0.1.104"))
    }

    @Test
    fun stepBarOwnsTheComposerOnlyForItsComputerAndHeldRound() {
        val ref = SessionTaskRef("task-1", "backend", "r2")
        val step = sampleSummary().steps.last().copy(state = StepState.WAITING, heldByUser = HeldByUser.TALKING)
        val task = sampleSummary(steps = listOf(step))
        val round = RoundView(
            "r2", "backend", 2, RoundState.WORKING, sessionId = "sess-backend-r2", heldByUser = HeldByUser.TALKING,
        )
        fun prompt(
            summary: TaskSummary = task,
            view: TaskView? = null,
            host: String = "home",
            online: Boolean = true,
            running: Boolean = false,
            dismissed: Boolean = false,
        ) = resolveWorkflowStepPrompt(
            summary, view, host, "home", "sess-backend-r2", ref, online, running, dismissed, hostVersion = "0.2.19",
        )
        assertEquals(WorkflowStepTrayKind.HELD_TALKING, (prompt() as WorkflowStepBar).tray.kind)
        assertNull(prompt(running = true))
        assertNull(prompt(online = false))
        assertNull(prompt(host = "other"))
        assertNull(prompt(task.copy(steps = listOf(step.copy(hostId = "other")))))
        assertNull(prompt(task.copy(steps = listOf(step.copy(heldByUser = null)))))
        assertNull(prompt(task.copy(archivedAt = 4_000.0)))

        val parallel = sampleView(
            task, listOf(round, RoundView("r3", "design", 1, RoundState.STUCK)),
            listOf(TaskNeed.Stuck("design", "r3", StuckReason.NO_REPORT)),
        )
        assertNotNull(resolveWorkflowTaskInterruption(task, parallel))
        assertTrue(prompt(view = parallel) is WorkflowStepBar)

        for (source in listOf(task.from, null)) {
            val cancelled = task.copy(status = TaskStatus.CANCELLED, from = source)
            val stopped = sampleView(cancelled, listOf(round.copy(state = RoundState.STOPPED)))
            val card = prompt(cancelled, stopped) as WorkflowTaskInterruption
            assertEquals(WorkflowInterruptionKind.CANCELLED, card.kind)
            assertEquals(WorkflowContinueAction.RETRIGGER_STEP, card.continueAction)
            assertEquals(card, prompt(cancelled, stopped, running = true))
            assertNull(prompt(cancelled))
            assertNull(prompt(cancelled, stopped, online = false))
            assertNull(prompt(cancelled, stopped, dismissed = true))
        }
    }

    @Test
    fun heldStepReadsAgainAndOnlySendsOnceWithoutANote() = runTest {
        val json = taskViewJson("running", "working")
        val held = json.replace("\"sessionId\":", "\"heldByUser\":\"stopped\",\"sessionId\":")
        val ref = SessionTaskRef("task-1", "backend", "r2")
        val view = HostClient(FixtureChannel().respondJson("tasks.get", held)).task("task-1")
        val shown = resolveWorkflowStepBar(view.summary, "home", "home", "sess-backend-r2", ref, view)!!
        assertEquals(WorkflowStepTrayKind.HELD_STOPPED, shown.tray.kind)
        val actions = WorkflowStepActions()
        val channel = FixtureChannel().respondJson("tasks.get", held).respondJson("tasks.retry", json)
        val client = HostClient(channel)
        val result = actions.send(client, shown, false, { true }, verify = {
            assertTrue(actions.busy.value)
            assertNull(actions.send(client, shown, false, { true }, { true }, client::cancelTask))
            true
        }, stopWorkflow = client::cancelTask)
        assertNotNull(result)
        assertFalse(actions.busy.value)
        assertEquals(listOf("tasks.get", "tasks.retry"), channel.recorded.map { it.method })
        assertEquals(setOf("taskId", "stepId"), channel.recorded.last().params.keys)
        assertEquals("backend", channel.recorded.last().params.str("stepId"))

        for (changed in listOf(
            json, held.replace("\"r2\"", "\"r3\""), held.replace("stopped", "talking"),
            held.replace("\"n\":", "\"hostId\":\"other\",\"n\":"),
        )) {
            val other = FixtureChannel().respondJson("tasks.get", changed)
            val next = HostClient(other)
            for (stop in listOf(false, true)) actions.send(next, shown, stop, { true }, { true }, next::cancelTask)
            assertEquals(listOf("tasks.get", "tasks.get"), other.recorded.map { it.method })
        }
        val lost = FixtureChannel().respondJson("tasks.get", held)
        actions.send(HostClient(lost), shown, false, { lost.recorded.isEmpty() }, { true }, client::cancelTask)
        assertEquals(listOf("tasks.get"), lost.recorded.map { it.method })
        val failure = FixtureChannel().fail("tasks.get", "offline", "Disconnected")
        val failureCause = runCatching {
            actions.send(HostClient(failure), shown, false, { true }, { true }, client::cancelTask)
        }.exceptionOrNull()
        assertTrue(failureCause is HostRpcException)
        assertFalse(actions.busy.value)
        channel.respondJson("tasks.cancel", taskViewJson("cancelled", "stopped"))
        actions.send(client, shown, true, { true }, { error("stop does not resume") }, client::cancelTask)
        assertEquals("tasks.cancel", channel.lastRequest?.method)
    }

    @Test
    fun workflowStepActionsTimesOutAtFifteenSecondsExcludingVerifyAndPropagatesCancel() = runTest {
        val json = taskViewJson("running", "working")
        val held = json.replace("\"sessionId\":", "\"heldByUser\":\"stopped\",\"sessionId\":")
        val ref = SessionTaskRef("task-1", "backend", "r2")
        val view = HostClient(FixtureChannel().respondJson("tasks.get", held)).task("task-1")
        val shown = resolveWorkflowStepBar(view.summary, "home", "home", "sess-backend-r2", ref, view)!!
        val actions = WorkflowStepActions()

        // Combined tasks.get + tasks.retry exceeding 15s times out, clears busy, and does not auto-retry.
        val slowRetry = FixtureChannel()
            .handle("tasks.get") {
                delay(10_000)
                YuyuJson.parseToJsonElement(held)
            }
            .handle("tasks.retry") {
                delay(6_000)
                YuyuJson.parseToJsonElement(json)
            }
        val retryTimeout = runCatching {
            actions.send(HostClient(slowRetry), shown, false, { true }, { true }, { null })
        }.exceptionOrNull()
        assertTrue(retryTimeout is WorkflowStepActionTimeoutException)
        assertFalse(retryTimeout is CancellationException)
        assertFalse(actions.busy.value)
        assertEquals(listOf("tasks.get", "tasks.retry"), slowRetry.recorded.map { it.method })

        // Combined tasks.get + stopWorkflow exceeding 15s also times out and clears busy.
        val slowStop = FixtureChannel().handle("tasks.get") {
            delay(10_000)
            YuyuJson.parseToJsonElement(held)
        }
        val stopTimeout = runCatching {
            actions.send(HostClient(slowStop), shown, true, { true }, { error("stop does not verify") }) {
                delay(6_000)
                view
            }
        }.exceptionOrNull()
        assertTrue(stopTimeout is WorkflowStepActionTimeoutException)
        assertFalse(actions.busy.value)

        // Spending 20s in verify() does not eat into the 15s RPC budget.
        val afterVerify = FixtureChannel()
            .handle("tasks.get") {
                delay(7_000)
                YuyuJson.parseToJsonElement(held)
            }
            .handle("tasks.retry") {
                delay(7_000)
                YuyuJson.parseToJsonElement(json)
            }
        val resumed = actions.send(
            HostClient(afterVerify),
            shown,
            false,
            { true },
            verify = {
                delay(20_000)
                true
            },
            stopWorkflow = { null },
        )
        assertNotNull(resumed)
        assertFalse(actions.busy.value)
        assertEquals(listOf("tasks.get", "tasks.retry"), afterVerify.recorded.map { it.method })

        // Nothing to do within 15s returns null rather than throwing timeout.
        val aborted = FixtureChannel().handle("tasks.get") {
            delay(1_000)
            YuyuJson.parseToJsonElement(held)
        }
        assertNull(
            actions.send(HostClient(aborted), shown, false, { aborted.recorded.isEmpty() }, { true }, { null }),
        )
        assertFalse(actions.busy.value)

        // Closing the screen cancels the caller coroutine and propagates CancellationException.
        val started = CompletableDeferred<Unit>()
        val hanging = FixtureChannel().handle("tasks.get") {
            started.complete(Unit)
            CompletableDeferred<JsonElement?>().await()
        }
        var caught: Throwable? = null
        val job = launch {
            try {
                actions.send(HostClient(hanging), shown, false, { true }, { true }, { null })
            } catch (t: Throwable) {
                caught = t
                throw t
            }
        }
        started.await()
        assertTrue(actions.busy.value)
        job.cancelAndJoin()
        assertTrue(caught is CancellationException)
        assertFalse(caught is TimeoutCancellationException)
        assertFalse(caught is WorkflowStepActionTimeoutException)
        assertFalse(actions.busy.value)
    }

    @Test
    fun remoteStepPromptRecognizesTaskAndWorkerHostsAndRejectsOtherHostsOrStaleRounds() {
        val remoteStep = TaskStepSummary(
            id = "backend",
            name = "Backend API",
            state = StepState.WAITING,
            rounds = 2,
            agentId = "codex",
            sessionId = "sess-b-r2",
            hostId = "host-b",
            heldByUser = HeldByUser.TALKING,
            roundSessions = listOf(
                StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-b-r1", agentId = "codex", hostId = "host-b"),
                StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-b-r2", agentId = "codex", hostId = "host-b"),
            ),
            startedAt = 2_100.0,
        )
        val task = sampleSummary(steps = listOf(remoteStep))
        val round = RoundView(
            id = "r2",
            stepId = "backend",
            n = 2,
            state = RoundState.WORKING,
            sessionId = "sess-b-r2",
            hostId = "host-b",
            heldByUser = HeldByUser.TALKING,
        )
        val view = sampleView(task, rounds = listOf(round))

        fun prompt(
            summary: TaskSummary = task,
            detail: TaskView? = null,
            taskHostId: String = "host-a",
            sessionHostId: String = "host-b",
            sessionId: String = "sess-b-r2",
            online: Boolean = true,
            running: Boolean = false,
            dismissed: Boolean = false,
        ) = resolveWorkflowStepPrompt(
            summary = summary,
            view = detail,
            taskHostId = taskHostId,
            sessionHostId = sessionHostId,
            sessionId = sessionId,
            ref = null,
            isOnline = online,
            isTurnRunning = running,
            stoppedDismissed = dismissed,
            hostVersion = "0.2.19",
        )

        val bar = prompt() as WorkflowStepBar
        assertEquals("host-b", bar.hostId)
        assertEquals("host-a", bar.taskHostId)
        assertEquals("sess-b-r2", bar.sessionId)
        assertEquals("r2", bar.roundId)
        assertEquals(WorkflowStepTrayKind.HELD_TALKING, bar.tray.kind)
        assertTrue(bar.matches(view))
        assertFalse(bar.sameTarget(bar.copy(taskHostId = "host-x")))
        assertFalse(bar.matches(sampleView(task, rounds = listOf(round.copy(hostId = null)))))
        assertFalse(bar.matches(sampleView(task, rounds = listOf(round.copy(hostId = "host-c")))))

        // Same session ID on a third computer (host-c) never matches.
        assertNull(prompt(sessionHostId = "host-c"))
        assertNull(prompt(detail = view, sessionHostId = "host-c"))

        // Previous round session after the step moved on never matches.
        assertNull(prompt(sessionId = "sess-b-r1"))
        assertNull(prompt(detail = view, sessionId = "sess-b-r1"))

        // Archived or finished workflows never show a bar.
        assertNull(prompt(summary = task.copy(archivedAt = 4_000.0)))
        assertNull(prompt(summary = task.copy(status = TaskStatus.DONE)))

        // Cancelled task on host-a yields the stopped recovery card on host-b.
        val cancelled = task.copy(status = TaskStatus.CANCELLED)
        val stoppedView = sampleView(cancelled, rounds = listOf(round.copy(state = RoundState.STOPPED, heldByUser = null)))
        val card = prompt(summary = cancelled, detail = stoppedView) as WorkflowTaskInterruption
        assertEquals(WorkflowInterruptionKind.CANCELLED, card.kind)
        assertEquals("host-b", card.stepHostId)
        assertEquals("sess-b-r2", card.stepSessionId)
        assertEquals(WorkflowContinueAction.RETRIGGER_STEP, card.continueAction)
    }

    @Test
    fun remoteStepTaskPrefersRunningThenNewestUpdatedAtAndChecksLatestRound() {
        fun remoteTask(
            id: String,
            status: TaskStatus = TaskStatus.RUNNING,
            updatedAt: Double = 3_000.0,
            archivedAt: Double? = null,
            stepHostId: String? = "host-b",
            stepSessionId: String = "sess-b",
            rounds: Int = 2,
            roundSessions: List<StepRoundSessionRef>? = listOf(
                StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-old", hostId = "host-b"),
                StepRoundSessionRef(roundId = "r2", n = 2, sessionId = stepSessionId, hostId = stepHostId),
            ),
        ): TaskSummary = sampleSummary(
            status = status,
            archivedAt = archivedAt,
            steps = listOf(
                TaskStepSummary(
                    id = "backend",
                    name = "Backend API",
                    state = StepState.WAITING,
                    rounds = rounds,
                    sessionId = stepSessionId,
                    hostId = stepHostId,
                    roundSessions = roundSessions,
                ),
            ),
        ).copy(id = id, updatedAt = updatedAt)

        // Excludes archived, finished, local (null hostId), other worker host, and non-latest round.
        assertNull(remoteStepTask(listOf(remoteTask("arch", archivedAt = 5_000.0)), "host-b", "sess-b"))
        assertNull(remoteStepTask(listOf(remoteTask("done", status = TaskStatus.DONE)), "host-b", "sess-b"))
        assertNull(remoteStepTask(listOf(remoteTask("dropped", status = TaskStatus.DROPPED)), "host-b", "sess-b"))
        assertNull(remoteStepTask(listOf(remoteTask("local", stepHostId = null)), "host-b", "sess-b"))
        assertNull(remoteStepTask(listOf(remoteTask("other-worker", stepHostId = "host-c")), "host-b", "sess-b"))
        assertNull(remoteStepTask(listOf(remoteTask("old-round")), "host-b", "sess-old"))
        assertNull(
            remoteStepTask(
                listOf(
                    remoteTask(
                        id = "stale-rounds",
                        rounds = 3,
                        roundSessions = listOf(
                            StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-b", hostId = "host-b"),
                        ),
                    ),
                ),
                "host-b",
                "sess-b",
            ),
        )
        assertNull(
            remoteStepTask(
                listOf(
                    remoteTask(
                        id = "moved-latest",
                        rounds = 2,
                        roundSessions = listOf(
                            StepRoundSessionRef(roundId = "r1", n = 1, sessionId = "sess-b", hostId = "host-b"),
                            StepRoundSessionRef(roundId = "r2", n = 2, sessionId = "sess-b-next", hostId = "host-b"),
                        ),
                    ),
                ),
                "host-b",
                "sess-b",
            ),
        )

        // Without roundSessions, matching step hostId + sessionId succeeds.
        val noRoundSessions = remoteTask("no-rs", roundSessions = null)
        assertEquals("no-rs", remoteStepTask(listOf(noRoundSessions), "host-b", "sess-b")?.id)

        // Running beats newer cancelled; among equal status, newest updatedAt wins.
        val newerCancelled = remoteTask("cancelled-new", status = TaskStatus.CANCELLED, updatedAt = 9_000.0)
        val olderRunning = remoteTask("running-old", status = TaskStatus.RUNNING, updatedAt = 2_000.0)
        val newerRunning = remoteTask("running-new", status = TaskStatus.RUNNING, updatedAt = 5_000.0)
        val olderCancelled = remoteTask("cancelled-old", status = TaskStatus.CANCELLED, updatedAt = 4_000.0)
        assertEquals("running-old", remoteStepTask(listOf(newerCancelled, olderRunning), "host-b", "sess-b")?.id)
        assertEquals("running-new", remoteStepTask(listOf(olderRunning, newerRunning, newerCancelled), "host-b", "sess-b")?.id)
        assertEquals("cancelled-new", remoteStepTask(listOf(olderCancelled, newerCancelled), "host-b", "sess-b")?.id)
    }

    @Test
    fun summaryOnlyStepNamesPreferShownNameAndFallBackToId() {
        fun taskWith(name: String, displayName: String?, state: StepState, held: HeldByUser?, error: Boolean) =
            sampleSummary(
                status = TaskStatus.RUNNING,
                error = error,
                steps = listOf(
                    TaskStepSummary(
                        id = "review",
                        name = name,
                        displayName = displayName,
                        state = state,
                        heldByUser = held,
                        rounds = 1,
                        sessionId = "sess-review",
                    ),
                ),
            )

        val held = taskWith("raw_review", "Code review", StepState.WAITING, HeldByUser.TALKING, error = false)
        assertEquals(
            "Code review",
            resolveWorkflowStepTrayState(held, "sess-review", sessionTaskRef = null, view = null)?.stepName,
        )
        assertEquals("Code review", resolveActiveWorkflowStepName(held, view = null))

        val heldBlank = taskWith("", "   ", StepState.WAITING, HeldByUser.TALKING, error = false)
        assertEquals(
            "review",
            resolveWorkflowStepTrayState(heldBlank, "sess-review", sessionTaskRef = null, view = null)?.stepName,
        )
        assertEquals("review", resolveActiveWorkflowStepName(heldBlank, view = null))

        val failed = taskWith("raw_review", "Code review", StepState.ERROR, held = null, error = true)
        assertEquals("Code review", resolveWorkflowTaskInterruption(failed, view = null)?.stepName)

        val failedBlank = taskWith("", "   ", StepState.ERROR, held = null, error = true)
        assertEquals("review", resolveWorkflowTaskInterruption(failedBlank, view = null)?.stepName)
    }

    @Test
    fun `historical stuck round does not raise interruption card when a newer round is running`() {
        val summary = sampleSummary(
            status = TaskStatus.RUNNING,
            error = false,
            needsYou = false,
            steps = listOf(
                TaskStepSummary(
                    id = "backend",
                    name = "Backend API",
                    state = StepState.RUNNING,
                    rounds = 2,
                    agentId = "codex",
                    sessionId = "sess-backend-r2",
                ),
            ),
        )
        // Case A: no explicit needs, round 1 was STUCK, round 2 is WORKING.
        val viewWithLiveRound = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(
                    id = "r1",
                    stepId = "backend",
                    n = 1,
                    state = RoundState.STUCK,
                    sessionId = "sess-backend-r1",
                    stuck = RoundView.Stuck(reason = StuckReason.NO_REPORT),
                ),
                RoundView(
                    id = "r2",
                    stepId = "backend",
                    n = 2,
                    state = RoundState.WORKING,
                    sessionId = "sess-backend-r2",
                ),
            ),
        )
        assertNull(resolveWorkflowTaskInterruption(summary, viewWithLiveRound, hostVersion = "0.1.104"))

        // Case B: stale TaskNeed.Stuck referencing round 1 while round 2 is already WORKING.
        val viewWithStaleNeed = viewWithLiveRound.copy(
            needs = listOf(
                TaskNeed.Stuck(stepId = "backend", roundId = "r1", reason = StuckReason.NO_REPORT),
            ),
        )
        assertTrue(activeWorkflowNeeds(viewWithStaleNeed).isEmpty())
        assertNull(resolveWorkflowTaskInterruption(summary, viewWithStaleNeed, hostVersion = "0.1.104"))

        // Case C: another step is currently WORKING while step A has a historical STUCK round superseded by DONE.
        val viewSupersededByDone = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(id = "r1", stepId = "backend", n = 1, state = RoundState.STUCK, sessionId = "sess-backend-r1"),
                RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.DONE, sessionId = "sess-backend-r2"),
                RoundView(id = "r3", stepId = "mobile", n = 1, state = RoundState.WORKING, sessionId = "sess-mobile-1"),
            ),
        )
        assertNull(resolveWorkflowTaskInterruption(summary, viewSupersededByDone, hostVersion = "0.1.104"))
    }

    @Test
    fun `circuit breaker pause and stopped running round respect host version thresholds`() {
        val summary = sampleSummary(status = TaskStatus.RUNNING, needsYou = true)
        val breakerView = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.WORKING, sessionId = "sess-backend-r2", pausedByCircuitBreaker = true),
            ),
            needs = listOf(
                TaskNeed.CircuitBreaker(
                    stepId = "backend",
                    reason = CircuitBreakerKind.MAX_ROUNDS,
                    rounds = 10,
                    elapsedMs = 60_000.0,
                    limit = 10,
                    maxRounds = 10,
                ),
            ),
        )
        assertNull(resolveWorkflowTaskInterruption(summary, breakerView, hostVersion = "0.0.99")?.continueAction)
        assertEquals(
            WorkflowContinueAction.EXTEND_CIRCUIT_BREAKER,
            resolveWorkflowTaskInterruption(summary, breakerView, hostVersion = "0.1.0")?.continueAction,
        )

        val stoppedRoundView = sampleView(
            summary = summary,
            rounds = listOf(
                RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STOPPED, sessionId = "sess-backend-r2"),
            ),
        )
        assertNull(resolveWorkflowTaskInterruption(summary, stoppedRoundView, hostVersion = "0.0.99")?.continueAction)
        assertEquals(
            WorkflowContinueAction.REOPEN_ROUND,
            resolveWorkflowTaskInterruption(summary, stoppedRoundView, hostVersion = "0.1.0")?.continueAction,
        )
    }

    @Test
    fun `done dropped and archived tasks are never marked interrupted`() {
        assertNull(resolveWorkflowTaskInterruption(sampleSummary(status = TaskStatus.DONE), hostVersion = "0.1.104"))
        assertNull(resolveWorkflowTaskInterruption(sampleSummary(status = TaskStatus.DROPPED), hostVersion = "0.1.104"))
        assertNull(
            resolveWorkflowTaskInterruption(
                sampleSummary(status = TaskStatus.CANCELLED, archivedAt = 5_000.0),
                hostVersion = "0.1.104",
            ),
        )
    }

    @Test
    fun `findOwningWorkflowTask matches step session ref or latest non-archived origin task`() {
        val older = sampleSummary(fromSessionId = "sess-origin").copy(id = "task-old", createdAt = 1_000.0)
        val newer = sampleSummary(fromSessionId = "sess-origin").copy(id = "task-new", createdAt = 2_000.0)
        val archived = sampleSummary(fromSessionId = "sess-origin", archivedAt = 3_000.0).copy(id = "task-arch", createdAt = 4_000.0)
        val tasks = listOf(older, newer, archived)

        assertEquals("task-new", findOwningWorkflowTask(tasks, "sess-origin", null)?.id)
        assertNull(workflowForStepSession(tasks, "sess-origin", null))
        val stepRef = SessionTaskRef(taskId = "task-old", stepId = "backend", roundId = "r2")
        assertEquals("task-old", workflowForStepSession(tasks, "sess-step", stepRef)?.id)
        assertEquals(
            "task-old",
            findOwningWorkflowTask(tasks, "sess-step", SessionTaskRef(taskId = "task-old", stepId = "backend", roundId = "r2"))?.id,
        )
        assertNull(findOwningWorkflowTask(tasks, "sess-other", null))
    }

    @Test
    fun `resolveSessionInterruptedBanner mirrors desktop isRecoverable and worktree guard`() {
        val interrupted = SessionInterrupted(at = 1_000L, reason = "restart")

        // User and Bot main sessions can resume.
        val userBanner = resolveSessionInterruptedBanner(
            origin = SessionOrigin.USER,
            interrupted = interrupted,
            status = SessionStatus.READY,
            worktreeState = "ready",
            isArchived = false,
            isOnline = true,
            isRunning = false,
        )
        assertNotNull(userBanner)
        assertTrue(userBanner!!.canResume)

        // Gone worktree keeps banner visible for dismissal but disables Continue.
        val goneWorktree = resolveSessionInterruptedBanner(
            origin = SessionOrigin.USER,
            interrupted = interrupted,
            status = SessionStatus.READY,
            worktreeState = "gone",
            isArchived = false,
            isOnline = true,
            isRunning = false,
        )
        assertNotNull(goneWorktree)
        assertFalse(goneWorktree!!.canResume)

        // Workflow step, subagent, routine, and bot_work sessions never use sessions.resumeInterrupted.
        for (nonRecoverable in listOf(SessionOrigin.TASK, SessionOrigin.SUBAGENT, SessionOrigin.ROUTINE, SessionOrigin.BOT_WORK)) {
            assertNull(
                resolveSessionInterruptedBanner(
                    origin = nonRecoverable,
                    interrupted = interrupted,
                    status = SessionStatus.READY,
                    worktreeState = "ready",
                    isArchived = false,
                    isOnline = true,
                    isRunning = false,
                ),
            )
        }
    }

    @Test
    fun `extra send back requires a compatible computer and preserves notes`() = runTest {
        val method = "tasks.extendSendBackLimit"
        for (version in listOf(null, "", "0.2.13", "unknown")) {
            assertFalse(WorkflowHostCapabilities.supportsSendBackExtension(version))
        }
        assertTrue(WorkflowHostCapabilities.supportsSendBackExtension("0.2.14"))
        assertFalse(WorkflowHostCapabilities.supportsSendBackExtension("0.2.18", setOf(method)))
        val answer = taskViewJson("running", "working")
        val channel = FixtureChannel().respondJson(method, answer).respondJson("tasks.retry", answer)
        val client = HostClient(channel)
        client.allowSendBack("task-1", "backend", "  ")
        assertEquals(method, channel.lastRequest?.method)
        assertEquals("task-1", channel.lastRequest?.params?.str("taskId"))
        assertEquals("backend", channel.lastRequest?.params?.str("stepId"))
        assertEquals(setOf("taskId", "stepId"), channel.lastRequest?.params?.keys)
        client.allowSendBack("task-1", "backend", "  use tests  ")
        assertEquals("tasks.retry", channel.lastRequest?.method)
        assertEquals("use tests", channel.lastRequest?.params?.str("note"))
    }

    @Test
    fun `wire decoding supports roundSessions, circuit_breaker need, paths_outside, and recovery RPCs`() = runTest {
        val stepJson = """
            {
              "id": "backend",
              "name": "Backend API",
              "state": "error",
              "rounds": 2,
              "agentId": "codex",
              "sessionId": "s2",
              "roundSessions": [
                { "roundId": "r1", "n": 1, "sessionId": "s1", "agentId": "codex" },
                { "roundId": "r2", "n": 2, "sessionId": "s2", "agentId": "codex", "hostId": "h-remote", "hostName": "Linux" }
              ],
              "startedAt": 1000.0
            }
        """.trimIndent()
        val decodedStep = ModelJson.decodeFromString<TaskStepSummary>(stepJson)
        assertEquals(2, decodedStep.roundSessions?.size)
        assertEquals("h-remote", decodedStep.roundSessions?.last()?.hostId)

        val needJson = """
            {
              "kind": "circuit_breaker",
              "stepId": "backend",
              "reason": "max_rounds",
              "rounds": 12,
              "elapsedMs": 120000.0,
              "limit": 12,
              "maxRounds": 12,
              "maxDurationMinutes": null
            }
        """.trimIndent()
        val decodedNeed = ModelJson.decodeFromString<TaskNeed>(needJson)
        assertTrue(decodedNeed is TaskNeed.CircuitBreaker)
        assertEquals(CircuitBreakerKind.MAX_ROUNDS, (decodedNeed as TaskNeed.CircuitBreaker).reason)

        assertEquals(StuckReason.PATHS_OUTSIDE, ModelJson.decodeFromString<StuckReason>("\"paths_outside\""))

        val taskViewJson = """
            {
              "id": "task-1",
              "projectPath": "/work/app",
              "title": "Ship feature",
              "workflowId": "wf-1",
              "workflowName": "Parallel Flow",
              "status": "running",
              "steps": [],
              "text": "Do work",
              "pace": "balanced",
              "workflow": { "id": "wf-1", "name": "Parallel Flow", "start": "design", "steps": [{ "id": "design", "name": "Design" }] },
              "workflowHash": "h1"
            }
        """.trimIndent()
        val channel = FixtureChannel()
            .respondJson("tasks.retriggerStep", taskViewJson)
            .respondJson("tasks.reopenRound", taskViewJson)
            .respondJson("tasks.extendCircuitBreaker", taskViewJson)
            .respondOk("sessions.dismissInterrupted")
        val client = HostClient(channel)

        client.retriggerStep("task-1", "backend", requestId = "req-1")
        assertEquals("tasks.retriggerStep", channel.lastRequest?.method)
        assertEquals("backend", channel.lastRequest?.params?.str("stepId"))

        client.reopenRound("task-1", "r2")
        assertEquals("tasks.reopenRound", channel.lastRequest?.method)
        assertEquals("r2", channel.lastRequest?.params?.str("roundId"))

        client.extendCircuitBreaker("task-1", addRounds = 10)
        assertEquals("tasks.extendCircuitBreaker", channel.lastRequest?.method)

        assertTrue(client.dismissInterrupted("s1"))
        assertEquals("sessions.dismissInterrupted", channel.lastRequest?.method)

        val oldClient = HostClient(FixtureChannel())
        assertFalse(oldClient.dismissInterrupted("s1"))
    }

    @Test
    fun `offline demo workflow fixture decodes tasks, step sessions, and resumes via retry`() = runTest {
        val client = HostClient(FixtureChannel.demo(includeInboxSamples = true))
        val details = client.hostDetails()
        assertEquals("0.1.104", details.version)

        val tasks = client.tasks()
        val demoTask = tasks.firstOrNull { it.id == "task-demo-workflow-interrupted" }
        assertNotNull(demoTask)
        assertTrue(demoTask!!.error)

        val stepSessions = client.taskSessions(demoTask.id)
        assertEquals(4, stepSessions.size)
        assertTrue(stepSessions.all { it.task?.taskId == demoTask.id })

        val beforeView = client.task(demoTask.id)
        val interruption = resolveWorkflowTaskInterruption(
            summary = demoTask,
            view = beforeView,
            hostVersion = details.version,
        )
        assertNotNull(interruption)
        assertEquals("Backend API", interruption!!.stepName)
        assertEquals("sess-wf-api-r2", interruption.stepSessionId)
        assertEquals(WorkflowContinueAction.RETRY_STEP, interruption.continueAction)

        // Both origin and step sessions open cleanly and decode as SessionView.
        assertEquals("sess-wf-origin", YuyuJson.decodeFromJsonElement<SessionView>(client.open("sess-wf-origin").session).id)
        assertEquals("sess-wf-api-r2", YuyuJson.decodeFromJsonElement<SessionView>(client.open("sess-wf-api-r2").session).id)

        // Continuing clears the interrupted state.
        val afterView = client.retryStep(demoTask.id, interruption.stepId, null)
        assertFalse(afterView.summary.error)
        assertNull(resolveWorkflowTaskInterruption(afterView.summary, afterView, details.version))

        // Held workflow demo decodes heldByUser and supports tasks.cancel.
        val heldTask = tasks.firstOrNull { it.id == "task-demo-workflow-held" }
        assertNotNull(heldTask)
        assertEquals(HeldByUser.STOPPED, heldTask!!.steps.first { it.id == "review" }.heldByUser)
        assertEquals(HeldByUser.TALKING, heldTask.steps.first { it.id == "polish" }.heldByUser)
        val stoppedHeld = client.cancelTask(heldTask.id)
        assertEquals(TaskStatus.CANCELLED, stoppedHeld.status)
        assertTrue(stoppedHeld.summary.steps.all { it.heldByUser == null })
    }

    @Test
    fun `owning task tracker skips tasks_get for healthy running workflows and clears stale stuck views`() = runTest {
        var reads = 0
        var nextFetch: suspend (String) -> TaskView = { error("unexpected read") }
        val tracker = OwningWorkflowTaskViewTracker(
            fetchTask = { id ->
                reads++
                nextFetch(id)
            },
        )

        // Healthy running workflow -> zero tasks.get calls.
        val healthyRunning = sampleSummary(status = TaskStatus.RUNNING, error = false, needsYou = false)
        assertFalse(shouldFetchOwningWorkflowTaskView(healthyRunning, isOnline = true, isArchived = false))
        assertNull(tracker.sync(healthyRunning, isOnline = true, isArchived = false))
        assertEquals(0, reads)

        // Transition to stuck -> loads the stuck TaskView.
        val stuckSummary = sampleSummary(status = TaskStatus.RUNNING, error = true, needsYou = true)
        val stuckView = sampleView(
            summary = stuckSummary,
            rounds = listOf(RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STUCK, sessionId = "sess-backend-r2")),
            needs = listOf(TaskNeed.Stuck(stepId = "backend", roundId = "r2", reason = StuckReason.NO_REPORT)),
        )
        nextFetch = { stuckView }
        assertEquals(stuckView, tracker.sync(stuckSummary, isOnline = true, isArchived = false))
        assertEquals(1, reads)

        // Task resumes running on computer -> tracker clears stale stuck view without calling tasks.get.
        assertNull(tracker.sync(healthyRunning, isOnline = true, isArchived = false))
        assertNull(tracker.view)
        assertEquals(1, reads)

        // Even if needsYou becomes true later (e.g. review) and tasks.get fails, the old stuck view is gone so no stuck card renders.
        val reviewWaiting = sampleSummary(status = TaskStatus.RUNNING, error = false, needsYou = true)
        nextFetch = { throw HostRpcException("offline", "temporary network error") }
        assertNull(tracker.sync(reviewWaiting, isOnline = true, isArchived = false))
        assertNull(resolveWorkflowTaskInterruption(reviewWaiting, tracker.view, hostVersion = "0.1.104"))
        assertEquals(2, reads)
    }

    @Test
    fun `continue cannot retry a replacement blocked request with the same round`() = runTest {
        fun blocked(tool: String, since: Int) = taskViewJson(
            "running", "stopped",
            """[{"kind":"blocked","stepId":"backend","reason":{"kind":"tools","missing":["$tool"]}}]""",
            needsYou = true,
        ).replace("\"needs\":", """ "waiting":[{"stepId":"backend","since":$since}],"needs":""")
        val shown = HostClient(FixtureChannel().respondJson("tasks.get", blocked("git", 1))).task("task-1")
        val card = resolveWorkflowTaskInterruption(shown.summary, shown, hostVersion = "0.2.18")!!
        assertEquals(BlockedReason.Tools(listOf("git")), card.blockedReason)
        val replaced = blocked("git", 1).replace(
            """{"kind":"blocked","stepId":"backend","reason":{"kind":"tools","missing":["git"]}}""",
            """{"kind":"stuck","stepId":"backend","roundId":"r2","reason":"no_report"}""",
        )
        for (live in listOf(blocked("files", 1), blocked("git", 2), replaced, blocked("git", 1))) {
            val channel = FixtureChannel().respondJson("tasks.get", live)
                .respondJson("tasks.retry", taskViewJson("running", "working"))
            HostClient(channel).continueInterruptedWorkflow(card, hostVersion = "0.2.18")
            assertEquals(if (live == blocked("git", 1)) 1 else 0, channel.recorded.count { it.method == "tasks.retry" })
        }
        fun beforeFirstRound(tool: String): String {
            val json = YuyuJson.parseToJsonElement(blocked(tool, 1)) as JsonObject
            return JsonObject(json + ("rounds" to kotlinx.serialization.json.JsonArray(emptyList()))).toString()
        }
        val first = HostClient(FixtureChannel().respondJson("tasks.get", beforeFirstRound("git"))).task("task-1")
        val waiting = resolveWorkflowTaskInterruption(first.summary, first, hostVersion = "0.2.18")!!
        assertNull(waiting.roundId)
        val changed = FixtureChannel().respondJson("tasks.get", beforeFirstRound("files"))
        HostClient(changed).continueInterruptedWorkflow(waiting, hostVersion = "0.2.18")
        assertEquals(listOf("tasks.get"), changed.recorded.map { it.method })

        val reconnect = FixtureChannel().respondJson("tasks.get", blocked("git", 1))
        HostClient(reconnect).continueInterruptedWorkflow(
            card, hostVersion = "0.2.18", canSend = { reconnect.recorded.isEmpty() },
        )
        assertEquals(listOf("tasks.get"), reconnect.recorded.map { it.method })
    }

    @Test
    fun `step session reads a stopped workflow for manual recovery until dismissed`() = runTest {
        val summary = sampleSummary(status = TaskStatus.CANCELLED)
        val view = sampleView(summary, rounds = listOf(
            RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STOPPED, sessionId = "sess-backend-r2"),
        ))
        var reads = 0
        val tracker = OwningWorkflowTaskViewTracker { reads++; view }
        val loaded = tracker.sync(summary, isOnline = true, isArchived = false)
        assertNotNull(loaded)
        val card = resolveWorkflowTaskInterruption(summary, loaded, hostVersion = "0.2.18", allowStopped = true)!!
        assertEquals(WorkflowContinueAction.RETRIGGER_STEP, card.continueAction)
        assertEquals("sess-backend-r2", card.stepSessionId)
        assertTrue(activeWorkflowNeeds(view).isEmpty())
        assertEquals(view, tracker.sync(summary, isOnline = true, isArchived = false))
        assertNull(tracker.sync(summary, isOnline = true, isArchived = false, stoppedDismissed = true))
        assertNull(tracker.view)
        assertNull(tracker.sync(summary, isOnline = false, isArchived = false))
        assertNull(tracker.sync(summary, isOnline = true, isArchived = true))
        assertEquals(1, reads)
    }

    private fun taskViewJson(
        status: String,
        roundState: String,
        needsJson: String = "[]",
        error: Boolean = false,
        needsYou: Boolean = false,
    ): String = """
        {
          "id": "task-1",
          "projectPath": "/work/app",
          "title": "Ship feature",
          "workflowId": "wf-1",
          "workflowName": "Parallel Flow",
          "status": "$status",
          "error": $error,
          "needsYou": $needsYou,
          "steps": [
            { "id": "backend", "name": "Backend API", "state": "${if (roundState == "working") "running" else "error"}", "rounds": 2, "agentId": "codex", "sessionId": "sess-backend-r2", "startedAt": 2000.0 }
          ],
          "text": "Do work",
          "pace": "balanced",
          "workflow": { "name": "Parallel Flow", "steps": [{ "id": "backend", "name": "Backend API" }] },
          "workflowHash": "h1",
          "rounds": [
            { "id": "r2", "stepId": "backend", "n": 2, "state": "$roundState", "sessionId": "sess-backend-r2" }
          ],
          "needs": $needsJson
        }
    """.trimIndent()

    @Test
    fun `continueInterruptedWorkflow re-reads before retriggerStep and skips if continued elsewhere`() = runTest {
        val cancelledSummary = sampleSummary(status = TaskStatus.CANCELLED)
        val cancelledView = sampleView(
            summary = cancelledSummary,
            rounds = listOf(RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STOPPED, sessionId = "sess-backend-r2")),
        )
        val interruption = resolveWorkflowTaskInterruption(cancelledSummary, cancelledView, hostVersion = "0.1.104", allowStopped = true)!!
        assertEquals(WorkflowContinueAction.RETRIGGER_STEP, interruption.continueAction)

        // 1. Continued elsewhere (now running) -> retriggerStep is NOT sent, returns AlreadyContinued and card clears.
        val alreadyRunningChannel = FixtureChannel()
            .respondJson("tasks.get", taskViewJson(status = "running", roundState = "working"))
            .respondJson("tasks.retriggerStep", taskViewJson(status = "running", roundState = "working"))
        val res1 = HostClient(alreadyRunningChannel).continueInterruptedWorkflow(interruption, hostVersion = "0.1.104")
        assertTrue(res1 is WorkflowContinueOutcome.AlreadyContinued)
        assertFalse(alreadyRunningChannel.recorded.any { it.method == "tasks.retriggerStep" })
        val fresh1 = (res1 as WorkflowContinueOutcome.AlreadyContinued).view!!
        assertNull(resolveWorkflowTaskInterruption(fresh1.summary, fresh1, hostVersion = "0.1.104"))

        // 2. Unchanged -> retriggerStep is sent once.
        val unchangedChannel = FixtureChannel()
            .respondJson("tasks.get", taskViewJson(status = "cancelled", roundState = "stopped"))
            .respondJson("tasks.retriggerStep", taskViewJson(status = "running", roundState = "working"))
        val res2 = HostClient(unchangedChannel).continueInterruptedWorkflow(interruption, hostVersion = "0.1.104")
        assertTrue(res2 is WorkflowContinueOutcome.Continued)
        assertEquals(1, unchangedChannel.recorded.count { it.method == "tasks.retriggerStep" })

        // 3. Fresh tasks.get read fails -> nothing is sent, returns Failed.
        val failingReadChannel = FixtureChannel()
            .fail("tasks.get", "offline", "Computer disconnected")
            .respondJson("tasks.retriggerStep", taskViewJson(status = "running", roundState = "working"))
        val res3 = HostClient(failingReadChannel).continueInterruptedWorkflow(interruption, hostVersion = "0.1.104")
        assertTrue(res3 is WorkflowContinueOutcome.Failed)
        assertFalse(failingReadChannel.recorded.any { it.method == "tasks.retriggerStep" })
    }

    @Test
    fun `continueInterruptedWorkflow re-reads before reopenRound and treats retry conflict as already continued`() = runTest {
        val runningSummary = sampleSummary(status = TaskStatus.RUNNING)
        val stoppedRoundView = sampleView(
            summary = runningSummary,
            rounds = listOf(RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STOPPED, sessionId = "sess-backend-r2")),
        )
        val reopenInterruption = resolveWorkflowTaskInterruption(runningSummary, stoppedRoundView, hostVersion = "0.1.104")!!
        assertEquals(WorkflowContinueAction.REOPEN_ROUND, reopenInterruption.continueAction)

        // 1. Continued elsewhere -> reopenRound is NOT sent.
        val alreadyRunningChannel = FixtureChannel()
            .respondJson("tasks.get", taskViewJson(status = "running", roundState = "working"))
            .respondJson("tasks.reopenRound", taskViewJson(status = "running", roundState = "working"))
        val reopenAlready = HostClient(alreadyRunningChannel).continueInterruptedWorkflow(reopenInterruption, hostVersion = "0.1.104")
        assertTrue(reopenAlready is WorkflowContinueOutcome.AlreadyContinued)
        assertFalse(alreadyRunningChannel.recorded.any { it.method == "tasks.reopenRound" })

        // 2. Unchanged -> reopenRound sent once.
        val unchangedReopen = FixtureChannel()
            .respondJson("tasks.get", taskViewJson(status = "running", roundState = "stopped"))
            .respondJson("tasks.reopenRound", taskViewJson(status = "running", roundState = "working"))
        val reopenSent = HostClient(unchangedReopen).continueInterruptedWorkflow(reopenInterruption, hostVersion = "0.1.104")
        assertTrue(reopenSent is WorkflowContinueOutcome.Continued)
        assertEquals(1, unchangedReopen.recorded.count { it.method == "tasks.reopenRound" })

        // 3. Read fails -> reopenRound NOT sent.
        val failedReadReopen = FixtureChannel()
            .fail("tasks.get", "offline", "Lost connection")
            .respondJson("tasks.reopenRound", taskViewJson(status = "running", roundState = "working"))
        val reopenFailed = HostClient(failedReadReopen).continueInterruptedWorkflow(reopenInterruption, hostVersion = "0.1.104")
        assertTrue(reopenFailed is WorkflowContinueOutcome.Failed)
        assertFalse(failedReadReopen.recorded.any { it.method == "tasks.reopenRound" })

        // 4. RETRY_STEP receiving conflict -> treated as AlreadyContinued (not red error).
        val stuckSummary = sampleSummary(status = TaskStatus.RUNNING, error = true, needsYou = true)
        val stuckView = sampleView(
            summary = stuckSummary,
            rounds = listOf(RoundView(id = "r2", stepId = "backend", n = 2, state = RoundState.STUCK, sessionId = "sess-backend-r2")),
            needs = listOf(TaskNeed.Stuck(stepId = "backend", roundId = "r2", reason = StuckReason.NO_REPORT)),
        )
        val retryInterruption = resolveWorkflowTaskInterruption(stuckSummary, stuckView, hostVersion = "0.1.104")!!
        assertEquals(WorkflowContinueAction.RETRY_STEP, retryInterruption.continueAction)

        val conflictChannel = FixtureChannel()
            .fail("tasks.retry", "conflict", "Step is no longer stuck")
            .respondJson("tasks.get", taskViewJson(status = "running", roundState = "working"))
        val retryConflict = HostClient(conflictChannel).continueInterruptedWorkflow(retryInterruption, hostVersion = "0.1.104")
        assertTrue(retryConflict is WorkflowContinueOutcome.AlreadyContinued)
        val freshAfterConflict = (retryConflict as WorkflowContinueOutcome.AlreadyContinued).view!!
        assertNull(resolveWorkflowTaskInterruption(freshAfterConflict.summary, freshAfterConflict, hostVersion = "0.1.104"))
    }
}
