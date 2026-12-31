package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.NoticeEntry
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.yuyu.shownDescription
import com.anzhiyu.yuyucode.kit.yuyu.shownTitle

/** Machine-readable `NoticeEntry.cause` values from Kettu's thread protocol. */
internal object NoticeCauses {
    const val TURN_FAILED = "turn_failed"
    const val PROTOCOL_CONVERSION_FAILED = "protocol_conversion_failed"
    const val AGENT_STOPPED = "agent_stopped"
    const val OUT_OF_CREDIT = "out_of_credit"
    const val REPORTS_PAUSED = "reports_paused"
    const val UPDATE_RESUMED = "update_resumed"
    const val UPDATE_RESUME_BLOCKED = "update_resume_blocked"
}

/** Visual tone for rendering a [NoticeEntry]. */
internal enum class NoticeVisualTone {
    ERROR,
    WARNING,
    INFO,
}

/** Semantic leading icon for a [NoticeEntry]. */
internal enum class NoticeIconKind {
    ERROR,
    WARNING,
    WALLET,
    PAUSE,
    INFO,
}

/** Primary recovery action offered on the latest actionable [NoticeEntry]. */
internal enum class NoticePrimaryAction {
    /** Re-runs the failed turn via `sessions.retry`. */
    RETRY,

    /** Continues a cut or restart-blocked turn via `sessions.queue("Continue")`. */
    RESUME,
}

/**
 * Presentation attributes derived from [NoticeEntry] severity and semantic `cause`.
 * Raw protocol `cause` strings are never shown as user-facing text.
 */
internal data class NoticePresentation(
    val tone: NoticeVisualTone,
    val icon: NoticeIconKind,
)

/** Navigation action for an MCP-server notice card (opens that server on this session's host). */
internal data class NoticeMcpServerAction(
    val serverId: String,
    val labelKey: String,
)

internal fun resolveNoticeMcpServerAction(entry: NoticeEntry): NoticeMcpServerAction? {
    if (entry.dismissed) return null
    val server = entry.mcpServer ?: return null
    val id = server.id.trim()
    if (id.isEmpty()) return null
    val labelKey = when (server.why) {
        NoticeEntry.McpServer.Why.HELD -> "Review changes"
        NoticeEntry.McpServer.Why.KEY -> "Fill in"
        NoticeEntry.McpServer.Why.SIGN_IN -> "Sign in"
        NoticeEntry.McpServer.Why.FAILED,
        NoticeEntry.McpServer.Why.OTHER,
        -> "Open server"
    }
    return NoticeMcpServerAction(serverId = id, labelKey = labelKey)
}

/** Action affordances resolved for a specific [NoticeEntry] in a thread. */
internal data class NoticeCardActions(
    val primaryAction: NoticePrimaryAction? = null,
    val showUsageAction: Boolean = false,
    val showCopyDetails: Boolean = false,
    val allowAgentSwitch: Boolean = false,
    val mcpServerAction: NoticeMcpServerAction? = null,
) {
    val hasAnyAction: Boolean
        get() = primaryAction != null || showUsageAction || showCopyDetails || allowAgentSwitch || mcpServerAction != null
}

private val RETRYABLE_NOTICE_CAUSES = setOf(
    NoticeCauses.TURN_FAILED,
    NoticeCauses.PROTOCOL_CONVERSION_FAILED,
    NoticeCauses.OUT_OF_CREDIT,
)

private val RESUMABLE_NOTICE_CAUSES = setOf(
    NoticeCauses.AGENT_STOPPED,
    NoticeCauses.UPDATE_RESUME_BLOCKED,
)

/**
 * Resolves the visual tone and icon for [entry] based on its `cause` and `severity`,
 * aligning with Desktop (`basic.tsx` / `out-of-credit.tsx` / `update-resume-notice.tsx`)
 * and iOS (`EntryViews.swift`).
 */
internal fun resolveNoticePresentation(entry: NoticeEntry): NoticePresentation = when (entry.cause) {
    NoticeCauses.OUT_OF_CREDIT -> NoticePresentation(
        tone = NoticeVisualTone.WARNING,
        icon = NoticeIconKind.WALLET,
    )
    NoticeCauses.UPDATE_RESUME_BLOCKED -> NoticePresentation(
        tone = NoticeVisualTone.WARNING,
        icon = NoticeIconKind.WARNING,
    )
    NoticeCauses.UPDATE_RESUMED -> NoticePresentation(
        tone = NoticeVisualTone.INFO,
        icon = NoticeIconKind.INFO,
    )
    NoticeCauses.REPORTS_PAUSED -> NoticePresentation(
        tone = NoticeVisualTone.INFO,
        icon = NoticeIconKind.PAUSE,
    )
    NoticeCauses.AGENT_STOPPED -> NoticePresentation(
        tone = NoticeVisualTone.ERROR,
        icon = NoticeIconKind.ERROR,
    )
    else -> when (entry.severity) {
        NoticeEntry.Severity.ERROR -> NoticePresentation(
            tone = NoticeVisualTone.ERROR,
            icon = NoticeIconKind.ERROR,
        )
        NoticeEntry.Severity.WARNING -> NoticePresentation(
            tone = NoticeVisualTone.WARNING,
            icon = NoticeIconKind.WARNING,
        )
        NoticeEntry.Severity.INFO -> NoticePresentation(
            tone = NoticeVisualTone.INFO,
            icon = NoticeIconKind.INFO,
        )
    }
}

