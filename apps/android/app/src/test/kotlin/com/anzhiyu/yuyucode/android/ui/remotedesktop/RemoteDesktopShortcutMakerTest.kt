package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.app.Application
import android.view.KeyEvent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.CTRL
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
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

            // Recognized 19-char English names stay intact and names up to 24 code points are accepted.
            setName("Switch to previous input")
            assertEquals("Switch to previous input", draft.value.name)
            // Names longer than 24 code points are rejected by editName.
            setName("1234567890123456789012345")
            assertEquals("Switch to previous input", draft.value.name)

            // Auto-filling a 19-char recognized English name keeps the full name without truncation.
            val fresh = ShortcutDraft().toggleModifier(CTRL, mac = true).selectCode("Space", mac = true)
            assertEquals(YuyuStrings.t("Switch input source"), fresh.name)
            assertTrue(fresh.canSave(mac = true))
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

            // Windows Hold buttons: Ctrl, Alt, Shift, Win.
            click("Win")
            click("E")
            assertEquals(RemoteShortcutKey("KeyE", listOf(META)), draft.value.currentKey(mac = false))
            assertEquals(YuyuStrings.t("File Explorer"), draft.value.name)

            // External keyboard key event translates and switches the picker tab cleanly.
            val f12Event = KeyEvent(0L, 0L, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_F12, 0, KeyEvent.META_CTRL_ON)
            val captured = checkNotNull(externalKey(f12Event, mac = false))
            draft.value = draft.value.applyExternalKey(captured, mac = false)
            settle()
            assertEquals(RemoteShortcutKey("F12", listOf(CTRL)), draft.value.currentKey(mac = false))
            assertEquals(ShortcutKeyTab.FUNCTION_KEYS, draft.value.tab)
            // Standalone modifier key is ignored by external key capture.
            val metaOnly = KeyEvent(0L, 0L, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_META_LEFT, 0, KeyEvent.META_META_ON)
            assertEquals(null, externalKey(metaOnly, mac = false))
        }
    }

    @Test
    fun editingWindowsStartMenuAllowsHandToggleOnly() {
        val startMenu = RemoteShortcut.groups(emptyList(), mac = false).others.single { it.id == "startMenu" }
        val edit = ShortcutDraft.forEdit(startMenu, mac = false)
        assertTrue(edit.isEditing)
        assertTrue(edit.editingPreset)
        assertTrue(edit.canSave(mac = false))
        assertTrue(edit.copy(hand = true).canSave(mac = false))
        // Custom shortcuts may never bind standalone MetaLeft.
        assertFalse(edit.editName("My Start").canSave(mac = false))
        assertFalse(edit.toggleModifier(CTRL, mac = false).canSave(mac = false))
        assertTrue(edit.toggleModifier(CTRL, mac = false).selectCode("KeyK", mac = false).canSave(mac = false))
    }
}
