package com.anzhiyu.yuyucode.kit.model

/** The input already follows the host's recency or chosen project order. Only active ties stick. */
fun orderHomeCards(
    rows: List<HomeListItem>,
    main: String?,
    previous: Map<String, Int>,
    projectSort: SessionSort?,
): List<HomeListItem> = rows.sortedWith(
    compareBy<HomeListItem> { it.id != main }
        .thenBy { it.state }
        .thenBy {
            if (it.state != HomeListState.READ && (projectSort == null || projectSort == SessionSort.ACTIVITY)) {
                previous[it.id] ?: Int.MAX_VALUE
            } else 0
        },
)
