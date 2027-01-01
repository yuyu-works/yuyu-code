package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import android.view.ViewGroup
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.files.FileEditorReloadTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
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
    shadows = [FileEditorReloadTest.DialogResources::class],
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
}
