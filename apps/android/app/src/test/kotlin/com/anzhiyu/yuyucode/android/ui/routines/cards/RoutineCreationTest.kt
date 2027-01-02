package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.remote.TransportException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineCreationTest {
    private val drafts = RoutineTextDrafts()
    private val channel = FixtureChannel()
    private val client = HostClient(channel)
    private val mac = HostUiState("mac", "Mac")
    private val linux = HostUiState("linux", "Linux")
    private val draft = RoutineDraft(name = "Triage", prompt = "Sort the inbox", agentId = "codex")

    private fun made(id: String, prompt: String = draft.prompt) =
        Routine(id, draft.name, prompt, draft.agentId, trigger = RoutineTrigger(schedule = Schedule.STANDARD))

    private fun TestScope.send(
        what: RoutineDraft = draft,
        known: Set<String>? = setOf("old"),
        last: RoutineCreation? = null,
        host: HostUiState = mac,
    ) = RoutineCreation.start(backgroundScope, drafts, client, what, host, known, last)

    private val createRequests get() = channel.recorded.filter { it.method == "routines.create" }
    private val creates get() = createRequests.size
    private val createRequestIds get() = createRequests.map { it.params.str("requestId") }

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

    @Test
    fun `retrying the same routine after a lost answer reuses requestId when known list is null or unchanged`() = runTest {
        channel.fail("routines.create", "host_restarted")
        val lostWithoutList = send(known = null)
        assertTrue(lostWithoutList.await().isFailure)
        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("created-1")))
        val retriedWithoutList = send(known = null, last = lostWithoutList)
        assertEquals("created-1", retriedWithoutList.await().getOrThrow().id)
        assertEquals(2, creates)
        val firstId = createRequestIds[0]
        assertNotNull(firstId)
        assertTrue(firstId!!.isNotBlank())
        assertEquals(firstId, createRequestIds[1])

        // Creating the same routine again after a retry succeeded uses a fresh requestId.
        val afterRetrySuccess = send(known = null, last = retriedWithoutList)
        assertEquals("created-1", afterRetrySuccess.await().getOrThrow().id)
        val thirdId = createRequestIds[2]
        assertNotNull(thirdId)
        assertNotEquals(firstId, thirdId)

        // When the routine list was read but does not show a new matching routine, the retry still reuses requestId.
        channel.clearRecorded()
        channel.fail("routines.create", "timeout")
        val lostWithUnchangedList = send(known = setOf("old"))
        assertTrue(lostWithUnchangedList.await().isFailure)
        channel.respond("routines.list", YuyuJson.encodeToJsonElement(RoutineList(routines = listOf(made("old")))))
        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("created-2")))
        val retriedWithUnchangedList = send(known = setOf("old"), last = lostWithUnchangedList)
        assertEquals("created-2", retriedWithUnchangedList.await().getOrThrow().id)
        assertEquals(2, creates)
        assertNotNull(createRequestIds[0])
        assertEquals(createRequestIds[0], createRequestIds[1])
    }

    @Test
    fun `changing draft or host or retrying after refusal uses a new requestId`() = runTest {
        channel.fail("routines.create", "host_restarted")
        val lost = send(known = null)
        assertTrue(lost.await().isFailure)
        val lostId = createRequestIds.last()
        assertNotNull(lostId)

        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("ok")))
        assertEquals("ok", send(draft.copy(prompt = draft.prompt + "!"), known = null, last = lost).await().getOrThrow().id)
        val editedId = createRequestIds.last()
        assertNotNull(editedId)
        assertNotEquals(lostId, editedId)

        assertEquals("ok", send(draft, known = null, last = lost, host = linux).await().getOrThrow().id)
        val otherHostId = createRequestIds.last()
        assertNotNull(otherHostId)
        assertNotEquals(lostId, otherHostId)
        assertNotEquals(editedId, otherHostId)

        channel.fail("routines.create", "invalid_params", "No such project")
        val refused = send(draft, known = null)
        assertTrue(refused.await().isFailure)
        val refusedId = createRequestIds.last()
        assertNotNull(refusedId)

        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("after-refusal")))
        val afterRefusal = send(draft, known = null, last = refused)
        assertEquals("after-refusal", afterRefusal.await().getOrThrow().id)
        val afterRefusalId = createRequestIds.last()
        assertNotNull(afterRefusalId)
        assertNotEquals(refusedId, afterRefusalId)

        // Creating another identical routine after a successful creation uses a new requestId.
        val nextSame = send(draft, known = null, last = afterRefusal)
        assertEquals("after-refusal", nextSame.await().getOrThrow().id)
        val nextSameId = createRequestIds.last()
        assertNotNull(nextSameId)
        assertNotEquals(afterRefusalId, nextSameId)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `re-submitting or reopening the same copy while in flight or unanswered deduplicates`() = runTest {
        val gate = CompletableDeferred<Unit>()
        channel.handle("routines.create") { gate.await(); YuyuJson.encodeToJsonElement(made("copy-1")) }
        val first = send()
        runCurrent()
        // Re-submitting the same draft before the first call settles returns the active creation.
        val second = send(last = null)
        runCurrent()
        assertSame(first, second)
        assertEquals(1, creates)

        // Reopening Duplicate for the same routine while in flight resumes that active creation.
        val (_, _, resumedActive) = RoutineCreation.resumeFor(draft, mac.id, drafts.creation)
        assertSame(first, resumedActive)
        val (_, _, otherCopy) = RoutineCreation.resumeFor(draft.copy(name = "Other"), mac.id, drafts.creation)
        assertNull(otherCopy)

        gate.complete(Unit)
        assertEquals("copy-1", first.await().getOrThrow().id)
        assertNull(drafts.creation)

        // After an unanswered failure, reopening Duplicate without passing last reuses the same requestId.
        channel.clearRecorded()
        channel.fail("routines.create", "timeout")
        val lost = send(known = null)
        assertTrue(lost.await().isFailure)
        val (_, _, resumedLost) = RoutineCreation.resumeFor(draft, mac.id, drafts.creation)
        assertSame(lost, resumedLost)

        channel.respond("routines.create", YuyuJson.encodeToJsonElement(made("copy-2")))
        val retried = send(known = null, last = null)
        assertEquals("copy-2", retried.await().getOrThrow().id)
        assertEquals(2, creates)
        assertNotNull(createRequestIds[0])
        assertEquals(createRequestIds[0], createRequestIds[1])
    }
}
