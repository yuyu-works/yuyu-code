package com.anzhiyu.yuyucode.kit.model

/**
 * The input already follows the host's recency or chosen project order. Only active ties stick.
 * A row in [follows] stays right below the row it names, and the two are placed by the more
 * pressing of their states. Manual project or Bot orders are preserved verbatim.
 */
fun orderHomeCards(
    rows: List<HomeListItem>,
    main: String?,
    previous: Map<String, Int>,
    projectSort: SessionSort?,
    follows: Map<String, String> = emptyMap(),
    manualOrder: Boolean = false,
): List<HomeListItem> {
    if (manualOrder || projectSort == SessionSort.CUSTOM) return rows
    val ids = rows.mapTo(hashSetOf()) { it.id }
    fun lead(item: HomeListItem) = follows[item.id]?.takeIf { it in ids && it !in follows }
    val below = rows.filter { lead(it) != null }.groupBy { lead(it) }
    fun state(item: HomeListItem) = below[item.id].orEmpty().minOfOrNull { it.state }?.let { minOf(it, item.state) } ?: item.state
    return rows.filter { lead(it) == null }.sortedWith(
        compareBy<HomeListItem> { it.id != main }
            .thenBy { state(it) }
            .thenBy {
                if (state(it) != HomeListState.READ && (projectSort == null || projectSort == SessionSort.ACTIVITY)) {
                    previous[it.id] ?: Int.MAX_VALUE
                } else 0
            },
    ).flatMap { listOf(it) + below[it.id].orEmpty() }
}
