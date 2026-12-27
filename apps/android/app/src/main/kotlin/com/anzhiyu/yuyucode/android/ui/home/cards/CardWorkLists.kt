package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.requests.rememberGlobalWaitingEntries
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import com.anzhiyu.yuyucode.android.ui.home.isWorking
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
    val projects: Map<String, HomeProject>,
    activeProjectId: String? = null,
) {
    // Search uses the Home total, before this page adds private work to the visible rows.
    private val homeWorkCounts = source.byProject.mapValues { it.value.size }

    fun homeSessionCount(project: HomeProject): Int = project.nodes.size + (homeWorkCounts[project.id] ?: 0)

    init {
        // Only the project page also shows work that is active here but absent from Home.
        // Extend this page's private index before grouping, leaving Home and Bot counts untouched.
        val project = activeProjectId?.let { projects[it] }
        if (project != null) {
            val state = project.hostState
            val rows = source.byProject.getOrPut(project.id) { mutableListOf() }
            val listed = rows.mapTo(mutableSetOf()) { it.node.parentId }
            val privateWork = source.byBot.values.asSequence().flatten()
                .filter { it.node.host.id == project.host.id }.associateBy { it.node.parentId }
            for (session in state.sessions) {
                if (!session.isBotWork || session.scratch || session.projectPath != project.project?.path ||
                    session.prepared != null || state.isSessionArchived(session.id) ||
                    !(session.isWorking || session.isWaitingUser) || !listed.add(session.id)
                ) continue
                val known = privateWork[session.id]
                if (known != null) {
                    rows.add(known.copy(project = project))
                } else {
                    // The owning Bot can be unavailable while its execution computer still has the session.
                    val node = HomeNode(project.host, state, session)
                    val asks = questions.forNode(node)
                    rows.add(CardHomeRow(
                        key = node.stableListKey, title = node.title, agent = session.agentId,
                        route = AppRoute.Session(SessionRef(project.host.id, session.id)),
                        node = node, project = project, waiting = asks.size, request = asks.firstHeadline(),
                    ))
                }
            }
        }
    }

    private val children = mutableMapOf<String, BotSessionChildren>()
    private fun enrich(row: CardHomeRow): CardHomeRow {
        val tree = children.getOrPut(row.node.host.id) { row.node.hostState.botChildren() }
        val node = row.node.withBotChildren(tree)
        return row.copy(node = node, running = if (row.waiting == 0 && node.running) 1 else 0, fresh = node.isUnread)
    }
    val byBot = source.byBot.mapValues { (_, rows) -> rows.map(::enrich) }
    val byProject = source.byProject.mapValues { (_, rows) -> rows.map(::enrich) }

    fun projectRows(item: HomeProject): List<CardHomeRow> {
        val enriched = byProject[item.id].orEmpty().associateBy { it.key }
        return source.projectRows(item).map { row ->
            if (row.batch.isEmpty()) return@map enriched.getValue(row.key)
            val batch = row.batch.map { enriched.getValue(it.key) }
            row.copy(batch = batch, running = batch.sumOf { it.running }, fresh = batch.any { it.fresh })
        }
    }
}

/** Use the same owner resolution, archive filtering and session keys as Home. */
@Composable
internal fun rememberDispatchedRows(app: AppModel, activeProjectId: String? = null): CardWorkIndex {
    val hosts by app.state.collectSliceAsState { it.hosts }
    val (entries, states) = rememberGlobalWaitingEntries(app)
    return remember(hosts, states, entries, activeProjectId) {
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
        val projects = snapshot.allFlatEditableItems.filter { it.project != null }.associateBy { it.id }
        val source = CardHomeDispatch(snapshot, bots, questions)
        CardWorkIndex(source, questions, states, projects, activeProjectId)
    }
}

@Composable
internal fun WorkBatchRow(owner: HomeBotItem, batch: CardHomeRow, now: Long, onClick: () -> Unit) {
    HomeSessionCard(
        title = owner.bot.name,
        subtitle = batch.subtitle(now),
        agentId = owner.bot.agentId,
        mark = { BotAvatarView(owner.bot.avatar, owner.bot.name, 40.dp) },
        stacked = true,
        waiting = batch.waiting,
        running = batch.running > 0,
        unread = batch.fresh,
        onClick = onClick,
    )
}
