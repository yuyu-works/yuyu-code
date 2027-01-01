package com.anzhiyu.yuyucode.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.RoutineRunRef
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.canOpenBotEntry
import com.anzhiyu.yuyucode.android.app.collectPassedOnBotWorkTokens
import com.anzhiyu.yuyucode.android.app.resolveTaskQuestionSessionTarget
import com.anzhiyu.yuyucode.android.app.unpassedBotWorkRequests
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.WorkflowSegmentedRing
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.isPairedBotHomeHost
import com.anzhiyu.yuyucode.kit.model.resolveBotHomeHost
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.model.BotStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.isInterruptedWaiting
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.allTaskStepSessionIds
import com.anzhiyu.yuyucode.kit.model.formatWorkflowQuestionPreview

/** Pure host snapshot input used to aggregate Home "Needs you" rows without Android dependencies. */
internal data class HomeNeedsYouHostData(
    val hostId: String,
    val hostName: String,
    val sessions: List<SessionSummary> = emptyList(),
    val tasks: List<TaskSummary> = emptyList(),
    val bots: List<BotView> = emptyList(),
    val routines: List<Routine> = emptyList(),
    val archivedSessionIds: Set<String> = emptySet(),
    val isOnline: Boolean = true,
    val workAskedInChats: Set<String> = emptySet(),
    val botRequests: List<BotRequest> = emptyList(),
    val pairedDeviceHostIds: Map<String, String> = emptyMap(),
    val closingReason: ClosingReason? = null,
    val wasRemoved: Boolean = false,
    val hasSyncedBots: Boolean = false,
)

/** The inbox can sort or defer a session's requests differently from Home. */
internal data class HomeRequestPreview(val requestId: String, val text: String)

/** Render-ready item in Home's "Needs you" section (regular sessions, tasks, runs, and waiting Bots). */
@Immutable
internal data class HomeNeedsYouItem(
    val key: String,
    val hostId: String,
    val hostName: String,
    val title: String,
    val summary: String,
    val timestampMs: Double,
    val kind: Kind,
    val destination: AppRoute,
    val requestId: String? = null,
) {
    fun inboxDetail(): AppRoute.OverviewDetail {
        val sessionId = when (val source = kind) {
            is Kind.Session -> source.sessionId
            is Kind.Run -> source.sessionId
            is Kind.Task -> return AppRoute.OverviewDetail(hostId, "task:${source.task.id}")
            is Kind.BotMain -> source.sessionId ?: return AppRoute.OverviewDetail(hostId, "bot:${source.bot.id}")
        }
        return if (requestId.isNullOrBlank()) AppRoute.OverviewDetail(hostId, "session:$sessionId")
        else AppRoute.OverviewDetail(hostId, "request:$requestId", sessionId)
    }

    @Immutable
    sealed class Kind {
        @Immutable
        data class BotMain(
            val bot: BotView,
            val sessionId: String?,
        ) : Kind()

        @Immutable
        data class Session(
            val sessionId: String,
            val agentId: String,
            val isSubagent: Boolean,
            val bot: BotView? = null,
            val botHomeHostId: String? = null,
        ) : Kind()

        @Immutable
        data class Task(val task: TaskSummary) : Kind()

        @Immutable
        data class Run(
            val routine: Routine,
            val sessionId: String,
        ) : Kind()
    }
}

/**
 * Pure aggregator combining regular waiting sessions/tasks/runs with waiting Bot main sessions
 * reported via `bots.list` (`needsYouCount > 0` / `BotStatus.NEEDS_YOU`) and hydrated `bot_main`
 * summaries.
 *
 * - Deduplicates overlapping sources (e.g., when a Bot appears in both `bots.list` and `sessions`,
 *   or when duplicate session IDs exist in input).
 * - Lists a job's question once, in the chat that asks it, not again for the session doing the job.
 * - Cleanly namespaces every LazyList key (`home_needs_bot_*`, `home_needs_session_*`,
 *   `home_needs_botwork_*`, `home_needs_task_*`, `home_needs_run_*`) so Bot rows never collide
 *   with regular session rows.
 * - A request of a Bot's work that the Bot passed on to its chat has one row, the chat's.
 * - Sorts newest-first by [HomeNeedsYouItem.timestampMs] with deterministic key tie-breaking.
 */
