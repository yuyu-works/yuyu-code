package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** This viewer keeps only confirmed keys. Opening the sheet always starts a new read. */
internal class DesktopShortcutList(
    private val host: HostModel,
    private val prefs: RemoteDesktopPrefs,
    server: String,
    mac: Boolean,
    account: AccountStatus,
    private val scope: CoroutineScope,
    private val currentOwner: () -> Boolean,
) {
    private val os = if (mac) "mac" else "windows"
    private val owner = when (account) {
        is AccountStatus.SignedIn -> "account:" + account.account.profile.id
        is AccountStatus.SignedOut -> "signed-out"
        AccountStatus.SigningIn -> null
    }?.let { "$server/${host.id}/$os/$it" }
    private val link = host.voiceConnection
    private val store = host.desktopShortcuts
    private var request: Job? = null
    private var readAt = -1L
    private var local = false
    private var open by mutableStateOf(false)
    private enum class Phase { Loading, Failed, Ready, Saving }
    private var phase by mutableStateOf(Phase.Loading)
    var items by mutableStateOf(RemoteShortcut.defaults)
        private set
    var saveFailed by mutableStateOf(false)
        private set

    private fun here() = link != null && host.voiceConnection === link && host.scopeJob?.isActive == true && currentOwner()

    val editing get() = open && here()
    val loading get() = phase == Phase.Loading
    val readFailed get() = phase == Phase.Failed
    val saving get() = phase == Phase.Saving
    val canEdit get() = editing && phase == Phase.Ready && readAt == store.changes.value

    suspend fun watch() {
        try {
            store.changes.collect { revision ->
                if (!saving && readAt != revision) read()
            }
        } finally {
            request?.cancel()
            readAt = -1L
            phase = Phase.Loading
            close()
        }
    }

    fun open() {
        if (!here() || open) return
        open = true
        saveFailed = false
        read()
    }

    fun close() {
        open = false
    }

    fun retry() {
        if (editing && readFailed) read()
    }

    private fun readLocal(key: String) = RemoteShortcut.read(prefs.shortcuts(key)?.let { Json.parseToJsonElement(it) })

    private fun read() {
        request?.cancel()
        readAt = store.changes.value
        if (owner == null) {
            phase = Phase.Failed
            return
        }
        phase = Phase.Loading
        request = scope.launch {
            store.awaitWrite()
            if (!here()) return@launch
            val confirmed = try {
                val lists = host.client.hostSettings().desktopShortcuts
                if (!isActive || !here() || readAt != store.changes.value) return@launch
                local = lists == null
                if (lists == null) readLocal(owner) else RemoteShortcut.read(lists[os])
            } catch (_: Exception) {
                if (isActive && here()) phase = Phase.Failed
                return@launch
            }
            items = confirmed
            phase = Phase.Ready
        }
    }

    fun add(item: RemoteShortcut) = edit(items + item)

    fun remove(item: RemoteShortcut) = edit(items.filterNot { it.id == item.id })

    fun reorder(from: Int, to: Int, initial: List<String>, final: List<String>) {
        if (from == to || initial.getOrNull(from) != final.getOrNull(to) || initial != items.map { it.id }) return
        edit(items.toMutableList().apply { add(to, removeAt(from)) })
    }

    private fun edit(next: List<RemoteShortcut>) {
        val key = owner ?: return
        if (!canEdit || next == items || next.size > RemoteShortcut.LIMIT ||
            next.distinctBy { it.id }.size != next.size
        ) return
        val revision = readAt
        saveFailed = false
        phase = Phase.Saving
        val saved = store.save {
            check(here() && revision == store.changes.value)
            val encoded = RemoteShortcut.encode(next)
            if (local) {
                prefs.setShortcuts(key, encoded.toString())
                readLocal(key)
            } else {
                val patch = HostSettingsPatch(buildJsonObject {
                    put("remoteDesktop", buildJsonObject {
                        put("shortcuts", buildJsonObject { put(os, encoded) })
                    })
                })
                val reply = host.client.updateHostSettings(patch)
                RemoteShortcut.read(checkNotNull(reply.desktopShortcuts)[os])
            }
        } ?: return read()
        request = scope.launch {
            val confirmed = try { saved.await() } catch (_: Exception) { null }
            if (!isActive || !here()) return@launch
            if (confirmed != null) items = confirmed else saveFailed = editing
            phase = Phase.Ready
            if (readAt != store.changes.value) read()
        }
    }
}

internal fun RemoteDesktopSessionController.pasteShortcut(key: RemoteKey, mac: Boolean): Boolean {
    if (key != shortcutKey(RemoteDesktopShortcut.PASTE, mac)) return false
    clipboardAccess.macHost = mac
    return pasteFromPhone { sendInput(key.press()) }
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
