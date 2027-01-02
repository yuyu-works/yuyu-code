package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.BackgroundWords
import com.anzhiyu.yuyucode.android.ui.bots.chatDisplayTitle
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeChild
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.android.ui.home.activeRunPlan
import com.anzhiyu.yuyucode.android.ui.home.formatAbnormalTurnLine
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.android.ui.home.isWaitingUser
import com.anzhiyu.yuyucode.android.ui.home.isWorking
import com.anzhiyu.yuyucode.android.ui.home.runningSession
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.session.McpCall
import com.anzhiyu.yuyucode.android.ui.workflow.lastOnlineText
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.ProjectOrderItem
import com.anzhiyu.yuyucode.kit.model.ProjectSessionOrder
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.WorkflowSuggestion
import com.anzhiyu.yuyucode.kit.model.homeCommand
import com.anzhiyu.yuyucode.kit.model.homeProjectFoldKey
import com.anzhiyu.yuyucode.kit.model.openChatCount
import com.anzhiyu.yuyucode.kit.model.orderBotChats
import com.anzhiyu.yuyucode.kit.model.waitsForTasks
import com.anzhiyu.yuyucode.kit.model.workflowStep
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private val homeMonthDayZh = DateTimeFormatter.ofPattern("M月d日", Locale.SIMPLIFIED_CHINESE)
private val homeMonthDayEn = DateTimeFormatter.ofPattern("MMM d", Locale.US)
private val homeMediumDateZh = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(Locale.SIMPLIFIED_CHINESE)
private val homeMediumDateEn = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(Locale.US)

internal fun formatCardTime(
    epochMs: Double,
    nowMs: Long,
    zone: ZoneId = ZoneId.systemDefault(),
    today: LocalDate? = null,
): String {
    if (epochMs <= 0.0) return ""
    val age = nowMs - epochMs.toLong()
    if (age < 60_000L) return YuyuStrings.t("Now")
    if (age < 86_400_000L) return YuyuStrings.tf("%@ ago", formatShortAgo(epochMs, nowMs))
    val day = Instant.ofEpochMilli(epochMs.toLong()).atZone(zone).toLocalDate()
    val currentDay = today ?: Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
    if (day == currentDay.minusDays(1)) return YuyuStrings.t("Yesterday")
    val chinese = YuyuStrings.isChinese()
    if (day.year == currentDay.year) return day.format(if (chinese) homeMonthDayZh else homeMonthDayEn)
    return day.format(if (chinese) homeMediumDateZh else homeMediumDateEn)
}

internal fun SessionSummary.currentWorkText(): String? =
    activity?.detail?.trim()?.takeIf { it.isNotEmpty() }
        ?: activity?.let { act ->
            act.title.trim().takeIf { it.isNotEmpty() }?.let { McpCall.displayTitle(it, toolKind = act.toolKind) }
        }
        ?: plan?.current?.text?.takeIf { it.isNotBlank() }

// A locally answered or forwarded approval can still block its session without a request on this card.
private val SessionSummary.blockedOnApproval: Boolean
    get() = isWaitingUser || status == SessionStatus.AWAITING_PERMISSION

private fun activeAgent(parent: SessionSummary?, agents: List<SessionSummary>) =
    parent?.waitsForTasks != true && agents.any { it.isWorking && !it.blockedOnApproval }

private val HomeChild.cardRunning: Boolean
    get() = when {
        !running -> false
        step?.state == StepState.RUNNING && !waits && session?.blockedOnApproval != true -> true
        // A non-blocking decision leaves an ordinary sub-session running with a pending request.
        session != null && session.isWorking &&
            (!session.blockedOnApproval || (step == null && session.status == SessionStatus.RUNNING)) -> true
        else -> activeAgent(session, subagents)
    }

private val HomeNode.ownCardRun: Boolean
    get() = ownRuns && !(session?.blockedOnApproval ?: ownWaits)

/** An open turn includes time spent waiting for approval. Other branches can still be working. */
internal fun HomeNode.cardRunning(waiting: Boolean): Boolean {
    if (!running) return false
    if (ownCardRun && (!waiting || askingSubagent != null || children.any { it.waits })) return true
    return activeAgent(session, subagents) || children.any { it.cardRunning }
}

