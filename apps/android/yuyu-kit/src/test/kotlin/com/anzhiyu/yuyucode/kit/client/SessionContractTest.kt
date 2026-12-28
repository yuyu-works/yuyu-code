package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.HostRequestEntry
import com.anzhiyu.yuyucode.kit.model.LastTurn
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.NewWorktree
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.ProviderProtocol
import com.anzhiyu.yuyucode.kit.model.QueuedComments
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * What the app sends and decodes for an ordinary session, against the samples the host's own test
 * (`src/agent-host/integration/mobile-contract.test.ts`) checks and the iOS tests read too.
 */
class SessionContractTest {
    private val samples = YuyuJson.parseToJsonElement(
        checkNotNull(javaClass.getResource("/session-contract.json")).readText(),
    ).jsonObject

    private fun sample(method: String, part: String = "result"): JsonElement =
        samples.getValue(method).jsonObject.getValue(part)

    @Test
    fun applicationPathIsOptional() {
        val json = sample("sessions.open", "computerAppEntry").jsonObject
        val entry = checkNotNull(HostRequestEntry.fromJson("computer_app", json))
        assertEquals("C:\\Program Files\\Editor\\editor.exe", entry.appPath)
        val legacy = checkNotNull(HostRequestEntry.fromJson("computer_app", JsonObject(json - "appPath")))
        assertNull(legacy.appPath)
        assertEquals(entry.subject, legacy.subject)
    }

    /** Sent by the host and missing from the app's types. Take one out once a type has it. */
    private val summaryGaps =
        setOf("routine", "effort", "phase", "modelWait", "userTurnAt")
    private val snapshotGaps = setOf("epoch")
    private val viewGaps = setOf("acpSessionId", "role", "modelWait")
    private val lastTurnGaps = setOf("workedMs")

    /** The keys of [json] that the type of [value] has no property for. */
    private fun unread(json: JsonElement, value: Any): Set<String> =
        json.jsonObject.keys - value.javaClass.declaredFields.map { it.name }.toSet()

    /** Makes a request answered with its sample, a newer host's or an older one's, and checks its params. */
    private suspend fun <T> ask(method: String, older: Boolean, request: suspend HostClient.() -> T): T {
        val channel = FixtureChannel().respond(method, sample(method, if (older) "olderResult" else "result"))
        val answer = HostClient(channel).request()
        assertEquals(listOf(method), channel.recorded.map { it.method })
        assertEquals(sample(method, "params"), channel.lastRequest?.params)
        return answer
    }

    /** Runs a check against a newer host's answers and an older one's. */
    private fun eachHost(check: suspend (older: Boolean) -> Unit) = runTest {
        check(false)
        check(true)
    }

    private fun tool(entry: JsonObject): ToolEntry = (ThreadEntry.fromJson(entry) as ThreadEntry.Tool).entry

    @Test
    fun `lists sessions`() = runTest {
        val delta = ask("sessions.list", older = false) { sessionsDelta(since = 4, projectPath = "/work/app") }
        val sent = sample("sessions.list").jsonObject
        assertEquals(emptySet<String>(), unread(sent, delta))
        assertEquals(9L, delta.revision)
        assertTrue(delta.full)
        val summary = delta.changed.single()
        val sentSummary = sent.getValue("changed").jsonArray.single()
        assertEquals(summaryGaps, unread(sentSummary, summary))
        assertEquals("Run the login tests", summary.title)
        assertEquals(SessionStatus.READY, summary.status)
        assertEquals("acp-1", summary.acpSessionId)
        assertEquals(2000.0, summary.updatedAt)
        assertEquals(emptyList<Any>(), summary.prs)
        assertEquals(5500.0, summary.cache?.lastRequestAt)
        val lastTurn = checkNotNull(summary.lastTurn)
        assertEquals(lastTurnGaps, unread(sentSummary.jsonObject.getValue("lastTurn"), lastTurn))
        assertEquals(LastTurn.Reason.CANCELLED, lastTurn.reason)
        assertEquals(6000.0, lastTurn.endedAt)
    }

    @Test
    fun `lists the sessions of an older host`() = runTest {
        val delta = ask("sessions.list", older = true) { sessionsDelta(since = 4, projectPath = "/work/app") }
        assertEquals(0L, delta.revision)
        assertTrue(delta.full)
        assertEquals(emptyList<String>(), delta.removed)
        val summary = delta.changed.single()
        assertEquals("session-1", summary.id)
        assertEquals(SessionStatus.READY, summary.status)
        assertNull(summary.prs)
        assertNull(summary.lastTurn)
        assertNull(summary.turnStartedAt)
        assertNull(summary.cache)
        assertNull(summary.bot)
    }

    /** iOS takes the key's presence for support; here a host whose sessions are all idle reads as without it. */
    @Test
    fun `known gap - run state is not seen while every session is idle`() = runTest {
        val idle = sample("sessions.list").jsonObject.getValue("changed")
        val channel = FixtureChannel().respond("sessions.list", idle)
        assertFalse(HostClient(channel).sessionsAndRunState().runState)
    }

