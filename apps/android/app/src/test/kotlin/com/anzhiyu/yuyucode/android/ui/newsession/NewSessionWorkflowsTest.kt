package com.anzhiyu.yuyucode.android.ui.newsession

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class NewSessionWorkflowsTest {

    private fun entry(
        id: String,
        name: String = id,
        usable: Boolean = true,
    ): WorkflowEntry = WorkflowEntry(
        id = id,
        name = name,
        workflow = if (usable) Workflow(name = name) else null,
        approval = if (usable) WorkflowApproval.OFFICIAL else WorkflowApproval.PENDING,
    )

    @Test
    fun switchingHostHidesPreviousWorkflowsAndCollapsesStepPinsWhileKeepingMatchingSelection() = runTest {
        val form = NewSessionFormState("host-a", "/repo", false, null, null, "", emptyList(), emptyList())
        val shared = entry("wf-shared", "Shared")
        val onlyA = entry("wf-a", "Only A")
        val unapproved = entry("wf-pending", "Pending", usable = false)

        loadNewSessionWorkflows(
            hostId = "host-a",
            isCurrent = { form.selectedHostId == "host-a" },
            currentWorkflows = { form.workflows },
            currentSelectedWorkflowId = { form.selectedWorkflowId },
            fetch = { listOf(unapproved, shared, onlyA) },
            onWorkflows = { form.workflows = it },
            onSelectedWorkflowId = { form.selectedWorkflowId = it },
        )

        assertEquals(listOf(shared, onlyA), form.workflows.forHost("host-a")?.entries)
        assertEquals("wf-shared", form.selectedWorkflowId)

        form.stepPins["review"] = StepPick("codex")
        form.stepPinsExpanded = true

        val hostB = HostModel(
            knownHost = KnownHost(name = "Host B", publicKey = ByteArray(32) { 0x22 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            form.switchHost(
                nextHost = hostB,
                prevHostId = "host-a",
                prevHostState = HostUiState(id = "host-a", name = "Host A"),
                nextHostState = HostUiState(id = hostB.id, name = "Host B"),
            )
            // Switching hosts clears and collapses step pins, keeps selectedWorkflowId, and hides host-a's list.
            assertTrue(form.stepPins.isEmpty())
            assertFalse(form.stepPinsExpanded)
            assertEquals("wf-shared", form.selectedWorkflowId)
            assertNull(form.workflows.forHost(hostB.id))

            // Host B also installs wf-shared -> keeps wf-shared selected instead of resetting to the first item.
            val onlyB = entry("wf-b", "Only B")
            loadNewSessionWorkflows(
                hostId = hostB.id,
                isCurrent = { form.selectedHostId == hostB.id },
                currentWorkflows = { form.workflows },
                currentSelectedWorkflowId = { form.selectedWorkflowId },
                fetch = { listOf(onlyB, shared) },
                onWorkflows = { form.workflows = it },
                onSelectedWorkflowId = { form.selectedWorkflowId = it },
            )
            assertEquals(listOf(onlyB, shared), form.workflows.forHost(hostB.id)?.entries)
            assertEquals("wf-shared", form.selectedWorkflowId)

            // Switching to a host without wf-shared falls back to its first usable workflow.
            val onlyC = entry("wf-c", "Only C")
            loadNewSessionWorkflows(
                hostId = "host-c",
                isCurrent = { true },
                currentWorkflows = { form.workflows },
                currentSelectedWorkflowId = { form.selectedWorkflowId },
                fetch = { listOf(onlyC) },
                onWorkflows = { form.workflows = it },
                onSelectedWorkflowId = { form.selectedWorkflowId = it },
            )
            assertEquals(listOf(onlyC), form.workflows.forHost("host-c")?.entries)
            assertEquals("wf-c", form.selectedWorkflowId)
        } finally {
            hostB.stop()
        }
    }

    @Test
    fun readFailureIsDistinctFromEmptyInstalledListAndRecoversOnRetry() = runTest {
        var workflows: NewSessionWorkflows? = null
        var selectedId: String? = null

        loadNewSessionWorkflows(
            hostId = "host-b",
            isCurrent = { true },
            currentWorkflows = { workflows },
            currentSelectedWorkflowId = { selectedId },
            fetch = { throw HostRpcException("timeout", "Request timed out") },
            onWorkflows = { workflows = it },
            onSelectedWorkflowId = { selectedId = it },
        )

        val failed = workflows.forHost("host-b")
        assertNotNull(failed)
        assertNull(failed?.entries)
        assertEquals("Request timed out", failed?.problem)
        assertNull(selectedId)

        // Retrying and succeeding replaces the failure with the host's workflows.
        val wfB = entry("wf-b", "Build")
        loadNewSessionWorkflows(
            hostId = "host-b",
            isCurrent = { true },
            currentWorkflows = { workflows },
            currentSelectedWorkflowId = { selectedId },
            fetch = { listOf(wfB) },
            onWorkflows = { workflows = it },
            onSelectedWorkflowId = { selectedId = it },
        )
        assertEquals(NewSessionWorkflows(hostId = "host-b", entries = listOf(wfB)), workflows.forHost("host-b"))
        assertEquals("wf-b", selectedId)

        // A host that actually has no usable workflows reports a non-null empty list (not null/error).
        loadNewSessionWorkflows(
            hostId = "host-empty",
            isCurrent = { true },
            currentWorkflows = { workflows },
            currentSelectedWorkflowId = { selectedId },
            fetch = { emptyList() },
            onWorkflows = { workflows = it },
            onSelectedWorkflowId = { selectedId = it },
        )
        val empty = workflows.forHost("host-empty")
        assertNotNull(empty)
        assertEquals(emptyList<WorkflowEntry>(), empty?.entries)
        assertNull(empty?.problem)
        assertNull(selectedId)
    }

    @Test
    fun reloadFailureOnSameHostKeepsPreviouslyLoadedWorkflows() = runTest {
        val wfA = entry("wf-a", "Review")
        var workflows: NewSessionWorkflows? = NewSessionWorkflows(hostId = "host-a", entries = listOf(wfA))
        var selectedId: String? = "wf-a"
        var writes = 0

        loadNewSessionWorkflows(
            hostId = "host-a",
            isCurrent = { true },
            currentWorkflows = { workflows },
            currentSelectedWorkflowId = { selectedId },
            fetch = { throw HostRpcException("host_offline", "Disconnected") },
            onWorkflows = {
                writes++
                workflows = it
            },
            onSelectedWorkflowId = { selectedId = it },
        )

        assertEquals(0, writes)
        assertEquals(NewSessionWorkflows(hostId = "host-a", entries = listOf(wfA)), workflows)
        assertEquals("wf-a", selectedId)
    }

    @Test
    fun switchingHostOrCancellingMidLoadWritesNothing() = runTest {
        val existing = NewSessionWorkflows(hostId = "host-a", entries = listOf(entry("wf-a")))
        var workflows: NewSessionWorkflows? = existing
        var selectedId: String? = "wf-a"
        var activeHostId = "host-b"
        var writes = 0
        var selectionWrites = 0

        // 1. Fetch for host-b succeeds after user already switched to host-c -> writes nothing.
        val successGate = CompletableDeferred<Unit>()
        val successStarted = CompletableDeferred<Unit>()
        val successJob = launch {
            loadNewSessionWorkflows(
                hostId = "host-b",
                isCurrent = { activeHostId == "host-b" },
                currentWorkflows = { workflows },
                currentSelectedWorkflowId = { selectedId },
                fetch = {
                    successStarted.complete(Unit)
                    successGate.await()
                    listOf(entry("wf-b"))
                },
                onWorkflows = {
                    writes++
                    workflows = it
                },
                onSelectedWorkflowId = {
                    selectionWrites++
                    selectedId = it
                },
            )
        }
        try {
            successStarted.await()
            activeHostId = "host-c"
            successGate.complete(Unit)
            successJob.join()
        } finally {
            successGate.complete(Unit)
            successJob.cancel()
        }
        assertEquals(0, writes)
        assertEquals(0, selectionWrites)
        assertEquals(existing, workflows)
        assertEquals("wf-a", selectedId)

        // 2. Fetch for host-c fails after user already switched away -> writes nothing.
        val failGate = CompletableDeferred<Unit>()
        val failStarted = CompletableDeferred<Unit>()
        val failJob = launch {
            loadNewSessionWorkflows(
                hostId = "host-c",
                isCurrent = { activeHostId == "host-c" },
                currentWorkflows = { workflows },
                currentSelectedWorkflowId = { selectedId },
                fetch = {
                    failStarted.complete(Unit)
                    failGate.await()
                    throw HostRpcException("timeout", "Timed out")
                },
                onWorkflows = {
                    writes++
                    workflows = it
                },
                onSelectedWorkflowId = {
                    selectionWrites++
                    selectedId = it
                },
            )
        }
        try {
            failStarted.await()
            activeHostId = "host-a"
            failGate.complete(Unit)
            failJob.join()
        } finally {
            failGate.complete(Unit)
            failJob.cancel()
        }
        assertEquals(0, writes)
        assertEquals(0, selectionWrites)
        assertEquals(existing, workflows)

        // 3. Coroutine cancelled mid-fetch (e.g. leaving the screen) -> runCatchingActive does not write failure.
        val cancelGate = CompletableDeferred<Unit>()
        val cancelStarted = CompletableDeferred<Unit>()
        val cancelJob = launch {
            loadNewSessionWorkflows(
                hostId = "host-d",
                isCurrent = { true },
                currentWorkflows = { workflows },
                currentSelectedWorkflowId = { selectedId },
                fetch = {
                    cancelStarted.complete(Unit)
                    cancelGate.await()
                    listOf(entry("wf-d"))
                },
                onWorkflows = {
                    writes++
                    workflows = it
                },
                onSelectedWorkflowId = {
                    selectionWrites++
                    selectedId = it
                },
            )
        }
        try {
            cancelStarted.await()
            cancelJob.cancelAndJoin()
        } finally {
            cancelGate.complete(Unit)
            cancelJob.cancel()
        }
        assertEquals(0, writes)
        assertEquals(0, selectionWrites)
        assertEquals(existing, workflows)
    }
}
