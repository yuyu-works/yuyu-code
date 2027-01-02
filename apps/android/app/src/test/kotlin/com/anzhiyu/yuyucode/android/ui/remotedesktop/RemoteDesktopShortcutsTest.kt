@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragItemSlot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragLayoutSnapshot
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_LITERAL_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryInbound
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopClipboardPart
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
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutEntry
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutItem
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
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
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
        canManage: () -> Boolean = { true },
        current: () -> Boolean = { true },
    ) = DesktopShortcutList(host, prefs(), server, mac, account, controllerScope, canManage, current).also {
        controllerScope.launch { it.watch() }
    }

    private fun signedIn(id: String) = AccountStatus.SignedIn(SignedInAccount(AccountProfile(id, ""), "none"))

    private val saveHand = RemoteShortcutEntry.Preset("save", hand = true)
    private val searchHand = RemoteShortcutEntry.Preset("search", hand = true)
    private val commitEntry = RemoteShortcutEntry.Custom(
        id = "u-00000001",
        name = "Commit",
        key = RemoteShortcutKey("KeyK", listOf(RemoteDesktopModifier.SHIFT)),
        hand = true,
    )
    private val unnamedEntry = RemoteShortcutEntry.Custom(
        id = "u-00000002",
        name = null,
        key = RemoteShortcutKey("KeyP", listOf(RemoteDesktopModifier.SHIFT, RemoteDesktopModifier.META)),
        hand = true,
    )

    private fun presetItem(id: String, mac: Boolean = true): RemoteShortcutItem =
        RemoteShortcut.groups(emptyList(), mac).others.single { it.id == id }

    private fun TestScope.connect(
        h: ControllerHarness,
        capabilities: List<String> = emptyList(),
    ): FakeBinarySession {
        h.controller.start()
        runCurrent()
        val session = h.transport!!.openedSessions.single()
        bringToLive(
            session,
            RemoteDesktopRouteKind.DIRECT,
            ready = sampleSessionReady(session.viewerId, capabilities = capabilities),
        )
        return session
    }

    private fun hostSettings(lists: JsonObject?) = buildJsonObject {
        put("remoteDesktop", buildJsonObject {
            put("enabled", true)
            if (lists != null) put("shortcuts", lists)
        })
    }

    private fun settingsFor(entries: List<RemoteShortcutEntry>, mac: Boolean = true) = hostSettings(buildJsonObject {
        put("mac", if (mac) RemoteShortcut.encode(entries) else JsonArray(emptyList()))
        put("windows", if (mac) JsonArray(emptyList()) else RemoteShortcut.encode(entries))
    })

    private fun written(params: JsonObject, mac: Boolean = true): List<RemoteShortcutEntry> {
        val os = if (mac) "mac" else "windows"
        val patch = params.getValue("patch").jsonObject
        val desktop = patch.getValue("remoteDesktop").jsonObject
        val shortcuts = desktop.getValue("shortcuts").jsonObject
        assertEquals(setOf("remoteDesktop"), patch.keys)
        assertEquals(setOf("shortcuts"), desktop.keys)
        assertEquals(setOf(os), shortcuts.keys)
        return RemoteShortcut.read(shortcuts[os], mac)
    }

    @Test
    fun namesAndRecognizedCombosFollowTheLanguageAndComputerInEverySharedCase() {
        val vectors = Json.parseToJsonElement(
            File("../../../src/shared/remote/rd-shortcut-vectors.json").readText(),
        ).jsonObject
        val cases = vectors.getValue("cases").jsonArray
        val recognized = vectors.getValue("recognized").jsonArray
        val original = YuyuStrings.currentLocale
        try {
            for ((language, field) in listOf("zh-CN" to "name", "en" to "nameEn")) {
                YuyuStrings.currentLocale = language
                for (case in cases) {
                    val row = case.jsonObject
                    val mac = row.getValue("os").jsonPrimitive.content == "mac"
                    val entry = RemoteShortcut.read(JsonArray(listOf(row.getValue("item"))), mac).single()
                    val item = RemoteShortcut.groups(listOf(entry), mac).let { it.hand + it.others }
                        .single { it.id == entry.id }
                    assertEquals(row.getValue(field).jsonPrimitive.content, item.label(mac))
                }
                for (rec in recognized) {
                    val row = rec.jsonObject
                    val mac = row.getValue("os").jsonPrimitive.content == "mac"
                    val keyObj = row.getValue("key").jsonObject
                    val mods = keyObj.getValue("modifiers").jsonArray.map {
                        requireNotNull(RemoteDesktopModifier.fromRaw(it.jsonPrimitive.content))
                    }
                    val hit = checkNotNull(RemoteShortcut.recognize(RemoteShortcutKey(keyObj.getValue("code").jsonPrimitive.content, mods), mac))
                    assertEquals(row.getValue(field).jsonPrimitive.content, YuyuStrings.t(hit.nameKey))
                }
            }
        } finally {
            YuyuStrings.currentLocale = original
        }
    }

    @Test
    fun emptyHostHasNoHandShortcutsAndNamedVersusSymbolLabelsWorkFor1_3And12Items() = runTest {
        val channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(buildJsonObject {}) }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            runCurrent()
            assertTrue(list.hand.isEmpty())
            assertEquals(12, list.others.size)
            assertEquals(listOf("copy", "paste", "undo", "switchApp"), list.panelItems.map { it.id })

            val one = RemoteShortcut.groups(listOf(commitEntry), mac = true).hand
            assertEquals(1, one.size)
            assertTrue(one.single().hasDisplayName)
            assertEquals("Commit", one.single().label(true))

            val three = RemoteShortcut.groups(listOf(saveHand, commitEntry, unnamedEntry), mac = true).hand
            assertEquals(3, three.size)
            assertFalse(three[2].hasDisplayName)
            assertEquals("⇧⌘P", three[2].label(true))

            val twelveEntries = RemoteShortcut.presetsFor(mac = true).map { RemoteShortcutEntry.Preset(it.id, hand = true) }
            val twelve = RemoteShortcut.groups(twelveEntries, mac = true)
            assertEquals(12, twelve.hand.size)
            assertTrue(twelve.others.isEmpty())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun everyOpenWaitsForItsOwnReadAndRetriesInPlace() = runTest {
        var allowed = true
        var hold = false
        val gate = CompletableDeferred<Unit>()
        val channel = FakeHostChannel().handle("settings.get") { _, _ ->
            if (hold) gate.await()
            check(allowed)
            settingsFor(listOf(saveHand))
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
            list.moveToHand("search")
            gate.complete(Unit)
            runCurrent()
            assertTrue(list.editing && list.readFailed)
            list.removeFromHand("save")
            allowed = true
            list.retry()
            runCurrent()
            assertTrue(list.canEdit)
            assertEquals(listOf(saveHand), list.entries)
            assertEquals(reads + 2, channel.count("settings.get"))

            val unknown = h.list(account = AccountStatus.SigningIn)
            unknown.open()
            runCurrent()
            assertTrue(unknown.editing && unknown.readFailed)
            unknown.moveToHand("copy")
            runCurrent()
            assertEquals(0, channel.count("settings.update"))
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun saveFailureReloadsHostAndDoubleFailureShowsLoadFailureOnly() = runTest {
        val gate = CompletableDeferred<Unit>()
        val writes = mutableListOf<List<RemoteShortcutEntry>>()
        var confirmed = listOf<RemoteShortcutEntry>(commitEntry)
        var failReads = false
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ ->
                check(!failReads)
                settingsFor(confirmed)
            }
            .handle("settings.update") { count, params ->
                writes += written(params)
                if (count == 1) {
                    gate.await()
                    error("not saved")
                }
                if (count == 2) error("not saved again")
                confirmed = writes.last()
                settingsFor(confirmed)
            }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            // While saving, further edits are ignored.
            list.moveToHand("save")
            list.removeFromHand(commitEntry.id)
            runCurrent()
            assertTrue(list.saving && !list.canEdit)
            list.moveToHand("search")
            assertEquals(listOf(commitEntry), list.entries)

            // Save fails -> reloads host copy; reload succeeds -> shows saveFailed with host copy.
            gate.complete(Unit)
            runCurrent()
            assertTrue(list.saveFailed && list.canEdit && !list.readFailed)
            assertEquals(listOf(commitEntry), list.entries)
            assertEquals(listOf(listOf(commitEntry, saveHand)), writes)

            // Second failure where the follow-up reload also fails -> readFailed alone (saveFailed cleared).
            failReads = true
            list.moveToHand("search")
            runCurrent()
            assertTrue(list.readFailed && !list.saveFailed && !list.canEdit)

            // Retry recovers and next save succeeds cleanly.
            failReads = false
            list.retry()
            runCurrent()
            assertTrue(list.canEdit && !list.readFailed && !list.saveFailed)
            list.moveToHand("search")
            runCurrent()
            assertEquals(listOf(commitEntry, searchHand), writes.last())
            assertEquals(listOf(commitEntry, searchHand), list.entries)
            assertFalse(list.saveFailed)
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun phonesRereadAfterPushAndWaitForTheWriteReply() = runTest {
        var confirmed = emptyList<RemoteShortcutEntry>()
        val gate = CompletableDeferred<Unit>()
        val phones = mutableListOf<FakeHostChannel>()
        val writes = mutableListOf<List<RemoteShortcutEntry>>()
        fun notifyPhones() = phones.forEach {
            it.emit(buildJsonObject {
                put("type", "settings.changed")
                // Never trust the notification payload directly.
                put("settings", settingsFor(listOf(commitEntry)))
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
            first.moveToHand("save")
            runCurrent()
            assertTrue(first.entries.isEmpty())
            assertEquals(listOf(saveHand), second.entries)
            second.moveToHand("search")
            runCurrent()
            first.moveToHand("copy")
            runCurrent()
            assertEquals(reads, a.channel.count("settings.get"))
            assertEquals(2, writes.size)
            gate.complete(Unit)
            runCurrent()
            assertEquals(reads + 1, a.channel.count("settings.get"))
            assertEquals(listOf(saveHand, searchHand), first.entries)
            assertEquals(first.entries, second.entries)
            assertTrue(first.canEdit)
            val added = first.addShortcut(commitEntry.key, "Commit", hand = true, nameEdited = true)
            assertTrue(added is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertEquals(3, writes.size)
            assertEquals(3, first.hand.size)
            assertEquals(first.entries, second.entries)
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
            var confirmed = emptyList<RemoteShortcutEntry>()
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
                first.moveToHand("save")
                runCurrent()
                val reads = channel.count("settings.get")
                first.close()
                val next = h.list()
                next.open()
                runCurrent()
                assertTrue(next.loading && !next.canEdit)
                assertEquals(reads, channel.count("settings.get"))
                next.moveToHand("search")
                gate.complete(Unit)
                runCurrent()
                assertFalse(first.editing || next.saveFailed)
                assertTrue(next.canEdit)
                assertEquals(if (success) listOf(saveHand) else emptyList(), next.entries)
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
        var confirmed = emptyList<RemoteShortcutEntry>()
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
            val list = DesktopShortcutList(
                h.host, prefs(), "one", true, AccountStatus.PlainSignedOut, h.controllerScope,
            ) { true }
            val visible = h.controllerScope.launch { list.watch() }
            list.open()
            runCurrent()
            list.moveToHand("save")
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
            assertEquals(listOf(saveHand), list.entries)
            assertEquals(reads + 1, channel.count("settings.get"))
            assertEquals(1, channel.count("settings.update"))
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun resumeOwnerChangeOrNonOwnerClosesEditorAndBlocksWrites() = runTest {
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
            list.moveToHand("save")

            // Non-owner / view-only device cannot open or save.
            var allowed = false
            val guest = h.list(canManage = { allowed })
            guest.open()
            runCurrent()
            assertFalse(guest.canManage || guest.editing)
            guest.moveToHand("copy")
            runCurrent()

            var account = "first"
            val other = h.list(account = signedIn(account)) { account == "first" }
            hold = true
            other.open()
            runCurrent()
            account = "second"
            gate.complete(Unit)
            runCurrent()
            assertFalse(other.editing || other.canEdit)
            other.moveToHand("search")

            var paired = true
            val computer = h.list { paired }
            computer.open()
            runCurrent()
            assertTrue(computer.canEdit)
            paired = false
            assertFalse(computer.editing)
            computer.moveToHand("copy")
            runCurrent()
            assertEquals(0, channel.count("settings.update"))
            assertTrue(saved.isEmpty())
        } finally {
            gate.complete(Unit)
            h.tearDown()
        }
    }

    @Test
    fun olderHostKeepsConfirmedLocalDeltaListsByAccountComputerServerAndOS() = runTest {
        fun channel() = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) }
        val h = createHarness(channel = channel())
        val other = createHarness(channel = channel(), hostKey = ByteArray(32) { 0x22 })
        try {
            renderVideo(connect(h))
            renderVideo(connect(other))
            val first = signedIn("first")
            val second = signedIn("second")
            fun read(list: DesktopShortcutList): List<RemoteShortcutEntry> {
                list.open()
                runCurrent()
                assertTrue(list.canEdit)
                return list.entries
            }
            val list = h.list(account = first)
            assertTrue(read(list).isEmpty())
            assertTrue(list.addShortcut(commitEntry.key, "Commit", hand = true, nameEdited = true) is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            list.moveToHand("save")
            runCurrent()
            assertEquals(listOf("Commit", YuyuStrings.t("Save")), read(h.list(account = first)).let {
                RemoteShortcut.groups(it, mac = true).hand.map { item -> item.label(true) }
            })
            assertTrue(read(h.list(mac = false, account = first)).isEmpty())
            assertTrue(read(h.list(server = "two", account = first)).isEmpty())
            assertTrue(read(other.list(account = first)).isEmpty())
            val signedOut = h.list()
            assertTrue(read(signedOut).isEmpty())
            signedOut.moveToHand("search")
            runCurrent()
            assertEquals(listOf(searchHand), read(h.list()))
            assertTrue(read(h.list(account = second)).isEmpty())
            list.deleteShortcut(list.hand.first().id)
            runCurrent()
            list.removeFromHand("save")
            runCurrent()
            assertTrue(read(h.list(account = first)).isEmpty())
            assertEquals(0, h.channel.count("settings.update") + other.channel.count("settings.update"))
        } finally {
            other.tearDown()
            h.tearDown()
        }
    }

    @Test
    fun dragCommitsOnReleaseAndEnforcesFiftyShortcutLimit() = runTest {
        var confirmed: List<RemoteShortcutEntry> = listOf(
            RemoteShortcutEntry.Preset("copy", hand = true),
            RemoteShortcutEntry.Preset("paste", hand = true),
            RemoteShortcutEntry.Preset("undo", hand = true),
        )
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ -> settingsFor(confirmed) }
            .handle("settings.update") { _, params ->
                confirmed = written(params)
                settingsFor(confirmed)
            }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            val ids = list.hand.map { it.id }
            val slots = ids.mapIndexed { index, id -> VerticalDragItemSlot(id, index, index * 50, 50) }
            val state = VerticalDragReorderState({ VerticalDragLayoutSnapshot(slots, 0, 500) }, {}, {}, {})
            fun start() = state.startDrag("shortcuts", "copy", ids, list::reorderHand)
            start()
            state.onDragDelta(55f, 68f)
            state.endDrag(cancelled = true)
            assertEquals(listOf("copy", "paste", "undo"), list.hand.map { it.id })
            start()
            state.onDragDelta(55f, 68f)
            assertEquals(listOf("copy", "paste", "undo"), list.hand.map { it.id })
            state.endDrag()
            runCurrent()
            assertEquals(listOf("paste", "copy", "undo"), list.hand.map { it.id })

            // Fill up to 50 total shortcuts (12 presets + 38 custom) and verify the 51st is rejected.
            var idx = 0
            while (!list.groups.atLimit) {
                val fKey = "F${(idx % 24) + 1}"
                val mods = if (idx < 24) listOf(RemoteDesktopModifier.CTRL) else listOf(RemoteDesktopModifier.ALT)
                idx++
                val res = list.addShortcut(RemoteShortcutKey(fKey, mods), "Key$idx", hand = false, nameEdited = true)
                assertTrue(res is RemoteShortcut.MutationResult.Ok)
                runCurrent()
            }
            assertEquals(50, list.groups.totalCount)
            assertEquals(
                RemoteShortcut.MutationResult.AtLimit,
                list.addShortcut(RemoteShortcutKey("KeyM", listOf(RemoteDesktopModifier.CTRL)), "Extra", hand = false, nameEdited = true),
            )
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun presetDuplicateUntouchedEditStandaloneWinAndMacEscMatchSpec() = runTest {
        assertEquals("⌥⌘Esc", presetItem("forceQuit", mac = true).symbol(true))

        // Mac: duplicate preset additions, untouched preset edits (no write), and rejecting bare MetaLeft.
        var macConfirmed = emptyList<RemoteShortcutEntry>()
        val macChannel = FakeHostChannel()
            .handle("settings.get") { _, _ -> settingsFor(macConfirmed, mac = true) }
            .handle("settings.update") { _, params ->
                macConfirmed = written(params, mac = true)
                settingsFor(macConfirmed, mac = true)
            }
        val macHarness = createHarness(channel = macChannel)
        try {
            renderVideo(connect(macHarness))
            val list = macHarness.list(mac = true)
            list.open()
            runCurrent()
            val pasteKey = checkNotNull(RemoteShortcut.presetKey("paste", mac = true))
            // Untouched preset edit does not write or convert preset to custom.
            val untouched = list.editShortcut("paste", pasteKey, YuyuStrings.t("Paste"), hand = false, nameEdited = false)
            assertTrue(untouched is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertEquals(0, macChannel.count("settings.update"))
            assertTrue(list.others.single { it.id == "paste" }.preset)

            // Adding a preset already in Others with hand=false reports Duplicate without writing.
            assertEquals(
                RemoteShortcut.MutationResult.Duplicate,
                list.addShortcut(pasteKey, YuyuStrings.t("Paste"), hand = false, nameEdited = false),
            )
            runCurrent()
            assertEquals(0, macChannel.count("settings.update"))

            // Adding a preset in Others with hand=true moves it to hand.
            assertTrue(list.addShortcut(pasteKey, YuyuStrings.t("Paste"), hand = true, nameEdited = false) is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertEquals(1, macChannel.count("settings.update"))
            assertEquals(listOf("paste"), list.hand.map { it.id })

            // Adding a preset already in hand reports Duplicate without writing.
            assertEquals(
                RemoteShortcut.MutationResult.Duplicate,
                list.addShortcut(pasteKey, YuyuStrings.t("Paste"), hand = true, nameEdited = false),
            )
            runCurrent()
            assertEquals(1, macChannel.count("settings.update"))

            // Bare MetaLeft is invalid on Mac.
            assertEquals(
                RemoteShortcut.MutationResult.Invalid,
                list.addShortcut(RemoteShortcutKey("MetaLeft"), "Command", hand = false, nameEdited = true),
            )
        } finally {
            macHarness.tearDown()
        }

        // Windows: standalone Win (MetaLeft) untouched edit, rename, delete, restore, and custom add.
        var winConfirmed: List<RemoteShortcutEntry> = listOf(RemoteShortcutEntry.Preset("startMenu", hand = true))
        val winChannel = FakeHostChannel()
            .handle("settings.get") { _, _ -> settingsFor(winConfirmed, mac = false) }
            .handle("settings.update") { _, params ->
                winConfirmed = written(params, mac = false)
                settingsFor(winConfirmed, mac = false)
            }
        val winHarness = createHarness(channel = winChannel)
        try {
            renderVideo(connect(winHarness))
            val list = winHarness.list(mac = false)
            list.open()
            runCurrent()
            val winKey = RemoteShortcutKey("MetaLeft")
            // Untouched startMenu edit writes nothing and keeps preset intact.
            assertTrue(list.editShortcut("startMenu", winKey, YuyuStrings.t("Start menu"), hand = true, nameEdited = false) is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertEquals(0, winChannel.count("settings.update"))
            assertTrue(list.hand.single().preset)

            // Renaming startMenu turns it into custom MetaLeft and marks startMenu off.
            assertTrue(list.editShortcut("startMenu", winKey, "我的菜单", hand = true, nameEdited = true) is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertEquals(1, winChannel.count("settings.update"))
            assertFalse(list.hand.single().preset)
            assertEquals("我的菜单", list.hand.single().name)
            assertTrue(list.entries.any { it == RemoteShortcutEntry.Preset("startMenu", off = true) })

            // Deleting the custom entry and adding bare Win without nameEdited restores startMenu.
            list.deleteShortcut(list.hand.single().id)
            runCurrent()
            assertTrue(list.addShortcut(winKey, YuyuStrings.t("Start menu"), hand = false, nameEdited = false) is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertTrue(list.entries.isEmpty())
            assertTrue(list.others.any { it.id == "startMenu" && it.preset })

            // Deleting startMenu and adding bare Win with an edited name creates custom MetaLeft with startMenu off.
            list.deleteShortcut("startMenu")
            runCurrent()
            assertTrue(list.addShortcut(winKey, "自定义开始", hand = false, nameEdited = true) is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertTrue(list.entries.any { it == RemoteShortcutEntry.Preset("startMenu", off = true) })
            assertTrue(list.others.any { !it.preset && it.name == "自定义开始" && it.key == winKey })
        } finally {
            winHarness.tearDown()
        }
    }

    @Test
    fun everySharedCaseEmitsExactKeyEdgesAndEnforcesLiteralControlOnMac() = runTest {
        val vectors = Json.parseToJsonElement(
            File("../../../src/shared/remote/rd-shortcut-vectors.json").readText(),
        ).jsonObject
        val cases = vectors.getValue("cases").jsonArray

        // 1. Host with input.literal: Mac Ctrl shortcuts tag every DOWN/UP edge with literal=true;
        //    all other shortcuts, typing, and bottom toolbar keys stay without literal.
        val withLiteral = createHarness(channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) })
        try {
            val session = connect(withLiteral, capabilities = listOf(REMOTE_DESKTOP_LITERAL_CAPABILITY))
            renderVideo(session)
            assertTrue(withLiteral.controller.uiState.value.supportsLiteralInput)
            val input = RemoteDesktopInput(withLiteral.controllerScope, { false }, withLiteral.controller::sendInput)
            val sticky = StickyModifierState().onTap(RemoteDesktopModifier.CTRL, true)
                .onTap(RemoteDesktopModifier.ALT, true)

            var macCtrlCount = 0
            for (case in cases) {
                val row = case.jsonObject
                val mac = row.getValue("os").jsonPrimitive.content == "mac"
                val entry = RemoteShortcut.read(JsonArray(listOf(row.getValue("item"))), mac).single()
                val item = RemoteShortcut.groups(listOf(entry), mac).let { it.hand + it.others }
                    .single { it.id == entry.id }
                val literal = row.getValue("literal").jsonPrimitive.boolean
                assertEquals(literal, item.key.needsLiteralControl(mac))
                if (literal) macCtrlCount++
                val before = session.sentMessages.size
                assertTrue(withLiteral.controller.sendShortcut(input, item, mac = mac, locked = false))
                val sent = session.sentMessages.drop(before)
                    .filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
                    .map { it.event }
                assertEquals(item.key.events(literal = literal), sent) { "Mismatch for ${row["os"]} ${item.id}" }
                if (literal) {
                    assertTrue(sent.all { (it as RemoteDesktopInputEvent.Key).literal && it.toJson()["literal"] == JsonPrimitive(true) })
                } else {
                    assertTrue(sent.all { !(it as RemoteDesktopInputEvent.Key).literal && "literal" !in it.toJson() })
                }
            }
            assertTrue(macCtrlCount >= 3) { "Expected Mac Ctrl vector cases (allWindows, lockScreen, custom)" }

            // Typing and bottom toolbar buttons never set literal even when input.literal is available.
            typedInput("a", sticky.activeModifiers()).forEach(input::send)
            val typed = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().last().event
                as RemoteDesktopInputEvent.Key
            assertEquals(
                RemoteDesktopInputEvent.Key("KeyA", modifiers = listOf(RemoteDesktopModifier.CTRL, RemoteDesktopModifier.ALT)),
                typed,
            )
            assertFalse(typed.literal)
            assertFalse("literal" in typed.toJson())

            val toolbarAllWindows = shortcutKey(RemoteDesktopShortcut.ALL_WINDOWS, mac = true).press()
            input.send(toolbarAllWindows)
            val toolbarSent = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().last().event
                as RemoteDesktopInputEvent.Key
            assertFalse(toolbarSent.literal)
            assertFalse("literal" in toolbarSent.toJson())
        } finally {
            withLiteral.tearDown()
        }

        // 2. Legacy host without input.literal: Mac Ctrl shortcuts do not send, while other shortcuts
        //    still send and Mac Ctrl shortcuts can still be saved in the manager list.
        val withoutLiteral = createHarness(channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) })
        try {
            val session = connect(withoutLiteral, capabilities = emptyList())
            renderVideo(session)
            assertFalse(withoutLiteral.controller.uiState.value.supportsLiteralInput)
            val input = RemoteDesktopInput(withoutLiteral.controllerScope, { false }, withoutLiteral.controller::sendInput)

            for (case in cases) {
                val row = case.jsonObject
                val mac = row.getValue("os").jsonPrimitive.content == "mac"
                val entry = RemoteShortcut.read(JsonArray(listOf(row.getValue("item"))), mac).single()
                val item = RemoteShortcut.groups(listOf(entry), mac).let { it.hand + it.others }
                    .single { it.id == entry.id }
                val before = session.sentMessages.size
                val literal = row.getValue("literal").jsonPrimitive.boolean
                assertEquals(literal, item.key.needsLiteralControl(mac))
                if (literal) {
                    assertFalse(withoutLiteral.controller.sendShortcut(input, item, mac = mac, locked = false))
                    assertEquals(before, session.sentMessages.size)
                } else {
                    assertTrue(withoutLiteral.controller.sendShortcut(input, item, mac = mac, locked = false))
                    val sent = session.sentMessages.drop(before)
                        .filterIsInstance<RemoteDesktopViewerToHostControl.Input>()
                        .map { it.event }
                    assertEquals(item.key.events(literal = false), sent)
                }
            }

            // Saving a Mac Ctrl shortcut still succeeds even when the host lacks input.literal.
            val list = withoutLiteral.list(mac = true)
            list.open()
            runCurrent()
            val added = list.addShortcut(
                RemoteShortcutKey("KeyC", listOf(RemoteDesktopModifier.CTRL)),
                "Interrupt",
                hand = true,
                nameEdited = true,
            )
            assertTrue(added is RemoteShortcut.MutationResult.Ok)
            runCurrent()
            assertTrue(list.hand.any { it.key == RemoteShortcutKey("KeyC", listOf(RemoteDesktopModifier.CTRL)) })
        } finally {
            withoutLiteral.tearDown()
        }
    }

    @Test
    fun presetAndCustomPasteSendThePhoneContentOrOneRemoteCombination() = runTest {
        val phone = object : RemoteDesktopPhoneClipboard {
            override var stamp = 1L
            override fun read(images: Boolean, physical: Boolean) = RemoteDesktopPhoneClipboard.Held(stamp, "words", false)
            override fun write(text: String): Boolean {
                stamp++
                return true
            }
        }
        val h = createHarness(phoneClipboard = phone)
        try {
            h.controller.start()
            runCurrent()
            val session = h.transport!!.openedSessions.single()
            bringToLive(session, RemoteDesktopRouteKind.DIRECT, ready = sampleSessionReady(session.viewerId).copy(clipboard = true))
            renderVideo(session)
            val input = RemoteDesktopInput(h.controllerScope, { false }, h.controller::sendInput)
            val paste = presetItem("paste", mac = false)
            val custom = RemoteShortcutItem("u-00000009", preset = false, name = null, key = paste.key, hand = true)
            fun localPastes() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Clipboard>().size
            fun keys() = session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event }
            // When both sides already hold the same copy, paste falls back to one remote key combination.
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.Clipboard(RemoteDesktopClipboardPart(1, 0, 1, "words")),
            ))
            runCurrent()
            assertTrue(h.controller.sendShortcut(input, custom, mac = false, locked = false))
            assertEquals(0, localPastes())
            assertEquals(paste.key.events(), keys())
            // A newer phone copy sends the phone clipboard for both the paste preset and a custom paste combo.
            phone.stamp++
            assertTrue(h.controller.sendShortcut(input, paste, mac = false, locked = false))
            assertEquals(1, localPastes())
            assertEquals(paste.key.events(), keys())
            phone.stamp++
            assertTrue(h.controller.sendShortcut(input, custom, mac = false, locked = false))
            assertEquals(2, localPastes())
            assertEquals(paste.key.events(), keys())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun hostLockBlocksShortcutsAndPasteEvenAfterAnotherFrame() = runTest {
        val phone = object : RemoteDesktopPhoneClipboard {
            override var stamp = 1L
            override fun read(images: Boolean, physical: Boolean) = RemoteDesktopPhoneClipboard.Held(stamp, "words", false)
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
            val save = presetItem("save", mac = true)
            val custom = RemoteShortcutItem("u-00000010", preset = false, name = "Run", key = RemoteShortcutKey("KeyK"), hand = true)
            val paste = presetItem("paste", mac = true)
            fun press(item: RemoteShortcutItem) = controller.sendShortcut(input, item, mac = true, locked = false)
            fun visible() = controller.uiState.value.showShortcutStrip(false, false, false, false)
            assertTrue(visible())
            notify(h, "screen_locked")
            controller.dismissNotice()
            sendVideoPacket(session, RemoteDesktopFrameKind.KEY, 3u)
            phone.stamp++
            assertTrue(controller.uiState.value.canControl)
            assertFalse(visible())
            assertFalse(press(save))
            assertFalse(press(custom))
            assertFalse(press(paste))
            runCurrent()
            assertTrue(session.sentMessages.none {
                it is RemoteDesktopViewerToHostControl.Input || it is RemoteDesktopViewerToHostControl.Clipboard
            })
            notify(h, "screen_unlocked")
            assertTrue(visible())
            assertTrue(press(custom))
            assertEquals(
                custom.key.events(),
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event },
            )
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
            override fun read(images: Boolean, physical: Boolean) = RemoteDesktopPhoneClipboard.Held(stamp, "words", false).also { reads++ }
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
            val copy = presetItem("copy", mac = true)
            val custom = RemoteShortcutItem("u-00000011", preset = false, name = null, key = RemoteShortcutKey("KeyK"), hand = true)
            val paste = presetItem("paste", mac = true)
            fun press(item: RemoteShortcutItem) = controller.sendShortcut(input, item, mac = true, locked = false)
            fun visible() = controller.uiState.value.showShortcutStrip(false, false, false, false)
            fun blocked() {
                assertFalse(controller.uiState.value.allowsShortcuts)
                assertFalse(visible())
                assertFalse(press(copy))
                assertFalse(press(custom))
                assertFalse(press(paste))
                runCurrent()
                assertEquals(0, phone.reads)
                assertTrue(session.sentMessages.none {
                    it is RemoteDesktopViewerToHostControl.Input || it is RemoteDesktopViewerToHostControl.Clipboard
                })
            }
            renderVideo(session)
            deliver()
            assertTrue(controller.uiState.value.allowsShortcuts)
            assertTrue(visible())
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
            codec.rendered()
            deliver()
            assertTrue(controller.uiState.value.allowsShortcuts)
            assertTrue(visible())
            controller.decoder.attachDecoderSurface(surface, 1080, 1920)
            assertTrue(visible())
            assertTrue(press(copy))
            assertTrue(press(custom))
            phone.stamp++
            assertTrue(press(paste))
            assertEquals(
                copy.key.events() + custom.key.events(),
                session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Input>().map { it.event },
            )
            assertEquals(1, session.sentMessages.filterIsInstance<RemoteDesktopViewerToHostControl.Clipboard>().size)
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun shortcutsRequireControlAndAPictureOnTheCurrentConnection() = runTest {
        val channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(buildJsonObject {}) }
        val h = createHarness(channel = channel)
        try {
            val session = connect(h)
            val input = RemoteDesktopInput(h.controllerScope, { false }, h.controller::sendInput)
            val save = presetItem("save", mac = true)
            val custom = RemoteShortcutItem("u-00000001", preset = false, name = "Commit", key = commitEntry.key, hand = true)
            fun press(item: RemoteShortcutItem = save, locked: Boolean = false) =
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
            assertTrue(press(custom))
            val expected = save.key.events() + custom.key.events()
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
            assertFalse(press(custom))
            session.emit(RemoteDesktopBinaryInbound.Control(
                RemoteDesktopHostToViewerControl.ModeChanged(session.viewerId, RemoteDesktopMode.CONTROL, null),
            ))
            runCurrent()
            assertTrue(visible())
            assertTrue(h.controller.canSendShortcut())
            session.emit(RemoteDesktopBinaryInbound.Closed("rd_owner_disconnected", false, RemoteDesktopRouteKind.DIRECT))
            assertFalse(press(custom))
            runCurrent()
            assertFalse(visible())
            assertFalse(press(custom))
            assertEquals(expected, received())
        } finally {
            h.tearDown()
        }
    }

    @Test
    fun localOldHostCompletesSynchronouslyWithoutEnteringSavingPhase() = runTest {
        val channel = FakeHostChannel().handle("settings.get") { _, _ -> hostSettings(null) }
        val h = createHarness(channel = channel)
        try {
            renderVideo(connect(h))
            val list = h.list()
            list.open()
            runCurrent()
            var completed: Boolean? = null
            val added = list.addShortcut(commitEntry.key, "Commit", hand = true, nameEdited = true) { ok ->
                completed = ok
            }
            assertTrue(added is RemoteShortcut.MutationResult.Ok)
            assertEquals(true, completed)
            assertFalse(list.saving)
            assertTrue(list.canEdit)
            assertEquals(1, list.hand.size)
            assertEquals(0, channel.count("settings.update"))

            var deleted: Boolean? = null
            list.deleteShortcut(list.hand.single().id) { ok -> deleted = ok }
            assertEquals(true, deleted)
            assertFalse(list.saving)
            assertTrue(list.hand.isEmpty())
        } finally {
            h.tearDown()
        }
    }
}
