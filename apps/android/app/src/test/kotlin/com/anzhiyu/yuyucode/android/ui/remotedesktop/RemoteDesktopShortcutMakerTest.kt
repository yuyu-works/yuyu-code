package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import androidx.activity.OnBackPressedDispatcher
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SheetValue
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.ALT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.CTRL
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutEntry
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutItem
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w402dp-h874dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteDesktopShortcutMakerTest {
    private fun externalKeyEvent(action: Int, keyCode: Int, metaState: Int = 0): KeyEvent =
        KeyEvent(0L, 0L, action, keyCode, 0, metaState, 7, 0, 0, InputDevice.SOURCE_KEYBOARD)

    private fun externalKeyDown(keyCode: Int, metaState: Int = 0): KeyEvent =
        externalKeyEvent(KeyEvent.ACTION_DOWN, keyCode, metaState)

    private fun assertNotClipped(label: String, layout: TextLayoutResult) {
        val bottom = layout.getLineBottom(layout.lineCount - 1)
        assertTrue(
            "$label clipped vertically: height=${layout.size.height} bottom=$bottom",
            layout.size.height + 1 >= bottom,
        )
        for (line in 0 until layout.lineCount) {
            val lineWidth = layout.getLineRight(line) - layout.getLineLeft(line)
            assertTrue(
                "$label line $line clipped horizontally: lineWidth=$lineWidth width=${layout.size.width}",
                lineWidth <= layout.size.width + 1,
            )
        }
    }

    @Test
    fun tappingModifiersAndThreeTabsBuildsCombosAutoNamesAndRespectsManualEdits() {
        val draft = mutableStateOf(ShortcutDraft())
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
            ShortcutMaker(
                draft = draft.value,
                mac = true,
                error = null,
                onChange = { draft.value = it },
            )
        }) {
            fun click(label: String) {
                assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
            }
            fun setName(text: String) {
                val field = allNodes().single { it.config.getOrNull(SemanticsActions.SetText) != null }
                assertTrue(field.config[SemanticsActions.SetText].action!!.invoke(AnnotatedString(text)))
                settle()
            }

            // Hold Command + tap X -> recognizes Cut and auto-fills name.
            click(YuyuStrings.t("Command"))
            click("X")
            assertEquals(RemoteShortcutKey("KeyX", listOf(META)), draft.value.currentKey(mac = true))
            assertEquals(YuyuStrings.t("Cut"), draft.value.name)
            assertFalse(draft.value.nameEdited)
            assertTrue(draft.value.canSave(mac = true))

            // Switch to Shift + Command + K (not recognized) -> clears auto-filled name.
            click(YuyuStrings.t("Shift"))
            click("K")
            assertEquals(RemoteShortcutKey("KeyK", listOf(SHIFT, META)), draft.value.currentKey(mac = true))
            assertEquals("", draft.value.name)

            // Switch to Function keys tab -> pick F13.
            click(YuyuStrings.t("Function keys"))
            click("F13")
            assertEquals(RemoteShortcutKey("F13", listOf(SHIFT, META)), draft.value.currentKey(mac = true))

            // Switch to Other tab -> pick arrow up.
            click(YuyuStrings.t("Other"))
            click("↑")
            assertEquals(RemoteShortcutKey("ArrowUp", listOf(SHIFT, META)), draft.value.currentKey(mac = true))

            // Editing name manually locks auto-fill even when selecting a recognized combo.
            setName("Deploy")
            assertTrue(draft.value.nameEdited)
            assertEquals("Deploy", draft.value.name)
            click(YuyuStrings.t("Letters and numbers"))
            click(YuyuStrings.t("Shift"))
            click("X")
            assertEquals(RemoteShortcutKey("KeyX", listOf(META)), draft.value.currentKey(mac = true))
            assertEquals("Deploy", draft.value.name)

            // Recognized 19-char English names stay intact and names are clipped to 24 Unicode code points.
            setName("Switch to previous input")
            assertEquals("Switch to previous input", draft.value.name)
            setName("1234567890123456789012345")
            assertEquals("123456789012345678901234", draft.value.name)
            val emoji24 = "🎨".repeat(24)
            setName(emoji24)
            assertEquals(emoji24, draft.value.name)
            setName(emoji24 + "🎨")
            assertEquals(emoji24, draft.value.name)

            // Auto-filling a 19-char recognized English name keeps the full name without truncation.
            val fresh = ShortcutDraft().toggleModifier(CTRL, mac = true).selectCode("Space", mac = true)
            assertEquals(YuyuStrings.t("Switch input source"), fresh.name)
            assertTrue(fresh.canSave(mac = true))

            // Mac Esc renders and announces as Esc, never ⎋.
            val escDraft = ShortcutDraft().toggleModifier(ALT, mac = true).toggleModifier(META, mac = true).selectCode("Escape", mac = true)
            assertEquals("⌥⌘Esc", escDraft.currentKey(mac = true)!!.symbol(mac = true, space = "Space"))
            assertEquals("Esc", shortcutMainKeyText("Escape", mac = true))
        }
    }

    @Test
    fun windowsModifierOrderAutoRecognitionAndExternalKeyboardCaptureWork() {
        val draft = mutableStateOf(ShortcutDraft())
        var deleted = 0
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
            ShortcutMaker(
                draft = draft.value,
                mac = false,
                error = YuyuStrings.t("You already have this one"),
                onChange = { draft.value = it },
                onDelete = { deleted++ },
            )
        }) {
            fun click(label: String) {
                assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
            }

            // Inline error message and edit-mode Delete button are rendered cleanly.
            assertTrue(allNodes().any {
                it.config.getOrNull(SemanticsProperties.Text)
                    ?.any { span -> span.text == YuyuStrings.t("You already have this one") } == true
            })
            click(YuyuStrings.t("Delete (shortcut)"))
            assertEquals(1, deleted)

            // Windows Hold buttons: tapping Win alone already forms a valid standalone Win shortcut.
            click("Win")
            assertEquals(RemoteShortcutKey("MetaLeft"), draft.value.currentKey(mac = false))
            assertTrue(draft.value.canSave(mac = false))
            assertEquals(YuyuStrings.t("Start menu"), draft.value.name)
            assertFalse(draft.value.nameEdited)
            assertTrue(textNodes().values.count { it.layoutInput.text.text == "Win" } >= 2)
            click("E")
            assertEquals(RemoteShortcutKey("KeyE", listOf(META)), draft.value.currentKey(mac = false))
            assertEquals(YuyuStrings.t("File Explorer"), draft.value.name)

            // External keyboard key event translates and switches the picker tab cleanly.
            val f12Event = externalKeyDown(KeyEvent.KEYCODE_F12, KeyEvent.META_CTRL_ON)
            val captured = checkNotNull(externalKey(f12Event, mac = false))
            draft.value = draft.value.applyExternalKey(captured, mac = false)
            settle()
            assertEquals(RemoteShortcutKey("F12", listOf(CTRL)), draft.value.currentKey(mac = false))
            assertEquals(ShortcutKeyTab.FUNCTION_KEYS, draft.value.tab)
            // Standalone modifier key is ignored by external key capture.
            val metaOnly = externalKeyDown(KeyEvent.KEYCODE_META_LEFT, KeyEvent.META_META_ON)
            assertEquals(null, externalKey(metaOnly, mac = false))
        }
    }

    @Test
    fun windowsStandaloneWinIsCompleteAndEditableWhileMacRejectsBareModifiers() {
        val startMenu = RemoteShortcut.groups(emptyList(), mac = false).others.single { it.id == "startMenu" }
        val edit = ShortcutDraft.forEdit(startMenu, mac = false)
        assertTrue(edit.isEditing)
        assertTrue(edit.editingPreset)
        assertEquals(listOf(META), edit.modifiers)
        assertEquals(null, edit.code)
        assertEquals(RemoteShortcutKey("MetaLeft"), edit.currentKey(mac = false))
        assertTrue(edit.canSave(mac = false))
        assertTrue(edit.copy(hand = true).canSave(mac = false))
        // Renaming standalone Win on Windows is valid and turns startMenu into a custom entry on save.
        assertTrue(edit.editName("My Start").canSave(mac = false))
        // Combining Win with another modifier still requires a main key.
        assertFalse(edit.toggleModifier(CTRL, mac = false).canSave(mac = false))
        assertTrue(edit.toggleModifier(CTRL, mac = false).selectCode("KeyK", mac = false).canSave(mac = false))
        // Mac rejects bare modifier keys.
        val macMetaOnly = ShortcutDraft().toggleModifier(META, mac = true)
        assertEquals(null, macMetaOnly.currentKey(mac = true))
        assertFalse(macMetaOnly.canSave(mac = true))
    }

    @Test
    fun reloadingAndLoadFailureKeepShortcutMakerMountedWithoutLosingDraft() {
        var hold = false
        var fail = false
        var gate = CompletableDeferred<Unit>()
        var confirmed = buildJsonObject {
            put("remoteDesktop", buildJsonObject {
                put("enabled", true)
                put("shortcuts", buildJsonObject {
                    put("mac", JsonArray(emptyList()))
                    put("windows", JsonArray(emptyList()))
                })
            })
        }
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ ->
                if (hold) gate.await()
                check(!fail)
                confirmed
            }
            .handle("settings.update") { _, params ->
                val shortcutsObj = params.getValue("patch").jsonObject
                    .getValue("remoteDesktop").jsonObject
                    .getValue("shortcuts").jsonObject
                confirmed = buildJsonObject {
                    put("remoteDesktop", buildJsonObject {
                        put("enabled", true)
                        put("shortcuts", shortcutsObj)
                    })
                }
                confirmed
            }
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val list = DesktopShortcutList(
            host = host,
            prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
            server = "one",
            mac = true,
            account = AccountStatus.PlainSignedOut,
            scope = scope,
        ) { true }
        val draft = mutableStateOf<ShortcutDraft?>(null)
        val draftError = mutableStateOf<String?>(null)
        try {
            scope.launch { list.watch() }
            list.open()
            LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
                Column(Modifier.fillMaxSize()) {
                    RemoteDesktopShortcutSheetContent(
                        mac = true,
                        shortcuts = list,
                        draft = draft.value,
                        draftError = draftError.value,
                        onDraftChange = { draft.value = it },
                        onDraftErrorChange = { draftError.value = it },
                        onClose = {},
                    )
                }
            }) {
                val saveLabel = YuyuStrings.t("Save (shortcut)")
                val loadErrorLabel = YuyuStrings.t("Couldn’t load. Try again.")
                fun saveButton() = clickableAncestor(findTextNode(saveLabel).first)
                fun click(label: String) {
                    assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                    settle()
                }

                // Open Add page, pick Command+K, enter a draft name.
                click(YuyuStrings.t("Add (shortcut)"))
                click(YuyuStrings.t("Command"))
                click("K")
                val editorBefore = editor()
                assertTrue(editorBefore.config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("Draft")))
                settle()
                val editorId = editor().id
                assertEquals("Draft", editor().config[SemanticsProperties.EditableText].text)
                assertButtonOnScreen(saveLabel)

                // Host pushes settings.changed while editing -> reload stays inline, editor stays mounted, Save is disabled.
                hold = true
                fail = true
                gate = CompletableDeferred()
                channel.emit(buildJsonObject { put("type", "settings.changed") })
                settle()
                assertTrue(list.loading)
                assertEquals(editorId, editor().id)
                assertEquals("Draft", editor().config[SemanticsProperties.EditableText].text)
                assertTrue(saveButton().config.getOrNull(SemanticsProperties.Disabled) != null)

                // Reload fails -> inline "Couldn't load. Try again." appears above the mounted editor; Save stays disabled.
                gate.complete(Unit)
                settle()
                assertTrue(list.readFailed)
                assertEquals(editorId, editor().id)
                assertEquals("Draft", editor().config[SemanticsProperties.EditableText].text)
                assertTrue(saveButton().config.getOrNull(SemanticsProperties.Disabled) != null)
                assertButtonOnScreen(loadErrorLabel)

                // Retry succeeds -> banner disappears, draft stays intact, Save re-enables and writes cleanly.
                hold = false
                fail = false
                click(loadErrorLabel)
                assertFalse(list.readFailed)
                assertEquals(editorId, editor().id)
                assertEquals("Draft", editor().config[SemanticsProperties.EditableText].text)
                assertFalse(hasText(loadErrorLabel))
                click(saveLabel)
                assertEquals(null, draft.value)
                assertEquals(1, channel.count("settings.update"))
                assertTrue(list.hand.any { it.name == "Draft" })
            }
        } finally {
            gate.complete(Unit)
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun editingNamedCustomShortcutKeepsItsNameWhenChangingKeys() {
        val customNamed = RemoteShortcutItem(
            id = "u-00000001",
            preset = false,
            name = "Deploy",
            key = RemoteShortcutKey("KeyK", listOf(META)),
            hand = true,
        )
        val customUnnamed = RemoteShortcutItem(
            id = "u-00000002",
            preset = false,
            name = null,
            key = RemoteShortcutKey("KeyK", listOf(SHIFT, META)),
            hand = true,
        )
        val presetCopy = RemoteShortcut.groups(emptyList(), mac = true).others.single { it.id == "copy" }

        val namedDraft = ShortcutDraft.forEdit(customNamed, mac = true)
        assertTrue(namedDraft.nameEdited)
        assertEquals("Deploy", namedDraft.name)
        assertEquals("Deploy", namedDraft.toggleModifier(SHIFT, mac = true).name)
        assertEquals("Deploy", namedDraft.selectCode("KeyW", mac = true).name)
        assertEquals("Deploy", namedDraft.applyExternalKey(RemoteShortcutKey("KeyW", listOf(META)), mac = true).name)

        assertFalse(ShortcutDraft.forEdit(customUnnamed, mac = true).nameEdited)
        assertFalse(ShortcutDraft.forEdit(presetCopy, mac = true).nameEdited)
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test
    fun backPressReturnsFromEditorToListBeforeClosingSheet() {
        assertFalse(ShortcutSheetProperties.shouldDismissOnBackPress)

        val confirmed = buildJsonObject {
            put("remoteDesktop", buildJsonObject {
                put("enabled", true)
                put("shortcuts", buildJsonObject {
                    put("mac", JsonArray(emptyList()))
                    put("windows", JsonArray(emptyList()))
                })
            })
        }
        val channel = FakeHostChannel().handle("settings.get") { _, _ -> confirmed }
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val list = DesktopShortcutList(
            host = host,
            prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
            server = "one",
            mac = true,
            account = AccountStatus.PlainSignedOut,
            scope = scope,
        ) { true }
        val draft = mutableStateOf<ShortcutDraft?>(null)
        val draftError = mutableStateOf<String?>(null)
        var closed = 0
        lateinit var backDispatcher: OnBackPressedDispatcher
        try {
            scope.launch { list.watch() }
            list.open()
            LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, windowFocused = true, content = {
                backDispatcher = checkNotNull(LocalOnBackPressedDispatcherOwner.current).onBackPressedDispatcher
                Column(Modifier.fillMaxSize()) {
                    RemoteDesktopShortcutSheetContent(
                        mac = true,
                        shortcuts = list,
                        draft = draft.value,
                        draftError = draftError.value,
                        onDraftChange = { draft.value = it },
                        onDraftErrorChange = { draftError.value = it },
                        onClose = { closed++ },
                    )
                }
            }) {
                assertTrue(assertButtonOnScreen(YuyuStrings.t("Add (shortcut)")).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                assertTrue(draft.value != null)
                draftError.value = YuyuStrings.t("You already have this one")
                settle()

                // First back press clears draft & error and returns to the list without closing the sheet.
                backDispatcher.onBackPressed()
                settle()
                assertNull(draft.value)
                assertNull(draftError.value)
                assertEquals(0, closed)

                // Second back press on the list closes the sheet via the always-on BackHandler.
                backDispatcher.onBackPressed()
                settle()
                assertEquals(1, closed)
            }
        } finally {
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun externalKeyboardCaptureRecordsPhysicalModifiersStandaloneWinAndConsumesKeyUp() {
        val macDraft = mutableStateOf(ShortcutDraft())
        lateinit var macRoot: View
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, windowFocused = true, content = {
            macRoot = LocalView.current
            ShortcutMaker(
                draft = macDraft.value,
                mac = true,
                onChange = { macDraft.value = it },
            )
        }) {
            val ctrlSpaceDown = externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SPACE, KeyEvent.META_CTRL_ON)
            val ctrlSpaceUp = externalKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SPACE, KeyEvent.META_CTRL_ON)
            // Typing path still trades Ctrl -> Meta on Mac, while shortcut capture keeps physical Ctrl.
            assertEquals(RemoteShortcutKey("Space", listOf(META)), externalKey(ctrlSpaceDown, mac = true))
            assertEquals(RemoteShortcutKey("Space", listOf(CTRL)), shortcutCaptureKey(ctrlSpaceDown, mac = true))

            assertTrue(macRoot.dispatchKeyEvent(ctrlSpaceDown))
            settle()
            assertEquals(RemoteShortcutKey("Space", listOf(CTRL)), macDraft.value.currentKey(mac = true))
            assertEquals(YuyuStrings.t("Switch input source"), macDraft.value.name)
            assertTrue(macRoot.dispatchKeyEvent(ctrlSpaceUp))
            settle()
            assertFalse(macRoot.dispatchKeyEvent(externalKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_K)))

            val macMetaDown = externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_META_LEFT, KeyEvent.META_META_ON)
            assertNull(shortcutCaptureKey(macMetaDown, mac = true))
            assertFalse(macRoot.dispatchKeyEvent(macMetaDown))
            assertEquals(RemoteShortcutKey("Space", listOf(CTRL)), macDraft.value.currentKey(mac = true))
        }

        val winDraft = mutableStateOf(ShortcutDraft())
        lateinit var winRoot: View
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, windowFocused = true, content = {
            winRoot = LocalView.current
            ShortcutMaker(
                draft = winDraft.value,
                mac = false,
                onChange = { winDraft.value = it },
            )
        }) {
            val winDown = externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_META_LEFT, KeyEvent.META_META_ON)
            val winUp = externalKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_META_LEFT)
            assertTrue(winRoot.dispatchKeyEvent(winDown))
            settle()
            assertEquals(RemoteShortcutKey("MetaLeft"), winDraft.value.currentKey(mac = false))
            assertEquals(YuyuStrings.t("Start menu"), winDraft.value.name)
            assertTrue(winRoot.dispatchKeyEvent(winUp))
            settle()

            val winEDown = externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_E, KeyEvent.META_META_ON)
            val winEUp = externalKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_E, KeyEvent.META_META_ON)
            assertEquals(RemoteShortcutKey("KeyE", listOf(CTRL)), externalKey(winEDown, mac = false))
            assertTrue(winRoot.dispatchKeyEvent(winEDown))
            settle()
            assertEquals(RemoteShortcutKey("KeyE", listOf(META)), winDraft.value.currentKey(mac = false))
            assertEquals(YuyuStrings.t("File Explorer"), winDraft.value.name)
            assertTrue(winRoot.dispatchKeyEvent(winEUp))
            settle()
        }
    }

    @Test
    fun legacyHostDragReorderStillWorksAfterAddingAndReorderingInPlace() {
        val legacySettings = buildJsonObject {
            put("remoteDesktop", buildJsonObject { put("enabled", true) })
        }
        val channel = FakeHostChannel().handle("settings.get") { _, _ -> legacySettings }
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val list = DesktopShortcutList(
            host = host,
            prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
            server = "one",
            mac = true,
            account = AccountStatus.PlainSignedOut,
            scope = scope,
        ) { true }
        val draft = mutableStateOf<ShortcutDraft?>(null)
        val draftError = mutableStateOf<String?>(null)
        lateinit var root: View
        try {
            scope.launch { list.watch() }
            list.open()
            list.moveToHand("copy")
            list.moveToHand("paste")
            assertEquals(listOf("copy", "paste"), list.hand.map { it.id })

            LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, windowFocused = true, content = {
                root = LocalView.current
                Column(Modifier.fillMaxSize()) {
                    RemoteDesktopShortcutSheetContent(
                        mac = true,
                        shortcuts = list,
                        draft = draft.value,
                        draftError = draftError.value,
                        onDraftChange = { draft.value = it },
                        onDraftErrorChange = { draftError.value = it },
                        onClose = {},
                    )
                }
            }) {
                fun handles() = allNodes()
                    .filter {
                        it.config.getOrNull(SemanticsProperties.ContentDescription)
                            ?.contains(YuyuStrings.t("Drag to reorder")) == true
                    }
                    .sortedBy { it.boundsInRoot.top }

                fun dragDown(from: Offset, dy: Float) {
                    val downTime = SystemClock.uptimeMillis()
                    fun send(action: Int, y: Float) {
                        val finger = MotionEvent.PointerProperties().apply {
                            id = 0
                            toolType = MotionEvent.TOOL_TYPE_FINGER
                        }
                        val at = MotionEvent.PointerCoords().apply {
                            x = from.x
                            this.y = y
                            pressure = 1f
                            size = 1f
                        }
                        val event = MotionEvent.obtain(
                            downTime, SystemClock.uptimeMillis(), action, 1, arrayOf(finger), arrayOf(at),
                            0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
                        )
                        try { root.dispatchTouchEvent(event) } finally { event.recycle() }
                        draw()
                    }
                    send(MotionEvent.ACTION_DOWN, from.y)
                    val steps = 12
                    for (step in 1..steps) {
                        send(MotionEvent.ACTION_MOVE, from.y + dy * (step / steps.toFloat()))
                    }
                    send(MotionEvent.ACTION_UP, from.y + dy)
                    settle()
                }

                // Add a 3rd shortcut synchronously on the legacy local-backed host (ready stays true across frames).
                val addUndo = allNodes().single {
                    it.config.getOrNull(SemanticsProperties.ContentDescription)
                        ?.contains(YuyuStrings.tf("Add %@", YuyuStrings.t("Undo"))) == true
                }
                assertTrue(clickableAncestor(addUndo).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                assertEquals(listOf("copy", "paste", "undo"), list.hand.map { it.id })

                val beforeDrag = handles()
                assertEquals(3, beforeDrag.size)
                val rowStep = beforeDrag[1].boundsInRoot.center.y - beforeDrag[0].boundsInRoot.center.y
                dragDown(beforeDrag[0].boundsInRoot.center, rowStep + 22f)
                assertEquals(listOf("paste", "copy", "undo"), list.hand.map { it.id })

                // Dragging again immediately must also use the newly reordered ids list.
                val secondDrag = handles()
                dragDown(secondDrag[0].boundsInRoot.center, rowStep + 22f)
                assertEquals(listOf("copy", "paste", "undo"), list.hand.map { it.id })
            }
        } finally {
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun sidewaysShortcutStripFitsWindowsCombosMacIconsAndLongNamesWithoutClipping() {
        val winCombo = RemoteShortcutKey("KeyK", listOf(CTRL, SHIFT))
        val winThreeMod = RemoteShortcutKey("KeyK", listOf(CTRL, ALT, SHIFT))
        val macTwoModEsc = RemoteShortcutKey("Escape", listOf(ALT, META))
        val macFourMod = RemoteShortcutKey("KeyK", listOf(CTRL, ALT, SHIFT, META))
        val longCustomName = "WWWWWWWWWWWWWWWWWWWWWWWW"

        var macEscRowWidth = 0
        LargeTextAndNarrowLayoutTest().withScene(402, 874, RemoteDesktopMetrics.MAX_FONT_SCALE, locale = "en", content = {
            val style = YuyuType.button.copy(
                fontSize = 12.5.sp,
                lineHeight = 15.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
            )
            Column {
                // Measure ShortcutKeyFace inside a roomy parent so width <= 58 proves true fitting, not parent clamping.
                Box(Modifier.width(200.dp)) {
                    ShortcutKeyFace(
                        key = winCombo,
                        mac = false,
                        style = style,
                        color = HudInk,
                        iconSize = 15.dp,
                        maxWidth = 58.dp,
                    )
                }
                Box(Modifier.width(200.dp)) {
                    ShortcutKeyFace(
                        key = winThreeMod,
                        mac = false,
                        style = style,
                        color = HudInk,
                        iconSize = 15.dp,
                        maxWidth = 58.dp,
                    )
                }
                Box(Modifier.width(200.dp)) {
                    ShortcutKeyFace(
                        key = macTwoModEsc,
                        mac = true,
                        style = style,
                        color = HudInk,
                        iconSize = 15.dp,
                        gap = 1.5.dp,
                        maxWidth = 58.dp,
                        modifier = Modifier.onSizeChanged { macEscRowWidth = it.width },
                    )
                }
                Box(Modifier.width(58.dp)) {
                    SidewaysShortcutLabel(
                        label = YuyuStrings.t("Capture a selection"),
                        style = style,
                        color = HudInk,
                        maxWidth = 58.dp,
                    )
                }
                Box(Modifier.width(58.dp)) {
                    SidewaysShortcutLabel(
                        label = longCustomName,
                        style = style,
                        color = HudInk,
                        maxWidth = 58.dp,
                    )
                }
            }
        }) {
            val layouts = textNodes().values.toList()

            val ctrlShiftK = layouts.single { it.layoutInput.text.text.replace("\n", "") == "Ctrl+Shift+K" }
            assertTrue("Ctrl+Shift+K lines=${ctrlShiftK.lineCount}", ctrlShiftK.lineCount in 1..2)
            assertNotClipped("Ctrl+Shift+K", ctrlShiftK)
            assertTrue("Ctrl+Shift+K width=${ctrlShiftK.size.width}", ctrlShiftK.size.width <= 58)
            for (line in 0 until ctrlShiftK.lineCount) {
                assertFalse("Ctrl+Shift+K line $line ellipsized", ctrlShiftK.isLineEllipsized(line))
            }

            val ctrlAltShiftK = layouts.single { it.layoutInput.text.text.replace("\n", "") == "Ctrl+Alt+Shift+K" }
            assertTrue("Ctrl+Alt+Shift+K lines=${ctrlAltShiftK.lineCount}", ctrlAltShiftK.lineCount in 1..2)
            assertNotClipped("Ctrl+Alt+Shift+K", ctrlAltShiftK)
            assertTrue("Ctrl+Alt+Shift+K width=${ctrlAltShiftK.size.width}", ctrlAltShiftK.size.width <= 58)
            assertTrue(
                "Ctrl+Alt+Shift+K fontSize=${ctrlAltShiftK.layoutInput.style.fontSize.value}",
                ctrlAltShiftK.layoutInput.style.fontSize.value >= 12.5f * 0.75f - 0.1f,
            )

            val macEsc = layouts.single { it.layoutInput.text.text == "Esc" }
            assertTrue("Mac Esc row width=$macEscRowWidth", macEscRowWidth in 1..58)
            assertEquals(1, macEsc.lineCount)
            assertNotClipped("Mac Esc", macEsc)
            assertFalse("Mac Esc ellipsized", macEsc.isLineEllipsized(0))
            assertTrue(
                "Mac Esc fontSize=${macEsc.layoutInput.style.fontSize.value}",
                macEsc.layoutInput.style.fontSize.value >= 12.5f * 0.75f - 0.1f,
            )

            val capture = layouts.single { it.layoutInput.text.text == "Capture a selection" }
            assertTrue("Capture lines=${capture.lineCount}", capture.lineCount <= 3)
            assertNotClipped("Capture a selection", capture)
            for (line in 0 until capture.lineCount) {
                assertFalse("Capture line $line ellipsized", capture.isLineEllipsized(line))
            }
            assertTrue(
                "Capture fontSize=${capture.layoutInput.style.fontSize.value}",
                capture.layoutInput.style.fontSize.value >= 12.5f * 0.85f - 0.1f,
            )

            val ellipsized = layouts.single { it.layoutInput.text.text == longCustomName }
            assertEquals(3, ellipsized.lineCount)
            assertTrue("Ultra-long custom name should ellipsize on line 3", ellipsized.isLineEllipsized(2))
            assertEquals(12.5f * 0.85f, ellipsized.layoutInput.style.fontSize.value, 0.2f)
        }

        val macFourModSpace = RemoteShortcutKey("Space", listOf(CTRL, ALT, SHIFT, META))
        var macFourWidth = 0
        var macStackedWidth = 0
        lateinit var macStackedFit: FittedMacKey
        val stripItems = RemoteShortcut.groups(
            listOf(
                RemoteShortcutEntry.Preset("screenshot", hand = true),
                RemoteShortcutEntry.Custom("u-00000010", null, winCombo, hand = true),
            ),
            mac = false,
        ).hand
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, locale = "en", content = {
            val style = YuyuType.button.copy(
                fontSize = 12.5.sp,
                lineHeight = 15.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
            )
            val density = LocalDensity.current
            val measurer = rememberTextMeasurer()
            macStackedFit = fitCompactMacKey(
                modCount = macFourModSpace.modifiers.size,
                mainText = shortcutMainKeyText(macFourModSpace.code, mac = true),
                style = style,
                iconSize = 15.dp,
                gap = 1.5.dp,
                maxWidth = 58.dp,
                density = density,
                measurer = measurer,
            )
            Box(Modifier.fillMaxSize()) {
                Column {
                    Box(Modifier.width(200.dp)) {
                        ShortcutKeyFace(
                            key = macFourMod,
                            mac = true,
                            style = style,
                            color = HudInk,
                            iconSize = 15.dp,
                            gap = 1.5.dp,
                            maxWidth = 58.dp,
                            modifier = Modifier.onSizeChanged { macFourWidth = it.width },
                        )
                    }
                    Box(Modifier.width(200.dp)) {
                        ShortcutKeyFace(
                            key = macFourModSpace,
                            mac = true,
                            style = style,
                            color = HudInk,
                            iconSize = 15.dp,
                            gap = 1.5.dp,
                            maxWidth = 58.dp,
                            modifier = Modifier.onSizeChanged { macStackedWidth = it.width },
                        )
                    }
                }
                RemoteDesktopShortcutStrip(
                    bounds = Rect(0f, 120f, RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH, 520f),
                    sideways = true,
                    items = stripItems,
                    mac = false,
                    onSend = {},
                )
            }
        }) {
            val layouts = textNodes().values.toList()
            assertTrue("Mac 4-mod width=$macFourWidth", macFourWidth in 1..58)
            val macK = layouts.single { it.layoutInput.text.text == "K" }
            assertEquals(1, macK.lineCount)
            assertNotClipped("Mac K", macK)
            assertFalse("Mac K ellipsized", macK.isLineEllipsized(0))
            assertTrue(
                "Mac K fontSize=${macK.layoutInput.style.fontSize.value}",
                macK.layoutInput.style.fontSize.value >= 12.5f * 0.75f - 0.1f,
            )

            assertTrue("4-mod Space should stack into 2 rows", macStackedFit.stacked)
            assertTrue("Stacked icon size=${macStackedFit.iconSize}", macStackedFit.iconSize >= 11.dp)
            assertTrue("Stacked text scale=${macStackedFit.textScale}", macStackedFit.textScale >= 0.75f)
            assertTrue("Mac stacked width=$macStackedWidth", macStackedWidth in 1..58)
            val macSpace = layouts.single { it.layoutInput.text.text == YuyuStrings.t("Space") }
            assertEquals(1, macSpace.lineCount)
            assertNotClipped("Mac Space", macSpace)
            assertFalse("Mac Space ellipsized", macSpace.isLineEllipsized(0))
            assertTrue(
                "Mac Space fontSize=${macSpace.layoutInput.style.fontSize.value}",
                macSpace.layoutInput.style.fontSize.value >= 12.5f * 0.75f - 0.1f,
            )

            for (item in stripItems) {
                val desc = YuyuStrings.tf("Shortcut, %@", item.label(mac = false))
                val node = allNodes().single {
                    it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(desc) == true
                }
                assertEquals(RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH, node.boundsInRoot.width, 1f)
                assertTrue(node.boundsInRoot.height >= RemoteDesktopMetrics.SHORTCUT_HEIGHT - 1f)
            }
        }
    }

    @Test
    fun windowsPickerModifierOrderMatchesSpecWhileKeyboardRowIsUnchanged() {
        assertEquals(listOf(CTRL, ALT, SHIFT, META), modifierKeys(mac = false).map { it.first })
        assertEquals(listOf(META, ALT, CTRL, SHIFT), shortcutPickerModifiers(mac = false).map { it.first })

        val draft = mutableStateOf(ShortcutDraft())
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
            ShortcutMaker(
                draft = draft.value,
                mac = false,
                onChange = { draft.value = it },
            )
        }) {
            val winX = assertButtonOnScreen("Win").boundsInRoot.left
            val altX = assertButtonOnScreen("Alt").boundsInRoot.left
            val ctrlX = assertButtonOnScreen("Ctrl").boundsInRoot.left
            val shiftX = assertButtonOnScreen("Shift").boundsInRoot.left
            assertTrue(
                "Expected Win < Alt < Ctrl < Shift, got $winX, $altX, $ctrlX, $shiftX",
                winX < altX && altX < ctrlX && ctrlX < shiftX,
            )
        }
    }

    @Test
    fun tappingModifierOrKeycapMovesFocusFromNameFieldBackToKeyCapture() {
        val draft = mutableStateOf(ShortcutDraft())
        lateinit var root: View
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, windowFocused = true, content = {
            root = LocalView.current
            ShortcutMaker(
                draft = draft.value,
                mac = true,
                onChange = { draft.value = it },
            )
        }) {
            fun nameFocused() = editor().config.getOrNull(SemanticsProperties.Focused) == true
            fun focusName() {
                assertTrue(editor().config[SemanticsActions.OnClick].action!!.invoke())
                settle { nameFocused() }
            }
            fun click(label: String) {
                assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
            }

            // While the Name box has focus, external keyboard combos do not capture into the shortcut.
            focusName()
            assertTrue(nameFocused())
            root.dispatchKeyEvent(externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_F12, KeyEvent.META_CTRL_ON))
            settle()
            assertNull(draft.value.currentKey(mac = true))

            // Tapping a Hold modifier moves focus back to capture so external keys record again.
            click(YuyuStrings.t("Shift"))
            assertFalse(nameFocused())
            assertTrue(root.dispatchKeyEvent(externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_SPACE, KeyEvent.META_CTRL_ON)))
            assertTrue(root.dispatchKeyEvent(externalKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_SPACE, KeyEvent.META_CTRL_ON)))
            settle()
            assertEquals(RemoteShortcutKey("Space", listOf(CTRL)), draft.value.currentKey(mac = true))

            // Recording Space switched to the Other tab; switch back to Letters and numbers before focusing Name.
            click(YuyuStrings.t("Letters and numbers"))

            // Tapping a keycap also moves focus from the Name box back to capture.
            focusName()
            assertTrue(nameFocused())
            click("A")
            assertFalse(nameFocused())
            assertTrue(root.dispatchKeyEvent(externalKeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_C, KeyEvent.META_CTRL_ON)))
            assertTrue(root.dispatchKeyEvent(externalKeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_C, KeyEvent.META_CTRL_ON)))
            settle()
            assertEquals(RemoteShortcutKey("KeyC", listOf(CTRL)), draft.value.currentKey(mac = true))
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test
    fun shortcutSheetBlocksDismissWhileEditingDraftAndAllowsAllOtherTransitions() {
        assertFalse(allowShortcutSheetStateChange(SheetValue.Hidden, editingDraft = true))
        assertTrue(allowShortcutSheetStateChange(SheetValue.Expanded, editingDraft = true))
        assertTrue(allowShortcutSheetStateChange(SheetValue.PartiallyExpanded, editingDraft = true))

        assertTrue(allowShortcutSheetStateChange(SheetValue.Hidden, editingDraft = false))
        assertTrue(allowShortcutSheetStateChange(SheetValue.Expanded, editingDraft = false))
        assertTrue(allowShortcutSheetStateChange(SheetValue.PartiallyExpanded, editingDraft = false))
    }

    @Test
    fun tabletDensityChipWidthCoversRoundedIconsAndLargeTextFitsWindowsFourModAndPicker() {
        val macShiftCmdP = RemoteShortcutItem(
            id = "u-00000001",
            preset = false,
            name = null,
            key = RemoteShortcutKey("KeyP", listOf(SHIFT, META)),
            hand = true,
        )
        val winFourMod = RemoteShortcutKey("F12", listOf(CTRL, ALT, META, SHIFT))

        // 1. At 1.5x tablet density, chip width covers rounded padding, icons, gaps, and key label.
        var stripChipWidthDp = 0f
        var stripMainPx = 0
        var panelChipWidthDp = 0f
        var panelMainPx = 0
        val tabletDensity = Density(density = 1.5f, fontScale = 1f)
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, locale = "en", content = {
            CompositionLocalProvider(LocalDensity provides tabletDensity) {
                val measurer = rememberTextMeasurer()
                val stripStyle = YuyuType.button.copy(fontSize = 14.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium)
                val panelStyle = YuyuType.button.copy(fontSize = 13.5.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium)
                stripMainPx = measurer.measure("P", style = stripStyle, softWrap = false).size.width
                stripChipWidthDp = measureShortcutChipWidthDp(
                    item = macShiftCmdP,
                    label = macShiftCmdP.label(mac = true),
                    mac = true,
                    style = stripStyle,
                    iconSize = 17.dp,
                    gap = 3.dp,
                    horizontalPadding = 13.dp,
                    minWidthDp = 60f,
                    density = tabletDensity,
                    measurer = measurer,
                )
                panelMainPx = measurer.measure("P", style = panelStyle, softWrap = false).size.width
                panelChipWidthDp = measureShortcutChipWidthDp(
                    item = macShiftCmdP,
                    label = macShiftCmdP.label(mac = true),
                    mac = true,
                    style = panelStyle,
                    iconSize = 16.dp,
                    gap = 3.dp,
                    horizontalPadding = 13.dp,
                    minWidthDp = 81f,
                    density = tabletDensity,
                    measurer = measurer,
                )
            }
        }) {
            with(tabletDensity) {
                val stripNeedPx = 13.dp.roundToPx() * 2 + 2 * (17.dp.roundToPx() + 3.dp.roundToPx()) + stripMainPx
                assertTrue(
                    "Strip chip ${stripChipWidthDp.dp.roundToPx()}px < needed ${stripNeedPx}px",
                    stripChipWidthDp.dp.roundToPx() >= stripNeedPx,
                )
                val panelNeedPx = 13.dp.roundToPx() * 2 + 2 * (16.dp.roundToPx() + 3.dp.roundToPx()) + panelMainPx
                assertTrue(
                    "Panel chip ${panelChipWidthDp.dp.roundToPx()}px < needed ${panelNeedPx}px",
                    panelChipWidthDp.dp.roundToPx() >= panelNeedPx,
                )
            }
        }

        // 2. At MAX_FONT_SCALE (1.3f), a 4-modifier Windows combo fits inside 58dp without clipping.
        LargeTextAndNarrowLayoutTest().withScene(402, 874, RemoteDesktopMetrics.MAX_FONT_SCALE, locale = "en", content = {
            val style = YuyuType.button.copy(
                fontSize = 12.5.sp,
                lineHeight = 15.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
            )
            Box(Modifier.width(200.dp)) {
                ShortcutKeyFace(
                    key = winFourMod,
                    mac = false,
                    style = style,
                    color = HudInk,
                    iconSize = 15.dp,
                    maxWidth = 58.dp,
                )
            }
        }) {
            val layout = textNodes().values.single { it.layoutInput.text.text.replace("\n", "") == "Ctrl+Alt+Win+Shift+F12" }
            assertTrue("4-mod lines=${layout.lineCount}", layout.lineCount in 1..2)
            assertNotClipped("Ctrl+Alt+Win+Shift+F12", layout)
            assertTrue("4-mod width=${layout.size.width}", layout.size.width <= 58)
            for (line in 0 until layout.lineCount) {
                assertFalse("4-mod line $line ellipsized", layout.isLineEllipsized(line))
            }
        }

        // 3. At 1.5x large text on a narrow 360dp phone, Hold modifier & Then press tabs do not ellipsize.
        LargeTextAndNarrowLayoutTest().withScene(360, 800, 1.5f, locale = "en", content = {
            ShortcutMaker(
                draft = ShortcutDraft(modifiers = listOf(META), code = "KeyX"),
                mac = true,
                onChange = {},
            )
        }) {
            val layouts = textNodes().values.toList()
            for (label in listOf("Command", "Option", "Control", "Shift", "Letters and numbers", "Function keys", "Other")) {
                val layout = layouts.single { it.layoutInput.text.text == label }
                assertNotClipped(label, layout)
                for (line in 0 until layout.lineCount) {
                    assertFalse("$label line $line ellipsized", layout.isLineEllipsized(line))
                }
            }
        }
    }

    @Test
    fun chineseMacShortcutEditorUsesEnglishModifierNamesWhileKeyboardRowStaysLocalized() {
        val draft = mutableStateOf(ShortcutDraft())
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, locale = "zh-Hans", content = {
            ShortcutMaker(
                draft = draft.value,
                mac = true,
                onChange = { draft.value = it },
            )
        }) {
            assertEquals(
                listOf("Command", "Option", "Control", "Shift"),
                shortcutPickerModifiers(mac = true).map { it.second.name },
            )
            assertEquals(
                listOf("命令", "选项", "控制", "Shift"),
                modifierKeys(mac = true).map { it.second.name },
            )
            for (name in listOf("Command", "Option", "Control", "Shift")) {
                assertButtonOnScreen(name)
            }
            for (localized in listOf("命令", "选项", "控制")) {
                assertFalse("Unexpected localized modifier $localized", hasText(localized))
            }
        }
    }

    @Test
    fun shortcutSheetHidesDragHandleWhileEditingWithoutShiftingTitle() {
        val channel = FakeHostChannel().handle("settings.get") { _, _ ->
            buildJsonObject {
                put("remoteDesktop", buildJsonObject {
                    put("enabled", true)
                    put("shortcuts", buildJsonObject {
                        put("mac", JsonArray(emptyList()))
                        put("windows", JsonArray(emptyList()))
                    })
                })
            }
        }
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val list = DesktopShortcutList(
            host = host,
            prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
            server = "one",
            mac = true,
            account = AccountStatus.PlainSignedOut,
            scope = scope,
        ) { true }
        val draft = mutableStateOf<ShortcutDraft?>(null)
        try {
            scope.launch { list.watch() }
            list.open()
            LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, locale = "zh-Hans", content = {
                Column(Modifier.fillMaxSize()) {
                    ShortcutSheetDragHandle(editingDraft = draft.value != null)
                    RemoteDesktopShortcutSheetContent(
                        mac = true,
                        shortcuts = list,
                        draft = draft.value,
                        draftError = null,
                        onDraftChange = { draft.value = it },
                        onDraftErrorChange = {},
                        onClose = {},
                    )
                }
            }) {
                val closeLabel = YuyuStrings.t("Close")
                fun closeHandles() = allNodes().filter {
                    it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(closeLabel) == true
                }
                assertEquals(1, closeHandles().size)
                val listTitleTop = findTextNode(YuyuStrings.t("Shortcuts")).first.boundsInRoot.top

                assertTrue(assertButtonOnScreen(YuyuStrings.t("Add (shortcut)")).config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                assertTrue(draft.value != null)
                assertTrue("Drag handle should not expose Close while editing", closeHandles().isEmpty())
                val addTitleTop = findTextNode(YuyuStrings.t("Add a shortcut")).first.boundsInRoot.top
                assertEquals(listTitleTop, addTitleTop, 0.5f)
            }
        } finally {
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun saveAndDeleteWaitForHostConfirmationKeepDraftOnFailureAndIgnoreLateReplies() {
        var failWrite = false
        var writeGate = CompletableDeferred<Unit>()
        var confirmed = buildJsonObject {
            put("remoteDesktop", buildJsonObject {
                put("enabled", true)
                put("shortcuts", buildJsonObject {
                    put("mac", RemoteShortcut.encode(listOf(RemoteShortcutEntry.Preset("copy", hand = true))))
                    put("windows", JsonArray(emptyList()))
                })
            })
        }
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ -> confirmed }
            .handle("settings.update") { _, params ->
                writeGate.await()
                check(!failWrite)
                val shortcutsObj = params.getValue("patch").jsonObject
                    .getValue("remoteDesktop").jsonObject
                    .getValue("shortcuts").jsonObject
                confirmed = buildJsonObject {
                    put("remoteDesktop", buildJsonObject {
                        put("enabled", true)
                        put("shortcuts", shortcutsObj)
                    })
                }
                confirmed
            }
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val list = DesktopShortcutList(
            host = host,
            prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
            server = "one",
            mac = true,
            account = AccountStatus.PlainSignedOut,
            scope = scope,
        ) { true }
        val draft = mutableStateOf<ShortcutDraft?>(null)
        val draftError = mutableStateOf<String?>(null)
        try {
            scope.launch { list.watch() }
            list.open()
            LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
                Column(Modifier.fillMaxSize()) {
                    RemoteDesktopShortcutSheetContent(
                        mac = true,
                        shortcuts = list,
                        draft = draft.value,
                        draftError = draftError.value,
                        onDraftChange = { draft.value = it },
                        onDraftErrorChange = { draftError.value = it },
                        onClose = {},
                    )
                }
            }) {
                val saveLabel = YuyuStrings.t("Save (shortcut)")
                val deleteLabel = YuyuStrings.t("Delete (shortcut)")
                val notSaved = YuyuStrings.t("Couldn’t save. Try again.")
                fun click(label: String) {
                    assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                    settle()
                }
                fun saveNode() = clickableAncestor(findTextNode(saveLabel).first)

                // 1. Add shortcut: stays on editor while waiting, locks Save/inputs, fails with error and keeps draft, retries to success.
                click(YuyuStrings.t("Add (shortcut)"))
                click(YuyuStrings.t("Command"))
                click("B")
                assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("Build")))
                settle()

                failWrite = true
                writeGate = CompletableDeferred()
                click(saveLabel)
                assertTrue(list.saving)
                assertTrue("Editor must stay open while saving", draft.value != null)
                assertTrue(saveNode().config.getOrNull(SemanticsProperties.Disabled) != null)
                assertTrue(clickableAncestor(findTextNode("K").first).config.getOrNull(SemanticsProperties.Disabled) != null)
                val nameField = allNodes().single { it.config.getOrNull(SemanticsProperties.EditableText) != null }
                assertTrue(nameField.config.getOrNull(SemanticsProperties.Disabled) != null)
                // Double-tapping during save sends only one write.
                assertEquals(1, channel.count("settings.update"))

                writeGate.complete(Unit)
                settle()
                assertFalse(list.saving)
                assertTrue("Failed save must keep draft open", draft.value != null)
                assertEquals("Build", draft.value?.name)
                assertEquals(notSaved, draftError.value)
                assertTrue(hasText(notSaved))

                // Retry save succeeds and closes the editor only after host confirmation.
                failWrite = false
                writeGate = CompletableDeferred()
                click(saveLabel)
                assertTrue(list.saving && draft.value != null)
                assertEquals(2, channel.count("settings.update"))
                writeGate.complete(Unit)
                settle()
                assertNull(draft.value)
                assertNull(draftError.value)
                assertTrue(list.hand.any { it.name == "Build" })

                // 2. Delete waits for host reply; failure stays on edit page with notSaved; retry closes after reply.
                val buildItem = list.hand.single { it.name == "Build" }
                draft.value = ShortcutDraft.forEdit(buildItem, mac = true)
                settle()
                failWrite = true
                writeGate = CompletableDeferred()
                click(deleteLabel)
                assertTrue(list.saving && draft.value?.targetId == buildItem.id)
                writeGate.complete(Unit)
                settle()
                assertEquals(buildItem.id, draft.value?.targetId)
                assertEquals(notSaved, draftError.value)

                // 3. Cancel and open a different item while delete is in flight: late reply must not touch the new edit.
                failWrite = false
                writeGate = CompletableDeferred()
                click(deleteLabel)
                assertTrue(list.saving)
                click(YuyuStrings.t("Cancel"))
                val copyItem = list.hand.single { it.id == "copy" }
                val newerDraft = ShortcutDraft.forEdit(copyItem, mac = true)
                draft.value = newerDraft
                settle()
                writeGate.complete(Unit)
                settle()
                assertEquals(newerDraft.sessionId, draft.value?.sessionId)
                assertEquals("copy", draft.value?.targetId)
                assertNull(draftError.value)
            }
        } finally {
            writeGate.complete(Unit)
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun savingShortcutDeletedElsewhereWarnsThenAddsAsNewWithDuplicateAndLimitChecks() {
        val original = RemoteShortcutEntry.Custom(
            id = "u-1234abcd",
            name = "Build",
            key = RemoteShortcutKey("KeyB", listOf(META)),
            hand = true,
        )
        var confirmed = buildJsonObject {
            put("remoteDesktop", buildJsonObject {
                put("enabled", true)
                put("shortcuts", buildJsonObject {
                    put("mac", RemoteShortcut.encode(listOf(original)))
                    put("windows", JsonArray(emptyList()))
                })
            })
        }
        val channel = FakeHostChannel()
            .handle("settings.get") { _, _ -> confirmed }
            .handle("settings.update") { _, params ->
                val shortcutsObj = params.getValue("patch").jsonObject
                    .getValue("remoteDesktop").jsonObject
                    .getValue("shortcuts").jsonObject
                confirmed = buildJsonObject {
                    put("remoteDesktop", buildJsonObject {
                        put("enabled", true)
                        put("shortcuts", shortcutsObj)
                    })
                }
                confirmed
            }
        val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val list = DesktopShortcutList(
            host = host,
            prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
            server = "one",
            mac = true,
            account = AccountStatus.PlainSignedOut,
            scope = scope,
        ) { true }
        val draft = mutableStateOf<ShortcutDraft?>(null)
        val draftError = mutableStateOf<String?>(null)
        try {
            scope.launch { list.watch() }
            list.open()
            LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, content = {
                Column(Modifier.fillMaxSize()) {
                    RemoteDesktopShortcutSheetContent(
                        mac = true,
                        shortcuts = list,
                        draft = draft.value,
                        draftError = draftError.value,
                        onDraftChange = { draft.value = it },
                        onDraftErrorChange = { draftError.value = it },
                        onClose = {},
                    )
                }
            }) {
                val saveLabel = YuyuStrings.t("Save (shortcut)")
                val deletedNotice = YuyuStrings.t("This shortcut was deleted. Save again to add it as a new one.")
                val duplicateNotice = YuyuStrings.t("You already have this one")
                val limitNotice = YuyuStrings.t("50 at most")
                fun click(label: String) {
                    assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                    settle()
                }
                fun pushHostEntries(entries: List<RemoteShortcutEntry>) {
                    confirmed = buildJsonObject {
                        put("remoteDesktop", buildJsonObject {
                            put("enabled", true)
                            put("shortcuts", buildJsonObject {
                                put("mac", RemoteShortcut.encode(entries))
                                put("windows", JsonArray(emptyList()))
                            })
                        })
                    }
                    channel.emit(buildJsonObject { put("type", "settings.changed") })
                    settle()
                }

                // 1. Deleted elsewhere -> first Save warns and keeps draft, second Save adds as new.
                val item = list.hand.single { it.id == original.id }
                draft.value = ShortcutDraft.forEdit(item, mac = true).editName("Build App")
                settle()
                pushHostEntries(emptyList())

                click(saveLabel)
                assertEquals(deletedNotice, draftError.value)
                assertTrue(hasText(deletedNotice))
                assertTrue(draft.value?.deletedElsewhere == true)
                assertEquals("Build App", draft.value?.name)
                assertEquals(0, channel.count("settings.update"))

                click(saveLabel)
                assertNull(draft.value)
                assertNull(draftError.value)
                assertEquals(1, channel.count("settings.update"))
                assertTrue(list.hand.any { it.name == "Build App" })

                // 2. Deleted elsewhere + another item uses the same combo -> second Save reports duplicate.
                val added = list.hand.single { it.name == "Build App" }
                draft.value = ShortcutDraft.forEdit(added, mac = true)
                settle()
                val collider = RemoteShortcutEntry.Custom(
                    id = "u-9999aaaa",
                    name = "Other",
                    key = RemoteShortcutKey("KeyB", listOf(META)),
                    hand = true,
                )
                pushHostEntries(listOf(collider))
                click(saveLabel)
                assertEquals(deletedNotice, draftError.value)
                click(saveLabel)
                assertEquals(duplicateNotice, draftError.value)
                assertTrue(hasText(duplicateNotice))
                assertEquals("Build App", draft.value?.name)

                // 3. Deleted elsewhere + list filled to 50 -> second Save reports 50 at most.
                val target = RemoteShortcutEntry.Custom(
                    id = "u-8888bbbb",
                    name = "Target",
                    key = RemoteShortcutKey("KeyG", listOf(META)),
                    hand = true,
                )
                pushHostEntries(listOf(target))
                draft.value = ShortcutDraft.forEdit(list.hand.single { it.id == target.id }, mac = true)
                settle()
                val needed = RemoteShortcut.LIMIT - RemoteShortcut.presetsFor(mac = true).size
                val fullEntries = (0 until needed).map { idx ->
                    val code = "F${(idx % 24) + 1}"
                    val mods = if (idx < 24) listOf(CTRL) else listOf(ALT, CTRL)
                    RemoteShortcutEntry.Custom(
                        id = "u-" + idx.toString().padStart(8, '0'),
                        name = "Key$idx",
                        key = RemoteShortcutKey(code, mods),
                        hand = false,
                    )
                }
                pushHostEntries(fullEntries)
                click(saveLabel)
                assertEquals(deletedNotice, draftError.value)
                click(saveLabel)
                assertEquals(limitNotice, draftError.value)
                assertTrue(hasText(limitNotice))
                assertEquals("Target", draft.value?.name)
            }
        } finally {
            scope.cancel()
            host.stop()
        }
    }

    @Test
    fun unnamedManageRowsShowAndAnnounceKeysOnlyOnce() {
        val unnamedWin = RemoteShortcutEntry.Custom(
            id = "u-1111aaaa",
            name = null,
            key = RemoteShortcutKey("KeyK", listOf(CTRL, SHIFT)),
            hand = true,
        )
        val namedWin = RemoteShortcutEntry.Custom(
            id = "u-2222bbbb",
            name = "Build",
            key = RemoteShortcutKey("KeyB", listOf(CTRL, SHIFT)),
            hand = true,
        )
        val unnamedMac = RemoteShortcutEntry.Custom(
            id = "u-3333cccc",
            name = null,
            key = RemoteShortcutKey("KeyP", listOf(SHIFT, META)),
            hand = true,
        )

        fun runCase(mac: Boolean, entries: List<RemoteShortcutEntry>, check: LargeTextAndNarrowLayoutTest.Scene.() -> Unit) {
            val confirmed = buildJsonObject {
                put("remoteDesktop", buildJsonObject {
                    put("enabled", true)
                    put("shortcuts", buildJsonObject {
                        put("mac", if (mac) RemoteShortcut.encode(entries) else JsonArray(emptyList()))
                        put("windows", if (mac) JsonArray(emptyList()) else RemoteShortcut.encode(entries))
                    })
                })
            }
            val channel = FakeHostChannel().handle("settings.get") { _, _ -> confirmed }
            val host = HostModel(KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }), channel, deviceCache = null)
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
            val list = DesktopShortcutList(
                host = host,
                prefs = RemoteDesktopPrefs(settings(hashMapOf()), tablet = false),
                server = "one",
                mac = mac,
                account = AccountStatus.PlainSignedOut,
                scope = scope,
            ) { true }
            try {
                scope.launch { list.watch() }
                list.open()
                LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, locale = "en", content = {
                    Column(Modifier.fillMaxSize()) {
                        RemoteDesktopShortcutSheetContent(
                            mac = mac,
                            shortcuts = list,
                            draft = null,
                            draftError = null,
                            onDraftChange = {},
                            onDraftErrorChange = {},
                            onClose = {},
                        )
                    }
                }, verify = check)
            } finally {
                scope.cancel()
                host.stop()
            }
        }

        runCase(mac = false, entries = listOf(unnamedWin, namedWin)) {
            // Unnamed Windows row renders its combo once on the leading side (not twice) and clears child text for TalkBack.
            assertEquals(1, textNodes().values.count { it.layoutInput.text.text == "Ctrl+Shift+K" })
            val unnamedNodes = allNodes().filter {
                it.config.isClearingSemantics &&
                    it.config.getOrNull(SemanticsProperties.ContentDescription) == listOf("Ctrl+Shift+K")
            }
            assertEquals(1, unnamedNodes.size)
            assertNull(unnamedNodes.single().config.getOrNull(SemanticsProperties.Text))
            // Named row keeps name on leading side and key combo on trailing side.
            assertEquals(1, textNodes().values.count { it.layoutInput.text.text == "Build" })
            assertEquals(1, textNodes().values.count { it.layoutInput.text.text == "Ctrl+Shift+B" })
        }

        runCase(mac = true, entries = listOf(unnamedMac)) {
            // Unnamed Mac row renders icon+key once on the leading side (never duplicating "⇧⌘P" text) and speaks once.
            assertEquals(0, textNodes().values.count { it.layoutInput.text.text == "⇧⌘P" })
            assertEquals(1, textNodes().values.count { it.layoutInput.text.text == "P" })
            val macNodes = allNodes().filter {
                it.config.isClearingSemantics &&
                    it.config.getOrNull(SemanticsProperties.ContentDescription) == listOf("⇧⌘P")
            }
            assertEquals(1, macNodes.size)
            assertNull(macNodes.single().config.getOrNull(SemanticsProperties.Text))
        }
    }

    @Test
    fun verticalShortcutCaptionMatchesHarmonyWrappingAcrossLengthsScriptsAndLargeText() {
        // Pure breakpoint checks across 2..9 CJK, English, mixed scripts, and large text (fitsFour=false).
        assertEquals("保存", verticalShortcutCaption("保存"))
        assertEquals("全屏化", verticalShortcutCaption("全屏化"))
        assertEquals("切换应用", verticalShortcutCaption("切换应用"))
        assertEquals("锁定屏幕", verticalShortcutCaption("锁定屏幕"))
        assertEquals("任务\n管理器", verticalShortcutCaption("任务管理器"))
        assertEquals("截取选定\n区域", verticalShortcutCaption("截取选定区域"))
        assertEquals("截取整个\n大屏幕", verticalShortcutCaption("截取整个大屏幕"))
        assertEquals("重开关掉\n的标签页", verticalShortcutCaption("重开关掉的标签页"))
        assertEquals("一二三四五六七八九", verticalShortcutCaption("一二三四五六七八九"))
        assertEquals("任务管理器", verticalShortcutCaption("任务管理器", fitsFour = false))
        assertEquals("截取选定区域", verticalShortcutCaption("截取选定区域", fitsFour = false))
        assertEquals("切换应用", verticalShortcutCaption("切换应用", fitsFour = false))
        assertEquals("Switch app", verticalShortcutCaption("Switch app"))
        assertEquals("Capture a selection", verticalShortcutCaption("Capture a selection"))
        assertEquals("AI助手", verticalShortcutCaption("AI助手"))
        assertEquals("打开Safari", verticalShortcutCaption("打开Safari"))
        assertEquals("任务管理器2", verticalShortcutCaption("任务管理器2"))

        // Rendered SidewaysShortcutLabel at 1.0x vs large text (1.3x).
        val samples = listOf("全屏化", "切换应用", "任务管理器", "截取选定区域", "Switch app", "AI助手")
        LargeTextAndNarrowLayoutTest().withScene(402, 874, 1f, locale = "zh-Hans", content = {
            val style = YuyuType.button.copy(
                fontSize = 12.5.sp,
                lineHeight = 15.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
            )
            Column {
                for (name in samples) {
                    Box(Modifier.width(58.dp)) {
                        SidewaysShortcutLabel(label = name, style = style, color = HudInk, maxWidth = 58.dp)
                    }
                }
            }
        }) {
            val texts = textNodes().values.map { it.layoutInput.text.text }
            assertTrue("Expected 5-char CJK split 2+3 in $texts", "任务\n管理器" in texts)
            assertTrue("Expected 4-char CJK unbroken in $texts", "切换应用" in texts)
            assertTrue("Expected 6-char CJK split 4+2 in $texts", "截取选定\n区域" in texts)
            assertTrue("Expected 3-char CJK unbroken in $texts", "全屏化" in texts)
            assertTrue("Expected English unbroken in $texts", "Switch app" in texts)
            assertTrue("Expected mixed script unbroken in $texts", "AI助手" in texts)
        }

        LargeTextAndNarrowLayoutTest().withScene(402, 874, RemoteDesktopMetrics.MAX_FONT_SCALE, locale = "zh-Hans", content = {
            val style = YuyuType.button.copy(
                fontSize = 12.5.sp,
                lineHeight = 15.sp,
                fontWeight = FontWeight.Medium,
                textAlign = TextAlign.Center,
            )
            Column {
                Box(Modifier.width(58.dp)) {
                    SidewaysShortcutLabel(label = "任务管理器", style = style, color = HudInk, maxWidth = 58.dp)
                }
            }
        }) {
            val texts = textNodes().values.map { it.layoutInput.text.text }
            assertTrue("Large text must not insert forced newline in $texts", "任务管理器" in texts)
        }
    }

    @Test
    fun clipShortcutNameValueDefersClippingDuringImeCompositionAndClipsOnCommit() {
        val prefix = "汉".repeat(22)
        val composingText = prefix + "zhongwen"
        val composingValue = TextFieldValue(
            text = composingText,
            selection = TextRange(composingText.length),
            composition = TextRange(prefix.length, composingText.length),
        )
        // Active composition is kept intact even past 24 characters.
        assertEquals(composingValue, clipShortcutNameValue(composingValue))
        val composingDraft = ShortcutDraft(modifiers = listOf(META), code = "KeyB").editName(composingText, composing = true)
        assertEquals(composingText, composingDraft.name)
        assertTrue(composingDraft.canSave(mac = true))

        // Once composition commits (composition == null), name is clipped to 24 code points and selection is clamped.
        val committedText = "汉".repeat(25)
        val committed = clipShortcutNameValue(
            TextFieldValue(text = committedText, selection = TextRange(committedText.length), composition = null),
        )
        assertEquals("汉".repeat(24), committed.text)
        assertEquals(TextRange(24), committed.selection)
        assertNull(committed.composition)

        // Surrogate-pair emojis stay whole at the 24-code-point boundary and control characters are stripped.
        val emoji25 = "🎨".repeat(25)
        val clippedEmoji = clipShortcutNameValue(TextFieldValue(text = emoji25, selection = TextRange(emoji25.length)))
        assertEquals("🎨".repeat(24), clippedEmoji.text)
        assertEquals(TextRange("🎨".repeat(24).length), clippedEmoji.selection)
        assertEquals("abcd", clipShortcutNameValue(TextFieldValue("ab\nc\u0007d")).text)
    }
}
