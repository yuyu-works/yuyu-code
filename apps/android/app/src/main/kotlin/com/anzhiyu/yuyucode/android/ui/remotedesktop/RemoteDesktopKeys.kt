package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.KeyEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey

internal typealias RemoteKey = RemoteShortcutKey

internal fun RemoteKey.withArmed(armed: List<RemoteDesktopModifier>): RemoteKey =
    if (armed.isEmpty()) this else copy(modifiers = (armed + modifiers).distinct())

internal fun RemoteKey.press(): RemoteDesktopInputEvent.Key =
    RemoteDesktopInputEvent.Key(code, modifiers = modifiers)

internal enum class RemoteDesktopShortcut { ALL_WINDOWS, DESKTOP, COPY, PASTE, UNDO, SWITCH_APP }

/** Permanent toolbar actions and the shared preset key bindings. */
internal fun shortcutKey(shortcut: RemoteDesktopShortcut, mac: Boolean): RemoteKey = when (shortcut) {
    RemoteDesktopShortcut.COPY -> checkNotNull(RemoteShortcut.presetKey("copy", mac))
    RemoteDesktopShortcut.PASTE -> checkNotNull(RemoteShortcut.presetKey("paste", mac))
    RemoteDesktopShortcut.UNDO -> checkNotNull(RemoteShortcut.presetKey("undo", mac))
    RemoteDesktopShortcut.SWITCH_APP -> checkNotNull(RemoteShortcut.presetKey("switchApp", mac))
    RemoteDesktopShortcut.ALL_WINDOWS ->
        checkNotNull(RemoteShortcut.presetKey(if (mac) "allWindows" else "taskView", mac))
    RemoteDesktopShortcut.DESKTOP -> checkNotNull(RemoteShortcut.presetKey("showDesktop", mac))
}

private const val PLAIN_SYMBOLS = "`-=[]\\;',./"
private const val SHIFTED_SYMBOLS = "~_+{}|:\"<>?"
private val SymbolCodes = listOf(
    "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash",
    "Semicolon", "Quote", "Comma", "Period", "Slash",
)

internal fun keyOf(typed: Char): RemoteKey? = when (typed) {
    // A capital may be the keyboard's own idea at the start of a sentence, so it adds no Shift.
    in 'a'..'z', in 'A'..'Z' -> RemoteKey("Key${typed.uppercaseChar()}")
    in '0'..'9' -> RemoteKey("Digit$typed")
    ' ' -> RemoteKey("Space")
    '\t' -> RemoteKey("Tab")
    '\r', '\n' -> RemoteKey("Enter")
    '\b', '\u007F' -> RemoteKey("Backspace")
    in PLAIN_SYMBOLS -> RemoteKey(SymbolCodes[PLAIN_SYMBOLS.indexOf(typed)])
    in SHIFTED_SYMBOLS ->
        RemoteKey(SymbolCodes[SHIFTED_SYMBOLS.indexOf(typed)], listOf(RemoteDesktopModifier.SHIFT))
    else -> null
}

/**
 * Input for the computer from what the phone's keyboard typed. Text goes over as text, so that any
 * language arrives as written. With [modifiers] armed a single character is a shortcut instead.
 */
internal fun typedInput(
    text: String,
    modifiers: List<RemoteDesktopModifier>,
): List<RemoteDesktopInputEvent> {
    if (modifiers.isNotEmpty()) {
        val key = text.singleOrNull()?.let(::keyOf)
        if (key != null) {
            return listOf(
                RemoteDesktopInputEvent.Key(key.code, modifiers = (modifiers + key.modifiers).distinct()),
            )
        }
    }
    val events = ArrayList<RemoteDesktopInputEvent>()
    val run = StringBuilder()
    fun endRun() {
        if (run.isNotEmpty()) events += RemoteDesktopInputEvent.Text(run.toString())
        run.clear()
    }
    for (typed in text) {
        when (typed) {
            '\r', '\n', '\t', '\b', '\u007F' -> {
                endRun()
                keyOf(typed)?.let { events += RemoteDesktopInputEvent.Key(it.code) }
            }
            else -> run.append(typed)
        }
    }
    endRun()
    return events
}

/**
 * Modifiers held on an external keyboard, as the computer means them. Ctrl+C on a Mac and
 * Command+C on Windows are both copy, so the two trade places unless both are down. Keys on screen
 * are the computer's own already and are sent as they are.
 */
