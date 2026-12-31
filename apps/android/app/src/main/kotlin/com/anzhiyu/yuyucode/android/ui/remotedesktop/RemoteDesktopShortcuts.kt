package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import kotlinx.serialization.json.Json

internal class DesktopShortcutList(
    private val host: HostModel,
    private val prefs: RemoteDesktopPrefs,
    server: String,
    mac: Boolean,
    accountId: String?,
) {
    private val os = if (mac) "mac" else "windows"
    private val owner = "$server/${host.id}/$os/" + (accountId?.let { "account:$it" } ?: "signed-out")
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

    /** Reorder the surviving entries without removing anything received during the drag. */
    fun reorder(from: Int, to: Int, initial: List<String>, final: List<String>) {
        if (from == to || initial.getOrNull(from) != final.getOrNull(to)) return
        edit { current ->
            val byId = current.associateBy { it.id }
            val moved = final.mapNotNull(byId::get).iterator()
            current.map { if (it.id in initial) moved.next() else it }
        }
    }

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
    if (locked || !canSendShortcut()) return false
    val key = item.resolve(mac)
    if (!pasteShortcut(key, mac)) key.events().forEach(input::send)
    return true
}

internal val RemoteDesktopSessionUiState.allowsShortcuts: Boolean
    get() = canControl && (fallbackBitmap != null || hasSurfaceFrame) && !hostWait.locked &&
        (activeController == null || activeController.viewerId == viewerId)

internal fun RemoteDesktopSessionUiState.showShortcutStrip(
    locked: Boolean,
    typing: Boolean,
    voice: Boolean,
    panel: Boolean,
): Boolean = allowsShortcuts && !locked && !typing && !voice && !panel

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

internal val shortcutModifiers = listOf(
    RemoteDesktopModifier.CTRL, RemoteDesktopModifier.ALT, RemoteDesktopModifier.SHIFT, RemoteDesktopModifier.META,
)

internal data class ShortcutDraft(
    private val selected: List<RemoteDesktopModifier> = emptyList(),
    val key: RemoteShortcutKey? = null,
    val name: String = "",
) {
    val code = key?.code
    val modifiers = shortcutModifiers.filter { it in selected || it in key?.modifiers.orEmpty() }

    fun toggle(modifier: RemoteDesktopModifier) = copy(
        selected = if (modifier in modifiers) selected - modifier else selected + modifier,
        key = key?.copy(modifiers = key.modifiers - modifier),
    )

    fun type(text: String): ShortcutDraft {
        if (text.isEmpty()) return copy(key = null)
        val typed = keyOf(text.last()) ?: return this
        return copy(key = typed)
    }

    fun item(): RemoteShortcut? {
        if (code == null || !RemoteShortcut.validName(name)) return null
        return RemoteShortcut.custom(RemoteShortcutKey(code, modifiers), name)
    }
}
