package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutEntry
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutGroups
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutItem
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** This viewer keeps only confirmed delta entries. Opening the manager always starts a fresh read. */
internal class DesktopShortcutList(
    private val host: HostModel,
    private val prefs: RemoteDesktopPrefs,
    server: String,
    val mac: Boolean,
    account: AccountStatus,
    private val scope: CoroutineScope,
    private val canManageProvider: () -> Boolean = { true },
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
    var entries by mutableStateOf<List<RemoteShortcutEntry>>(emptyList())
        private set
    var saveFailed by mutableStateOf(false)
        private set

    private fun here(): Boolean =
        link != null && host.voiceConnection === link && host.scopeJob?.isActive == true && currentOwner()

    val groups: RemoteShortcutGroups get() = RemoteShortcut.groups(entries, mac)
    val hand: List<RemoteShortcutItem> get() = groups.hand
    val others: List<RemoteShortcutItem> get() = groups.others
    val panelItems: List<RemoteShortcutItem> get() = RemoteShortcut.panelItems(entries, mac)

    val canManage: Boolean get() = here() && canManageProvider()
    val editing: Boolean get() = open && canManage
    val loading: Boolean get() = phase == Phase.Loading
    val readFailed: Boolean get() = phase == Phase.Failed
    val saving: Boolean get() = phase == Phase.Saving
    val canEdit: Boolean get() = editing && phase == Phase.Ready && readAt == store.changes.value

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
        if (!canManage || open) return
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

    private fun readLocal(key: String): List<RemoteShortcutEntry> {
        val raw = prefs.shortcuts(key) ?: return emptyList()
        val parsed = runCatching { Json.parseToJsonElement(raw) }.getOrNull()
        return RemoteShortcut.read(parsed, mac)
    }

    private fun read(preserveSaveFailed: Boolean = false) {
        request?.cancel()
        readAt = store.changes.value
        if (owner == null) {
            saveFailed = false
            phase = Phase.Failed
            return
        }
        if (!preserveSaveFailed) saveFailed = false
        phase = Phase.Loading
        request = scope.launch {
            store.awaitWrite()
            if (!here()) return@launch
            val confirmed = try {
                val lists = host.client.hostSettings().desktopShortcuts
                if (!isActive || !here() || readAt != store.changes.value) return@launch
                local = lists == null
                if (lists == null) readLocal(owner) else RemoteShortcut.read(lists[os], mac)
            } catch (_: Exception) {
                if (isActive && here()) {
                    saveFailed = false
                    phase = Phase.Failed
                }
                return@launch
            }
            entries = confirmed
            phase = Phase.Ready
            if (readAt != store.changes.value) read(preserveSaveFailed = preserveSaveFailed)
        }
    }

    fun moveToHand(id: String) = edit(RemoteShortcut.moveToHand(entries, id, mac))

    fun removeFromHand(id: String) = edit(RemoteShortcut.removeFromHand(entries, id, mac))

    fun reorderHand(from: Int, to: Int, initial: List<String>, final: List<String>) {
        if (from == to || initial.getOrNull(from) != final.getOrNull(to) || initial != hand.map { it.id }) return
        edit(RemoteShortcut.reorderHand(entries, from, to, mac))
    }

    fun addShortcut(
        key: RemoteShortcutKey,
        name: String,
        hand: Boolean,
        nameEdited: Boolean,
    ): RemoteShortcut.MutationResult {
        if (!canEdit) return RemoteShortcut.MutationResult.Invalid
        val result = RemoteShortcut.addShortcut(entries, key, name, hand, mac, nameEdited)
        if (result is RemoteShortcut.MutationResult.Ok) edit(result.entries)
        return result
    }

    fun editShortcut(
        targetId: String,
        key: RemoteShortcutKey,
        name: String,
        hand: Boolean,
        nameEdited: Boolean,
    ): RemoteShortcut.MutationResult {
        if (!canEdit) return RemoteShortcut.MutationResult.Invalid
        val result = RemoteShortcut.editShortcut(entries, targetId, key, name, hand, mac, nameEdited)
        if (result is RemoteShortcut.MutationResult.Ok && result.entries != entries) edit(result.entries)
        return result
    }

    fun deleteShortcut(targetId: String) = edit(RemoteShortcut.deleteShortcut(entries, targetId, mac))

    private fun edit(next: List<RemoteShortcutEntry>) {
        val key = owner ?: return
        if (!canEdit || next == entries) return
        val revision = readAt
        saveFailed = false
        phase = Phase.Saving
        val saved = store.save {
            check(here() && canManageProvider() && revision == store.changes.value)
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
                RemoteShortcut.read(checkNotNull(reply.desktopShortcuts)[os], mac)
            }
        } ?: return read()
        request = scope.launch {
            val confirmed = try { saved.await() } catch (_: Exception) { null }
            if (!isActive || !here()) return@launch
            if (confirmed != null) {
                entries = confirmed
                phase = Phase.Ready
                if (readAt != store.changes.value) read()
            } else if (editing) {
                // Reload the host copy after a failed save; if that fails too, show load failure alone.
                saveFailed = true
                read(preserveSaveFailed = true)
            } else {
                phase = Phase.Ready
                if (readAt != store.changes.value) read()
            }
        }
    }
}

