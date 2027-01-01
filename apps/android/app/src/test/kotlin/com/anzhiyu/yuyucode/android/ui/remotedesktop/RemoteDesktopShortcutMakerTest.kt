package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.view.InputDevice
import android.view.KeyEvent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.ALT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.CTRL
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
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
    private fun externalKeyDown(keyCode: Int, metaState: Int = 0): KeyEvent =
        KeyEvent(0L, 0L, KeyEvent.ACTION_DOWN, keyCode, 0, metaState, 7, 0, 0, InputDevice.SOURCE_KEYBOARD)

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
}