/**
 * Builds the plain-text details copied by the "Copy details" action.
 * Intentionally excludes raw protocol `cause` identifiers.
 */
internal fun formatNoticeCopyText(entry: NoticeEntry): String =
    listOfNotNull(
        entry.shownTitle.trim().takeIf { it.isNotEmpty() },
        entry.shownDescription?.trim()?.takeIf { it.isNotEmpty() },
    ).joinToString("\n")

/**
 * Computes actionable notice affordances by entry id for the current thread snapshot.
 *
 * Rules aligned with Desktop (`failed-turn.tsx`, `cut-turn.tsx`, `update-resume.ts`, `thread.ts`)
 * and iOS (`EntryViews.swift`):
 * - No actions offline, archived, or outside ready/closed except explicit Bot work startup failures.
 * - At most one trailing turn-ending notice receives actions; historical notices and non-retryable
 *   error notices (such as mode-switch errors with `cause == null`) never show Retry.
 * - Failed turns, protocol conversion failures and credit errors offer Retry (plus View usage for
 *   `out_of_credit`).
 * - `agent_stopped` and `update_resume_blocked` offer Resume on top-level `user` sessions while
 *   still in the latest turn.
 * - Nothing once the worktree's record is unreadable: the host never runs the session again then.
 */
internal fun resolveNoticeCardActionsMap(
    entries: List<ThreadEntry>,
    hasOlder: Boolean,
    status: SessionStatus?,
    origin: SessionOrigin?,
    isOnline: Boolean,
    isArchived: Boolean = false,
    botWorkRetry: SessionSummary? = null,
    lastTurn: LastTurn? = null,
    worktree: SessionWorktree? = null,
    allowLatePlan: Boolean = false,
): Map<String, NoticeCardActions> {
    val mcpActions = buildMap<String, NoticeMcpServerAction> {
        for (item in entries) {
            if (item is ThreadEntry.Notice) {
                resolveNoticeMcpServerAction(item.entry)?.let { put(item.entry.id, it) }
            }
        }
    }
    val recovery = resolveRecoveryNoticeActionsMap(
        entries = entries,
        hasOlder = hasOlder,
        status = status,
        origin = origin,
        isOnline = isOnline,
        isArchived = isArchived,
        botWorkRetry = botWorkRetry,
        lastTurn = lastTurn,
        worktree = worktree,
        allowLatePlan = allowLatePlan,
    )
    if (mcpActions.isEmpty()) return recovery
    val merged = LinkedHashMap<String, NoticeCardActions>(recovery.size + mcpActions.size)
    for ((id, action) in mcpActions) {
        merged[id] = recovery[id]?.copy(mcpServerAction = action) ?: NoticeCardActions(mcpServerAction = action)
    }
    for ((id, action) in recovery) {
        if (id !in merged) merged[id] = action
    }
    return merged
}

private fun resolveRecoveryNoticeActionsMap(
    entries: List<ThreadEntry>,
    hasOlder: Boolean,
    status: SessionStatus?,
    origin: SessionOrigin?,
    isOnline: Boolean,
    isArchived: Boolean,
    botWorkRetry: SessionSummary?,
    lastTurn: LastTurn?,
    worktree: SessionWorktree?,
    allowLatePlan: Boolean,
): Map<String, NoticeCardActions> {
    if (!isOnline || isArchived || origin == SessionOrigin.SUBAGENT) return emptyMap()
    if (worktree?.isUnreadable == true) return emptyMap()
    val canSwitch = origin == SessionOrigin.BOT_WORK && botWorkRetry?.canRetryBotWorkWithAgent == true
    val failedStop = canSwitch &&
        (botWorkRetry?.endedReason == LastTurn.Reason.FAILED || botWorkRetry?.endedReason == LastTurn.Reason.LIMIT)
    val retryable = when {
        canSwitch && (status == SessionStatus.AUTH_REQUIRED || status == SessionStatus.FAILED) ->
            (entries.lastOrNull() as? ThreadEntry.Notice)?.entry?.takeIf {
                it.severity == NoticeEntry.Severity.ERROR &&
                    (it.cause !in RESUMABLE_NOTICE_CAUSES || (it.cause == NoticeCauses.AGENT_STOPPED && failedStop))
            }
        status == SessionStatus.READY || status == SessionStatus.CLOSED ->
            findTrailingRetryableNotice(entries, hasOlder, failedStop, allowLatePlan)
        else -> return emptyMap()
    }
    if (retryable != null) {
        return mapOf(
            retryable.id to NoticeCardActions(
                // A process exit is actionable only through the failed Bot work handoff.
                primaryAction = if (retryable.cause == NoticeCauses.AGENT_STOPPED) null else NoticePrimaryAction.RETRY,
                allowAgentSwitch = canSwitch || (
                    origin == SessionOrigin.USER && retryable.cause == NoticeCauses.TURN_FAILED &&
                        lastTurn?.reason == LastTurn.Reason.FAILED && lastTurn.switchAgentNoticeId == retryable.id
                    ),
                showUsageAction = retryable.cause == NoticeCauses.OUT_OF_CREDIT,
                showCopyDetails = true,
            ),
        )
    }

    val resumable = if (origin == SessionOrigin.USER) {
        findLatestTurnResumableNotice(entries)
    } else {
        null
    }
    if (resumable != null) {
        return mapOf(
            resumable.id to NoticeCardActions(
                primaryAction = NoticePrimaryAction.RESUME,
                showUsageAction = false,
                showCopyDetails = true,
            ),
        )
    }

    return emptyMap()
}