internal fun RemoteDesktopSessionController.pasteShortcut(key: RemoteKey, mac: Boolean): Boolean {
    if (!key.sameCombo(shortcutKey(RemoteDesktopShortcut.PASTE, mac))) return false
    clipboardAccess.macHost = mac
    return pasteFromPhone { sendInput(key.press()) }
}

/** Both the hand strip and the Controls panel shortcuts use only their own modifiers. */
internal fun RemoteDesktopSessionController.sendShortcut(
    input: RemoteDesktopInput,
    item: RemoteShortcutItem,
    mac: Boolean,
    locked: Boolean,
): Boolean {
    if (locked || !canSendShortcut()) return false
    val key = item.key
    val literal = key.needsLiteralControl(mac)
    if (literal && !uiState.value.supportsLiteralInput) return false
    if (!pasteShortcut(key, mac)) key.events(literal = literal).forEach(input::send)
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

internal val RemoteShortcutItem.hasDisplayName: Boolean
    get() = preset || !name.isNullOrEmpty()

internal fun RemoteShortcutItem.symbol(mac: Boolean): String =
    key.symbol(mac, YuyuStrings.t("Space"))

internal fun RemoteShortcutItem.label(mac: Boolean): String = when {
    preset -> RemoteShortcut.preset(id)?.let { YuyuStrings.t(it.nameKey) } ?: symbol(mac)
    else -> name?.takeIf { it.isNotEmpty() } ?: symbol(mac)
}

internal fun RemoteDesktopModifier.keyIcon(): YuyuIcon = when (this) {
    RemoteDesktopModifier.META -> YuyuIcon.KeyCommand
    RemoteDesktopModifier.ALT -> YuyuIcon.KeyOption
    RemoteDesktopModifier.CTRL -> YuyuIcon.KeyControl
    RemoteDesktopModifier.SHIFT -> YuyuIcon.KeyShift
}

internal fun shortcutMainKeyText(code: String, mac: Boolean): String = when (code) {
    "MetaLeft" -> if (mac) "⌘" else "Win"
    "Space" -> YuyuStrings.t("Space")
    "Tab" -> "Tab"
    "Escape" -> "Esc"
    "Enter" -> if (mac) "↩" else "Enter"
    "Backspace" -> if (mac) "⌫" else "Backspace"
    "Delete" -> if (mac) "⌦" else "Del"
    else -> RemoteShortcutKey(code).symbol(mac, YuyuStrings.t("Space"))
}

/** Draws Mac modifier icons plus key label, or Windows text combo, matching the approved mocks. */
@Composable
internal fun ShortcutKeyFace(
    key: RemoteShortcutKey,
    mac: Boolean,
    style: TextStyle,
    color: Color,
    iconSize: Dp,
    gap: Dp = 3.dp,
    modifier: Modifier = Modifier,
) {
    if (!mac) {
        Text(
            text = key.symbol(false, YuyuStrings.t("Space")),
            style = style.copy(fontWeight = FontWeight.Medium),
            color = color,
            softWrap = false,
            maxLines = 1,
            modifier = modifier,
        )
        return
    }
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (mod in key.modifiers) {
            YuyuIconView(icon = mod.keyIcon(), size = iconSize, tint = color)
        }
        Text(
            text = shortcutMainKeyText(key.code, mac = true),
            style = style.copy(fontWeight = FontWeight.Medium),
            color = color,
            softWrap = false,
            maxLines = 1,
        )
    }
}

