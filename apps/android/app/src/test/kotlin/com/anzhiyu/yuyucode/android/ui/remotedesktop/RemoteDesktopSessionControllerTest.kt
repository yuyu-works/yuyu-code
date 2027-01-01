package com.anzhiyu.yuyucode.android.ui.remotedesktop

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.test.resetMain
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.live.ComputerWindowStream
import com.anzhiyu.yuyucode.android.ui.live.WindowState
import com.anzhiyu.yuyucode.android.ui.live.message
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPrivacy
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSessionStats
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.remote.ClientDataLane
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopSessionControllerTest {

    @Test
    fun legacyOpensOmitQualityUntilSelectedAndIgnoreLateReplies() = runTest {
        val opens = mutableListOf<JsonObject>()
        val changes = mutableListOf<JsonElement?>()
        val saved = mutableMapOf<String, Any?>()
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved), false)
        val choice = prefs.qualityChoice("official", DesktopOwner("a", Any(), "one")) { true }
        val first = CompletableDeferred<Unit>()
        val channel = FakeHostChannel()
            .handle("remoteDesktop.open") { _, params ->
                opens.add(params)
                legacyOpen("rpc")
            }.handle("remoteDesktop.setQuality") { count, params ->
                changes.add(params["quality"])
                if (count == 1) first.await()
                params
            }
        val h = createHarness(useBinaryTransport = false, channel = channel, qualityChoice = choice)
        try {
            val c = h.controller
            c.start()
            runCurrent()
            assertFalse("quality" in opens.single())
            c.reconnect()
            runCurrent()
            assertFalse("quality" in opens[1])
            assertTrue(changes.isEmpty())
            c.setQuality(RemoteDesktopQuality.CRISP)
            runCurrent()
            repeat(2) { c.setQuality(RemoteDesktopQuality.AUTO) }
            runCurrent()
            first.complete(Unit)
            runCurrent()
            assertEquals(listOf(JsonPrimitive("crisp"), JsonPrimitive("auto")), changes)
            assertEquals(RemoteDesktopQuality.AUTO, c.uiState.value.quality)
            assertEquals(RemoteDesktopQuality.AUTO, choice.read())
            c.reconnect()
            runCurrent()
            assertEquals(JsonPrimitive("auto"), opens[2]["quality"])
            assertEquals(2, changes.size)
        } finally {
            first.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun aLateAnswerToAnEarlierViewersClaimLeavesTheNewOneViewing() = runTest {
        for (granted in listOf(true, false)) for (takeOver in listOf(true, false)) {
            val answer = CompletableDeferred<Unit>()
            val modes = mutableListOf<JsonElement?>()
            val toasts = mutableListOf<String>()
            suspend fun reply(): JsonElement {
                answer.await()
                if (!granted) throw HostRpcException("internal", "late")
                return buildJsonObject { put("mode", "control") }
            }
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { count, params ->
                    modes.add(params["mode"])
                    buildJsonObject {
                        legacyOpen("rpc$count").forEach { (key, value) -> put(key, value) }
                        put("mode", "view")
                        put("displays", displayTable(sampleSessionReady().displays))
                    }
                }
                .handle("remoteDesktop.takeOver") { _, _ -> reply() }
                .handle("remoteDesktop.setMode") { _, _ -> reply() }
            val h = createHarness(useBinaryTransport = false, channel = channel, onToast = { toasts += it })
            try {
                val c = h.controller
                c.start()
                runCurrent()
                if (takeOver) c.takeOver() else c.requestControl()
                runCurrent()
                assertTrue(c.uiState.value.takingOver)
                c.reconnect()
                runCurrent()
                assertEquals("rpc2", c.uiState.value.viewerId)
                answer.complete(Unit)
                runCurrent()
                assertEquals(RemoteDesktopMode.VIEW, c.uiState.value.mode)
                assertTrue(toasts.isEmpty())
                legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0, viewer = "rpc2")
                legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0, viewer = "rpc2")
                assertTrue(c.uiState.value.hasCurrentPicture)
                assertFalse(c.uiState.value.canControl)
                c.sendInput(RemoteDesktopInputEvent.Text("blocked"))
                runCurrent()
                assertEquals(0, channel.count("remoteDesktop.input"))
                c.reconnect()
                runCurrent()
                assertEquals(JsonPrimitive("view"), modes[2])
            } finally {
                answer.complete(Unit)
                h.tearDown()
            }
        }
    }

    @Test
    fun `a pending node choice ends with the control connection or the live picture`() = runTest {
        for (change in listOf("offline", "resumed", "queued", "asking", "ending", "unchanged")) {
            val answer = CompletableDeferred<Boolean>()
            var showing = false
            val h = createHarness(confirm = {
                showing = true
                try {
                    answer.await()
                } finally {
                    showing = false
                }
            })
            try {
                val transport = requireNotNull(h.transport)
                transport.sessions.value = 1
                h.controller.start()
                runCurrent()
                val viewer = transport.openedSessions.single()
                bringToLive(viewer, RemoteDesktopRouteKind.RD_RELAY)
                renderVideo(viewer)
                var saved = false
                var switched = false
                h.controller.requestNodeSwitch(returning = false, confirm = { current, ask ->
                    if (ask("Second") && current()) saved = true
                    saved
                }) { switched = true }
                runCurrent()
                assertTrue(showing, change)
                when (change) {
                    "offline" -> transport.sessions.value = null
                    "resumed" -> {
                        transport.sessions.value = null
                        transport.sessions.value = 2
                    }
                    "queued" -> {
                        // Dispatch the answer ahead of the connection collector on the same scheduler.
                        answer.complete(true)
                        transport.sessions.value = 2
                    }
                    "asking" -> viewer.emit(RemoteDesktopBinaryInbound.Asking)
                    "ending" -> viewer.deciding = true
                }
                runCurrent()
                if (change in listOf("offline", "resumed", "asking")) assertFalse(showing, change)
                if (change == "offline") transport.sessions.value = 2
                if (!answer.isCompleted) answer.complete(true)
                runCurrent()
                assertEquals(change == "unchanged", saved, change)
                assertEquals(change == "unchanged", switched, change)
                assertFalse(viewer.isClosed, change)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `only matching heartbeat replies update the measured round trip`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val first = requireNotNull(h.transport).openedSessions.single()
            bringToLive(first, RemoteDesktopRouteKind.DIRECT)
            val ping = first.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionPing>().single()
            fun answer(id: Int) = first.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.SessionPong(id, sentAtMs = -999, hostTimeMs = 0),
            ))
            advanceTimeBy(40)
            answer(ping.id + 1)
            runCurrent()
            assertNull(h.controller.uiState.value.displayRttMs)
            answer(ping.id)
            runCurrent()
            assertEquals(40.0, h.controller.uiState.value.displayRttMs)
            advanceTimeBy(5960)
            runCurrent()
            assertTrue(h.controller.uiState.value.poorNetwork)
            assertEquals(4000.0, h.controller.uiState.value.overlayLatencyMs)
            assertEquals(40.0, h.controller.uiState.value.displayRttMs)

            val pings = first.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionPing>()
            advanceTimeBy(140)
            answer(pings.last().id)
            runCurrent()
            assertEquals(70.0, h.controller.uiState.value.displayRttMs)
            assertEquals(70.0, h.controller.uiState.value.overlayLatencyMs)
            advanceTimeBy(500)
            answer(pings[1].id)
            answer(pings.last().id)
            runCurrent()
            assertEquals(70.0, h.controller.uiState.value.displayRttMs)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `unanswered heartbeats leave the round trip unknown unless the host reports one`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.RD_RELAY)
            advanceTimeBy(4000)
            runCurrent()
            val state = h.controller.uiState
            assertNull(state.value.displayRttMs)
            assertFalse(state.value.poorNetwork)
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.SessionStats(RemoteDesktopSessionStats(rttMs = 85.0)),
            ))
            advanceTimeBy(2000)
            runCurrent()
            assertNull(state.value.e2eRttMs)
            assertEquals(85.0, state.value.displayRttMs)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `frame rate uses received frames unless the host reports a valid rate`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val session = sessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            val state = h.controller.uiState
            fun packet(seq: UInt, kind: RemoteDesktopFrameKind, payload: ByteArray) {
                session.emit(RemoteDesktopBinaryInbound.Video(RemoteDesktopVideoPacket(
                    kind = kind, displayIndex = 0, cursorIncluded = true, hardwareEncoded = true,
                    seq = seq, timestampUs = 0uL, width = 1920, height = 1080, payload = payload,
                )))
                runCurrent()
                assertEquals(1, sessions.size)
                assertFalse(session.isClosed)
                assertEquals(session.viewerId, state.value.viewerId)
            }
            fun report(fps: Double) {
                session.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionStats(RemoteDesktopSessionStats(fps = fps)),
                ))
                runCurrent()
            }
            packet(0u, RemoteDesktopFrameKind.CONFIG, buildValidAvcC())
            assertNull(state.value.displayFps)
            packet(1u, RemoteDesktopFrameKind.KEY, buildAvccAccessUnit(64, nalHeader = 0x65))
            advanceTimeBy(500)
            packet(2u, RemoteDesktopFrameKind.DELTA, buildAvccAccessUnit(64, nalHeader = 0x41))
            advanceTimeBy(500)
            packet(3u, RemoteDesktopFrameKind.DELTA, buildAvccAccessUnit(64, nalHeader = 0x41))
            assertEquals(3.0, state.value.displayFps)
            report(29.97)
            assertEquals(29.97, state.value.displayFps)
            for (invalid in listOf(0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
                report(invalid)
                assertEquals(3.0, state.value.displayFps)
            }
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `the same window skips a declined node on resume until manual reconnect`() = runTest {
        val h = createHarness()
        var prompts = 0
        val subscriptions = mutableListOf<(suspend (String) -> Boolean)?>()
        val window = object : ComputerWindowStream(h.host, "session", h.controllerScope, { prompts++; false }) {
            override fun subscribe(approveNode: (suspend (String) -> Boolean)?) {
                subscriptions.add(approveNode)
            }
        }
        try {
            window.start()
            assertFalse(requireNotNull(subscriptions.single())("Harbour"))
            repeat(3) {
                window.stop()
                window.start()
                assertNull(subscriptions[it + 1])
            }
            assertEquals(1, prompts)
            window.reconnect()
            assertFalse(requireNotNull(subscriptions[4])("Harbour"))
            assertEquals(2, prompts)
        } finally {
            window.stop()
            h.tearDown()
        }
    }

    @Test
    fun `declining a node skips it across three automatic returns until manual reconnect`() = runTest {
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        var prompts = 0
        val h = createHarness(confirm = { prompts++; false })
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            assertFalse(requireNotNull(sessions.single().openParams.confirmRdRelay)("Harbour"))
            repeat(3) {
                val current = sessions.last()
                bringToLive(current, RemoteDesktopRouteKind.DIRECT)
                renderVideo(current)
                current.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                advanceTimeBy(10_000)
                runCurrent()
                assertEquals(it + 2, sessions.size)
                assertNull(sessions.last().openParams.confirmRdRelay)
            }
            assertEquals(1, prompts)
            h.controller.reconnect()
            runCurrent()
            assertFalse(requireNotNull(sessions.last().openParams.confirmRdRelay)("Harbour"))
            assertEquals(2, prompts)
        } finally {
            h.tearDown()
            Dispatchers.resetMain()
        }
    }

    @Test
    fun `leaving the viewer cancels a scheduled return`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            bringToLive(sessions.single(), RemoteDesktopRouteKind.DIRECT)
            renderVideo(sessions.single())
            sessions.single().emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            assertEquals(2, sessions.size)
            sessions.last().emit(RemoteDesktopBinaryInbound.Error(HostRpcException("timeout", "")))
            runCurrent()
            h.controller.closeAndRelease()
            advanceTimeBy(60_000)
            assertEquals(2, sessions.size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `a modern computer still enforces the old viewer after RPC fallback`() = runTest {
        var asked: JsonObject? = null
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, params ->
            asked = params
            throw HostRpcException("forbidden", "", reason = "rd_owner_disconnected")
        }
        val h = createHarness(channel = channel)
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            bringToLive(first, RemoteDesktopRouteKind.DIRECT)
            renderVideo(first)
            h.controller.setQuality(RemoteDesktopQuality.CRISP)
            first.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(first.viewerId, RemoteDesktopMode.VIEW, null),
            ))
            first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            val next = sessions.last()
            assertEquals(RemoteDesktopQuality.CRISP, next.openParams.quality)
            next.emit(RemoteDesktopBinaryInbound.FallbackRpc(RemoteDesktopRouteKind.DIRECT, next.openParams.replaces))
            runCurrent()
            assertEquals(JsonPrimitive("crisp"), asked?.get("quality"))
            assertEquals(JsonPrimitive(first.viewerId), asked?.get("replaces"))
            assertEquals(JsonPrimitive("view"), asked?.get("mode"))
            assertNull(asked?.get("takeOver"))
            assertEquals(RemoteDesktopSessionUiState.Phase.Closed("rd_owner_disconnected"), h.controller.uiState.value.phase)
            advanceTimeBy(60_000)
            assertEquals(2, sessions.size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `a host status clears the controlling device once that device has left`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = h.transport!!.openedSessions[0]
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.ModeChanged(
                        viewerId = session.viewerId,
                        mode = RemoteDesktopMode.VIEW,
                        activeController = RemoteDesktopControllerInfo("rd_other", "tablet", "Tablet"),
                    ),
                ),
            )
            runCurrent()
            assertEquals("Tablet", h.controller.uiState.value.activeController?.deviceName)

            h.channel.emit(
                buildJsonObject {
                    put("type", "remoteDesktop.status")
                    put("status", buildJsonObject { put("activeController", JsonNull) })
                },
            )
            runCurrent()
            assertNull(h.controller.uiState.value.activeController)
            assertEquals(RemoteDesktopMode.VIEW, h.controller.uiState.value.mode)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `every way to open a session keeps the host from swapping Ctrl and Command`() = runTest {
        val binary = createHarness()
        try {
            binary.controller.start()
            runCurrent()
            assertEquals(false, binary.transport!!.openedSessions[0].openParams.mapPrimaryModifier)
        } finally {
            binary.tearDown()
        }

        var asked: JsonObject? = null
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, params ->
            asked = params
            legacyOpen("rpc")
        }
        val rpc = createHarness(useBinaryTransport = false, channel = channel)
        try {
            rpc.controller.start()
            runCurrent()
            assertEquals(JsonPrimitive(false), asked?.get("mapPrimaryModifier"))
        } finally {
            rpc.tearDown()
        }
    }

    private fun FakeBinarySession.privacyReady() =
        sampleSessionReady(viewerId, capabilities = listOf("privacy.screen"))

    private fun FakeBinarySession.privacyRequests() =
        sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionSetPrivacy>().map { it.on }

    private fun FakeBinarySession.reportPrivacy(state: RemoteDesktopPrivacy.State, removable: Boolean) {
        emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.PrivacyChanged(state, removable)))
    }

    @Test
    fun `privacy waits five seconds and accepts both late and timely replies`() = runTest {
        val h = createHarness()
        val state = h.controller.uiState
        try {
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = session.privacyReady())
            renderVideo(session)
            val off = state.value.privacy
            assertTrue(off.enabled && !off.selected)
            h.controller.togglePrivacy()
            runCurrent()
            assertEquals(listOf(true), session.privacyRequests())
            assertTrue(state.value.privacy.selected && !state.value.privacy.enabled)
            advanceTimeBy(4_900)
            runCurrent()
            assertTrue(state.value.privacy.selected && !state.value.privacy.enabled)
            advanceTimeBy(100)
            runCurrent()
            assertEquals(off, state.value.privacy)
            assertEquals(listOf(true), session.privacyRequests())

            session.reportPrivacy(RemoteDesktopPrivacy.State.ON, true)
            runCurrent()
            assertTrue(state.value.privacy.selected && state.value.privacy.enabled)
            h.controller.togglePrivacy()
            advanceTimeBy(1_000)
            session.reportPrivacy(RemoteDesktopPrivacy.State.OFF, false)
            runCurrent()
            assertEquals(off, state.value.privacy)

            // The previous deadline must not settle a newer request.
            h.controller.togglePrivacy()
            advanceTimeBy(4_100)
            runCurrent()
            assertTrue(state.value.privacy.selected && !state.value.privacy.enabled)
            assertEquals(listOf(true, false, true), session.privacyRequests())
            advanceTimeBy(900)
            runCurrent()
            assertEquals(off, state.value.privacy)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `a new route reports privacy before video without replaying the old request`() = runTest {
        val h = createHarness()
        val state = h.controller.uiState
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            bringToLive(first, RemoteDesktopRouteKind.DIRECT, ready = first.privacyReady())
            renderVideo(first)
            h.controller.togglePrivacy()
            advanceTimeBy(1_000)
            assertTrue(state.value.privacy.selected && !state.value.privacy.enabled)
            assertEquals(listOf(true), first.privacyRequests())
            first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            assertTrue(first.isClosed)
            assertTrue(state.value.privacy.visible && !state.value.privacy.enabled && !state.value.privacy.selected)
            assertEquals(2, sessions.size)

            val second = sessions.last()
            second.emit(RemoteDesktopBinaryInbound.Control(second.privacyReady()))
            second.reportPrivacy(RemoteDesktopPrivacy.State.FAILED, false)
            runCurrent()
            assertEquals(second.viewerId, state.value.viewerId)
            assertTrue(state.value.reconnecting)
            assertTrue(state.value.privacy.warns && state.value.privacy.enabled)
            assertTrue(second.privacyRequests().isEmpty())
            second.emit(
                RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.LIVE, RemoteDesktopRouteKind.P2P),
            )
            runCurrent()
            renderVideo(second)
            assertEquals(RemoteDesktopRouteKind.P2P, state.value.routeKind)
            assertFalse(state.value.reconnecting)
            assertTrue(state.value.privacy.warns)
            assertTrue(second.privacyRequests().isEmpty())

            // Only this explicit retry may travel on the new route.
            h.controller.togglePrivacy()
            advanceTimeBy(4_100)
            runCurrent()
            assertEquals(listOf(true), second.privacyRequests())
            assertTrue(state.value.privacy.warns && state.value.privacy.selected && !state.value.privacy.enabled)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `what the computer takes is what it last said for this connection`() = runTest {
        val h = createHarness()
        val clicks = listOf("later", "input.clicks")
        fun takesClicks() = h.controller.uiState.value.takesClicks
        try {
            h.controller.start()
            runCurrent()
            assertFalse(takesClicks())
            val first = h.transport!!.openedSessions[0]
            bringToLive(first, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(first.viewerId, capabilities = clicks))
            assertTrue(takesClicks())

            // The computer's side was replaced by another version while the connection stayed.
            first.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady(first.viewerId)))
            runCurrent()
            assertFalse(takesClicks())
            first.emit(RemoteDesktopBinaryInbound.Control(sampleSessionReady(first.viewerId, capabilities = clicks)))
            runCurrent()
            assertTrue(takesClicks())

            h.controller.reconnect()
            runCurrent()
            assertFalse(takesClicks(), "it has not said so again")
            val second = h.transport.openedSessions[1]
            bringToLive(second, RemoteDesktopRouteKind.DIRECT)
            assertFalse(takesClicks())

            h.controller.reconnect()
            runCurrent()
            val third = h.transport.openedSessions[2]
            bringToLive(third, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(third.viewerId, capabilities = clicks))
            assertTrue(takesClicks())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `the display in the picture is the one the computer or this device last chose`() = runTest {
        fun display(index: Int, width: Int) =
            RemoteDesktopDisplay(id = index + 7L, index = index, name = "", width = width, height = 1080, scaleFactor = 2.0)
        val h = createHarness()
        fun shown() = h.controller.uiState.value.activeDisplay?.width
        try {
            h.controller.start()
            runCurrent()
            assertNull(shown())
            val session = h.transport!!.openedSessions[0]
            val both = listOf(display(index = 1, width = 2560), display(index = 0, width = 3840))
            bringToLive(
                session, RemoteDesktopRouteKind.DIRECT,
                ready = sampleSessionReady(session.viewerId).copy(displays = both, activeDisplayIndex = 0),
            )
            assertEquals(3840, shown())
            h.controller.selectDisplay(1)
            assertEquals(2560, shown())
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.DisplaysChanged(listOf(display(index = 1, width = 1920)), activeDisplayIndex = 1),
                ),
            )
            runCurrent()
            assertEquals(1920, shown())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `without a data lane it says so as the session opens`() = runTest {
        for (names in listOf(listOf("input.clicks"), emptyList())) {
            var request: JsonObject? = null
            val channel = FakeHostChannel().handle("remoteDesktop.open") { _, params ->
                request = params
                buildJsonObject {
                    put("viewerId", "legacy_v1")
                    put("mode", "control")
                    put("displays", buildJsonArray {})
                    put("activeDisplayIndex", 0)
                    put("codec", "h264")
                    put("hardwareEncoder", true)
                    put("width", 1920)
                    put("height", 1080)
                    if (names.isNotEmpty()) put("capabilities", buildJsonArray { names.forEach { add(JsonPrimitive(it)) } })
                }
            }
            val h = createHarness(useBinaryTransport = false, channel = channel)
            try {
                h.controller.start()
                runCurrent()
                assertEquals("legacy_v1", h.controller.uiState.value.viewerId)
                assertFalse("quality" in requireNotNull(request))
                assertEquals(names.isNotEmpty(), h.controller.uiState.value.takesClicks)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `one who only watches sends no input`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = h.transport!!.openedSessions[0]
            fun ready(mode: RemoteDesktopMode) = sampleSessionReady(session.viewerId, mode, listOf("input.clicks"))
            fun TestScope.sendAll(): List<RemoteDesktopInputEvent> {
                val events = RemoteDesktopMouseAction.entries.map {
                    RemoteDesktopInputEvent.MouseButton(RemoteDesktopMouseButton.LEFT, it, clicks = 1)
                } + RemoteDesktopInputEvent.MouseMoveRel(4.0, 0.0)
                events.forEach(h.controller::sendInput)
                advanceTimeBy(100)
                return events
            }
            fun inputs() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }

            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = ready(RemoteDesktopMode.VIEW))
            renderVideo(session)
            sendAll()
            assertEquals(emptyList<RemoteDesktopInputEvent>(), inputs())

            session.emit(RemoteDesktopBinaryInbound.Control(ready(RemoteDesktopMode.CONTROL)))
            runCurrent()
            assertEquals(sendAll(), inputs())
        } finally {
            h.tearDown()
        }
    }

    // ==================== Defect 1: Background Disconnect Recovery ====================

    @Test
    fun `connecting pause then background Closed then resume triggers reconnect instead of staying stuck`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            assertEquals(1, h.transport!!.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)

            // Pause while still Connecting.
            h.controller.setLifecyclePaused(true)
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)
            assertTrue(h.transport.openedSessions[0].sentMessages.isEmpty())

            // Session disconnects while backgrounded.
            h.transport.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = RemoteDesktopRouteKind.DIRECT,
                ),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)
            assertEquals(1, h.transport.openedSessions.size)

            // Resume -> MUST reconnect and open a fresh session.
            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertTrue(h.transport.openedSessions[1].openParams.bypassP2pBackoff)
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)

            bringToLive(h.transport.openedSessions[1], RemoteDesktopRouteKind.DIRECT)
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `ConnectingP2p pause then background Closed then resume triggers reconnect`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.ConnectingP2p, h.controller.uiState.value.phase)

            h.controller.setLifecyclePaused(true)
            h.transport!!.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = null,
                ),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.ConnectingP2p, h.controller.uiState.value.phase)

            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.ConnectingP2p, h.controller.uiState.value.phase)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `Reconnecting with active openSession pause then background Closed then resume reconnects`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.P2P)
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)

            // Drop P2P -> reopen immediately.
            h.transport.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = RemoteDesktopRouteKind.P2P,
                ),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)

            // The last successful route stays visible.
            advanceTimeBy(1_500L)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertEquals(RemoteDesktopRouteKind.P2P, h.controller.uiState.value.routeKind)
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)

            // Pause during attempt #1, then attempt #1 closes in background.
            h.controller.setLifecyclePaused(true)
            h.transport.openedSessions[1].emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = null,
                ),
            )
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)

            // Resume -> MUST reconnect instead of staying stuck in Reconnecting.
            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(3, h.transport.openedSessions.size)
            assertTrue(h.transport.openedSessions[2].openParams.bypassP2pBackoff)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `connecting pause then background retryable Error then resume triggers reconnect`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            h.controller.setLifecyclePaused(true)

            // Transient ICE error while backgrounded (e.g. Android suspends background UDP).
            h.transport!!.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Error(
                    ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.ICE_FAILED),
                ),
            )
            runCurrent()
            // Must NOT immediately flip to Restricted while backgrounded.
            assertEquals(RemoteDesktopSessionUiState.Phase.ConnectingP2p, h.controller.uiState.value.phase)

            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.ConnectingP2p, h.controller.uiState.value.phase)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `pause during pending retry cancels background timer and reconnects cleanly on resume`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.P2P)

            h.transport.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = RemoteDesktopRouteKind.P2P,
                ),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)
            assertEquals(2, h.transport.openedSessions.size)

            // A second drop puts the next attempt on the one-second timer.
            h.transport.openedSessions[1].emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.P2P))
            runCurrent()
            advanceTimeBy(500L)
            h.controller.setLifecyclePaused(true)

            // Even after waiting well past all backoff windows in background, no dial starts.
            advanceTimeBy(15_000L)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)

            // Resume -> immediately reconnects cleanly.
            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(3, h.transport.openedSessions.size)
            assertTrue(h.transport.openedSessions[2].openParams.bypassP2pBackoff)

            bringToLive(h.transport.openedSessions[2], RemoteDesktopRouteKind.P2P)
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `pause during Live P2P closes P2P connections and reconnects on resume`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            val first = h.transport!!.openedSessions[0]
            bringToLive(first, RemoteDesktopRouteKind.P2P)

            h.controller.setLifecyclePaused(true)
            assertEquals(RemoteDesktopSessionUiState.Phase.Paused, h.controller.uiState.value.phase)
            assertTrue(first.isClosed)
            assertTrue(first.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoPause(true)))
            assertEquals(1, h.transport.closeP2pCount.get())

            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertTrue(h.transport.openedSessions[1].openParams.bypassP2pBackoff)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `background explicit SessionClosed or terminal Error does NOT auto-reconnect on resume`() = runTest {
        // Case A: explicit host SessionClosed while paused.
        val h1 = createHarness()
        try {
            h1.controller.start()
            runCurrent()
            bringToLive(h1.transport!!.openedSessions.single(), RemoteDesktopRouteKind.DIRECT)
            h1.controller.setLifecyclePaused(true)
            h1.transport!!.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionClosed(viewerId = "rd_test_1", reason = "disabled"),
                ),
            )
            // Even if a buffered Closed arrives right after, it must be ignored after teardown.
            h1.transport.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Closed(reason = null, transportDropped = true, routeKind = RemoteDesktopRouteKind.DIRECT),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Closed("disabled"), h1.controller.uiState.value.phase)

            h1.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(1, h1.transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Closed("disabled"), h1.controller.uiState.value.phase)
        } finally {
            h1.tearDown()
        }

        // Case B: terminal forbidden Error while paused.
        val h2 = createHarness()
        try {
            h2.controller.start()
            runCurrent()
            bringToLive(h2.transport!!.openedSessions.single(), RemoteDesktopRouteKind.DIRECT)
            h2.controller.setLifecyclePaused(true)
            h2.transport!!.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Error(HostRpcException("forbidden", "Permission denied")),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed("Permission denied"), h2.controller.uiState.value.phase)

            h2.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(1, h2.transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed("Permission denied"), h2.controller.uiState.value.phase)
        } finally {
            h2.tearDown()
        }

        // Case C: already Failed before pause does not reconnect on resume.
        val h3 = createHarness()
        try {
            h3.controller.start()
            runCurrent()
            h3.transport!!.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Error(HostRpcException("unavailable", "Host unreachable")),
            )
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed("Host unreachable"), h3.controller.uiState.value.phase)

            h3.controller.setLifecyclePaused(true)
            h3.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(1, h3.transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed("Host unreachable"), h3.controller.uiState.value.phase)
        } finally {
            h3.tearDown()
        }
    }

    @Test
    fun `connecting pause cancels the dial and ignores a late LIVE until a fresh foreground attempt`() = runTest {
        for (blocked in listOf(false, true)) {
            val h = createHarness(blockedRdRelay = blocked)
            try {
                h.controller.start()
                runCurrent()
                val transport = requireNotNull(h.transport)
                val first = transport.openedSessions.single()
                val phase = if (blocked) RemoteDesktopSessionUiState.Phase.ConnectingP2p
                    else RemoteDesktopSessionUiState.Phase.Connecting
                advanceTimeBy(100)
                h.controller.setLifecyclePaused(true)
                assertTrue(first.isClosed)
                assertEquals(1, transport.closeP2pCount.get())
                bringToLive(first, RemoteDesktopRouteKind.DIRECT)
                advanceTimeBy(30_000)
                runCurrent()
                assertEquals(1, transport.openedSessions.size)
                assertEquals(phase, h.controller.uiState.value.phase)
                assertTrue(first.sentMessages.isEmpty())
                h.controller.setLifecyclePaused(false)
                runCurrent()
                assertEquals(2, transport.openedSessions.size)
                val next = transport.openedSessions.last()
                assertTrue(next.openParams.bypassP2pBackoff)
                assertEquals(first.viewerId, next.openParams.replaces)
                assertEquals(phase, h.controller.uiState.value.phase)
                assertNull(h.controller.uiState.value.viewerId)
                bringToLive(next, RemoteDesktopRouteKind.DIRECT)
                assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
                assertEquals(next.viewerId, h.controller.uiState.value.viewerId)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `Paused with live binarySession then resume transitions to Live with VideoPause(false) and keyframe`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val session = h.transport!!.openedSessions[0]
            bringToLive(session, RemoteDesktopRouteKind.LAN_DIRECT)
            session.sentMessages.clear()

            h.controller.setLifecyclePaused(true)
            assertEquals(RemoteDesktopSessionUiState.Phase.Paused, h.controller.uiState.value.phase)
            assertEquals(listOf(RemoteDesktopViewerToHostControl.VideoPause(true)), session.sentMessages.toList())
            session.sentMessages.clear()

            h.controller.setLifecyclePaused(false)
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
            assertEquals(
                listOf(
                    RemoteDesktopViewerToHostControl.VideoPause(false),
                    RemoteDesktopViewerToHostControl.VideoRequestKeyframe,
                ),
                session.sentMessages.toList(),
            )
            assertEquals(1, h.transport.openedSessions.size)
        } finally {
            h.tearDown()
        }
    }

    // ==================== Defect 3: P2P Auto-Reconnect Backoff Across Transient Errors ====================

    @Test
    fun `all routes keep the last picture and back off beyond three failed opens`() = runTest {
        for (route in listOf(RemoteDesktopRouteKind.P2P, RemoteDesktopRouteKind.RD_RELAY, RemoteDesktopRouteKind.DIRECT)) {
            val h = createHarness()
            try {
                h.controller.start()
                runCurrent()
                val sessions = requireNotNull(h.transport).openedSessions
                val first = sessions.single()
                bringToLive(first, route, ready = sampleSessionReady(first.viewerId, RemoteDesktopMode.VIEW))
                renderVideo(first)
                first.emit(RemoteDesktopBinaryInbound.Closed(null, true, route))
                runCurrent()
                assertEquals(2, sessions.size)
                for ((index, wait) in listOf(1, 2, 4, 8, 10, 10).withIndex()) {
                    val current = sessions.last()
                    assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)
                    assertTrue(h.controller.uiState.value.hasRenderedVideo)
                    assertEquals(route, h.controller.uiState.value.routeKind)
                    assertEquals(route, current.openParams.lastRoute)
                    assertEquals(RemoteDesktopMode.VIEW, current.openParams.mode)
                    assertFalse(current.openParams.takeOver)
                    assertEquals(first.viewerId, current.openParams.replaces)
                    assertTrue(current.sentMessages.isEmpty())
                    val error = if (index % 2 == 0) HostRpcException("unavailable", "Temporary failure")
                        else ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.ICE_FAILED)
                    current.emit(RemoteDesktopBinaryInbound.Error(error))
                    runCurrent()
                    advanceTimeBy(wait * 1000L)
                    assertEquals(index + 2, sessions.size)
                    runCurrent()
                    assertEquals(index + 3, sessions.size)
                }
                bringToLive(sessions.last(), route)
                assertTrue(h.controller.uiState.value.reconnecting)
                renderVideo(sessions.last())
                assertFalse(h.controller.uiState.value.reconnecting)
                assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `probing retains the picture and only a manual open follows an owner disconnect`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            bringToLive(first, RemoteDesktopRouteKind.RD_RELAY)
            renderVideo(first)
            first.emit(RemoteDesktopBinaryInbound.Asking)
            runCurrent()
            assertTrue(h.controller.uiState.value.reconnecting)
            assertTrue(h.controller.uiState.value.hasRenderedVideo)
            first.emit(RemoteDesktopBinaryInbound.Closed("rd_owner_disconnected", false, RemoteDesktopRouteKind.RD_RELAY))
            runCurrent()
            h.controller.setLifecyclePaused(true)
            h.controller.setLifecyclePaused(false)
            advanceTimeBy(60_000)
            assertEquals(1, sessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Closed("rd_owner_disconnected"), h.controller.uiState.value.phase)
            h.controller.reconnect()
            runCurrent()
            assertEquals(2, sessions.size)
            assertNull(sessions.last().openParams.replaces)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `P2P reconnect immediately stops on terminal permission_denied forbidden or official-relay restriction Errors`() = runTest {
        val terminalErrors = listOf(
            HostRpcException("permission_denied", "Screen Recording permission revoked"),
            HostRpcException("forbidden", "Account removed"),
            ClientDataLane.officialRelayRestrictedError(p2pReason = null),
            ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.UNSUPPORTED),
            ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.SYMMETRIC_NAT),
            ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.UDP_BLOCKED),
            ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.RATE_LIMITED, retryAfterMs = 30_000),
        )

        for (terminalError in terminalErrors) {
            val h = createHarness(blockedRdRelay = true)
            try {
                h.controller.start()
                runCurrent()
                bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.P2P)

                h.transport.openedSessions[0].emit(
                    RemoteDesktopBinaryInbound.Closed(
                        reason = null,
                        transportDropped = true,
                        routeKind = RemoteDesktopRouteKind.P2P,
                    ),
                )
                runCurrent()

                // First retry attempt receives a terminal error.
                advanceTimeBy(1_500L)
                runCurrent()
                assertEquals(2, h.transport.openedSessions.size)
                h.transport.openedSessions[1].emit(RemoteDesktopBinaryInbound.Error(terminalError))
                runCurrent()

                if (terminalError.isOfficialRelayRestricted) {
                    val phase = h.controller.uiState.value.phase as? RemoteDesktopSessionUiState.Phase.Restricted
                    assertTrue(phase != null, "Expected Restricted for ${terminalError.code}/${terminalError.p2pReason}")
                    assertEquals(terminalError.p2pReason, phase!!.p2pReason)
                } else {
                    assertEquals(
                        RemoteDesktopSessionUiState.Phase.Failed(terminalError.message),
                        h.controller.uiState.value.phase,
                    )
                }

                // Must NOT schedule any further attempts.
                advanceTimeBy(30_000L)
                runCurrent()
                assertEquals(2, h.transport.openedSessions.size)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `an owner close queued before pause survives teardown and prevents resume`() = runTest {
        for (live in listOf(false, true)) {
            val h = createHarness()
            try {
                h.controller.start()
                runCurrent()
                val sessions = requireNotNull(h.transport).openedSessions
                val session = sessions.single()
                if (live) {
                    bringToLive(session, RemoteDesktopRouteKind.P2P)
                    renderVideo(session)
                }
                session.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionClosed(session.viewerId, "rd_owner_disconnected"),
                ))
                // The reader has the decision, but the main dispatcher has not run yet.
                h.controller.setLifecyclePaused(true)
                runCurrent()
                h.controller.setLifecyclePaused(false)
                advanceTimeBy(30_000)
                runCurrent()
                assertEquals(RemoteDesktopSessionUiState.Phase.Closed("rd_owner_disconnected"), h.controller.uiState.value.phase)
                assertFalse(h.controller.uiState.value.reconnecting)
                assertEquals(1, sessions.size)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `Reconnecting pause cancels the attempt and resumes once with the same picture and claim`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.P2P)

            renderVideo(h.transport.openedSessions[0])
            h.transport.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Closed(
                    reason = null,
                    transportDropped = true,
                    routeKind = RemoteDesktopRouteKind.P2P,
                ),
            )
            runCurrent()
            advanceTimeBy(1_500L)
            runCurrent()
            val attempt1 = h.transport.openedSessions[1]
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)

            attempt1.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(attempt1.viewerId, RemoteDesktopMode.VIEW, null),
            ))
            h.controller.setLifecyclePaused(true)
            runCurrent()
            assertTrue(attempt1.isClosed)
            advanceTimeBy(30_000)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)
            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(3, h.transport.openedSessions.size)
            val params = h.transport.openedSessions.last().openParams
            assertEquals(attempt1.viewerToReplace, params.replaces)
            assertEquals(RemoteDesktopMode.VIEW, params.mode)
            assertFalse(params.takeOver)
            assertTrue(h.controller.uiState.value.hasRenderedVideo)
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun onlineGenerationWakesOnlyAnInterruptedViewerEvenAfterFiveMinutes() = runTest {
        for (seconds in listOf(59L, 61L, 120L, 301L)) for (mainFirst in listOf(true, false)) {
            val h = createHarness()
            try {
                val transport = requireNotNull(h.transport)
                val sessions = transport.openedSessions
                transport.sessions.value = 1
                h.controller.start()
                runCurrent()
                val first = sessions.single()
                bringToLive(first, RemoteDesktopRouteKind.DIRECT)
                renderVideo(first)
                transport.sessions.value = 2 // A resumed main connection can skip the offline event.
                runCurrent()
                assertEquals(1, sessions.size)
                transport.readiness = RemoteChannel.DesktopReadiness.WAITING
                if (mainFirst) transport.sessions.value = null
                runCurrent()
                first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                if (!mainFirst) transport.sessions.value = null
                advanceTimeBy(seconds * 1_000)
                assertEquals(1, sessions.size)
                transport.readiness = RemoteChannel.DesktopReadiness.READY
                transport.sessions.value = 3
                runCurrent()
                assertEquals(2, sessions.size)
                transport.sessions.value = 4
                runCurrent()
                bringToLive(sessions[1], RemoteDesktopRouteKind.DIRECT)
                renderVideo(sessions[1])
                advanceTimeBy(2_000)
                assertEquals(2, sessions.size)
                assertTrue(h.controller.uiState.value.hasCurrentPicture)
                h.controller.closeAndRelease()
                transport.sessions.value = 5
                advanceTimeBy(10_001)
                assertEquals(2, sessions.size)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `a cut before the first picture waits for the session and retries only once when it returns`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            val transport = requireNotNull(h.transport)
            transport.readiness = RemoteChannel.DesktopReadiness.WAITING
            transport.openedSessions.single().emit(RemoteDesktopBinaryInbound.Closed(null, true, null))
            runCurrent()
            advanceTimeBy(5_000)
            assertEquals(1, transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Reconnecting, h.controller.uiState.value.phase)
            transport.readiness = RemoteChannel.DesktopReadiness.READY
            transport.sessions.value = 2
            runCurrent()
            assertEquals(2, transport.openedSessions.size)
            bringToLive(transport.openedSessions.last(), RemoteDesktopRouteKind.DIRECT)
            renderVideo(transport.openedSessions.last())
            advanceTimeBy(5_000)
            assertEquals(2, transport.openedSessions.size)
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `initial connect transient Error fails immediately without P2P backoff`() = runTest {
        val h = createHarness(blockedRdRelay = true)
        try {
            h.controller.start()
            runCurrent()
            h.transport!!.openedSessions[0].emit(
                RemoteDesktopBinaryInbound.Error(
                    ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.ICE_FAILED),
                ),
            )
            runCurrent()
            val restricted = h.controller.uiState.value.phase as? RemoteDesktopSessionUiState.Phase.Restricted
            assertTrue(restricted != null)
            assertEquals(P2pFailureReason.ICE_FAILED, restricted!!.p2pReason)

            advanceTimeBy(30_000L)
            runCurrent()
            assertEquals(1, h.transport.openedSessions.size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `isRetryableTransientError classifies transient vs terminal errors accurately`() {
        assertTrue(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("unavailable", "dial failed")))
        assertTrue(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("timeout", "lane.ack timeout")))
        assertTrue(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("host_offline", "offline")))
        assertTrue(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("busy", "busy")))
        assertTrue(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.ICE_FAILED),
            ),
        )
        assertTrue(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.TIMEOUT),
            ),
        )
        assertTrue(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.CLOSED),
            ),
        )

        assertFalse(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("forbidden", "forbidden")))
        assertFalse(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("permission_denied", "no perms")))
        assertFalse(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("unauthorized", "bad token")))
        assertFalse(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("unsupported", "unsupported")))
        assertFalse(RemoteDesktopSessionController.isRetryableTransientError(HostRpcException("disabled", "disabled")))
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                HostRpcException("internal", "denied", reason = "permission_lost"),
            ),
        )
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = null),
            ),
        )
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.UNSUPPORTED),
            ),
        )
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.SYMMETRIC_NAT),
            ),
        )
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.UDP_BLOCKED),
            ),
        )
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(p2pReason = P2pFailureReason.RATE_LIMITED, retryAfterMs = 10_000),
            ),
        )
    }

    // ==================== Host Notices ====================

    @Test
    fun `an unknown notice shows none of the sent text and leaves by itself`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.DIRECT)

            notify(h, "from_a_newer_host", "Sent by the program.")
            val shown = h.controller.uiState.value.noticeMessage
            assertFalse(shown.isNullOrBlank())
            assertFalse(shown!!.contains("Sent by the program.") || shown.contains("from_a_newer_host"))

            advanceTimeBy(9_999L)
            runCurrent()
            assertEquals("from_a_newer_host", h.controller.uiState.value.noticeCode)
            advanceTimeBy(1L)
            runCurrent()
            assertNull(h.controller.uiState.value.noticeCode)
            assertNull(h.controller.uiState.value.noticeMessage)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `the end of an unknown notice leaves later notices alone`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.DIRECT)

            // A known one takes its place and outlives the 10 s unknown-notice timer until ended.
            notify(h, "from_a_newer_host", "Sent by the program.")
            notify(h, "display_waiting", "Sent by the program.")
            advanceTimeBy(11_000L)
            runCurrent()
            assertEquals("display_waiting", h.controller.uiState.value.noticeCode)
            notify(h, "from_a_newer_host", "Sent by the program.")
            assertEquals("display_waiting", h.controller.uiState.value.noticeCode)
            notify(h, "display_ready")
            assertNull(h.controller.uiState.value.noticeCode)
            renderVideo(h.transport.openedSessions[0])

            // Closed by hand and sent again, it has its whole time.
            notify(h, "from_a_newer_host", "Sent by the program.")
            advanceTimeBy(6_000L)
            h.controller.dismissNotice()
            notify(h, "from_a_newer_host", "Sent by the program.")
            advanceTimeBy(6_000L)
            runCurrent()
            assertEquals("from_a_newer_host", h.controller.uiState.value.noticeCode)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aLockWaitsForResumeAndAFreshPictureFromTheCurrentViewer() = runTest {
        val h = createHarness()
        val c = h.controller
        val page = RemoteDesktopFocusTest.Page(c)
        try {
            page.resume()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            repeat(2) { attempt ->
                val stream = sessions.last()
                bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
                renderVideo(stream)
                assertTrue(c.uiState.value.canControl)
                page.pause()
                val cutoff = if (attempt == 0) 200L else 3L
                stream.emit(RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.Notice("screen_locked", "", cutoff)))
                runCurrent()
                assertFalse(c.uiState.value.canControl)
                advanceTimeBy(2_000)
                fun requests() = stream.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
                assertEquals(0, requests())
                page.resume()
                runCurrent()
                assertEquals(1, requests())
                sendVideoPacket(stream, RemoteDesktopFrameKind.CONFIG, cutoff.toUInt() + 1u)
                sendVideoPacket(stream, RemoteDesktopFrameKind.KEY, cutoff.toUInt() + 2u)
                assertTrue(c.uiState.value.canControl)
                if (attempt == 0) {
                    c.reconnect()
                    runCurrent()
                    assertEquals(2, sessions.size)
                }
            }
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun legacyLockKeepsTheUnsignedCaptureBoundaryThroughUnlock() = runTest {
        val receipts = mutableListOf<String>()
        val channel = FakeHostChannel()
            .handle("remoteDesktop.open") { _, _ -> legacyOpen("rpc") }
            .handle("remoteDesktop.ack") { _, params -> receipts.add(params["seq"].toString()); JsonNull }
        val h = createHarness(useBinaryTransport = false, channel = channel)
        try {
            val c = h.controller
            c.start()
            runCurrent()
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, 1, 0)
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, 2, 0)
            assertTrue(c.uiState.value.canControl)
            for (code in listOf("screen_locked", "screen_unlocked")) {
                channel.emit(buildJsonObject {
                    put("type", "remoteDesktop.notice")
                    put("viewerId", "rpc")
                    put("code", code)
                    if (code == "screen_locked") put("afterSeq", 2147483648L)
                })
                runCurrent()
            }
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, Int.MAX_VALUE, 0)
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, Int.MIN_VALUE, 0)
            assertFalse(c.uiState.value.canControl)
            assertTrue("2147483648" in receipts)
            legacyPacket(channel, RemoteDesktopFrameKind.CONFIG, Int.MIN_VALUE + 1, 0)
            legacyPacket(channel, RemoteDesktopFrameKind.KEY, Int.MIN_VALUE + 2, 0)
            assertTrue(c.uiState.value.canControl)
            assertNull(c.uiState.value.noticeCode)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun aLockCoversLateDrawsAndUnlockStillNeedsAFreshPicture() = runTest {
        val pending = ArrayDeque<() -> Unit>()
        var defer = false
        val h = createHarness(mainExecutor = { if (defer) pending.addLast(it) else it() })
        try {
            val c = h.controller
            c.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            renderVideo(session)
            assertTrue(c.uiState.value.canControl)
            defer = true
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 3u)
            notify(h, "screen_locked")
            assertFalse(c.uiState.value.hasRenderedVideo)
            assertFalse(c.uiState.value.noticeMessage.isNullOrBlank())
            fun requests() = session.sentMessages.count { it === RemoteDesktopViewerToHostControl.VideoRequestKeyframe }
            assertEquals(1, requests())
            assertTrue(pending.isNotEmpty())
            while (pending.isNotEmpty()) pending.removeFirst().invoke()
            assertFalse(c.uiState.value.canControl)
            advanceTimeBy(1_501)
            assertEquals(2, requests())
            defer = false
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 4u)
            assertFalse(c.uiState.value.hasRenderedVideo)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 5u)
            assertTrue(c.uiState.value.canControl)
            assertNull(c.uiState.value.noticeCode)
            assertTrue(c.uiState.value.hostWait.locked)
            notify(h, "screen_locked")
            assertFalse(c.uiState.value.canControl)
            notify(h, "screen_unlocked")
            assertFalse(c.uiState.value.hasRenderedVideo)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 6u)
            assertTrue(c.uiState.value.canControl)
            assertFalse(c.uiState.value.hostWait.locked)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `a picture takes away the wait for it and nothing else`() {
        val live = RemoteDesktopSessionUiState(hasRenderedVideo = true)
        // The computer says no end of the wait, and the picture was there before it.
        val shown = live.copy(noticeCode = "display_waiting", noticeMessage = "Waiting").withPicture()
        assertNull(shown.noticeCode)
        assertNull(shown.noticeMessage)
        val locked = live.copy(noticeCode = "screen_locked", noticeMessage = "Locked")
        assertEquals(live, locked.withPicture())
        // A computer that sends no notices: a picture changes nothing.
        assertEquals(live, live.withPicture())
        assertEquals(live, RemoteDesktopSessionUiState().withPicture())
    }

    @Test
    fun `a computer that sends no notice of a wait shows none`() = runTest {
        val h = createHarness()
        try {
            h.controller.start()
            runCurrent()
            bringToLive(h.transport!!.openedSessions[0], RemoteDesktopRouteKind.DIRECT)
            advanceTimeBy(30_000L)
            runCurrent()
            assertNull(h.controller.uiState.value.noticeCode)
            assertNull(h.controller.uiState.value.noticeMessage)
        } finally {
            h.tearDown()
        }
    }

    // ==================== Legacy RPC Lifecycle Parity ====================

    @Test
    fun `closing before the channel is online skips legacy open and closing after send releases it once`() = runTest {
        for (closeBeforeOnline in listOf(true, false)) {
            val reply = CompletableDeferred<JsonElement>()
            val closed = mutableListOf<JsonElement?>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { _, _ -> reply.await() }
                .handle("remoteDesktop.close") { _, params ->
                    closed.add(params["viewerId"])
                    JsonNull
                }
            val h = createHarness(channel = channel)
            try {
                val transport = requireNotNull(h.transport)
                h.controller.start()
                runCurrent()
                transport.connectionState.value = ConnectionState.Reconnecting
                transport.openedSessions.single().emit(RemoteDesktopBinaryInbound.FallbackRpc(RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                assertEquals(0, channel.count("remoteDesktop.open"))

                if (closeBeforeOnline) h.controller.closeAndRelease()
                transport.connectionState.value = ConnectionState.Online
                runCurrent()
                assertEquals(if (closeBeforeOnline) 0 else 1, channel.count("remoteDesktop.open"))
                if (!closeBeforeOnline) h.controller.closeAndRelease()
                reply.complete(legacyOpen("late"))
                runCurrent()
                if (closeBeforeOnline) assertTrue(closed.isEmpty())
                else assertEquals(listOf(JsonPrimitive("late")), closed)
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `channel failure while waiting for legacy open leaves the connecting phase`() = runTest {
        val failure = HostRpcException("offline", "Host is offline.", reason = HostRpcException.REASON_HOST_OFFLINE)
        val channel = FakeHostChannel().handle("remoteDesktop.open") { _, _ -> throw failure }
        val h = createHarness(channel = channel)
        try {
            val transport = requireNotNull(h.transport)
            h.controller.start()
            runCurrent()
            transport.connectionState.value = ConnectionState.Connecting
            transport.openedSessions.single().emit(RemoteDesktopBinaryInbound.FallbackRpc(RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)
            assertEquals(0, channel.count("remoteDesktop.open"))

            transport.connectionState.value = ConnectionState.Failed()
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Failed(failure.message), h.controller.uiState.value.phase)
            assertEquals(1, channel.count("remoteDesktop.open"))
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `a late legacy open closes only the orphan once after pause or page disposal`() = runTest {
        for (dispose in listOf(false, true)) {
            val first = CompletableDeferred<JsonElement>()
            val closed = mutableListOf<JsonElement?>()
            val channel = FakeHostChannel()
                .handle("remoteDesktop.open") { call, _ -> if (call == 1) first.await() else legacyOpen("new") }
                .handle("remoteDesktop.close") { _, params ->
                    closed.add(params["viewerId"])
                    JsonNull
                }
            val h = createHarness(useBinaryTransport = false, channel = channel)
            try {
                h.controller.start()
                runCurrent()
                assertEquals(1, channel.count("remoteDesktop.open"))
                if (dispose) {
                    h.controller.closeAndRelease()
                    h.controllerScope.cancel()
                } else {
                    h.controller.setLifecyclePaused(true)
                    h.controller.setLifecyclePaused(false)
                }
                runCurrent()
                assertTrue(closed.isEmpty())
                first.complete(legacyOpen("old"))
                runCurrent()
                assertEquals(listOf(JsonPrimitive("old")), closed)
                assertEquals(if (dispose) null else "new", h.controller.uiState.value.viewerId)
                assertEquals(if (dispose) 1 else 2, channel.count("remoteDesktop.open"))
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun `legacy RPC connecting pause ignores a late failure and resumes once`() = runTest {
        val open1 = CompletableDeferred<JsonElement>()
        val open2 = CompletableDeferred<JsonElement>()
        val channel = FakeHostChannel().handle("remoteDesktop.open") { call, _ ->
            when (call) {
                1 -> open1.await()
                else -> open2.await()
            }
        }
        val h = createHarness(useBinaryTransport = false, channel = channel)
        try {
            h.controller.start()
            runCurrent()
            assertEquals(1, channel.count("remoteDesktop.open"))
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)

            h.controller.setLifecyclePaused(true)
            advanceTimeBy(30_000)
            assertEquals(1, channel.count("remoteDesktop.open"))
            h.controller.setLifecyclePaused(false)
            runCurrent()
            assertEquals(2, channel.count("remoteDesktop.open"))
            open1.completeExceptionally(HostRpcException("unavailable", "Late error"))
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Connecting, h.controller.uiState.value.phase)

            open2.complete(legacyOpen("legacy_v2"))
            runCurrent()
            assertEquals(RemoteDesktopSessionUiState.Phase.Live, h.controller.uiState.value.phase)
            assertEquals("legacy_v2", h.controller.uiState.value.viewerId)
        } finally {
            h.tearDown()
        }
    }

    // ==================== Relay Approval Timeout & Older Host Fallback ====================

    @Test
    fun `approval timeout maps to bilingual headline diagnosis guidance and window message with older host fallback`() {
        val previousLocale = YuyuStrings.currentLocale
        try {
            val timeoutAttempts = DataLaneAttempts(
                direct = DataLaneAttempts.Direct.FILTERED,
                p2p = DataLaneAttempts.P2p.NEGOTIATION_FAILED,
                relay = DataLaneAttempts.Relay.APPROVAL_TIMEOUT,
                nodeName = "Test Node",
            )
            val timeoutPhase = RemoteDesktopSessionUiState.Phase.Restricted(
                attempts = timeoutAttempts,
                p2pReason = P2pFailureReason.ICE_FAILED,
            )
            val oldHostPhase = RemoteDesktopSessionUiState.Phase.Restricted(
                attempts = timeoutAttempts.copy(relay = DataLaneAttempts.Relay.NODE_FAILED),
                p2pReason = P2pFailureReason.ICE_FAILED,
            )

            YuyuStrings.currentLocale = "en"
            assertEquals("Relay node approval timed out", relayRestrictionHeadline(timeoutPhase))
            assertTrue(
                routeDiagnosisText(timeoutPhase)
                    .endsWith("Relay node approval timed out (not approved within 2 minutes)."),
            )
            assertEquals(
                "Tap Retry to reconnect. If a relay node is needed, you’ll be asked again.",
                relayRestrictionGuidance(timeoutPhase),
            )
            assertEquals(
                "Relay node approval timed out (not approved within 2 minutes). Tap Retry to reconnect; if a relay node is needed, you’ll be asked again.",
                WindowState(reason = "relay_approval_timeout").message,
            )
            assertEquals("Couldn't connect to remote desktop", relayRestrictionHeadline(oldHostPhase))
            assertTrue(routeDiagnosisText(oldHostPhase).endsWith("Could not connect to Test Node for video."))
            assertNull(relayRestrictionGuidance(oldHostPhase))
            assertEquals(
                "Disconnected from the computer. Waiting to reconnect.",
                WindowState(reason = "host_offline").message,
            )

            YuyuStrings.currentLocale = "zh"
            assertEquals("节点审批超时", relayRestrictionHeadline(timeoutPhase))
            assertTrue(routeDiagnosisText(timeoutPhase).endsWith("节点审批超时（2 分钟内未批准）。"))
            assertEquals(
                "点按「重试」重新连接。如果需要经节点转发画面，会再次询问你。",
                relayRestrictionGuidance(timeoutPhase),
            )
            assertEquals(
                "节点审批超时（2 分钟内未批准）。点按「重试」重新连接；如果需要经节点转发画面，会再次询问你。",
                WindowState(reason = "relay_approval_timeout").message,
            )
            assertEquals("无法连接远程桌面", relayRestrictionHeadline(oldHostPhase))
            assertTrue(routeDiagnosisText(oldHostPhase).endsWith("连接画面节点 Test Node 失败。"))
            assertNull(relayRestrictionGuidance(oldHostPhase))
            assertEquals(
                "与电脑的连接已断开，正在等待重新连接。",
                WindowState(reason = "host_offline").message,
            )
        } finally {
            YuyuStrings.currentLocale = previousLocale
        }
    }

    @Test
    fun `approval timeout restriction is non retryable and enters Restricted directly until user retries`() = runTest {
        val attempts = DataLaneAttempts(
            direct = DataLaneAttempts.Direct.UNREACHABLE,
            p2p = DataLaneAttempts.P2p.NEGOTIATION_FAILED,
            relay = DataLaneAttempts.Relay.APPROVAL_TIMEOUT,
            nodeName = "Test Node",
        )
        val error = ClientDataLane.officialRelayRestrictedError(
            p2pReason = P2pFailureReason.ICE_FAILED,
            attempts = attempts,
        )
        assertFalse(RemoteDesktopSessionController.isRetryableTransientError(error))
        assertFalse(
            RemoteDesktopSessionController.isRetryableTransientError(
                ClientDataLane.officialRelayRestrictedError(
                    p2pReason = P2pFailureReason.ICE_FAILED,
                    attempts = attempts.copy(relay = DataLaneAttempts.Relay.DECLINED),
                ),
            ),
        )

        val channel = FakeHostChannel()
        val h = createHarness(useBinaryTransport = true, channel = channel)
        try {
            h.controller.start()
            runCurrent()
            val first = h.transport!!.openedSessions.single()
            first.emit(RemoteDesktopBinaryInbound.Error(error))
            runCurrent()

            val phase = h.controller.uiState.value.phase as RemoteDesktopSessionUiState.Phase.Restricted
            assertEquals(DataLaneAttempts.Relay.APPROVAL_TIMEOUT, phase.attempts?.relay)
            assertEquals(0, channel.count("remoteDesktop.status"))

            h.controller.reconnect(bypassBackoff = true)
            runCurrent()
            assertEquals(2, h.transport.openedSessions.size)
            assertTrue(h.transport.openedSessions.last().openParams.bypassP2pBackoff)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun `connection summary omits latency instead of substituting decode time when round trip is unmeasured`() = runTest {
        val previousLocale = YuyuStrings.currentLocale
        val h = createHarness()
        try {
            YuyuStrings.currentLocale = "en"
            h.controller.start()
            runCurrent()
            val session = requireNotNull(h.transport).openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT)
            val ping = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionPing>().single()

            // Host reports decode time and frame rate without a round-trip measurement.
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionStats(
                        RemoteDesktopSessionStats(fps = 60.0, decodeMs = 6.0),
                    ),
                ),
            )
            runCurrent()
            assertNull(h.controller.uiState.value.displayRttMs)
            assertEquals(6.0, h.controller.uiState.value.displayDecodeMs)
            assertEquals("Direct · 60 fps", connectionSummary(h.controller.uiState.value))

            // Local decodeMs alone also must not appear as connection latency.
            assertEquals(
                "Direct · 60 fps",
                connectionSummary(h.controller.uiState.value.copy(decodeMs = 6.0, sessionStats = null, localFps = 60.0)),
            )

            // Once a real round-trip reply arrives, connectionSummary shows the measured RTT.
            advanceTimeBy(42L)
            session.emit(
                RemoteDesktopBinaryInbound.Control(
                    RemoteDesktopHostToViewerControl.SessionPong(ping.id, sentAtMs = 0L, hostTimeMs = 0L),
                ),
            )
            runCurrent()
            assertEquals(42.0, h.controller.uiState.value.displayRttMs)
            assertEquals(6.0, h.controller.uiState.value.displayDecodeMs)
            assertEquals("Direct · 42 ms · 60 fps", connectionSummary(h.controller.uiState.value))
        } finally {
            YuyuStrings.currentLocale = previousLocale
            h.tearDown()
        }
    }
}
