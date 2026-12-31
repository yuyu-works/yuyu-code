package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.HomeListItem
import com.anzhiyu.yuyucode.kit.model.HomeListKind
import com.anzhiyu.yuyucode.kit.model.HomeListPlan
import com.anzhiyu.yuyucode.kit.model.HomeListState
import com.anzhiyu.yuyucode.kit.model.HomeListStack
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.homeListPlan
import com.anzhiyu.yuyucode.kit.model.orderHomeCards

internal data class CardList(
    val ordered: List<HomeListItem>,
    val byKey: Map<String, CardHomeRow>,
    val plan: HomeListPlan,
)

private fun CardHomeRow.item() = HomeListItem(
    key,
    when {
        waiting > 0 -> HomeListState.WAIT
        running > 0 -> HomeListState.RUN
        fresh -> HomeListState.NEW
        else -> HomeListState.READ
    },
    running = running,
    waiting = waiting,
)

internal fun CardHomeSection.plan(limits: HomeListLimits, previous: Map<String, Int>): CardList {
    val main = if (bot != null) rows.firstOrNull()?.key else null
    val sort = project?.let { item ->
        if (item.project == null) item.hostState.noProject?.sessionSort else item.project.sessionSort
    }
    val ordered = orderHomeCards(
        rows.map { it.item() }, main, previous, sort,
        follows = if (sort == SessionSort.CUSTOM) emptyMap() else runsBelowTheirSource(),
    )
    return CardList(
        ordered, rows.associateBy { it.key },
        homeListPlan(
            if (bot == null) HomeListKind.PROJECT else HomeListKind.BOT,
            ordered, max = limits.max, short = limits.short,
        ),
    )
}

/** The row of each running workflow, with the row of the conversation it came from. */
private fun CardHomeSection.runsBelowTheirSource(): Map<String, String> {
    val sources = rows.filter { it.node.session != null }.associate { it.node.parentId to it.key }
    return buildMap {
        for (row in rows) {
            val run = row.node.task?.takeIf { it.isActiveWorkflowTask && !it.isPinned } ?: continue
            sources[run.from?.sessionId]?.let { put(row.key, it) }
        }
    }
}

@Composable
internal fun rememberCardLists(sections: List<CardHomeSection>): Map<String, CardList> {
    val limits = rememberHomeListLimits()
    val previous = remember { mutableMapOf<String, Map<String, Int>>() }
    val lists = remember(sections, limits) {
        sections.associate { it.key to it.plan(limits, previous[it.key].orEmpty()) }
    }
    val ranks = remember(lists) {
        lists.mapValues { (_, list) -> list.ordered.mapIndexed { index, row -> row.id to index }.toMap() }
    }
    SideEffect {
        previous.clear()
        previous.putAll(ranks)
    }
    return lists
}

internal fun LazyListScope.cardList(section: CardHomeSection, state: CardHomeState, reveal: CardReveal?) {
    val list = state.lists.getValue(section.key)
    val plan = list.plan
    val shortKey = "card-short:${section.key}"
    val short = plan.canShorten && state.folds[shortKey] == true
    val visible = if (short) plan.short.orEmpty() else plan.full
    val stack = if (short) plan.shortStack else plan.fullStack
    val toggle: (() -> Unit)? = if (plan.canShorten) ({
        state.motion.change(section.key, opening = short, visibleCount = visible.size) {
            state.app.setHomeFolds(mapOf(section.key to true, shortKey to !short))
        }
    }) else null
    val lengthOnly = reveal?.lengthOnly == true
    val rows = if (lengthOnly) plan.full else visible
    val fixed = if (lengthOnly) plan.short.orEmpty() else emptyList()
    val moving = rows.size - fixed.size
    var position = 0
    rows.forEach { key ->
        val clip = if (reveal == null || key in fixed) Modifier else reveal.row(position++, moving)
        cardRow(list.byKey.getValue(key), state, reveal = clip)
    }
    val tailClip = if (reveal != null && !lengthOnly) reveal.row(0, 1, tail = true) else Modifier
    if (stack != null || section.dispatched.isNotEmpty()) {
        item("tail:${section.key}", contentType = "tail") {
            val bot = section.bot
            val project = section.project
            val title = when {
                project != null -> YuyuStrings.tf("All ^[%lld session](inflect: true)", section.count)
                stack != null -> YuyuStrings.tf("All ^[%lld chat](inflect: true)", section.count)
                else -> YuyuStrings.tf("^[%lld dispatched session](inflect: true)", section.dispatched.size)
            }
            val tail = stackDetail(stack, list, section.dispatched)
            HomeStackCard(
                title = title, subtitle = tail.text, agents = tail.agents,
                running = tail.running > 0, waiting = tail.waiting,
                onClick = {
                    when {
                        project != null -> state.actions.openProject(project)
                        bot != null && stack == null -> state.actions.navigate(AppRoute.BotWorkRecord(bot.host.id, bot.bot.id))
                        bot != null -> state.actions.navigate(AppRoute.BotPage(bot.host.id, bot.bot.id))
                    }
                },
                shortened = short, onToggle = toggle,
                modifier = cardPlacement(state).then(tailClip).padding(horizontal = 12.dp).padding(bottom = 12.dp),
            )
        }
    } else if (toggle != null) {
        item("tail:${section.key}", contentType = "tail") {
            Box(cardPlacement(state).then(tailClip).padding(horizontal = 12.dp)) { HomeShortenRow(toggle) }
        }
    }
}

internal data class StackDetail(
    val text: String,
    val agents: List<String>,
    val running: Int,
    val waiting: Int,
)

internal fun homeStackCounts(running: Int, waiting: Int, fresh: Int, dispatchOnly: Boolean): String =
    buildList {
        if (running > 0) {
            add(if (dispatchOnly) YuyuStrings.tf("%lld running", running) else YuyuStrings.tf("%lld more running", running))
        }
        if (waiting > 0) add(YuyuStrings.tf("%lld need you", waiting))
        if (fresh > 0) add(YuyuStrings.tf("%lld new (Home)", fresh))
    }.joinToString(" · ")

/** The standalone dispatch stack and the combined stack both count only hidden work. */
internal fun stackDetail(
    stack: HomeListStack?,
    list: CardList,
    dispatched: List<CardHomeRow>,
): StackDetail {
    val running = (stack?.running ?: 0) + dispatched.sumOf { it.running }
    val waiting = (stack?.waiting ?: 0) + dispatched.sumOf { it.waiting }
    val fresh = (stack?.fresh ?: 0) + dispatched.count { it.priority == 2 }
    val detail = homeStackCounts(running, waiting, fresh, dispatchOnly = stack == null).ifEmpty {
        buildList {
            stack?.names.orEmpty().forEach { add(list.byKey.getValue(it).title) }
            dispatched.take(3 - size).forEach { add(it.title) }
        }.joinToString(" · ")
    }
    val marks = stack?.marks.orEmpty().map { list.byKey.getValue(it).agent }
    return StackDetail(
        detail, marks + dispatched.take(4 - marks.size).map { it.agent }, running, waiting,
    )
}