internal object HomeNeedsYouAggregator {

    /** What to say of [bot] when all it waits for is work a restart interrupted, null when it asks something too. */
    private fun interruptedWorkSummary(bot: BotView, requests: List<BotRequest>): String? {
        val interrupted = requests.filter { it.botId == bot.id && it.archivedAt == null && it.isInterruptedWaiting }
        if (interrupted.isEmpty() || interrupted.size < bot.needsYouCount) return null
        val title = interrupted.singleOrNull()?.title?.takeIf { it.isNotBlank() }
        return listOfNotNull(YuyuStrings.t("Interrupted"), title).joinToString(" · ")
    }

    fun aggregate(
        hosts: List<HomeNeedsYouHostData>,
        summaryResolver: ((hostId: String, sessionId: String) -> HomeRequestPreview?)? = null,
        askedAtResolver: ((hostId: String, sessionId: String) -> Double?)? = null,
        isAnsweredResolver: ((hostId: String, sessionId: String) -> Boolean)? = null,
        taskSummaryResolver: ((hostId: String, task: TaskSummary) -> String?)? = null,
        taskDestinationResolver: ((hostId: String, task: TaskSummary) -> AppRoute?)? = null,
        /** What a session waits for, also what was answered here a moment ago. */
        waitingResolver: ((hostId: String, sessionId: String) -> List<ThreadRequest>)? = null,
        requestSummary: ((hostId: String, request: ThreadRequest) -> String)? = null,
    ): List<HomeNeedsYouItem> {
        val out = mutableListOf<HomeNeedsYouItem>()
        val seenKeys = HashSet<String>()
        val seenSessions = HashSet<String>()
        val askedInChats = hosts.flatMapTo(HashSet()) { it.workAskedInChats }
        val knownHostIds = hosts.mapTo(HashSet()) { it.hostId }

        val pairedHostIds = hosts.mapNotNullTo(HashSet()) { h ->
            h.hostId.takeIf { isPairedBotHomeHost(h.closingReason, h.wasRemoved) }
        }
        val syncedBotHostIds = hosts.mapNotNullTo(HashSet()) { h ->
            h.hostId.takeIf { h.hasSyncedBots }
        }
        val botsByHostAndId = hosts.associate { host ->
            host.hostId to LazyListKeyUtils.deduplicateByKey(host.bots) { it.id }.associateBy { it.id }
        }
        var cachedHomeHostSnapshots: List<BotHomeHostSnapshot>? = null
        fun homeHostSnapshots(): List<BotHomeHostSnapshot> = cachedHomeHostSnapshots ?: hosts.mapNotNull { h ->
            if (h.hostId !in pairedHostIds) return@mapNotNull null
            BotHomeHostSnapshot(
                hostId = h.hostId,
                pairedDeviceHostIds = h.pairedDeviceHostIds,
                botIds = h.bots.mapTo(HashSet()) { it.id },
                botRequestIds = h.botRequests.mapTo(HashSet()) { it.id },
                workBotRefs = h.sessions.mapNotNull { s -> s.bot?.takeIf { s.isBotWork } },
            )
        }.also { cachedHomeHostSnapshots = it }

        fun resolveBot(hostId: String, session: SessionSummary): Pair<String, BotView>? {
            val ref = session.bot
            if (ref != null) {
                val homeId = resolveBotHomeHost(hostId, ref) { homeHostSnapshots() }
                val matched = if (homeId in pairedHostIds) botsByHostAndId[homeId]?.get(ref.botId) else null
                return if (matched != null) homeId to matched else null
            }
            if (session.isBotMain) {
                val matched = botsByHostAndId[hostId]?.values?.firstOrNull { bot ->
                    bot.mainSessionId == session.id || bot.chatForSessionId(session.id) != null
                }
                if (matched != null) return hostId to matched
            }
            return null
        }

        // Requests of a Bot's work that its chat shows as well, where they are answered.
        val activeBotChats = buildList {
            for (host in hosts) {
                for (session in host.sessions) {
                    if (!session.isBotMain || session.prepared != null || !session.isWaitingUser) continue
                    if (session.archivedAt != null || session.id in host.archivedSessionIds) continue
                    if (resolveBot(host.hostId, session)?.second?.chatForSessionId(session.id)?.archived == true) continue
                    add(host.hostId to session.id)
                }
                for (bot in host.bots) {
                    val isWaitingBot = bot.needsYouCount > 0 || bot.effectiveStatus == BotStatus.NEEDS_YOU
                    if (!isWaitingBot) continue
                    val mainChat = bot.defaultChat
                    if (mainChat?.archived == true) continue
                    val mainSid = mainChat?.sessionId ?: bot.mainSessionId ?: continue
                    if (mainSid in host.archivedSessionIds) continue
                    add(host.hostId to mainSid)
                }
            }
        }
        val passedOn = collectPassedOnBotWorkTokens(activeBotChats) { hostId, sessionId ->
            waitingResolver?.invoke(hostId, sessionId).orEmpty()
        }

        for (host in hosts) {
            val hostId = host.hostId
            val uniqueSessions = LazyListKeyUtils.deduplicateByKey(host.sessions) { it.id }
            val uniqueTasks = LazyListKeyUtils.deduplicateByKey(host.tasks) { it.id }
            val uniqueBots = LazyListKeyUtils.deduplicateByKey(host.bots) { it.id }
            val uniqueRoutines = LazyListKeyUtils.deduplicateByKey(host.routines) { it.id }

            fun isArchived(session: SessionSummary): Boolean =
                session.archivedAt != null || session.id in host.archivedSessionIds

            // 1. Regular user & subagent waiting sessions
            val liveSessionsById = HashMap<String, SessionSummary>(uniqueSessions.size)
            val waitingSubagentsByParentId = HashSet<String>()
            for (session in uniqueSessions) {
                if (session.prepared != null || isArchived(session)) continue
                if (session.isBotMain || session.isBotWork) continue
                liveSessionsById[session.id] = session
                if (session.origin == SessionOrigin.SUBAGENT && session.isWaitingUser) {
                    session.parentId?.let(waitingSubagentsByParentId::add)
                }
                if (!session.isWaitingUser) continue
                if (isAnsweredResolver?.invoke(hostId, session.id) == true) continue
                val sessionToken = "$hostId/${session.id}"
                if (!seenSessions.add(sessionToken)) continue
                val key = LazyListKeyUtils.scopedKey("home_needs_session_$hostId", session.id)
                if (!seenKeys.add(key)) continue
                val askedAt = askedAtResolver?.invoke(hostId, session.id) ?: session.updatedAt
                val preview = summaryResolver?.invoke(hostId, session.id)
                out.add(
                    HomeNeedsYouItem(
                        key = key,
                        hostId = hostId,
                        hostName = host.hostName,
                        title = session.displayTitle,
                        summary = preview?.text ?: YuyuStrings.t("Needs your answer"),
                        requestId = preview?.requestId,
                        timestampMs = askedAt,
                        kind = HomeNeedsYouItem.Kind.Session(
                            sessionId = session.id,
                            agentId = session.agentId,
                            isSubagent = session.origin == SessionOrigin.SUBAGENT,
                        ),
                        destination = AppRoute.Session(SessionRef(hostId, session.id)),
                    ),
                )
            }

            // 2. Waiting workflow tasks
            for (task in uniqueTasks) {
                val stepSessionIds = allTaskStepSessionIds(task)
                val stepSessionWaits = stepSessionIds.any { sid ->
                    liveSessionsById[sid]?.isWaitingUser == true || sid in waitingSubagentsByParentId
                }
                val needsYouSteps = task.steps.filter { it.state == StepState.NEEDS_YOU }
                val hasUnloadedNeedsYouStep = if (needsYouSteps.isEmpty()) {
                    stepSessionIds.none { it in liveSessionsById }
                } else {
                    needsYouSteps.any { step ->
                        val sid = step.sessionId?.takeIf { it.isNotBlank() }
                            ?: step.roundSessions?.lastOrNull()?.sessionId?.takeIf { it.isNotBlank() }
                        sid == null || sid !in liveSessionsById
                    }
                }
                if (!task.hasOwnBlockingTaskNeed(
                        stepSessionWaits = stepSessionWaits && !hasUnloadedNeedsYouStep,
                        hasUnloadedNeedsYouStep = hasUnloadedNeedsYouStep,
                    )
                ) {
                    continue
                }
                val key = LazyListKeyUtils.scopedKey("home_needs_task_$hostId", task.id)
                if (!seenKeys.add(key)) continue
                val questionPreview = task.askingQuestionStep?.question?.let(::formatWorkflowQuestionPreview)
                val summary = taskSummaryResolver?.invoke(hostId, task)
                    ?: questionPreview
                    ?: YuyuStrings.t("Needs your attention")
                val destination = taskDestinationResolver?.invoke(hostId, task)
                    ?: resolveTaskQuestionSessionTarget(hostId, task, view = null, knownHostIds = knownHostIds)
                        ?.let { AppRoute.Session(it) }
                    ?: AppRoute.Task(TaskRef(hostId, task.id))
                out.add(
                    HomeNeedsYouItem(
                        key = key,
                        hostId = hostId,
                        hostName = host.hostName,
                        title = task.title.ifBlank { task.workflowName },
                        summary = summary,
                        timestampMs = task.updatedAt,
                        kind = HomeNeedsYouItem.Kind.Task(task),
                        destination = destination,
                    ),
                )
            }

            // 3. Waiting bot_work sessions, but for those whose question a Bot's chat asks too
            val waitingWorkCountByBot = HashMap<String, Int>()
            for (session in uniqueSessions) {
                if (!session.isBotWork || session.prepared != null || isArchived(session)) continue
                if (!session.isWaitingUser) continue
                if (isAnsweredResolver?.invoke(hostId, session.id) == true) continue
                val asks = waitingResolver?.invoke(hostId, session.id).orEmpty()
                val own = unpassedBotWorkRequests(hostId, session.id, asks, passedOn)
                if (asks.isNotEmpty() && own.isEmpty() && session.permissionCount <= asks.size) continue
                val sessionToken = "$hostId/${session.id}"
                // A session-level handoff cannot account for a second, unrelated request.
                if (asks.isEmpty() && session.permissionCount <= 1 && sessionToken in askedInChats) continue
                if (!seenSessions.add(sessionToken)) continue
                val resolved = resolveBot(hostId, session)
                val botId = session.bot?.botId ?: resolved?.second?.id
                if (botId != null && resolved?.first == hostId) {
                    waitingWorkCountByBot[botId] = (waitingWorkCountByBot[botId] ?: 0) + 1
                }
                val key = LazyListKeyUtils.scopedKey("home_needs_botwork_$hostId", session.id)
                if (!seenKeys.add(key)) continue
                val askedAt = askedAtResolver?.invoke(hostId, session.id) ?: session.updatedAt
                val preview = own.firstOrNull()?.takeIf { own.size < asks.size }?.let { request ->
                    requestSummary?.invoke(hostId, request)?.let { HomeRequestPreview(request.answerKey, it) }
                } ?: summaryResolver?.invoke(hostId, session.id)
                val botName = resolved?.second?.name ?: session.bot?.botName ?: session.displayTitle
                val destination = if (resolved != null) {
                    AppRoute.BotPage(resolved.first, resolved.second.id)
                } else {
                    AppRoute.Session(SessionRef(hostId, session.id))
                }
                out.add(
                    HomeNeedsYouItem(
                        key = key,
                        hostId = hostId,
                        hostName = host.hostName,
                        title = botName,
                        summary = preview?.text ?: YuyuStrings.t("Needs your approval"),
                        requestId = preview?.requestId,
                        timestampMs = askedAt,
                        kind = HomeNeedsYouItem.Kind.Session(
                            sessionId = session.id,
                            agentId = session.agentId,
                            isSubagent = false,
                            bot = resolved?.second,
                            botHomeHostId = resolved?.first,
                        ),
                        destination = destination,
                    ),
                )
            }

            // 4. Waiting hydrated bot_main sessions
            val coveredBotMainIds = HashSet<String>()
            for (session in uniqueSessions) {
                if (!session.isBotMain || session.prepared != null || isArchived(session)) continue
                if (!session.isWaitingUser) continue
                if (isAnsweredResolver?.invoke(hostId, session.id) == true) continue
                val resolved = resolveBot(hostId, session)
                val matchedBot = resolved?.second
                if (matchedBot?.chatForSessionId(session.id)?.archived == true) continue
                val sessionToken = "$hostId/${session.id}"
                if (!seenSessions.add(sessionToken)) continue

                val botHomeHostId = resolved?.first
                    ?: session.bot?.let { resolveBotHomeHost(hostId, it) { homeHostSnapshots() } }
                    ?: hostId
                val botId = matchedBot?.id ?: session.bot?.botId
                if (botId != null) {
                    coveredBotMainIds.add(botId)
                }
                val key = LazyListKeyUtils.scopedKey("home_needs_bot_$hostId", botId ?: session.id)
                if (!seenKeys.add(key)) continue
                val askedAt = askedAtResolver?.invoke(hostId, session.id) ?: session.updatedAt
                val preview = summaryResolver?.invoke(hostId, session.id)
                val summary = preview?.text
                    ?: if ((matchedBot?.needsYouCount ?: 0) > 1) {
                        YuyuStrings.tf("%lld waiting", matchedBot!!.needsYouCount)
                    } else {
                        YuyuStrings.t("Needs your answer")
                    }
                val chatId = matchedBot?.chatForSessionId(session.id)?.id
                    ?: matchedBot?.defaultChat?.id
                    ?: "main"
                val canOpenBot = botId != null && canOpenBotEntry(
                    isPaired = botHomeHostId in pairedHostIds,
                    hasSyncedBots = botHomeHostId in syncedBotHostIds,
                    botPresent = matchedBot != null,
                )
                val destination = if (canOpenBot && botId != null) {
                    AppRoute.BotChat(hostId = botHomeHostId, botId = botId, chatId = chatId)
                } else {
                    AppRoute.Session(SessionRef(hostId, session.id))
                }
                out.add(
                    HomeNeedsYouItem(
                        key = key,
                        hostId = hostId,
                        hostName = host.hostName,
                        title = matchedBot?.name ?: session.bot?.botName ?: session.displayTitle,
                        summary = summary,
                        requestId = preview?.requestId,
                        timestampMs = askedAt,
                        kind = if (matchedBot != null) {
                            HomeNeedsYouItem.Kind.BotMain(bot = matchedBot, sessionId = session.id)
                        } else {
                            HomeNeedsYouItem.Kind.Session(
                                sessionId = session.id,
                                agentId = session.agentId,
                                isSubagent = false,
                                bot = null,
                            )
                        },
                        destination = destination,
                    ),
                )
            }

            // 5. Waiting Bots reported via `bots.list` (`needsYouCount > 0` / `BotStatus.NEEDS_YOU`)
            // that are not yet hydrated into `sessions` (e.g., went waiting while client was offline).
            for (bot in uniqueBots) {
                val isWaitingBot = bot.needsYouCount > 0 || bot.effectiveStatus == BotStatus.NEEDS_YOU
                if (!isWaitingBot) continue
                if (bot.id in coveredBotMainIds) continue
                val mainChat = bot.defaultChat
                if (mainChat?.archived == true) continue
                val mainSid = mainChat?.sessionId ?: bot.mainSessionId
                if (mainSid != null && "$hostId/$mainSid" in seenSessions) continue
                if (mainSid != null && isAnsweredResolver?.invoke(hostId, mainSid) == true) continue
                val workCovered = waitingWorkCountByBot[bot.id] ?: 0
                if (workCovered > 0 && workCovered >= bot.needsYouCount) continue

                val key = LazyListKeyUtils.scopedKey("home_needs_bot_$hostId", bot.id)
                if (!seenKeys.add(key)) continue
                if (mainSid != null) {
                    seenSessions.add("$hostId/$mainSid")
                }
                val askedAt = mainSid?.let { askedAtResolver?.invoke(hostId, it) } ?: bot.sortTimestamp
                val preview = mainSid?.let { summaryResolver?.invoke(hostId, it) }
                val summary = preview?.text
                    ?: interruptedWorkSummary(bot, host.botRequests)
                    ?: if (bot.needsYouCount > 1) {
                        YuyuStrings.tf("%lld waiting", bot.needsYouCount)
                    } else {
                        YuyuStrings.t("Needs your answer")
                    }
                out.add(
                    HomeNeedsYouItem(
                        key = key,
                        hostId = hostId,
                        hostName = host.hostName,
                        title = bot.name,
                        summary = summary,
                        requestId = preview?.requestId,
                        timestampMs = askedAt,
                        kind = HomeNeedsYouItem.Kind.BotMain(bot = bot, sessionId = mainSid),
                        destination = AppRoute.BotChat(
                            hostId = hostId,
                            botId = bot.id,
                            chatId = mainChat?.id ?: "main",
                        ),
                    ),
                )
            }

            // 6. Waiting routine runs
            for (routine in uniqueRoutines) {
                val run = routine.activeRun ?: continue
                if (run.status != RunStatus.Waiting) continue
                val sid = run.sessionId ?: continue
                if ("$hostId/$sid" in seenSessions) continue
                if (isAnsweredResolver?.invoke(hostId, sid) == true) continue
                val key = LazyListKeyUtils.scopedKey("home_needs_run_$hostId", run.id)
                if (!seenKeys.add(key)) continue
                seenSessions.add("$hostId/$sid")
                val since = run.startedAt?.let { it + run.workingMs } ?: run.startedAt ?: 0.0
                val askedAt = askedAtResolver?.invoke(hostId, sid) ?: since
                val preview = summaryResolver?.invoke(hostId, sid)
                out.add(
                    HomeNeedsYouItem(
                        key = key,
                        hostId = hostId,
                        hostName = host.hostName,
                        title = routine.name,
                        summary = preview?.text ?: YuyuStrings.t("Needs your answer"),
                        requestId = preview?.requestId,
                        timestampMs = askedAt,
                        kind = HomeNeedsYouItem.Kind.Run(routine = routine, sessionId = sid),
                        destination = AppRoute.RoutineRun(
                            RoutineRunRef(
                                hostId = hostId,
                                routineId = routine.id,
                                sessionId = sid,
                                routineName = routine.name,
                                runTime = run.time,
                                level = routine.scope.level,
                            ),
                        ),
                    ),
                )
            }
        }

        return LazyListKeyUtils.deduplicateByKey(
            out.sortedWith(compareByDescending<HomeNeedsYouItem> { it.timestampMs }.thenBy { it.key }),
        ) { it.key }
    }
}