internal enum class ShortcutKeyTab { LETTERS_NUMBERS, FUNCTION_KEYS, OTHER }

internal fun shortcutTabForCode(code: String?): ShortcutKeyTab = when {
    code == null -> ShortcutKeyTab.LETTERS_NUMBERS
    code.startsWith("Key") || code.startsWith("Digit") -> ShortcutKeyTab.LETTERS_NUMBERS
    Regex("F(?:[1-9]|1[0-9]|2[0-4])").matches(code) -> ShortcutKeyTab.FUNCTION_KEYS
    else -> ShortcutKeyTab.OTHER
}

internal fun autoNameForCombo(key: RemoteShortcutKey?, mac: Boolean): String {
    if (key == null) return ""
    val recognized = RemoteShortcut.recognize(key, mac) ?: return ""
    return YuyuStrings.t(recognized.nameKey)
}

internal data class ShortcutDraft(
    val targetId: String? = null,
    val editingPreset: Boolean = false,
    val modifiers: List<RemoteDesktopModifier> = emptyList(),
    val code: String? = null,
    val name: String = "",
    val nameEdited: Boolean = false,
    val hand: Boolean = true,
    val tab: ShortcutKeyTab = ShortcutKeyTab.LETTERS_NUMBERS,
) {
    val isEditing: Boolean get() = targetId != null

    fun currentKey(mac: Boolean): RemoteShortcutKey? = when {
        code != null -> RemoteShortcutKey(code, modifiers).normalized(mac)
        !mac && modifiers == listOf(RemoteDesktopModifier.META) -> RemoteShortcutKey("MetaLeft")
        else -> null
    }

    fun canSave(mac: Boolean): Boolean {
        val k = currentKey(mac) ?: return false
        return k.valid(mac) && RemoteShortcut.validName(name)
    }

    fun toggleModifier(modifier: RemoteDesktopModifier, mac: Boolean): ShortcutDraft {
        val nextMods = if (modifier in modifiers) modifiers - modifier else modifiers + modifier
        val normalizedMods = RemoteShortcutKey("KeyA", nextMods).normalized(mac).modifiers
        val nextCode = if (code == "MetaLeft") null else code
        val next = copy(modifiers = normalizedMods, code = nextCode)
        return next.copy(
            name = if (nameEdited) name else autoNameForCombo(next.currentKey(mac), mac),
        )
    }

    fun selectCode(nextCode: String, mac: Boolean): ShortcutDraft {
        val nextKey = RemoteShortcutKey(nextCode, modifiers).normalized(mac)
        return copy(
            code = nextCode,
            modifiers = nextKey.modifiers,
            name = if (nameEdited) name else autoNameForCombo(nextKey, mac),
        )
    }

    fun applyExternalKey(key: RemoteShortcutKey, mac: Boolean): ShortcutDraft {
        val normalized = key.normalized(mac)
        if (!normalized.valid(mac)) return this
        if (!mac && normalized.code == "MetaLeft" && normalized.modifiers.isEmpty()) {
            return copy(
                code = null,
                modifiers = listOf(RemoteDesktopModifier.META),
                name = if (nameEdited) name else autoNameForCombo(normalized, mac),
            )
        }
        return copy(
            code = normalized.code,
            modifiers = normalized.modifiers,
            tab = shortcutTabForCode(normalized.code),
            name = if (nameEdited) name else autoNameForCombo(normalized, mac),
        )
    }

    fun editName(next: String): ShortcutDraft {
        val clipped = RemoteShortcut.clipName(next)
        return if (clipped == name) this else copy(name = clipped, nameEdited = true)
    }

    companion object {
        fun forEdit(item: RemoteShortcutItem, mac: Boolean): ShortcutDraft {
            val bareWin = !mac && item.key.code == "MetaLeft" && item.key.modifiers.isEmpty()
            return ShortcutDraft(
                targetId = item.id,
                editingPreset = item.preset,
                modifiers = if (bareWin) listOf(RemoteDesktopModifier.META) else item.key.modifiers,
                code = if (bareWin) null else item.key.code,
                name = if (item.preset) item.label(mac) else item.name.orEmpty(),
                nameEdited = false,
                hand = item.hand,
                tab = shortcutTabForCode(if (bareWin) null else item.key.code),
            )
        }
    }
}
