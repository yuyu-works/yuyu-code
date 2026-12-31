@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragItemSlot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragLayoutSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopFrameKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPhoneClipboard
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopShortcutsTest {
    private val saved = hashMapOf<String, Any?>()
    private fun prefs() = RemoteDesktopPrefs(settings(saved), false)
    private fun ControllerHarness.list(mac: Boolean = true, server: String = "one", accountId: String? = null) =
        DesktopShortcutList(host, prefs(), server, mac, accountId)
    private val save = RemoteShortcut.presets.single { it.id == "save" }
    private val combo = RemoteShortcut.custom(RemoteShortcutKey("KeyK", listOf(RemoteDesktopModifier.SHIFT)), "Commit")

    private fun TestScope.connect(h: ControllerHarness): FakeBinarySession {
        h.controller.start()
        runCurrent()
        val session = h.transport!!.openedSessions.single()
        bringToLive(session, RemoteDesktopRouteKind.DIRECT)
        return session
    }

    private fun hostSettings(lists: JsonObject?) = buildJsonObject {
        put("remoteDesktop", buildJsonObject {
            put("enabled", true)
            if (lists != null) put("shortcuts", lists)
        })
    }

    @Test
    fun namesFollowTheLanguageAndComputerInEverySharedCase() {
        val vectors = File("../../../src/shared/remote/rd-shortcut-vectors.json")
        val cases = Json.parseToJsonElement(vectors.readText()).jsonObject.getValue("cases").jsonArray
        val original = YuyuStrings.currentLocale
        try {
            for ((language, field) in listOf("zh-CN" to "name", "en" to "nameEn")) {
                YuyuStrings.currentLocale = language
                for (case in cases) {
                    val row = case.jsonObject
                    val item = RemoteShortcut.read(JsonArray(listOf(row.getValue("item")))).single()
                    val mac = row.getValue("os").jsonPrimitive.content == "mac"
                    assertEquals(row.getValue(field).jsonPrimitive.content, item.label(mac))
                }
            }
        } finally {
            YuyuStrings.currentLocale = original
        }
    }

    @Test
    fun olderHostKeepsEditsLocallyByComputerServerAndOS() = runTest {
        val h = createHarness(channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) })
        try {
            renderVideo(connect(h))
            val list = h.list()
            assertTrue(h.host.state.value.hostSettingsLoaded)
            assertEquals(RemoteShortcut.defaults, list.items(h.host.state.value))
            RemoteShortcut.defaults.forEach { list.remove(it) }
            list.add(combo)
            list.add(save)
            list.add(save)
            assertEquals(listOf(combo, save), h.list().items(h.host.state.value))
            assertEquals(RemoteShortcut.defaults, h.list(false).items(h.host.state.value))
            assertEquals(RemoteShortcut.defaults, h.list(server = "two").items(h.host.state.value))
            list.remove(combo)
            list.remove(save)
            assertTrue(h.list().items(h.host.state.value).isEmpty())
            runCurrent()
            assertEquals(0, h.channel.count("settings.update"))
            prefs().setShortcutsShown(false, false)
            assertFalse(prefs().shortcutsShown(false))
            assertTrue(prefs().shortcutsShown(true))
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun olderHostSeparatesAccountsAndSignedOutEditsWithoutSync() = runTest {
        fun channel() = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) }
        val h = createHarness(channel = channel())
        val other = createHarness(channel = channel(), hostKey = ByteArray(32) { 0x22 })
        try {
            renderVideo(connect(h))
            val state = h.host.state.value
            h.list(accountId = "first").edit { listOf(combo) }
            val second = h.list(accountId = "second")
            assertEquals(RemoteShortcut.defaults, second.items(state))
            second.edit { listOf(save) }
            val signedOut = h.list()
            assertEquals(RemoteShortcut.defaults, signedOut.items(state))
            signedOut.edit { emptyList() }

            assertEquals(listOf(combo), h.list(accountId = "first").items(state))
            assertEquals(listOf(save), h.list(accountId = "second").items(state))
            assertTrue(h.list().items(state).isEmpty())
            assertEquals(RemoteShortcut.defaults, h.list(mac = false, accountId = "first").items(state))
            renderVideo(connect(other))
            assertTrue(other.host.state.value.hostSettingsLoaded)
            assertEquals(RemoteShortcut.defaults, other.list(accountId = "first").items(other.host.state.value))
            runCurrent()
            assertEquals(0, h.channel.count("settings.update") + other.channel.count("settings.update"))
        } finally {
            other.tearDown()
            h.tearDown()
        }
    }

    @Test
    fun phonesShareOnlyTheEditedListAndALateReplyCannotOverrideANewerPush() = runTest {
        var lists = buildJsonObject { put("windows", JsonArray(emptyList())) }
        val phones = mutableListOf<FakeHostChannel>()
        val gate = CompletableDeferred<Unit>()
        val writes = mutableListOf<JsonObject>()
        fun phone() = FakeHostChannel()
            .handle("settings.get") { _, _ -> hostSettings(lists) }
            .handle("settings.update") { _, params ->
                writes += params
                val patch = params.getValue("patch").jsonObject.getValue("remoteDesktop").jsonObject
                lists = JsonObject(lists + patch.getValue("shortcuts").jsonObject)
                val reply = hostSettings(lists)
                phones.forEach {
                    it.emit(buildJsonObject {
                        put("type", "settings.changed")
                        put("settings", reply)
                    })
                }
                if (writes.size == 1) gate.await()
                reply
            }.also { phones += it }
        val a = createHarness(channel = phone())
        var other: ControllerHarness? = null
        try {
            renderVideo(connect(a))
            val first = a.list(accountId = "first")
            assertEquals(RemoteShortcut.defaults, first.items(a.host.state.value))
            first.edit { listOf(combo, save) }
            assertEquals(listOf(combo, save), first.items(a.host.state.value))
            runCurrent()
            assertEquals(Json.parseToJsonElement(
                """{"patch":{"remoteDesktop":{"shortcuts":{"mac":${RemoteShortcut.encode(listOf(combo, save))}}}}}""",
            ), writes.single())
            val b = createHarness(channel = phone()).also { other = it }
            renderVideo(connect(b))
            val second = b.list(accountId = "second")
            assertEquals(listOf(combo, save), second.items(b.host.state.value))
            second.edit { it.reversed() }
            runCurrent()
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf(save, combo), first.items(a.host.state.value))
            assertEquals(listOf(save, combo), second.items(b.host.state.value))
            assertEquals(JsonArray(emptyList()), lists["windows"])
            assertEquals(2, writes.size)
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            other?.tearDown()
            a.tearDown()
        }
    }

    @Test
    fun refreshBeforeTheWriteCommitsCannotHideTheSavedOrder() = runTest {
        var lists = buildJsonObject {}
        val gate = CompletableDeferred<Unit>()
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ -> hostSettings(lists) }
            .handle("settings.update") { _, params ->
                gate.await()
                val patch = params.getValue("patch").jsonObject.getValue("remoteDesktop").jsonObject
                lists = patch.getValue("shortcuts").jsonObject
                hostSettings(lists)
            }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.edit { listOf(combo, save) }
            runCurrent()
            assertEquals(1, channel.count("settings.update"))
            h.host.refreshHostSettings()
            assertEquals(listOf(combo, save), list.items(h.host.state.value))
            gate.complete(Unit)
            runCurrent()
            assertEquals(listOf(combo, save), h.list().items(h.host.state.value))
            assertEquals(1, channel.count("settings.update"))
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun rapidEditsSerializeAndFailedReadsNeverBecomeALocalList() = runTest {
        var available = false
        val gate = CompletableDeferred<Unit>()
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ ->
                check(available)
                hostSettings(buildJsonObject {})
            }
            .handle("settings.update") { count, params ->
                if (count == 1) gate.await()
                params.getValue("patch")
            }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.edit { listOf(save) }
            assertTrue(saved.isEmpty())
            available = true
            h.host.refreshHostSettings()
            list.edit { listOf(combo) }
            runCurrent()
            list.edit { it + save }
            runCurrent()
            assertEquals(1, channel.count("settings.update"))
            gate.complete(Unit)
            runCurrent()
            assertEquals(2, channel.count("settings.update"))
            assertEquals(listOf(combo, save), h.list().items(h.host.state.value))
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun dragCommitsOnReleaseAndKeepsKeysAddedDuringTheGesture() = runTest {
        val h = createHarness(channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) })
        try {
            renderVideo(connect(h))
            val list = h.list()
            val ids = RemoteShortcut.defaults.map { it.id }
            val slots = ids.mapIndexed { index, id -> VerticalDragItemSlot(id, index, index * 50, 50) }
            val state = VerticalDragReorderState({ VerticalDragLayoutSnapshot(slots, 0, 500) }, {}, {}, {})
            fun start() = state.startDrag("shortcuts", "copy", ids, list::reorder)
            start()
            state.onDragDelta(55f, 68f)
            state.endDrag(cancelled = true)
            assertEquals(RemoteShortcut.defaults, list.items(h.host.state.value))
            start()
            state.onDragDelta(55f, 68f)
            list.add(save)
            state.endDrag()
            assertEquals(listOf("paste", "copy", "undo", "switchApp", "screenshot", "save"),
                h.list().items(h.host.state.value).map { it.id })
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun replacingASymbolKeepsOnlyManuallySelectedModifiers() {
        val shift = RemoteDesktopModifier.SHIFT
        val ctrl = RemoteDesktopModifier.CTRL
        fun ShortcutDraft.recorded() = checkNotNull(item()).resolve(mac = true)
        val question = ShortcutDraft().type("?")
        assertEquals(RemoteShortcutKey("Slash", listOf(shift)), question.recorded())
        assertEquals(RemoteShortcutKey("KeyK"), question.type("k").recorded())
        assertEquals(RemoteShortcutKey("KeyK", listOf(ctrl)), question.toggle(ctrl).type("k").recorded())
        assertEquals(RemoteShortcutKey("Slash"), question.toggle(shift).recorded())
        assertEquals(RemoteShortcutKey("Tab"), question.copy(key = RemoteShortcutKey("Tab")).recorded())
        assertTrue(question.type("").modifiers.isEmpty())
        val manual = ShortcutDraft().toggle(shift).type("?")
        assertEquals(RemoteShortcutKey("KeyK", listOf(shift)), manual.type("k").recorded())
    }

    @Test
    fun trialIsIndependentOfTheKeyboardAndDoesNotSaveUntilAdded() = runTest {
        val h = createHarness(channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) })
        try {
            val session = connect(h)
            renderVideo(session)
            val input = RemoteDesktopInput(h.controllerScope, { false }, h.controller::sendInput)
            val sticky = StickyModifierState().onTap(RemoteDesktopModifier.CTRL, true)
                .onTap(RemoteDesktopModifier.ALT, true)
            val draft = ShortcutDraft().toggle(RemoteDesktopModifier.META).toggle(RemoteDesktopModifier.SHIFT)
                .type("k")
            val trial = checkNotNull(draft.item())
            assertEquals("⇧⌘K", trial.label(true))
            assertTrue(h.controller.sendShortcut(input, trial, mac = true, locked = false))
            val sent = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            assertEquals(trial.resolve(true).events(), sent)
            typedInput("a", sticky.activeModifiers()).forEach(input::send)
            val typed = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().last().event
            assertEquals(RemoteDesktopInputEvent.Key("KeyA", modifiers = listOf(
                RemoteDesktopModifier.CTRL, RemoteDesktopModifier.ALT,
            )), typed)
            assertTrue(saved.isEmpty())
            val list = h.list()
            list.add(trial)
            list.add(checkNotNull(draft.copy(key = RemoteShortcutKey("F12"), name = "Build").item()))
            assertEquals("Build", h.list().items(h.host.state.value).last().label(false))
            assertEquals("Digit2", draft.type("2").code)
            assertTrue(draft.copy(name = "x".repeat(17)).item() == null)
            repeat(24) { list.add(checkNotNull(draft.item())) }
            assertEquals(24, h.list().items(h.host.state.value).size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun presetAndCustomPasteSendThePhoneContentOrOneRemoteCombination() = runTest {
        val phone = object : RemoteDesktopPhoneClipboard {
            override var stamp = 1L
            override fun read() = RemoteDesktopPhoneClipboard.Held("words", false)
            override fun write(text: String) = true
        }
        val h = createHarness(phoneClipboard = phone)
        try {
            h.controller.start()
            runCurrent()
            val session = h.transport!!.openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId).copy(clipboard = true))
            renderVideo(session)
            val input = RemoteDesktopInput(h.controllerScope, { false }, h.controller::sendInput)
            val paste = RemoteShortcut.defaults.single { it.id == "paste" }
            val custom = RemoteShortcut.custom(paste.resolve(false), "")
            fun localPastes() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Clipboard>().size
            fun keys() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            assertTrue(h.controller.sendShortcut(input, paste, mac = false, locked = false))
            assertEquals(1, localPastes())
            assertTrue(keys().isEmpty())
            assertTrue(h.controller.sendShortcut(input, custom, mac = false, locked = false))
            assertEquals(paste.resolve(false).events(), keys())
            phone.stamp++
            assertTrue(h.controller.sendShortcut(input, custom, mac = false, locked = false))
            assertEquals(2, localPastes())
            assertEquals(paste.resolve(false).events(), keys())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun hostLockBlocksShortcutsTrialsAndPasteEvenAfterAnotherFrame() = runTest {
        val phone = object : RemoteDesktopPhoneClipboard {
            override var stamp = 1L
            override fun read() = RemoteDesktopPhoneClipboard.Held("words", false)
            override fun write(text: String) = true
        }
        val h = createHarness(phoneClipboard = phone)
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val session = h.transport!!.openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId).copy(clipboard = true))
            renderVideo(session)
            val input = RemoteDesktopInput(h.controllerScope, { false }, controller::sendInput)
            val trial = checkNotNull(ShortcutDraft().type("k").item())
            val paste = RemoteShortcut.defaults.single { it.id == "paste" }
            fun press(item: RemoteShortcut) = controller.sendShortcut(input, item, mac = true, locked = false)
            fun visible() = controller.uiState.value.showShortcutStrip(false, false, false, false)
            assertTrue(visible())
            notify(h, "screen_locked")
            controller.dismissNotice()
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            phone.stamp++
            assertTrue(controller.uiState.value.canControl)
            assertFalse(visible())
            assertFalse(press(save))
            assertFalse(press(trial))
            assertFalse(press(paste))
            runCurrent()
            assertTrue(session.sentMessages.none {
                it is RemoteDesktopViewerToHostControl.Input || it is RemoteDesktopViewerToHostControl.Clipboard
            })
            notify(h, "screen_unlocked")
            assertTrue(visible())
            assertTrue(press(trial))
            assertEquals(trial.resolve(true).events(),
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event })
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun shortcutsWaitForTheReplacementSurfaceToPresentAFrame() = runTest {
        val posted = mutableListOf<() -> Unit>()
        fun deliver() {
            val callbacks = posted.toList()
            posted.clear()
            callbacks.forEach { it() }
        }
        val phone = object : RemoteDesktopPhoneClipboard {
            override var stamp = 1L
            var reads = 0
            override fun read() = RemoteDesktopPhoneClipboard.Held("words", false).also { reads++ }
            override fun write(text: String) = true
        }
        lateinit var codec: RemoteDesktopVideoDecoderTest.FakeCodecInstance
        val h = createHarness(
            mainExecutor = { posted.add(it) },
            phoneClipboard = phone,
            codecFactory = VideoCodecFactory { _, config ->
                RemoteDesktopVideoDecoderTest.FakeCodecInstance(config, inputCapacity = 1024).also { codec = it }
            },
        )
        try {
            val controller = h.controller
            controller.start()
            runCurrent()
            val transport = requireNotNull(h.transport)
            val session = transport.openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.LAN_DIRECT, ready = sampleSessionReady(session.viewerId).copy(clipboard = true))
            val input = RemoteDesktopInput(h.controllerScope, { false }, controller::sendInput)
            val copy = RemoteShortcut.defaults.single { it.id == "copy" }
            val trial = checkNotNull(ShortcutDraft().type("k").item())
            val paste = RemoteShortcut.defaults.single { it.id == "paste" }
            fun press(item: RemoteShortcut) = controller.sendShortcut(input, item, mac = true, locked = false)
            fun visible() = controller.uiState.value.showShortcutStrip(false, false, false, false)
            fun blocked() {
                assertFalse(visible())
                assertFalse(press(copy))
                assertFalse(press(trial))
                assertFalse(press(paste))
                runCurrent()
                assertEquals(0, phone.reads)
                assertTrue(session.sentMessages.none {
                    it is RemoteDesktopViewerToHostControl.Input || it is RemoteDesktopViewerToHostControl.Clipboard
                })
            }
            renderVideo(session)
            deliver()
            assertTrue(visible())
            // Leave both the output metadata and a render confirmation queued on the old surface.
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 3u)
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 4u, included = true)
            assertTrue(posted.isNotEmpty())
            controller.detachSurfaceBlocking()
            blocked()
            controller.setLifecyclePaused(true)
            controller.setLifecyclePaused(false)
            assertEquals(session, transport.openedSessions.single())
            assertTrue(session.sentMessages.contains(RemoteDesktopViewerToHostControl.VideoRequestKeyframe))
            blocked()
            val surface = RemoteDesktopVideoDecoderTest.FakeSurface()
            controller.decoder.attachDecoderSurface(surface, 1920, 1080)
            blocked()
            deliver()
            assertFalse(controller.uiState.value.cursorIncluded)
            blocked()
            sendVideoPacket(session, RemoteDesktopFrameKind.CONFIG, 5u)
            deliver()
            blocked()
            codec.emitOutputOnQueue = false
            codec.deferRendering = true
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 6u)
            deliver()
            blocked()
            codec.outputFor(0)
            sendVideoPacket(session, RemoteDesktopFrameKind.DELTA, 7u)
            deliver()
            assertEquals(1, codec.renderedOutputCount.get())
            blocked()
            codec.confirmRendering()
            deliver()
            assertTrue(visible())
            // A size notification for the same live surface must not discard its picture.
            controller.decoder.attachDecoderSurface(surface, 1080, 1920)
            assertTrue(visible())
            assertTrue(press(copy))
            assertTrue(press(trial))
            phone.stamp++
            assertTrue(press(paste))
            assertEquals(copy.resolve(true).events() + trial.resolve(true).events(),
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event })
            assertEquals(1, session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Clipboard>().size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun replacingASurfaceWithoutPausingRejectsLateRenderConfirmation() = runTest {
        lateinit var codec: RemoteDesktopVideoDecoderTest.FakeCodecInstance
        val h = createHarness(codecFactory = VideoCodecFactory { _, config ->
            RemoteDesktopVideoDecoderTest.FakeCodecInstance(config, inputCapacity = 1024).also { codec = it }
        })
        try {
            val session = connect(h)
            val controller = h.controller
            renderVideo(session)
            assertTrue(controller.canSendShortcut())
            fun replace() = controller.decoder.attachDecoderSurface(RemoteDesktopVideoDecoderTest.FakeSurface(), 1920, 1080)
            replace()
            assertFalse(controller.canSendShortcut())
            val previous = codec
            previous.deferRendering = true
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            assertFalse(controller.canSendShortcut())
            replace()
            previous.confirmRendering()
            assertFalse(controller.canSendShortcut())
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 4u)
            assertTrue(controller.canSendShortcut())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun shortcutAndTrialRequireControlAndAPictureOnTheCurrentConnection() = runTest {
        val channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(buildJsonObject {}) }
        val h = createHarness(channel = channel)
        try {
            val session = connect(h)
            val input = RemoteDesktopInput(h.controllerScope, { false }, h.controller::sendInput)
            fun press(item: RemoteShortcut = save, locked: Boolean = false) =
                h.controller.sendShortcut(input, item, mac = true, locked = locked)
            fun received() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            fun visible(locked: Boolean = false, typing: Boolean = false, voice: Boolean = false, panel: Boolean = false) =
                h.controller.uiState.value.showShortcutStrip(locked, typing, voice, panel)
            assertFalse(press())
            assertFalse(visible())
            renderVideo(session)
            assertTrue(visible())
            assertFalse(visible(locked = true))
            assertFalse(visible(typing = true))
            assertFalse(visible(voice = true))
            assertFalse(visible(panel = true))
            assertFalse(press(locked = true))
            assertTrue(press())
            assertTrue(press(combo))
            val expected = save.resolve(true).events() + combo.resolve(true).events()
            assertEquals(expected, received())
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(session.viewerId, RemoteDesktopMode.VIEW, null),
            ))
            assertFalse(press())
            runCurrent()
            assertFalse(press())
            assertFalse(visible())
            session.emit(RemoteDesktopBinaryInbound.Control(RemoteDesktopHostToViewerControl.ModeChanged(
                session.viewerId, RemoteDesktopMode.CONTROL, RemoteDesktopControllerInfo("other", "device", "name"),
            )))
            runCurrent()
            assertFalse(visible())
            assertFalse(press(combo))
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(session.viewerId, RemoteDesktopMode.CONTROL, null),
            ))
            runCurrent()
            assertTrue(visible())
            assertTrue(h.controller.canSendShortcut())
            session.emit(RemoteDesktopBinaryInbound.Closed("rd_owner_disconnected", false, RemoteDesktopRouteKind.DIRECT))
            assertFalse(press(combo))
            runCurrent()
            assertFalse(visible())
            assertFalse(press(combo))
            assertEquals(expected, received())
        } finally {
            h.tearDown()
        }
    }
}
