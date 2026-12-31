package com.anzhiyu.yuyucode.android.ui.bots

/**
 * Coordinates generation-checked photo decoding, single-flight upload, and unmount invalidation
 * for `BotAvatarPickerSheet`.
 */
internal class BotAvatarPickerCoordinator {
    var pickSeq: Int = 0
        private set
    var decoding: Boolean = false
        private set
    var uploading: Boolean = false
        private set
    var disposed: Boolean = false
        private set

    val busy: Boolean get() = decoding || uploading

    /** Starts a new photo decode turn unless uploading or disposed; returns its token or `null`. */
    fun beginPick(): Int? {
        if (uploading || disposed) return null
        pickSeq += 1
        decoding = true
        return pickSeq
    }

    /**
     * Finalizes a decode attempt for [token]. Clears [decoding] when [token] is the latest turn.
     * Returns `false` if a newer pick superseded it, an upload started, or the sheet was disposed
     * (callers should recycle any newly decoded bitmap when `false`).
     */
    fun acceptPick(token: Int): Boolean {
        if (token == pickSeq) {
            decoding = false
        }
        return !disposed && !uploading && token == pickSeq
    }

    /** Clears [decoding] if [token] is still the latest pick turn (e.g. on coroutine cancellation). */
    fun finishPick(token: Int) {
        if (token == pickSeq) {
            decoding = false
        }
    }

    /** Starts a single-flight upload when idle and active; returns its token or `null` on double-tap. */
    fun beginUpload(): Int? {
        if (uploading || decoding || disposed) return null
        pickSeq += 1
        uploading = true
        return pickSeq
    }

    /** Whether an in-flight upload for [token] is still active and allowed to apply its result. */
    fun isUploadCurrent(token: Int): Boolean =
        !disposed && uploading && token == pickSeq

    /** Ends the active upload turn for [token]. */
    fun finishUpload(token: Int) {
        if (token == pickSeq) {
            uploading = false
        }
    }

    /** Invalidates any in-flight pick or upload when the sheet leaves composition. */
    fun dispose() {
        disposed = true
        pickSeq += 1
        decoding = false
        uploading = false
    }
}
