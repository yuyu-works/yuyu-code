package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.buildBotHomeHostSnapshots
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxSender
import com.anzhiyu.yuyucode.kit.model.AgentInboxSenderKind
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InboxCrossHostBotNameTest {
    private fun workSession(
        id: String,
        botId: String,
        homeHostId: String?,
        botName: String? = null,
    ) = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/work",
        title = "Dispatched job",
        status = SessionStatus.READY,
        permissionCount = 0,
        attention = SessionAttention.NONE,
        createdAt = 1.0,
        updatedAt = 2.0,
        origin = SessionOrigin.BOT_WORK,
        bot = BotSessionRef(
            botId = botId,
            role = BotSessionRef.Role.WORK,
            homeHostId = homeHostId,
            botName = botName,
        ),
    )

    private fun inboxMessage(botId: String, sessionId: String) = AgentInboxItem(
        id = "msg-1",
        sessionId = sessionId,
        botId = botId,
        agentId = "codex",
        agentName = "Codex",
        kind = AgentInboxKind.REPORT,
        renderKind = AgentInboxRenderKind.REPORT,
        title = "Build summary",
        unread = true,
        createdAt = 100.0,
    )

    private fun assertListAndDetailMatch(
        expected: String,
        hostModel: HostModel,
        hostState: HostUiState,
        allStates: Map<String, HostUiState>,
        msg: AgentInboxItem,
    ) {
        val snapshots = buildBotHomeHostSnapshots(allStates)
        val thread = InboxSenderThread(
            hostId = hostState.id,
            sender = AgentInboxSender(AgentInboxSenderKind.BOT, msg.botId!!),
            latest = msg,
            earlier = emptyList(),
            isMuted = false,
            supportsSenderActions = true,
        )
        val listName = thread.senderName(hostState, allStates, RequestStore.Snapshot(), snapshots)
        val detailName = buildReviewRowPresentation(
            item = OverviewReviewItem.InboxMessage("inbox:${hostState.id}/${msg.id}", msg, hostModel, hostState, deferred = false),
            allHostStates = allStates,
            snapshot = RequestStore.Snapshot(),
            answersByHost = emptyMap(),
            showHost = allStates.size > 1,
            botHomeSnapshots = snapshots,
        ).sourceLabel
        assertEquals(expected, listName)
        assertEquals(expected, detailName)
    }

    @Test
    fun remoteDispatchedBotShowsHomeHostBotNameInListAndDetail() {
        val hostBModel = HostModel(
            knownHost = KnownHost(name = "Worker", publicKey = ByteArray(32) { 0x22 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val hostAState = HostUiState(
                id = "host-a",
                name = "Home Mac",
                bots = listOf(BotView(id = "bot-ops", name = "Ops Coordinator")),
            )
            val hostBState = HostUiState(
                id = hostBModel.id,
                name = "Worker",
                sessions = listOf(
                    workSession(
                        id = "s-work",
                        botId = "bot-ops",
                        homeHostId = "device-a",
                        botName = "Cached Ops",
                    ),
                ),
                pairedDeviceHostIds = mapOf("device-a" to "host-a"),
            )
            val allStates = mapOf(hostAState.id to hostAState, hostBState.id to hostBState)
            val msg = inboxMessage(botId = "bot-ops", sessionId = "s-work")

            assertListAndDetailMatch("Ops Coordinator", hostBModel, hostBState, allStates, msg)
        } finally {
            hostBModel.stop()
        }
    }

    @Test
    fun unpairedHomeHostFallsBackToSessionBotNameAndThenAgentName() {
        val hostBModel = HostModel(
            knownHost = KnownHost(name = "Worker", publicKey = ByteArray(32) { 0x33 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val withSessionName = HostUiState(
                id = hostBModel.id,
                name = "Worker",
                sessions = listOf(
                    workSession(
                        id = "s-work",
                        botId = "bot-ops",
                        homeHostId = "unpaired-host",
                        botName = "Remote Ops",
                    ),
                ),
            )
            val msg = inboxMessage(botId = "bot-ops", sessionId = "s-work")
            assertListAndDetailMatch(
                "Remote Ops",
                hostBModel,
                withSessionName,
                mapOf(withSessionName.id to withSessionName),
                msg,
            )

            val withoutSessionName = withSessionName.copy(
                sessions = listOf(
                    workSession(
                        id = "s-work",
                        botId = "bot-ops",
                        homeHostId = "unpaired-host",
                        botName = null,
                    ),
                ),
            )
            assertListAndDetailMatch(
                "Codex",
                hostBModel,
                withoutSessionName,
                mapOf(withoutSessionName.id to withoutSessionName),
                msg,
            )
        } finally {
            hostBModel.stop()
        }
    }

    @Test
    fun localBotNameStaysUnchanged() {
        val hostAModel = HostModel(
            knownHost = KnownHost(name = "Home Mac", publicKey = ByteArray(32) { 0x44 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val hostAState = HostUiState(
                id = hostAModel.id,
                name = "Home Mac",
                bots = listOf(BotView(id = "bot-local", name = "Local Planner")),
            )
            val msg = inboxMessage(botId = "bot-local", sessionId = "s-local")
            assertListAndDetailMatch(
                "Local Planner",
                hostAModel,
                hostAState,
                mapOf(hostAState.id to hostAState),
                msg,
            )
        } finally {
            hostAModel.stop()
        }
    }

    @Test
    fun inboxViewShowsCrossHostBotNameInListAndDetailWithoutChangingTapTarget() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = false)
            val hostA = app.state.value.hosts[0]
            val hostB = app.state.value.hosts[1]
            val msg = inboxMessage(botId = "bot-ops", sessionId = "s-work")

            (hostA.channel as FixtureChannel).apply {
                respond(
                    "bots.list",
                    YuyuJson.encodeToJsonElement(
                        BotList(
                            bots = listOf(
                                BotView(
                                    id = "bot-ops",
                                    name = "Ops Coordinator",
                                    avatar = BotAvatar.Monogram(text = "OC"),
                                ),
                            ),
                        ),
                    ),
                )
                respond("sessions.list", YuyuJson.encodeToJsonElement(emptyList<SessionSummary>()))
                respond("tasks.list", buildJsonArray {})
                respond("routines.list", YuyuJson.encodeToJsonElement(RoutineList()))
                respond("agentInbox.list", buildJsonObject { put("items", YuyuJson.encodeToJsonElement(emptyList<AgentInboxItem>())) })
            }
            (hostB.channel as FixtureChannel).apply {
                respond("bots.list", YuyuJson.encodeToJsonElement(BotList()))
                respond(
                    "sessions.list",
                    YuyuJson.encodeToJsonElement(
                        listOf(workSession(id = "s-work", botId = "bot-ops", homeHostId = hostA.id, botName = "Fallback Ops")),
                    ),
                )
                respond("tasks.list", buildJsonArray {})
                respond("routines.list", YuyuJson.encodeToJsonElement(RoutineList()))
                respond("agentInbox.list", buildJsonObject { put("items", YuyuJson.encodeToJsonElement(listOf(msg))) })
                handle("agentInbox.markRead") {
                    buildJsonObject { put("item", YuyuJson.encodeToJsonElement(msg.copy(unread = false))) }
                }
            }
            hostA.scheduleRefresh()
            hostB.scheduleRefresh()

            val routes = mutableListOf<AppRoute>()
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                InboxView(app, onNavigate = { routes.add(it) })
            }) {
                settle { hasText("Ops Coordinator") }
                assertFalse(hasText("Codex"))
                // Home host Bot avatar renders on the list row even though the message came from host B.
                assertTrue(hasText("OC"))

                val rowButton = clickableAncestor(findTextNode("Ops Coordinator").first)
                assertTrue(rowButton.config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("1 / 1") }

                assertTrue(routes.isEmpty())
                assertTrue(hasText("Build summary"))
                assertTrue(hasText("Ops Coordinator"))
                assertTrue(hasText("OC"))
                assertFalse(hasText("Codex"))
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }


    @Test
    fun sameIdWorkerBotDoesNotShadowHomeHostBotAvatarOrName() {
        val hostBModel = HostModel(
            knownHost = KnownHost(name = "Worker", publicKey = ByteArray(32) { 0x55 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val homeBot = BotView(
                id = "bot-ops",
                name = "Home Ops",
                avatar = BotAvatar.Monogram(text = "HO"),
            )
            val impostorBot = BotView(
                id = "bot-ops",
                name = "Worker Impostor",
                avatar = BotAvatar.Monogram(text = "WI"),
            )
            val hostAState = HostUiState(
                id = "host-a",
                name = "Home Mac",
                bots = listOf(homeBot),
            )
            val hostBState = HostUiState(
                id = hostBModel.id,
                name = "Worker",
                bots = listOf(impostorBot),
                sessions = listOf(
                    workSession(
                        id = "s-work",
                        botId = "bot-ops",
                        homeHostId = "device-a",
                        botName = "Cached Ops",
                    ),
                ),
                pairedDeviceHostIds = mapOf("device-a" to "host-a"),
            )
            val allStates = mapOf(hostAState.id to hostAState, hostBState.id to hostBState)
            val msg = inboxMessage(botId = "bot-ops", sessionId = "s-work")

            val resolved = resolveInboxBot(
                botId = msg.botId,
                sessionId = msg.sessionId,
                hostState = hostBState,
                allHostStates = allStates,
                botHomeSnapshots = buildBotHomeHostSnapshots(allStates),
            )
            assertEquals("host-a", resolved?.hostId)
            assertEquals(homeBot, resolved?.bot)
            assertEquals("Home Ops", resolved?.name)
            assertListAndDetailMatch("Home Ops", hostBModel, hostBState, allStates, msg)
        } finally {
            hostBModel.stop()
        }
    }
}
