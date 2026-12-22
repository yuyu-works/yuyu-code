package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.MoveQueuedResult
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.remote.QUEUE_REORDER_FEATURE
import com.anzhiyu.yuyucode.kit.remote.Welcome

class QueueReorderTest {

    private fun prompt(id: String, text: String = id): QueuedPrompt = QueuedPrompt(
        id = id,
        content = listOf(UserContent.Text(text)),
        at = 1_000.0,
    )

    private fun sampleQueue(vararg ids: String): List<QueuedPrompt> = ids.map { prompt(it) }

    @Test
    fun `move backward computes target beforeItemId and reordered list`() {
        val queue = sampleQueue("q1", "q2", "q3", "q4")

        // Moving q1 down one slot puts it before q3 (not q2).
        val stepDown = planQueueAction(queue, "q1", QueueReorderAction.MOVE_DOWN, supportsQueueReorder = true)
        assertNotNull(stepDown)
        assertEquals("q1", stepDown!!.itemId)
        assertEquals("q3", stepDown.beforeItemId)
        assertEquals(0, stepDown.fromIndex)
        assertEquals(1, stepDown.toIndex)
        assertEquals(2, stepDown.positionNumber)
        assertEquals(listOf("q2", "q1", "q3", "q4"), stepDown.reordered.map { it.id })

        // Dragging q1 to index 2 puts it before q4.
        val dragBack = planQueueMoveByIndex(queue, fromIndex = 0, toIndex = 2, supportsQueueReorder = true)
        assertNotNull(dragBack)
        assertEquals("q4", dragBack!!.beforeItemId)
        assertEquals(listOf("q2", "q3", "q1", "q4"), dragBack.reordered.map { it.id })
        assertEquals(3, dragBack.positionNumber)
    }

    @Test
    fun `move forward and move to front compute target beforeItemId`() {
        val queue = sampleQueue("q1", "q2", "q3", "q4")

        val moveUp = planQueueAction(queue, "q3", QueueReorderAction.MOVE_UP, supportsQueueReorder = true)
        assertNotNull(moveUp)
        assertEquals("q3", moveUp!!.itemId)
        assertEquals("q2", moveUp.beforeItemId)
        assertEquals(1, moveUp.toIndex)
        assertEquals(2, moveUp.positionNumber)
        assertEquals(listOf("q1", "q3", "q2", "q4"), moveUp.reordered.map { it.id })

        val moveToFront = planQueueAction(queue, "q4", QueueReorderAction.MOVE_TO_FRONT, supportsQueueReorder = true)
        assertNotNull(moveToFront)
        assertEquals("q4", moveToFront!!.itemId)
        assertEquals("q1", moveToFront.beforeItemId)
        assertEquals(0, moveToFront.toIndex)
        assertEquals(1, moveToFront.positionNumber)
        assertEquals(listOf("q4", "q1", "q2", "q3"), moveToFront.reordered.map { it.id })

        // Already at front -> no-op.
        assertNull(planQueueAction(queue, "q1", QueueReorderAction.MOVE_UP, supportsQueueReorder = true))
        assertNull(planQueueAction(queue, "q1", QueueReorderAction.MOVE_TO_FRONT, supportsQueueReorder = true))
    }

    @Test
    fun `move to end encodes null beforeItemId`() {
        val queue = sampleQueue("q1", "q2", "q3")

        val dragToEnd = planQueueMoveById(queue, "q1", toIndex = 2, supportsQueueReorder = true)
        assertNotNull(dragToEnd)
        assertEquals("q1", dragToEnd!!.itemId)
        assertNull(dragToEnd.beforeItemId)
        assertEquals(listOf("q2", "q3", "q1"), dragToEnd.reordered.map { it.id })
        assertEquals(3, dragToEnd.positionNumber)

        val downToEnd = planQueueAction(queue, "q2", QueueReorderAction.MOVE_DOWN, supportsQueueReorder = true)
        assertNotNull(downToEnd)
        assertNull(downToEnd!!.beforeItemId)
        assertEquals(listOf("q1", "q3", "q2"), downToEnd.reordered.map { it.id })

        // Two-item edge case: moving the head down sends beforeItemId = null.
        val pair = sampleQueue("a", "b")
        val swapDown = planQueueAction(pair, "a", QueueReorderAction.MOVE_DOWN, supportsQueueReorder = true)
        assertNotNull(swapDown)
        assertNull(swapDown!!.beforeItemId)
        assertEquals(listOf("b", "a"), swapDown.reordered.map { it.id })

        // Already at end -> no-op.
        assertNull(planQueueAction(queue, "q3", QueueReorderAction.MOVE_DOWN, supportsQueueReorder = true))
    }