/**
 * Emits Home's compact "Needs you" section directly into Home's [LazyColumn]:
 * - Section header (`Needs you` + count)
 * - Clean rows matching Home's existing row density with NO colored left accent bar:
 *   Left: Bot avatar (or agent/task icon) · Middle: title + concise waiting summary ·
 *   Right: fox-orange attention dot + relative timestamp.
 */
internal fun LazyListScope.homeNeedsYouItems(
    items: List<HomeNeedsYouItem>,
    hostsById: Map<String, HostModel>,
    several: Boolean,
    nowMs: Long,
    onOpen: (AppRoute) -> Unit,
) {
    if (items.isEmpty()) return

    item(key = "home_needs_you_header", contentType = "home_needs_you_header") {
        val colors = Palette.colors
        val hostId = if (several) "" else items.first().hostId
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .semantics { heading() }
                .clickable { onOpen(AppRoute.OverviewDetail(hostId, "")) }
                .padding(start = 20.dp, end = 16.dp, top = 10.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = YuyuStrings.t("Needs you"),
                style = YuyuType.section.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink2,
            )
            Text(
                text = items.size.toString(),
                style = YuyuType.facts.tabular,
                color = colors.ink3,
            )
        }
    }

    items(
        items = items,
        key = { it.key },
        contentType = { "home_needs_you_row" },
    ) { row ->
        HomeNeedsYouRow(
            item = row,
            host = hostsById[row.hostId],
            several = several,
            nowMs = nowMs,
            onClick = { onOpen(row.inboxDetail()) },
        )
    }
}