internal fun externalKeyModifiers(
    ctrl: Boolean,
    alt: Boolean,
    shift: Boolean,
    meta: Boolean,
    mac: Boolean,
): List<RemoteDesktopModifier> = buildList {
    if (ctrl) add(if (mac && !meta) RemoteDesktopModifier.META else RemoteDesktopModifier.CTRL)
    if (meta) add(if (!mac && !ctrl) RemoteDesktopModifier.CTRL else RemoteDesktopModifier.META)
    if (alt) add(RemoteDesktopModifier.ALT)
    if (shift) add(RemoteDesktopModifier.SHIFT)
}

/** Physical modifiers as pressed, without trading Ctrl and Meta (used when recording shortcuts). */
internal fun physicalKeyModifiers(
    ctrl: Boolean,
    alt: Boolean,
    shift: Boolean,
    meta: Boolean,
): List<RemoteDesktopModifier> = buildList {
    if (ctrl) add(RemoteDesktopModifier.CTRL)
    if (alt) add(RemoteDesktopModifier.ALT)
    if (shift) add(RemoteDesktopModifier.SHIFT)
    if (meta) add(RemoteDesktopModifier.META)
}

/** The computer's key for an Android key code, or null for the keys that stay with this device. */
internal fun externalKeyCode(keyCode: Int): String? = when (keyCode) {
    in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z -> "Key${'A' + (keyCode - KeyEvent.KEYCODE_A)}"
    in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> "Digit${keyCode - KeyEvent.KEYCODE_0}"
    in KeyEvent.KEYCODE_F1..KeyEvent.KEYCODE_F12 -> "F${keyCode - KeyEvent.KEYCODE_F1 + 1}"
    in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> "Numpad${keyCode - KeyEvent.KEYCODE_NUMPAD_0}"
    else -> ExternalKeyCodes[keyCode]
}

private val ExternalKeyCodes: Map<Int, String> = mapOf(
    KeyEvent.KEYCODE_ESCAPE to "Escape",
    KeyEvent.KEYCODE_TAB to "Tab",
    KeyEvent.KEYCODE_ENTER to "Enter",
    KeyEvent.KEYCODE_NUMPAD_ENTER to "NumpadEnter",
    KeyEvent.KEYCODE_DEL to "Backspace",
    KeyEvent.KEYCODE_FORWARD_DEL to "Delete",
    KeyEvent.KEYCODE_SPACE to "Space",
    KeyEvent.KEYCODE_DPAD_UP to "ArrowUp",
    KeyEvent.KEYCODE_DPAD_DOWN to "ArrowDown",
    KeyEvent.KEYCODE_DPAD_LEFT to "ArrowLeft",
    KeyEvent.KEYCODE_DPAD_RIGHT to "ArrowRight",
    KeyEvent.KEYCODE_MOVE_HOME to "Home",
    KeyEvent.KEYCODE_MOVE_END to "End",
    KeyEvent.KEYCODE_PAGE_UP to "PageUp",
    KeyEvent.KEYCODE_PAGE_DOWN to "PageDown",
    KeyEvent.KEYCODE_GRAVE to "Backquote",
    KeyEvent.KEYCODE_MINUS to "Minus",
    KeyEvent.KEYCODE_EQUALS to "Equal",
    KeyEvent.KEYCODE_LEFT_BRACKET to "BracketLeft",
    KeyEvent.KEYCODE_RIGHT_BRACKET to "BracketRight",
    KeyEvent.KEYCODE_BACKSLASH to "Backslash",
    KeyEvent.KEYCODE_SEMICOLON to "Semicolon",
    KeyEvent.KEYCODE_APOSTROPHE to "Quote",
    KeyEvent.KEYCODE_COMMA to "Comma",
    KeyEvent.KEYCODE_PERIOD to "Period",
    KeyEvent.KEYCODE_SLASH to "Slash",
    KeyEvent.KEYCODE_NUMPAD_DOT to "NumpadDecimal",
    KeyEvent.KEYCODE_NUMPAD_ADD to "NumpadAdd",
    KeyEvent.KEYCODE_NUMPAD_SUBTRACT to "NumpadSubtract",
    KeyEvent.KEYCODE_NUMPAD_MULTIPLY to "NumpadMultiply",
    KeyEvent.KEYCODE_NUMPAD_DIVIDE to "NumpadDivide",
)