/**
 * Mirrors Desktop `retryableTurn` + `trailingRetryableNotice` (`kettu/src/shared/thread.ts`):
 * finds the trailing retryable failure notice of the latest turn, ignoring
 * trailing non-turn-ending notices, git events and results of workflows, while stopping if newer
 * work, a turn end, or another turn-ending notice came after it.
 */
private fun findTrailingRetryableNotice(
    entries: List<ThreadEntry>,
    hasOlder: Boolean,
    failedStop: Boolean,
    allowLatePlan: Boolean,
): NoticeEntry? {
    var latePlan = false
    var candidate: NoticeEntry? = null
    for (i in entries.lastIndex downTo 0) {
        when (val item = entries[i]) {
            is ThreadEntry.User -> {
                if (item.entry.steered != true) {
                    return candidate
                }
            }
            is ThreadEntry.Plan -> {
                if (candidate == null) {
                    if (!allowLatePlan) return null
                    latePlan = true
                }
            }
            is ThreadEntry.Notice -> {
                if (item.entry.dismissed) continue
                if (candidate == null) {
                    val cause = item.entry.cause
                    if (cause in RETRYABLE_NOTICE_CAUSES || (cause == NoticeCauses.AGENT_STOPPED && failedStop)) {
                        if (latePlan && cause != NoticeCauses.TURN_FAILED) return null
                        candidate = item.entry
                    } else if (cause in RESUMABLE_NOTICE_CAUSES) {
                        // A newer agent_stopped / update_resume_blocked supersedes earlier failures.
                        return null
                    }
                }
            }
            is ThreadEntry.Git, is ThreadEntry.TaskDelivery -> Unit
            else -> {
                if (candidate == null) return null
            }
        }
    }
    // Without an opening user prompt on this page, retry is valid only when earlier pages exist
    // (matching Desktop `failed-turn.tsx` and host `sessions.retry` for paged threads).
    return if (hasOlder) candidate else null
}

/**
 * Mirrors Desktop `CutTurnEnd` (`cut-turn.tsx`) and `UpdateResumeBlockedNotice`
 * (`update-resume.ts`): finds the latest `agent_stopped` or `update_resume_blocked` notice
 * within the latest turn (no newer non-steered user message, turn completion, or newer
 * retryable failure after it).
 */
private fun findLatestTurnResumableNotice(entries: List<ThreadEntry>): NoticeEntry? {
    for (i in entries.lastIndex downTo 0) {
        when (val item = entries[i]) {
            is ThreadEntry.User -> {
                if (item.entry.steered != true) return null
            }
            is ThreadEntry.Notice -> {
                val cause = item.entry.cause
                if (cause in RESUMABLE_NOTICE_CAUSES) return item.entry
                if (cause in RETRYABLE_NOTICE_CAUSES) return null
            }
            is ThreadEntry.TurnEnd -> return null
            else -> Unit
        }
    }
    return null
}

/** What can still run in a session whose worktree and branch are gone (#418). */
internal enum class WorktreeGoneNext {
    /** The next message, which makes a new worktree, so the composer stays. */
    MESSAGE,

    /** Bot work takes no messages, but Retry on its failed turn makes a new worktree too. */
    RETRY,

    /** Nothing: the host never makes a worktree again from a record it could not read. */
    NOTHING,
}

/** Null while the worktree is there, and where neither a message nor Retry is on offer anyway. */
internal fun worktreeGoneNext(
    summary: SessionSummary?,
    isArchived: Boolean,
    noticeActionsById: Map<String, NoticeCardActions>,
): WorktreeGoneNext? {
    val worktree = summary?.worktree?.takeIf { it.state == "gone" } ?: return null
    return when {
        isArchived || summary.origin == SessionOrigin.SUBAGENT -> null
        worktree.isUnreadable -> WorktreeGoneNext.NOTHING
        !summary.isBotWork -> WorktreeGoneNext.MESSAGE
        noticeActionsById.values.any { it.primaryAction == NoticePrimaryAction.RETRY || it.allowAgentSwitch } ->
            WorktreeGoneNext.RETRY
        else -> null
    }
}
