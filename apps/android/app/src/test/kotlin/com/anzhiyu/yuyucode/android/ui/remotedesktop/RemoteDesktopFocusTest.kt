package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.anzhiyu.yuyucode.android.system.AppLockAndPrivacyTest.FakeAppLockPrefs
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopFocusTest {
    private class Page(c: RemoteDesktopSessionController) : LifecycleOwner {
        override val lifecycle = LifecycleRegistry.createUnsafe(this)
        val observer = DesktopSoundLifecycle(lifecycle, AppLockController(FakeAppLockPrefs()),
            { false }, c.clipboardAccess, c) {}

        init {
            lifecycle.addObserver(observer)
        }

        fun pause() {
            lifecycle.currentState = Lifecycle.State.STARTED
            observer.refresh()
        }

        fun resume() {
            lifecycle.currentState = Lifecycle.State.RESUMED
            observer.refresh()
        }
    }

    @Test
    fun aTransientPausePreservesThePendingOpenAndLiveP2pViewer() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        val sessions = requireNotNull(h.transport).openedSessions
        try {
            page.pause()
            h.controller.start()
            runCurrent()
            assertTrue(sessions.isEmpty())
            page.resume()
            runCurrent()
            val viewer = sessions.single()
            page.pause()
            assertFalse(viewer.isClosed)
            page.resume()
            runCurrent()
            assertEquals(1, sessions.size)
            bringToLive(viewer, RemoteDesktopRouteKind.P2P)
            renderVideo(viewer)
            page.pause()
            assertFalse(h.controller.acceptsPointer)
            assertTrue(h.controller.uiState.value.hasCurrentPicture)
            page.resume()
            runCurrent()
            assertTrue(h.controller.acceptsPointer)
            assertEquals(1, sessions.size)
            page.lifecycle.currentState = Lifecycle.State.CREATED
            assertTrue(viewer.isClosed)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun openingRpcCanFinishWhilePausedWithoutSendingAnotherOpen() = runTest {
        val answer = CompletableDeferred<Unit>()
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ ->
            answer.await()
            legacyOpen("rpc")
        }
        val h = createHarness(paused = true, useBinaryTransport = false, channel = channel)
        val page = Page(h.controller)
        try {
            page.resume()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            page.pause()
            answer.complete(Unit)
            runCurrent()
            page.resume()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            assertEquals("rpc", h.controller.uiState.value.viewerId)
            assertEquals(0, channel.count("remoteDesktop.close"))
        } finally {
            answer.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun aMissedFirstDialChecksTheCurrentConnectionOnResumeAndOpensOnce() = runTest {
        val h = createHarness(paused = true)
        val page = Page(h.controller)
        val transport = requireNotNull(h.transport)
        val sessions = transport.openedSessions
        try {
            page.resume()
            runCurrent()
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            sessions.single().emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            page.pause()
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 2
            runCurrent()
            assertEquals(1, sessions.size)
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            page.resume()
            runCurrent()
            assertEquals(1, sessions.size)
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 3
            runCurrent()
            page.observer.refresh()
            transport.sessions.value = 4
            runCurrent()
            assertEquals(2, sessions.size)
            bringToLive(sessions.last(), RemoteDesktopRouteKind.DIRECT)
            renderVideo(sessions.last())
            assertTrue(h.controller.uiState.value.canControl)
        } finally {
            h.tearDown()
        }
    }
}
