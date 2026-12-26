package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.*
import com.anzhiyu.yuyucode.android.ui.bots.chatDisplayTitle
import com.anzhiyu.yuyucode.android.ui.home.*
import com.anzhiyu.yuyucode.kit.model.*

internal data class CardHomeRow(
    val key: String,
    val title: String,
    val agent: String,
    val route: AppRoute,
    val node: HomeNode,
    val chat: BotChat? = null,
    val bot: HomeBotItem? = null,
    val project: HomeProject? = null,
    val channel: String? = null,
    val batch: List<CardHomeRow> = emptyList(),
    val waiting: Int = 0,
    val request: String? = null,
    val running: Int = if (node.running) 1 else 0,
    val fresh: Boolean = node.isUnread || chat?.unread == true,
) {
    val priority: Int get() = when {
        waiting > 0 -> 0
        running > 0 -> 1
        fresh -> 2
        else -> 3
    }

    fun subtitle(nowMs: Long): String {
        val session = node.runningSession ?: node.session
        val time = formatShortAgo(session?.updatedAt ?: chat?.updatedAt ?: node.updatedAt, nowMs)
        return when {
            batch.isNotEmpty() -> listOfNotNull(
                if (running > 0) YuyuStrings.tf("%lld running", running) else null,
                if (waiting > 0) YuyuStrings.tf("%lld need you", waiting) else null,
                YuyuStrings.tf("^[%lld session](inflect: true) (Home)", batch.size),
            ).joinToString(" · ")
            waiting > 0 && !node.ownWaits && node.children.any { it.waits } ->
                if (waiting == 1) YuyuStrings.t("1 sub-session needs you")
                else YuyuStrings.tf("^[%lld sub-session](inflect: true) need you", waiting)
            waiting > 0 -> listOfNotNull(
                YuyuStrings.t(if (node.isTask) "Needs you" else "Waiting for approval (Home)"),
                request?.takeIf { it.isNotBlank() },
            ).distinct().joinToString(" · ")
            running > 0 && !node.ownRuns && node.children.any { it.running } ->
                YuyuStrings.tf("^[%lld sub-session](inflect: true) running", node.children.count { it.running })
            running > 0 -> listOfNotNull(
                YuyuStrings.t("Running"),
                session?.plan?.current?.text?.takeIf { it.isNotBlank() }
                    ?: node.task?.steps?.firstOrNull { it.state == StepState.RUNNING }?.name
                    ?: session?.description?.takeIf { it.isNotBlank() },
                session?.activeRunPlan()?.let { "${it.number}/${it.total}" },
            ).joinToString(" · ")
            node.stoppedReason != null -> listOfNotNull(
                YuyuStrings.t("Failed (Home)"), formatAbnormalTurnLine(session?.lastTurn, nowMs)?.first
                    ?: node.task?.steps?.firstOrNull { it.state == StepState.ERROR }?.name,
            ).joinToString(" · ")
            node.task?.status == TaskStatus.DONE -> YuyuStrings.t("Done") + " · " + time
            session?.endedReason == LastTurn.Reason.END_TURN -> YuyuStrings.t("Done") + " · " + time
            else -> time
        }
    }
}

internal data class CardHomeSection(
    val key: String,
    val host: HostModel,
    val rows: List<CardHomeRow>,
    val bot: HomeBotItem? = null,
    val project: HomeProject? = null,
    val dispatched: List<CardHomeRow> = emptyList(),
) {
    val count = rows.sumOf { it.batch.size.coerceAtLeast(1) } + (project?.nodes?.count { it.pinnedAt != null } ?: 0)
    val running = rows.sumOf { it.running } + dispatched.sumOf { it.running }
    val waiting = rows.sumOf { it.waiting } + dispatched.sumOf { it.waiting }
    val active = rows.any { it.priority < 3 } || dispatched.any { it.priority < 3 }
}

internal data class CardHomeRows(
    val bots: List<CardHomeSection>,
    val projects: List<CardHomeSection>,
    val pinned: List<CardHomeRow>,
)

/** Use the same deduplicated questions as the waiting bar, including locally answered requests. */
internal class Questions(items: List<HomeNeedsYouItem>) {
    val sessions = mutableMapOf<String, String>()
    val tasks = mutableMapOf<String, String>()
    val bots = mutableMapOf<String, String>()