    @Test
    fun `single item empty list and missing feature disable reordering`() {
        val single = sampleQueue("only")
        assertFalse(canReorderQueue(0, supportsQueueReorder = true))
        assertFalse(canReorderQueue(1, supportsQueueReorder = true))
        assertNull(planQueueMoveByIndex(single, 0, 0, supportsQueueReorder = true))
        assertNull(planQueueAction(single, "only", QueueReorderAction.MOVE_UP, supportsQueueReorder = true))
        assertNull(planQueueAction(single, "only", QueueReorderAction.MOVE_DOWN, supportsQueueReorder = true))
        assertNull(planQueueAction(single, "only", QueueReorderAction.MOVE_TO_FRONT, supportsQueueReorder = true))
        assertEquals(emptyList<QueueReorderAction>(), availableQueueReorderActions(single, 0, supportsQueueReorder = true))

        val multi = sampleQueue("q1", "q2", "q3")
        assertFalse(canReorderQueue(multi.size, supportsQueueReorder = false))
        assertNull(planQueueMoveByIndex(multi, 0, 2, supportsQueueReorder = false))
        assertNull(planQueueMoveById(multi, "q2", 0, supportsQueueReorder = false))
        assertNull(planQueueAction(multi, "q2", QueueReorderAction.MOVE_UP, supportsQueueReorder = false))
        assertNull(planQueueAction(multi, "q2", QueueReorderAction.MOVE_DOWN, supportsQueueReorder = false))
        assertNull(planQueueAction(multi, "q2", QueueReorderAction.MOVE_TO_FRONT, supportsQueueReorder = false))
        assertEquals(emptyList<QueueReorderAction>(), availableQueueReorderActions(multi, 1, supportsQueueReorder = false))

        // Out-of-bounds, unknown item, and unchanged position return null even when enabled.
        assertNull(planQueueMoveByIndex(multi, -1, 1, supportsQueueReorder = true))
        assertNull(planQueueMoveByIndex(multi, 0, 3, supportsQueueReorder = true))
        assertNull(planQueueMoveByIndex(multi, 1, 1, supportsQueueReorder = true))
        assertNull(planQueueMoveById(multi, "missing", 0, supportsQueueReorder = true))
    }

    @Test
    fun `availableQueueReorderActions reflects position in queue`() {
        val queue = sampleQueue("q1", "q2", "q3")
        assertEquals(
            listOf(QueueReorderAction.MOVE_DOWN),
            availableQueueReorderActions(queue, 0, supportsQueueReorder = true),
        )
        assertEquals(
            listOf(QueueReorderAction.MOVE_UP, QueueReorderAction.MOVE_DOWN, QueueReorderAction.MOVE_TO_FRONT),
            availableQueueReorderActions(queue, 1, supportsQueueReorder = true),
        )
        assertEquals(
            listOf(QueueReorderAction.MOVE_UP, QueueReorderAction.MOVE_TO_FRONT),
            availableQueueReorderActions(queue, 2, supportsQueueReorder = true),
        )
    }

    @Test
    fun `resolveDisplayedQueue yields immediately when host pushes a new queue`() {
        val initial = sampleQueue("q1", "q2", "q3")
        val optimistic = OptimisticQueueOrder(
            baseHostIds = listOf("q1", "q2", "q3"),
            orderedIds = listOf("q3", "q1", "q2"),
            requestSeq = 1L,
        )

        assertEquals(
            listOf("q3", "q1", "q2"),
            resolveDisplayedQueue(initial, optimistic).map { it.id },
        )

        // Once the host pushes a changed queue (for example head dispatched), host order wins.
        val hostUpdated = sampleQueue("q2", "q3")
        assertEquals(
            listOf("q2", "q3"),
            resolveDisplayedQueue(hostUpdated, optimistic).map { it.id },
        )
    }

