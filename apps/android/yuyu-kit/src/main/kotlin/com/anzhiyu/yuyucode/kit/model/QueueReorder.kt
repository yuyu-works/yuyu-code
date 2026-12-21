package com.anzhiyu.yuyucode.kit.model

/** Menu and accessibility actions that move a single queued prompt. */
enum class QueueReorderAction {
    MOVE_UP,
    MOVE_DOWN,
    MOVE_TO_FRONT,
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
 * Optimistic queue order held while a `sessions.moveQueued` RPC settles against [baseHostIds].
 * Any change to the host-pushed queue supersedes this override immediately.
 */
data class OptimisticQueueOrder(
    val baseHostIds: List<String>,
    val orderedIds: List<String>,
    val requestSeq: Long,
)

/** Returns true only when the host advertises `queue-reorder` and at least two items are queued. */
fun canReorderQueue(
    queueSize: Int,
    supportsQueueReorder: Boolean,
): Boolean = supportsQueueReorder && queueSize > 1

/**
 * Plans moving the queued prompt at [fromIndex] to [toIndex] in [prompts].
 *
 * Returns null when reordering is unsupported, there are fewer than two items, either index is
 * out of range, or the move would leave the order unchanged.
 */
fun planQueueMoveByIndex(
    prompts: List<QueuedPrompt>,
    fromIndex: Int,
    toIndex: Int,
    supportsQueueReorder: Boolean = true,
): QueueMovePlan? {
    if (!canReorderQueue(prompts.size, supportsQueueReorder)) return null
    if (fromIndex !in prompts.indices || toIndex !in prompts.indices) return null
    if (fromIndex == toIndex) return null

    val moved = prompts[fromIndex]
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
): QueueMovePlan? {
    val fromIndex = prompts.indexOfFirst { it.id == itemId }
    if (fromIndex < 0) return null
    return planQueueMoveByIndex(
        prompts = prompts,
        fromIndex = fromIndex,
        toIndex = toIndex,
        supportsQueueReorder = supportsQueueReorder,
    )
}

/** Plans a discrete menu or accessibility reorder [action] for [itemId] in [prompts]. */
fun planQueueAction(
    prompts: List<QueuedPrompt>,
    itemId: String,
    action: QueueReorderAction,
    supportsQueueReorder: Boolean = true,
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
    )
}

/** Returns the reorder actions that can actually move the prompt at [index]. */
fun availableQueueReorderActions(
    prompts: List<QueuedPrompt>,
    index: Int,
    supportsQueueReorder: Boolean,
): List<QueueReorderAction> {
    if (!canReorderQueue(prompts.size, supportsQueueReorder) || index !in prompts.indices) {
        return emptyList()
    }
    return buildList {
        if (index > 0) add(QueueReorderAction.MOVE_UP)
        if (index < prompts.lastIndex) add(QueueReorderAction.MOVE_DOWN)
        if (index > 0) add(QueueReorderAction.MOVE_TO_FRONT)
    }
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
    ): QueueDragSession? {
        if (!canReorderQueue(latestPrompts.size, supportsQueueReorder)) return null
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
    ): QueueMovePlan? {
        val reconciled = reconcile(latestPrompts, supportsQueueReorder) ?: return null
        return planQueueMoveById(
            prompts = latestPrompts,
            itemId = reconciled.draggedId,
            toIndex = reconciled.currentIndex,
            supportsQueueReorder = supportsQueueReorder,
        )
    }

    companion object {
        fun start(
            prompts: List<QueuedPrompt>,
            itemId: String,
            supportsQueueReorder: Boolean,
        ): QueueDragSession? {
            if (!canReorderQueue(prompts.size, supportsQueueReorder)) return null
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
