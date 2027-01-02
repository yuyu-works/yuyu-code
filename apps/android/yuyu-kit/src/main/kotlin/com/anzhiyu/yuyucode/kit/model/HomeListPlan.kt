package com.anzhiyu.yuyucode.kit.model

enum class HomeListKind { BOT, PROJECT }

enum class HomeListState { WAIT, RUN, NEW, READ }

/** A row can group several pending requests and independently running sessions. */
data class HomeListItem(
    val id: String,
    val state: HomeListState,
    val running: Int = if (state == HomeListState.RUN) 1 else 0,
    val waiting: Int = if (state == HomeListState.WAIT) 1 else 0,
)

/** Summary of items omitted from the visible slice, including unloaded rows counted in [more]. */
data class HomeListStack(
    val more: Int,
    val running: Int,
    val waiting: Int,
    val fresh: Int,
    val marks: List<String>,
    val names: List<String>,
)

data class HomeListPlan(
    val opensByItself: Boolean?,
    val full: List<String>,
    val fullStack: HomeListStack?,
    val short: List<String>?,
    val shortStack: HomeListStack?,
) {
    val canShorten: Boolean get() = short != null
}

/** Input is in display order (main chat first for Bots). [total] includes rows not loaded yet. */
fun homeListPlan(
    kind: HomeListKind,
    items: List<HomeListItem>,
    max: Int = 5,
    short: Int = 1,
    total: Int = items.size,
    selectedId: String? = null,
): HomeListPlan {
    val limit = max.coerceAtLeast(1)
    val all = maxOf(total, items.size)
    val hasActivity = items.any { it.state != HomeListState.READ || it.running > 0 }
    val firstWaiting = items.firstOrNull { it.state == HomeListState.WAIT }
    fun takeRows(count: Int): List<String> {
        val picked = HashSet<String>(count + 2)
        for (i in 0 until minOf(count, items.size)) picked.add(items[i].id)
        if (firstWaiting != null) picked.add(firstWaiting.id)
        if (selectedId != null && items.any { it.id == selectedId }) picked.add(selectedId)
        return items.mapNotNull { item -> item.id.takeIf { it in picked } }
    }

    val full = takeRows(limit).let { ids ->
        if (all == items.size && items.size - ids.size == 1) items.map { it.id } else ids
    }
    val fewer = takeRows(short.coerceAtLeast(1))
    val canShorten = full.size > fewer.size && all - fewer.size > 1

    fun stack(visible: List<String>): HomeListStack? {
        val more = all - visible.size
        if (more <= 0) return null
        val shown = visible.toHashSet()
        val hidden = items.filterNot { it.id in shown }
        val running = hidden.sumOf { it.running }
        val waiting = hidden.sumOf { it.waiting }
        val fresh = hidden.count { it.state == HomeListState.NEW }
        return HomeListStack(
            more = more,
            running = running,
            waiting = waiting,
            fresh = fresh,
            marks = hidden.take(4).map { it.id },
            names = if (running + waiting + fresh == 0) hidden.take(3).map { it.id } else emptyList(),
        )
    }

    return HomeListPlan(
        opensByItself = if (kind == HomeListKind.BOT) all <= limit || hasActivity else null,
        full = full,
        fullStack = stack(full),
        short = if (canShorten) fewer else null,
        shortStack = if (canShorten) stack(fewer) else null,
    )
}
