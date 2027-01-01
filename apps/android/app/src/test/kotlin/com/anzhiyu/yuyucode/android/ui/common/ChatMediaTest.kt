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
        val page = mutableSetOf<String>()
        fun tap(path: String) = launch(start = CoroutineStart.UNDISPATCHED) {
            openChatMedia(page, path, { true }, {
                started += path
                ready.await()
                path
            }) { opened += it.getOrThrow() }
        }
        val first = tap("movie")
        tap("movie")
        tap("audio")
        assertEquals(listOf("movie", "audio"), started)
        ready.complete(Unit)
        first.join()
        tap("movie").join()
        assertEquals(2, opened.count { it == "movie" })
    }

    @Test
    fun reopeningDoesNotWaitForTheOldPagesCleanup() = runTest {
        val cleanup = CompletableDeferred<Unit>()
        val oldPage = mutableSetOf<String>()
        val old = launch(start = CoroutineStart.UNDISPATCHED) {
            openChatMedia(oldPage, "movie", { true }, {
                withContext(NonCancellable) { cleanup.await() }
            }) { error("cancelled page presented media") }
        }
        old.cancel()
        val opened = mutableListOf<String>()
        try {
            assertEquals(setOf("movie"), oldPage)
            openChatMedia(mutableSetOf(), "movie", { true }, { "new" }) { opened += it.getOrThrow() }
            assertEquals(listOf("new"), opened)
        } finally {
            cleanup.complete(Unit)
            old.join()
        }
    }

    @Test
    fun leavingDropsLateSuccessAndFailureAndReleasesTheFile() = runTest {
        for (cancel in listOf(false, true)) {
            for (fails in listOf(false, true)) {
                val ready = CompletableDeferred<Unit>()
                val page = mutableSetOf<String>()
                var selected = true
                val job = launch(start = CoroutineStart.UNDISPATCHED) {
                    openChatMedia(page, "video", { selected }, {
                        withContext(NonCancellable) { ready.await() }
                        if (fails) error("stale failure")
                        Unit
                    }) { error("stale presentation") }
                }
                if (cancel) job.cancel() else selected = false
                ready.complete(Unit)
                job.join()
                var opened = false
                openChatMedia(page, "video", { true }, { Unit }) { opened = true }
                assertEquals(true, opened)
            }
        }
    }
}