internal data class HomeCardLine(
    val text: String,
    val progress: String? = null,
    val spoken: String = text,
) {
    fun withContext(vararg labels: String?): HomeCardLine {
        val suffix = labels.filterNotNull().joinToString(" · ")
        return if (suffix.isEmpty()) this else copy(text = "$text · $suffix", spoken = "$spoken · $suffix")
    }
}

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
    val channelIcon: String? = null,
    val batch: List<CardHomeRow> = emptyList(),
    val waiting: Int = 0,
    val request: String? = null,
    /** What waits is a workflow its agent suggests, which is chosen rather than approved. */
    val decides: Boolean = false,
    val running: Int = if (node.cardRunning(waiting > 0)) 1 else 0,
    val fresh: Boolean = node.isUnread || chat?.unread == true,
    val orderItemId: String? = null,
) : ProjectOrderItem by node {
    override val itemId: String get() = orderItemId ?: node.itemId
    override val sortTitle: String get() = title
    val priority: Int get() = when {
        waiting > 0 -> 0
        running > 0 -> 1
        fresh -> 2
        else -> 3
    }

    /** Nobody knows how far a workflow is while its computer cannot be reached. */
    fun runningAt(nowMs: Long): Int = if (node.task != null && node.hostState.isAway(nowMs)) 0 else running

    fun subtitle(nowMs: Long): String = statusLine(nowMs).spoken

    fun statusLine(
        nowMs: Long,
        zone: ZoneId = ZoneId.systemDefault(),
        today: LocalDate? = null,
    ): HomeCardLine {
        node.task?.let { return HomeCardLine(workflowLine(it, nowMs, zone, today)) }
        val session = if (running > 0) node.runningSession?.takeUnless { it.blockedOnApproval } else node.session
        val time = formatCardTime(session?.updatedAt ?: chat?.updatedAt ?: node.updatedAt, nowMs, zone, today)
        val runningChildren = if (running > 0 && waiting == 0 && !node.ownCardRun && batch.isEmpty()) {
            node.children.count { it.cardRunning }
        } else 0
        val text = when {
            batch.isNotEmpty() -> listOfNotNull(
                if (running > 0) YuyuStrings.tf("%lld running", running) else null,
                if (waiting > 0) YuyuStrings.tf("%lld need you", waiting) else null,
                YuyuStrings.tf("^[%lld session](inflect: true) (Home)", batch.size),
            ).joinToString(" · ")
            waiting > 0 && !node.ownWaits && node.children.any { it.waits } ->
                if (waiting == 1) YuyuStrings.t("1 sub-session needs you")
                else YuyuStrings.tf("^[%lld sub-session](inflect: true) need you", waiting)
            waiting > 0 -> listOfNotNull(
                YuyuStrings.t(if (decides) "Needs your decision" else "Waiting for approval (Home)"),
                request?.takeIf { it.isNotBlank() },
            ).distinct().joinToString(" · ")
            runningChildren > 0 -> YuyuStrings.tf("^[%lld sub-session](inflect: true) running", runningChildren)
            running > 0 -> {
                val label = YuyuStrings.t("Running")
                val work = session?.currentWorkText()
                val progress = session?.activeRunPlan()?.let { "${it.number}/${it.total}" }
                return HomeCardLine(
                    text = listOfNotNull(label, work?.let(::homeCommand)).joinToString(" · "),
                    progress = progress,
                    spoken = listOfNotNull(label, work, progress).joinToString(" · "),
                )
            }
            node.waitsOnBackground && session != null -> BackgroundWords.of(session).orEmpty()
            node.endedRun != null -> listOf(
                YuyuStrings.t(
                    when (node.endedRun.status) {
                        TaskStatus.DONE -> "Workflow returned a result"
                        TaskStatus.DROPPED -> "Workflow ended early"
                        else -> "Workflow stopped"
                    },
                ),
                formatCardTime(node.endedRun.endedAt ?: node.endedRun.updatedAt, nowMs, zone, today),
            ).joinToString(" · ")
            node.stoppedReason != null -> listOfNotNull(
                YuyuStrings.t("Failed (Home)"), formatAbnormalTurnLine(session?.lastTurn, nowMs)?.first,
            ).joinToString(" · ")
            session?.endedReason == LastTurn.Reason.END_TURN -> YuyuStrings.t("Done") + " · " + time
            else -> time
        }
        return HomeCardLine(text)
    }

    /** How a workflow stands and the step it is at. Its own row outlives it only while its result stays here. */
    private fun workflowLine(run: TaskSummary, nowMs: Long, zone: ZoneId, today: LocalDate?): String {
        val step = run.workflowStep
        val asking = node.children.firstOrNull { it.step != null && it.waits }?.step ?: step
        val ended = formatCardTime(run.endedAt ?: run.updatedAt, nowMs, zone, today)
        return when {
            run.status == TaskStatus.DONE -> listOf(
                YuyuStrings.t("Done (workflow)"),
                if (run.from == null) ended else YuyuStrings.t("The result stays here for now"),
            )
            run.status != TaskStatus.RUNNING -> listOf(ended)
            node.hostState.isAway(nowMs) -> listOf(YuyuStrings.t("Progress unknown for now"), node.hostState.lastOnlineText(nowMs))
            step?.state == StepState.ERROR -> listOf(YuyuStrings.t("Stuck"), step.name)
            waiting > 0 || node.ownWaits -> listOf(YuyuStrings.t("Needs you"), asking?.name)
            else -> listOf(YuyuStrings.t("Running"), step?.name)
        }.filterNot { it.isNullOrBlank() }.joinToString(" · ")
    }
}

