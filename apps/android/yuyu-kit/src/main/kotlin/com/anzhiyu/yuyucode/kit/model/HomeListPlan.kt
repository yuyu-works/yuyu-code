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

/** Marks and names are row IDs so the UI can resolve current icons and titles. */
data class HomeListStack(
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

/** Input is in display order (main chat first for Bots). Projects keep their own fold policy. */
fun homeListPlan(
    kind: HomeListKind,
    items: List<HomeListItem>,
    max: Int = 5,
    short: Int = 1,
): HomeListPlan {
    val limit = max.coerceAtLeast(1)
    val bot = kind == HomeListKind.BOT
    val largeBot = bot && items.size > limit
    val hasActivity = items.any { it.state != HomeListState.READ || it.running > 0 }
    val candidates = if (largeBot && hasActivity) {
        items.filterIndexed { index, item ->
            index == 0 || item.state != HomeListState.READ || item.running > 0
        }
    } else {
        items
    }
    val firstWaiting = candidates.firstOrNull { it.state == HomeListState.WAIT }
    fun takeRows(count: Int): List<String> = buildList {
        candidates.take(count).mapTo(this) { it.id }
        if (firstWaiting != null && firstWaiting.id !in this) add(firstWaiting.id)
    }

    val full = takeRows(limit).let { ids ->
        if (items.size - ids.size == 1) ids + items.first { it.id !in ids }.id else ids
    }
    val shortened = takeRows(short.coerceAtLeast(1)).takeIf {
        it.size < full.size && items.size - it.size >= 2
    }

    fun stack(visible: List<String>): HomeListStack? {
        if (visible.size == items.size) return null
        val hidden = items.filterNot { it.id in visible }
        val running = hidden.sumOf { it.running }
        val waiting = hidden.sumOf { it.waiting }
        val fresh = hidden.count { it.state == HomeListState.NEW }
        return HomeListStack(
            running, waiting, fresh,
            marks = hidden.take(4).map { it.id },
            names = if (running + waiting + fresh == 0) hidden.take(3).map { it.id } else emptyList(),
        )
    }

    return HomeListPlan(
        opensByItself = if (bot) !largeBot || hasActivity else null,
        full = full,
        fullStack = stack(full),
        short = shortened,
        shortStack = shortened?.let(::stack),
    )
}
