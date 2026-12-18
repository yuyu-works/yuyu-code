package com.anzhiyu.yuyucode.android.ui.common

import com.anzhiyu.yuyucode.kit.model.ImportableSession

/**
 * Pure deduplication and key-scoping utilities for Compose `LazyColumn` / `LazyRow` lists.
 *
 * Guarantees that duplicate upstream records (such as overlapping pagination pages or repeated
 * session IDs across sections) can never trigger Compose's
 * `IllegalArgumentException: Key "..." was already used`.
 */
object LazyListKeyUtils {

    /**
     * Returns a list containing only the first element for each key returned by [keyOf],
     * preserving the original order of first appearances.
     */
    fun <T, K> deduplicateByKey(
        items: List<T>,
        keyOf: (T) -> K,
    ): List<T> {
        if (items.size <= 1) return items
        val seen = HashSet<K>(items.size)
        val result = ArrayList<T>(items.size)
        for (item in items) {
            if (seen.add(keyOf(item))) {
                result.add(item)
            }
        }
        return result
    }

    /**
     * Merges and deduplicates [ImportableSession] pages by `acpSessionId`, preserving order.
     * Prevents duplicate Compose keys such as `"codex_<uuid>"` when initial listings or
     * cursor-paginated pages return overlapping session IDs.
     */
    fun deduplicateImportableSessions(
        existing: List<ImportableSession>,
        incoming: List<ImportableSession> = emptyList(),
    ): List<ImportableSession> {
        if (incoming.isEmpty()) {
            return deduplicateByKey(existing) { it.acpSessionId }
        }
        val combined = ArrayList<ImportableSession>(existing.size + incoming.size)
        combined.addAll(existing)
        combined.addAll(incoming)
        return deduplicateByKey(combined) { it.acpSessionId }
    }

    /**
     * Builds a deterministic, section-scoped Compose LazyList key so identical raw IDs in
     * distinct sections or sources never collide inside the same `LazyColumn` / `LazyRow`.
     */
    fun scopedKey(scope: String, rawId: String): String = "${scope}_${rawId}"

    /**
     * Deduplicates items within and across ordered sections so a given logical ID appears at most
     * once across the whole `LazyColumn` while preserving section order and first-seen placement.
     */
    fun <S, T> deduplicateAcrossSections(
        sections: List<Pair<S, List<T>>>,
        keyOf: (T) -> String,
    ): List<Pair<S, List<T>>> {
        val seen = HashSet<String>()
        return sections.mapNotNull { (section, items) ->
            val unique = items.filter { seen.add(keyOf(it)) }
            if (unique.isEmpty()) null else section to unique
        }
    }
}
