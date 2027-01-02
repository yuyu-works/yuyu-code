package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import android.view.ViewGroup
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.bots.BotChatSelectionRestoreTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxArtifact
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [BotChatSelectionRestoreTest.SheetResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class OverviewThreadRefLinkTest {
    private fun LargeTextAndNarrowLayoutTest.Scene.clickMarkdownLink(label: String) {
        val link = textNodes().values.firstNotNullOfOrNull { layout ->
            val annotated = layout.layoutInput.text
            annotated.getLinkAnnotations(0, annotated.length)
                .firstOrNull { range -> annotated.text.substring(range.start, range.end).contains(label) }
                ?.item
        } ?: error("Link '$label' not found among ${textNodes().values.map { it.layoutInput.text.text }}")
        requireNotNull(link.linkInteractionListener).onClick(link)
    }

    private fun sessionSummary(id: String, title: String) = SessionSummary(
        id = id,
        agentId = "codex",
        projectPath = "/work",
        title = title,
        status = SessionStatus.READY,
        permissionCount = 0,
        attention = SessionAttention.NONE,
        createdAt = 1.0,
        updatedAt = 2.0,
        origin = SessionOrigin.USER,
    )

    @Test
    fun sessionLinksNavigateAcrossHostsWhileWebLinksConfirmAndUnknownIdsStaySafe() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = false)
            val hostA = app.state.value.hosts[0]
            val hostB = app.state.value.hosts[1]
            (hostA.channel as FixtureChannel).respond(
                "sessions.list",
                YuyuJson.encodeToJsonElement(listOf(sessionSummary("shared-sess", "Alpha build"))),
            )
            (hostB.channel as FixtureChannel).respond(
                "sessions.list",
                YuyuJson.encodeToJsonElement(listOf(sessionSummary("shared-sess", "Beta build"))),
            )
            hostA.scheduleRefresh()
            hostB.scheduleRefresh()

            val body = "Check [Build run](kettu://session/shared-sess), " +
                "[Ghost session](kettu://session/missing-999), and [Docs](https://example.com/docs)."
            val messageA = AgentInboxItem(
                id = "msg-a",
                sessionId = "shared-sess",
                botId = "bot-a",
                title = "Report A",
                context = body,
                kind = AgentInboxKind.REPORT,
                renderKind = AgentInboxRenderKind.REPORT,
                createdAt = 1_000.0,
            )
            val messageB = messageA.copy(id = "msg-b", title = "Report B", createdAt = 2_000.0)

            val showSecondHost = mutableStateOf(false)
            val routes = mutableListOf<AppRoute>()
            val tracker = InboxDetailReadTracker()

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val stateA by hostA.state.collectAsState()
                val stateB by hostB.state.collectAsState()
                val activeHost = if (showSecondHost.value) hostB else hostA
                val activeState = if (showSecondHost.value) stateB else stateA
                val activeMessage = if (showSecondHost.value) messageB else messageA
                OverviewDecisionStage(
                    app = app,
                    item = OverviewReviewItem.InboxMessage(
                        key = "${activeHost.id}/${activeMessage.id}",
                        item = activeMessage,
                        host = activeHost,
                        hostState = activeState,
                        deferred = false,
                    ),
                    currentIndex = if (showSecondHost.value) 1 else 0,
                    totalCount = 2,
                    embeddedInSplit = false,
                    allHostStates = mapOf(hostA.id to stateA, hostB.id to stateB),
                    outputsByHost = emptyMap(),
                    answersByHost = emptyMap(),
                    requestSnapshot = RequestStore.Snapshot(),
                    nowMs = 3_000L,
                    onBack = {},
                    onStep = {},
                    onNavigate = { routes.add(it) },
                    onShowToast = { _, _, _ -> },
                    thread = null,
                    onSelectMessage = {},
                    tracker = tracker,
                )
            }) {
                settle {
                    hostA.state.value.sessions.any { it.id == "shared-sess" } &&
                        hostB.state.value.sessions.any { it.id == "shared-sess" } &&
                        hasText("Report A")
                }

                clickMarkdownLink("Build run")
                settle()
                assertEquals(listOf(AppRoute.Session(SessionRef(hostA.id, "shared-sess"))), routes)

                clickMarkdownLink("Ghost session")
                settle()
                assertEquals(1, routes.size)
                assertEquals(
                    "Not in this app’s list. It may be archived or deleted.",
                    app.state.value.toast?.message,
                )

                showSecondHost.value = true
                settle { hasText("Report B") }

                clickMarkdownLink("Build run")
                settle()
                assertEquals(
                    listOf(
                        AppRoute.Session(SessionRef(hostA.id, "shared-sess")),
                        AppRoute.Session(SessionRef(hostB.id, "shared-sess")),
                    ),
                    routes,
                )

                clickMarkdownLink("Docs")
                settle { ShadowDialog.getLatestDialog()?.isShowing == true }
                val dialogWindow = requireNotNull(ShadowDialog.getLatestDialog()?.window).decorView as ViewGroup
                val dialog = LargeTextAndNarrowLayoutTest.Scene(dialogWindow, 411, 891, BroadcastFrameClock())
                assertTrue(
                    dialog.allNodes().any { node ->
                        node.config.getOrNull(SemanticsProperties.Text)
                            ?.any { it.text.contains("https://example.com/docs") } == true
                    },
                )
                assertEquals(2, routes.size)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun contextSheetSessionLinksFollowRoutingRulesAndDismissSheet() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = false)
            val hostA = app.state.value.hosts[0]
            val hostB = app.state.value.hosts[1]
            val channelA = hostA.channel as FixtureChannel
            val channelB = hostB.channel as FixtureChannel

            val bot = BotView(
                id = "bot-ops",
                name = "Ops",
                defaultChatId = "chat-main",
                mainSessionId = "bot-main-sess",
                chats = listOf(
                    BotChat(id = "chat-main", kind = BotChatKind.MAIN, sessionId = "bot-main-sess"),
                ),
            )
            val botMainSession = SessionSummary(
                id = "bot-main-sess",
                agentId = "codex",
                projectPath = "/work",
                title = "Ops Main",
                status = SessionStatus.READY,
                origin = SessionOrigin.BOT_MAIN,
                bot = BotSessionRef(botId = "bot-ops", role = BotSessionRef.Role.MAIN, homeHostId = hostA.id),
            )
            val deletedBotSession = SessionSummary(
                id = "gone-bot-sess",
                agentId = "codex",
                projectPath = "/work",
                title = "Deleted Bot Main",
                status = SessionStatus.READY,
                origin = SessionOrigin.BOT_MAIN,
                bot = BotSessionRef(botId = "bot-deleted", role = BotSessionRef.Role.MAIN, homeHostId = hostA.id),
            )

            val previewMd = "Open [Work run](kettu://session/shared-sess), " +
                "[Bot main](kettu://session/bot-main-sess), " +
                "[Deleted bot](kettu://session/gone-bot-sess), " +
                "[Unpaired](kettu://session/unpaired-host/s-9), " +
                "and [Offline host](kettu://session/${hostB.id}/s-off)."

            channelA.respond("bots.list", YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))))
            channelA.respond(
                "sessions.list",
                YuyuJson.encodeToJsonElement(listOf(sessionSummary("shared-sess", "Alpha build"), botMainSession, deletedBotSession)),
            )
            channelA.respondJson(
                "artifacts.read",
                """{"title":"Preview doc","version":1,"html":"$previewMd"}""",
            )
            channelB.respond("sessions.list", YuyuJson.encodeToJsonElement(emptyList<SessionSummary>()))

            hostA.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            hostB.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
            hostA.scheduleRefresh()
            hostB.scheduleRefresh()

            val msg = AgentInboxItem(
                id = "msg-sheet",
                sessionId = "shared-sess",
                title = "Review report",
                context = "Summary body",
                kind = AgentInboxKind.REPORT,
                renderKind = AgentInboxRenderKind.REPORT,
                artifacts = listOf(AgentInboxArtifact(id = "art-1", title = "Preview doc")),
                createdAt = 1_000.0,
            )
            val outputs = mapOf(
                hostA.id to mapOf(
                    "shared-sess" to SessionOutputs(
                        reply = "Recent [Thread run](kettu://session/shared-sess)",
                    ),
                ),
            )
            val routes = mutableListOf<AppRoute>()
            val tracker = InboxDetailReadTracker()

            fun openSheet(): LargeTextAndNarrowLayoutTest.Scene? {
                val window = ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window?.decorView as? ViewGroup
                    ?: return null
                if (window.descendants.count { it is RootForTest } != 1) return null
                return LargeTextAndNarrowLayoutTest.Scene(window, 411, 891, BroadcastFrameClock())
            }

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val stateA by hostA.state.collectAsState()
                val stateB by hostB.state.collectAsState()
                OverviewDecisionStage(
                    app = app,
                    item = OverviewReviewItem.InboxMessage(
                        key = "${hostA.id}/${msg.id}",
                        item = msg,
                        host = hostA,
                        hostState = stateA,
                        deferred = false,
                    ),
                    currentIndex = 0,
                    totalCount = 1,
                    embeddedInSplit = false,
                    allHostStates = mapOf(hostA.id to stateA, hostB.id to stateB),
                    outputsByHost = outputs,
                    answersByHost = emptyMap(),
                    requestSnapshot = RequestStore.Snapshot(),
                    nowMs = 3_000L,
                    onBack = {},
                    onStep = {},
                    onNavigate = { routes.add(it) },
                    onShowToast = { _, _, _ -> },
                    thread = null,
                    onSelectMessage = {},
                    tracker = tracker,
                )
            }) {
                settle {
                    hostA.state.value.sessions.any { it.id == "bot-main-sess" } &&
                        hostA.state.value.bots.any { it.id == "bot-ops" } &&
                        hasText("Review report")
                }

                fun openArtifactSheetAndClick(label: String) {
                    val chip = clickableAncestor(findTextNode("Artifact · Preview doc").first)
                    assertTrue(chip.config[SemanticsActions.OnClick].action!!.invoke())
                    settle {
                        val sheet = openSheet() ?: return@settle false
                        sheet.draw()
                        sheet.textNodes().values.any { it.layoutInput.text.text.contains(label) }
                    }
                    val sheet = requireNotNull(openSheet())
                    sheet.clickMarkdownLink(label)
                    settle { openSheet() == null }
                }

                // Rule 1a: Bot's own main conversation opens that Bot's chat and dismisses the sheet.
                openArtifactSheetAndClick("Bot main")
                assertEquals(listOf(AppRoute.BotChat(hostA.id, "bot-ops", "chat-main")), routes)

                // Rule 1b: Regular session opens on its running computer and dismisses the sheet.
                openArtifactSheetAndClick("Work run")
                assertEquals(AppRoute.Session(SessionRef(hostA.id, "shared-sess")), routes.last())

                // Rule 3: Deleted Bot falls back directly to the session route.
                openArtifactSheetAndClick("Deleted bot")
                assertEquals(AppRoute.Session(SessionRef(hostA.id, "gone-bot-sess")), routes.last())

                // Rule 2a: Unpaired computer shows unpaired toast instead of doing nothing.
                openArtifactSheetAndClick("Unpaired")
                assertEquals(3, routes.size)
                assertEquals("Target computer is not paired on this device.", app.state.value.toast?.message)

                // Rule 2b: Offline paired computer missing the session reports offline.
                openArtifactSheetAndClick("Offline host")
                assertEquals(3, routes.size)
                assertEquals("Computer is offline", app.state.value.toast?.message)

                // Recent thread tab also resolves session links and dismisses the sheet.
                val threadChip = clickableAncestor(findTextNode("Recent thread").first)
                assertTrue(threadChip.config[SemanticsActions.OnClick].action!!.invoke())
                settle {
                    val sheet = openSheet() ?: return@settle false
                    sheet.draw()
                    sheet.textNodes().values.any { it.layoutInput.text.text.contains("Thread run") }
                }
                requireNotNull(openSheet()).clickMarkdownLink("Thread run")
                settle { openSheet() == null }
                assertEquals(4, routes.size)
                assertEquals(AppRoute.Session(SessionRef(hostA.id, "shared-sess")), routes.last())
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