    @Test
    fun `HostClient moveQueued encodes exact wire params including null beforeItemId and decodes moved flag`() = runTest {
        assertEquals("queue-reorder", QUEUE_REORDER_FEATURE)

        val channel = FixtureChannel(features = setOf(QUEUE_REORDER_FEATURE))
            .handle("sessions.moveQueued") { params ->
                val before = params["beforeItemId"]
                buildJsonObject {
                    put("moved", before !is JsonNull)
                }
            }
        val client = HostClient(channel)

        val movedTrue = client.moveQueued(
            sessionId = "sess-42",
            itemId = "q-3",
            beforeItemId = "q-1",
        )
        assertEquals(MoveQueuedResult(moved = true), movedTrue)
        val firstReq = channel.recorded[0]
        assertEquals("sessions.moveQueued", firstReq.method)
        assertEquals(
            buildJsonObject {
                put("sessionId", "sess-42")
                put("itemId", "q-3")
                put("beforeItemId", "q-1")
            },
            firstReq.params,
        )

        val movedFalse = client.moveQueued(
            sessionId = "sess-42",
            itemId = "q-1",
            beforeItemId = null,
        )
        assertEquals(MoveQueuedResult(moved = false), movedFalse)
        val secondReq = channel.recorded[1]
        assertEquals("sessions.moveQueued", secondReq.method)
        assertTrue("beforeItemId" in secondReq.params)
        assertEquals(JsonNull, secondReq.params["beforeItemId"])
        assertEquals(JsonPrimitive("sess-42"), secondReq.params["sessionId"])
        assertEquals(JsonPrimitive("q-1"), secondReq.params["itemId"])

        // Malformed or null RPC result defaults safely to moved = false.
        channel.respondOk("sessions.moveQueued")
        assertEquals(
            MoveQueuedResult(moved = false),
            client.moveQueued("sess-42", "q-1", "q-2"),
        )
    }

    @Test
    fun `Welcome feature decoding preserves queue-reorder capability`() {
        val withFeature = YuyuJson.parseToJsonElement(
            """
            {
              "type": "welcome",
              "protocol": 3,
              "host": { "id": "h1", "name": "Studio", "platform": "darwin", "version": "0.2.6" },
              "device": { "id": "d1", "name": "Pixel" },
              "features": ["image-refs", "queue-reorder"],
              "terminal": false
            }
            """.trimIndent(),
        )
        val legacy = YuyuJson.parseToJsonElement(
            """
            {
              "type": "welcome",
              "protocol": 3,
              "host": { "id": "h1", "name": "Studio", "platform": "darwin", "version": "0.2.5" },
              "device": { "id": "d1", "name": "Pixel" },
              "features": ["image-refs"],
              "terminal": false
            }
            """.trimIndent(),
        )

        val parsedNew = Welcome.fromJson(withFeature)
        val parsedLegacy = Welcome.fromJson(legacy)
        assertNotNull(parsedNew)
        assertNotNull(parsedLegacy)
        assertTrue(QUEUE_REORDER_FEATURE in parsedNew!!.features)
        assertFalse(QUEUE_REORDER_FEATURE in parsedLegacy!!.features)
    }

    @Test
    fun `drag session ends immediately when dragged item is dispatched or removed`() {
        val initial = sampleQueue("q1", "q2", "q3")
        val started = QueueDragSession.start(initial, "q2", supportsQueueReorder = true)!!
        val dragged = started.moveTo(0)
        assertEquals(listOf("q2", "q1", "q3"), dragged.workingPrompts.map { it.id })

        // Dragged item dispatched/unqueued mid-drag -> reconciliation cancels drag and drop commits nothing.
        val withoutDragged = sampleQueue("q1", "q3")
        assertNull(dragged.reconcile(withoutDragged, supportsQueueReorder = true))
        assertNull(dragged.commit(withoutDragged, supportsQueueReorder = true))

        // Queue shrunk to a single remaining item or feature revoked -> also cancels drag.
        val singleLeft = sampleQueue("q2")
        assertNull(dragged.reconcile(singleLeft, supportsQueueReorder = true))
        assertNull(dragged.reconcile(initial, supportsQueueReorder = false))
    }

