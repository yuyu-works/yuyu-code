package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.KeyEvent
import com.anzhiyu.yuyucode.kit.model.StickyModifierState

/** The toolbar and the local field can report the same keyboard handoff in either order. */
internal fun RemoteDesktopSessionController.openKeyboard(show: () -> Unit) {
    screenInput.openKeyboard(::releasePhysicalKeys, show)
}

internal fun RemoteDesktopSessionController.onKeyboardFocusChanged(focused: Boolean) {
    if (focused) openKeyboard {}
}

internal fun RemoteDesktopSessionController.panelShortcut(
    shortcut: RemoteDesktopShortcut,
    mac: Boolean,
    sendKey: (RemoteKey) -> Unit,
) {
    if (!clipboardAccess.allowed) return
    val key = shortcutKey(shortcut, mac)
    if (shortcut == RemoteDesktopShortcut.PASTE && pasteFromPhone { sendInput(key.press()) }) return
    sendKey(key)
}

internal fun RemoteDesktopSessionController.externalKeyEvent(
    event: KeyEvent,
    mac: Boolean,
    sticky: StickyModifierState,
    onPress: (StickyModifierState) -> Unit,
): Boolean {
    val raw = externalKey(event, mac) ?: return false
    val keys = screenInput.physicalKeys
    if (event.action == KeyEvent.ACTION_UP) {
        keys.up(event.deviceId, event.keyCode)
    } else if (event.action == KeyEvent.ACTION_DOWN && clipboardAccess.acceptsInput) {
        val key = raw.withArmed(sticky.activeModifiers())
        val enabled = canPasteImages
        val paste = enabled && key == shortcutKey(RemoteDesktopShortcut.PASTE, mac)
        val repeat = event.repeatCount > 0
        val stroke = keys.down(event.deviceId, event.keyCode, repeat, paste) ?: return true
        if (enabled && repeat && stroke.paste) return true
        onPress(sticky.consumeOneShot())
        if (!repeat && paste && pasteFromPhone(physical = true) { sendInput(key.press()) }) return true
        screenInput.send(stroke.press(key.code, key.modifiers))
    }
    return true
}
