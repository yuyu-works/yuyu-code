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
import com.anzhiyu.yuyucode.kit.model.homeListPlan

internal data class CardList(
    val ordered: List<CardHomeRow>,
    val plan: HomeListPlan,
) {
    val byKey = ordered.associateBy { it.key }
}

private fun CardHomeRow.item() = HomeListItem(
    key,
    when {
        waiting > 0 -> HomeListState.WAIT
        running > 0 -> HomeListState.RUN
        fresh -> HomeListState.NEW
        else -> HomeListState.READ
    },
    running,
)

/** Keep ties in their last displayed order when a message updates the host's activity order. */
private fun CardHomeSection.plan(limits: HomeListLimits, previous: Map<String, Int>): CardList {
    val main = if (bot != null) rows.firstOrNull()?.key else null
    val ordered = rows.sortedWith(
        compareBy<CardHomeRow> { it.key != main }
            .thenBy { it.priority }
            .thenBy { previous[it.key] ?: Int.MAX_VALUE },
    )
    return CardList(
        ordered,
        homeListPlan(
            if (bot == null) HomeListKind.PROJECT else HomeListKind.BOT,
            ordered.map { it.item() }, max = limits.max, short = limits.short,
        ),
    )
}

@Composable
internal fun rememberCardLists(sections: List<CardHomeSection>): Map<String, CardList> {
    val limits = rememberHomeListLimits()
    val previous = remember { mutableMapOf<String, Map<String, Int>>() }
    val lists = remember(sections, limits) {
        sections.associate { it.key to it.plan(limits, previous[it.key].orEmpty()) }
    }
    val ranks = remember(lists) {
        lists.mapValues { (_, list) -> list.ordered.mapIndexed { index, row -> row.key to index }.toMap() }
    }
    SideEffect {
        previous.clear()
        previous.putAll(ranks)
    }
    return lists
}

internal fun LazyListScope.cardList(section: CardHomeSection, state: CardHomeState) {
    val list = state.lists.getValue(section.key)
    val plan = list.plan
    val shortKey = "card-short:${section.key}"
    val short = plan.canShorten && state.folds[shortKey] == true
    val visible = if (short) plan.short.orEmpty() else plan.full
    val stack = if (short) plan.shortStack else plan.fullStack
    val toggle: (() -> Unit)? = if (plan.canShorten) ({
        state.app.setHomeFolds(mapOf(section.key to true, shortKey to !short))
    }) else null
    visible.forEach { cardRow(list.byKey.getValue(it), state) }
    if (stack != null) {
        item("stack:${section.key}", contentType = "stack") {
            val label = if (section.bot == null) "All ^[%lld session](inflect: true)" else "All ^[%lld chat](inflect: true)"
            val detail = buildList {
                if (stack.running > 0) add(YuyuStrings.tf("%lld more running", stack.running))
                if (stack.waiting > 0) add(YuyuStrings.tf("%lld need you", stack.waiting))
                if (stack.fresh > 0) add(YuyuStrings.tf("%lld new (Home)", stack.fresh))
                stack.names.forEach { add(list.byKey.getValue(it).title) }
            }
            HomeStackCard(
                title = YuyuStrings.tf(label, section.rows.size), subtitle = detail.joinToString(" · "),
                agents = stack.marks.map { list.byKey.getValue(it).agent },
                onClick = {
                    section.project?.let(state.actions.openProject)
                    section.bot?.let { state.actions.navigate(AppRoute.BotPage(it.host.id, it.bot.id)) }
                },
                shortened = short, onToggle = toggle,
                modifier = Modifier.padding(horizontal = 12.dp).padding(bottom = 12.dp),
            )
        }
    } else if (toggle != null) {
        item("shorten:${section.key}", contentType = "shorten") {
            Box(Modifier.padding(horizontal = 12.dp)) { HomeShortenRow(toggle) }
        }
    }
}
