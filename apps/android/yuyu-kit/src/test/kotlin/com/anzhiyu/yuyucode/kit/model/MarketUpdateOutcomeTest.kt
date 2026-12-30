package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class MarketUpdateOutcomeTest {

    private fun pluginJson(extra: String = ""): String {
        val commaExtra = if (extra.isBlank()) "" else ", $extra"
        return """
            {
              "id": "p0123456789ab",
              "source": { "kind": "kettu", "id": "abcdefghij" },
              "revision": "1.2.0",
              "contents": { "name": "release-kit", "title": "Release kit", "version": "1.2.0" }
              $commaExtra
            }
        """.trimIndent()
    }

    private fun workflowEntry(
        version: String,
        approval: WorkflowApproval,
        enabled: Boolean = true,
        pending: WorkflowEntry.PendingVersion? = null,
        workflow: Workflow? = Workflow(name = "Ship"),
        problems: List<WorkflowProblem> = emptyList(),
    ): WorkflowEntry = WorkflowEntry(
        id = "ship",
        source = WorkflowSource.COMMUNITY,
        workflow = workflow,
        name = "Ship",
        problems = problems,
        approval = approval,
        hash = "hash-$version",
        origin = WorkflowOrigin.Community(
            listingId = "wf01234567",
            version = version,
            handle = "pub",
            slug = "ship",
        ),
        enabled = enabled,
        pending = pending,
    )

    @Test
    fun decodesAvailableUpdatePresentAbsentAndMalformed() {
        val present = ModelJson.decodeFromString<InstalledYuyuPlugin>(
            pluginJson(
                """
                "availableUpdate": {
                  "version": "1.3.0",
                  "revision": "1.3.0",
                  "sends": ["chat.send"],
                  "foundAt": 1762000200000
                }
                """.trimIndent(),
            ),
        )
        assertEquals(
            PluginAvailableUpdate(
                version = "1.3.0",
                revision = "1.3.0",
                sends = listOf("chat.send"),
                foundAt = 1762000200000.0,
            ),
            present.availableUpdate,
        )

        val nullVersion = ModelJson.decodeFromString<InstalledYuyuPlugin>(
            pluginJson(""" "availableUpdate": { "version": null, "revision": "sha256:abc", "foundAt": 100 } """),
        )
        assertEquals(
            PluginAvailableUpdate(version = null, revision = "sha256:abc", sends = null, foundAt = 100.0),
            nullVersion.availableUpdate,
        )

        val absent = ModelJson.decodeFromString<InstalledYuyuPlugin>(pluginJson())
        assertNull(absent.availableUpdate)

        val explicitNull = ModelJson.decodeFromString<InstalledYuyuPlugin>(pluginJson(""""availableUpdate": null"""))
        assertNull(explicitNull.availableUpdate)

        val malformedSamples = listOf(
            """"availableUpdate": "1.3.0"""",
            """"availableUpdate": 42""",
            """"availableUpdate": {}""",
            """"availableUpdate": { "revision": "" }""",
            """"availableUpdate": { "revision": 123 }""",
            """"availableUpdate": { "revision": "1.3.0", "version": 123 }""",
            """"availableUpdate": { "revision": "1.3.0", "foundAt": "not-a-number" }""",
            """"availableUpdate": { "revision": "1.3.0", "sends": "bad" }""",
            """"availableUpdate": { "revision": "1.3.0", "sends": [1, 2] }""",
        )
        for (bad in malformedSamples) {
            val decoded = ModelJson.decodeFromString<InstalledYuyuPlugin>(pluginJson(bad))
            assertNull(decoded.availableUpdate, "Expected null availableUpdate for $bad")
        }
    }

    @Test
    fun decodesWorkflowPendingVersionPresentAbsentAndMalformed() {
        val base = """
            {
              "id": "ship",
              "source": "community",
              "name": "Ship",
              "approval": "approved",
              "hash": "h1"
        """.trimIndent()

        val present = ModelJson.decodeFromString<WorkflowEntry>(
            """$base, "pending": { "hash": "h2", "version": "1.1.0", "at": 200 } }""",
        )
        assertEquals(WorkflowEntry.PendingVersion(hash = "h2", version = "1.1.0", at = 200.0), present.pending)

        val absent = ModelJson.decodeFromString<WorkflowEntry>("$base }")
        assertNull(absent.pending)

        val badSamples = listOf(
            """"pending": null""",
            """"pending": "h2"""",
            """"pending": {}""",
            """"pending": { "hash": "" }""",
            """"pending": { "hash": 123 }""",
            """"pending": { "hash": "h2", "at": "bad" }""",
        )
        for (bad in badSamples) {
            val decoded = ModelJson.decodeFromString<WorkflowEntry>("$base, $bad }")
            assertNull(decoded.pending, "Expected null pending for $bad")
        }
    }

    @Test
    fun classifiesPluginAndSkillUpdateOutcomes() {
        val before = InstalledYuyuPlugin(
            id = "p1",
            source = PluginSource.Yuyu("abcdefghij"),
            revision = "1.2.0",
            contents = PluginContents(name = "release-kit", version = "1.2.0"),
        )

        val heldAfter = before.copy(
            held = PluginHeldUpdate(
                version = "1.3.0",
                revision = "1.3.0",
                permissions = listOf("sessions.content"),
                foundAt = 1.0,
            ),
        )
        assertEquals(MarketUpdateOutcome.NEEDS_CONFIRMATION, MarketUpdateOutcome.forPluginUpdate(before, heldAfter))
        assertEquals(0, MarketUpdateOutcome.updatedCount(listOf(MarketUpdateOutcome.NEEDS_CONFIRMATION)))

        val failedAfter = before.copy(updateError = "network timeout")
        assertEquals(MarketUpdateOutcome.FAILED, MarketUpdateOutcome.forPluginUpdate(before, failedAfter))

        assertEquals(MarketUpdateOutcome.NO_UPDATE, MarketUpdateOutcome.forPluginUpdate(before, before))
        assertEquals(MarketUpdateOutcome.NO_UPDATE, MarketUpdateOutcome.forPluginUpdate(before, null))

        val updatedAfter = before.copy(
            revision = "1.3.0",
            contents = before.contents.copy(version = "1.3.0"),
        )
        assertEquals(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.forPluginUpdate(before, updatedAfter))
        assertEquals(
            1,
            MarketUpdateOutcome.updatedCount(
                listOf(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.NEEDS_CONFIRMATION),
            ),
        )

        assertEquals(MarketUpdateOutcome.NO_UPDATE, MarketUpdateOutcome.forSkillUpdate("1.0.0", "1.0.0"))
        assertEquals(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.forSkillUpdate("1.0.0", "1.1.0"))
    }

    @Test
    fun classifiesWorkflowAndThemeUpdateOutcomes() {
        val upgradedApproved = workflowEntry(version = "1.1.0", approval = WorkflowApproval.APPROVED)
        assertEquals(
            MarketUpdateOutcome.UPDATED,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", upgradedApproved),
        )

        val waitingApproval = workflowEntry(version = "1.1.0", approval = WorkflowApproval.PENDING)
        assertEquals(
            MarketUpdateOutcome.NEEDS_CONFIRMATION,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", waitingApproval),
        )

        val changedApproval = workflowEntry(version = "1.1.0", approval = WorkflowApproval.CHANGED)
        assertEquals(
            MarketUpdateOutcome.NEEDS_CONFIRMATION,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", changedApproval),
        )

        val stagedSameVersion = workflowEntry(
            version = "1.0.0",
            approval = WorkflowApproval.APPROVED,
            pending = WorkflowEntry.PendingVersion(hash = "hash-1.1.0", version = "1.1.0", at = 100.0),
        )
        assertEquals(
            MarketUpdateOutcome.NEEDS_CONFIRMATION,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", stagedSameVersion),
        )

        // Cross-version snapshot: approved elsewhere to 1.1.0 and now staging 1.2.0 must still need confirmation.
        val crossVersionStaged = workflowEntry(
            version = "1.1.0",
            approval = WorkflowApproval.APPROVED,
            pending = WorkflowEntry.PendingVersion(hash = "hash-1.2.0", version = "1.2.0", at = 200.0),
        )
        assertEquals(
            MarketUpdateOutcome.NEEDS_CONFIRMATION,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", crossVersionStaged),
        )

        // Disabled workflow that genuinely updated to an approved version counts as updated.
        val disabledUpgrade = workflowEntry(version = "1.1.0", approval = WorkflowApproval.APPROVED, enabled = false)
        assertEquals(
            MarketUpdateOutcome.UPDATED,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", disabledUpgrade),
        )

        val unchangedApproved = workflowEntry(version = "1.0.0", approval = WorkflowApproval.APPROVED)
        assertEquals(
            MarketUpdateOutcome.NO_UPDATE,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", unchangedApproved),
        )

        val brokenUpgrade = workflowEntry(
            version = "1.1.0",
            approval = WorkflowApproval.APPROVED,
            problems = listOf(WorkflowProblem(at = "steps[0]", message = "missing prompt")),
        )
        assertEquals(
            MarketUpdateOutcome.NO_UPDATE,
            MarketUpdateOutcome.forWorkflowUpdate("1.0.0", brokenUpgrade),
        )

        assertEquals(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.forThemeUpdate("installed"))
        assertEquals(MarketUpdateOutcome.NEEDS_CONFIRMATION, MarketUpdateOutcome.forThemeUpdate("conflict"))
        assertEquals(MarketUpdateOutcome.FAILED, MarketUpdateOutcome.forThemeUpdate("failed"))
    }

    @Test
    fun summarizesUpdateAllBatchOutcomesAcrossAllStates() {
        val updatedOnly = MarketUpdateOutcome.batchSummary(
            listOf(MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.UPDATED, MarketUpdateOutcome.NO_UPDATE),
        )
        assertEquals(MarketUpdateBatchSummary(updated = 2, needsConfirmation = 0, failed = 0), updatedOnly)
        assertTrue(updatedOnly!!.ok)

        val confirmOnly = MarketUpdateOutcome.batchSummary(
            listOf(MarketUpdateOutcome.NEEDS_CONFIRMATION, MarketUpdateOutcome.NO_UPDATE),
        )
        assertEquals(MarketUpdateBatchSummary(updated = 0, needsConfirmation = 1, failed = 0), confirmOnly)
        assertTrue(confirmOnly!!.ok)

        val failedOnly = MarketUpdateOutcome.batchSummary(
            listOf(MarketUpdateOutcome.FAILED, MarketUpdateOutcome.NO_UPDATE),
        )
        assertEquals(MarketUpdateBatchSummary(updated = 0, needsConfirmation = 0, failed = 1), failedOnly)
        assertFalse(failedOnly!!.ok)

        val allThree = MarketUpdateOutcome.batchSummary(
            listOf(
                MarketUpdateOutcome.UPDATED,
                MarketUpdateOutcome.UPDATED,
                MarketUpdateOutcome.NEEDS_CONFIRMATION,
                MarketUpdateOutcome.FAILED,
                MarketUpdateOutcome.NO_UPDATE,
            ),
        )
        assertEquals(MarketUpdateBatchSummary(updated = 2, needsConfirmation = 1, failed = 1), allThree)
        assertFalse(allThree!!.ok)

        assertNull(MarketUpdateOutcome.batchSummary(listOf(MarketUpdateOutcome.NO_UPDATE)))
        assertNull(MarketUpdateOutcome.batchSummary(emptyList()))
    }

    @Test
    fun workflowSettledCommunityVersionPrefersNewerStagedPendingVersion() {
        val plain = workflowEntry(version = "1.0.0", approval = WorkflowApproval.APPROVED)
        val staged2 = workflowEntry(
            version = "1.0.0",
            approval = WorkflowApproval.APPROVED,
            pending = WorkflowEntry.PendingVersion(hash = "h2", version = "2.0.0", at = 200.0),
        )
        val olderPending = workflowEntry(
            version = "2.0.0",
            approval = WorkflowApproval.APPROVED,
            pending = WorkflowEntry.PendingVersion(hash = "h1", version = "1.5.0", at = 150.0),
        )

        assertEquals("1.0.0", plain.settledCommunityVersion)
        assertEquals("2.0.0", staged2.settledCommunityVersion)
        assertEquals("2.0.0", olderPending.settledCommunityVersion)

        val standing2 = CommunityStanding.Listed(current = "2.0.0", versions = listOf("1.0.0", "2.0.0"))
        assertNull(standing2.updateFrom(staged2.settledCommunityVersion))
        assertEquals("2.0.0", standing2.updateFrom(plain.settledCommunityVersion))

        val standing21 = CommunityStanding.Listed(current = "2.1.0", versions = listOf("1.0.0", "2.0.0", "2.1.0"))
        assertEquals("2.1.0", standing21.updateFrom(staged2.settledCommunityVersion))
    }

    @Test
    fun batchDecisionFailsOnMissingOrUnknownStandingAndSkipsOnlyConfirmedUpToDate() {
        val standings = mapOf(
            "aaaaaaaaaa" to CommunityStanding.Listed(current = "1.1.0", versions = listOf("1.0.0", "1.1.0")),
            "bbbbbbbbbb" to CommunityStanding.Unknown("lookup failed"),
            "cccccccccc" to CommunityStanding.TakenDown,
            "dddddddddd" to CommunityStanding.Gone,
        )

        assertEquals(MarketBatchDecision.FAIL, MarketUpdateOutcome.batchDecision(null, "aaaaaaaaaa", "1.0.0"))
        assertEquals(MarketBatchDecision.FAIL, MarketUpdateOutcome.batchDecision(emptyMap(), "aaaaaaaaaa", "1.0.0"))
        assertEquals(MarketBatchDecision.FAIL, MarketUpdateOutcome.batchDecision(standings, "eeeeeeeeee", "1.0.0"))
        assertEquals(MarketBatchDecision.FAIL, MarketUpdateOutcome.batchDecision(standings, "bbbbbbbbbb", "1.0.0"))
        assertEquals(MarketBatchDecision.RUN, MarketUpdateOutcome.batchDecision(standings, "aaaaaaaaaa", "1.0.0"))
        assertEquals(MarketBatchDecision.SKIP, MarketUpdateOutcome.batchDecision(standings, "aaaaaaaaaa", "1.1.0"))
        assertEquals(MarketBatchDecision.SKIP, MarketUpdateOutcome.batchDecision(standings, "cccccccccc", "1.0.0"))
        assertEquals(MarketBatchDecision.SKIP, MarketUpdateOutcome.batchDecision(standings, "dddddddddd", "1.0.0"))
    }
}