internal data class CardHomeSection(
    val key: String,
    val host: HostModel,
    val rows: List<CardHomeRow>,
    val bot: HomeBotItem? = null,
    val project: HomeProject? = null,
    val dispatched: List<CardHomeRow> = emptyList(),
    val count: Int = rows.sumOf { it.batch.size.coerceAtLeast(1) },
    val pinnedBot: Boolean = false,
    val filtered: Boolean = false,
    val manualOrder: Boolean = false,
) {
    val running = rows.sumOf { it.running } + dispatched.sumOf { it.running }
    val waiting = rows.sumOf { it.waiting } + dispatched.sumOf { it.waiting }
    fun runningAt(nowMs: Long) = rows.sumOf { it.runningAt(nowMs) } + dispatched.sumOf { it.runningAt(nowMs) }
    fun activeOnly(): CardHomeSection? {
        if (rows.none { it.priority < 3 } && dispatched.none { it.priority < 3 }) return null
        val kept = rows.filterIndexed { index, row -> row.priority < 3 || (bot != null && index == 0) }
        return copy(
            rows = kept,
            dispatched = dispatched.filter { it.priority < 3 },
            count = kept.sumOf { it.batch.size.coerceAtLeast(1) },
            filtered = true,
        )
    }
}

internal data class CardHomeRows(
    val bots: List<CardHomeSection>,
    val projects: List<CardHomeSection>,
    val pinned: List<CardHomeRow>,
)

/** Use the same deduplicated questions as the waiting bar, including locally answered requests. */
internal class Questions(entries: List<WaitingRequestEntry>) {
    private val byNode = entries.groupBy { it.needItem.node?.stableListKey }
    private val sessions = entries.filter { it.sessionId != null }.groupBy { "${it.host.id}/${it.sessionId}" }
    private val bots = entries.filter { it.needItem.kind is NeedItem.Kind.BotMain }.groupBy {
        "${it.host.id}/${(it.needItem.kind as NeedItem.Kind.BotMain).bot.id}"
    }

    fun forNode(node: HomeNode): List<WaitingRequestEntry> {
        val own = byNode[node.stableListKey] ?: sessions[node.id].orEmpty()
        if (sessions.isEmpty() || node.session?.isBotWork != true || node.children.isEmpty()) return own
        // RequestStore reports ordinary children under their own project roots, including nested asks.
        return buildList {
            addAll(own)
            for (child in node.children) {
                val session = child.session ?: continue
                if (session.projectPath != node.projectPath || session.scratch != node.scratch) continue
                addAll(sessions["${node.host.id}/${session.id}"].orEmpty())
                for (agent in child.subagents) addAll(sessions["${node.host.id}/${agent.id}"].orEmpty())
            }
        }.distinctBy { it.id }.sortedByDescending { it.askedAt }
    }

    fun forChat(item: HomeBotItem, chat: BotChat, main: Boolean): List<WaitingRequestEntry> =
        chat.sessionId?.let { sessions["${item.host.id}/$it"] }
            ?: if (main) bots[item.key].orEmpty() else emptyList()
}

internal fun List<WaitingRequestEntry>.firstHeadline(): String? {
    val entry = firstOrNull() ?: return null
    entry.request?.let { return requestHeadline(it, entry.hostState.name) }
    entry.suggestion?.let {
        if (it.purpose != WorkflowSuggestion.Purpose.SAVE) return YuyuStrings.t("Start a workflow?")
        return YuyuStrings.tf("Save a new workflow “%@”", it.workflow.text(if (YuyuStrings.isChinese()) "zh-CN" else null).first)
    }
    return entry.needItem.node?.task?.steps?.firstOrNull { it.state == StepState.NEEDS_YOU }?.name
}

internal fun List<WaitingRequestEntry>.firstDecides(): Boolean = firstOrNull()?.suggestion != null

