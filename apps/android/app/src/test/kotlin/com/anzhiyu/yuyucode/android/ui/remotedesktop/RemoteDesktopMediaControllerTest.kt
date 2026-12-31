@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaFactory
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class RemoteDesktopMediaControllerTest {
    private val factory = RemoteDesktopMediaFactory { _, _ -> error("Fake session owns the peer") }

    @Test fun onlyRenderedFramesPermitProbesAndControlRouteIsPreserved() = runTest {
        val h = createHarness(media = factory)
        try {
            h.controller.start()
            runCurrent()
            val viewer = requireNotNull(h.transport).openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.DIRECT)
            assertSame(factory, viewer.openParams.media)
            sendVideoPacket(viewer, RemoteDesktopFrameKind.CONFIG, 1u)
            assertEquals(0, viewer.shown)
            sendVideoPacket(viewer, RemoteDesktopFrameKind.KEY, 2u)
            assertTrue(viewer.shown > 0)
            viewer.openParams.mediaChanged(true)
            val live = h.controller.uiState.value
            assertEquals(RemoteDesktopRouteKind.DIRECT, live.routeKind)
            assertEquals(videoRouteLabel(routeDisplayName(RemoteDesktopRouteKind.P2P)), live.videoTransport())
            viewer.openParams.mediaChanged(false)
            assertEquals(routeDisplayName(RemoteDesktopRouteKind.DIRECT), h.controller.uiState.value.videoTransport())
        } finally {
            h.tearDown()
        }
    }

    @Test fun costChangeReopensWithNewBudgetAndLateStatusCannotChangeTheRoute() = runTest {
        var expensive = false
        val h = createHarness(media = factory, metered = { expensive })
        try {
            h.controller.start()
            runCurrent()
            val transport = requireNotNull(h.transport)
            val viewer = transport.openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.LAN_DIRECT)
            renderVideo(viewer)
            viewer.openParams.mediaChanged(true)
            viewer.renewVideo = true
            expensive = true
            transport.networks.value++
            runCurrent()
            assertEquals(Triple(RemoteDesktopQuality.AUTO, true, true), viewer.mediaRefreshes.single())
            assertTrue(viewer.isClosed)
            val next = transport.openedSessions.last()
            assertNotSame(next, viewer)
            assertTrue(next.openParams.metered())
            viewer.openParams.mediaChanged(true)
            assertFalse(h.controller.uiState.value.mediaActive)
            bringToLive(next, RemoteDesktopRouteKind.DIRECT)
            h.controller.setQuality(RemoteDesktopQuality.CRISP)
            assertEquals(Triple(RemoteDesktopQuality.CRISP, true, false), next.mediaRefreshes.single())
            assertTrue(next.sentMessages.contains(RemoteDesktopViewerToHostControl.SessionSetQuality(RemoteDesktopQuality.CRISP)))
        } finally {
            h.tearDown()
        }
    }

    @Test fun backgroundNetworkChangesAreHandledOnResume() = runTest {
        val h = createHarness(media = factory)
        try {
            h.controller.start()
            runCurrent()
            val transport = requireNotNull(h.transport)
            val viewer = transport.openedSessions.single()
            bringToLive(viewer, RemoteDesktopRouteKind.DIRECT)
            renderVideo(viewer)
            h.controller.setLifecyclePaused(true)
            transport.networks.value++
            runCurrent()
            assertTrue(viewer.mediaRefreshes.isEmpty())
            assertTrue(viewer.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoPause(true)))
            h.controller.setLifecyclePaused(false)
            assertEquals(Triple(RemoteDesktopQuality.AUTO, false, true), viewer.mediaRefreshes.single())
            assertTrue(viewer.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoPause(false)))
        } finally {
            h.tearDown()
        }
    }
}
