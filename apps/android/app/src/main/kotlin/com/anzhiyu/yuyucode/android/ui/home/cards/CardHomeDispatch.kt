package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.buildBotHomeHostSnapshots
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.model.BotSessionChildren
import com.anzhiyu.yuyucode.kit.model.isBotWorkListedInProject
import com.anzhiyu.yuyucode.kit.model.resolveBotHomeHost

/** Normal project trees deliberately omit Bot work. Index it once by its execution project or owning Bot. */
internal class CardHomeDispatch(
    snapshot: HomeProjectsSnapshot,
    bots: List<HomeBotItem>,
    questions: Questions,
) {
    val byBot = mutableMapOf<String, MutableList<CardHomeRow>>()
    val byProject = mutableMapOf<String, MutableList<CardHomeRow>>()
    private val children = mutableMapOf<String, BotSessionChildren>()

    fun withChildren(node: HomeNode): HomeNode {
        if (node.session == null) return node
        return node.withBotChildren(children.getOrPut(node.host.id) { node.hostState.botChildren() })
    }

    init {
        val hosts = buildBotHomeHostSnapshots(snapshot.groups.associate { it.id to it.hostState })
        val owners = bots.associateBy { it.key }
        val projects = snapshot.allFlatEditableItems.filter { it.project != null }.associateBy { it.id }
        for (group in snapshot.groups) {
            val state = group.hostState
            for (session in state.sessions.distinctBy { it.id }) {
                if (!session.isBotWork || session.prepared != null || state.isSessionArchived(session.id)) continue
                val ref = session.bot ?: continue
                val owner = owners["${resolveBotHomeHost(group.id, ref, hosts)}/${ref.botId}"]
                val project = if (session.isBotWorkListedInProject(owner?.bot)) {
                    projects["${group.id}/${session.projectPath}"]
                } else null
                val node = withChildren(HomeNode(group.host, state, session))
                val asks = questions.forNode(node)
                val row = CardHomeRow(
                    key = node.stableListKey, title = node.title, agent = session.agentId.ifBlank { owner?.bot?.agentId.orEmpty() },
                    node = node, bot = owner, project = project, route = AppRoute.Session(SessionRef(group.id, session.id)),
                    waiting = asks.size, request = asks.firstHeadline(),
                )
                if (project != null) byProject.getOrPut(project.id) { mutableListOf() }.add(row)
                else if (owner != null) byBot.getOrPut(owner.key) { mutableListOf() }.add(row)
            }
        }
    }

    fun projectRows(project: HomeProject): List<CardHomeRow> {
        val work = byProject[project.id].orEmpty().sortedByDescending { it.node.updatedAt }
        return work.groupBy { it.bot?.key }.flatMap { (_, batch) ->
            val first = batch.first()
            val owner = first.bot
            if (batch.size == 1 || owner == null) batch
            else listOf(
                first.copy(
                    key = "batch:${project.id}/${owner.key}", title = owner.bot.name, agent = owner.bot.agentId,
                    route = AppRoute.BotWorkRecord(owner.host.id, owner.bot.id, project.id), batch = batch,
                    waiting = batch.sumOf { it.waiting }, running = batch.sumOf { it.running },
                    fresh = batch.any { it.fresh },
                ),
            )
        }
    }
}
