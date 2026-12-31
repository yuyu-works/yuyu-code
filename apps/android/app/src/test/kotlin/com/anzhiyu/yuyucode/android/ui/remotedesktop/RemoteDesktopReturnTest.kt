package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.AppLockAndPrivacyTest.FakeAppLockPrefs
import com.anzhiyu.yuyucode.android.system.AppLockController
import com.anzhiyu.yuyucode.android.system.BiometricAuthOutcome
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.model.HostUpdateTracker
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopOpenResult
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportArea
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopReturnTest {
    private val owner = DesktopOwner("account", Any(), "computer")
    private val side = RemoteDesktopDisplay(42, 2, "Side", 3840, 2160)
    private val zoom = TrackpadViewportState(zoom = 3f, panX = 0.72f, panY = 0.75f)
    private var time = 10_000L
    private fun enter(key: DesktopOwner = owner) = RemoteDesktopReturn(key) { time }
    private fun RemoteDesktopReturn.show(display: RemoteDesktopDisplay = side) {
        displayed(RemoteDesktopSessionUiState(displays = listOf(display), activeDisplayIndex = display.index))
    }
    private fun RemoteDesktopReturn.layout(area: TrackpadViewportArea = TrackpadViewportArea()) {
        layout(DesktopKeyboardPlacement(0f, false, false), area, trackpad = true)
    }
    private fun save() {
        val page = enter()
        page.show()
        page.layout()
        page.viewport.value = zoom
        page.leave(RemoteDesktopQuality.CRISP)
    }
    private fun assertFresh(page: RemoteDesktopReturn) {
        assertNull(page.shown)
        assertEquals(RemoteDesktopQuality.AUTO, page.quality)
        page.show()
        page.layout()
        assertEquals(TrackpadViewportState(), page.viewport.value)
    }

    @Test
    fun lockGatesFirstOpenResumeAndBothOrdersOfOnlineAndForeground() = runTest {
        for (route in listOf("direct", "p2p", "rpc", "retry", "leave")) for (onlineFirst in listOf(true, false)) {
            val h = createHarness(useBinaryTransport = route != "rpc", paused = true,
                channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") })
            val c = h.controller
            val user = object : LifecycleOwner {
                override val lifecycle = LifecycleRegistry.createUnsafe(this)
            }
            var approve = true
            val lock = AppLockController(
                prefs = FakeAppLockPrefs(mutableMapOf(AppLockController.KEY_LOCK_APP to true),
                    mutableMapOf(AppLockController.KEY_LOCK_DELAY_SECONDS to 0)),
                authenticateOutcome = { _, _, _, done -> done(if (approve) BiometricAuthOutcome.Confirmed else BiometricAuthOutcome.Cancelled) },
            )
            val observer = DesktopSoundLifecycle(user.lifecycle, lock, { false }, c.clipboardAccess, c) {}
            val watch = observer.watch(backgroundScope)
            user.lifecycle.addObserver(observer)
            val transport = h.transport
            fun opens() = transport?.openedSessions?.size ?: h.channel.count("remoteDesktop.open")
            fun online() {
                transport?.readiness = RemoteChannel.DesktopReadiness.READY
                for (id in 2..3) {
                    transport?.sessions?.value = id
                    runCurrent()
                }
            }
            try {
                c.start()
                assertEquals(0, opens())
                user.lifecycle.currentState = Lifecycle.State.RESUMED
                c.reconnect()
                runCurrent()
                assertEquals(0, opens())
                lock.unlockInternal(null, "Unlock")
                runCurrent()
                observer.refresh()
                assertEquals(1, opens())
                val first = transport?.openedSessions?.single()
                val shift = RemoteDesktopInputEvent.Key("ShiftLeft", RemoteDesktopKeyAction.DOWN)
                if (first != null) {
                    bringToLive(first, if (route == "direct") RemoteDesktopRouteKind.DIRECT else RemoteDesktopRouteKind.P2P)
                    renderVideo(first)
                    c.sendInput(shift)
                    if (route == "retry") {
                        requireNotNull(transport).readiness = RemoteChannel.DesktopReadiness.WAITING
                        first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.P2P))
                        runCurrent()
                    }
                }
                lock.onEnterBackground()
                runCurrent()
                if (first != null) assertTrue(first.sentMessages.contains(
                    RemoteDesktopViewerToHostControl.Input(shift.copy(action = RemoteDesktopKeyAction.UP))))
                user.lifecycle.currentState = Lifecycle.State.CREATED
                if (onlineFirst) online()
                lock.onEnterForeground()
                user.lifecycle.currentState = Lifecycle.State.RESUMED
                approve = false
                lock.unlockInternal(null, "Unlock")
                if (!onlineFirst) online()
                c.reconnect()
                advanceTimeBy(11_000)
                assertEquals(1, opens())
                fun resumes() = first?.sentMessages?.count { it == RemoteDesktopViewerToHostControl.VideoPause(false) }
                    ?: h.channel.pauseCalls.count { !it.second }
                assertEquals(0, resumes())
                if (route == "leave") c.closeAndRelease()
                approve = true
                lock.unlockInternal(null, "Unlock")
                runCurrent()
                observer.refresh()
                runCurrent()
                assertEquals(if (route == "p2p" || route == "retry") 2 else 1, opens())
                assertEquals(if (route == "direct" || route == "rpc") 1 else 0, resumes())
            } finally {
                watch.cancel()
                user.lifecycle.removeObserver(observer)
                h.tearDown()
            }
        }
    }

    @Test
    fun changingAccountOnAnOpenPageEndsTheViewerUntilANewPageHasItsOwnSurface() = runTest {
        for (account in listOf(null, "other")) for (leftFirst in listOf(false, true)) {
            var current = owner
            save()
            val page = RemoteDesktopReturn(owner, { current.account }) { time }
            val h = createHarness(place = page)
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val transport = requireNotNull(h.transport)
                val stream = transport.openedSessions.single()
                bringToLive(stream, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(stream.viewerId)
                    .copy(displays = listOf(side), activeDisplayIndex = 2))
                renderVideo(stream, display = 2)
                page.layout()
                assertEquals(zoom, page.viewport.value)
                if (leftFirst) c.closeAndRelease()
                current = owner.copy(account = account)
                c.reconnect()
                c.checkOwner(current)
                c.visibilityChanged(false) { false }
                transport.sessions.value = 2
                runCurrent()
                assertTrue(stream.isClosed)
                assertFalse(c.decoder.hasSurface)
                assertEquals(1, transport.openedSessions.size)
                if (!leftFirst) {
                    assertEquals(RemoteDesktopSessionUiState.Phase.Closed("account_changed"), c.uiState.value.phase)
                    assertFalse(c.uiState.value.hasCurrentPicture)
                    assertNull(page.shown)
                    assertNull(enter().shown)
                }
                val fresh = createHarness(place = enter(current), attachSurface = false)
                try {
                    fresh.controller.start()
                    runCurrent()
                    val next = requireNotNull(fresh.transport).openedSessions.single()
                    bringToLive(next, RemoteDesktopRouteKind.DIRECT)
                    val surface = RemoteDesktopVideoDecoderTest.FakeSurface()
                    c.decoder.attachDecoderSurface(surface, 1920, 1080)
                    assertFalse(c.decoder.hasSurface)
                    fresh.controller.decoder.attachDecoderSurface(surface, 1920, 1080)
                    renderVideo(next)
                    assertTrue(fresh.controller.decoder.hasSurface)
                    assertTrue(fresh.controller.uiState.value.hasCurrentPicture)
                    assertEquals(1f, fresh.controller.place.viewport.value.zoom)
                    assertTrue(stream.isClosed)
                } finally {
                    fresh.tearDown()
                }
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun returnRequiresTheSamePhoneAccountPairingAndComputerEvenWhenTheScreenIdMatches() {
        for (other in listOf(owner.copy(account = "new"), owner.copy(account = null),
            owner.copy(pairing = Any()), owner.copy(host = "other"))) {
            save()
            assertFresh(enter(other))
            assertFresh(enter())
        }
        val older = enter()
        older.show()
        older.viewport.value = zoom
        enter(owner.copy(host = "other"))
        older.leave(RemoteDesktopQuality.NATIVE)
        assertFresh(enter())
    }

    @Test
    fun expiryStartsWhenThePageClosesAndFailedReopensNeverRenewIt() {
        for (seconds in listOf(299, 300, 301)) {
            save()
            time += 298_000
            enter().leave(RemoteDesktopQuality.AUTO)
            time += (seconds - 298) * 1000
            val back = enter()
            if (seconds >= 300) assertFresh(back) else {
                assertEquals(RemoteDesktopReturn.Screen(side.id, side.index), back.shown)
                assertEquals(RemoteDesktopQuality.CRISP, back.quality)
                assertEquals(1f, back.viewport.value.zoom)
                back.show()
                back.layout()
                assertEquals(zoom, back.viewport.value)
            }
        }
    }

    @Test
    fun displayIdentitySurvivesUnsignedMacIdsAcrossBothOpenFormatsAndRenumbering() {
        for (binary in listOf(true, false)) for (id in listOf(0L, 2147483647L, 2147483648L, 4294967295L, null)) {
            fun parse(index: Int, duplicate: Boolean): List<RemoteDesktopDisplay> {
                val identity = id?.let { """"id":$it,""" }.orEmpty()
                val extra = if (duplicate) """, {${identity}"index":4}""" else ""
                val json = Json.parseToJsonElement("""
                    {"type":"session.ready","viewerId":"test","displays":[
                    {"id":10,"index":1,"primary":true},{${identity}"index":$index}$extra]}
                """).jsonObject
                return if (binary) (RemoteDesktopHostToViewerControl.fromJson(json) as
                    RemoteDesktopHostToViewerControl.SessionReady).displays
                else requireNotNull(RemoteDesktopOpenResult.fromJson(json)).displays
            }
            for (index in 2..3) for (duplicate in listOf(false, true)) {
                val first = enter()
                val screen = parse(index, false)[1]
                assertEquals(id ?: -1L, screen.id)
                first.show(screen)
                first.layout()
                first.viewport.value = zoom
                first.leave(RemoteDesktopQuality.AUTO)
                val next = enter()
                val displays = parse(5 - index, duplicate)
                val (target, _) = next.resolve(displays, 1, true)
                val same = id != null && !duplicate
                assertEquals(if (same) 5 - index else 1, target)
                next.displayed(RemoteDesktopSessionUiState(displays = displays, activeDisplayIndex = target))
                next.layout()
                assertEquals(if (same) zoom else TrackpadViewportState(), next.viewport.value)
            }
        }
    }

    @Test
    fun actualViewerRestoresAfterTheRenumberedScreenRendersAndOnlyOnce() = runTest {
        val first = createHarness(place = enter())
        val initial = first.controller
        try {
            initial.start()
            runCurrent()
            val stream = requireNotNull(first.transport).openedSessions.single()
            bringToLive(stream, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(stream.viewerId)
                .copy(displays = listOf(side), activeDisplayIndex = 2))
            renderVideo(stream, display = 2)
            initial.setQuality(RemoteDesktopQuality.CRISP)
            initial.place.viewport.value = zoom.copy(cursorX = 0.95f, area = TrackpadViewportArea(bottom = 0.7f))
            time += 600_000
        } finally {
            first.tearDown()
        }
        time += 299_000
        val back = enter()
        val h = createHarness(place = back)
        try {
            h.controller.start()
            runCurrent()
            val stream = requireNotNull(h.transport).openedSessions.single()
            assertEquals(RemoteDesktopQuality.CRISP, stream.openParams.quality)
            assertNull(stream.openParams.replaces)
            val moved = side.copy(index = 3, width = 1920, height = 1080)
            bringToLive(stream, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(stream.viewerId)
                .copy(displays = listOf(side.copy(id = 90), moved), activeDisplayIndex = 2))
            renderVideo(stream, display = 2)
            assertFalse(h.controller.uiState.value.canControl)
            assertEquals(TrackpadViewportState(), back.viewport.value)
            renderVideo(stream, display = 3)
            assertTrue(h.controller.uiState.value.canControl)
            assertEquals(1f, back.viewport.value.zoom)
            back.layout()
            assertEquals(zoom, back.viewport.value)
            back.viewport.value = back.viewport.value.withRemoteCursor(0.01f, 0.01f, back.follow)
            back.layout(TrackpadViewportArea(top = -0.1f))
            assertEquals(zoom.panX, back.viewport.value.panX)
            assertEquals(zoom.panY, back.viewport.value.panY)
            back.viewport.value = back.viewport.value.copy(panX = 0.6f)
            back.layout()
            assertEquals(0.6f, back.viewport.value.panX)
            h.controller.screenInput.send(RemoteDesktopInputEvent.MouseMove(0.1, 0.1))
            assertTrue(back.follow)
            assertTrue(back.viewport.value.withRemoteCursor(0f, 0f, back.follow).panX < 0.6f)
            h.controller.selectDisplay(2)
            renderVideo(stream, display = 2)
            back.layout()
            assertEquals(1f, back.viewport.value.zoom)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun reconnectCopyUsesTheCurrentComputerAndOnlyALiveUpdate() {
        assertEquals("正在重新连接", desktopReconnectTitle(true))
        assertEquals("Reconnecting…", desktopReconnectTitle(false))
        val update = HostUpdateTracker(restartSession = HostUpdateTracker.RestartSession("1", startedAtMs = time))
        val host = HostUiState("one", "Studio", updateTracker = update)
        val timeout = time + HostUpdateTracker.DEFAULT_RESTART_TIMEOUT_MS
        assertEquals("Studio 正在更新鱼鱼 Code，装好后会自动接上", host.desktopWait(true, timeout - 1))
        assertEquals("Studio is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes.",
            host.desktopWait(false, timeout - 1))
        assertEquals("Studio 离线了，上线后会自动接上", host.desktopWait(true, timeout))
        assertEquals("Studio is offline. Remote Desktop will reconnect automatically when it’s back online.",
            host.desktopWait(false, timeout))
        val stopping = host.copy(desktopStopping = true)
        assertEquals("Studio 上的鱼鱼 Code 正在退出或重启，回来后会自动接上", stopping.desktopWait(true, time))
        assertEquals("Yuyu Code is quitting or restarting on Studio. Remote Desktop will reconnect automatically when it’s back.",
            stopping.desktopWait(false, time))
        assertNull(stopping.copy(linkVisual = HostLinkVisual.Online).desktopWait(true, time))
        val longName = "Office / ".repeat(15) + "Laptop"
        assertEquals("$longName 离线了，上线后会自动接上", HostUiState("two", longName).desktopWait(true, time))
    }

    @Test
    fun terminalHostRefusalsExplainEitherDisconnectOrderAndOverrideStaleUpdates() = runTest {
        val reasons = mapOf(
            ClosingReason.UPDATE_HOST to "Update Kettu on this computer to connect",
            ClosingReason.UPDATE_CLIENT to "Update Kettu on this device to connect",
            ClosingReason.REMOVED to "Removed on this computer",
            ClosingReason.REJECTED to "Pairing was declined on this computer",
        )
        for ((reason, key) in reasons) for (hostFirst in listOf(true, false)) {
            val h = createHarness()
            val c = h.controller
            try {
                c.start()
                runCurrent()
                val transport = requireNotNull(h.transport)
                val stream = transport.openedSessions.single()
                bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
                renderVideo(stream)
                fun refuse() {
                    h.host.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed(reason)))
                    transport.readiness = RemoteChannel.DesktopReadiness.OVER
                }
                transport.readiness = RemoteChannel.DesktopReadiness.WAITING
                if (hostFirst) refuse()
                stream.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                if (!hostFirst) {
                    assertTrue(c.uiState.value.reconnecting)
                    refuse()
                    advanceTimeBy(1501)
                }
                assertFalse(c.uiState.value.reconnecting)
                val closed = c.uiState.value.phase as RemoteDesktopSessionUiState.Phase.Closed
                val state = h.host.state.value
                val update = HostUpdateTracker(restartSession = HostUpdateTracker.RestartSession("1", startedAtMs = System.currentTimeMillis()))
                assertEquals(YuyuStrings.t(key), localizedClosedReason(closed.reason, state))
                assertEquals(YuyuStrings.t(key), localizedClosedReason(closed.reason, state.copy(updateTracker = update)))
                for (special in listOf("kicked_by_owner", "rd_owner_disconnected", "disabled", "plugin_stopped")) {
                    assertEquals(localizedClosedReason(special, state.copy(closingReason = null)), localizedClosedReason(special, state))
                }
                transport.readiness = RemoteChannel.DesktopReadiness.READY
                transport.sessions.value = 2
                advanceTimeBy(20_000)
                assertEquals(1, transport.openedSessions.size)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun stoppingSurvivesDiallingUntilOnlineThenTheViewerWaitsForAPictureOrTermination() = runTest {
        for (closed in listOf(true, false)) {
            val h = createHarness()
            try {
                val controller = h.controller
                controller.start()
                runCurrent()
                val sessions = requireNotNull(h.transport).openedSessions
                val first = sessions.single()
                bringToLive(first, RemoteDesktopRouteKind.DIRECT)
                renderVideo(first)
                val host = h.host
                host.handleChannelMessage(ChannelMessage.Closing(ClosingReason.STOPPING))
                first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                for (link in listOf(ConnectionState.Offline(), ConnectionState.Connecting, ConnectionState.Reconnecting)) {
                    host.handleChannelMessage(ChannelMessage.State(link))
                    assertTrue(controller.uiState.value.reconnecting)
                    assertTrue(host.state.value.desktopStopping)
                    assertTrue(host.state.value.desktopWait(false, time)!!.contains("quitting or restarting"))
                }
                host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
                assertFalse(host.state.value.desktopStopping)
                assertNull(host.state.value.desktopWait(false, time))
                val next = sessions[1]
                bringToLive(next, RemoteDesktopRouteKind.DIRECT)
                assertTrue(controller.uiState.value.reconnecting)
                if (closed) next.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionClosed(next.viewerId, "rd_owner_disconnected"),
                )) else renderVideo(next)
                runCurrent()
                assertFalse(controller.uiState.value.reconnecting)
                host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
                assertTrue(host.state.value.desktopWait(false, time)!!.contains("offline"))
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun resizedScreenClampsOnlyTheOutOfBoundsCenterAndFitCancelsRestoration() {
        save()
        val back = enter()
        back.show(side.copy(width = 1080, height = 1920))
        val area = TrackpadViewportArea(bottom = 1.4f)
        back.layout(area)
        assertEquals(zoom.copy(area = area).normalized(), back.viewport.value)
        assertTrue(back.viewport.value.panY < zoom.panY)
        assertEquals(zoom.panX, back.viewport.value.panX)
        back.fit()
        back.layout()
        assertEquals(TrackpadViewportState(), back.viewport.value)
    }
}