@Composable
private fun HomeNeedsYouRow(
    item: HomeNeedsYouItem,
    host: HostModel?,
    several: Boolean,
    nowMs: Long,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    val hostState = host?.state?.collectAsState()?.value
    val summaryText = if (several && item.hostName.isNotBlank()) {
        "${item.hostName} · ${item.summary}"
    } else {
        item.summary
    }
    val relativeClock = if (item.timestampMs > 0.0) {
        formatShortAgo(item.timestampMs, nowMs)
    } else {
        ""
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        when (val kind = item.kind) {
            is HomeNeedsYouItem.Kind.BotMain -> {
                BotAvatarView(
                    avatar = kind.bot.avatar,
                    name = kind.bot.name,
                    size = 36.dp,
                    botId = kind.bot.id,
                    host = host,
                    isPrivate = kind.bot.isPrivate,
                )
            }
            is HomeNeedsYouItem.Kind.Session -> {
                if (kind.bot != null) {
                    val botHost = kind.botHomeHostId?.let { hid ->
                        if (hid == host?.id) host else host?.app?.hostById(hid)
                    } ?: host
                    BotAvatarView(
                        avatar = kind.bot.avatar,
                        name = kind.bot.name,
                        size = 36.dp,
                        botId = kind.bot.id,
                        host = botHost,
                        isPrivate = kind.bot.isPrivate,
                    )
                } else {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        AgentMark(
                            agentId = kind.agentId,
                            size = 20.dp,
                            color = hostState?.agentColor(kind.agentId),
                            dotRingColor = colors.subtle,
                        )
                    }
                }
            }
            is HomeNeedsYouItem.Kind.Task -> {
                WorkflowSegmentedRing(
                    steps = kind.task.toSegmentStates(),
                    size = 34.dp,
                    strokeWidth = 3.dp,
                )
            }
            is HomeNeedsYouItem.Kind.Run -> {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    AgentMark(agentId = hostState?.runAgentId(kind.routine) ?: kind.routine.agentId, size = 20.dp)
                }
            }
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = item.title,
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = summaryText,
                style = YuyuType.facts,
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            AttentionDot(size = 8.dp)
            if (relativeClock.isNotEmpty()) {
                Text(
                    text = relativeClock,
                    style = YuyuType.facts.tabular,
                    color = colors.ink3,
                )
            }
        }
    }
}