    @Test
    fun `creates a session`() = eachHost { older ->
        val summary = ask("sessions.create", older) {
            createSession(
                agentId = "fake-agent",
                projectPath = "/work/app",
                options = mapOf("model" to ConfigValue.Text("balanced"), "fast" to ConfigValue.Bool(true)),
                prompt = listOf(UserContent.Text("Fix the login test")),
                preparedId = "prepared-1",
                parentId = "session-1",
                worktree = NewWorktree(base = "main", branch = "fix/login"),
                role = "reviewer",
                provider = SessionProviderArg.Provider(
                    SessionProviderView("provider-1", "model-1", ProviderProtocol.RESPONSES),
                ),
            )
        }
        assertEquals(summaryGaps, unread(sample("sessions.create"), summary))
        assertEquals("session-2", summary.id)
        assertEquals("balanced", summary.model)
        assertEquals(0, summary.permissionCount)
        assertNull(summary.lastTurn)
    }

    @Test
    fun `sends a message and stops`() = eachHost { older ->
        val queued = ask("sessions.queue", older) {
            queue("session-1", listOf(UserContent.Text("Fix the login test")), QueuedComments(2, "Rename this"))
        }
        assertEquals("queued-1", queued)
        ask("sessions.cancel", older) { cancel("session-1") }
    }

    @Test
    fun `opens a session`() = eachHost { older ->
        val snapshot = ask("sessions.open", older) { open("session-1") }
        val sent = sample("sessions.open").jsonObject
        assertEquals(snapshotGaps, unread(sent, snapshot))
        assertEquals(8, snapshot.seq)
        assertNull(snapshot.older)
        val view = ModelJson.decodeFromJsonElement<SessionView>(snapshot.session)
        assertEquals(viewGaps, unread(sent.getValue("session"), view))
        assertEquals(SessionStatus.AWAITING_PERMISSION, view.status)
        assertEquals(3000.0, view.turnStartedAt)
        assertFalse(view.queuePaused)
        assertNull(view.provider)
        assertEquals(older, view.sideChat == null)
        if (older) return@eachHost
        assertEquals("mode", view.config.single().id)
        assertEquals("basic-turn", view.commands.single().name)
        assertEquals("queued-1", view.queue.single().id)
        assertEquals(listOf(UserContent.Text("/permission")), view.queue.single().content)
        assertEquals(3, snapshot.entries.size)
    }

    @Test
    fun `reads history`() = eachHost { older ->
        val page = ask("sessions.page", older) { page("session-1", before = 3, from = 1) }
        val sent = sample("sessions.page").jsonObject
        val entries = sent.getValue("entries").jsonArray
        assertEquals(emptySet<String>(), unread(sent, page))
        assertNull(page.older)
        val user = (ThreadEntry.fromJson(page.entries.first()) as ThreadEntry.User).entry
        assertEquals(listOf(UserContent.Text("/permission")), user.content)
        assertEquals(5000.0, user.at)
        assertEquals(if (older) null else "Phone", user.device?.name)
        if (!older) {
            val agent = (ThreadEntry.fromJson(page.entries[1]) as ThreadEntry.Agent).entry
            assertEquals(setOf("kind"), unread(entries[1], agent))
            assertTrue(agent.markdown.startsWith("I need to run"))
            assertFalse(agent.streaming)
        }
        val tool = tool(page.entries.last())
        assertEquals(setOf("kind"), unread(entries.last(), tool))
        assertEquals(ToolEntry.Status.COMPLETED, tool.status)
        assertEquals(1, tool.content.size)
        assertNull(tool.permission)
        assertNotNull(tool.permissionResult)
    }

    @Test
    fun `reads an approval and answers it`() = eachHost { older ->
        val requests = ask("sessions.requests", older) { requests("session-1") }
        val sent = sample("sessions.requests").jsonObject
        assertEquals(emptySet<String>(), unread(sent, requests))
        assertEquals(if (older) null else mapOf("tool-1" to 4000.0), requests.askedAt)
        assertEquals(if (older) null else 0, requests.suggestions?.size)
        val tool = tool(requests.entries.single())
        assertEquals(ToolEntry.Kind.EXECUTE, tool.toolKind)
        assertEquals("pnpm test --filter login", tool.rawInput)
        assertEquals("Runs the login tests", tool.description)
        val permission = checkNotNull(tool.permission)
        val sentPermission = sent.getValue("entries").jsonArray.single().jsonObject.getValue("permission")
        assertEquals(emptySet<String>(), unread(sentPermission, permission))
        assertEquals(if (older) null else false, permission.risky)
        assertEquals(
            listOf(
                PermissionKind.ALLOW_ONCE,
                PermissionKind.ALLOW_ALWAYS,
                PermissionKind.REJECT_ONCE,
                PermissionKind.REJECT_ALWAYS,
            ),
            permission.options.map { it.kind },
        )
        ask("permissions.respond", older) {
            respondToPermission("session-1", permission.requestId, permission.options[0].id, "Only the login tests")
        }
    }
}
