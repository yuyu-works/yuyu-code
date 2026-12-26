package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.requests.rememberGlobalWaitingEntries
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.kit.model.BotSessionChildren
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort

internal fun HostUiState.botChildren() = BotSessionChildren(sessions.filterNot { isSessionArchived(it.id) })

internal fun HomeNode.withBotChildren(index: BotSessionChildren): HomeNode {
    val id = session?.id ?: return this
    return copy(
        children = index.rows(id).map { HomeChild(session = it.session, level = it.level, subagents = it.agents) },
        subagents = index.agents(id),
    )
}

internal class CardWorkIndex(
    private val source: CardHomeDispatch,
    val questions: Questions,
    val hostStates: Map<String, HostUiState>,
) {
    private val children = mutableMapOf<String, BotSessionChildren>()
    private fun enrich(row: CardHomeRow): CardHomeRow {
        val tree = children.getOrPut(row.node.host.id) { row.node.hostState.botChildren() }
        val node = row.node.withBotChildren(tree)
        return row.copy(node = node, running = if (node.running) 1 else 0, fresh = node.isUnread)
    }
    val byBot = source.byBot.mapValues { (_, rows) -> rows.map(::enrich) }
    val byProject = source.byProject.mapValues { (_, rows) -> rows.map(::enrich) }

    fun projectRows(item: HomeProject): List<CardHomeRow> {
        val enriched = byProject[item.id].orEmpty().associateBy { it.key }
        return source.projectRows(item).map { row ->
            if (row.batch.isEmpty()) enriched.getValue(row.key)
            else row.copy(batch = row.batch.map { enriched.getValue(it.key) })
        }
    }
}

/** Use the same owner resolution, archive filtering and session keys as Home. */
@Composable
internal fun rememberDispatchedRows(app: AppModel): CardWorkIndex {
    val hosts by app.state.collectSliceAsState { it.hosts }
    val (entries, states) = rememberGlobalWaitingEntries(app)
    return remember(hosts, states, entries) {
        val pairs = hosts.mapNotNull { host -> states[host.id]?.let { host to it } }
        val questions = Questions(entries)
        val snapshot = HomeProjectsSnapshot.build(
            pairs, pairs.size > 1, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
            showEmpty = true, flatOrder = emptyList(),
        )
        val bots = pairs.flatMap { (host, state) ->
            if (!host.isPairedBotHomeHost || !state.isPairedBotHomeHost) emptyList()
            else state.bots.map { HomeBotItem(host, state, it) }
        }
        CardWorkIndex(CardHomeDispatch(snapshot, bots, questions), questions, states)
    }
}

@Composable
internal fun WorkBatchRow(owner: HomeBotItem, rows: List<CardHomeRow>, onClick: () -> Unit) {
    val waiting = rows.sumOf { it.waiting }
    val running = rows.count { it.node.running }
    val title = owner.bot.name
    HomeSessionCard(
        title = title,
        subtitle = listOfNotNull(
            if (running > 0) YuyuStrings.tf("%lld running", running) else null,
            if (waiting > 0) YuyuStrings.tf("%lld need you", waiting) else null,
            YuyuStrings.tf("^[%lld session](inflect: true) (Home)", rows.size),
        ).joinToString(" · "),
        agentId = owner.bot.agentId,
        mark = { BotAvatarView(owner.bot.avatar, title, 40.dp) },
        stacked = true,
        waiting = waiting,
        running = running > 0,
        unread = rows.any { it.fresh },
        onClick = onClick,
    )
}
