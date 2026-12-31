package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.KeyEvent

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
    if (!pasteShortcut(key, mac)) sendKey(key)
}

internal fun RemoteDesktopSessionController.externalKeyEvent(
    event: KeyEvent,
    mac: Boolean,
    sendKey: (RemoteKey) -> Unit,
): Boolean {
    val key = externalKey(event, mac) ?: return false
    if (event.action == KeyEvent.ACTION_UP) {
        screenInput.physicalKeys.up(event.deviceId, event.keyCode)
    } else if (event.action == KeyEvent.ACTION_DOWN && clipboardAccess.acceptsInput) {
        if (imagesNegotiated && key == shortcutKey(RemoteDesktopShortcut.PASTE, mac)) {
            if (event.repeatCount > 0 || pasteShortcut(key, mac, physical = true)) return true
        }
        val stroke = screenInput.physicalKeys.down(event.deviceId, event.keyCode, event.repeatCount > 0) ?: return true
        sendKey(key.copy(stroke = stroke))
    }
    return true
}
