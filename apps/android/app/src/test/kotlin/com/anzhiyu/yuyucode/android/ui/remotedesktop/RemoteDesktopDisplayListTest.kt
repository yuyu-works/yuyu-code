package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopDisplayListTest {
    private val main = RemoteDesktopDisplay(10, 0, "Main", 1920, 1080, primary = true)
    private val side = RemoteDesktopDisplay(20, 2, "Side", 1920, 1080)

    private fun TestScope.frame(h: ControllerHarness, index: Int) {
        val stream = h.transport?.openedSessions?.single()
        if (stream != null) renderVideo(stream, index) else {
            legacyPacket(h.channel, RemoteDesktopFrameKind.CONFIG, 1, index)
            legacyPacket(h.channel, RemoteDesktopFrameKind.KEY, 2, index, capturedUs = testScheduler.currentTime * 1000 + 2)
        }
    }

    private fun TestScope.update(h: ControllerHarness, list: List<RemoteDesktopDisplay>, active: Int) {
        val stream = h.transport?.openedSessions?.single()
        if (stream != null) stream.emit(RemoteDesktopBinaryInbound.Control(
            RemoteDesktopHostToViewerControl.DisplaysChanged(list, active),
        )) else h.channel.emit(buildJsonObject {
            put("type", "remoteDesktop.displays")
            put("viewerId", "rpc")
            put("displays", displayTable(list))
            put("activeDisplayIndex", active)
        })
        runCurrent()
    }

    private fun ControllerHarness.selections() = transport?.openedSessions?.single()?.sentMessages
        ?.filterIsInstance<RemoteDesktopViewerToHostControl.SessionSelectDisplay>()?.size
        ?: channel.count("remoteDesktop.selectDisplay")

    @Test
    fun reentryWaitsForTheRenumberedDisplayInEitherFrameOrder() = runTest {
        for (binary in listOf(true, false)) for (frameFirst in listOf(true, false)) {
            val owner = DesktopOwner("user", Any(), "host")
            fun enter() = RemoteDesktopReturn(owner) { testScheduler.currentTime }
            val zoom = TrackpadViewportState(zoom = 3f, panX = 0.72f, panY = 0.65f)
            val initial = listOf(main, side)
            val first = createHarness(binary, place = enter(),
                channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                    legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
                    put("displays", displayTable(initial))
                    put("activeDisplayIndex", 2)
                } })
            try {
                first.controller.start()
                runCurrent()
                first.transport?.openedSessions?.single()?.let {
                    bringToLive(it, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(it.viewerId)
                        .copy(displays = initial, activeDisplayIndex = 2))
                }
                frame(first, 2)
                assertTrue(first.controller.uiState.value.canControl)
                first.controller.place.viewport.value = zoom
            } finally {
                first.tearDown()
            }
            advanceTimeBy(60_000)
            val list = listOf(main, side.copy(index = 3))
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
                .handle("remoteDesktop.selectDisplay") { _, params ->
                    buildJsonObject { put("activeDisplayIndex", params.getValue("displayIndex")) }
                }
            val h = createHarness(binary, channel = channel, place = enter())
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId).copy(displays = emptyList()))
                if (frameFirst) frame(h, 0)
                assertTrue(c.uiState.value.displays.isEmpty())
                assertFalse(c.uiState.value.canControl)
                assertFalse(c.isFirstFrameWatchdogActive)
                assertEquals(RemoteDesktopReturn.Screen(20, 2), c.place.shown)
                assertEquals(0, h.selections())
                repeat(2) { update(h, list, 0) }
                if (!frameFirst) frame(h, 0)
                assertFalse(c.uiState.value.canControl)
                assertEquals(3, c.uiState.value.activeDisplayIndex)
                frame(h, 3)
                assertTrue(c.uiState.value.canControl)
                assertEquals(RemoteDesktopReturn.Screen(20, 3), c.place.shown)
                c.place.layout(DesktopKeyboardPlacement(0f, false, false), TrackpadViewportArea(), true)
                assertEquals(zoom, c.place.viewport.value)
                assertEquals(1, h.selections())
                if (stream != null) assertTrue(stream.sentMessages.contains(
                    RemoteDesktopViewerToHostControl.SessionSelectDisplay(3)))
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aHostThatNeverListsScreensStillShowsItsDefaultAtFitOnReentry() = runTest {
        for (binary in listOf(true, false)) {
            val owner = DesktopOwner("user", Any(), "host")
            repeat(2) {
                val place = RemoteDesktopReturn(owner) { testScheduler.currentTime }
                val h = createHarness(binary, place = place,
                    channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") })
                try {
                    h.controller.start()
                    runCurrent()
                    h.transport?.openedSessions?.single()?.let { stream ->
                        bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                            ready = sampleSessionReady(stream.viewerId).copy(displays = emptyList()))
                    }
                    frame(h, 0)
                    assertTrue(h.controller.uiState.value.canControl)
                    assertNull(place.shown)
                    assertEquals(1f, place.viewport.value.zoom)
                    assertEquals(0, h.selections())
                    place.viewport.value = TrackpadViewportState(zoom = 3f)
                } finally {
                    h.tearDown()
                }
                advanceTimeBy(60_000)
            }
        }
    }

    @Test
    fun anOlderHostKeepsPlayingAnUnlistedIndexAndCanSwitchToTheOnlyRemainingScreen() = runTest {
        for (binary in listOf(true, false)) for (atOpen in listOf(false, true)) {
            val active = side.copy(index = 1)
            val initial = if (atOpen) listOf(main) else listOf(main, active)
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
                put("displays", displayTable(initial))
                put("activeDisplayIndex", 1)
            } }.handle("remoteDesktop.selectDisplay") { _, params ->
                buildJsonObject { put("activeDisplayIndex", params.getValue("displayIndex")) }
            }
            val h = createHarness(binary, channel = channel)
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId).copy(displays = initial, activeDisplayIndex = 1))
                frame(h, 1)
                assertTrue(c.uiState.value.canControl)
                val reset = c.decoder.currentResetGeneration
                update(h, listOf(main, side.copy(id = 30)), 1)
                assertTrue(c.uiState.value.canSelectDisplay)
                assertNull(c.uiState.value.singleOtherDisplay)
                repeat(2) { update(h, listOf(main), 1) }
                advanceTimeBy(16_000)
                val state = c.uiState.value
                assertEquals(1, state.activeDisplayIndex)
                assertTrue(state.canControl)
                assertEquals(reset, c.decoder.currentResetGeneration)
                assertEquals(0, h.selections())
                if (stream != null) sendVideoPacket(stream, RemoteDesktopFrameKind.KEY, 3u, 1, included = true)
                else legacyPacket(channel, RemoteDesktopFrameKind.KEY, 3, 1, included = true)
                assertTrue(c.uiState.value.cursorIncluded)
                assertTrue(state.canSelectDisplay)
                val destination = requireNotNull(state.singleOtherDisplay).index
                assertEquals(0, destination)
                c.selectDisplay(destination)
                runCurrent()
                assertEquals(1, h.selections())
                if (stream != null) assertTrue(stream.sentMessages.contains(
                    RemoteDesktopViewerToHostControl.SessionSelectDisplay(0)))
                frame(h, 1)
                assertFalse(c.uiState.value.canControl)
                frame(h, 0)
                assertTrue(c.uiState.value.canControl)
                assertFalse(c.uiState.value.canSelectDisplay)
                assertEquals(RemoteDesktopReturn.Screen(10, 0), c.place.shown)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun anUnlistedScreenStaysWhenTheListComesBeforeThePictureOnReturn() = runTest {
        for (binary in listOf(true, false)) {
            val initial = listOf(main, side.copy(index = 1))
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> buildJsonObject {
                legacyOpen("rpc").forEach { (key, value) -> put(key, value) }
                put("displays", displayTable(initial))
                put("activeDisplayIndex", 1)
            } }
            val h = createHarness(binary, channel = channel)
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val stream = h.transport?.openedSessions?.single()
                if (stream != null) bringToLive(stream, RemoteDesktopRouteKind.DIRECT,
                    ready = sampleSessionReady(stream.viewerId).copy(displays = initial, activeDisplayIndex = 1))
                frame(h, 1)
                update(h, listOf(main), 1)
                c.setLifecyclePaused(true)
                c.detachSurfaceBlocking()
                runCurrent()
                c.setLifecyclePaused(false)
                runCurrent()
                assertTrue(c.uiState.value.coverPicture)
                update(h, listOf(main), 1)
                assertEquals(1, c.uiState.value.activeDisplayIndex)
                c.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
                runCurrent()
                if (stream != null) sendVideoPacket(stream, RemoteDesktopFrameKind.KEY, 3u, 1)
                else legacyPacket(channel, RemoteDesktopFrameKind.KEY, 3, 1)
                assertTrue(c.uiState.value.canControl)
                assertEquals(1, c.uiState.value.activeDisplayIndex)
                assertEquals(0, h.selections())
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aLiveStatusListOnlyRulesOutLegacyFallbackAndNeverSelectsAStaleScreen() = runTest {
        for (binary in listOf(true, false)) {
            val reply = CompletableDeferred<Unit>()
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ ->
                reply.await()
                legacyOpen("rpc")
            }
            val h = createHarness(binary, channel = channel)
            try {
                h.controller.start()
                runCurrent()
                channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.status")
                    put("status", buildJsonObject { put("displays", displayTable(listOf(side))) })
                })
                runCurrent()
                reply.complete(Unit)
                runCurrent()
                h.transport?.openedSessions?.single()?.let {
                    bringToLive(it, RemoteDesktopRouteKind.DIRECT,
                        ready = sampleSessionReady(it.viewerId).copy(displays = emptyList()))
                }
                frame(h, 0)
                assertFalse(h.controller.uiState.value.canControl)
                assertTrue(h.controller.uiState.value.displays.isEmpty())
                assertNull(h.controller.place.shown)
                assertEquals(0, h.selections())
                update(h, listOf(main), 0)
                frame(h, 0)
                assertTrue(h.controller.uiState.value.canControl)
            } finally {
                reply.complete(Unit)
                h.tearDown()
            }
        }
    }
}
