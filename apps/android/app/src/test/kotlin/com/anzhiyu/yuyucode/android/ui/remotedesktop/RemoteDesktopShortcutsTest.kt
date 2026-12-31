@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragItemSlot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragLayoutSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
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
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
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
    private fun ControllerHarness.list(
        mac: Boolean = true,
        server: String = "one",
        account: AccountStatus = AccountStatus.PlainSignedOut,
        current: () -> Boolean = { true },
    ) = DesktopShortcutList(host, prefs(), server, mac, account, controllerScope, current).also {
        controllerScope.launch { it.watch() }
    }

    private fun signedIn(id: String) = AccountStatus.SignedIn(SignedInAccount(AccountProfile(id, ""), "none"))
    private val save = RemoteShortcut.presets.single { it.id == "save" }
    private val search = RemoteShortcut.presets.single { it.id == "search" }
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

    private fun settingsFor(items: List<RemoteShortcut>) = hostSettings(buildJsonObject {
        put("mac", RemoteShortcut.encode(items))
        put("windows", JsonArray(emptyList()))
    })

    private fun written(params: JsonObject): List<RemoteShortcut> {
        val patch = params.getValue("patch").jsonObject
        val desktop = patch.getValue("remoteDesktop").jsonObject
        val shortcuts = desktop.getValue("shortcuts").jsonObject
        assertEquals(setOf("remoteDesktop"), patch.keys)
        assertEquals(setOf("shortcuts"), desktop.keys)
        assertEquals(setOf("mac"), shortcuts.keys)
        return RemoteShortcut.read(shortcuts["mac"])
    }

    @Test
    fun everyOpenWaitsForItsOwnReadAndRetriesInPlace() = runTest {
        var allowed = true
        var hold = false
        val gate = CompletableDeferred<Unit>()
        val channel = FakeHostChannel().handle("settings.get") { _, _ ->
            if (hold) gate.await()
            check(allowed)
            settingsFor(listOf(save))
        }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            assertTrue(list.canEdit)
            list.close()
            val reads = channel.count("settings.get")
            hold = true
            allowed = false
            list.open()
            runCurrent()
            assertEquals(reads + 1, channel.count("settings.get"))
            assertTrue(list.loading)
            assertFalse(list.canEdit)
            list.add(search)
            gate.complete(Unit)
            runCurrent()
            assertTrue(list.editing && list.readFailed)
            list.remove(save)
            allowed = true
            list.retry()
            runCurrent()
            assertTrue(list.canEdit)
            assertEquals(listOf(save), list.items)
            assertEquals(reads + 2, channel.count("settings.get"))

            val unknown = h.list(account = AccountStatus.SigningIn)
            unknown.open()
            runCurrent()
            assertTrue(unknown.editing && unknown.readFailed)
            unknown.add(combo)
            runCurrent()
            assertEquals(0, channel.count("settings.update"))
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun oneChangeAtATimeAndFailureNeverEntersTheNextWrite() = runTest {
        val gate = CompletableDeferred<Unit>()
        val writes = mutableListOf<List<RemoteShortcut>>()
        var confirmed = listOf(combo)
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ -> settingsFor(confirmed) }
            .handle("settings.update") { count, params ->
                writes += written(params)
                if (count == 1) {
                    gate.await()
                    error("not saved")
                }
                confirmed = writes.last().reversed()
                settingsFor(confirmed)
            }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            list.add(save)
            list.remove(combo)
            runCurrent()
            assertTrue(list.saving && !list.canEdit)
            list.add(search)
            assertEquals(listOf(combo), list.items)
            gate.complete(Unit)
            runCurrent()
            assertTrue(list.saveFailed && list.canEdit)
            assertEquals(listOf(combo), list.items)
            assertEquals(listOf(listOf(combo, save)), writes)
            list.close()
            list.open()
            runCurrent()
            assertEquals(1, writes.size)
            list.add(search)
            runCurrent()
            assertEquals(listOf(combo, search), writes.last())
            assertEquals(listOf(search, combo), list.items)
            assertFalse(list.saveFailed)
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun phonesRereadAfterPushAndWaitForTheWriteReply() = runTest {
        var confirmed = emptyList<RemoteShortcut>()
        val gate = CompletableDeferred<Unit>()
        val phones = mutableListOf<FakeHostChannel>()
        val writes = mutableListOf<List<RemoteShortcut>>()
        fun notifyPhones() = phones.forEach {
            it.emit(buildJsonObject {
                put("type", "settings.changed")
                // Never trust the notification, even when it looks like a complete list.
                put("settings", settingsFor(listOf(combo)))
            })
        }
        fun phone() = FakeHostChannel()
            .handle("settings.get") { _, _ -> settingsFor(confirmed) }
            .handle("settings.update") { _, params ->
                confirmed = written(params)
                writes += confirmed
                val reply = settingsFor(confirmed)
                notifyPhones()
                if (writes.size == 1) gate.await()
                reply
            }.also { phones += it }
        val a = createHarness(channel = phone())
        val b = createHarness(channel = phone())
        try {
            renderVideo(connect(a))
            renderVideo(connect(b))
            val first = a.list(account = signedIn("first"))
            val second = b.list(account = signedIn("second"))
            first.open()
            second.open()
            runCurrent()
            val reads = a.channel.count("settings.get")
            first.add(save)
            runCurrent()
            assertTrue(first.items.isEmpty())
            assertEquals(listOf(save), second.items)
            second.add(search)
            runCurrent()
            first.add(combo)
            runCurrent()
            assertEquals(reads, a.channel.count("settings.get"))
            assertEquals(2, writes.size)
            gate.complete(Unit)
            runCurrent()
            assertEquals(reads + 1, a.channel.count("settings.get"))
            assertEquals(listOf(save, search), first.items)
            assertEquals(first.items, second.items)
            assertTrue(first.canEdit)
            first.add(combo)
            runCurrent()
            assertEquals(listOf(save, search, combo), writes.last())
            assertEquals(3, writes.size)
            assertEquals(first.items, second.items)
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            b.tearDown()
            a.tearDown()
        }
    }

    @Test
    fun closingLetsTheWriteFinishAndNextOpenWaitsEvenOnFailure() = runTest {
        for (success in listOf(false, true)) {
            val gate = CompletableDeferred<Unit>()
            var confirmed = emptyList<RemoteShortcut>()
            val channel = FakeHostChannel()
                .handle("settings.get") { _, _ -> settingsFor(confirmed) }
                .handle("settings.update") { _, params ->
                    gate.await()
                    check(success)
                    confirmed = written(params)
                    settingsFor(confirmed)
                }
            val h = createHarness(channel = channel)
            try {
                renderVideo(connect(h))
                val first = h.list()
                first.open()
                runCurrent()
                first.add(save)
                runCurrent()
                val reads = channel.count("settings.get")
                first.close()
                val next = h.list()
                next.open()
                runCurrent()
                assertTrue(next.loading && !next.canEdit)
                assertEquals(reads, channel.count("settings.get"))
                next.add(search)
                gate.complete(Unit)
                runCurrent()
                assertFalse(first.editing || next.saveFailed)
                assertTrue(next.canEdit)
                assertEquals(if (success) listOf(save) else emptyList(), next.items)
                assertEquals(reads + 1, channel.count("settings.get"))
                assertEquals(1, channel.count("settings.update"))
            } finally {
                gate.complete(Unit)
                h.tearDown()
            }
        }
    }

    @Test
    fun hidingTheStripDuringASaveDoesNotCancelOrReplayIt() = runTest {
        var confirmed = emptyList<RemoteShortcut>()
        val gate = CompletableDeferred<Unit>()
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ -> settingsFor(confirmed) }
            .handle("settings.update") { _, params ->
                gate.await()
                confirmed = written(params)
                settingsFor(confirmed)
            }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = DesktopShortcutList(h.host, prefs(), "one", true, AccountStatus.PlainSignedOut,
                h.controllerScope) { true }
            val visible = h.controllerScope.launch { list.watch() }
            list.open()
            runCurrent()
            list.add(save)
            runCurrent()
            list.close()
            visible.cancel()
            runCurrent()
            val reads = channel.count("settings.get")
            gate.complete(Unit)
            channel.emit(buildJsonObject { put("type", "settings.changed") })
            runCurrent()
            assertEquals(reads, channel.count("settings.get"))
            h.controllerScope.launch { list.watch() }
            runCurrent()
            assertEquals(listOf(save), list.items)
            assertEquals(reads + 1, channel.count("settings.get"))
            assertEquals(1, channel.count("settings.update"))
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun resumeOrOwnerChangeClosesTheEditorAndIgnoresLateReads() = runTest {
        val gate = CompletableDeferred<Unit>()
        var hold = false
        val channel = FakeHostChannel().handle("settings.get") { _, _ ->
            if (hold) gate.await()
            hostSettings(null)
        }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            assertTrue(list.canEdit)
            val epoch = h.host.state.value.connectionEpoch
            h.host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
            h.host.handleChannelMessage(ChannelMessage.Resumed)
            h.host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            runCurrent()
            assertEquals(epoch, h.host.state.value.connectionEpoch)
            assertFalse(list.editing)
            list.add(save)
            var account = "first"
            val other = h.list(account = signedIn(account)) { account == "first" }
            hold = true
            other.open()
            runCurrent()
            account = "second"
            gate.complete(Unit)
            runCurrent()
            assertFalse(other.editing || other.canEdit)
            other.add(search)
            var paired = true
            val computer = h.list { paired }
            computer.open()
            runCurrent()
            assertTrue(computer.canEdit)
            paired = false
            assertFalse(computer.editing)
            computer.remove(RemoteShortcut.defaults.first())
            runCurrent()
            assertEquals(0, channel.count("settings.update"))
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun olderHostKeepsConfirmedLocalListsByAccountComputerServerAndOS() = runTest {
        fun channel() = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) }
        val h = createHarness(channel = channel())
        val other = createHarness(channel = channel(), hostKey = ByteArray(32) { 0x22 })
        try {
            renderVideo(connect(h))
            renderVideo(connect(other))
            val first = signedIn("first")
            val second = signedIn("second")
            fun read(list: DesktopShortcutList): List<RemoteShortcut> {
                list.open()
                runCurrent()
                assertTrue(list.canEdit)
                return list.items
            }
            val list = h.list(account = first)
            assertEquals(RemoteShortcut.defaults, read(list))
            for (item in RemoteShortcut.defaults) {
                list.remove(item)
                runCurrent()
            }
            list.add(combo)
            runCurrent()
            list.add(save)
            runCurrent()
            list.add(save)
            runCurrent()
            assertEquals(listOf(combo, save), read(h.list(account = first)))
            assertEquals(RemoteShortcut.defaults, read(h.list(false, account = first)))
            assertEquals(RemoteShortcut.defaults, read(h.list(server = "two", account = first)))
            assertEquals(RemoteShortcut.defaults, read(other.list(account = first)))
            val signedOut = h.list()
            assertEquals(RemoteShortcut.defaults, read(signedOut))
            signedOut.add(search)
            runCurrent()
            assertEquals(RemoteShortcut.defaults + search, read(h.list()))
            assertEquals(RemoteShortcut.defaults, read(h.list(account = second)))
            list.remove(combo)
            runCurrent()
            list.remove(save)
            runCurrent()
            assertTrue(read(h.list(account = first)).isEmpty())
            assertEquals(0, h.channel.count("settings.update") + other.channel.count("settings.update"))
            prefs().setShortcutsShown(false, false)
            assertFalse(prefs().shortcutsShown(false))
            assertTrue(prefs().shortcutsShown(true))
        } finally {
            other.tearDown()
            h.tearDown()
        }
    }

    @Test
    fun dragCommitsOnReleaseAndIgnoresAnotherEditDuringTheWrite() = runTest {
        val h = createHarness(channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) })
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            val ids = RemoteShortcut.defaults.map { it.id }
            val slots = ids.mapIndexed { index, id -> VerticalDragItemSlot(id, index, index * 50, 50) }
            val state = VerticalDragReorderState({ VerticalDragLayoutSnapshot(slots, 0, 500) }, {}, {}, {})
            fun start() = state.startDrag("shortcuts", "copy", ids, list::reorder)
            start()
            state.onDragDelta(55f, 68f)
            state.endDrag(cancelled = true)
            assertEquals(RemoteShortcut.defaults, list.items)
            start()
            state.onDragDelta(55f, 68f)
            assertEquals(RemoteShortcut.defaults, list.items)
            state.endDrag()
            list.add(save)
            runCurrent()
            assertEquals(listOf("paste", "copy", "undo", "switchApp", "screenshot"), list.items.map { it.id })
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
            list.open()
            runCurrent()
            list.add(trial)
            runCurrent()
            list.add(checkNotNull(draft.copy(key = RemoteShortcutKey("F12"), name = "Build").item()))
            runCurrent()
            assertEquals("Build", list.items.last().label(false))
            assertEquals("Digit2", draft.type("2").code)
            assertTrue(draft.copy(name = "x".repeat(17)).item() == null)
            repeat(24) {
                list.add(checkNotNull(draft.item()))
                runCurrent()
            }
            assertEquals(24, list.items.size)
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
