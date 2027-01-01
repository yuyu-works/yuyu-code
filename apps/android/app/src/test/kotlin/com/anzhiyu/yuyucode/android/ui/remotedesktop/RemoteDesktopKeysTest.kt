package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.KeyEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.ALT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.CTRL
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RemoteDesktopKeysTest {

    @Test
    fun `shortcuts are the keys of the computer they are for`() {
        val mac = RemoteDesktopShortcut.entries.associateWith { shortcutKey(it, mac = true) }
        assertEquals(RemoteKey("ArrowUp", listOf(CTRL)), mac[RemoteDesktopShortcut.ALL_WINDOWS])
        assertEquals(RemoteKey("F11"), mac[RemoteDesktopShortcut.DESKTOP])
        assertEquals(RemoteKey("KeyC", listOf(META)), shortcutKey(RemoteDesktopShortcut.COPY, mac = true))
        assertEquals(RemoteKey("KeyV", listOf(META)), shortcutKey(RemoteDesktopShortcut.PASTE, mac = true))
        assertEquals(RemoteKey("KeyZ", listOf(META)), shortcutKey(RemoteDesktopShortcut.UNDO, mac = true))
        assertEquals(RemoteKey("Tab", listOf(META)), shortcutKey(RemoteDesktopShortcut.SWITCH_APP, mac = true))
        assertEquals(RemoteKey("Space", listOf(META)), RemoteShortcut.presetKey("search", mac = true))
        assertNull(RemoteShortcut.presetKey("startMenu", mac = true))

        val windows = RemoteDesktopShortcut.entries.associateWith { shortcutKey(it, mac = false) }
        assertEquals(RemoteKey("Tab", listOf(META)), windows[RemoteDesktopShortcut.ALL_WINDOWS])
        assertEquals(RemoteKey("KeyD", listOf(META)), windows[RemoteDesktopShortcut.DESKTOP])
        assertEquals(RemoteKey("KeyC", listOf(CTRL)), shortcutKey(RemoteDesktopShortcut.COPY, mac = false))
        assertEquals(RemoteKey("KeyV", listOf(CTRL)), shortcutKey(RemoteDesktopShortcut.PASTE, mac = false))
        assertEquals(RemoteKey("KeyZ", listOf(CTRL)), shortcutKey(RemoteDesktopShortcut.UNDO, mac = false))
        assertEquals(RemoteKey("Tab", listOf(ALT)), shortcutKey(RemoteDesktopShortcut.SWITCH_APP, mac = false))
        assertEquals(RemoteKey("MetaLeft"), RemoteShortcut.presetKey("startMenu", mac = false))
        assertNull(RemoteShortcut.presetKey("search", mac = false))
    }

    @Test
    fun `an external keyboard trades Ctrl and Command and keys on screen do not`() {
        fun held(mac: Boolean, ctrl: Boolean = false, meta: Boolean = false, alt: Boolean = false, shift: Boolean = false) =
            externalKeyModifiers(ctrl = ctrl, alt = alt, shift = shift, meta = meta, mac = mac)
        assertEquals(listOf(META), held(mac = true, ctrl = true))
        assertEquals(listOf(META), held(mac = true, meta = true))
        assertEquals(listOf(CTRL), held(mac = false, meta = true))
        assertEquals(listOf(CTRL), held(mac = false, ctrl = true))
        for (mac in listOf(true, false)) {
            assertEquals(listOf(CTRL, META), held(mac, ctrl = true, meta = true), "both down are meant as they are")
            assertEquals(listOf(ALT, SHIFT), held(mac, alt = true, shift = true))
        }

        // The key cap on screen says Control on a Mac and Win on Windows, and that is what goes out.
        for (modifier in listOf(CTRL, META)) {
            assertEquals(
                listOf(RemoteDesktopInputEvent.Key("KeyC", modifiers = listOf(modifier))),
                typedInput("c", listOf(modifier)),
            )
        }
    }

    @Test
    fun `typing goes over as text and as keys while a modifier is armed`() {
        assertEquals(listOf(RemoteDesktopInputEvent.Text("Hello, \u4f60\u597d")), typedInput("Hello, \u4f60\u597d", emptyList()))
        assertEquals(
            listOf(
                RemoteDesktopInputEvent.Text("ls"),
                RemoteDesktopInputEvent.Key("Enter"),
                RemoteDesktopInputEvent.Key("Backspace"),
            ),
            typedInput("ls\r\u007F", emptyList()),
        )
        // A capital can be the phone's own idea, while a shifted symbol was picked as such.
        assertEquals(
            listOf(RemoteDesktopInputEvent.Key("KeyC", modifiers = listOf(META))),
            typedInput("C", listOf(META)),
        )
        assertEquals(
            listOf(RemoteDesktopInputEvent.Key("Slash", modifiers = listOf(META, SHIFT))),
            typedInput("?", listOf(META)),
        )
        assertEquals(
            listOf(RemoteDesktopInputEvent.Key("BracketLeft", modifiers = listOf(CTRL))),
            typedInput("[", listOf(CTRL)),
        )
        assertEquals(listOf(RemoteDesktopInputEvent.Text("\u4f60")), typedInput("\u4f60", listOf(CTRL)), "no such key")
    }

    @Test
    fun `an external keyboard's keys go by their place`() {
        assertEquals("KeyA", externalKeyCode(KeyEvent.KEYCODE_A))
        assertEquals("KeyZ", externalKeyCode(KeyEvent.KEYCODE_Z))
        assertEquals("Digit0", externalKeyCode(KeyEvent.KEYCODE_0))
        assertEquals("F11", externalKeyCode(KeyEvent.KEYCODE_F11))
        assertEquals("Numpad7", externalKeyCode(KeyEvent.KEYCODE_NUMPAD_7))
        assertEquals("ArrowUp", externalKeyCode(KeyEvent.KEYCODE_DPAD_UP))
        assertEquals("Backspace", externalKeyCode(KeyEvent.KEYCODE_DEL))
        for (own in listOf(KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_CTRL_LEFT)) {
            assertNull(externalKeyCode(own))
        }
    }
}
