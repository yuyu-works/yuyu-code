package com.anzhiyu.yuyucode.android.ui.composer

import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.UserEntry
import com.anzhiyu.yuyucode.kit.model.plainText

internal const val COMPOSER_HISTORY_LIMIT = 40

/**
 * Returns the trimmed text when [entry] belongs in composer send history, or null for
 * inter-session messages (`from`), app-generated messages (`kettu` or `kettuEvent`), approval
 * receipts (`approval`), and blank entries.
 */
internal fun recallableHistoryText(entry: UserEntry): String? {
    if (entry.from != null || entry.kettu == true || entry.kettuEvent != null || entry.approval == true) {
        return null
    }
    return entry.content.plainText().trim().takeIf { it.isNotEmpty() }
}

/**
 * Merges locally sent history with recallable user messages from the thread (newest first),
 * preserving order, deduplicating entries, and capping at [limit].
 */
internal fun combineComposerHistory(
    sentHistory: List<String>,
    entries: List<ThreadEntry>,
    limit: Int = COMPOSER_HISTORY_LIMIT,
): List<String> {
    val fromThread = entries.asReversed()
        .filterIsInstance<ThreadEntry.User>()
        .mapNotNull { recallableHistoryText(it.entry) }
    return (sentHistory + fromThread).distinct().take(limit)
}
