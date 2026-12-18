package com.anzhiyu.yuyucode.kit.model

/**
 * Per-entry-ID disclosure state for a session timeline (mirrors iOS `SessionDisclosureStore`).
 *
 * Keying expand/collapse state by stable entry IDs lets each row toggle instantaneously without
 * triggering sibling recomposition or animated layout thrash inside scrolling lists.
 */
class SessionDisclosureStore {
    private val entryOverrides = HashMap<String, Boolean>()
    private val workGroupOverrides = HashMap<String, Boolean>()
    private val changesExpandedCards = HashSet<String>()
    private val changesExpandedFiles = HashSet<String>()

    /** Returns the effective expanded state for a tool or thought entry [id]. */
    fun isEntryExpanded(id: String, defaultExpanded: Boolean = false): Boolean =
        entryOverrides[id] ?: defaultExpanded

    /** Sets the explicit expanded override for a tool or thought entry [id]. */
    fun setEntryExpanded(id: String, expanded: Boolean) {
        entryOverrides[id] = expanded
    }

    /** Toggles the expanded state for a tool or thought entry [id] and returns the new state. */
    fun toggleEntry(id: String, defaultExpanded: Boolean = false): Boolean {
        val next = !isEntryExpanded(id, defaultExpanded)
        entryOverrides[id] = next
        return next
    }

    /** Returns the effective expanded state for a work group [groupId]. */
    fun isWorkGroupExpanded(groupId: String, defaultExpanded: Boolean = false): Boolean =
        workGroupOverrides[groupId] ?: defaultExpanded

    /** Sets the explicit expanded override for a work group [groupId]. */
    fun setWorkGroupExpanded(groupId: String, expanded: Boolean) {
        workGroupOverrides[groupId] = expanded
    }

    /** Toggles a work group [groupId] and returns the new state. */
    fun toggleWorkGroup(groupId: String, defaultExpanded: Boolean = false): Boolean {
        val next = !isWorkGroupExpanded(groupId, defaultExpanded)
        workGroupOverrides[groupId] = next
        return next
    }

    /** True when a `ChangesCard` [cardId] has expanded beyond its top 3 files. */
    fun isChangesShowAll(cardId: String): Boolean = cardId in changesExpandedCards

    /** Toggles "Show N more files" / "Show less" on a `ChangesCard` [cardId]. */
    fun toggleChangesShowAll(cardId: String): Boolean {
        return if (changesExpandedCards.add(cardId)) {
            true
        } else {
            changesExpandedCards.remove(cardId)
            false
        }
    }

    /** True when an individual file row [fileKey] inside a `ChangesCard` is expanded to show its diff. */
    fun isChangesFileExpanded(fileKey: String): Boolean = fileKey in changesExpandedFiles

    /** Toggles an individual file diff row inside a `ChangesCard`. */
    fun toggleChangesFile(fileKey: String): Boolean {
        return if (changesExpandedFiles.add(fileKey)) {
            true
        } else {
            changesExpandedFiles.remove(fileKey)
            false
        }
    }

    /** Clears all disclosure overrides for the session. */
    fun clear() {
        entryOverrides.clear()
        workGroupOverrides.clear()
        changesExpandedCards.clear()
        changesExpandedFiles.clear()
    }
}
