package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.SharedPreferences
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.DIRECT
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.TRACKPAD
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinarySession
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import java.lang.reflect.Proxy
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Settings that are kept nowhere but in [saved]. */
internal fun desktopTestSettings(saved: MutableMap<String, Any?>, onWrite: () -> Unit = {}): SharedPreferences {
    val loader = RemoteDesktopPrefsTest::class.java.classLoader
    val editor = Proxy.newProxyInstance(loader, arrayOf(SharedPreferences.Editor::class.java)) { self, method, args ->
        if (method.name == "apply") null else self.also {
            onWrite()
            saved[args[0] as String] = args[1]
        }
    }
    return Proxy.newProxyInstance(loader, arrayOf(SharedPreferences::class.java)) { _, method, args ->
        if (method.name == "edit") editor else saved[args[0]] ?: args[1]
    } as SharedPreferences
}

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopPrefsTest {
    @Test
    fun soundIsOptInAndLocalToEachComputer() {
        val saved = hashMapOf<String, Any?>()
        val first = RemoteDesktopPrefs(settings(saved), tablet = false)
        assertFalse(first.sound("office"))
        first.setSound("office", true)
        val reopened = RemoteDesktopPrefs(settings(saved), tablet = true)
        assertTrue(reopened.sound("office"))
        assertFalse(reopened.sound("home"))
        reopened.setSound("home", true)
        reopened.setSound("office", false)
        assertFalse(first.sound("office"))
        assertTrue(first.sound("home"))
        assertFalse(RemoteDesktopPrefs(settings(hashMapOf()), tablet = false).sound("home"))
    }

    @Test
    fun firstAutoIsSavedOnceAndOutlivesTheScreenAndTheApp() = runTest {
        val saved = mutableMapOf<String, Any?>()
        var writes = 0
        val owner = DesktopOwner("a", Any(), "one")
        val prefs = RemoteDesktopPrefs(desktopTestSettings(saved) { writes++ }, false)
        val h = createHarness(
            place = RemoteDesktopReturn(owner) { testScheduler.currentTime },
            qualityChoice = prefs.qualityChoice("official", owner) { true },
        )
        try {
            val c = h.controller
            c.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            val first = sessions.single()
            assertNull(first.openParams.quality)
            c.setQuality(RemoteDesktopQuality.CRISP) // Still opening.
            bringToLive(first, RemoteDesktopRouteKind.DIRECT)
            renderVideo(first)
            assertNull(c.uiState.value.quality)
            assertTrue(saved.isEmpty())
            repeat(2) { c.setQuality(RemoteDesktopQuality.AUTO) }
            assertEquals(
                listOf(RemoteDesktopViewerToHostControl.SessionSetQuality(RemoteDesktopQuality.AUTO)),
                first.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.SessionSetQuality>(),
            )
            c.reconnect()
            runCurrent()
            assertEquals(2, sessions.size)
            assertEquals(RemoteDesktopQuality.AUTO, sessions.last().openParams.quality)
        } finally {
            h.tearDown()
        }
        assertEquals(1, writes)
        assertEquals("auto", saved.values.single())

        testScheduler.advanceTimeBy(301_000L)
        val restarted = RemoteDesktopPrefs(desktopTestSettings(saved.toMutableMap()), true)
        fun reopen(who: DesktopOwner, server: String = "official"): JsonElement? {
            val next = createHarness(
                place = RemoteDesktopReturn(who) { testScheduler.currentTime },
                qualityChoice = restarted.qualityChoice(server, who) { true },
            )
            try {
                assertNull(next.controller.place.shown)
                next.controller.start()
                runCurrent()
                val stream = requireNotNull(next.transport).openedSessions.single()
                val meta = RemoteDesktopBinarySession.buildControlMeta(stream.viewerId, stream.openParams)
                return meta["quality"]
            } finally {
                next.tearDown()
            }
        }
        assertEquals(JsonPrimitive("auto"), reopen(owner))
        assertNull(reopen(owner.copy(host = "two")))
        assertNull(reopen(owner.copy(account = "b")))
        assertNull(reopen(owner, "other"))
        assertEquals(JsonPrimitive("auto"), reopen(owner.copy(pairing = Any())))
    }

    @Test
    fun pictureRetriesAndDisplayChangesKeepTheChoiceWithoutWritingIt() = runTest {
        val owner = DesktopOwner("a", Any(), "one")
        var writes = 0
        val prefs = RemoteDesktopPrefs(desktopTestSettings(mutableMapOf()) { writes++ }, false)
        val h = createHarness(
            place = RemoteDesktopReturn(owner) { testScheduler.currentTime },
            qualityChoice = prefs.qualityChoice("official", owner) { true },
        )
        try {
            val c = h.controller
            c.start()
            runCurrent()
            val sessions = requireNotNull(h.transport).openedSessions
            for (code in listOf("capture_failed", "permission_lost")) {
                val waiting = sessions.last()
                bringToLive(waiting, RemoteDesktopRouteKind.DIRECT)
                notify(h, code)
                assertTrue(c.uiState.value.showPictureRetry)
                c.reconnect()
                runCurrent()
                val next = sessions.last()
                assertTrue(next !== waiting)
                assertFalse("quality" in RemoteDesktopBinarySession.buildControlMeta(next.viewerId, next.openParams))
                assertEquals(0, writes)
            }

            val live = sessions.last()
            val ready = sampleSessionReady(live.viewerId).withSideDisplay()
            // A ready control stream can still be waiting for the video stream.
            live.emit(RemoteDesktopBinaryInbound.Control(ready))
            runCurrent()
            assertEquals(live.viewerId, c.uiState.value.viewerId)
            assertFalse(c.uiState.value.canSelectQuality)
            c.setQuality(RemoteDesktopQuality.AUTO)
            assertEquals(0, writes)
            live.emit(RemoteDesktopBinaryInbound.PhaseChanged(RemoteDesktopBinaryInbound.Phase.LIVE, RemoteDesktopRouteKind.DIRECT))
            runCurrent()
            renderVideo(live)
            c.setQuality(RemoteDesktopQuality.CRISP)
            c.selectDisplay(1)
            renderVideo(live, display = 1)
            assertEquals(1, c.uiState.value.activeDisplayIndex)
            assertTrue(c.uiState.value.hasCurrentPicture)
            assertEquals(RemoteDesktopQuality.CRISP, c.uiState.value.quality)
            c.reconnect()
            runCurrent()
            val next = sessions.last()
            assertEquals(RemoteDesktopQuality.CRISP, next.openParams.quality)
            bringToLive(next, RemoteDesktopRouteKind.DIRECT)
            assertEquals(1, writes)
            assertEquals(
                listOf(RemoteDesktopViewerToHostControl.SessionSetQuality(RemoteDesktopQuality.CRISP)),
                sessions.flatMap { it.sentMessages }.filterIsInstance<RemoteDesktopViewerToHostControl.SessionSetQuality>(),
            )
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun anAutomaticReconnectTakesAQualityBeforeItsPictureEvenWhileTheComputerSleepsOrIsLocked() = runTest {
        for (code in listOf("display_asleep", "screen_locked")) {
            val h = createHarness()
            try {
                val c = h.controller
                c.start()
                runCurrent()
                val sessions = requireNotNull(h.transport).openedSessions
                val first = sessions.single()
                bringToLive(first, RemoteDesktopRouteKind.DIRECT)
                renderVideo(first)
                first.emit(RemoteDesktopBinaryInbound.Closed(null, true, RemoteDesktopRouteKind.DIRECT))
                runCurrent()
                val next = sessions.last()
                assertTrue(next !== first)
                assertFalse(c.uiState.value.canSelectQuality)
                bringToLive(next, RemoteDesktopRouteKind.DIRECT)
                notify(h, code)
                assertTrue(c.uiState.value.reconnecting)
                assertTrue(c.uiState.value.canSelectQuality)
                c.setQuality(RemoteDesktopQuality.SMOOTH)
                assertEquals(RemoteDesktopQuality.SMOOTH, c.uiState.value.quality)
                assertTrue(next.sentMessages.contains(
                    RemoteDesktopViewerToHostControl.SessionSetQuality(RemoteDesktopQuality.SMOOTH),
                ))
                // The choice changes neither the wait nor what it holds back.
                assertTrue(c.uiState.value.waitingForPicture)
                assertFalse(c.uiState.value.canControl)
                c.sendInput(RemoteDesktopInputEvent.Text("blocked"))
                assertTrue(next.sentMessages.none { it is RemoteDesktopViewerToHostControl.Input })
            } finally {
                h.tearDown()
            }
        }
    }

    @Test
    fun aLocalPairingKeepsItsOwnQualityAcrossSignInAndSignOut() = runTest {
        val saved = mutableMapOf<String, Any?>()
        var writes = 0
        fun visit(
            account: String?, choose: RemoteDesktopQuality? = null,
            host: String = "studio", server: String = "official",
        ): RemoteDesktopQuality? {
            val prefs = RemoteDesktopPrefs(desktopTestSettings(saved) { writes++ }, false)
            val owner = DesktopOwner(account, Any(), host)
            val h = createHarness(
                place = RemoteDesktopReturn(owner) { testScheduler.currentTime },
                qualityChoice = prefs.qualityChoice(server, owner) { true },
            )
            try {
                h.controller.start()
                runCurrent()
                val stream = requireNotNull(h.transport).openedSessions.single()
                bringToLive(stream, RemoteDesktopRouteKind.DIRECT)
                assertEquals(stream.openParams.quality, h.controller.uiState.value.quality)
                if (choose != null) h.controller.setQuality(choose)
                return stream.openParams.quality
            } finally {
                h.tearDown()
            }
        }
        assertNull(visit(null, RemoteDesktopQuality.CRISP))
        assertEquals(RemoteDesktopQuality.CRISP, visit(null))
        assertNull(visit(null, host = "home"))
        assertNull(visit(null, server = "other"))
        assertNull(visit("signed-out", RemoteDesktopQuality.AUTO))
        assertEquals(RemoteDesktopQuality.CRISP, visit(null))
        assertEquals(RemoteDesktopQuality.AUTO, visit("signed-out"))
        assertNull(visit("alice", RemoteDesktopQuality.NATIVE, host = "home"))
        assertNull(visit(null, host = "home"))
        assertEquals(3, writes)
    }

    @Test
    fun missingIdentityAndInvalidOrUnwritablePreferencesDoNotForceAuto() = runTest {
        val saved = mutableMapOf<String, Any?>()
        val owner = DesktopOwner("a", Any(), "one")
        val prefs = RemoteDesktopPrefs(settings(saved), false)
        prefs.qualityChoice("official", owner.copy(account = "")) { true }.save(RemoteDesktopQuality.AUTO)
        prefs.qualityChoice("", owner.copy(account = null)) { true }.save(RemoteDesktopQuality.AUTO)
        prefs.qualityChoice("official", owner.copy(account = null, host = "")) { true }.save(RemoteDesktopQuality.AUTO)
        assertTrue(saved.isEmpty())
        val choice = prefs.qualityChoice("official", owner) { true }
        choice.save(RemoteDesktopQuality.NATIVE)
        assertEquals(RemoteDesktopQuality.NATIVE, choice.read())
        val key = saved.keys.single()
        val stale = prefs.qualityChoice("official", owner) { false }
        assertNull(stale.read())
        stale.save(RemoteDesktopQuality.CRISP)
        assertEquals(RemoteDesktopQuality.NATIVE, choice.read())
        for (bad in listOf("other", "", 123)) {
            saved[key] = bad
            assertNull(choice.read())
        }
        val broken = RemoteDesktopPrefs(desktopTestSettings(saved) { error("read only") }, false)
        var current = true
        val h = createHarness(qualityChoice = broken.qualityChoice("official", owner) { current })
        try {
            h.controller.start()
            runCurrent()
            val streams = requireNotNull(h.transport).openedSessions
            assertNull(streams.single().openParams.quality)
            bringToLive(streams.single(), RemoteDesktopRouteKind.DIRECT)
            h.controller.setQuality(RemoteDesktopQuality.SMOOTH)
            h.controller.reconnect()
            runCurrent()
            assertEquals(RemoteDesktopQuality.SMOOTH, streams.last().openParams.quality)
            bringToLive(streams.last(), RemoteDesktopRouteKind.DIRECT)
            current = false
            h.controller.setQuality(RemoteDesktopQuality.AUTO)
            assertTrue(streams.last().sentMessages.none { it is RemoteDesktopViewerToHostControl.SessionSetQuality })
            h.controller.reconnect()
            runCurrent()
            assertNull(streams.last().openParams.quality)
        } finally {
            h.tearDown()
        }
    }

    private fun RemoteDesktopPrefs.drawsPointer(mode: RemoteDesktopTouchMode) = drawsPointer(
        hasPicture = true,
        mode = mode,
        canControl = true,
        mouseKeysShown = mouseKeysShown(mode),
        hostShowsPointer = true,
        pointerInPicture = false,
    )

    @Test
    fun `latency is on until hidden and stays hidden on the next start`() {
        val saved = HashMap<String, Any?>()
        val prefs = RemoteDesktopPrefs(settings(saved), tablet = false)
        assertTrue(prefs.showsLatency)
        prefs.showsLatency = false
        assertFalse(RemoteDesktopPrefs(settings(saved), tablet = true).showsLatency)
    }

    @Test
    fun `touch mode has no mouse until one asks for its keys, and pointer mode always has one`() {
        for (tablet in listOf(false, true)) {
            val saved = HashMap<String, Any?>()
            val prefs = RemoteDesktopPrefs(settings(saved), tablet)
            assertFalse(prefs.mouseKeysShown(DIRECT))
            assertFalse(prefs.drawsPointer(DIRECT))
            assertTrue(prefs.mouseKeysShown(TRACKPAD))
            assertTrue(prefs.drawsPointer(TRACKPAD))

            // Each mode goes by its own choice, also after the next start.
            prefs.setMouseKeysShown(DIRECT, true)
            prefs.setMouseKeysShown(TRACKPAD, false)
            for (now in listOf(prefs, RemoteDesktopPrefs(settings(saved), tablet))) {
                assertTrue(now.mouseKeysShown(DIRECT))
                assertTrue(now.drawsPointer(DIRECT))
                assertFalse(now.mouseKeysShown(TRACKPAD))
                assertTrue(now.drawsPointer(TRACKPAD))
            }
        }
    }

    @Test
    fun `a choice made when both modes shared one stays with pointer mode`() {
        for (shown in listOf(true, false)) {
            val prefs = RemoteDesktopPrefs(settings(hashMapOf("mouse-keys" to shown)), tablet = true)
            assertEquals(shown, prefs.mouseKeysShown(TRACKPAD))
            assertFalse(prefs.mouseKeysShown(DIRECT))
        }
    }
}

/** Settings that are kept nowhere but in [saved]. */
internal fun settings(saved: MutableMap<String, Any?>): SharedPreferences = desktopTestSettings(saved)