    @Test
    fun `drag session reconciles drop slot when peer items are removed reordered or added mid-drag`() {
        // 1. Head q1 dispatched while dragging q4 above q3 -> target index shifts from 2 to 1.
        val four = sampleQueue("q1", "q2", "q3", "q4")
        val draggingQ4 = QueueDragSession.start(four, "q4", supportsQueueReorder = true)!!.moveTo(2)
        assertEquals(listOf("q1", "q2", "q4", "q3"), draggingQ4.workingPrompts.map { it.id })

        val headDispatched = sampleQueue("q2", "q3", "q4")
        val reconciledAfterHead = draggingQ4.reconcile(headDispatched, supportsQueueReorder = true)!!
        assertEquals(1, reconciledAfterHead.currentIndex)
        assertEquals(listOf("q2", "q4", "q3"), reconciledAfterHead.workingPrompts.map { it.id })
        val planAfterHead = reconciledAfterHead.commit(headDispatched, supportsQueueReorder = true)!!
        assertEquals("q4", planAfterHead.itemId)
        assertEquals("q3", planAfterHead.beforeItemId)
        assertEquals(listOf("q2", "q4", "q3"), planAfterHead.reordered.map { it.id })

        // 2. Tail q4 removed while dragging q1 to slot 2 -> clamps to end (beforeItemId = null).
        val draggingQ1 = QueueDragSession.start(four, "q1", supportsQueueReorder = true)!!.moveTo(2)
        val tailRemoved = sampleQueue("q1", "q2", "q3")
        val reconciledAfterTail = draggingQ1.reconcile(tailRemoved, supportsQueueReorder = true)!!
        assertEquals(2, reconciledAfterTail.currentIndex)
        assertEquals(listOf("q2", "q3", "q1"), reconciledAfterTail.workingPrompts.map { it.id })
        val planAfterTail = reconciledAfterTail.commit(tailRemoved, supportsQueueReorder = true)!!
        assertNull(planAfterTail.beforeItemId)
        assertEquals(listOf("q2", "q3", "q1"), planAfterTail.reordered.map { it.id })

        // 3. Another client reorders peers mid-drag -> adopts host peer order and re-validates on drop.
        val peersReordered = sampleQueue("q3", "q1", "q2", "q4")
        val draggingQ4NearTop = QueueDragSession.start(four, "q4", supportsQueueReorder = true)!!.moveTo(1)
        val reconciledPeers = draggingQ4NearTop.reconcile(peersReordered, supportsQueueReorder = true)!!
        assertEquals(1, reconciledPeers.currentIndex)
        assertEquals(listOf("q3", "q4", "q1", "q2"), reconciledPeers.workingPrompts.map { it.id })
        val planPeers = reconciledPeers.commit(peersReordered, supportsQueueReorder = true)!!
        assertEquals("q1", planPeers.beforeItemId)

        // 4. Concurrent host reorder right before drop already puts dragged item at target index -> no-op.
        val alreadyAtSlot = sampleQueue("q3", "q4", "q1", "q2")
        assertNull(reconciledPeers.commit(alreadyAtSlot, supportsQueueReorder = true))

        // 5. New item appended on host mid-drag is preserved in reconciled list.
        val withNewTail = sampleQueue("q1", "q2", "q3", "q4", "q5")
        val reconciledWithNew = draggingQ1.reconcile(withNewTail, supportsQueueReorder = true)!!
        assertEquals(listOf("q2", "q3", "q1", "q4", "q5"), reconciledWithNew.workingPrompts.map { it.id })
    }

    @Test
    fun `validateQueuedMoveTarget and busyItemId guard invalid and sending targets`() {
        val ids = listOf("a", "b", "c", "d")

        assertTrue(validateQueuedMoveTarget(ids, itemId = "d", beforeItemId = "a"))
        assertTrue(validateQueuedMoveTarget(ids, itemId = "a", beforeItemId = null))
        assertFalse(validateQueuedMoveTarget(ids, itemId = "d", beforeItemId = null)) // already last
        assertFalse(validateQueuedMoveTarget(ids, itemId = "a", beforeItemId = "b")) // already before b
        assertFalse(validateQueuedMoveTarget(ids, itemId = "b", beforeItemId = "b")) // self
        assertFalse(validateQueuedMoveTarget(ids, itemId = "d", beforeItemId = "missing"))
        assertFalse(validateQueuedMoveTarget(ids, itemId = "missing", beforeItemId = "a"))
        assertFalse(validateQueuedMoveTarget(listOf("only"), itemId = "only", beforeItemId = null))
        assertFalse(validateQueuedMoveTarget(ids, itemId = "b", beforeItemId = "a", busyItemId = "b"))
        assertTrue(validateQueuedMoveTarget(ids, itemId = "d", beforeItemId = "a", busyItemId = "b"))

        val queue = sampleQueue("a", "b", "c")
        assertNull(planQueueAction(queue, "b", QueueReorderAction.MOVE_UP, supportsQueueReorder = true, busyItemId = "b"))
        assertEquals(
            emptyList<QueueReorderAction>(),
            availableQueueReorderActions(queue, 1, supportsQueueReorder = true, busyItemId = "b"),
        )
        assertNull(QueueDragSession.start(queue, "b", supportsQueueReorder = true, busyItemId = "b"))
        val dragB = QueueDragSession.start(queue, "b", supportsQueueReorder = true)!!.moveTo(0)
        assertNull(dragB.reconcile(queue, supportsQueueReorder = true, busyItemId = "b"))
        assertNull(dragB.commit(queue, supportsQueueReorder = true, busyItemId = "b"))
    }

