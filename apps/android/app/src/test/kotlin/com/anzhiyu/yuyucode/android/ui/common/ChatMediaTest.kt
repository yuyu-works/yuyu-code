package com.anzhiyu.yuyucode.android.ui.common

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ChatMediaTest {
    @Test
    fun repeatedTapsShareOneOpenUntilItFinishes() = runTest {
        val ready = CompletableDeferred<Unit>()
        val started = mutableListOf<String>()
        val opened = mutableListOf<String>()
        fun tap(host: String, session: String) = launch(start = CoroutineStart.UNDISPATCHED) {
            openChatMedia(host, session, "movie", { true }, {
                started += host + session
                ready.await()
                host + session
            }) { opened += it.getOrThrow() }
        }
        val first = tap("A", "1")
        tap("A", "1")
        tap("A", "2")
        tap("B", "1")
        assertEquals(listOf("A1", "A2", "B1"), started)
        ready.complete(Unit)
        first.join()
        tap("A", "1").join()
        assertEquals(2, opened.count { it == "A1" })
    }

    @Test
    fun leavingDropsLateSuccessAndFailureAndReleasesTheFile() = runTest {
        for (cancel in listOf(false, true)) {
            for (fails in listOf(false, true)) {
                val ready = CompletableDeferred<Unit>()
                var selected = true
                val job = launch(start = CoroutineStart.UNDISPATCHED) {
                    openChatMedia("A", "1", "video", { selected }, {
                        withContext(NonCancellable) { ready.await() }
                        if (fails) error("stale failure")
                        Unit
                    }) { error("stale presentation") }
                }
                if (cancel) job.cancel() else selected = false
                ready.complete(Unit)
                job.join()
                var opened = false
                openChatMedia("A", "1", "video", { true }, { Unit }) { opened = true }
                assertEquals(true, opened)
            }
        }
    }
}
