package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.WorkflowNote
import com.anzhiyu.yuyucode.kit.client.queue
import com.anzhiyu.yuyucode.kit.core.ChannelMessage
import com.anzhiyu.yuyucode.kit.core.ConnectionState
import com.anzhiyu.yuyucode.kit.model.OverviewBucket
import com.anzhiyu.yuyucode.kit.model.OverviewKind
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.UserContent
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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
class OverviewDetailNoteReceiptTest {

    @Test
    fun overviewDetailReconcilesRemoteStepReceiptWhileTaskHostIsOffline() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = false)
            val taskHost = app.state.value.hosts[0]
            val workerHost = app.state.value.hosts[1]
            val taskChannel = taskHost.channel as FixtureChannel
            val workerChannel = workerHost.channel as FixtureChannel

            workerChannel.fail("sessions.queue", "timeout", "Request timed out")
            val note = taskHost.workflowNote("task-1")
            note.write("Check the build output")
            runBlocking {
                runCatching {
                    note.send(
                        clientFor = { id -> if (id == workerHost.id) workerHost.client else taskHost.client },
                        find = { WorkflowNote.Target(scope = "sess-step", hostId = workerHost.id) },
                    ) { client, text, requestId ->
                        client.queue("sess-step", listOf(UserContent.Text(text)), requestId = requestId)
                    }
                }
            }
            assertNotNull(note.state.value.unsure)
            assertEquals(workerHost.id, note.state.value.unsure?.hostId)

            workerChannel.clearRecorded()
            taskChannel.clearRecorded()
            workerChannel.respondJson("sessions.checkSend", """{"sent":true}""")
            taskHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
            workerHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))

            val summary = TaskSummary(
                id = "task-1",
                projectPath = "/work",
                title = "Release flow",
                workflowId = "wf-1",
                workflowName = "Ship",
                status = TaskStatus.RUNNING,
                running = true,
                updatedAt = 100.0,
            )

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val taskState by taskHost.state.collectAsState()
                OverviewDetailPage(
                    app = app,
                    item = OverviewWorkItem(
                        id = "${taskHost.id}/task/${summary.id}",
                        host = taskHost,
                        state = taskState,
                        projectPath = summary.projectPath,
                        kind = OverviewKind.WORKFLOW,
                        bucket = OverviewBucket.RUNNING,
                        title = summary.title,
                        activity = "Running",
                        updatedAt = summary.updatedAt,
                        task = summary,
                    ),
                    requestedStep = null,
                    busy = false,
                    onSelectStep = {},
                    onNavigate = {},
                    onBack = {},
                    onApply = {},
                )
            }) {
                settle { note.state.value.unsure == null }
                assertNull(note.state.value.unsure)
                assertEquals("", note.state.value.text)
                assertTrue(workerChannel.recorded.any { it.method == "sessions.checkSend" })
                assertTrue(taskChannel.recorded.none { it.method == "tasks.get" })
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
