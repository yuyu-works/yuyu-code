package com.anzhiyu.yuyucode.kit.model

/** Menu and accessibility actions that move a single queued prompt. */
enum class QueueReorderAction {
    MOVE_UP,
    MOVE_DOWN,
    MOVE_TO_FRONT,
}

/** Settlement result of a `sessions.moveQueued` request. */
enum class QueueMoveOutcome {
    MOVED,
    UNCHANGED,
    FAILED,
}

/**
 * Planned reorder operation for `sessions.moveQueued`, carrying the wire target [beforeItemId]
 * (null means move to the end) alongside the resulting optimistic queue order.
 */
data class QueueMovePlan(
    val itemId: String,
    val beforeItemId: String?,
    val fromIndex: Int,
    val toIndex: Int,
    val reordered: List<QueuedPrompt>,
) {
    /** 1-based destination index used for TalkBack announcements. */
    val positionNumber: Int get() = toIndex + 1
}

/**
 * Optimistic queue order held while serialized `sessions.moveQueued` requests settle.
 *
 * Tracks [intermediateIds] from earlier chained moves so expected intermediate host pushes advance
 * [baseHostIds] without snapping back, while any unexpected host divergence, rejection, session
 * change, or post-settlement update clears the override immediately so a stale order can never
 * resurrect if the queue later returns to a prior arrangement.
 */
data class OptimisticQueueOrder(
    val sessionId: String = "",
    val baseHostIds: List<String>,
    val orderedIds: List<String>,
    val requestSeq: Long,
    val intermediateIds: List<List<String>> = emptyList(),
    val settled: Boolean = false,
)

/** Result of reconciling [OptimisticQueueOrder] against an authoritative host queue update. */
data class OptimisticQueueReconcileResult(
    val next: OptimisticQueueOrder?,
    /** True when the host queue diverged from every expected base/intermediate/target order. */
    val diverged: Boolean,
)

/** Returns true only when the host advertises `queue-reorder` and at least two items are queued. */
fun canReorderQueue(
    queueSize: Int,
    supportsQueueReorder: Boolean,
): Boolean = supportsQueueReorder && queueSize > 1

/**
 * Validates that moving [itemId] before [beforeItemId] (or to the end when null) is still valid
 * against [currentIds] and would change the order, while respecting any [busyItemId] being sent.
 */
fun validateQueuedMoveTarget(
    currentIds: List<String>,
    itemId: String,
    beforeItemId: String?,
    busyItemId: String? = null,
): Boolean {
    if (currentIds.size <= 1) return false
    if (busyItemId != null && busyItemId == itemId) return false
    val fromIndex = currentIds.indexOf(itemId)
    if (fromIndex < 0) return false
    return if (beforeItemId == null) {
        fromIndex != currentIds.lastIndex
    } else {
        if (beforeItemId == itemId) return false
        val beforeIndex = currentIds.indexOf(beforeItemId)
        beforeIndex >= 0 && beforeIndex != fromIndex && beforeIndex != fromIndex + 1
    }
}

/**
 * Plans moving the queued prompt at [fromIndex] to [toIndex] in [prompts].
 *
 * Returns null when reordering is unsupported, there are fewer than two items, either index is
 * out of range, the moved item is currently being sent, or the move would leave the order unchanged.
 */
fun planQueueMoveByIndex(
    prompts: List<QueuedPrompt>,
    fromIndex: Int,
    toIndex: Int,
    supportsQueueReorder: Boolean = true,
    busyItemId: String? = null,
): QueueMovePlan? {
    if (!canReorderQueue(prompts.size, supportsQueueReorder)) return null
    if (fromIndex !in prompts.indices || toIndex !in prompts.indices) return null
    if (fromIndex == toIndex) return null

    val moved = prompts[fromIndex]
    if (busyItemId != null && moved.id == busyItemId) return null
    val remaining = ArrayList<QueuedPrompt>(prompts.size - 1)
    for (i in prompts.indices) {
        if (i != fromIndex) remaining.add(prompts[i])
    }
    val beforeItemId = if (toIndex < remaining.size) remaining[toIndex].id else null
    if (beforeItemId == moved.id) return null

    val reordered = ArrayList<QueuedPrompt>(prompts.size).apply {
        addAll(remaining)
        add(toIndex, moved)
    }
    return QueueMovePlan(
        itemId = moved.id,
        beforeItemId = beforeItemId,
        fromIndex = fromIndex,
        toIndex = toIndex,
        reordered = reordered,
    )
}

/** Plans moving the queued prompt with [itemId] to [toIndex] in [prompts]. */
fun planQueueMoveById(
    prompts: List<QueuedPrompt>,
    itemId: String,
    toIndex: Int,
    supportsQueueReorder: Boolean = true,
    busyItemId: String? = null,
): QueueMovePlan? {
    val fromIndex = prompts.indexOfFirst { it.id == itemId }
    if (fromIndex < 0) return null
    return planQueueMoveByIndex(
        prompts = prompts,
        fromIndex = fromIndex,
        toIndex = toIndex,
        supportsQueueReorder = supportsQueueReorder,
        busyItemId = busyItemId,
    )
}

