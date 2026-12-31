package com.anzhiyu.yuyucode.kit.model

import java.io.File
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.approveWorkflow
import com.anzhiyu.yuyucode.kit.client.keepMyWorkflow
import com.anzhiyu.yuyucode.kit.client.undoWorkflowApprove
import com.anzhiyu.yuyucode.kit.client.workflow
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class WorkflowVersionReviewTest {

    private fun workflowJson(
        name: String = "Ship",
        stepsJson: String = """
            [
              {
                "id": "plan",
                "name": "Plan",
                "prompt": "Write the plan.",
                "by": "agent",
                "handIn": "note",
                "outcomes": [{ "name": "Done", "to": [], "end": "done" }],
                "youReview": true,
                "reviewOf": [],
                "tools": { "mcp": [], "skills": [] }
              }
            ]
        """.trimIndent(),
    ): String = """
        {
          "format": 2,
          "name": "$name",
          "description": "Ship releases.",
          "locales": {},
          "sendBackLimit": 3,
          "steps": $stepsJson
        }
    """.trimIndent()

    private fun entryJson(
        approval: String = "approved",
        hash: String = "hash-current",
        workflow: String? = workflowJson(),
        pendingJson: String? = null,
        replacedCopy: String? = null,
    ): String {
        val pendingField = if (pendingJson != null) """, "pending": $pendingJson""" else ""
        val copyField = if (replacedCopy != null) """, "replacedCopy": "$replacedCopy"""" else ""
        return """
            {
              "id": "ship",
              "source": "community",
              "workflow": ${workflow ?: "null"},
              "name": "Ship",
              "problems": [],
              "approval": "$approval",
              "hash": "$hash",
              "origin": {
                "kind": "community",
                "listingId": "wf-ship",
                "version": "1.0.0",
                "handle": "yuyu",
                "slug": "ship"
              },
              "file": "/workflows/ship.yaml",
              "pins": { "plan": { "agentId": "claude-code", "model": null, "effort": null } },
              "enabled": true
              $pendingField
              $copyField
            }
        """.trimIndent()
    }

    private fun pendingMetaJson(
        hash: String = "hash-v2",
        version: String? = "2.0.0",
        edited: Boolean? = false,
        keepable: Boolean? = true,
    ): String {
        val versionPart = if (version != null) """"$version"""" else "null"
        val editedPart = if (edited != null) """, "edited": $edited""" else ""
        val keepablePart = if (keepable != null) """, "keepable": $keepable""" else ""
        return """{ "hash": "$hash", "version": $versionPart, "at": 2000 $editedPart $keepablePart }"""
    }

    private fun pendingReadJson(
        hash: String = "hash-v2",
        version: String? = "2.0.0",
        edited: Boolean? = false,
        keepable: Boolean? = true,
        text: String = "name: Ship v2\\n",
        workflow: String? = workflowJson(
            name = "Ship v2",
            stepsJson = """
                [
                  {
                    "id": "plan",
                    "name": "Plan",
                    "prompt": "Write a tighter plan.",
                    "by": "agent",
                    "handIn": "note",
                    "outcomes": [{ "name": "Done", "to": [], "end": "done" }],
                    "youReview": true,
                    "reviewOf": [],
                    "tools": { "mcp": [], "skills": [] }
                  },
                  {
                    "id": "deploy",
                    "name": "Deploy",
                    "prompt": "Deploy safely.",
                    "by": "agent",
                    "handIn": "note",
                    "outcomes": [{ "name": "Done", "to": [], "end": "done" }],
                    "youReview": false,
                    "reviewOf": [],
                    "tools": { "mcp": ["github"], "skills": ["release"] }
                  }
                ]
            """.trimIndent(),
        ),
        problemsJson: String? = "[]",
    ): String {
        val versionPart = if (version != null) """"$version"""" else "null"
        val editedPart = if (edited != null) """, "edited": $edited""" else ""
        val keepablePart = if (keepable != null) """, "keepable": $keepable""" else ""
        val problemsPart = if (problemsJson != null) """, "problems": $problemsJson""" else ""
        return """
            {
              "hash": "$hash",
              "version": $versionPart,
              "at": 2000,
              "text": "$text",
              "workflow": ${workflow ?: "null"}
              $editedPart
              $keepablePart
              $problemsPart
            }
        """.trimIndent()
    }

    @Test
    fun `approving pending version sends pending hash not active hash and supports undo`() = runTest {
        val channel = FixtureChannel()
            .respondJson(
                "workflows.read",
                """
                {
                  "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-v2", edited = true, keepable = true))},
                  "text": "name: Ship v1\n",
                  "approved": null,
                  "pending": ${pendingReadJson(hash = "hash-v2", edited = true, keepable = true)}
                }
                """.trimIndent(),
            )
            .respondJson(
                "workflows.approve",
                entryJson(hash = "hash-v2", pendingJson = "null", replacedCopy = "copy-42"),
            )
            .respondJson(
                "workflows.undoApprove",
                entryJson(hash = "hash-current", pendingJson = pendingMetaJson(hash = "hash-v2", edited = true, keepable = true)),
            )

        val client = HostClient(channel)
        val file = client.workflow("ship")
        val decision = WorkflowVersionReviewPolicy.evaluate(
            expectedHash = "hash-v2",
            file = file,
            isOnline = true,
            isBusy = false,
            isPaused = false,
            readError = null,
        )
        assertTrue(decision.canApprove)
        assertEquals("hash-v2", decision.approveHash)
        assertNotEquals(file.entry.hash, decision.approveHash)
        assertTrue(WorkflowVersionReviewPolicy.verifyBeforeApprovePending("hash-v2", file.entry, file, true))

        val approved = client.approveWorkflow("ship", decision.approveHash!!)
        assertEquals("hash-v2", approved.hash)
        assertNull(approved.pending)
        assertEquals("copy-42", approved.replacedCopy)

        val undone = client.undoWorkflowApprove("ship", "copy-42")
        assertEquals("hash-current", undone.hash)
        assertEquals("hash-v2", undone.pending?.hash)

        assertEquals(listOf("workflows.read", "workflows.approve", "workflows.undoApprove"), channel.recorded.map { it.method })
        assertEquals(JsonPrimitive("hash-v2"), channel.recorded[1].params["hash"])
        assertEquals(JsonPrimitive("copy-42"), channel.recorded[2].params["copyId"])
    }

    @Test
    fun `conflict rejects stale hash and reloads new version without auto-resending`() = runTest {
        var reads = 0
        val channel = FixtureChannel()
            .handle("workflows.read") {
                reads++
                val stagedHash = if (reads == 1) "hash-v2" else "hash-v3"
                val version = if (reads == 1) "2.0.0" else "2.0.1"
                YuyuJson.parseToJsonElement(
                    """
                    {
                      "entry": ${entryJson(pendingJson = pendingMetaJson(hash = stagedHash, version = version))},
                      "text": "name: Ship v1\n",
                      "pending": ${pendingReadJson(hash = stagedHash, version = version)}
                    }
                    """.trimIndent(),
                )
            }
            .fail("workflows.approve", "conflict", "The file changed since you saw it.")

        val client = HostClient(channel)
        val firstFile = client.workflow("ship")
        val firstDecision = WorkflowVersionReviewPolicy.evaluate("hash-v2", firstFile, true, false, false, null)
        assertEquals("hash-v2", firstDecision.approveHash)

        var sawConflict = false
        try {
            client.approveWorkflow("ship", firstDecision.approveHash!!)
        } catch (err: HostRpcException) {
            sawConflict = err.code == "conflict"
        }
        assertTrue(sawConflict)
        assertEquals(1, channel.recorded.count { it.method == "workflows.approve" })

        val reloaded = client.workflow("ship")
        assertFalse(WorkflowVersionReviewPolicy.verifyBeforeApprovePending("hash-v2", reloaded.entry, reloaded, true))
        val pausedReload = WorkflowVersionReviewPolicy.evaluate("hash-v2", reloaded, true, false, true, null)
        assertTrue(pausedReload.changedWhileOpening)
        assertFalse(pausedReload.canApprove)

        val settledReload = WorkflowVersionReviewPolicy.evaluate("hash-v3", reloaded, true, false, false, null)
        assertTrue(settledReload.canApprove)
        assertEquals("hash-v3", settledReload.approveHash)
    }

    @Test
    fun `edited and keepable offers keepMine and sends keepMine rpc`() = runTest {
        val channel = FixtureChannel()
            .respondJson(
                "workflows.read",
                """
                {
                  "entry": ${entryJson(hash = "hash-mine", pendingJson = pendingMetaJson(hash = "hash-up", edited = true, keepable = true))},
                  "text": "name: Mine\n",
                  "pending": ${pendingReadJson(hash = "hash-up", edited = true, keepable = true)}
                }
                """.trimIndent(),
            )
            .respondJson("workflows.keepMine", entryJson(hash = "hash-mine", pendingJson = "null"))

        val client = HostClient(channel)
        val file = client.workflow("ship")
        val decision = WorkflowVersionReviewPolicy.evaluate("hash-up", file, true, false, false, null)
        assertTrue(decision.choosesVersion)
        assertTrue(decision.canApprove)
        assertTrue(decision.canKeepMine)
        assertEquals("hash-up", decision.keepMineHash)
        assertEquals(WorkflowVersionReviewPolicy.BannerKind.Edited, WorkflowVersionReviewPolicy.bannerKind(file.entry.pending!!))
        assertEquals(WorkflowVersionReviewPolicy.EditNoteKind.COPY_KEPT_UNDOABLE, WorkflowVersionReviewPolicy.editNoteKind(file.pending!!))

        val kept = client.keepMyWorkflow("ship", decision.keepMineHash!!)
        assertNull(kept.pending)
        assertEquals("workflows.keepMine", channel.lastRequest?.method)
        assertEquals(JsonPrimitive("hash-up"), channel.lastRequest?.params?.get("hash"))
    }

    @Test
    fun `edited omitted and keepable false hides keepMine and warns may replace edits`() {
        val file = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-v2", edited = null, keepable = false))},
              "text": "name: Ship v1\n",
              "pending": ${pendingReadJson(hash = "hash-v2", edited = null, keepable = false)}
            }
            """.trimIndent(),
        )
        val decision = WorkflowVersionReviewPolicy.evaluate("hash-v2", file, true, false, false, null)
        assertFalse(decision.choosesVersion)
        assertFalse(decision.canKeepMine)
        assertNull(decision.keepMineHash)
        assertTrue(decision.canApprove)
        assertEquals(WorkflowVersionReviewPolicy.EditNoteKind.MAY_REPLACE_EDITS, WorkflowVersionReviewPolicy.editNoteKind(file.pending!!))
        assertEquals(WorkflowVersionReviewPolicy.BannerKind.Named("2.0.0"), WorkflowVersionReviewPolicy.bannerKind(file.entry.pending!!))
    }

    @Test
    fun `unreadable or problematic pending blocks approval`() {
        val unreadableWf = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-bad"))},
              "text": "name: Ship v1\n",
              "pending": ${pendingReadJson(hash = "hash-bad", workflow = null)}
            }
            """.trimIndent(),
        )
        val d1 = WorkflowVersionReviewPolicy.evaluate("hash-bad", unreadableWf, true, false, false, null)
        assertTrue(d1.unreadable)
        assertFalse(d1.canApprove)
        assertNull(d1.approveHash)

        val withProblems = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-prob"))},
              "text": "name: Ship v1\n",
              "pending": ${pendingReadJson(hash = "hash-prob", problemsJson = """[{"at":"steps[0].tools.mcp[0]","message":"Missing MCP"}]""")}
            }
            """.trimIndent(),
        )
        val d2 = WorkflowVersionReviewPolicy.evaluate("hash-prob", withProblems, true, false, false, null)
        assertFalse(d2.unreadable)
        assertEquals(1, d2.problems.size)
        assertFalse(d2.canApprove)
        assertNull(d2.approveHash)

        val corruptProblems = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-corrupt"))},
              "text": "name: Ship v1\n",
              "pending": ${pendingReadJson(hash = "hash-corrupt", problemsJson = "\"bad\"")}
            }
            """.trimIndent(),
        )
        val d3 = WorkflowVersionReviewPolicy.evaluate("hash-corrupt", corruptProblems, true, false, false, null)
        assertTrue(corruptProblems.pending?.unreadablePayload == true)
        assertTrue(d3.unreadable)
        assertFalse(d3.canApprove)

        val offline = WorkflowVersionReviewPolicy.evaluate(
            expectedHash = "hash-v2",
            file = YuyuJson.decodeFromString<WorkflowFile>(
                """
                {
                  "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-v2", edited = true, keepable = true))},
                  "text": "name: Ship v1\n",
                  "pending": ${pendingReadJson(hash = "hash-v2", edited = true, keepable = true)}
                }
                """.trimIndent(),
            ),
            isOnline = false,
            isBusy = false,
            isPaused = false,
            readError = null,
        )
        assertFalse(offline.canApprove)
        assertFalse(offline.canKeepMine)
    }

    @Test
    fun `unapproved current and staged pending never mix hashes`() {
        val file = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(approval = "changed", hash = "hash-current-unapproved", pendingJson = pendingMetaJson(hash = "hash-upstream-v2", edited = true, keepable = true))},
              "text": "name: Edited\n",
              "pending": ${pendingReadJson(hash = "hash-upstream-v2", edited = true, keepable = true)}
            }
            """.trimIndent(),
        )
        val currentHash = WorkflowVersionReviewPolicy.currentApprovalHash(file.entry)
        val pendingDecision = WorkflowVersionReviewPolicy.evaluate("hash-upstream-v2", file, true, false, false, null)
        assertEquals("hash-current-unapproved", currentHash)
        assertEquals("hash-upstream-v2", pendingDecision.approveHash)
        assertNotEquals(currentHash, pendingDecision.approveHash)
        assertFalse(WorkflowVersionReviewPolicy.verifyBeforeApprovePending("hash-current-unapproved", file.entry, file, true))
    }

    @Test
    fun `older host and malformed pending values decode cleanly without breaking list or read`() {
        val older = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = null)},
              "text": "name: Legacy\n"
            }
            """.trimIndent(),
        )
        assertNull(older.entry.pending)
        assertNull(older.pending)
        assertFalse(older.entry.choosesVersion)

        val badPendings = listOf(
            """"bad"""",
            """{ "hash": "h2", "edited": "yes" }""",
            """{ "hash": "h2", "keepable": 1 }""",
            """{ "hash": "", "keepable": true }""",
        )
        for (bad in badPendings) {
            val decoded = YuyuJson.decodeFromString<WorkflowEntry>(entryJson(pendingJson = bad))
            assertEquals("ship", decoded.id)
            assertNull(decoded.pending)
        }

        val badRead = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "h2"))},
              "text": "name: Active\n",
              "pending": { "hash": "h2", "text": 123 }
            }
            """.trimIndent(),
        )
        assertEquals("name: Active\n", badRead.text)
        assertNull(badRead.pending)
        val badDecision = WorkflowVersionReviewPolicy.evaluate("h2", badRead, true, false, false, null)
        assertTrue(badDecision.unreadable)
        assertFalse(badDecision.canApprove)
    }

    @Test
    fun `version diff summarizes steps prompts tools review gates hosts and pins`() {
        val prev = Workflow(
            format = 2,
            name = "Ship",
            steps = listOf(
                WorkflowStep(
                    id = "plan",
                    name = "Plan",
                    prompt = "Old plan.",
                    by = StepBy.AGENT,
                    youReview = true,
                    tools = StepTools(mcp = listOf("docs"), skills = emptyList()),
                ),
                WorkflowStep(id = "legacy", name = "Legacy", by = StepBy.YOU),
            ),
        )
        val next = Workflow(
            format = 2,
            name = "Ship",
            steps = listOf(
                WorkflowStep(
                    id = "plan",
                    name = "Plan",
                    prompt = "New plan.",
                    by = StepBy.AGENT,
                    youReview = false,
                    tools = StepTools(mcp = listOf("docs", "github"), skills = listOf("release")),
                    host = "build-box",
                ),
                WorkflowStep(id = "confirm", name = "Confirm", prompt = "Confirm release.", by = StepBy.YOU),
            ),
        )

        val diff = WorkflowVersionDiff.compute(
            current = prev,
            next = next,
            pins = mapOf(
                "plan" to StepPick("claude-code"),
                "legacy" to StepPick("codex"),
            ),
        )
        assertTrue(diff.hasBaseline)
        assertEquals(listOf("confirm"), diff.stepsAdded.map { it.id })
        assertEquals(listOf("legacy"), diff.stepsRemoved.map { it.id })
        assertEquals(listOf("plan"), diff.stepsModified.map { it.id })
        assertTrue(diff.promptChanged)
        assertEquals(listOf("github"), diff.toolsAddedMcp)
        assertEquals(listOf("release"), diff.toolsAddedSkills)
        assertTrue(diff.reviewGateRemoved)
        assertTrue(diff.remoteHostChanged)
        assertEquals(listOf("confirm"), diff.confirmationStepIds)
        assertEquals(listOf("plan"), diff.pinsKept)
        assertEquals(listOf("legacy"), diff.pinsDropped)
        assertNotNull(WorkflowVersionDiff.normalizedHost("build-box"))
        assertNull(WorkflowVersionDiff.normalizedHost("local"))
    }

    @Test
    fun `malformed edited or replacedCopy on one entry does not break neighboring list entries`() = runTest {
        val listPayload = """
            [
              ${entryJson(hash = "h1", pendingJson = pendingMetaJson(hash = "hp1"))},
              {
                "id": "bad-edited-obj",
                "source": "community",
                "workflow": ${workflowJson(name = "Bad Edited")},
                "name": "Bad Edited",
                "problems": [],
                "approval": "approved",
                "hash": "h2",
                "pins": {},
                "enabled": true,
                "edited": { "unexpected": true },
                "replacedCopy": ["bad-array"]
              },
              {
                "id": "bad-edited-str",
                "source": "community",
                "workflow": ${workflowJson(name = "Bad String")},
                "name": "Bad String",
                "problems": [],
                "approval": "approved",
                "hash": "h3",
                "pins": {},
                "enabled": true,
                "edited": "true",
                "replacedCopy": 123
              },
              {
                "id": "clean-neighbor",
                "source": "community",
                "workflow": ${workflowJson(name = "Clean Neighbor")},
                "name": "Clean Neighbor",
                "problems": [],
                "approval": "approved",
                "hash": "h4",
                "pins": {},
                "enabled": true,
                "edited": true,
                "replacedCopy": "copy-7"
              }
            ]
        """.trimIndent()

        val directList = YuyuJson.decodeFromString<List<WorkflowEntry>>(listPayload)
        assertEquals(listOf("ship", "bad-edited-obj", "bad-edited-str", "clean-neighbor"), directList.map { it.id })
        assertNull(directList[1].edited)
        assertNull(directList[1].replacedCopy)
        assertNull(directList[2].edited)
        assertNull(directList[2].replacedCopy)
        assertEquals(true, directList[3].edited)
        assertEquals("copy-7", directList[3].replacedCopy)

        val channel = FixtureChannel()
            .respondJson("workflows.list", listPayload)
        val client = HostClient(channel)
        val rpcList = client.workflows()
        assertEquals(4, rpcList.size)
        assertEquals("clean-neighbor", rpcList.last().id)
    }

    @Test
    fun `incomplete staged workflow payloads block both approve and keep-mine and duplicate current ids stay safe`() {
        val badWorkflows = listOf(
            """{ "name": "Name Only" }""",
            """{ "format": 2, "name": "Empty", "sendBackLimit": 3, "steps": [] }""",
            """{ "format": 2, "name": "Minimal Step", "sendBackLimit": 3, "steps": [{ "id": "plan", "name": "Plan" }] }""",
            workflowJson(stepsJson = """[{ "id": "   ", "name": "Blank", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] } }]"""),
            workflowJson(stepsJson = """[
                { "id": "dup", "name": "First", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] } },
                { "id": "dup", "name": "Second", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": false, "tools": { "mcp": [], "skills": [] } }
            ]"""),
            workflowJson(stepsJson = """[{ "id": "plan", "name": "Plan", "prompt": "Do", "by": "robot", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] } }]"""),
            workflowJson(stepsJson = """[{ "id": "plan", "name": "Plan", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": ["github", 123], "skills": [] } }]"""),
            workflowJson(stepsJson = """[{ "id": "plan", "name": "Plan", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] }, "permission": { "cap": "auto" } }]"""),
            workflowJson(stepsJson = """[{ "id": "plan", "name": "Plan", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] }, "permission": "full-access" }]"""),
            workflowJson(stepsJson = """[{ "id": "plan", "name": "Plan", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] }, "allowedPaths": "src/**" }]"""),
            workflowJson(stepsJson = """[{ "id": "plan", "name": "Plan", "prompt": "Do", "by": "agent", "handIn": "note", "outcomes": [], "youReview": true, "tools": { "mcp": [], "skills": [] }, "allowedPaths": ["src/**", 42] }]"""),
        )

        for (badWf in badWorkflows) {
            val file = YuyuJson.decodeFromString<WorkflowFile>(
                """
                {
                  "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-v2", edited = true, keepable = true))},
                  "text": "name: Ship\n",
                  "pending": {
                    "hash": "hash-v2",
                    "version": "2.0.0",
                    "at": 2000,
                    "edited": true,
                    "keepable": true,
                    "text": "name: Ship v2\n",
                    "workflow": $badWf,
                    "problems": []
                  }
                }
                """.trimIndent(),
            )
            assertNotNull(file.pending)
            assertTrue(file.pending!!.unreadablePayload)
            assertFalse(file.pending!!.isApprovable)
            val decision = WorkflowVersionReviewPolicy.evaluate("hash-v2", file, true, false, false, null)
            assertTrue(decision.incomplete)
            assertTrue(decision.unreadable)
            assertFalse(decision.canApprove)
            assertFalse(decision.canKeepMine)
            assertNull(decision.approveHash)
            assertNull(decision.keepMineHash)
            assertFalse(WorkflowVersionReviewPolicy.verifyBeforeApprovePending("hash-v2", file.entry, file, true))
        }

        // Optional descriptive fields omitted (description, locales, hint, version) stay readable and approvable.
        val minimalPendingMeta = """{ "hash": "hash-min", "at": 2000, "edited": false, "keepable": false }"""
        val minimalFile = YuyuJson.decodeFromString<WorkflowFile>(
            """
            {
              "entry": ${entryJson(pendingJson = minimalPendingMeta)},
              "text": "name: Ship\n",
              "pending": {
                "hash": "hash-min",
                "at": 2000,
                "edited": false,
                "keepable": false,
                "text": "name: Ship minimal\n",
                "workflow": {
                  "format": 2,
                  "name": "Ship minimal",
                  "sendBackLimit": 3,
                  "steps": [
                    {
                      "id": "plan",
                      "name": "Plan",
                      "prompt": "Draft plan.",
                      "by": "agent",
                      "handIn": "note",
                      "outcomes": [{ "name": "Done", "to": [], "end": "done" }],
                      "youReview": true,
                      "reviewOf": [],
                      "tools": { "mcp": [], "skills": [] },
                      "permission": "ask",
                      "allowedPaths": ["src/**"]
                    }
                  ]
                },
                "problems": []
              }
            }
            """.trimIndent(),
        )
        val minimalDecision = WorkflowVersionReviewPolicy.evaluate("hash-min", minimalFile, true, false, false, null)
        assertFalse(minimalDecision.incomplete)
        assertFalse(minimalDecision.unreadable)
        assertTrue(minimalDecision.canApprove)

        // Duplicate step IDs in the CURRENT workflow stay safe during diff computation.
        val dupCurrent = Workflow(
            format = 2,
            name = "Old",
            steps = listOf(
                WorkflowStep(id = "old-dup", name = "Old 1"),
                WorkflowStep(id = "old-dup", name = "Old 2"),
            ),
        )
        val cleanNext = Workflow(
            format = 2,
            name = "New",
            steps = listOf(WorkflowStep(id = "fresh", name = "Fresh", prompt = "Do")),
        )
        val diff = WorkflowVersionDiff.compute(current = dupCurrent, next = cleanNext)
        assertEquals(listOf("old-dup"), diff.stepsRemoved.map { it.id })
        assertEquals(listOf("fresh"), diff.stepsAdded.map { it.id })
    }

    private fun loadPendingSamples(): JsonObject {
        val text = WorkflowVersionReviewTest::class.java.getResourceAsStream("/workflow-pending-samples.json")
            ?.bufferedReader()
            ?.use { it.readText() }
            ?: listOf(
                File("../../src/shared/yuyu/workflow-pending-samples.json"),
                File("../../../src/shared/yuyu/workflow-pending-samples.json"),
            ).firstOrNull { it.isFile }?.readText()
            ?: error("workflow-pending-samples.json fixture not found")
        return YuyuJson.parseToJsonElement(text).jsonObject
    }

    private fun mutateJson(
        node: JsonElement,
        path: JsonArray,
        index: Int,
        op: String,
        value: JsonElement?,
    ): JsonElement {
        val segment = path[index].jsonPrimitive
        if (index == path.lastIndex) {
            val obj = node.jsonObject.toMutableMap()
            val key = segment.content
            if (op == "delete") {
                obj.remove(key)
            } else {
                obj[key] = value ?: JsonNull
            }
            return JsonObject(obj)
        }
        return if (segment.isString) {
            val obj = node.jsonObject.toMutableMap()
            val key = segment.content
            obj[key] = mutateJson(obj.getValue(key), path, index + 1, op, value)
            JsonObject(obj)
        } else {
            val arr = node.jsonArray.toMutableList()
            val idx = segment.int
            arr[idx] = mutateJson(arr[idx], path, index + 1, op, value)
            JsonArray(arr)
        }
    }

    @Test
    fun `shared pending workflow samples enforce identical approve and keep-mine decisions`() {
        val fixture = loadPendingSamples()
        val validItems = fixture.getValue("valid").jsonArray
        val invalidItems = fixture.getValue("invalid").jsonArray
        assertTrue(validItems.size >= 2)
        assertTrue(invalidItems.isNotEmpty())

        val bases = LinkedHashMap<String, JsonElement>()
        for (rawItem in validItems) {
            val item = rawItem.jsonObject
            val id = item.getValue("id").jsonPrimitive.content
            val wfEl = item.getValue("workflow")
            bases[id] = wfEl
            val wfJson = YuyuJson.encodeToString(wfEl)
            val file = YuyuJson.decodeFromString<WorkflowFile>(
                """
                {
                  "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-$id", edited = true, keepable = true))},
                  "text": "name: Ship\n",
                  "pending": {
                    "hash": "hash-$id",
                    "version": "2.0.0",
                    "at": 2000,
                    "edited": true,
                    "keepable": true,
                    "text": "name: Ship v2\n",
                    "workflow": $wfJson,
                    "problems": []
                  }
                }
                """.trimIndent(),
            )
            assertNotNull(file.pending, "valid sample $id should parse")
            assertFalse(file.pending!!.unreadablePayload, "valid sample $id must not flag unreadablePayload")
            assertTrue(file.pending!!.isApprovable, "valid sample $id must be approvable")
            val decision = WorkflowVersionReviewPolicy.evaluate("hash-$id", file, true, false, false, null)
            assertFalse(decision.incomplete, "valid sample $id must not be incomplete")
            assertFalse(decision.unreadable, "valid sample $id must not be unreadable")
            assertTrue(decision.canApprove, "valid sample $id must allow approve")
            assertTrue(decision.canKeepMine, "valid sample $id must allow keep-mine")
            assertTrue(WorkflowVersionReviewPolicy.verifyBeforeApprovePending("hash-$id", file.entry, file, true))
        }

        for (rawItem in invalidItems) {
            val item = rawItem.jsonObject
            val id = item.getValue("id").jsonPrimitive.content
            val baseId = item.getValue("base").jsonPrimitive.content
            val path = item.getValue("path").jsonArray
            val op = item.getValue("op").jsonPrimitive.content
            val mutated = mutateJson(bases.getValue(baseId), path, 0, op, item["value"])
            val wfJson = YuyuJson.encodeToString(mutated)
            val file = YuyuJson.decodeFromString<WorkflowFile>(
                """
                {
                  "entry": ${entryJson(pendingJson = pendingMetaJson(hash = "hash-$id", edited = true, keepable = true))},
                  "text": "name: Ship\n",
                  "pending": {
                    "hash": "hash-$id",
                    "version": "2.0.0",
                    "at": 2000,
                    "edited": true,
                    "keepable": true,
                    "text": "name: Ship v2\n",
                    "workflow": $wfJson,
                    "problems": []
                  }
                }
                """.trimIndent(),
            )
            assertNotNull(file.pending, "invalid sample $id should keep pending metadata")
            assertTrue(file.pending!!.unreadablePayload, "invalid sample $id must flag unreadablePayload")
            assertFalse(file.pending!!.isApprovable, "invalid sample $id must not be approvable")
            val decision = WorkflowVersionReviewPolicy.evaluate("hash-$id", file, true, false, false, null)
            assertTrue(decision.incomplete, "invalid sample $id must be incomplete")
            assertTrue(decision.unreadable, "invalid sample $id must be unreadable")
            assertFalse(decision.canApprove, "invalid sample $id must block approve")
            assertFalse(decision.canKeepMine, "invalid sample $id must block keep-mine")
            assertNull(decision.approveHash)
            assertNull(decision.keepMineHash)
            assertFalse(WorkflowVersionReviewPolicy.verifyBeforeApprovePending("hash-$id", file.entry, file, true))
        }

        // Direct model construction enforces format, sendBackLimit, handIn, and reviewOf.
        val validStep = WorkflowStep(
            id = "plan",
            name = "Plan",
            prompt = "Draft plan.",
            by = StepBy.AGENT,
            handIn = HandIn.NOTE,
            reviewOf = emptyList(),
        )
        val validWorkflow = Workflow(format = 2, name = "Ship", sendBackLimit = 3, steps = listOf(validStep))
        assertTrue(PendingWorkflowRead.isCompleteWorkflow(validWorkflow))
        assertFalse(PendingWorkflowRead.isCompleteWorkflow(validWorkflow.copy(format = 0)))
        assertFalse(PendingWorkflowRead.isCompleteWorkflow(validWorkflow.copy(format = 3)))
        assertFalse(PendingWorkflowRead.isCompleteWorkflow(validWorkflow.copy(sendBackLimit = 0)))
        assertFalse(PendingWorkflowRead.isCompleteWorkflow(validWorkflow.copy(sendBackLimit = -1)))
        assertFalse(PendingWorkflowRead.isCompleteWorkflow(validWorkflow.copy(steps = listOf(validStep.copy(handIn = HandIn.UNKNOWN)))))
        assertFalse(PendingWorkflowRead.isCompleteWorkflow(validWorkflow.copy(steps = listOf(validStep.copy(reviewOf = listOf("   "))))))
    }
}
