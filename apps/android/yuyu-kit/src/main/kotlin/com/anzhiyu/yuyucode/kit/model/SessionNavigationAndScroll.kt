package com.anzhiyu.yuyucode.kit.model

/**
 * Pure helpers shared across session navigation badges, composer tray keyboard folding,
 * and deterministic jump-to-bottom scroll settling.
 */
object SessionNavigationHelpers {

    /**
     * Waiting permission count across all OTHER sessions (`(total - excluded).coerceAtLeast(0)`),
     * matching iOS `ExternalNavigationPlan.waitingPermissionCountElsewhere`.
     */
    fun waitingPermissionCountElsewhere(totalCount: Int, excludedCount: Int): Int =
        (totalCount - excludedCount).coerceAtLeast(0)

    /**
     * Formats a waiting badge count, capping above 99 as `"99+"`.
     */
    fun formatWaitingBadge(count: Int): String? = when {
        count <= 0 -> null
        count > 99 -> "99+"
        else -> count.toString()
    }
}

/**
 * Decides whether the secondary composer footer row should fold away to keep maximum message
 * height above a docked soft keyboard (matching iOS `ComposerTrayPlace`).
 *
 * A docked soft IME is present only when the IME bottom inset is strictly positive (`softImeVisible`).
 * Hardware keyboards leave `softImeVisible == false`, so the footer stays visible even when focused.
 */
object ComposerTrayFoldPolicy {
    fun shouldFoldFooter(
        softImeVisible: Boolean,
        hasExternalAccessory: Boolean = false,
    ): Boolean = softImeVisible && !hasExternalAccessory
}

/**
 * Deterministic multi-pass jump-to-bottom plan (mirrors iOS `ThreadListScrollPlan` / `ThreadListScroller`).
 *
 * Markdown code blocks, images, and diagrams frequently re-measure asynchronously after scrolling
 * into the viewport, which causes a single `scrollToItem` call to land short of the real tail.
 * Running bounded settle passes until the viewport stays within [bottomTolerancePx] across
 * [requiredStablePasses] consecutive frames guarantees landing flush at the bottom, while
 * immediately cancelling if the user drags away.
 */
object ThreadScrollSettlePlan {
    const val BOTTOM_TOLERANCE_PX: Int = 6
    const val REQUIRED_STABLE_PASSES: Int = 2
    const val MAX_SETTLE_PASSES: Int = 8
    const val SETTLE_FRAME_DELAY_MS: Long = 48L

    /** Snapshot of the tail of a LazyColumn measured from `LazyListLayoutInfo`. */
    data class TailMetrics(
        val totalItemCount: Int,
        val lastVisibleIndex: Int,
        val lastVisibleEndPx: Int,
        val viewportEndPx: Int,
    ) {
        /** Positive pixels remaining below the viewport bottom, or 0 when flush/past bottom. */
        val distanceToBottomPx: Int
            get() {
                if (totalItemCount <= 0) return 0
                if (lastVisibleIndex < totalItemCount - 1) return Int.MAX_VALUE
                return (lastVisibleEndPx - viewportEndPx).coerceAtLeast(0)
            }

        val isAtBottom: Boolean
            get() = totalItemCount <= 0 || distanceToBottomPx <= BOTTOM_TOLERANCE_PX
    }

    /**
     * Decides the next step in a jump-to-bottom settle loop.
     */
    enum class Action {
        /** Already settled at bottom for enough consecutive passes; stop. */
        DONE,
        /** User dragged or scrolled away; cancel jump cleanly. */
        CANCELLED,
        /** Re-scroll to the tail item and verify again. */
        SCROLL_TO_TAIL,
        /** Currently at bottom, wait one more pass to verify no late re-measure pushed it down. */
        VERIFY_STABLE,
    }

    fun nextAction(
        metrics: TailMetrics,
        userDragging: Boolean,
        pass: Int,
        consecutiveStablePasses: Int,
    ): Action {
        if (userDragging) return Action.CANCELLED
        if (metrics.totalItemCount <= 0) return Action.DONE
        if (pass >= MAX_SETTLE_PASSES) return Action.DONE
        return if (metrics.isAtBottom) {
            if (consecutiveStablePasses + 1 >= REQUIRED_STABLE_PASSES) {
                Action.DONE
            } else {
                Action.VERIFY_STABLE
            }
        } else {
            Action.SCROLL_TO_TAIL
        }
    }
}