    @Test
    fun `chain reconcile and settle preserve intermediate progress and flag host divergence`() {
        val initial = listOf("a", "b", "c", "d")
        val afterFirst = listOf("d", "a", "b", "c")
        val afterSecond = listOf("b", "d", "a", "c")

        val opt1 = chainOptimisticQueueOrder(
            existing = null,
            sessionId = "s1",
            requestSeq = 1L,
            serverIds = initial,
            orderedIds = afterFirst,
        )
        val opt2 = chainOptimisticQueueOrder(
            existing = opt1,
            sessionId = "s1",
            requestSeq = 2L,
            serverIds = initial,
            orderedIds = afterSecond,
        )
        assertEquals(initial, opt2.baseHostIds)
        assertEquals(afterSecond, opt2.orderedIds)
        assertEquals(listOf(afterFirst), opt2.intermediateIds)
        assertEquals(2L, opt2.requestSeq)

        // Expected intermediate host push advances baseHostIds without diverging or snapping back.
        val advanced = reconcileOptimisticQueueOrder(
            state = opt2,
            sessionId = "s1",
            serverIds = afterFirst,
            queueTouched = true,
        )
        assertFalse(advanced.diverged)
        assertNotNull(advanced.next)
        assertEquals(afterFirst, advanced.next!!.baseHostIds)
        assertEquals(afterSecond, advanced.next!!.orderedIds)
        assertTrue(advanced.next!!.intermediateIds.isEmpty())
        assertEquals(
            afterSecond,
            resolveDisplayedQueue(sampleQueue("d", "a", "b", "c"), advanced.next).map { it.id },
        )

        // Move 1 settling with moved=true keeps Move 2's chained overlay intact.
        val keptAfterStep1 = settleOptimisticQueueOrder(
            state = advanced.next,
            requestSeq = 1L,
            moved = true,
            currentServerIds = afterFirst,
        )
        assertEquals(advanced.next, keptAfterStep1)

        // Host catching up to the final orderedIds clears the overlay cleanly without divergence.
        val reachedTarget = reconcileOptimisticQueueOrder(
            state = keptAfterStep1,
            sessionId = "s1",
            serverIds = afterSecond,
            queueTouched = true,
        )
        assertFalse(reachedTarget.diverged)
        assertNull(reachedTarget.next)

        // Divergent host push (e.g. head a dispatched -> [b, c, d]) clears overlay and flags diverged=true.
        val diverged = reconcileOptimisticQueueOrder(
            state = opt2,
            sessionId = "s1",
            serverIds = listOf("b", "c", "d"),
            queueTouched = true,
        )
        assertTrue(diverged.diverged)
        assertNull(diverged.next)

        // Coalesced queue patch returning to baseHostIds also clears and flags diverged=true.
        val roundTripped = reconcileOptimisticQueueOrder(
            state = opt2,
            sessionId = "s1",
            serverIds = initial,
            queueTouched = true,
        )
        assertTrue(roundTripped.diverged)
        assertNull(roundTripped.next)

        // Session change clears overlay and flags diverged=true.
        val otherSession = reconcileOptimisticQueueOrder(
            state = opt2,
            sessionId = "s2",
            serverIds = initial,
            queueTouched = false,
        )
        assertTrue(otherSession.diverged)
        assertNull(otherSession.next)

        // Rejection (moved=false) on step 1 clears the entire chained overlay (step 1 + step 2).
        assertNull(
            settleOptimisticQueueOrder(
                state = opt2,
                requestSeq = 1L,
                moved = false,
                currentServerIds = initial,
            ),
        )

        // Final step settling ahead of host push marks overlay settled so the next queue update clears it.
        val settledAhead = settleOptimisticQueueOrder(
            state = opt1,
            requestSeq = 1L,
            moved = true,
            currentServerIds = initial,
        )
        assertNotNull(settledAhead)
        assertTrue(settledAhead!!.settled)
        val clearedOnRefresh = reconcileOptimisticQueueOrder(
            state = settledAhead,
            sessionId = "s1",
            serverIds = initial,
            queueTouched = true,
        )
        assertFalse(clearedOnRefresh.diverged)
        assertNull(clearedOnRefresh.next)
    }
}