internal fun cardHomeRows(
    snapshot: HomeProjectsSnapshot,
    bots: List<HomeBotItem>,
    needs: List<WaitingRequestEntry>,
    botChatOrders: Map<String, BotChatOrder> = emptyMap(),
): CardHomeRows {
    val questions = Questions(needs)
    val dispatch = CardHomeDispatch(snapshot, bots, questions)
    val pinned = mutableListOf<CardHomeRow>()
    // The list snapshot already lifted these rows out of their projects. Use the cached
    // source projects for card counts and shortcuts, including a fully pinned No project.
    val withPins = if (snapshot.liftedNodeKeys.isEmpty()) emptyMap() else snapshot.groups
        .flatMap { HomeProject.rowsForHost(it.host, it.hostState) }
        .filter { project -> project.nodes.any { it.stableListKey in snapshot.liftedNodeKeys } }
        .associateBy { it.id }
    val hiddenWithWork = snapshot.allFlatEditableItems.filter { it.id in dispatch.byProject && it.nodes.isEmpty() }
    val projects = (snapshot.allDisplayedItems + hiddenWithWork + withPins.values).distinctBy { it.id }.map { item ->
        val source = withPins[item.id] ?: item
        val roots = dispatch.projectNodes(source)
        val project = if (roots === source.nodes) source else source.copy(nodes = roots)
        val rows = project.orderedTreeNodes.mapNotNull { node ->
            val asks = questions.forNode(node)
            val row = CardHomeRow(
                key = node.stableListKey, title = node.title, node = node, project = project,
                agent = node.session?.agentId ?: node.task?.steps?.firstNotNullOfOrNull { it.agentId }.orEmpty(),
                route = if (node.isTask) AppRoute.Task(TaskRef(project.host.id, node.parentId))
                    else AppRoute.Session(SessionRef(project.host.id, node.parentId)),
                waiting = asks.size, request = asks.firstHeadline(), decides = asks.firstDecides(),
            )
            if (node.stableListKey !in snapshot.liftedNodeKeys) row else {
                pinned.add(row)
                null
            }
        }
        val work = dispatch.projectRows(project)
        val savedOrder = if (project.project == null) project.hostState.noProject?.sessionOrder else project.project.sessionOrder
        val entries = if (work.isEmpty()) rows else ProjectSessionOrder.sorted(
            items = rows + work, by = project.currentSessionSort, order = savedOrder,
            unlisted = ProjectSessionOrder.Unlisted.TOP,
        )
        CardHomeSection(
            homeProjectFoldKey(project.host.id, project.project?.path), project.host, entries, project = project,
            count = project.nodes.size + work.sumOf { it.batch.size.coerceAtLeast(1) },
            manualOrder = project.currentSessionSort == SessionSort.CUSTOM,
        )
    }
    // DeviceCache has already applied BotChatsOrder. Use that snapshot for both marks and chat names.
    val sessions = snapshot.groups.associate { it.id to it.hostState.sessions.associateBy { session -> session.id } }
    val unpinned = snapshot.unpinnedBots.mapTo(HashSet()) { it.key }
    val botSections = bots.distinctBy { it.key }.map { item ->
        val bot = item.bot
        val main = bot.defaultChat?.id
        val byId = sessions[item.host.id].orEmpty()
        val savedBotOrder = botChatOrders[item.key]
        val chats = orderBotChats(
            chats = bot.allChats.filterNot { it.archived }.distinctBy { it.id },
            mainId = main,
            order = savedBotOrder,
            idOf = { it.id },
            createdAtOf = { it.createdAt },
            activityAtOf = { it.updatedAt },
        )
        val rows = chats.map { chat ->
            val session = chat.sessionId?.let(byId::get)
            val asks = questions.forChat(item, chat, chat.id == main)
            val channelKey = chat.channel?.channelKey
            val channel = channelKey?.let { key -> item.hostState.botChannels.firstOrNull { it.channelKey == key } }
            CardHomeRow(
                key = "chat:${item.key}/${chat.id}", chat = chat, bot = item,
                node = dispatch.withChildren(HomeNode(item.host, item.hostState, session = session)),
                title = if (chat.id == main) YuyuStrings.t("Main chat") else chatDisplayTitle(chat, bot, byId),
                agent = session?.agentId?.takeIf { it.isNotBlank() } ?: bot.agentId,
                channel = channel?.displayShortLabel ?: channelKey?.substringAfterLast(':'),
                channelIcon = channel?.pluginIcon,
                route = AppRoute.BotChat(item.host.id, bot.id, chat.id),
                waiting = asks.size, request = asks.firstHeadline(), decides = asks.firstDecides(),
            )
        }
        // A pinned chat is a shortcut. Its Bot still needs the main chat first and the same count as its page.
        rows.filter { it.node.pinnedAt != null }.forEach { pinned.add(it.copy(key = "pinned:${it.key}")) }
        CardHomeSection(
            "card-bot:${item.key}", item.host, rows, bot = item,
            count = maxOf(bot.openChatCount, rows.size),
            pinnedBot = item.key !in unpinned,
            dispatched = dispatch.byBot[item.key].orEmpty().sortedByDescending { it.node.updatedAt },
            manualOrder = savedBotOrder != null,
        )
    }
    return CardHomeRows(botSections, projects, pinned.sortedByDescending { it.node.pinnedAt })
}
