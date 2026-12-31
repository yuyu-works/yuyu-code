package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import kotlinx.serialization.json.Json

internal class DesktopShortcutList(
    private val host: HostModel,
    private val prefs: RemoteDesktopPrefs,
    server: String,
    mac: Boolean,
) {
    private val os = if (mac) "mac" else "windows"
    private val owner = "$server/${host.id}/$os"
    private var local by mutableStateOf(runCatching {
        RemoteShortcut.read(prefs.shortcuts(owner)?.let { Json.parseToJsonElement(it) })
    }.getOrDefault(RemoteShortcut.defaults))

    fun items(state: HostUiState): List<RemoteShortcut> {
        if (!state.hostSettingsLoaded) return RemoteShortcut.defaults
        val remote = state.desktopShortcuts ?: return local
        return host.desktopShortcutWrites.draft(os, state.connectionEpoch) ?: RemoteShortcut.read(remote[os])
    }

    fun add(item: RemoteShortcut) = edit { it + item }

    fun remove(item: RemoteShortcut) = edit { items -> items.filterNot { it.id == item.id } }

    fun edit(change: (List<RemoteShortcut>) -> List<RemoteShortcut>) {
        val state = host.state.value
        if (!host.isOnline || !state.hostSettingsLoaded) return
        val current = items(state)
        val next = change(current)
        if (next == current || next.size > RemoteShortcut.LIMIT || next.distinctBy { it.id }.size != next.size) return
        if (state.desktopShortcuts != null) {
            host.desktopShortcutWrites.submit(os, next)
        } else {
            prefs.setShortcuts(owner, RemoteShortcut.encode(next).toString())
            local = next
        }
    }
}

/** The strip and the trial button use only their own modifiers. */
internal fun RemoteDesktopSessionController.sendShortcut(
    input: RemoteDesktopInput,
    item: RemoteShortcut,
    mac: Boolean,
    locked: Boolean,
): Boolean {
    if (locked || !uiState.value.canControl) return false
    if (item.id != "paste" || !pasteFromPhone()) {
        item.resolve(mac).events().forEach(input::send)
    }
    return true
}

internal fun RemoteDesktopSessionUiState.showShortcutStrip(
    locked: Boolean,
    typing: Boolean,
    voice: Boolean,
    panel: Boolean,
): Boolean = canControl && !locked && !typing && !voice && !panel

internal fun RemoteShortcut.symbol(mac: Boolean) = resolve(mac).symbol(mac, YuyuStrings.t("Space"))

internal fun RemoteShortcut.label(mac: Boolean): String = when (id) {
    "copy" -> YuyuStrings.t("Copy")
    "paste" -> YuyuStrings.t("Paste")
    "undo" -> YuyuStrings.t("Undo")
    "switchApp" -> YuyuStrings.t("Switch app")
    "screenshot" -> YuyuStrings.t("Screenshot (remote desktop)")
    "selectAll" -> YuyuStrings.t("Select all")
    "save" -> YuyuStrings.t("Save")
    "closeWindow" -> YuyuStrings.t("Close window")
    "newTab" -> YuyuStrings.t("New tab (remote desktop)")
    "search" -> if (mac) YuyuStrings.t("Search (Mac shortcut)") else YuyuStrings.t("Search")
    "inputSource" -> YuyuStrings.t("Input source")
    "forceQuit" -> if (mac) YuyuStrings.t("Force quit") else YuyuStrings.t("Task Manager")
    else -> name ?: symbol(mac)
}
