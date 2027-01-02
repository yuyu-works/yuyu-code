package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.WorkflowOrigin
import com.anzhiyu.yuyucode.kit.model.WorkflowProblem
import com.anzhiyu.yuyucode.kit.model.WorkflowSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class WorkflowRemovalTest {
    private val broken = WorkflowEntry(
        id = "ship", name = "Ship", source = WorkflowSource.USER, approval = WorkflowApproval.PENDING,
        hash = "a".repeat(64), file = "/workflows/ship.yaml", problems = listOf(WorkflowProblem("", "Bad YAML")),
    )
    private val valid = broken.copy(workflow = Workflow(name = "Ship"), problems = emptyList())
    private val removal = WorkflowRemoval("desk", broken)
    private val channel = FixtureChannel()
    private val client = HostClient(channel)

    @Test
    fun changedFileOrComputerCancelsConfirmation() = runBlocking {
        for (entry in listOf(broken.copy(file = "/other/ship.yaml"), broken.copy(hash = "b".repeat(64)), valid)) {
            assertEquals(WorkflowRemoval.Outcome.CHANGED, removal.confirm(client, "desk", entry))
        }
        assertEquals(WorkflowRemoval.Outcome.CHANGED, removal.confirm(client, "other", broken))
        assertTrue(channel.recorded.isEmpty())
    }

    @Test
    fun exactFileAndRemainingControlNavigation() = runBlocking {
        assertTrue(WorkflowRemoval.canRemove(broken))
        assertFalse(WorkflowRemoval.canRemove(broken, supportsBrokenRemoval = false))
        for (remaining in listOf(true, false)) {
            channel.clearRecorded()
            channel.respond("workflows.removeBroken", buildJsonObject { put("remaining", remaining) })
            val expected = if (remaining) WorkflowRemoval.Outcome.REFRESH else WorkflowRemoval.Outcome.DISMISS
            assertEquals(expected, removal.confirm(client, "desk", broken))
            val request = channel.recorded.single()
            assertEquals("workflows.removeBroken", request.method)
            assertEquals(buildJsonObject {
                put("workflowId", "ship")
                put("file", "/workflows/ship.yaml")
                put("hash", "a".repeat(64))
            }, request.params)
        }
    }

    @Test
    fun lostReplyRetryAndOldHostNeverDeleteById() = runBlocking {
        channel.fail("workflows.removeBroken", "host_restarted")
        assertTrue(runCatching { removal.confirm(client, "desk", broken) }.isFailure)
        channel.respondOk("workflows.removeBroken")
        assertTrue(runCatching { removal.confirm(client, "desk", broken) }.isFailure)
        channel.fail("workflows.removeBroken", "conflict")
        assertEquals(WorkflowRemoval.Outcome.CHANGED, removal.confirm(client, "desk", broken))
        channel.fail("workflows.removeBroken", "unknown_method")
        val refusal = removal.confirm(client, "desk", broken)
        assertEquals(WorkflowRemoval.Outcome.ON_COMPUTER, refusal)
        assertEquals(
            WorkflowRemoval.Availability.ON_COMPUTER,
            WorkflowRemoval.availability(broken, supportsBrokenRemoval = refusal != WorkflowRemoval.Outcome.ON_COMPUTER),
        )
        assertEquals(List(4) { "workflows.removeBroken" }, channel.recorded.map { it.method })
        assertEquals(1, channel.recorded.map { it.params }.distinct().size)
    }

    @Test
    fun missingIdentityAndPluginAreProtected() = runBlocking {
        val source = """
            "id":"ship","name":"Ship","source":"plugin","approval":"approved","enabled":true,
            "origin":{"kind":"plugin","pluginId":"build","name":"Ship","plugin":"Build"},
            "file":"/workflows/ship.yaml","hash":"${broken.hash}"
        """.trimIndent()
        val plugin = YuyuJson.decodeFromString<WorkflowEntry>(
            """{$source,"workflow":{"format":2,"name":"Ship","steps":[{"id":"plan","name":"Plan","prompt":"Plan","by":"agent"}]}}""",
        )
        assertTrue(plugin.usable)
        val brokenPlugin = YuyuJson.decodeFromString<WorkflowEntry>(
            """{$source,"workflow":null,"problems":[{"at":"","message":"Bad YAML"}]}""",
        )
        val hidden = listOf(
            plugin, brokenPlugin, valid.copy(plugin = "owner"), broken.copy(plugin = "owner"),
            broken.copy(origin = WorkflowOrigin.Unknown), broken.copy(source = WorkflowSource.OFFICIAL),
            broken.copy(problems = emptyList()),
            broken.copy(problems = listOf(WorkflowProblem("", "Gone", "workflowFile.fileGone"))),
        )
        val onComputer = listOf(broken.copy(hash = ""), broken.copy(file = null), broken.copy(file = "ship.yaml"))
        for (entry in hidden) {
            assertEquals(WorkflowRemoval.Availability.HIDDEN, WorkflowRemoval.availability(entry))
            assertEquals(WorkflowRemoval.Availability.HIDDEN, WorkflowRemoval.availability(entry, supportsBrokenRemoval = false))
        }
        for (entry in onComputer) {
            assertEquals(WorkflowRemoval.Availability.ON_COMPUTER, WorkflowRemoval.availability(entry))
        }
        for (entry in hidden + onComputer) {
            assertFalse(WorkflowRemoval.canRemove(entry))
            val result = WorkflowRemoval("desk", entry).confirm(client, "desk", entry)
            assertEquals(WorkflowRemoval.Outcome.ON_COMPUTER, result)
        }
        assertTrue(channel.recorded.isEmpty())
    }

    @Test
    fun readableWorkflowStillUsesWholeRemoval() = runBlocking {
        assertTrue(WorkflowRemoval.canRemove(valid, supportsBrokenRemoval = false))
        channel.respondOk("workflows.remove")
        val result = WorkflowRemoval("desk", valid).confirm(client, "desk", valid)
        assertEquals(WorkflowRemoval.Outcome.DISMISS, result)
        assertEquals("workflows.remove", channel.recorded.single().method)
        assertEquals(buildJsonObject { put("workflowId", "ship") }, channel.recorded.single().params)
    }
}
