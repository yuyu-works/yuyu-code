package com.anzhiyu.yuyucode.android.ui.home

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSource
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry

class HomeNeedsYouAggregationTest {

    private fun regularSession(
        id: String,
        title: String,
        updatedAt: Double,
        waiting: Boolean = true,
        agentId: String = "codex",
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = agentId,
        projectPath = "/work/app",
        title = title,
        status = if (waiting) SessionStatus.AWAITING_PERMISSION else SessionStatus.READY,
        permissionCount = if (waiting) 1 else 0,
        attention = if (waiting) SessionAttention.PERMISSION else SessionAttention.NONE,
        createdAt = updatedAt - 1000.0,
        updatedAt = updatedAt,
        origin = SessionOrigin.USER,
    )

    private fun botMainSession(
        id: String,
        botId: String,
        botName: String,
        updatedAt: Double,
        waiting: Boolean = true,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work/bot",
        title = "$botName main",
        status = if (waiting) SessionStatus.AWAITING_PERMISSION else SessionStatus.READY,
        permissionCount = if (waiting) 1 else 0,
        attention = if (waiting) SessionAttention.PERMISSION else SessionAttention.NONE,
        createdAt = updatedAt - 1000.0,
        updatedAt = updatedAt,
        origin = SessionOrigin.BOT_MAIN,
        bot = BotSessionRef(
            botId = botId,
            botName = botName,
            role = BotSessionRef.Role.MAIN,
            homeHostId = "host-1",
        ),
    )

