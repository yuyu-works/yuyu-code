package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.SemanticsActions
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
class OverviewDeliveryTargetHostTest {
    private fun deliveryItem(
        host: HostModel,
        hostState: HostUiState,
        targetHostId: String?,
        sessionId: String? = "s-work",
    ) = OverviewReviewItem.BotWorktreeDelivery(
        key = "delivery:${host.id}/req-1",
        request = BotRequest(
            id = "req-1",
            botId = "bot-ops",
            title = "Ship feature",
            targetHostId = targetHostId,
            projectPath = "/work/app",
            projectName = "app",
            sessionId = sessionId,
            status = BotRequestStatus.Delivered,
            delivery = BotDelivery(summary = "Ready to merge", files = 2, added = 14, removed = 3),
        ),
        bot = BotView(id = "bot-ops", name = "Ops"),
        host = host,
        hostState = hostState,
        timestampMs = 1_000L,
    )

    @Test
    fun pureDeliveryResolutionUsesTargetHostAndRejectsUnpairedTarget() {
        val hostA = HostModel(
            knownHost = KnownHost(name = "Home", publicKey = ByteArray(32) { 0x11 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val hostB = HostModel(
            knownHost = KnownHost(name = "Worker", publicKey = ByteArray(32) { 0x22 }),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            val stateA = HostUiState(id = hostA.id, name = "Home")
            val stateB = HostUiState(id = hostB.id, name = "Worker")
            val states = mapOf(hostA.id to stateA, hostB.id to stateB)
            val hosts = mapOf(hostA.id to hostA, hostB.id to hostB)

            val remote = deliveryItem(hostA, stateA, targetHostId = hostB.id)
            val resolvedRemote = resolveDeliverySessionHost(remote, states, hosts::get)
            assertEquals(hostB.id, resolvedRemote.host?.id)
            assertEquals(stateB, resolvedRemote.hostState)
            assertEquals(
                YuyuStrings.t("Open session") to OverviewSourceAction.Navigate(AppRoute.Session(SessionRef(hostB.id, "s-work"))),
                resolveDeliverySourceAction(remote, states, hosts::get),
            )

            val unpaired = deliveryItem(hostA, stateA, targetHostId = "missing-host")
            val resolvedUnpaired = resolveDeliverySessionHost(unpaired, states, hosts::get)
            assertNull(resolvedUnpaired.host)
            assertNull(resolvedUnpaired.hostState)
            assertEquals(
                YuyuStrings.t("Open session") to OverviewSourceAction.UnpairedTarget,
                resolveDeliverySourceAction(unpaired, states, hosts::get),
            )

            val local = deliveryItem(hostA, stateA, targetHostId = null)
            val resolvedLocal = resolveDeliverySessionHost(local, states, hosts::get)
            assertEquals(hostA.id, resolvedLocal.host?.id)
            assertEquals(
                YuyuStrings.t("Open session") to OverviewSourceAction.Navigate(AppRoute.Session(SessionRef(hostA.id, "s-work"))),
                resolveDeliverySourceAction(local, states, hosts::get),
            )
        } finally {
            hostA.stop()
            hostB.stop()
        }
    }

    @Test
    fun deliveryStageOpensWorkerSessionAndUsesWorkerOutputs() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = false)
            val hostA = app.state.value.hosts[0]
            val hostB = app.state.value.hosts[1]
            val routes = mutableListOf<AppRoute>()
            val outputs = mapOf(
                hostA.id to mapOf("s-work" to SessionOutputs(artifacts = listOf(SessionOutputs.Artifact("art-a", "Wrong home artifact")))),
                hostB.id to mapOf("s-work" to SessionOutputs(artifacts = listOf(SessionOutputs.Artifact("art-b", "Worker artifact")))),
            )

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val stateA by hostA.state.collectAsState()
                val stateB by hostB.state.collectAsState()
                OverviewDecisionStage(
                    app = app,
                    item = deliveryItem(hostA, stateA, targetHostId = hostB.id),
                    currentIndex = 0,
                    totalCount = 1,
                    embeddedInSplit = false,
                    allHostStates = mapOf(hostA.id to stateA, hostB.id to stateB),
                    outputsByHost = outputs,
                    answersByHost = emptyMap(),
                    requestSnapshot = RequestStore.Snapshot(),
                    nowMs = 2_000L,
                    onBack = {},
                    onStep = {},
                    onNavigate = { routes.add(it) },
                    onShowToast = { _, _, _ -> },
                    thread = null,
                    onSelectMessage = {},
                    tracker = InboxDetailReadTracker(),
                )
            }) {
                settle { hasText("Open session") }
                assertTrue(hasText("Artifact · Worker artifact"))
                assertFalse(hasText("Artifact · Wrong home artifact"))
                assertTrue(hasText("Recent thread"))

                val openButton = clickableAncestor(findTextNode("Open session").first)
                assertTrue(openButton.config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                assertEquals(listOf(AppRoute.Session(SessionRef(hostB.id, "s-work"))), routes)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun deliveryStageToUnpairedTargetToastsAndHidesContextChips() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val hostA = app.state.value.hosts.single()
            val routes = mutableListOf<AppRoute>()

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val stateA by hostA.state.collectAsState()
                OverviewDecisionStage(
                    app = app,
                    item = deliveryItem(hostA, stateA, targetHostId = "unpaired-worker"),
                    currentIndex = 0,
                    totalCount = 1,
                    embeddedInSplit = false,
                    allHostStates = mapOf(hostA.id to stateA),
                    outputsByHost = emptyMap(),
                    answersByHost = emptyMap(),
                    requestSnapshot = RequestStore.Snapshot(),
                    nowMs = 2_000L,
                    onBack = {},
                    onStep = {},
                    onNavigate = { routes.add(it) },
                    onShowToast = { _, _, _ -> },
                    thread = null,
                    onSelectMessage = {},
                    tracker = InboxDetailReadTracker(),
                )
            }) {
                settle { hasText("Open session") }
                assertFalse(hasText("Recent thread"))
                assertFalse(textNodes().values.any { it.layoutInput.text.text.startsWith("Changes diff") })

                val openButton = clickableAncestor(findTextNode("Open session").first)
                assertTrue(openButton.config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                assertTrue(routes.isEmpty())
                assertEquals(
                    "Target computer is not paired on this device.",
                    app.state.value.toast?.message,
                )
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