    init {
        for (item in items) when (val kind = item.kind) {
            is HomeNeedsYouItem.Kind.Session -> sessions["${item.hostId}/${kind.sessionId}"] = item.summary
            is HomeNeedsYouItem.Kind.BotMain -> {
                if (kind.sessionId == null) bots["${item.hostId}/${kind.bot.id}"] = item.summary
                else sessions["${item.hostId}/${kind.sessionId}"] = item.summary
            }
            is HomeNeedsYouItem.Kind.Task -> tasks["${item.hostId}/${kind.task.id}"] = item.summary
            is HomeNeedsYouItem.Kind.Run -> sessions["${item.hostId}/${kind.sessionId}"] = item.summary
        }
    }

    fun forNode(node: HomeNode): List<String> = buildList {
        fun include(session: SessionSummary) {
            sessions["${node.host.id}/${session.id}"]?.let { add(it) }
        }
        node.session?.let(::include)
        node.task?.let { tasks["${node.host.id}/${it.id}"]?.let { summary -> add(summary) } }
        node.subagents.forEach(::include)
        node.children.forEach { child ->
            if (child.step == null) child.session?.let(::include)
            child.subagents.forEach(::include)
        }
    }
}

internal fun cardHomeRows(
    snapshot: HomeProjectsSnapshot,
    bots: List<HomeBotItem>,
    needs: List<HomeNeedsYouItem>,
): CardHomeRows {
    val questions = Questions(needs)
    val dispatch = CardHomeDispatch(snapshot, bots, questions)
    val pinned = mutableListOf<CardHomeRow>()
    val hiddenWithWork = snapshot.allFlatEditableItems.filter { it.id in dispatch.byProject && it.nodes.isEmpty() }
    val projects = (snapshot.allDisplayedItems + hiddenWithWork).distinctBy { it.id }.map { project ->
        val rows = project.orderedTreeNodes.mapNotNull { node ->
            val asks = questions.forNode(node)
            val row = CardHomeRow(
                key = node.stableListKey, title = node.title, node = node, project = project,
                agent = node.session?.agentId ?: node.task?.steps?.firstNotNullOfOrNull { it.agentId }.orEmpty(),
                route = if (node.isTask) AppRoute.Task(TaskRef(project.host.id, node.parentId))
                    else AppRoute.Session(SessionRef(project.host.id, node.parentId)),
                waiting = asks.size, request = asks.firstOrNull(),
            )
            if (node.pinnedAt == null) row else {
                pinned.add(row)
                null
            }
        }
        val work = dispatch.projectRows(project)
        val entries = if (work.isEmpty()) rows else {
            val combined = rows + work
            if (project.currentSessionSort == SessionSort.ACTIVITY) combined.sortedByDescending { it.node.updatedAt }
            else combined
        }
        CardHomeSection(homeProjectFoldKey(project.host.id, project.project?.path), project.host, entries, project = project)
    }
    // DeviceCache has already applied BotChatsOrder. Use that snapshot for both marks and chat names.
    val sessions = snapshot.groups.associate { it.id to it.hostState.sessions.associateBy { session -> session.id } }
    val botSections = bots.distinctBy { it.key }.map { item ->
        val bot = item.bot
        val main = bot.defaultChat?.id
        val byId = sessions[item.host.id].orEmpty()
        val rows = bot.allChats.filterNot { it.archived }.distinctBy { it.id }.sortedBy { it.id != main }.map { chat ->
            val session = chat.sessionId?.let(byId::get)
            val summary = chat.sessionId?.let { questions.sessions["${item.host.id}/$it"] }
                ?: questions.bots[item.key]?.takeIf { chat.id == main }
            val channel = chat.channel?.channelKey?.let { key ->
                item.hostState.botChannels.firstOrNull { it.channelKey == key }?.displayShortLabel ?: key.substringAfterLast(':')
            }
            CardHomeRow(
                key = "chat:${item.key}/${chat.id}", chat = chat, bot = item,
                node = HomeNode(item.host, item.hostState, session = session),
                title = if (chat.id == main) YuyuStrings.t("Main chat") else chatDisplayTitle(chat, bot, byId),
                agent = session?.agentId?.takeIf { it.isNotBlank() } ?: bot.agentId,
                channel = channel,
                route = AppRoute.BotChat(item.host.id, bot.id, chat.id),
                waiting = if (summary != null || session?.isWaitingUser == true) 1 else 0, request = summary,
            )
        }
        // A pinned chat is a shortcut. Its Bot still needs the main chat first and the same count as its page.
        rows.filter { it.node.pinnedAt != null }.forEach { pinned.add(it.copy(key = "pinned:${it.key}")) }
        CardHomeSection(
            "card-bot:${item.key}", item.host, rows, bot = item,
            dispatched = dispatch.byBot[item.key].orEmpty().sortedByDescending { it.node.updatedAt },
        )
    }
    return CardHomeRows(botSections, projects, pinned.sortedByDescending { it.node.pinnedAt })
}