    private fun botWorkSession(
        id: String,
        botId: String,
        botName: String,
        updatedAt: Double,
        waiting: Boolean = true,
    ): SessionSummary = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work/repo",
        title = "Fix build",
        status = if (waiting) SessionStatus.AWAITING_PERMISSION else SessionStatus.READY,
        permissionCount = if (waiting) 1 else 0,
        attention = if (waiting) SessionAttention.PERMISSION else SessionAttention.NONE,
        createdAt = updatedAt - 1000.0,
        updatedAt = updatedAt,
        origin = SessionOrigin.BOT_WORK,
        bot = BotSessionRef(
            botId = botId,
            botName = botName,
            role = BotSessionRef.Role.WORK,
            homeHostId = "host-1",
        ),
    )

    private fun botView(
        id: String,
        name: String,
        status: BotStatus = BotStatus.NEEDS_YOU,
        needsYouCount: Int = 1,
        mainSessionId: String? = "s-bot-main-$id",
        defaultChatId: String = "chat-main-$id",
        lastActivityAt: Double = 5_000.0,
    ): BotView = BotView(
        id = id,
        name = name,
        status = status,
        needsYouCount = needsYouCount,
        mainSessionId = mainSessionId,
        defaultChatId = defaultChatId,
        chats = listOf(
            BotChat(
                id = defaultChatId,
                kind = BotChatKind.MAIN,
                sessionId = mainSessionId,
                title = "",
                archived = false,
                createdAt = 1_000.0,
                updatedAt = lastActivityAt,
            ),
        ),
        createdAt = 1_000.0,
        updatedAt = lastActivityAt,
        lastActivityAt = lastActivityAt,
    )

    @Test
    fun countsOpenRoutineApprovalAfterTimeoutOnce() {
        val request = BotRequest(
            id = "run",
            botId = "bot",
            sessionId = "work",
            source = BotRequestSource(kind = BotRequestSourceKind.Routine),
            status = BotRequestStatus.ApprovalTimeout,
            escalatedEntryId = "card",
        )
        val state = HostUiState(id = "host", name = "Studio", botRequests = listOf(request))
        val work = botWorkSession("work", "bot", "Dev", 9_500.0)

        assertEquals(1, state.waitingBotWorkCount("bot"))
        assertEquals(1, state.copy(sessions = listOf(work)).waitingBotWorkCount("bot"))
        assertEquals(0, state.waitingBotWorkCount("other"))
        val closed = request.copy(escalatedEntryId = null)
        val archived = request.copy(archivedAt = 1.0)
        assertEquals(0, state.copy(botRequests = listOf(closed, archived)).waitingBotWorkCount("bot"))
    }

    @Test
    fun `a question the assistant asks for a job it handed out counts once`() {
        val assistant = botView(id = "bot-pa", name = "My Assistant")
        val quotes = botView(id = "bot-quotes", name = "Quotes", status = BotStatus.RUNNING, needsYouCount = 0)
        val chat = botMainSession("s-bot-main-bot-pa", "bot-pa", "My Assistant", 9_600.0)
        val work = botWorkSession("s-work", "bot-quotes", "Quotes", 9_500.0)
        val request = BotRequest(
            id = "job",
            botId = "bot-quotes",
            sessionId = work.id,
            source = BotRequestSource(kind = BotRequestSourceKind.Handoff),
            status = BotRequestStatus.WaitingUser,
            escalatedSessionId = chat.id,
            escalatedEntryId = "card",
        )
        val state = HostUiState(
            id = "host-1",
            name = "Studio",
            bots = listOf(assistant, quotes),
            botRequests = listOf(request),
            sessions = listOf(chat, work),
        )

        assertEquals(1, state.waitingCount)
        assertEquals(0, state.waitingBotWorkCount("bot-quotes"))
        val rows = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = state.id,
                    hostName = state.name,
                    sessions = state.sessions,
                    bots = state.bots,
                    workAskedInChats = state.workAskedInChats,
                ),
            ),
        )
        assertEquals(listOf("home_needs_bot_host-1_bot-pa"), rows.map { it.key })

        // Once the chat has its answer, a session that still waits is counted by itself again.
        val answered = state.copy(sessions = listOf(chat.copy(permissionCount = 0, attention = SessionAttention.NONE), work))
        assertEquals(1, answered.waitingCount)
    }

    @Test
    fun `waiting Bot main session reported only via bots_list appears in Home Needs you`() {
        val bot = botView(
            id = "bot-ops",
            name = "Ops Assistant",
            status = BotStatus.NEEDS_YOU,
            needsYouCount = 1,
            mainSessionId = "s-bot-ops-main",
            defaultChatId = "chat-ops-main",
            lastActivityAt = 10_000.0,
        )

        val result = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-1",
                    hostName = "Linux Box",
                    sessions = emptyList(),
                    bots = listOf(bot),
                ),
            ),
        )

        assertEquals(1, result.size)
        val item = result.single()
        assertEquals("home_needs_bot_host-1_bot-ops", item.key)
        assertEquals("Ops Assistant", item.title)
        assertEquals(10_000.0, item.timestampMs, 0.001)
        assertTrue(item.kind is HomeNeedsYouItem.Kind.BotMain)
        assertEquals(
            AppRoute.BotChat(hostId = "host-1", botId = "bot-ops", chatId = "chat-ops-main"),
            item.destination,
        )
    }

    @Test
    fun `deduplicates Bot waiting state when present in both bot_main session and bots_list`() {
        val bot = botView(
            id = "bot-ops",
            name = "Ops Assistant",
            status = BotStatus.NEEDS_YOU,
            needsYouCount = 1,
            mainSessionId = "s-bot-ops-main",
            defaultChatId = "chat-ops-main",
            lastActivityAt = 10_000.0,
        )
        val hydratedMain = botMainSession(
            id = "s-bot-ops-main",
            botId = "bot-ops",
            botName = "Ops Assistant",
            updatedAt = 12_000.0,
            waiting = true,
        )

        val result = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-1",
                    hostName = "Linux Box",
                    sessions = listOf(hydratedMain, hydratedMain),
                    bots = listOf(bot, bot),
                ),
            ),
            summaryResolver = { _, sid ->
                if (sid == "s-bot-ops-main") HomeRequestPreview("first", "Confirm deployment target?") else null
            },
        )

        assertEquals(1, result.size)
        val item = result.single()
        assertEquals("home_needs_bot_host-1_bot-ops", item.key)
        assertEquals("Ops Assistant", item.title)
        assertEquals("Confirm deployment target?", item.summary)
        assertEquals(AppRoute.OverviewDetail("host-1", "request:first", "s-bot-ops-main"), item.inboxDetail())
        assertEquals(12_000.0, item.timestampMs, 0.001)
        assertEquals(
            AppRoute.BotChat(hostId = "host-1", botId = "bot-ops", chatId = "chat-ops-main"),
            item.destination,
        )
    }

    @Test
    fun `does not double count when Bot needsYouCount is already covered by waiting bot_work session`() {
        val bot = botView(
            id = "bot-dev",
            name = "Dev Bot",
            status = BotStatus.NEEDS_YOU,
            needsYouCount = 1,
            mainSessionId = "s-bot-dev-main",
            lastActivityAt = 9_000.0,
        )
        val work = botWorkSession(
            id = "s-work-1",
            botId = "bot-dev",
            botName = "Dev Bot",
            updatedAt = 9_500.0,
            waiting = true,
        )

        val result = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-1",
                    hostName = "Mac Studio",
                    sessions = listOf(work),
                    bots = listOf(bot),
                ),
            ),
        )

        assertEquals(1, result.size)
        assertEquals("home_needs_botwork_host-1_s-work-1", result.single().key)
    }

    @Test
    fun `combines normal waiting sessions and waiting Bots sorted newest first with non-colliding keys`() {
        val sharedRawId = "codex_0196a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"
        val olderSession = regularSession(id = "s-old", title = "Old PR review", updatedAt = 5_000.0)
        val collidingSession = regularSession(id = sharedRawId, title = "Same raw ID session", updatedAt = 15_000.0)
        val idleBot = botView(
            id = "bot-idle",
            name = "Idle Bot",
            status = BotStatus.IDLE,
            needsYouCount = 0,
            lastActivityAt = 99_000.0,
        )
        val collidingBot = botView(
            id = sharedRawId,
            name = "Same raw ID Bot",
            status = BotStatus.NEEDS_YOU,
            needsYouCount = 1,
            mainSessionId = "s-bot-main-colliding",
            defaultChatId = "chat-colliding",
            lastActivityAt = 20_000.0,
        )

        val result = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-1",
                    hostName = "MacBook",
                    sessions = listOf(olderSession, collidingSession, collidingSession),
                    bots = listOf(idleBot, collidingBot),
                ),
            ),
        )

        assertEquals(3, result.size)
        // Sorted descending by timestamp: 20_000 (Bot) > 15_000 (Session) > 5_000 (Old session)
        assertEquals("Same raw ID Bot", result[0].title)
        assertEquals("Same raw ID session", result[1].title)
        assertEquals("Old PR review", result[2].title)

        // Keys are cleanly namespaced and never collide even when Bot ID == Session ID
        assertNotEquals(result[0].key, result[1].key)
        assertEquals(3, result.map { it.key }.toSet().size)
        assertEquals(
            AppRoute.BotChat(hostId = "host-1", botId = sharedRawId, chatId = "chat-colliding"),
            result[0].destination,
        )
        assertEquals(
            AppRoute.Session(SessionRef("host-1", sharedRawId)),
            result[1].destination,
        )
    }

    @Test
    fun `excludes bots whose status is running or idle and sessions already optimistically answered`() {
        val runningBot = botView(id = "b-run", name = "Runner", status = BotStatus.RUNNING, needsYouCount = 0)
        val waitingBot = botView(
            id = "b-wait",
            name = "Waiter",
            status = BotStatus.NEEDS_YOU,
            needsYouCount = 1,
            mainSessionId = "s-answered",
        )
        val answeredSession = regularSession(id = "s-reg-answered", title = "Done", updatedAt = 8_000.0)

        val result = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = "host-1",
                    hostName = "Mac",
                    sessions = listOf(answeredSession),
                    bots = listOf(runningBot, waitingBot),
                ),
            ),
            isAnsweredResolver = { _, sid -> sid == "s-answered" || sid == "s-reg-answered" },
        )

        assertTrue(result.isEmpty())
    }

    @Test
    fun `work a restart interrupted is not said to need an answer`() {
        fun request(id: String, waitingTitle: String? = null) = BotRequest(
            id = id,
            botId = "bot-ops",
            title = "Weekly report",
            status = BotRequestStatus.WaitingUser,
            source = BotRequestSource(kind = BotRequestSourceKind.Main),
            waitingTitle = waitingTitle,
        )
        fun summary(waiting: Int, vararg requests: BotRequest) = HomeNeedsYouAggregator.aggregate(
            listOf(
                HomeNeedsYouHostData(
                    hostId = "host-1",
                    hostName = "Studio",
                    bots = listOf(botView(id = "bot-ops", name = "Ops", needsYouCount = waiting)),
                    botRequests = requests.toList(),
                ),
            ),
        ).single().summary

        val interrupted = YuyuStrings.t("Interrupted")
        assertEquals("$interrupted · Weekly report", summary(1, request("r1")))
        assertEquals(interrupted, summary(2, request("r1"), request("r2")))
        // One that asks something still says so, alone or beside interrupted work.
        assertEquals(YuyuStrings.t("Needs your answer"), summary(1, request("r1", waitingTitle = "Run pnpm test")))
        assertEquals(YuyuStrings.tf("%lld waiting", 2), summary(2, request("r1"), request("r2", waitingTitle = "Run pnpm test")))
    }

    @Test
    fun `cross-host bot_work resolves sender computer and never confuses duplicate Bot IDs or unrecognized senders`() {
        val hostA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        val hostB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        val deviceA = "11111111111111111111111111111111"
        val deviceUnknown = "99999999999999999999999999999999"
        val sharedBotId = "bot-shared"

        val alphaBot = botView(id = sharedBotId, name = "Alpha Bot", status = BotStatus.RUNNING, needsYouCount = 0)
        val betaBot = botView(id = sharedBotId, name = "Beta Bot", status = BotStatus.RUNNING, needsYouCount = 0)

        val fromA = SessionSummary(
            id = "s-work-a",
            agentId = "claude-code",
            projectPath = "/work/repo",
            title = "Fix CI",
            status = SessionStatus.AWAITING_PERMISSION,
            permissionCount = 1,
            attention = SessionAttention.PERMISSION,
            createdAt = 1_000.0,
            updatedAt = 9_000.0,
            origin = SessionOrigin.BOT_WORK,
            bot = BotSessionRef(
                botId = sharedBotId,
                botName = "Snapshot A",
                role = BotSessionRef.Role.WORK,
                homeHostId = deviceA,
                requestId = "req-a",
            ),
        )
        val fromUnknown = fromA.copy(
            id = "s-work-unknown",
            updatedAt = 8_000.0,
            bot = BotSessionRef(
                botId = sharedBotId,
                botName = "Third Bot",
                role = BotSessionRef.Role.WORK,
                homeHostId = deviceUnknown,
                requestId = "req-unknown",
            ),
        )

        // Resolves via A's Bot + request even before remote.status pairedDeviceHostIds arrives.
        val viaRequest = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = hostA,
                    hostName = "Studio A",
                    bots = listOf(alphaBot),
                    botRequests = listOf(BotRequest(id = "req-a", botId = sharedBotId, sessionId = "s-work-a")),
                ),
                HomeNeedsYouHostData(
                    hostId = hostB,
                    hostName = "Laptop B",
                    bots = listOf(betaBot),
                    sessions = listOf(fromA, fromUnknown),
                ),
            ),
        )
        val rowA = viaRequest.first { (it.kind as? HomeNeedsYouItem.Kind.Session)?.sessionId == "s-work-a" }
        assertEquals("Alpha Bot", rowA.title)
        assertEquals(AppRoute.BotPage(hostA, sharedBotId), rowA.destination)
        assertEquals(hostA, (rowA.kind as HomeNeedsYouItem.Kind.Session).botHomeHostId)

        // Unrecognized sender does NOT fall back to hostB's duplicate Beta Bot.
        val rowUnknown = viaRequest.first { (it.kind as? HomeNeedsYouItem.Kind.Session)?.sessionId == "s-work-unknown" }
        assertEquals("Third Bot", rowUnknown.title)
        assertEquals(null, (rowUnknown.kind as HomeNeedsYouItem.Kind.Session).bot)
        assertEquals(AppRoute.Session(SessionRef(hostB, "s-work-unknown")), rowUnknown.destination)

        // Without requests, confirmed two-way pairing on hostB still resolves deviceA -> hostA.
        val viaPairing = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(hostId = hostA, hostName = "Studio A", bots = listOf(alphaBot)),
                HomeNeedsYouHostData(
                    hostId = hostB,
                    hostName = "Laptop B",
                    bots = listOf(betaBot),
                    sessions = listOf(fromA.copy(bot = fromA.bot!!.copy(requestId = null))),
                    pairedDeviceHostIds = mapOf(deviceA to hostA),
                ),
            ),
        )
        val pairedRow = viaPairing.single()
        assertEquals("Alpha Bot", pairedRow.title)
        assertEquals(AppRoute.BotPage(hostA, sharedBotId), pairedRow.destination)

        // Ordinary offline hostA stays recognized; computer-unpaired hostA (removed/rejected/other_account) is excluded.
        val offlineRows = HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                HomeNeedsYouHostData(
                    hostId = hostA,
                    hostName = "Studio A",
                    bots = listOf(alphaBot),
                    isOnline = false,
                    closingReason = ClosingReason.STOPPING,
                ),
                HomeNeedsYouHostData(
                    hostId = hostB,
                    hostName = "Laptop B",
                    bots = listOf(betaBot),
                    sessions = listOf(fromA.copy(bot = fromA.bot!!.copy(requestId = null))),
                    pairedDeviceHostIds = mapOf(deviceA to hostA),
                ),
            ),
        )
        assertEquals(AppRoute.BotPage(hostA, sharedBotId), offlineRows.single().destination)

        for (reason in listOf(ClosingReason.REMOVED, ClosingReason.REJECTED, ClosingReason.OTHER_ACCOUNT)) {
            val unpairedRows = HomeNeedsYouAggregator.aggregate(
                hosts = listOf(
                    HomeNeedsYouHostData(
                        hostId = hostA,
                        hostName = "Studio A",
                        bots = listOf(alphaBot),
                        isOnline = false,
                        closingReason = reason,
                    ),
                    HomeNeedsYouHostData(
                        hostId = hostB,
                        hostName = "Laptop B",
                        bots = listOf(betaBot),
                        sessions = listOf(fromA.copy(bot = fromA.bot!!.copy(requestId = null))),
                        pairedDeviceHostIds = mapOf(deviceA to hostA),
                    ),
                ),
            )
            val row = unpairedRows.single()
            assertEquals("Snapshot A", row.title)
            assertEquals(null, (row.kind as HomeNeedsYouItem.Kind.Session).bot)
            assertEquals(AppRoute.Session(SessionRef(hostB, "s-work-a")), row.destination)
        }
    }

    private fun permission(requestId: String, command: String = "npm test") = ThreadRequest.Permission(
        tool = ToolEntry(id = "tool-$requestId", title = command),
        permission = PendingPermission(requestId = requestId),
    )

    private fun passedOn(requestId: String, workSessionId: String = "s-work", workHostId: String? = null) =
        ThreadRequest.BotWorkRequest(
            BotWorkRequestEntry(
                id = "card-$requestId",
                workSessionId = workSessionId,
                workHostId = workHostId,
                permission = PendingPermission(requestId = requestId),
            ),
        )

    /** Home with the Bot's chat `s-main` and its work `s-work`, on `workHost`, and what each waits for. */
    private fun botAtWork(
        waiting: Map<String, List<ThreadRequest>>,
        workHost: String = "host-1",
        answered: Set<String> = emptySet(),
    ): List<HomeNeedsYouItem> {
        val main = botMainSession("s-main", "bot-ops", "Ops Assistant", updatedAt = 9_000.0)
        val work = botWorkSession("s-work", "bot-ops", "Ops Assistant", updatedAt = 9_000.0)
        val bot = botView(id = "bot-ops", name = "Ops Assistant", mainSessionId = "s-main", defaultChatId = "chat-1")
        return HomeNeedsYouAggregator.aggregate(
            hosts = listOf(
                // The computer with the work comes first, so the order they are read in does not matter.
                HomeNeedsYouHostData("host-2", "Studio", sessions = if (workHost == "host-2") listOf(work) else emptyList()),
                HomeNeedsYouHostData(
                    "host-1",
                    "Mac",
                    sessions = if (workHost == "host-1") listOf(work, main) else listOf(main),
                    bots = listOf(bot),
                ),
            ),
            isAnsweredResolver = { _, id -> id in answered },
            waitingResolver = { _, id -> waiting[id].orEmpty() },
            requestSummary = { _, request -> (request as ThreadRequest.Permission).tool.title },
        )
    }

    private val chat = AppRoute.BotChat(hostId = "host-1", botId = "bot-ops", chatId = "chat-1")

    @Test
    fun `a request of a Bot's work that its chat shows has one row, the chat's`() {
        val one = botAtWork(mapOf("s-main" to listOf(passedOn("p1")), "s-work" to listOf(permission("p1"))))
        assertEquals(listOf<AppRoute>(chat), one.map { it.destination })

        val elsewhere = botAtWork(
            mapOf("s-main" to listOf(passedOn("p1", workHostId = "host-2")), "s-work" to listOf(permission("p1"))),
            workHost = "host-2",
        )
        assertEquals(listOf<AppRoute>(chat), elsewhere.map { it.destination })
    }

    @Test
    fun `answering it in the chat does not bring the work back`() {
        val result = botAtWork(
            mapOf("s-main" to listOf(passedOn("p1")), "s-work" to listOf(permission("p1"))),
            answered = setOf("s-main"),
        )
        assertTrue(result.isEmpty())
    }

    @Test
    fun `a chat and a work that wait for different things both stay`() {
        val different = listOf(
            mapOf("s-main" to listOf(permission("p1")), "s-work" to listOf(permission("p1"))),
            mapOf("s-main" to listOf(passedOn("p1")), "s-work" to listOf(permission("p2"))),
            mapOf("s-main" to listOf(passedOn("p1", workSessionId = "s-other")), "s-work" to listOf(permission("p1"))),
            mapOf("s-main" to listOf(passedOn("p1", workHostId = "host-2")), "s-work" to listOf(permission("p1"))),
            mapOf("s-main" to listOf(passedOn("p1"))),
        )
        for (waiting in different) {
            assertEquals(2, botAtWork(waiting).size, waiting.toString())
        }
    }

    @Test
    fun `a waiting session without a loaded request still opens by session`() {
        val session = regularSession("only", "Legacy question", 9_500.0)
        val item = HomeNeedsYouAggregator.aggregate(
            listOf(HomeNeedsYouHostData("host-1", "Studio", sessions = listOf(session))),
        ).single()
        assertEquals(AppRoute.OverviewDetail("host-1", "session:only"), item.inboxDetail())
    }

    @Test
    fun `a work that waits for more than its chat shows says what is left`() {
        val result = botAtWork(
            mapOf(
                "s-main" to listOf(passedOn("p1")),
                "s-work" to listOf(permission("p1", "npm test"), permission("p2", "npm publish")),
            ),
        )
        assertEquals(2, result.size)
        assertEquals("npm publish", result.single { it.destination != chat }.summary)
        assertEquals(
            AppRoute.OverviewDetail("host-1", "request:p2", "s-work"),
            result.single { it.destination != chat }.inboxDetail(),
        )
    }
}
