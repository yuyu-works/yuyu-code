package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotDeliveryAction
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionWorktree
import com.anzhiyu.yuyucode.kit.model.TaskKeptWorktree
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** A discard shows what it loses before anything goes, and goes straight through when that is nothing. */
class WorktreeQuestionsTest {

    private fun host(seed: Byte, channel: FixtureChannel) = HostModel(
        knownHost = KnownHost(name = "Studio-$seed", publicKey = ByteArray(32) { seed }),
        channel = channel,
        deviceCache = null,
        dispatcher = Dispatchers.Unconfined,
    )

    private fun work(host: HostModel, targetHostId: String? = null) = DeliveryWork(
        host = host,
        requestId = "r1",
        sessionId = "s1",
        branch = "kettu/x",
        summary = "Fix login",
        targetHostId = targetHostId,
    )

    private val request = """{"id":"r1","botId":"b1","title":"Fix","status":"done"}"""
    private val clean =
        """{"exists":true,"branchExists":true,"head":"a1","uncommitted":0,"unpushed":0,"merged":true,"checkout":"a1"}"""
    private val dirty =
        """{"exists":true,"branchExists":true,"head":"a1","uncommitted":2,"unpushed":0,"merged":false,"checkout":"a1"}"""

    /** What an older computer answers for the same work: nothing that names what would be lost. */
    private val older =
        """{"exists":true,"branchExists":true,"head":"a1","uncommitted":2,"unpushed":0,"merged":false,"others":[]}"""

    private fun FixtureChannel.discards(): List<JsonObject> =
        recorded.filter { it.method == "bots.deliveryAction" }.map { it.params }

    private val task = """
        {"id":"t1","projectPath":"/p","title":"Ship","workflowId":"w1","workflowName":"Flow","status":"done",
         "createdAt":1,"updatedAt":2,"text":"","pace":"balanced","workflow":{"name":"Flow","steps":[]},"workflowHash":"h"}
    """

    @Test
    fun `task worktree receipts keep failures without restoring a removed task`() = runBlocking {
        val view = YuyuJson.decodeFromString<TaskView>(task)
        val tree = TaskKeptWorktree("lane", "/work", "feature")
        val channel = FixtureChannel().respondJson("tasks.inspectWorktree", clean)
        val host = host(0x57, channel)
        val questions = WorktreeQuestions { null }
        try {
            for (outcome in listOf("older host", "event first", "removed")) {
                channel.emitEvent("task.changed", YuyuJson.parseToJsonElement("""{"type":"task.changed","task":$task}"""))
                assertTrue("t1" in host.tasksById())
                channel.handle("tasks.removeWorktree") {
                    val id = if (outcome == "event first") "t1" else "other"
                    channel.emitEvent("task.removed", YuyuJson.parseToJsonElement("""{"type":"task.removed","taskId":"$id"}"""))
                    val flag = if (outcome == "removed") """"taskRemoved":true,""" else ""
                    YuyuJson.parseToJsonElement(
                        """{$flag"task":$task,"kept":[{"repo":"/p","path":"/work","why":"failed","message":"busy"}]}""",
                    )
                }
                val updates = mutableListOf<TaskView?>()
                questions.askAboutTask(host, view, tree, updated = { updates.add(it) }, done = {})
                val removal = questions.open.value!!.removal
                removal.read()
                removal.answer(removal.state.value.inspected!!)
                assertTrue(removal.state.value.removed!!.kept.single().contains("busy"))
                assertEquals(if (outcome == "older host") "t1" else null, updates.single()?.id)
                assertEquals(outcome == "older host", "t1" in host.tasksById())
                assertTrue(channel.recorded.none { it.method == "terminals.kill" })
            }
        } finally {
            host.stop()
        }
    }

    @Test
    fun `task terminals end only after the entire worktree was removed`() = runBlocking {
        val view = YuyuJson.decodeFromString<TaskView>(task)
        val tree = TaskKeptWorktree("lane", "/work", "feature")
        val channel = FixtureChannel()
            .respondJson("tasks.inspectWorktree", clean)
            .respondJson("terminals.list", """[{"id":"term","projectPath":"/work","shell":"sh"}]""")
            .respondOk("terminals.kill")
        val host = host(0x56, channel)
        try {
            host.handleChannelMessage(ChannelMessage.Terminal(true))
            val questions = WorktreeQuestions { null }
            suspend fun answer() {
                questions.askAboutTask(host, view, tree, updated = {}, done = {})
                val removal = questions.open.value!!.removal
                removal.read()
                removal.answer(removal.state.value.inspected!!)
            }
            channel.fail("tasks.removeWorktree", "conflict")
            answer()
            assertNotNull(questions.open.value!!.removal.state.value.failure)
            assertTrue(channel.recorded.none { it.method == "terminals.kill" })

            channel.respondJson("tasks.removeWorktree", """{"task":$task,"kept":[{"repo":"/p","path":"/work","why":"failed"}]}""")
            answer()
            assertEquals(1, questions.open.value!!.removal.state.value.removed?.kept?.size)
            assertTrue(channel.recorded.none { it.method == "terminals.kill" })

            channel.clearRecorded()
            channel.respondJson("tasks.removeWorktree", """{"task":$task}""")
            answer()
            assertEquals(
                listOf("tasks.removeWorktree", "terminals.kill"),
                channel.recorded.map { it.method }.filter { it == "tasks.removeWorktree" || it == "terminals.kill" },
            )
        } finally {
            host.stop()
        }
    }

