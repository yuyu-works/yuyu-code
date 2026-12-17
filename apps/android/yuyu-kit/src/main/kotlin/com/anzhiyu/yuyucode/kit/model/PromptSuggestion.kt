package com.anzhiyu.yuyucode.kit.model

/**
 * Pure formatting and display eligibility rules for an inline next-message suggestion
 * (Plan B1: gray inline preview + trailing `→|` acceptance pill).
 */
object PromptSuggestion {

    /** Input state deciding whether an inline suggestion may be shown in the composer. */
    data class VisibilityInput(
        val suggestion: String?,
        val draftText: String,
        val hasAttachments: Boolean,
        val isRunning: Boolean,
        val isDisabled: Boolean,
        val hasPendingRequests: Boolean,
        val isHeldOut: Boolean,
        val isSwitchingAgent: Boolean,
        val isRewound: Boolean = false,
        val isInFlightSend: Boolean = false,
        val isComposingMarkedText: Boolean = false,
    )

    /**
     * Collapses whitespace runs (including newlines) into single spaces for inline gray preview.
     * Returns null when the suggestion has no visible content.
     */
    fun previewText(raw: String?): String? {
        if (raw == null) return null
        val collapsed = raw.trim().replace(WHITESPACE_RUN, " ")
        return collapsed.ifEmpty { null }
    }

    /**
     * Trims outer whitespace while preserving inner formatting when filling the composer draft
     * or sending immediately.
     */
    fun acceptedText(raw: String?): String? {
        if (raw == null) return null
        val trimmed = raw.trim()
        return trimmed.ifEmpty { null }
    }

    /**
     * Returns true only when the composer is completely clear, idle, interactive, and unobstructed
     * so inline gray text never collides with typed text, IME composition, attachments, or modals.
     */
    fun canDisplay(input: VisibilityInput): Boolean {
        if (previewText(input.suggestion) == null) return false
        if (input.draftText.isNotEmpty()) return false
        if (input.hasAttachments) return false
        if (input.isRunning) return false
        if (input.isDisabled) return false
        if (input.hasPendingRequests) return false
        if (input.isHeldOut) return false
        if (input.isSwitchingAgent) return false
        if (input.isRewound) return false
        if (input.isInFlightSend) return false
        if (input.isComposingMarkedText) return false
        return true
    }

    private val WHITESPACE_RUN = Regex("""\s+""")
}

/**
 * Session-scoped state machine for inline next-message suggestions:
 * - tracks explicit dismissal of the current suggestion string until a new suggestion arrives or
 *   the session enters an active turn,
 * - optimistically hides the suggestion while a send is in flight (via [beginSend] / [endSend])
 *   and restores it if the send fails and no newer suggestion superseded it.
 */
class PromptSuggestionState {

    /** Opaque handle matching an in-flight send to its completion. */
    class HoldToken internal constructor(
        internal val id: Long,
        internal val suggestionAtStart: String?,
    )

    /** Latest raw suggestion text observed from the host (may be blank or null). */
    var rawSuggestion: String? = null
        private set

    private var dismissedSuggestion: String? = null
    private var nextTokenId: Long = 1L
    private val activeHolds = LinkedHashMap<Long, String?>()

    /** True while at least one optimistic send hold is still in flight. */
    val isHoldingForSend: Boolean
        get() = activeHolds.isNotEmpty()

    /**
     * Syncs with the latest session state. When a new suggestion arrives or a turn becomes
     * actively running, any prior dismissal clears so the next suggestion shows cleanly.
     */
    fun observe(suggestion: String?, isRunning: Boolean) {
        val normalized = PromptSuggestion.acceptedText(suggestion)
        if (isRunning) {
            dismissedSuggestion = null
        }
        if (normalized != rawSuggestion) {
            // A different suggestion from the host supersedes any dismissal of the previous one.
            if (normalized != dismissedSuggestion) {
                dismissedSuggestion = null
            }
            rawSuggestion = normalized
        }
    }

    /** Dismisses the currently shown suggestion locally until the host sends a different one. */
    fun dismiss() {
        val current = rawSuggestion ?: return
        dismissedSuggestion = current
    }

    /**
     * Begins an optimistic send hold: hides the current suggestion immediately while the RPC
     * runs, returning a token to pass to [endSend].
     */
    fun beginSend(): HoldToken {
        val token = HoldToken(id = nextTokenId++, suggestionAtStart = rawSuggestion)
        activeHolds[token.id] = token.suggestionAtStart
        return token
    }

    /**
     * Finishes an optimistic send hold:
     * - on success: clears the held suggestion if it has not already been replaced by the host,
     * - on failure: releases the hold so the previous suggestion reappears cleanly.
     */
    fun endSend(token: HoldToken, succeeded: Boolean) {
        activeHolds.remove(token.id) ?: return
        if (succeeded && token.suggestionAtStart != null && rawSuggestion == token.suggestionAtStart) {
            dismissedSuggestion = token.suggestionAtStart
        }
    }

    /** Resets all state (for example when switching sessions or clearing cache). */
    fun clear() {
        rawSuggestion = null
        dismissedSuggestion = null
        activeHolds.clear()
    }

    /**
     * Returns the raw suggestion string eligible for display, or null if hidden, dismissed,
     * held during an in-flight send, or blocked by composer visibility guards.
     */
    fun activeRawSuggestion(): String? {
        if (activeHolds.isNotEmpty()) return null
        val current = rawSuggestion ?: return null
        if (current == dismissedSuggestion) return null
        return current
    }

    /** Evaluates both session-scoped holds/dismissals and composer-level visibility rules. */
    fun visibleSuggestion(input: PromptSuggestion.VisibilityInput): String? {
        val active = activeRawSuggestion() ?: return null
        val merged = input.copy(
            suggestion = active,
            isInFlightSend = input.isInFlightSend || isHoldingForSend,
        )
        return if (PromptSuggestion.canDisplay(merged)) active else null
    }
}
