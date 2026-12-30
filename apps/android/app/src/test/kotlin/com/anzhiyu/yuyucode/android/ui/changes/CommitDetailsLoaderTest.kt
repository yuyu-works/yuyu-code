package com.anzhiyu.yuyucode.android.ui.changes

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ChangeStatus
import com.anzhiyu.yuyucode.kit.model.ChangedFile
import com.anzhiyu.yuyucode.kit.model.CommitDetails
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CommitDetailsLoaderTest {

    @Test
    fun `failure records failed state instead of spinning and retry loads again`() = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        var calls = 0
        var shouldFail = true
        val expected = sampleCommit("abc1234")
        val loader = CommitDetailsLoader(
            scope = scope,
            fetchCommit = { oid ->
                calls++
                if (shouldFail) throw HostRpcException("offline", "Host disconnected")
                expected.copy(oid = oid)
            },
            errorMessage = { err -> err.message ?: "Couldn't read this commit" },
        )

        try {
            loader.toggle("abc1234")
            assertEquals(CommitDetailState.Loading, loader.states["abc1234"])
            advanceUntilIdle()

            assertEquals(1, calls)
            assertEquals(CommitDetailState.Failed("Host disconnected"), loader.states["abc1234"])

            shouldFail = false
            loader.retry("abc1234")
            assertEquals(CommitDetailState.Loading, loader.states["abc1234"])
            advanceUntilIdle()

            assertEquals(2, calls)
            assertEquals(CommitDetailState.Ready(expected), loader.states["abc1234"])
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `reconnecting reloads expanded failed commit without reloading ready or collapsed commits`() = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        val calls = mutableMapOf<String, Int>()
        val failing = mutableSetOf("failed-oid", "collapsed-oid")
        val loader = CommitDetailsLoader(
            scope = scope,
            fetchCommit = { oid ->
                calls[oid] = (calls[oid] ?: 0) + 1
                if (oid in failing) throw HostRpcException("host_restarted", "Connection dropped")
                sampleCommit(oid)
            },
            errorMessage = { err -> err.message ?: "Couldn't read this commit" },
        )

        try {
            loader.onOnlineEpoch(1L)
            loader.toggle("ready-oid")
            loader.toggle("failed-oid")
            loader.toggle("collapsed-oid")
            advanceUntilIdle()

            assertEquals(CommitDetailState.Ready(sampleCommit("ready-oid")), loader.states["ready-oid"])
            assertEquals(CommitDetailState.Failed("Connection dropped"), loader.states["failed-oid"])
            assertEquals(CommitDetailState.Failed("Connection dropped"), loader.states["collapsed-oid"])

            // Collapse one failed commit before reconnecting.
            loader.toggle("collapsed-oid")
            assertFalse(loader.expanded["collapsed-oid"] == true)

            failing.clear()
            loader.onOnlineEpoch(null)
            advanceUntilIdle()
            assertEquals(1, calls["failed-oid"])

            loader.onOnlineEpoch(2L)
            advanceUntilIdle()

            assertEquals(CommitDetailState.Ready(sampleCommit("failed-oid")), loader.states["failed-oid"])
            assertEquals(2, calls["failed-oid"])
            assertEquals(1, calls["ready-oid"])
            assertEquals(1, calls["collapsed-oid"])
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `collapsing and re-expanding a failed or loading commit loads it again`() = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        var failFirstOid = true
        var firstCalls = 0
        var secondCalls = 0
        val firstGate = CompletableDeferred<Unit>()
        var cancelledFirstSecondOid = false

        val loader = CommitDetailsLoader(
            scope = scope,
            fetchCommit = { oid ->
                when (oid) {
                    "failed-then-ok" -> {
                        firstCalls++
                        if (failFirstOid) throw HostRpcException("offline", "Offline")
                        sampleCommit(oid)
                    }
                    "loading-then-ok" -> {
                        val attempt = ++secondCalls
                        if (attempt == 1) {
                            try {
                                firstGate.await()
                            } catch (e: CancellationException) {
                                cancelledFirstSecondOid = true
                                throw e
                            }
                        }
                        sampleCommit(oid)
                    }
                    else -> sampleCommit(oid)
                }
            },
            errorMessage = { err -> err.message ?: "Couldn't read this commit" },
        )

        try {
            // Failed commit: collapse then re-expand retries.
            loader.toggle("failed-then-ok")
            advanceUntilIdle()
            assertTrue(loader.states["failed-then-ok"] is CommitDetailState.Failed)

            loader.toggle("failed-then-ok")
            assertFalse(loader.expanded["failed-then-ok"] == true)

            failFirstOid = false
            loader.toggle("failed-then-ok")
            advanceUntilIdle()
            assertEquals(2, firstCalls)
            assertEquals(CommitDetailState.Ready(sampleCommit("failed-then-ok")), loader.states["failed-then-ok"])

            // In-flight loading commit: collapse cancels and clears loading, re-expand loads fresh.
            loader.toggle("loading-then-ok")
            runCurrent()
            assertEquals(CommitDetailState.Loading, loader.states["loading-then-ok"])
            assertEquals(1, secondCalls)

            loader.toggle("loading-then-ok")
            runCurrent()
            assertTrue(cancelledFirstSecondOid)
            assertNull(loader.states["loading-then-ok"])

            loader.toggle("loading-then-ok")
            advanceUntilIdle()
            assertEquals(2, secondCalls)
            assertEquals(CommitDetailState.Ready(sampleCommit("loading-then-ok")), loader.states["loading-then-ok"])
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun `reconnecting retries stale in-flight load and scope cancellation is not recorded as failure`() = runTest {
        val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        val staleGate = CompletableDeferred<Unit>()
        val cancelGate = CompletableDeferred<Unit>()
        var staleCancelled = false
        var calls = 0

        val loader = CommitDetailsLoader(
            scope = scope,
            fetchCommit = { oid ->
                if (oid == "stale-oid") {
                    val attempt = ++calls
                    if (attempt == 1) {
                        try {
                            staleGate.await()
                        } catch (e: CancellationException) {
                            staleCancelled = true
                            throw e
                        }
                    }
                    sampleCommit(oid)
                } else {
                    cancelGate.await()
                    sampleCommit(oid)
                }
            },
            errorMessage = { err -> err.message ?: "Couldn't read this commit" },
        )

        try {
            loader.onOnlineEpoch(1L)
            loader.toggle("stale-oid")
            runCurrent()
            assertEquals(CommitDetailState.Loading, loader.states["stale-oid"])

            loader.onOnlineEpoch(null)
            loader.onOnlineEpoch(2L)
            advanceUntilIdle()

            assertTrue(staleCancelled)
            assertEquals(2, calls)
            assertEquals(CommitDetailState.Ready(sampleCommit("stale-oid")), loader.states["stale-oid"])

            // Cancelling the page scope must not swallow CancellationException into Failed state.
            loader.toggle("cancel-oid")
            runCurrent()
            assertEquals(CommitDetailState.Loading, loader.states["cancel-oid"])
            scope.cancel()
            advanceUntilIdle()
            assertEquals(CommitDetailState.Loading, loader.states["cancel-oid"])
        } finally {
            scope.cancel()
        }
    }

    private fun sampleCommit(oid: String): CommitDetails = CommitDetails(
        oid = oid,
        subject = "Fix retry",
        body = "Details",
        authorName = "Alice",
        authorEmail = "alice@example.com",
        authoredAt = 1_700_000_000_000.0,
        files = listOf(
            ChangedFile(
                path = "src/App.kt",
                status = ChangeStatus.MODIFIED,
                insertions = 3,
                deletions = 1,
            ),
        ),
    )
}
