package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.WorkflowFile

internal enum class WorkflowSheetReadAction {
    NONE,
    READ,
    DISMISS,
}

internal data class WorkflowFileSheetState(
    val isVersionReview: Boolean,
    val loaded: WorkflowFile? = null,
    val loading: Boolean = false,
    val failure: String? = null,
    val activeExpectedHash: String = "",
    val reviewNotice: String? = null,
    val pauseGeneration: Int = 0,
    val loadedReadGeneration: Long? = null,
    val lastReadPendingHash: String? = null,
    val lastAttempt: Int = -1,
    val dismissing: Boolean = false,
) {
    data class ReadStep(
        val state: WorkflowFileSheetState,
        val notifyParent: WorkflowFile? = null,
        val shouldRetry: Boolean = false,
        val shouldDismiss: Boolean = false,
    )

    companion object {
        fun initial(
            isVersionReview: Boolean,
            reusableInitialFile: WorkflowFile?,
            reviewPendingHash: String?,
        ): WorkflowFileSheetState = WorkflowFileSheetState(
            isVersionReview = isVersionReview,
            loaded = reusableInitialFile,
            loading = isVersionReview || reusableInitialFile == null,
            activeExpectedHash = reviewPendingHash.orEmpty(),
        )
    }

    /** Decides whether the sheet effect should stay idle, fetch again, or dismiss. */
    fun effectAction(
        livePendingHash: String?,
        attempt: Int,
        currentReadGeneration: Long,
        isBusy: Boolean,
    ): WorkflowSheetReadAction {
        if (dismissing || isBusy) return WorkflowSheetReadAction.NONE
        if (!isVersionReview) {
            return if (attempt == 0 && loaded != null) {
                WorkflowSheetReadAction.NONE
            } else if (attempt != lastAttempt || (loaded == null && failure == null)) {
                WorkflowSheetReadAction.READ
            } else {
                WorkflowSheetReadAction.NONE
            }
        }
        if (livePendingHash.isNullOrEmpty()) return WorkflowSheetReadAction.DISMISS
        if (attempt != lastAttempt) return WorkflowSheetReadAction.READ
        if (loadedReadGeneration != currentReadGeneration) return WorkflowSheetReadAction.READ
        if (failure != null) {
            return if (lastReadPendingHash != livePendingHash) {
                WorkflowSheetReadAction.READ
            } else {
                WorkflowSheetReadAction.NONE
            }
        }
        val currentLoaded = loaded ?: return WorkflowSheetReadAction.READ
        val loadedEntryPending = currentLoaded.entry.pending?.hash
        if (loadedEntryPending != livePendingHash) return WorkflowSheetReadAction.READ
        val loadedPending = currentLoaded.pending?.hash
        if (loadedPending != null && loadedPending != livePendingHash) return WorkflowSheetReadAction.READ
        return WorkflowSheetReadAction.NONE
    }

    /** Marks the sheet as loading and drops stale review content before issuing a read. */
    fun onReadStarted(attempt: Int, livePendingHash: String?): WorkflowFileSheetState = copy(
        loaded = if (isVersionReview) null else loaded,
        loading = true,
        failure = null,
        pauseGeneration = if (isVersionReview) pauseGeneration + 1 else pauseGeneration,
        lastReadPendingHash = if (isVersionReview) livePendingHash else lastReadPendingHash,
        lastAttempt = attempt,
    )

    /**
     * Checks generation and live pending hash before touching sheet state. A stale success or
     * failure is dropped wholesale so old review text or errors never surface, and a single
     * fresh read is scheduled unless the sheet is busy or closing.
     */
    fun onReadFinished(
        result: Result<WorkflowFile>,
        readToken: Long,
        currentReadGeneration: Long,
        startedPendingHash: String?,
        currentLivePendingHash: String?,
        isBusy: Boolean,
        changedNotice: String = YuyuStrings.t(
            "The file changed while you were looking at it. This is the new version; look at it again before you approve.",
        ),
        defaultError: String = YuyuStrings.t("Couldn't read the file"),
    ): ReadStep {
        if (dismissing) {
            return ReadStep(state = this)
        }
        val pendingShifted = isVersionReview && currentLivePendingHash != startedPendingHash
        if (currentReadGeneration != readToken || pendingShifted) {
            if (isVersionReview && !isBusy && currentLivePendingHash.isNullOrEmpty()) {
                return ReadStep(
                    state = copy(loaded = null, loading = false, dismissing = true),
                    shouldDismiss = true,
                )
            }
            return ReadStep(
                state = this,
                shouldRetry = !isBusy,
            )
        }
        if (result.isFailure) {
            val message = result.exceptionOrNull()?.message ?: defaultError
            return ReadStep(
                state = copy(
                    loading = false,
                    failure = message,
                    loadedReadGeneration = readToken,
                    lastReadPendingHash = if (isVersionReview) startedPendingHash else lastReadPendingHash,
                ),
            )
        }
        val fetched = result.getOrThrow()
        if (isVersionReview && fetched.entry.pending == null) {
            return ReadStep(
                state = copy(loaded = null, loading = false, dismissing = true),
                notifyParent = fetched,
                shouldDismiss = true,
            )
        }
        var nextNotice = reviewNotice
        var nextExpectedHash = activeExpectedHash
        var nextPauseGen = pauseGeneration
        if (isVersionReview) {
            val fetchedPending = fetched.pending
            if (fetchedPending != null && fetchedPending.hash == fetched.entry.pending?.hash) {
                if (activeExpectedHash.isNotEmpty() && activeExpectedHash != fetchedPending.hash) {
                    nextNotice = changedNotice
                }
                nextExpectedHash = fetchedPending.hash
            }
            nextPauseGen = pauseGeneration + 1
        }
        return ReadStep(
            state = copy(
                loaded = fetched,
                loading = false,
                failure = null,
                activeExpectedHash = nextExpectedHash,
                reviewNotice = nextNotice,
                pauseGeneration = nextPauseGen,
                loadedReadGeneration = readToken,
                lastReadPendingHash = if (isVersionReview) fetched.entry.pending?.hash else lastReadPendingHash,
            ),
            notifyParent = fetched,
        )
    }

    fun onConflictReload(
        changedNotice: String = YuyuStrings.t(
            "The file changed while you were looking at it. This is the new version; look at it again before you approve.",
        ),
    ): WorkflowFileSheetState = copy(
        loaded = if (isVersionReview) null else loaded,
        loading = if (isVersionReview) true else loading,
        failure = null,
        reviewNotice = changedNotice,
        pauseGeneration = pauseGeneration + 1,
    )

    fun onActionStarted(): WorkflowFileSheetState = copy(reviewNotice = null)

    fun onActionError(message: String): WorkflowFileSheetState = copy(reviewNotice = message)

    fun onDismissing(): WorkflowFileSheetState = copy(
        loaded = if (isVersionReview) null else loaded,
        loading = false,
        dismissing = true,
    )
}
