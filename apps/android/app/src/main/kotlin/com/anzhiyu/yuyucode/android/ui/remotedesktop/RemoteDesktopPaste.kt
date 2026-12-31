package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.view.KeyEvent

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
    if (event.action == KeyEvent.ACTION_DOWN && clipboardAccess.allowed) {
        if (imagesNegotiated && key == shortcutKey(RemoteDesktopShortcut.PASTE, mac)) {
            if (event.repeatCount > 0 || pasteShortcut(key, mac, physical = true)) return true
        }
        sendKey(key)
    }
    return true
}