/** Plans a discrete menu or accessibility reorder [action] for [itemId] in [prompts]. */
fun planQueueAction(
    prompts: List<QueuedPrompt>,
    itemId: String,
    action: QueueReorderAction,
    supportsQueueReorder: Boolean = true,
    busyItemId: String? = null,
): QueueMovePlan? {
    val fromIndex = prompts.indexOfFirst { it.id == itemId }
    if (fromIndex < 0) return null
    val toIndex = when (action) {
        QueueReorderAction.MOVE_UP -> fromIndex - 1
        QueueReorderAction.MOVE_DOWN -> fromIndex + 1
        QueueReorderAction.MOVE_TO_FRONT -> 0
    }
    return planQueueMoveByIndex(
        prompts = prompts,
        fromIndex = fromIndex,
        toIndex = toIndex,
        supportsQueueReorder = supportsQueueReorder,
        busyItemId = busyItemId,
    )
}

/** Returns the reorder actions that can actually move the prompt at [index]. */
fun availableQueueReorderActions(
    prompts: List<QueuedPrompt>,
    index: Int,
    supportsQueueReorder: Boolean,
    busyItemId: String? = null,
): List<QueueReorderAction> {
    if (!canReorderQueue(prompts.size, supportsQueueReorder) || index !in prompts.indices) {
        return emptyList()
    }
    if (busyItemId != null && prompts[index].id == busyItemId) {
        return emptyList()
    }
    return buildList {
        if (index > 0) add(QueueReorderAction.MOVE_UP)
        if (index < prompts.lastIndex) add(QueueReorderAction.MOVE_DOWN)
        if (index > 0) add(QueueReorderAction.MOVE_TO_FRONT)
    }
}

/**
 * Appends a serialized move onto an existing unsettled optimistic overlay for the same session so
 * intermediate host pushes from earlier in-flight moves advance [OptimisticQueueOrder.baseHostIds]
 * without snapping back.
 */
fun chainOptimisticQueueOrder(
    existing: OptimisticQueueOrder?,
    sessionId: String,
    requestSeq: Long,
    serverIds: List<String>,
    orderedIds: List<String>,
): OptimisticQueueOrder {
    if (existing != null &&
        !existing.settled &&
        existing.sessionId == sessionId &&
        existing.baseHostIds == serverIds
    ) {
        return OptimisticQueueOrder(
            sessionId = sessionId,
            baseHostIds = existing.baseHostIds,
            orderedIds = orderedIds,
            requestSeq = requestSeq,
            intermediateIds = existing.intermediateIds + listOf(existing.orderedIds),
            settled = false,
        )
    }
    return OptimisticQueueOrder(
        sessionId = sessionId,
        baseHostIds = serverIds,
        orderedIds = orderedIds,
        requestSeq = requestSeq,
        intermediateIds = emptyList(),
        settled = false,
    )
}

/**
 * Reconciles pending optimistic queue order against an authoritative host queue update.
 *
 * Advances cleanly through expected intermediate orders from earlier serialized moves; clears
 * immediately on session change, host divergence, settled-state refresh, or reaching the final
 * expected order so a stale reorder never resurrects if the queue later returns to a prior order.
 */
fun reconcileOptimisticQueueOrder(
    state: OptimisticQueueOrder?,
    sessionId: String,
    serverIds: List<String>,
    queueTouched: Boolean,
): OptimisticQueueReconcileResult {
    if (state == null) return OptimisticQueueReconcileResult(next = null, diverged = false)
    if (state.sessionId.isNotEmpty() && state.sessionId != sessionId) {
        return OptimisticQueueReconcileResult(next = null, diverged = true)
    }
    if (state.settled) {
        return if (!queueTouched && serverIds == state.baseHostIds) {
            OptimisticQueueReconcileResult(next = state, diverged = false)
        } else {
            OptimisticQueueReconcileResult(next = null, diverged = false)
        }
    }
    if (!queueTouched && serverIds == state.baseHostIds) {
        return OptimisticQueueReconcileResult(next = state, diverged = false)
    }
    if (serverIds == state.orderedIds) {
        // Host caught up to the final expected order: clear the optimistic overlay cleanly.
        return OptimisticQueueReconcileResult(next = null, diverged = false)
    }
    val intermediateIdx = state.intermediateIds.indexOfFirst { it == serverIds }
    if (intermediateIdx >= 0) {
        val remaining = state.intermediateIds.drop(intermediateIdx + 1)
        return OptimisticQueueReconcileResult(
            next = state.copy(
                baseHostIds = serverIds,
                intermediateIds = remaining,
            ),
            diverged = false,
        )
    }
    return OptimisticQueueReconcileResult(next = null, diverged = true)
}

/**
 * Updates pending optimistic queue order when a `sessions.moveQueued` RPC settles.
 *
 * Clears immediately when [moved] is false (cancelling any chained optimistic state) or when the
 * host already pushed a newer order; preserves pending chained overlays when an earlier step
 * succeeds while newer moves remain queued; marks the final step as settled if its RPC returned
 * ahead of the host push so the next queue update clears it cleanly.
 */