    @Test
    fun `a discard that loses work asks first and sends back what was shown`() = runBlocking {
        val channel = FixtureChannel().respondJson("worktrees.inspect", dirty).respondJson("bots.deliveryAction", request)
        val host = host(0x51, channel)
        try {
            val questions = WorktreeQuestions { null }
            var done = 0
            assertNull(questions.answerDelivery(work(host), BotDeliveryAction.DISCARD) { done++ }.getOrThrow())
            assertTrue(channel.discards().isEmpty())
            val question = questions.open.value!!
            assertTrue(question.dropsBranch)
            val shown = question.removal.state.value.inspected!!
            assertEquals(2, shown.uncommitted)

            question.removal.answer(shown)
            assertNotNull(question.removal.state.value.removed)
            assertEquals(shown.expectedJson(), channel.discards().single()["expected"])
            question.done(null)
            assertEquals(1, done)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `a worktree that changed is shown again and kept`() = runBlocking {
        val channel = FixtureChannel()
            .respondJson("worktrees.inspect", dirty)
            .handle("bots.deliveryAction") { throw HostRpcException("conflict", "changed") }
        val host = host(0x52, channel)
        try {
            val questions = WorktreeQuestions { null }
            questions.answerDelivery(work(host), BotDeliveryAction.DISCARD)
            val removal = questions.open.value!!.removal
            channel.respond("worktrees.inspect", YuyuJson.parseToJsonElement(dirty.replace("\"uncommitted\":2", "\"uncommitted\":3")))
            removal.answer(removal.state.value.inspected!!)
            assertTrue(removal.state.value.changed)
            assertEquals(3, removal.state.value.inspected?.uncommitted)
            assertEquals(1, channel.discards().size)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `nothing to lose, an older computer and one that is not paired go straight through`() = runBlocking {
        for (answer in listOf(clean, older)) {
            val channel = FixtureChannel().respondJson("worktrees.inspect", answer).respondJson("bots.deliveryAction", request)
            val host = host(0x53, channel)
            try {
                val questions = WorktreeQuestions { null }
                assertNotNull(questions.answerDelivery(work(host), BotDeliveryAction.DISCARD).getOrThrow())
                assertNull(questions.open.value)
                assertFalse("expected" in channel.discards().single())
            } finally {
                host.stop()
            }
        }
        val channel = FixtureChannel().respondJson("worktrees.inspect", dirty).respondJson("bots.deliveryAction", request)
        val host = host(0x54, channel)
        try {
            val questions = WorktreeQuestions { null }
            assertNotNull(questions.answerDelivery(work(host, targetHostId = "elsewhere"), BotDeliveryAction.DISCARD).getOrThrow())
            assertEquals(1, channel.discards().size)
        } finally {
            host.stop()
        }
    }

    @Test
    fun `discarding a delivery with loose commits asks and proceeds while session removal blocks`() = runBlocking {
        val withLoose =
            """
            {
              "exists": true,
              "branchExists": true,
              "head": "a1",
              "uncommitted": 0,
              "unpushed": 0,
              "merged": false,
              "checkout": "d2",
              "unsavedHead": true,
              "unsaved": {
                "branch": null,
                "count": 2,
                "commits": [
                  { "oid": "d2", "subject": "Second" },
                  { "oid": "d1", "subject": "First" }
                ]
              },
              "loose": { "count": 2, "head": "d2" },
              "others": []
            }
            """.trimIndent()
        val channel = FixtureChannel()
            .respondJson("worktrees.inspect", withLoose)
            .respondJson("bots.deliveryAction", request)
        val host = host(0x55, channel)
        try {
            val questions = WorktreeQuestions { null }
            assertNull(questions.answerDelivery(work(host), BotDeliveryAction.DISCARD).getOrThrow())
            val discardQuestion = questions.open.value!!
            assertTrue(discardQuestion.dropsBranch)
            val shownDiscard = discardQuestion.removal.state.value.inspected!!
            assertEquals(2, shownDiscard.commitsAfterRemoval(droppingBranch = true, blocksLoose = false).lost)

            discardQuestion.removal.answer(shownDiscard)
            assertNotNull(discardQuestion.removal.state.value.removed)
            assertEquals(1, channel.discards().size)

            val summary = SessionSummary(
                id = "s1",
                agentId = "claude-code",
                projectPath = "/src/app",
                status = SessionStatus.READY,
                worktree = SessionWorktree(
                    path = "/wt/app",
                    branch = "kettu/x",
                    base = "main",
                    baseOid = "base0",
                    state = "ready",
                ),
            )
            questions.askAboutSession(host, summary, "Fix login") {}
            val sessionQuestion = questions.open.value!!
            assertFalse(sessionQuestion.dropsBranch)
            sessionQuestion.removal.read()
            val shownSession = sessionQuestion.removal.state.value.inspected!!
            assertTrue(shownSession.hasLoose)
            assertEquals(0, shownSession.commitsAfterRemoval(droppingBranch = false, blocksLoose = true).lost)

            sessionQuestion.removal.answer(shownSession)
            assertNull(sessionQuestion.removal.state.value.removed)
            assertTrue(channel.recorded.none { it.method == "worktrees.remove" })
        } finally {
            host.stop()
        }
    }
}
