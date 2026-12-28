package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.loadTestResourceJson
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class WorkflowSessionSyncTest {

    private fun sampleWorkflow(name: String = "Release Flow"): Workflow = Workflow(
        name = name,
        steps = listOf(WorkflowStep(id = "build", name = "Build")),
    )

    private fun sampleSuggestion(
        id: String = "wfs-abcdefghijkl",
        sessionId: String = "sess-1",
        purpose: WorkflowSuggestion.Purpose = WorkflowSuggestion.Purpose.START,
        answer: WorkflowSuggestion.Answer = WorkflowSuggestion.Answer.Waiting,
        createdAt: Double = 1_000.0,
    ): WorkflowSuggestion = WorkflowSuggestion(
        id = id,
        sessionId = sessionId,
        purpose = purpose,
        workflow = sampleWorkflow(),
        task = "Ship the feature",
        answer = answer,
        createdAt = createdAt,
    )

    private fun sampleTask(
        id: String = "task-1",
        status: TaskStatus = TaskStatus.RUNNING,
        end: TaskEnd? = null,
        archivedAt: Double? = null,
    ): TaskSummary = TaskSummary(
        id = id,
        projectPath = "/work/app",
        title = "Release task",
        workflowId = "wf-1",
        workflowName = "Release Flow",
        status = status,
        end = end,
        archivedAt = archivedAt,
        createdAt = 1_000.0,
        updatedAt = 1_000.0,
    )

    private fun userEntry(
        id: String,
        text: String = "next message",
        at: Double? = null,
        approval: Boolean? = null,
        divider: Boolean = false,
    ): ThreadEntry.User = ThreadEntry.User(
        UserEntry(
            id = id,
            content = listOf(UserContent.Text(text)),
            at = at,
            approval = approval,
            kettuEvent = if (divider) FromYuyuEvent.Retried else null,
        ),
    )

    private fun suggestToolEntry(
        id: String = "tool-1",
        cardId: String? = "wfs-abcdefghijkl",
        structured: Boolean = true,
        digested: Boolean = false,
    ): ThreadEntry.Tool = ThreadEntry.Tool(
        ToolEntry(
            id = id,
            title = "suggest_workflow",
            status = ToolEntry.Status.COMPLETED,
            structured = if (structured && cardId != null) {
                buildJsonObject {
                    put("suggestion", buildJsonObject { put("id", cardId) })
                }
            } else {
                null
            },
            content = when {
                digested -> listOf(ToolContent.Digest(ContentDigest(of = ContentDigest.Of.MARKDOWN, size = 4096)))
                !structured && cardId != null -> listOf(ToolContent.Markdown("Created card $cardId"))
                else -> emptyList()
            },
        ),
    )

    @Test
    fun `reads suggestions and task without legacy pace`() {
        val fixtures = loadTestResourceJson("workflow-fixtures.json")
        val cards = YuyuJson.decodeFromJsonElement<List<WorkflowSuggestion>>(fixtures.getValue("suggestions"))
        assertEquals(WorkflowSuggestion.Source.Library("plan"), cards[0].source)
        assertEquals(WorkflowSuggestion.Answer.Waiting, cards[0].answer)
        assertEquals(Pace.BALANCED, cards[0].pace)
        assertNull(cards[0].paceReason)
        assertEquals(WorkflowSuggestion.Source.Draft("d-1"), cards[1].source)
        assertEquals(WorkflowSuggestion.Answer.Revoked(by = "agent", at = 1500.0), cards[1].answer)

        val entries = listOf(suggestToolEntry(cardId = cards[0].id, structured = false))
        assertEquals(listOf(cards[0]), WorkflowSessionSync.activeWaitingSuggestions(cards, entries))

        val task = YuyuJson.decodeFromJsonElement<TaskView>(fixtures.getValue("task"))
        assertEquals(Pace.BALANCED, task.pace)
        assertNull(task.paceReason)
        assertEquals("plan", task.workflow.steps.single().id)
    }

    @Test
    fun `decodes superseded and revoked workflow suggestion answers from host JSON`() {
        val supersededJson = """
            {
              "id": "wfs-aaaaaaaaaaaa",
              "sessionId": "sess-1",
              "purpose": "start",
              "source": { "kind": "library", "workflowId": "wf-1" },
              "workflow": { "name": "Deploy", "steps": [] },
              "answer": { "kind": "superseded", "replacedBy": "wfs-bbbbbbbbbbbb", "at": 1700000100000 },
              "createdAt": 1700000000000
            }
        """.trimIndent()
        val revokedJson = """
            {
              "id": "wfs-bbbbbbbbbbbb",
              "sessionId": "sess-1",
              "purpose": "start",
              "source": { "kind": "library", "workflowId": "wf-1" },
              "workflow": { "name": "Deploy", "steps": [] },
              "answer": { "kind": "revoked", "by": "user", "reason": "Closed on desktop", "at": 1700000200000 },
              "createdAt": 1700000100000
            }
        """.trimIndent()

        val superseded = YuyuJson.decodeFromString<WorkflowSuggestion>(supersededJson)
        assertEquals(
            WorkflowSuggestion.Answer.Superseded(replacedBy = "wfs-bbbbbbbbbbbb", at = 1_700_000_100_000.0),
            superseded.answer,
        )

        val revoked = YuyuJson.decodeFromString<WorkflowSuggestion>(revokedJson)
        assertEquals(
            WorkflowSuggestion.Answer.Revoked(by = "user", reason = "Closed on desktop", at = 1_700_000_200_000.0),
            revoked.answer,
        )
    }

    @Test
    fun `extracts workflow suggestion card id from structured output or markdown fallback`() {
        val structured = suggestToolEntry(cardId = "wfs-abcdefghijkl", structured = true).entry
        assertEquals("wfs-abcdefghijkl", structured.workflowSuggestionCardId())

        val markdown = suggestToolEntry(cardId = "wfs-mnopqrstuvwx", structured = false).entry
        assertEquals("wfs-mnopqrstuvwx", markdown.workflowSuggestionCardId())

        val plain = ToolEntry(id = "tool-plain", title = "read_file", content = listOf(ToolContent.Markdown("ok")))
        assertNull(plain.workflowSuggestionCardId())
    }

    @Test
    fun `activeWaitingSuggestions drops waiting cards passed by a later user turn`() {
        val card = sampleSuggestion(id = "wfs-abcdefghijkl", createdAt = 1_000.0)
        val entriesBeforeFollowUp = listOf(
            userEntry("u1", "start", at = 900.0),
            suggestToolEntry("t1", cardId = card.id),
            userEntry("u-approval", "approved", at = 1_050.0, approval = true),
            userEntry("u-divider", "", at = 1_060.0, divider = true),
        )
        assertEquals(listOf(card), WorkflowSessionSync.activeWaitingSuggestions(listOf(card), entriesBeforeFollowUp))

        val entriesAfterFollowUp = entriesBeforeFollowUp + userEntry("u2", "actually let's just chat", at = 2_000.0)
        assertTrue(WorkflowSessionSync.activeWaitingSuggestions(listOf(card), entriesAfterFollowUp).isEmpty())

        // Its card stays at the call, where it can still be answered, until that is on a page not loaded.
        val called = entriesAfterFollowUp.filterIsInstance<ThreadEntry.Tool>()
        assertEquals(listOf(card), WorkflowSessionSync.activeSessionSuggestions(listOf(card), entriesAfterFollowUp))
        assertTrue(
            WorkflowSessionSync.activeSessionSuggestions(listOf(card), entriesAfterFollowUp - called.toSet(), hasOlder = true)
                .isEmpty(),
        )
    }

    @Test
    fun `activeWaitingSuggestions drops older paged-out cards once a user turn appears in current slice`() {
        val card = sampleSuggestion(id = "wfs-abcdefghijkl", createdAt = 1_000.0)
        val entries = listOf(
            userEntry("u10", "follow-up turn", at = 5_000.0),
            ThreadEntry.Agent(AgentEntry(id = "a10", markdown = "Sure, continuing.")),
        )
        assertTrue(
            WorkflowSessionSync.activeWaitingSuggestions(
                suggestions = listOf(card),
                entries = entries,
                hasOlder = true,
            ).isEmpty(),
        )
    }

    @Test
    fun `activeWaitingSuggestions preserves waiting card when current turn has digested suggest tool`() {
        val card = sampleSuggestion(id = "wfs-abcdefghijkl", createdAt = 5_100.0)
        val entries = listOf(
            userEntry("u10", "propose a workflow", at = 5_000.0),
            suggestToolEntry("t10", cardId = null, structured = false, digested = true),
        )
        assertEquals(
            listOf(card),
            WorkflowSessionSync.activeWaitingSuggestions(
                suggestions = listOf(card),
                entries = entries,
                hasOlder = true,
            ),
        )
    }

    @Test
    fun `activeSessionSuggestions keeps only active running started workflow and clears closed archived or deleted ones`() {
        val runningCard = sampleSuggestion(
            id = "wfs-aaaaaaaaaaaa",
            answer = WorkflowSuggestion.Answer.Started("task-running", emptyList()),
        )
        val archivedCard = sampleSuggestion(
            id = "wfs-bbbbbbbbbbbb",
            answer = WorkflowSuggestion.Answer.Started("task-archived", emptyList()),
        )
        val cancelledCard = sampleSuggestion(
            id = "wfs-cccccccccccc",
            answer = WorkflowSuggestion.Answer.Started("task-cancelled", emptyList()),
        )
        val doneCard = sampleSuggestion(
            id = "wfs-dddddddddddd",
            answer = WorkflowSuggestion.Answer.Started("task-done", emptyList()),
        )
        val deletedCard = sampleSuggestion(
            id = "wfs-eeeeeeeeeeee",
            answer = WorkflowSuggestion.Answer.Started("task-deleted", emptyList()),
        )
        val deliveredCard = sampleSuggestion(
            id = "wfs-ffffffffffff",
            answer = WorkflowSuggestion.Answer.Started("task-delivered", emptyList()),
        )
        val revokedCard = sampleSuggestion(
            id = "wfs-gggggggggggg",
            answer = WorkflowSuggestion.Answer.Revoked(by = "user", at = 2_000.0),
        )
        val supersededCard = sampleSuggestion(
            id = "wfs-hhhhhhhhhhhh",
            answer = WorkflowSuggestion.Answer.Superseded(replacedBy = "wfs-aaaaaaaaaaaa", at = 2_000.0),
        )
        val declinedCard = sampleSuggestion(
            id = "wfs-iiiiiiiiiiii",
            answer = WorkflowSuggestion.Answer.Declined,
        )

        val tasksById = mapOf(
            "task-running" to sampleTask("task-running", status = TaskStatus.RUNNING, archivedAt = null),
            "task-archived" to sampleTask("task-archived", status = TaskStatus.RUNNING, archivedAt = 2_500.0),
            "task-cancelled" to sampleTask(
                "task-cancelled",
                status = TaskStatus.CANCELLED,
                end = null,
                archivedAt = 2_600.0,
            ),
            "task-done" to sampleTask("task-done", status = TaskStatus.DONE, end = TaskEnd.DONE),
        )
        val entries = listOf(
            ThreadEntry.TaskDelivery(
                TaskDeliveryEntry(
                    id = "del-1",
                    taskId = "task-delivered",
                    title = "Delivered task",
                    status = TaskDeliveryEntry.Status.CANCELLED,
                ),
            ),
        )

        val active = WorkflowSessionSync.activeSessionSuggestions(
            suggestions = listOf(
                runningCard,
                archivedCard,
                cancelledCard,
                doneCard,
                deletedCard,
                deliveredCard,
                revokedCard,
                supersededCard,
                declinedCard,
            ),
            entries = entries,
            tasksById = tasksById,
            tasksAuthoritative = true,
        )

        assertEquals(listOf(runningCard), active)

        // One this session started that ended keeps its card at the call that suggested it. With that
        // call on a page not loaded, what its result left tells how it ended.
        fun ended(entries: List<ThreadEntry>, delivered: TaskStatus = TaskStatus.DONE) = WorkflowSessionSync.activeSessionSuggestions(
            suggestions = listOf(cancelledCard, doneCard, deliveredCard),
            entries = entries,
            tasksById = tasksById + mapOf(
                "task-cancelled" to tasksById.getValue("task-cancelled").copy(from = TaskFrom(cancelledCard.sessionId)),
                "task-done" to tasksById.getValue("task-done").copy(from = TaskFrom("unrelated")),
                "task-delivered" to sampleTask("task-delivered", status = delivered)
                    .copy(from = TaskFrom(deliveredCard.sessionId)),
            ),
            tasksAuthoritative = true,
        )
        assertEquals(emptyList<WorkflowSuggestion>(), ended(entries))
        val called = entries + listOf(cancelledCard, doneCard, deliveredCard).map { suggestToolEntry("tool-${it.id}", it.id) }
        assertEquals(listOf(cancelledCard, deliveredCard), ended(called))
        // A step done again after the result came back runs at the same place.
        assertEquals(listOf(cancelledCard, deliveredCard), ended(called, delivered = TaskStatus.RUNNING))

        assertEquals(
            listOf(declinedCard),
            WorkflowSessionSync.activeSessionSuggestions(
                suggestions = listOf(declinedCard, revokedCard),
                entries = listOf(suggestToolEntry(cardId = declinedCard.id), suggestToolEntry("tool-2", revokedCard.id)),
            ),
        )
    }

    @Test
    fun `activeSessionSuggestions drops task in removedTaskIds even before authoritative tasks list loads`() {
        val removedCard = sampleSuggestion(
            id = "wfs-aaaaaaaaaaaa",
            answer = WorkflowSuggestion.Answer.Started("task-removed", emptyList()),
        )
        val active = WorkflowSessionSync.activeSessionSuggestions(
            suggestions = listOf(removedCard),
            entries = emptyList(),
            tasksById = emptyMap(),
            tasksAuthoritative = false,
            removedTaskIds = setOf("task-removed"),
        )
        assertTrue(active.isEmpty())
    }

    @Test
    fun `SwarmSnapshot isClearedInEvent detects explicit null swarm updates for matching session`() {
        val clearedTop = buildJsonObject {
            put("type", "session.update")
            put("sessionId", "sess-1")
            put("swarm", JsonNull)
        }
        val clearedPatch = buildJsonObject {
            put("type", "session.patch")
            put("sessionId", "sess-1")
            put("patch", buildJsonObject { put("swarm", JsonNull) })
        }
        val otherSession = buildJsonObject {
            put("type", "session.update")
            put("sessionId", "sess-2")
            put("swarm", JsonNull)
        }
        val unrelatedPatch = buildJsonObject {
            put("type", "session.patch")
            put("sessionId", "sess-1")
            put("patch", buildJsonObject { put("title", "hello") })
        }

        assertTrue(SwarmSnapshot.isClearedInEvent(clearedTop, "sess-1"))
        assertTrue(SwarmSnapshot.isClearedInEvent(clearedPatch, "sess-1"))
        assertFalse(SwarmSnapshot.isClearedInEvent(otherSession, "sess-1"))
        assertFalse(SwarmSnapshot.isClearedInEvent(unrelatedPatch, "sess-1"))
    }
}
