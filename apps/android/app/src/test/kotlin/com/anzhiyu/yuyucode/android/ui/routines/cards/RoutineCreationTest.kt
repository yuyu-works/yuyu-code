package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.remote.TransportException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineCreationTest {
    private val drafts = RoutineTextDrafts()
    private val channel = FixtureChannel()
    private val client = HostClient(channel)
    private val mac = HostUiState("mac", "Mac")
    private val draft = RoutineDraft(name = "Triage", prompt = "Sort the inbox", agentId = "codex")

    private fun made(id: String, prompt: String = draft.prompt) =
        Routine(id, draft.name, prompt, draft.agentId, trigger = RoutineTrigger(schedule = Schedule.STANDARD))

    private fun TestScope.send(what: RoutineDraft = draft, known: Set<String>? = setOf("old"), last: RoutineCreation? = null) =
        RoutineCreation.start(backgroundScope, drafts, client, what, mac, known, last)

    private val creates get() = channel.recorded.count { it.method == "routines.create" }

    @Test
    fun `a refused routine waits for the next page and a made one does not`() = runTest {
        val answer = CompletableDeferred<Unit>()
        channel.handle("routines.create") { answer.await(); YuyuJson.encodeToJsonElement(made("new")) }
        val sent = send()
        // No page is waiting for it here, as after going back.
        assertSame(sent, drafts.creation)
        answer.complete(Unit)
        assertEquals("new", sent.await().getOrThrow().id)
        assertNull(drafts.creation)

        channel.fail("routines.create", "invalid_params", "No such project")
        val refused = send()
        assertEquals("No such project", refused.await().exceptionOrNull()?.message)
        assertSame(refused, drafts.creation)
        assertEquals(draft, drafts.creation?.draft)
        drafts.settle(refused)
        assertNull(drafts.creation)
    }

    @Test
    fun `the same routine sent again after a lost answer is not made twice`() = runTest {
        channel.handle("routines.create") { throw TransportException(TransportException.Reason.CLOSED) }
        val lost = send()
        assertTrue(lost.await().isFailure)
        val list = RoutineList(routines = listOf(made("old"), made("new")))
        channel.respond("routines.list", YuyuJson.encodeToJsonElement(list))
        assertEquals("new", send(known = null, last = lost).await().getOrThrow().id)
        assertEquals(1, creates)

        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("other", "Something else")))
        val edited = send(draft.copy(prompt = "Something else"), last = lost)
        assertEquals("other", edited.await().getOrThrow().id)
        assertEquals(2, creates)
    }

    @Test
    fun `the same routine sent again after the connection dropped is not made twice`() = runTest {
        channel.fail("routines.create", "host_restarted")
        val lost = send()
        assertTrue(lost.await().isFailure)
        val list = RoutineList(routines = listOf(made("old"), made("new")))
        channel.respond("routines.list", YuyuJson.encodeToJsonElement(list))
        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("twin")))
        assertEquals("new", send(known = null, last = lost).await().getOrThrow().id)
        assertEquals(1, creates)
    }
}