fun settleOptimisticQueueOrder(
    state: OptimisticQueueOrder?,
    requestSeq: Long,
    moved: Boolean,
    currentServerIds: List<String>,
): OptimisticQueueOrder? {
    if (state == null) return null
    if (!moved) {
        return if (requestSeq <= state.requestSeq) null else state
    }
    if (state.requestSeq != requestSeq) {
        return state
    }
    if (currentServerIds != state.baseHostIds) {
        return null
    }
    return state.copy(
        intermediateIds = emptyList(),
        settled = true,
    )
}

/**
 * Resolves the queue order displayed in the UI.
 *
 * Keeps [optimistic] only while [hostQueue] still matches [OptimisticQueueOrder.baseHostIds] and
 * contains the exact same item IDs; any host-pushed queue change takes precedence immediately.
 */
fun resolveDisplayedQueue(
    hostQueue: List<QueuedPrompt>,
    optimistic: OptimisticQueueOrder?,
): List<QueuedPrompt> {
    if (optimistic == null || hostQueue.size <= 1) return hostQueue
    val hostIds = hostQueue.map { it.id }
    if (hostIds != optimistic.baseHostIds) return hostQueue
    if (optimistic.orderedIds.size != hostQueue.size) return hostQueue
    val byId = hostQueue.associateBy { it.id }
    val reordered = ArrayList<QueuedPrompt>(hostQueue.size)
    for (id in optimistic.orderedIds) {
        val item = byId[id] ?: return hostQueue
        reordered.add(item)
    }
    return if (reordered.size == hostQueue.size) reordered else hostQueue
}

/**
 * Pure state machine for an in-progress drag reorder of a queued prompt.
 *
 * Keeps the visual working list reconciled against live host queue updates while dragging:
 * - If the dragged item disappears or reordering is no longer allowed, reconciliation ends
 *   the drag (returns null).
 * - If other items are added, removed, or reordered, the dragged item is re-inserted at its
 *   clamped target index inside the latest host queue so stale items never linger.
 * - On drop, [commit] re-validates against the latest host queue before building [QueueMovePlan].
 */
data class QueueDragSession(
    val draggedId: String,
    val workingPrompts: List<QueuedPrompt>,
    val currentIndex: Int,
) {
    /** Swaps the dragged item to [targetIndex] within [workingPrompts]. */
    fun moveTo(targetIndex: Int): QueueDragSession {
        if (targetIndex !in workingPrompts.indices || targetIndex == currentIndex) return this
        val next = workingPrompts.toMutableList()
        val item = next.removeAt(currentIndex)
        next.add(targetIndex, item)
        return copy(workingPrompts = next, currentIndex = targetIndex)
    }

    /**
     * Reconciles this active drag against a newer [latestPrompts] list from the host.
     *
     * Returns null when reordering is no longer allowed or [draggedId] was dispatched/removed.
     */
    fun reconcile(
        latestPrompts: List<QueuedPrompt>,
        supportsQueueReorder: Boolean,
        busyItemId: String? = null,
    ): QueueDragSession? {
        if (!canReorderQueue(latestPrompts.size, supportsQueueReorder)) return null
        if (busyItemId != null && draggedId == busyItemId) return null
        val draggedItem = latestPrompts.firstOrNull { it.id == draggedId } ?: return null

        val survivingIds = latestPrompts.map { it.id }.toHashSet()
        val anchorBeforeCount = workingPrompts
            .take(currentIndex.coerceIn(0, workingPrompts.size))
            .count { it.id != draggedId && it.id in survivingIds }

        val others = latestPrompts.filter { it.id != draggedId }
        val nextIndex = anchorBeforeCount.coerceIn(0, others.size)
        val nextWorking = ArrayList<QueuedPrompt>(latestPrompts.size).apply {
            addAll(others)
            add(nextIndex, draggedItem)
        }
        return copy(
            workingPrompts = nextWorking,
            currentIndex = nextIndex,
        )
    }

    /** Re-validates the drop target against [latestPrompts] and builds the wire [QueueMovePlan]. */
    fun commit(
        latestPrompts: List<QueuedPrompt>,
        supportsQueueReorder: Boolean,
        busyItemId: String? = null,
    ): QueueMovePlan? {
        val reconciled = reconcile(latestPrompts, supportsQueueReorder, busyItemId = busyItemId) ?: return null
        return planQueueMoveById(
            prompts = latestPrompts,
            itemId = reconciled.draggedId,
            toIndex = reconciled.currentIndex,
            supportsQueueReorder = supportsQueueReorder,
            busyItemId = busyItemId,
        )
    }

    companion object {
        fun start(
            prompts: List<QueuedPrompt>,
            itemId: String,
            supportsQueueReorder: Boolean,
            busyItemId: String? = null,
        ): QueueDragSession? {
            if (!canReorderQueue(prompts.size, supportsQueueReorder)) return null
            if (busyItemId != null && itemId == busyItemId) return null
            val index = prompts.indexOfFirst { it.id == itemId }
            if (index < 0) return null
            return QueueDragSession(
                draggedId = itemId,
                workingPrompts = prompts,
                currentIndex = index,
            )
        }
    }
}
