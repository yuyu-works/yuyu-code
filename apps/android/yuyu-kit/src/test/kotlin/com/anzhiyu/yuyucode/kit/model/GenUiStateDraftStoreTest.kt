package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class GenUiStateDraftStoreTest {

    private data class RecordedSave(
        val key: GenUiCardKey,
        val state: GenUiState,
    )

    @Test
    fun `late echo for ab does not overwrite abc and serializes follow-up save`() = runTest {
        val sent = mutableListOf<RecordedSave>()
        val gates = ArrayDeque<CompletableDeferred<GenUiSaveResult>>()
        var inFlightNow = 0
        var maxConcurrent = 0

        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { key, state ->
                inFlightNow++
                if (inFlightNow > maxConcurrent) maxConcurrent = inFlightNow
                sent.add(RecordedSave(key, state))
                val gate = CompletableDeferred<GenUiSaveResult>()
                gates.addLast(gate)
                try {
                    gate.await()
                } finally {
                    inFlightNow--
                }
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-1")
        val snapshots = mutableListOf<GenUiDraftSnapshot>()
        val session = store.open(key, mapOf("name" to GenUiValue.of("")), GenUiStatus.WAITING)
        session.attach { snapshots.add(it) }

        session.editField("name", GenUiValue.of("ab"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()

        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("ab"), sent[0].state["name"])
        assertEquals(1, inFlightNow)

        // Keep typing while "ab" is still in flight; follow-up save must wait serially.
        session.editField("name", GenUiValue.of("abc"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()

        assertEquals(1, sent.size)
        assertEquals(1, maxConcurrent)
        assertEquals(GenUiValue.of("abc"), session.currentDraft()["name"])

        // Late host echo for "ab" arrives before "abc" is saved: must be absorbed.
        val afterEcho = session.syncRemote(mapOf("name" to GenUiValue.of("ab")), GenUiStatus.WAITING)
        assertNull(afterEcho)
        assertEquals(GenUiValue.of("abc"), session.currentDraft()["name"])

        // Complete "ab" save: "abc" must immediately run serially next.
        gates.removeFirst().complete(GenUiSaveResult.SAVED)
        runCurrent()

        assertEquals(2, sent.size)
        assertEquals(GenUiValue.of("abc"), sent[1].state["name"])
        assertEquals(1, maxConcurrent)

        gates.removeFirst().complete(GenUiSaveResult.SAVED)
        runCurrent()
        session.syncRemote(mapOf("name" to GenUiValue.of("abc")), GenUiStatus.WAITING)

        assertEquals(GenUiValue.of("abc"), session.currentDraft()["name"])
        assertFalse(store.hasPendingOrInFlight(key))
        assertFalse(store.hasOwedSave(key))
        assertEquals(GenUiValue.of("abc"), snapshots.last().draftState["name"])
    }

    @Test
    fun `reverting A to AB and back to A before echo keeps A and persists revert`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-revert")
        val session = store.open(key, mapOf("name" to GenUiValue.of("A")), GenUiStatus.WAITING)
        session.attach()

        session.editField("name", GenUiValue.of("AB"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("AB"), sent[0]["name"])

        // Revert back to "A" before "AB" echo arrives.
        session.editField("name", GenUiValue.of("A"))
        assertEquals(GenUiValue.of("A"), session.currentDraft()["name"])

        // "AB" echo arrives: must not overwrite local "A".
        assertNull(session.syncRemote(mapOf("name" to GenUiValue.of("AB")), GenUiStatus.WAITING))
        assertEquals(GenUiValue.of("A"), session.currentDraft()["name"])

        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(2, sent.size)
        assertEquals(GenUiValue.of("A"), sent[1]["name"])
    }

    @Test
    fun `a remote patch during a failed submit keeps local edits on other fields`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )
        val original = mapOf("a" to GenUiValue.of("1"), "b" to GenUiValue.of("1"))
        val session = store.open(GenUiCardKey("h", "s", "card"), original, GenUiStatus.WAITING)
        session.attach()
        session.editField("a", GenUiValue.of("local"))
        session.beginTerminalAction()
        session.syncRemote(original + ("b" to GenUiValue.of("remote")), GenUiStatus.WAITING)
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertTrue(sent.isEmpty())
        session.endTerminalAction(succeeded = false)
        runCurrent()
        val merged = mapOf("a" to GenUiValue.of("local"), "b" to GenUiValue.of("remote"))
        assertEquals(merged, session.currentDraft())
        assertEquals(listOf(merged), sent)
    }

    @Test
    fun `merges agent change to another field and accepts agent overwrite of same field after local save`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-merge")
        val session = store.open(
            key,
            mapOf("a" to GenUiValue.of("1"), "b" to GenUiValue.of("1")),
            GenUiStatus.WAITING,
        )
        session.attach()

        // Local edits field "a", agent updates field "b" before local save fires: both survive.
        session.editField("a", GenUiValue.of("local-a"))
        advanceTimeBy(100L)
        runCurrent()

        val merged = session.syncRemote(
            mapOf("a" to GenUiValue.of("1"), "b" to GenUiValue.of("agent-b")),
            GenUiStatus.WAITING,
        )
        assertNotNull(merged)
        assertEquals(GenUiValue.of("local-a"), session.currentDraft()["a"])
        assertEquals(GenUiValue.of("agent-b"), session.currentDraft()["b"])

        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("local-a"), sent[0]["a"])
        assertEquals(GenUiValue.of("agent-b"), sent[0]["b"])

        // Agent now overwrites the same field "a" after our save succeeded (even before echo arrives): agent wins.
        val overwritten = session.syncRemote(
            mapOf("a" to GenUiValue.of("agent-a"), "b" to GenUiValue.of("agent-b")),
            GenUiStatus.WAITING,
        )
        assertNotNull(overwritten)
        assertEquals(GenUiValue.of("agent-a"), session.currentDraft()["a"])
        assertEquals(GenUiValue.of("agent-b"), session.currentDraft()["b"])
        assertFalse(store.hasPendingOrInFlight(key))

        // After echo-confirmed clean state, another agent overwrite also wins cleanly.
        session.editField("a", GenUiValue.of("local-a2"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        session.syncRemote(
            mapOf("a" to GenUiValue.of("local-a2"), "b" to GenUiValue.of("agent-b")),
            GenUiStatus.WAITING,
        )
        val overwrittenAgain = session.syncRemote(
            mapOf("a" to GenUiValue.of("agent-a2"), "b" to GenUiValue.of("agent-b")),
            GenUiStatus.WAITING,
        )
        assertNotNull(overwrittenAgain)
        assertEquals(GenUiValue.of("agent-a2"), session.currentDraft()["a"])
    }

    @Test
    fun `leaving 100ms after typing flushes immediately and remount shows latest draft`() = runTest {
        val sent = mutableListOf<RecordedSave>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { key, state ->
                sent.add(RecordedSave(key, state))
                GenUiSaveResult.SAVED
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-leave")
        val session = store.open(key, mapOf("note" to GenUiValue.of("")), GenUiStatus.WAITING)
        session.attach()

        session.editField("note", GenUiValue.of("typed right before leave"))
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(0, sent.size)

        // Leaving screen flushes immediately without waiting for remaining 300ms.
        session.dispose()
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("typed right before leave"), sent[0].state["note"])

        // Re-opening while remote snapshot is still stale must still display the latest text.
        val reopened = store.open(key, mapOf("note" to GenUiValue.of("")), GenUiStatus.WAITING)
        reopened.attach()
        assertEquals(GenUiValue.of("typed right before leave"), reopened.currentDraft()["note"])

        // App backgrounding (flushAllScheduled) also flushes a pending edit immediately at 100ms.
        reopened.editField("note", GenUiValue.of("typed before background"))
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(1, sent.size)

        store.flushAllScheduled()
        runCurrent()
        assertEquals(2, sent.size)
        assertEquals(GenUiValue.of("typed before background"), sent[1].state["note"])
    }

    @Test
    fun `failed save marks owed and reconnect retries latest draft once while clean cards stay silent`() = runTest {
        var online = true
        var nextResult = GenUiSaveResult.RETRYABLE_FAILURE
        val sent = mutableListOf<RecordedSave>()

        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { online },
            saveState = { key, state ->
                sent.add(RecordedSave(key, state))
                nextResult
            },
        )

        val owedKey = GenUiCardKey("host-1", "sess-1", "card-owed")
        val cleanKey = GenUiCardKey("host-1", "sess-1", "card-clean")

        val owedSession = store.open(owedKey, mapOf("title" to GenUiValue.of("init")), GenUiStatus.WAITING)
        owedSession.attach()
        val cleanSession = store.open(cleanKey, mapOf("title" to GenUiValue.of("untouched")), GenUiStatus.WAITING)
        cleanSession.attach()

        // First save fails retryably -> draft preserved and marked owed.
        owedSession.editField("title", GenUiValue.of("v1"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()

        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("v1"), owedSession.currentDraft()["title"])
        assertTrue(store.hasOwedSave(owedKey))
        assertFalse(store.hasOwedSave(cleanKey))

        // Further edits while offline update the draft without attempting sends.
        online = false
        owedSession.editField("title", GenUiValue.of("v2"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("v2"), owedSession.currentDraft()["title"])
        assertTrue(store.hasOwedSave(owedKey))

        // Reconnect: retries only the owed card once with the latest draft "v2".
        online = true
        nextResult = GenUiSaveResult.SAVED
        store.flushOwedForHost("host-1")
        runCurrent()

        assertEquals(2, sent.size)
        assertEquals(owedKey, sent[1].key)
        assertEquals(GenUiValue.of("v2"), sent[1].state["title"])
        assertFalse(store.hasOwedSave(owedKey))

        // Subsequent reconnect sends nothing because nothing is owed.
        store.flushOwedForHost("host-1")
        runCurrent()
        assertEquals(2, sent.size)
    }

    @Test
    fun `not_found rejection stops retries permanently and classifies terminal errors`() = runTest {
        assertEquals(
            GenUiSaveResult.TERMINAL_REJECTED,
            classifyGenUiSaveFailure(HostRpcException("not_found", "gone")),
        )
        assertEquals(
            GenUiSaveResult.TERMINAL_REJECTED,
            classifyGenUiSaveFailure(HostRpcException("error", "answered", reason = "already_answered")),
        )
        assertEquals(
            GenUiSaveResult.TERMINAL_REJECTED,
            classifyGenUiSaveFailure(HostRpcException("error", "gone", reason = "session.waiting.genui.gone")),
        )
        assertEquals(
            GenUiSaveResult.TERMINAL_REJECTED,
            classifyGenUiSaveFailure(HostRpcException("error", "done", reason = "session.waiting.genui.answered")),
        )
        assertEquals(
            GenUiSaveResult.RETRYABLE_FAILURE,
            classifyGenUiSaveFailure(HostRpcException("timeout", "timed out")),
        )
        assertEquals(
            GenUiSaveResult.RETRYABLE_FAILURE,
            classifyGenUiSaveFailure(RuntimeException("socket closed")),
        )

        var saveAttempts = 0
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, _ ->
                saveAttempts++
                throw HostRpcException("not_found", "Card not found")
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-gone")
        val snapshots = mutableListOf<GenUiDraftSnapshot>()
        val session = store.open(key, mapOf("v" to GenUiValue.of("0")), GenUiStatus.WAITING)
        session.attach { snapshots.add(it) }

        session.editField("v", GenUiValue.of("1"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()

        assertEquals(1, saveAttempts)
        assertFalse(store.hasOwedSave(key))
        assertTrue(session.isSettled())
        assertTrue(snapshots.last().settled)

        // Reconnect must not retry a permanently rejected card, and further edits are ignored.
        store.flushOwedForHost("host-1")
        runCurrent()
        assertEquals(1, saveAttempts)
        assertNull(session.editField("v", GenUiValue.of("2")))
    }

    @Test
    fun `failed submit keeps editable draft and succeeded submit locks against late waiting echo`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-submit")
        val snapshots = mutableListOf<GenUiDraftSnapshot>()
        val session = store.open(key, mapOf("answer" to GenUiValue.of("")), GenUiStatus.WAITING)
        session.attach { snapshots.add(it) }

        // Type and immediately begin submit: pending debounced save must be cancelled.
        session.editField("answer", GenUiValue.of("draft-1"))
        session.beginTerminalAction()
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
        runCurrent()
        assertEquals(0, sent.size)

        // Submit fails: card stays editable and draft is preserved.
        session.endTerminalAction(succeeded = false)
        assertFalse(session.isSettled())
        assertEquals(GenUiValue.of("draft-1"), session.currentDraft()["answer"])
        runCurrent()
        assertEquals(listOf(session.currentDraft()), sent)
        assertFalse(store.hasOwedSave(key))

        // User can keep editing after failed submit.
        val edited = session.editField("answer", GenUiValue.of("draft-2"))
        assertNotNull(edited)
        assertEquals(GenUiValue.of("draft-2"), session.currentDraft()["answer"])

        // Submit succeeds: draft cleared/locked immediately.
        session.beginTerminalAction()
        session.endTerminalAction(succeeded = true)
        runCurrent()
        assertEquals(1, sent.size)
        assertTrue(session.isSettled())
        assertFalse(store.hasPendingOrInFlight(key))
        assertFalse(store.hasOwedSave(key))
        assertTrue(snapshots.last().settled)

        // Late stale WAITING echo arrives after submit succeeded: must NOT reopen card or revert draft.
        assertNull(session.syncRemote(mapOf("answer" to GenUiValue.of("draft-1")), GenUiStatus.WAITING))
        assertTrue(session.isSettled())
        assertEquals(GenUiValue.of("draft-2"), session.currentDraft()["answer"])
        assertNull(session.editField("answer", GenUiValue.of("should-not-edit")))

        // Host confirms SUBMITTED status with final state.
        session.syncRemote(mapOf("answer" to GenUiValue.of("draft-2")), GenUiStatus.SUBMITTED)
        assertTrue(session.isSettled())
    }

    @Test
    fun `failed submit by key saves only the detached card once even if saving fails`() = runTest {
        val sent = mutableListOf<RecordedSave>()
        var online = false
        val store = GenUiStateDraftStore(backgroundScope, { online }, { key, state ->
            sent.add(RecordedSave(key, state))
            GenUiSaveResult.RETRYABLE_FAILURE
        })
        val key = GenUiCardKey("host", "session", "card")
        val other = key.copy(entryId = "other")
        store.open(other, emptyMap(), GenUiStatus.WAITING).editField("v", GenUiValue.of("offline"))
        online = true
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        card.attach()
        card.editField("v", GenUiValue.of("draft"))
        card.editField("v", GenUiValue.of("latest"))
        store.beginTerminalAction(key)
        card.dispose()
        store.endTerminalAction(key, succeeded = false)
        runCurrent()
        assertEquals(listOf(RecordedSave(key, card.currentDraft())), sent)
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
        runCurrent()
        assertEquals(1, sent.size)
        assertTrue(store.hasOwedSave(key))
        assertTrue(store.hasOwedSave(other))
    }

    @Test
    fun `failed submit waits for the interrupted save before saving the latest edit`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val release = CompletableDeferred<Unit>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
            sent.add(state)
            if (sent.size == 1) withContext(NonCancellable) { release.await() }
            GenUiSaveResult.SAVED
        })
        val key = GenUiCardKey("host", "session", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        card.attach()
        val first = mapOf("v" to GenUiValue.of("first"))
        card.replaceState(first)
        card.flushIfScheduled()
        runCurrent()
        card.editField("v", GenUiValue.of("latest"))
        card.beginTerminalAction()
        card.dispose()
        card.endTerminalAction(succeeded = false)
        runCurrent()
        assertEquals(listOf(first), sent)
        release.complete(Unit)
        runCurrent()
        assertEquals(listOf(first, card.currentDraft()), sent)
        assertFalse(store.hasOwedSave(key))
    }

    @Test
    fun `failed submit can drain a save cancelled before dispatch`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
            sent.add(state)
            GenUiSaveResult.SAVED
        })
        val key = GenUiCardKey("host", "session", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        card.editField("v", GenUiValue.of("first"))
        card.flushIfScheduled()
        card.syncSubmittedDraft(mapOf("v" to GenUiValue.of("latest")))
        card.beginTerminalAction()
        card.endTerminalAction(succeeded = false)
        runCurrent()
        assertEquals(listOf(card.currentDraft()), sent)
        assertFalse(store.hasPendingOrInFlight(key))
    }

    @Test
    fun `permanent rejection of an interrupted save prevents a failed submit from retrying`() = runTest {
        val release = CompletableDeferred<Unit>()
        var attempts = 0
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, _ ->
            attempts++
            withContext(NonCancellable) { release.await() }
            GenUiSaveResult.TERMINAL_REJECTED
        })
        val key = GenUiCardKey("host", "session", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        card.editField("v", GenUiValue.of("first"))
        card.flushIfScheduled()
        runCurrent()
        card.editField("v", GenUiValue.of("latest"))
        card.beginTerminalAction()
        card.endTerminalAction(succeeded = false)
        release.complete(Unit)
        runCurrent()
        store.flushOwedForHost(key.hostId)
        runCurrent()
        assertTrue(card.isSettled())
        assertEquals(1, attempts)
    }

    @Test
    fun `failed submit waits for reconnect and ignores settled or discarded records`() = runTest {
        val sent = mutableListOf<RecordedSave>()
        var online = true
        val store = GenUiStateDraftStore(backgroundScope, { online }, { key, state ->
            sent.add(RecordedSave(key, state))
            GenUiSaveResult.SAVED
        })
        val key = GenUiCardKey("host", "session", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        card.syncSubmittedDraft(mapOf("v" to GenUiValue.of("latest")))
        card.beginTerminalAction()
        online = false
        card.endTerminalAction(succeeded = false)
        runCurrent()
        assertTrue(sent.isEmpty())
        assertTrue(store.hasOwedSave(key))
        online = true
        store.flushOwedForHost(key.hostId)
        runCurrent()
        assertEquals(listOf(RecordedSave(key, card.currentDraft())), sent)

        card.editField("v", GenUiValue.of("settled"))
        card.beginTerminalAction()
        card.syncRemote(emptyMap(), GenUiStatus.SUBMITTED)
        card.endTerminalAction(succeeded = false)
        runCurrent()
        assertEquals(1, sent.size)
        val removed = store.open(key.copy(entryId = "removed"), emptyMap(), GenUiStatus.WAITING)
        removed.editField("v", GenUiValue.of("discard"))
        store.beginTerminalAction(removed.key)
        store.clearAll()
        store.endTerminalAction(removed.key, succeeded = false)
        removed.endTerminalAction(succeeded = false)
        runCurrent()
        assertEquals(1, sent.size)
    }

    private val reconnectKey = GenUiCardKey("host", "session", "card")
    private val before = mapOf("b" to GenUiValue.of("old"))
    private val computer = mapOf("b" to GenUiValue.of("computer"))
    private val merged = computer + ("a" to GenUiValue.of("phone"))

    @Test
    fun `clean cards read once on first submit or promotion including cards opened after reconnect`() = runTest {
        val reads = mutableListOf<String>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, _ -> error("unexpected write") })
        val first = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        store.flushOwedForHost("host") {
            reads.add(it.entryId)
            GenUiEntry(it.entryId, state = computer)
        }
        val next = store.open(reconnectKey.copy(entryId = "next"), before, GenUiStatus.ACTIVE)
        runCurrent()
        assertTrue(reads.isEmpty())
        assertEquals(computer, first.flushAndAwait(forSubmit = true))
        assertEquals(computer, first.flushAndAwait())
        assertEquals(computer, next.flushAndAwait())
        assertEquals(listOf("card", "next"), reads)
        store.flushOwedForHost("host") { null }
        assertNull(first.flushAndAwait(forSubmit = true))
        assertNull(next.flushAndAwait())
        assertEquals(computer, first.currentDraft())
    }

    @Test
    fun `reconnect covers the debounce window and the first edit after reconnect`() = runTest {
        val writes = mutableListOf<RecordedSave>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { key, state ->
            writes.add(RecordedSave(key, state))
            GenUiSaveResult.SAVED
        })
        val pending = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        val later = store.open(reconnectKey.copy(entryId = "later"), before, GenUiStatus.ACTIVE)
        pending.editField("a", GenUiValue.of("phone"))
        val response = CompletableDeferred<Unit>()
        store.flushOwedForHost("host") {
            response.await()
            GenUiEntry(it.entryId, state = computer)
        }
        later.editField("a", GenUiValue.of("phone"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertTrue(writes.isEmpty())
        response.complete(Unit)
        runCurrent()
        assertEquals(listOf(RecordedSave(pending.key, merged), RecordedSave(later.key, merged)), writes)
    }

    @Test
    fun `late save results cannot settle or rewrite a reconnected card`() = runTest {
        for (result in GenUiSaveResult.entries) {
            val writes = mutableListOf<GenUiState>()
            val release = CompletableDeferred<Unit>()
            val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
                writes.add(state)
                if (writes.size == 1) {
                    withContext(NonCancellable) { release.await() }
                    result
                } else {
                    GenUiSaveResult.SAVED
                }
            })
            val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
            card.editField("a", GenUiValue.of("phone"))
            card.flushIfScheduled()
            runCurrent()
            var reads = 0
            store.flushOwedForHost("host") {
                reads++
                GenUiEntry(it.entryId, state = computer)
            }
            runCurrent()
            assertEquals(0, reads)
            release.complete(Unit)
            runCurrent()
            assertFalse(card.isSettled(), result.name)
            assertEquals(1, reads, result.name)
            assertEquals(listOf(merged + before, merged), writes)
            assertEquals(merged, card.flushAndAwait(forSubmit = true))
        }
    }

    @Test
    fun `a new action waits behind the previous write and uses edits made while it exits`() = runTest {
        val release = CompletableDeferred<Unit>()
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
            writes.add(state)
            release.await()
            GenUiSaveResult.SAVED
        })
        val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("first"))
        card.flushIfScheduled()
        runCurrent()
        store.flushOwedForHost("host") {
            GenUiEntry(it.entryId, state = computer + ("a" to GenUiValue.of("desktop")))
        }
        val action = async { card.flushAndAwait(forSubmit = true) }
        runCurrent()
        assertFalse(action.isCompleted)
        card.editField("a", GenUiValue.of("phone"))
        release.complete(Unit)
        runCurrent()
        assertEquals(merged, action.await())
        assertEquals(merged, writes.last())
        assertEquals(2, writes.size)
    }

    @Test
    fun `disconnect invalidates an outstanding write before the next connection arrives`() = runTest {
        var online = true
        val release = CompletableDeferred<Unit>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, _ ->
            release.await()
            GenUiSaveResult.TERMINAL_REJECTED
        })
        val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("phone"))
        card.flushIfScheduled()
        runCurrent()
        online = false
        release.complete(Unit)
        runCurrent()
        assertFalse(card.isSettled())
        assertTrue(store.hasOwedSave(reconnectKey))
    }

    @Test
    fun `an unread draft is never flushed by detach or a failed background read`() = runTest {
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
            writes.add(state)
            GenUiSaveResult.SAVED
        })
        val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        card.attach()
        var canRead = false
        store.flushOwedForHost("host") { if (canRead) GenUiEntry("card", state = computer) else null }
        card.editField("a", GenUiValue.of("phone"))
        card.dispose()
        runCurrent()
        assertTrue(writes.isEmpty())
        assertTrue(store.hasOwedSave(card.key))
        assertEquals(GenUiSyncIssue.READ_FAILED, card.syncIssue())
        assertNull(card.flushAndAwait())
        assertEquals(merged + before, card.currentDraft())
        canRead = true
        assertEquals(merged, card.flushAndAwait())
        assertEquals(listOf(merged), writes)
    }

    @Test
    fun `a submit from an old connection releases its slot before rereading even on success`() = runTest {
        for (success in listOf(false, true)) {
            val writes = mutableListOf<GenUiState>()
            val store = GenUiStateDraftStore(backgroundScope, { true }, { _, state ->
                writes.add(state)
                GenUiSaveResult.SAVED
            })
            val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
            card.editField("a", GenUiValue.of("phone"))
            val action = requireNotNull(card.beginSubmission(requireNotNull(card.flushAndAwait(forSubmit = true))))
            var reads = 0
            store.flushOwedForHost("host") {
                reads++
                GenUiEntry(it.entryId, state = computer)
            }
            runCurrent()
            assertEquals(0, reads)
            card.endTerminalAction(action, succeeded = success)
            runCurrent()
            assertFalse(card.isSettled())
            assertEquals(1, reads)
            assertEquals(listOf(merged), writes)
        }
    }

    @Test
    fun `a previous view cannot finish the next submission on the same connection`() = runTest {
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, _ -> error("unexpected write") })
        val first = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        val second = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        val previous = requireNotNull(first.beginSubmission(before))
        first.endTerminalAction(previous, succeeded = false)
        val next = requireNotNull(second.beginSubmission(before))
        first.endTerminalAction(previous, succeeded = true)
        assertFalse(second.isSettled())
        assertNull(first.flushAndAwait(forSubmit = true))
        second.endTerminalAction(next, succeeded = false)
        assertEquals(before, second.flushAndAwait(forSubmit = true))
    }

    @Test
    fun `same field edited during reconnect survives session first`() = checkSameField(sessionFirst = true)

    @Test
    fun `same field edited during reconnect survives entry first`() = checkSameField(sessionFirst = false)

    @Test
    fun `the session can report a different value before the entry arrives`() =
        checkSameField(sessionFirst = true, different = true)

    @Test
    fun `the session can report a different value after the entry arrives`() =
        checkSameField(sessionFirst = false, different = true)

    private fun checkSameField(sessionFirst: Boolean, different: Boolean = false) = runTest {
        val writes = mutableListOf<GenUiState>()
        var online = false
        val drafts = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            GenUiSaveResult.SAVED
        })
        val current = drafts.open(reconnectKey, before, GenUiStatus.ACTIVE)
        current.editField("a", GenUiValue.of(1))
        online = true
        val reply = CompletableDeferred<GenUiEntry>()
        drafts.flushOwedForHost("host") { reply.await() }
        val action = async { current.flushAndAwait(forSubmit = true) }
        runCurrent()
        current.replaceState(before + ("a" to GenUiValue.of(2)))
        val remote = computer + ("a" to GenUiValue.of("desktop"))
        if (sessionFirst) current.syncRemote(remote, GenUiStatus.ACTIVE)
        val entry = if (different) computer + ("a" to GenUiValue.of("earlier")) else remote
        reply.complete(GenUiEntry("card", state = entry))
        runCurrent()
        if (!sessionFirst) current.syncRemote(remote, GenUiStatus.ACTIVE)
        val expected = computer + ("a" to GenUiValue.of(2))
        assertEquals(expected, action.await())
        assertEquals(expected, current.currentDraft())
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(listOf(expected), writes)
    }

    @Test
    fun `a timeline patch cannot authorize a write after the entry read failed`() = runTest {
        var online = false
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            GenUiSaveResult.SAVED
        })
        val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("phone"))
        online = true
        val reply = CompletableDeferred<GenUiEntry?>()
        store.flushOwedForHost("host") { reply.await() }
        runCurrent()
        card.syncRemote(computer, GenUiStatus.ACTIVE)
        reply.complete(null)
        runCurrent()
        assertTrue(writes.isEmpty())
        assertEquals(GenUiSyncIssue.READ_FAILED, card.syncIssue())
        assertEquals(GenUiValue.of("phone"), card.currentDraft()["a"])
    }

    @Test
    fun `ambiguous reconnect edits stay local and block both actions and autosave`() = runTest {
        var online = false
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            GenUiSaveResult.SAVED
        })
        val card = store.open(reconnectKey, before, GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("phone"))
        online = true
        store.flushOwedForHost("host") {
            GenUiEntry(it.entryId, state = computer + ("a" to GenUiValue.of("desktop")))
        }
        assertNull(card.flushAndAwait(forSubmit = true))
        assertEquals(merged, card.currentDraft())
        assertNull(card.flushAndAwait())
        card.flushIfOwed()
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertTrue(writes.isEmpty())
        assertEquals(GenUiSyncIssue.CONFLICT, card.syncIssue())
        card.confirmDraft(before)
        runCurrent()
        assertTrue(writes.isEmpty())
        card.confirmDraft(merged)
        runCurrent()
        assertNull(card.syncIssue())
        assertEquals(listOf(merged), writes)
        assertEquals(merged, card.flushAndAwait(forSubmit = true))
    }

    @Test
    fun `a reconnect read keeps edits made while waiting and never sends an unread draft`() = runTest {
        var online = false
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            sent.add(state)
            GenUiSaveResult.SAVED
        })
        val key = GenUiCardKey("h", "s", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        store.open(key.copy(entryId = "clean"), emptyMap(), GenUiStatus.WAITING)
        card.editField("a", GenUiValue.of("before"))
        online = true
        val reads = mutableListOf<GenUiCardKey>()
        val reply = CompletableDeferred<GenUiEntry>()
        store.flushOwedForHost("h") {
            reads.add(it)
            if (reads.size <= 2) error("connection lost")
            reply.await()
        }
        runCurrent()
        assertEquals(listOf(key), reads)
        card.flushIfOwed()
        runCurrent()
        assertEquals(listOf(key, key), reads)
        assertTrue(store.hasOwedSave(key))
        assertTrue(sent.isEmpty())

        card.editField("a", GenUiValue.of("retry"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(listOf(key, key, key), reads)
        card.editField("a", GenUiValue.of("after"))
        store.flushAllScheduled()
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertTrue(sent.isEmpty())
        val host = mapOf("a" to GenUiValue.of("earlier"), "b" to GenUiValue.of("computer"))
        reply.complete(GenUiEntry("card", status = GenUiStatus.WAITING, state = host))
        runCurrent()
        assertEquals(listOf(host + ("a" to GenUiValue.of("after"))), sent)
        assertEquals(sent.single(), card.currentDraft())
        assertFalse(store.hasOwedSave(key))
    }

    @Test
    fun `a late reconnect read cannot replace a live update or a settled card`() = runTest {
        var online = false
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            sent.add(state)
            GenUiSaveResult.SAVED
        })
        val key = GenUiCardKey("h", "s", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.WAITING)
        val other = store.open(key.copy(entryId = "other"), emptyMap(), GenUiStatus.WAITING)
        for (session in listOf(card, other)) {
            session.attach()
            session.editField("a", GenUiValue.of("local"))
        }
        val release = CompletableDeferred<Unit>()
        online = true
        store.flushOwedForHost("h") {
            release.await()
            GenUiEntry(it.entryId, status = GenUiStatus.WAITING, state = mapOf("b" to GenUiValue.of("old")))
        }
        runCurrent()
        val newer = mapOf("b" to GenUiValue.of("new"))
        card.syncRemote(newer, GenUiStatus.WAITING)
        other.syncRemote(newer, GenUiStatus.SUBMITTED)
        release.complete(Unit)
        runCurrent()
        assertEquals(listOf(newer + ("a" to GenUiValue.of("local"))), sent)
        assertEquals(sent.single(), card.currentDraft())
        assertTrue(other.isSettled())
        assertEquals(newer, other.currentDraft())
    }

    @Test
    fun `reset goes through shared draft and persists initial state`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-reset")
        val initial = mapOf("nodes" to GenUiValue.of(2))
        val session = store.open(key, mapOf("nodes" to GenUiValue.of(5)), GenUiStatus.WAITING)
        session.attach()

        val afterReset = session.resetState(initial)
        assertNotNull(afterReset)
        assertEquals(GenUiValue.of(2), session.currentDraft()["nodes"])

        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of(2), sent[0]["nodes"])
    }

    @Test
    fun `html replaceState uses same debounce, echo absorption, merge, leave flush, and reconnect retry`() = runTest {
        // Canonical JSON must ignore map insertion order and strip forbidden keys.
        assertEquals(
            canonicalGenUiStateJson(
                mapOf(
                    "b" to GenUiValue.of(2),
                    "a" to GenUiValue.of("x"),
                    "__proto__" to GenUiValue.of("bad"),
                ),
            ),
            canonicalGenUiStateJson(
                mapOf(
                    "a" to GenUiValue.of("x"),
                    "b" to GenUiValue.of(2),
                ),
            ),
        )

        var online = true
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { online },
            saveState = { _, state ->
                sent.add(state)
                if (online) GenUiSaveResult.SAVED else GenUiSaveResult.RETRYABLE_FAILURE
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-html")
        val session = store.open(
            key,
            mapOf("tab" to GenUiValue.of("overview"), "filter" to GenUiValue.of("")),
            GenUiStatus.ACTIVE,
        )
        session.attach()

        // Replace whole state like GenUiHtmlSandbox.onSaveState does.
        session.replaceState(mapOf("tab" to GenUiValue.of("diff"), "filter" to GenUiValue.of("err")))
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(0, sent.size)

        // Agent patches a different field while HTML edit is pending -> merged.
        session.syncRemote(
            mapOf(
                "tab" to GenUiValue.of("overview"),
                "filter" to GenUiValue.of(""),
                "banner" to GenUiValue.of("ready"),
            ),
            GenUiStatus.ACTIVE,
        )
        assertEquals(GenUiValue.of("diff"), session.currentDraft()["tab"])
        assertEquals(GenUiValue.of("ready"), session.currentDraft()["banner"])

        // Leave before 400ms elapses -> flushes merged HTML state immediately.
        session.dispose()
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("diff"), sent[0]["tab"])
        assertEquals(GenUiValue.of("ready"), sent[0]["banner"])

        // Reopen with stale remote state -> still shows flushed HTML draft, then edit offline and reconnect.
        val reopened = store.open(
            key,
            mapOf(
                "tab" to GenUiValue.of("overview"),
                "filter" to GenUiValue.of(""),
                "banner" to GenUiValue.of("ready"),
            ),
            GenUiStatus.ACTIVE,
        )
        reopened.attach()
        assertEquals(GenUiValue.of("diff"), reopened.currentDraft()["tab"])
        online = false
        reopened.replaceState(mapOf("tab" to GenUiValue.of("logs"), "filter" to GenUiValue.of("warn")))
        assertTrue(store.hasOwedSave(key))

        online = true
        store.flushOwedForHost("host-1")
        runCurrent()
        assertEquals(2, sent.size)
        assertEquals(GenUiValue.of("logs"), sent[1]["tab"])
        assertFalse(store.hasOwedSave(key))
    }

    @Test
    fun `evicts non-owed detached cards first and cleans up on session, host, and server switches`() = runTest {
        assertEquals(64, GENUI_MAX_TRACKED_CARDS)

        var online = false
        val sent = mutableListOf<RecordedSave>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { online },
            saveState = { key, state ->
                sent.add(RecordedSave(key, state))
                GenUiSaveResult.SAVED
            },
            maxTrackedCards = 4,
        )

        val clean1 = GenUiCardKey("host-a", "sess-1", "clean-1")
        val owed1 = GenUiCardKey("host-a", "sess-1", "owed-1")
        val owed2 = GenUiCardKey("host-a", "sess-2", "owed-2")
        val clean2 = GenUiCardKey("host-b", "sess-1", "clean-2")
        val card5 = GenUiCardKey("host-b", "sess-2", "card-5")

        val sClean1 = store.open(clean1, mapOf("v" to GenUiValue.of(1)), GenUiStatus.WAITING)
        sClean1.attach()
        sClean1.dispose()

        val sOwed1 = store.open(owed1, mapOf("v" to GenUiValue.of(1)), GenUiStatus.WAITING)
        sOwed1.attach()
        sOwed1.editField("v", GenUiValue.of(10))
        sOwed1.dispose()

        val sOwed2 = store.open(owed2, mapOf("v" to GenUiValue.of(2)), GenUiStatus.WAITING)
        sOwed2.attach()
        sOwed2.editField("v", GenUiValue.of(20))
        sOwed2.dispose()

        val sClean2 = store.open(clean2, mapOf("v" to GenUiValue.of(3)), GenUiStatus.WAITING)
        sClean2.attach()
        sClean2.dispose()

        assertEquals(4, store.trackedCount())

        // Opening 5th card must evict oldest clean card (clean1), keeping both owed cards.
        val sCard5 = store.open(card5, mapOf("v" to GenUiValue.of(5)), GenUiStatus.WAITING)
        sCard5.attach()
        sCard5.dispose()

        assertEquals(4, store.trackedCount())
        assertNull(store.currentDraft(clean1))
        assertNotNull(store.currentDraft(owed1))
        assertNotNull(store.currentDraft(owed2))
        assertNotNull(store.currentDraft(card5))

        // Session removal drops only host-a/sess-1.
        store.removeSession("host-a", "sess-1")
        assertNull(store.currentDraft(owed1))
        assertNotNull(store.currentDraft(owed2))
        assertNotNull(store.currentDraft(clean2))

        // Host removal drops remaining host-a cards, keeping host-b.
        store.removeHost("host-a")
        assertNull(store.currentDraft(owed2))
        assertNotNull(store.currentDraft(clean2))
        assertNotNull(store.currentDraft(card5))

        // Server switch clears everything and cancels pending timers.
        online = true
        val sLive = store.open(card5, mapOf("v" to GenUiValue.of(5)), GenUiStatus.WAITING)
        sLive.attach()
        sLive.editField("v", GenUiValue.of(99))
        store.clearAll()
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
        runCurrent()

        assertEquals(0, store.trackedCount())
        assertEquals(0, sent.size)

        // When all detached cards owe a save, opening a new card evicts the oldest owed card, not itself.
        online = false
        val owedKeys = (1..5).map { idx -> GenUiCardKey("host-c", "sess-1", "owed-$idx") }
        owedKeys.take(4).forEach { k ->
            val s = store.open(k, mapOf("v" to GenUiValue.of(0)), GenUiStatus.WAITING)
            s.attach()
            s.editField("v", GenUiValue.of(1))
            s.dispose()
        }
        val newest = store.open(owedKeys[4], mapOf("v" to GenUiValue.of(9)), GenUiStatus.WAITING)
        newest.attach()
        assertEquals(4, store.trackedCount())
        assertNull(store.currentDraft(owedKeys[0]))
        assertNotNull(store.currentDraft(owedKeys[4]))
        assertEquals(GenUiValue.of(9), newest.currentDraft()["v"])
    }

    @Test
    fun `card actions wait for the reconnect read and the merged write before promoting or submitting`() = runTest {
        var online = false
        val remote = CompletableDeferred<GenUiEntry>()
        val saved = CompletableDeferred<GenUiSaveResult>()
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            saved.await()
        })
        val key = GenUiCardKey("h", "s", "card")
        val initial = mapOf("b" to GenUiValue.of("old"))
        val card = store.open(key, initial, GenUiStatus.WAITING)
        card.editField("a", GenUiValue.of("phone"))
        online = true
        store.flushOwedForHost("h") { remote.await() }
        val action = async { card.flushAndAwait() }
        runCurrent()
        assertFalse(action.isCompleted)
        val computer = mapOf("b" to GenUiValue.of("computer"))
        remote.complete(GenUiEntry("card", status = GenUiStatus.WAITING, state = computer))
        runCurrent()
        val merged = computer + ("a" to GenUiValue.of("phone"))
        assertEquals(listOf(merged), writes)
        assertFalse(action.isCompleted)
        saved.complete(GenUiSaveResult.SAVED)
        assertEquals(merged, action.await())
    }

    @Test
    fun `an unread or unsaved card blocks the action and keeps its edits for retry`() = runTest {
        var online = false
        var canRead = false
        var canSave = false
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            if (canSave) GenUiSaveResult.SAVED else GenUiSaveResult.RETRYABLE_FAILURE
        })
        val key = GenUiCardKey("h", "s", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("phone"))
        assertNull(card.flushAndAwait())
        online = true
        val computer = mapOf("b" to GenUiValue.of("computer"))
        store.flushOwedForHost("h") { if (canRead) GenUiEntry("card", state = computer) else null }
        runCurrent()
        assertNull(card.flushAndAwait())
        assertTrue(writes.isEmpty())
        assertTrue(store.hasOwedSave(key))
        canRead = true
        assertNull(card.flushAndAwait())
        val merged = computer + ("a" to GenUiValue.of("phone"))
        assertEquals(listOf(merged), writes)
        assertEquals(merged, card.currentDraft())
        canSave = true
        assertEquals(merged, card.flushAndAwait())
        assertEquals(listOf(merged, merged), writes)
    }

    @Test
    fun `a stale session snapshot on remount cannot undo a completed reconnect merge`() = runTest {
        var online = false
        val writes = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, state ->
            writes.add(state)
            GenUiSaveResult.SAVED
        })
        val key = GenUiCardKey("h", "s", "card")
        val initial = mapOf("b" to GenUiValue.of("old"))
        val card = store.open(key, initial, GenUiStatus.WAITING)
        card.attach()
        card.editField("a", GenUiValue.of("phone"))
        card.dispose()
        online = true
        val computer = mapOf("b" to GenUiValue.of("computer"))
        store.flushOwedForHost("h") { GenUiEntry("card", status = GenUiStatus.WAITING, state = computer) }
        runCurrent()
        val merged = computer + ("a" to GenUiValue.of("phone"))
        assertEquals(listOf(merged), writes)
        val reopened = store.open(key, initial, GenUiStatus.WAITING)
        assertEquals(merged, reopened.currentDraft())
        assertEquals(merged, reopened.flushAndAwait())
        assertEquals(listOf(merged), writes)
        reopened.syncRemote(merged, GenUiStatus.WAITING)
        reopened.syncRemote(initial, GenUiStatus.WAITING)
        assertEquals(initial, reopened.currentDraft())
    }

    @Test
    fun `a cancelled save RPC leaves a draft owed before promotion`() = runTest {
        val store = GenUiStateDraftStore(backgroundScope, { true }, { _, _ ->
            throw CancellationException("interrupted RPC")
        })
        val key = GenUiCardKey("h", "s", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.ACTIVE)
        card.editField("a", GenUiValue.of("phone"))
        val result = async { card.flushAndAwait() }
        runCurrent()
        assertNull(result.await())
        assertTrue(store.hasOwedSave(key))
    }

    @Test
    fun `a replaced connection or a settled card invalidates a waiting action`() = runTest {
        var online = false
        val store = GenUiStateDraftStore(backgroundScope, { online }, { _, _ -> error("unexpected write") })
        val key = GenUiCardKey("h", "s", "card")
        val card = store.open(key, emptyMap(), GenUiStatus.ACTIVE)
        card.attach()
        card.editField("a", GenUiValue.of("phone"))
        online = true
        val old = CompletableDeferred<GenUiEntry>()
        store.flushOwedForHost("h") { old.await() }
        val first = async { card.flushAndAwait() }
        runCurrent()
        assertFalse(first.isCompleted)
        val current = CompletableDeferred<GenUiEntry>()
        store.flushOwedForHost("h") { current.await() }
        runCurrent()
        assertTrue(first.isCompleted)
        assertNull(first.await())
        val second = async { card.flushAndAwait() }
        runCurrent()
        assertFalse(second.isCompleted)
        card.syncRemote(emptyMap(), GenUiStatus.SUBMITTED)
        runCurrent()
        assertTrue(second.isCompleted)
        assertNull(second.await())
        assertTrue(card.isSettled())
    }

    @Test
    fun `flushAndAwait flushes pending edit and waits for completion before promote`() = runTest {
        val gate = CompletableDeferred<GenUiSaveResult>()
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                gate.await()
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-promote")
        val session = store.open(key, mapOf("tab" to GenUiValue.of("a")), GenUiStatus.ACTIVE)
        session.attach()

        session.editField("tab", GenUiValue.of("b"))
        var completed = false
        val waiter = launch {
            session.flushAndAwait()
            completed = true
        }
        runCurrent()

        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("b"), sent[0]["tab"])
        assertFalse(completed)

        gate.complete(GenUiSaveResult.SAVED)
        runCurrent()
        waiter.join()
        assertTrue(completed)
    }

    @Test
    fun `remote overwrite of sole dirty field during debounce cancels pending save and clears owed state`() = runTest {
        var online = true
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { online },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )

        val key = GenUiCardKey("host-1", "sess-1", "card-sole-overwrite")
        val session = store.open(key, mapOf("a" to GenUiValue.of("1")), GenUiStatus.WAITING)
        session.attach()

        // Edit the sole field and stay inside the 400ms debounce window.
        session.editField("a", GenUiValue.of("local-a"))
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(0, sent.size)
        assertTrue(store.hasPendingOrInFlight(key))

        // Remote overwrites that same field before the timer fires: draft now matches remote, so
        // the pending debounce timer must be cancelled with zero genui.saveState RPCs sent.
        val reconciled = session.syncRemote(mapOf("a" to GenUiValue.of("remote-a")), GenUiStatus.WAITING)
        assertEquals(mapOf("a" to GenUiValue.of("remote-a")), reconciled)
        assertEquals(GenUiValue.of("remote-a"), session.currentDraft()["a"])
        assertFalse(store.hasPendingOrInFlight(key))
        assertFalse(store.hasOwedSave(key))

        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
        runCurrent()
        assertEquals(0, sent.size)
        assertFalse(store.hasPendingOrInFlight(key))
        assertFalse(store.hasOwedSave(key))

        // Offline owed edit on a sole field is also cleared when remote overwrites it.
        val offlineKey = GenUiCardKey("host-1", "sess-1", "card-offline-overwrite")
        val offlineSession = store.open(offlineKey, mapOf("a" to GenUiValue.of("1")), GenUiStatus.WAITING)
        offlineSession.attach()
        online = false
        offlineSession.editField("a", GenUiValue.of("offline-a"))
        assertTrue(store.hasOwedSave(offlineKey))

        val offlineReconciled = offlineSession.syncRemote(
            mapOf("a" to GenUiValue.of("remote-a2")),
            GenUiStatus.WAITING,
        )
        assertEquals(mapOf("a" to GenUiValue.of("remote-a2")), offlineReconciled)
        assertFalse(store.hasOwedSave(offlineKey))

        online = true
        store.flushOwedForHost("host-1")
        runCurrent()
        assertEquals(0, sent.size)
    }

    @Test
    fun `remote overwrite of one field during debounce keeps timer when another field is still dirty`() = runTest {
        val sent = mutableListOf<GenUiState>()
        val store = GenUiStateDraftStore(
            scope = backgroundScope,
            isHostOnline = { true },
            saveState = { _, state ->
                sent.add(state)
                GenUiSaveResult.SAVED
            },
        )

        // 1. Both fields edited locally within 400ms; remote overwrites only "a". "b" is still dirty,
        // so the timer must stay armed and persist the merged state {a: remote-a, b: local-b}.
        val key = GenUiCardKey("host-1", "sess-1", "card-multi-overwrite")
        val session = store.open(
            key,
            mapOf("a" to GenUiValue.of("1"), "b" to GenUiValue.of("1")),
            GenUiStatus.WAITING,
        )
        session.attach()

        session.editField("a", GenUiValue.of("local-a"))
        session.editField("b", GenUiValue.of("local-b"))
        advanceTimeBy(100L)
        runCurrent()
        assertEquals(0, sent.size)

        val merged = session.syncRemote(
            mapOf("a" to GenUiValue.of("remote-a"), "b" to GenUiValue.of("1")),
            GenUiStatus.WAITING,
        )
        assertEquals(
            mapOf("a" to GenUiValue.of("remote-a"), "b" to GenUiValue.of("local-b")),
            merged,
        )
        assertTrue(store.hasPendingOrInFlight(key))

        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(1, sent.size)
        assertEquals(GenUiValue.of("remote-a"), sent[0]["a"])
        assertEquals(GenUiValue.of("local-b"), sent[0]["b"])

        // 2. Field "b" was previously saved but not yet echoed; user edits "a" within 400ms and
        // remote overwrites "a" while still holding old "b": timer must stay armed to keep "b".
        val key2 = GenUiCardKey("host-1", "sess-1", "card-unacked-other-field")
        val session2 = store.open(
            key2,
            mapOf("a" to GenUiValue.of("1"), "b" to GenUiValue.of("1")),
            GenUiStatus.WAITING,
        )
        session2.attach()

        session2.editField("b", GenUiValue.of("saved-b"))
        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(2, sent.size)

        session2.editField("a", GenUiValue.of("local-a2"))
        advanceTimeBy(100L)
        runCurrent()
        val merged2 = session2.syncRemote(
            mapOf("a" to GenUiValue.of("remote-a2"), "b" to GenUiValue.of("1")),
            GenUiStatus.WAITING,
        )
        assertEquals(
            mapOf("a" to GenUiValue.of("remote-a2"), "b" to GenUiValue.of("saved-b")),
            merged2,
        )
        assertTrue(store.hasPendingOrInFlight(key2))

        advanceTimeBy(GENUI_STATE_SAVE_DEBOUNCE_MS)
        runCurrent()
        assertEquals(3, sent.size)
        assertEquals(GenUiValue.of("remote-a2"), sent[2]["a"])
        assertEquals(GenUiValue.of("saved-b"), sent[2]["b"])
    }
}
