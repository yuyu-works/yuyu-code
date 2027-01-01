package com.anzhiyu.yuyucode.android.ui.newsession

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.Workflow
import com.anzhiyu.yuyucode.kit.model.WorkflowApproval
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NewSessionWorkflowsOfflineTest {

    private fun entry(id: String, name: String) = WorkflowEntry(
        id = id,
        name = name,
        workflow = Workflow(name = name),
        approval = WorkflowApproval.OFFICIAL,
    )

    @Test
    fun offlineShowsOfflineTextLoadsOnReconnectKeepsLoadedListAndDisablesRetryWhileOffline() {
        val deploy = entry("wf-deploy", "Deploy")
        val channel = FixtureChannel().handle("workflows.list") {
            YuyuJson.encodeToJsonElement(listOf(deploy))
        }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 0x41 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val hostUi = HostUiState(id = host.id, name = "Studio")
        var online by mutableStateOf(false)
        var onlineEpoch by mutableLongStateOf(1L)
        var reloadToken by mutableIntStateOf(0)
        var workflows by mutableStateOf<NewSessionWorkflows?>(null)
        var selectedWorkflowId by mutableStateOf<String?>(null)
        var retries = 0

        try {
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val pins = remember { mutableStateMapOf<String, StepPick>() }
                SyncNewSessionWorkflowsEffect(
                    composeKind = ComposeKind.Workflow,
                    selectedHost = host,
                    isOnline = online,
                    onlineEpoch = onlineEpoch,
                    reloadToken = reloadToken,
                    currentComposeKind = { ComposeKind.Workflow },
                    currentSelectedHostId = { host.id },
                    currentWorkflows = { workflows },
                    currentSelectedWorkflowId = { selectedWorkflowId },
                    onWorkflows = { workflows = it },
                    onSelectedWorkflowId = { selectedWorkflowId = it },
                )
                WorkflowTaskConfigSection(
                    host = host,
                    hostUi = hostUi,
                    isOnline = online,
                    workflows = workflows.forHost(host.id),
                    selectedWorkflowId = selectedWorkflowId,
                    onSelectWorkflow = { selectedWorkflowId = it },
                    onRetryWorkflows = {
                        if (online) {
                            retries++
                            reloadToken++
                        }
                    },
                    agents = emptyList(),
                    pinsExpanded = false,
                    onTogglePins = {},
                    stepPins = pins,
                    onNavigateMarketplace = {},
                )
            }) {
                // 1. Offline with nothing loaded yet shows offline message, no loading spinner or button.
                assertTrue(hasText("Studio is offline"))
                assertFalse(hasText("Loading workflows…"))
                assertFalse(hasText("Try again"))
                assertFalse(hasText("Browse Marketplace"))
                assertEquals(0, channel.recorded.count { it.method == "workflows.list" })

                // 2. Coming online triggers automatic workflow load and displays the fetched list.
                onlineEpoch = 2L
                online = true
                settle { hasText("Deploy") }
                assertFalse(hasText("Studio is offline"))
                assertEquals(1, channel.recorded.count { it.method == "workflows.list" })
                assertEquals("wf-deploy", selectedWorkflowId)

                // 3. Disconnecting after workflows were loaded keeps the previously loaded list visible.
                online = false
                settle()
                assertTrue(hasText("Deploy"))
                assertFalse(hasText("Studio is offline"))

                // 4. Error card disables Try again while offline and re-enables it once online.
                channel.fail("workflows.list", "timeout", "Timed out")
                workflows = NewSessionWorkflows(hostId = host.id, entries = null, problem = "Timed out")
                settle { hasText("Couldn't read the workflows") }
                assertTrue(hasText("Timed out"))
                val offlineRetry = clickableAncestor(findTextNode("Try again").first)
                assertNotNull(offlineRetry.config.getOrNull(SemanticsProperties.Disabled))
                assertEquals(0, retries)

                onlineEpoch = 3L
                online = true
                settle {
                    hasText("Try again") &&
                        clickableAncestor(findTextNode("Try again").first).config.getOrNull(SemanticsProperties.Disabled) == null
                }
                val onlineRetry = clickableAncestor(findTextNode("Try again").first)
                assertNull(onlineRetry.config.getOrNull(SemanticsProperties.Disabled))
                channel.handle("workflows.list") {
                    YuyuJson.encodeToJsonElement(listOf(deploy))
                }
                assertTrue(onlineRetry.config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("Deploy") }
                assertEquals(1, retries)
            }
        } finally {
            host.stop()
        }
    }
}
