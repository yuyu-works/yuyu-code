package com.anzhiyu.yuyucode.android.ui.tasks

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.workflow.StepSessionTarget
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class TaskStepNoteTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    private fun runningTaskJson(stepHostId: String?): String {
        val hostField = stepHostId?.let { ",\"hostId\":\"$it\"" }.orEmpty()
        return """{"id":"t-1","projectPath":"/work","title":"Ship it","workflowId":"wf",
        "workflowName":"Flow","status":"running","needsYou":false,"createdAt":1,"updatedAt":1,
        "from":{"sessionId":"sess-origin"},
        "steps":[{"id":"build","name":"Build","state":"running","rounds":1,"sessionId":"sess-step"$hostField}],
        "text":"Ship it","workflowHash":"h","workflow":{"name":"Flow","steps":[{"id":"build","name":"Build"}]},
        "rounds":[],"needs":[]}"""
    }

    private fun host(name: String, keyByte: Byte, channel: FixtureChannel, drafts: DraftStore? = null) = HostModel(
        knownHost = KnownHost(name = name, publicKey = ByteArray(32) { keyByte }),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
        drafts = drafts,
    )

    @Test
    fun `timeout while looking up active step surfaces ordinary error without unsure words`(@TempDir tempDir: File) = runTest {
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        val taskChannel = FixtureChannel().fail("tasks.get", "timeout", "Request timed out")
        val workerChannel = FixtureChannel()
        val taskHost = host("MacBook", 0x11, taskChannel, drafts)
        val workerHost = host("LinuxWorker", 0x22, workerChannel)
        try {
            val note = taskHost.workflowNote("t-1")
            note.write("Check the release build")
            val target = StepSessionTarget(sessionId = "sess-step", hostId = workerHost.id)
            var unsureError: String? = null
            var stepOver = false

            val thrown = runCatching {
                sendTaskScreenNote(
                    note = note,
                    taskId = "t-1",
                    host = taskHost,
                    target = target,
                    hostById = { id -> mapOf(taskHost.id to taskHost, workerHost.id to workerHost)[id] },
                    onSentToExpected = {},
                    onStepOver = { stepOver = true },
                    onUnsureError = { unsureError = it },
                )
            }.exceptionOrNull()

            assertTrue(thrown is HostRpcException)
            assertEquals("timeout", (thrown as HostRpcException).code)
            assertEquals("Request timed out", thrown.message)
            assertNull(unsureError)
            assertEquals(false, stepOver)
            assertEquals("Check the release build", note.state.value.text)
            assertNull(note.state.value.unsure)
            assertTrue(workerChannel.recorded.none { it.method == "sessions.queue" })
        } finally {
            taskHost.stop()
            workerHost.stop()
            drafts.flushNow()
            drafts.stopWriting()
        }
    }

    @Test
    fun `timeout after sending note still reports unsure words for target host`(@TempDir tempDir: File) = runTest {
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        val workerChannel = FixtureChannel().fail("sessions.queue", "timeout", "Request timed out")
        val workerHost = host("LinuxWorker", 0x22, workerChannel)
        val taskChannel = FixtureChannel().respondJson("tasks.get", runningTaskJson(stepHostId = workerHost.id))
        val taskHost = host("MacBook", 0x11, taskChannel, drafts)
        try {
            val note = taskHost.workflowNote("t-1")
            note.write("Check the release build")
            val target = StepSessionTarget(sessionId = "sess-step", hostId = workerHost.id)
            var unsureError: String? = null

            val thrown = runCatching {
                sendTaskScreenNote(
                    note = note,
                    taskId = "t-1",
                    host = taskHost,
                    target = target,
                    hostById = { id -> mapOf(taskHost.id to taskHost, workerHost.id to workerHost)[id] },
                    onSentToExpected = {},
                    onStepOver = {},
                    onUnsureError = { unsureError = it },
                )
            }.exceptionOrNull()

            assertNull(thrown)
            assertEquals(workerHost.unsureWords, unsureError)
            assertEquals("Check the release build", note.state.value.text)
            assertNotNull(note.state.value.unsure)
            assertEquals(workerHost.id, note.state.value.unsure?.hostId)
            assertEquals(1, workerChannel.recorded.count { it.method == "sessions.queue" })
        } finally {
            taskHost.stop()
            workerHost.stop()
            drafts.flushNow()
            drafts.stopWriting()
        }
    }
}
