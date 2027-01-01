package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.ALT
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.CTRL
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.META
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier.SHIFT
import kotlin.random.Random
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val modifierCodes = mapOf(
    CTRL to "ControlLeft",
    ALT to "AltLeft",
    SHIFT to "ShiftLeft",
    META to "MetaLeft",
)
private val macModifierOrder = listOf(CTRL, ALT, SHIFT, META)
private val windowsModifierOrder = listOf(CTRL, ALT, META, SHIFT)

private val common = mapOf(
    "ArrowUp" to "↑", "ArrowDown" to "↓", "ArrowLeft" to "←", "ArrowRight" to "→",
    "Backquote" to "`", "Minus" to "-", "Equal" to "=", "BracketLeft" to "[", "BracketRight" to "]",
    "Backslash" to "\\", "Semicolon" to ";", "Quote" to "'", "Comma" to ",", "Period" to ".", "Slash" to "/",
)
private val special = mapOf(
    "Tab" to ("⇥" to "Tab"),
    "Escape" to ("Esc" to "Esc"),
    "Enter" to ("↩" to "Enter"),
    "Backspace" to ("⌫" to "Backspace"),
    "Delete" to ("⌦" to "Del"),
)
private val otherCode = Regex(
    "Space|Home|End|PageUp|PageDown|Insert|CapsLock|PrintScreen|ScrollLock|Pause|" +
        "Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)",
)

fun RemoteDesktopModifier.shortcutSymbol(mac: Boolean): String = when (this) {
    CTRL -> if (mac) "⌃" else "Ctrl"
    ALT -> if (mac) "⌥" else "Alt"
    SHIFT -> if (mac) "⇧" else "Shift"
    META -> if (mac) "⌘" else "Win"
}

data class RemoteShortcutKey(
    val code: String,
    val modifiers: List<RemoteDesktopModifier> = emptyList(),
) {
    /** Windows accepts a standalone Win key (`MetaLeft`, no modifiers); Mac rejects all bare modifiers. */
    fun valid(mac: Boolean): Boolean =
        if (code == "MetaLeft") {
            !mac && modifiers.isEmpty()
        } else {
            (code in common || code in special || otherCode.matches(code)) &&
                modifiers.size <= 4 && modifiers.distinct().size == modifiers.size
        }

    fun sameCombo(other: RemoteShortcutKey): Boolean =
        code == other.code && modifiers.size == other.modifiers.size && modifiers.toSet() == other.modifiers.toSet()

    fun normalized(mac: Boolean): RemoteShortcutKey {
        val order = if (mac) macModifierOrder else windowsModifierOrder
        return copy(modifiers = order.filter { it in modifiers })
    }

    internal fun toJson(): JsonObject = buildJsonObject {
        put("code", code)
        put("modifiers", JsonArray(modifiers.map { JsonPrimitive(it.rawValue) }))
    }

    fun symbol(mac: Boolean, space: String): String {
        val face = when {
            code == "MetaLeft" -> if (mac) "⌘" else "Win"
            code == "Space" -> space
            else -> special[code]?.let { if (mac) it.first else it.second }
                ?: common[code]
                ?: code.removePrefix("Key").removePrefix("Digit")
        }
        return (modifiers.map { it.shortcutSymbol(mac) } + face).joinToString(if (mac) "" else "+")
    }

    /** Mac hosts remap Ctrl to Command unless each key edge carries `literal: true`. */
    fun needsLiteralControl(mac: Boolean): Boolean = mac && CTRL in modifiers

    /** Whether this shortcut can be sent given the host's [REMOTE_DESKTOP_LITERAL_CAPABILITY]. */
    fun canSend(mac: Boolean, supportsLiteral: Boolean): Boolean =
        !needsLiteralControl(mac) || supportsLiteral

    /** Report the held set after each transition, releasing the last modifier first. */
    fun events(literal: Boolean = false): List<RemoteDesktopInputEvent.Key> {
        if (code == "MetaLeft" && modifiers.isEmpty()) {
            return listOf(
                RemoteDesktopInputEvent.Key("MetaLeft", RemoteDesktopKeyAction.DOWN, listOf(META), literal = literal),
                RemoteDesktopInputEvent.Key("MetaLeft", RemoteDesktopKeyAction.UP, emptyList(), literal = literal),
            )
        }
        return buildList {
            val held = mutableListOf<RemoteDesktopModifier>()
            fun emit(key: String, action: RemoteDesktopKeyAction) {
                add(RemoteDesktopInputEvent.Key(key, action, held.toList(), literal = literal))
            }
            for (modifier in modifiers) {
                held.add(modifier)
                emit(modifierCodes.getValue(modifier), RemoteDesktopKeyAction.DOWN)
            }
            emit(code, RemoteDesktopKeyAction.DOWN)
            emit(code, RemoteDesktopKeyAction.UP)
            while (held.isNotEmpty()) {
                emit(modifierCodes.getValue(held.removeAt(held.lastIndex)), RemoteDesktopKeyAction.UP)
            }
        }
    }
}

data class RemoteShortcutPreset(
    val id: String,
    val mac: RemoteShortcutKey?,
    val windows: RemoteShortcutKey?,
    val inDesktopMenu: Boolean,
    val nameKey: String,
    val zh: String,
    val en: String,
) {
    fun resolve(mac: Boolean): RemoteShortcutKey? = if (mac) this.mac else this.windows
}

/** Stored delta entry inside `remoteDesktop.shortcuts.{mac|windows}`. */
sealed class RemoteShortcutEntry {
    abstract val id: String
    abstract val hand: Boolean

    data class Preset(
        override val id: String,
        override val hand: Boolean = false,
        val off: Boolean = false,
    ) : RemoteShortcutEntry() {
        init {
            require(hand != off) { "Preset entry must set exactly one of hand or off" }
        }
    }

    data class Custom(
        override val id: String,
        val name: String?,
        val key: RemoteShortcutKey,
        override val hand: Boolean = false,
    ) : RemoteShortcutEntry()
}

/** Resolved row shown in the hand strip, panel, or manager sheet. */
data class RemoteShortcutItem(
    val id: String,
    val preset: Boolean,
    val name: String?,
    val key: RemoteShortcutKey,
    val hand: Boolean,
)

data class RemoteShortcutGroups(
    val hand: List<RemoteShortcutItem>,
    val others: List<RemoteShortcutItem>,
) {
    val totalCount: Int get() = hand.size + others.size
    val atLimit: Boolean get() = totalCount >= RemoteShortcut.LIMIT
}

data class RecognizedShortcut(
    val id: String,
    val presetId: String?,
    val nameKey: String,
    val zh: String,
    val en: String,
)

/** Cross-client shortcut mutation matching `src/shared/remote/rd-shortcut-vectors.json`. */
sealed class RemoteShortcutEdit {
    data class Pin(val id: String) : RemoteShortcutEdit()
    data class Unpin(val id: String) : RemoteShortcutEdit()
    data class Delete(val id: String) : RemoteShortcutEdit()
    data class Move(val id: String, val target: String, val after: Boolean) : RemoteShortcutEdit()
    data class Add(val item: RemoteShortcutEntry.Custom, val nameChanged: Boolean) : RemoteShortcutEdit()
    data class Edit(val id: String, val item: RemoteShortcutEntry.Custom, val nameChanged: Boolean = true) : RemoteShortcutEdit()
}

private fun key(code: String, vararg held: RemoteDesktopModifier) = RemoteShortcutKey(code, held.toList())
private fun macKey(code: String, vararg held: RemoteDesktopModifier) = key(code, *held)
private fun winKey(code: String, vararg held: RemoteDesktopModifier) = key(code, *held)

private val presetTable = listOf(
    RemoteShortcutPreset("copy", macKey("KeyC", META), winKey("KeyC", CTRL), false, "Copy", "复制", "Copy"),
    RemoteShortcutPreset("paste", macKey("KeyV", META), winKey("KeyV", CTRL), false, "Paste", "粘贴", "Paste"),
    RemoteShortcutPreset("undo", macKey("KeyZ", META), winKey("KeyZ", CTRL), false, "Undo", "撤销", "Undo"),
    RemoteShortcutPreset("switchApp", macKey("Tab", META), winKey("Tab", ALT), true, "Switch app", "切换应用", "Switch app"),
    RemoteShortcutPreset("search", macKey("Space", META), null, true, "Spotlight", "聚焦搜索", "Spotlight"),
    RemoteShortcutPreset("startMenu", null, winKey("MetaLeft"), true, "Start menu", "开始菜单", "Start menu"),
    RemoteShortcutPreset("allWindows", macKey("ArrowUp", CTRL), null, true, "Mission Control", "展开所有窗口", "Mission Control"),
    RemoteShortcutPreset("taskView", null, winKey("Tab", META), true, "Task view", "任务视图", "Task view"),
    RemoteShortcutPreset("showDesktop", macKey("F11"), winKey("KeyD", META), true, "Show desktop", "显示桌面", "Show desktop"),
    RemoteShortcutPreset("screenshot", macKey("Digit4", SHIFT, META), winKey("KeyS", META, SHIFT), true, "Capture a selection", "截取选定区域", "Capture a selection"),
    RemoteShortcutPreset("forceQuit", macKey("Escape", ALT, META), null, true, "Force quit", "强制退出应用", "Force quit"),
    RemoteShortcutPreset("taskManager", null, winKey("Escape", CTRL, SHIFT), true, "Task Manager", "任务管理器", "Task Manager"),
    RemoteShortcutPreset("lockScreen", macKey("KeyQ", CTRL, META), null, true, "Lock screen", "锁定屏幕", "Lock screen"),
    RemoteShortcutPreset("selectAll", macKey("KeyA", META), winKey("KeyA", CTRL), false, "Select all", "全选", "Select all"),
    RemoteShortcutPreset("save", macKey("KeyS", META), winKey("KeyS", CTRL), false, "Save", "保存", "Save"),
)

private val presetsById = presetTable.associateBy { it.id }

private data class KnownCombo(
    val id: String,
    val key: RemoteShortcutKey,
    val nameKey: String,
    val zh: String,
    val en: String,
)

private val recognizedMac = listOf(
    KnownCombo("cut", macKey("KeyX", META), "Cut", "剪切", "Cut"),
    KnownCombo("redo", macKey("KeyZ", SHIFT, META), "Redo", "重做", "Redo"),
    KnownCombo("closeWindow", macKey("KeyW", META), "Close window", "关闭窗口", "Close window"),
    KnownCombo("quitApp", macKey("KeyQ", META), "Quit app", "退出应用", "Quit app"),
    KnownCombo("newTab", macKey("KeyT", META), "New tab (remote desktop)", "新标签页", "New tab"),
    KnownCombo("reopenTab", macKey("KeyT", SHIFT, META), "Reopen closed tab", "重开关掉的标签页", "Reopen closed tab"),
    KnownCombo("newWindow", macKey("KeyN", META), "New window", "新建窗口", "New window"),
    KnownCombo("find", macKey("KeyF", META), "Find", "查找", "Find"),
    KnownCombo("reload", macKey("KeyR", META), "Reload (shortcut)", "刷新", "Reload"),
    KnownCombo("minimize", macKey("KeyM", META), "Minimize window", "最小化窗口", "Minimize window"),
    KnownCombo("hide", macKey("KeyH", META), "Hide app", "隐藏应用", "Hide app"),
    KnownCombo("inputSource", macKey("Space", CTRL), "Switch input source", "切换输入法", "Switch input source"),
    KnownCombo("captureScreen", macKey("Digit3", SHIFT, META), "Capture the screen", "截取整个屏幕", "Capture the screen"),
    KnownCombo("screenshotTools", macKey("Digit5", SHIFT, META), "Screenshot tools", "截屏工具", "Screenshot tools"),
)

private val recognizedWindows = listOf(
    KnownCombo("cut", winKey("KeyX", CTRL), "Cut", "剪切", "Cut"),
    KnownCombo("redo", winKey("KeyY", CTRL), "Redo", "重做", "Redo"),
    KnownCombo("closeWindow", winKey("F4", ALT), "Close window", "关闭窗口", "Close window"),
    KnownCombo("newTab", winKey("KeyT", CTRL), "New tab (remote desktop)", "新标签页", "New tab"),
    KnownCombo("reopenTab", winKey("KeyT", CTRL, SHIFT), "Reopen closed tab", "重开关掉的标签页", "Reopen closed tab"),
    KnownCombo("newWindow", winKey("KeyN", CTRL), "New window", "新建窗口", "New window"),
    KnownCombo("find", winKey("KeyF", CTRL), "Find", "查找", "Find"),
    KnownCombo("reload", winKey("F5"), "Reload (shortcut)", "刷新", "Reload"),
    KnownCombo("explorer", winKey("KeyE", META), "File Explorer", "文件资源管理器", "File Explorer"),
    KnownCombo("run", winKey("KeyR", META), "Run", "运行", "Run"),
    KnownCombo("clipboardHistory", winKey("KeyV", META), "Clipboard history", "剪贴板历史", "Clipboard history"),
    KnownCombo("inputSource", winKey("Space", META), "Switch input source", "切换输入法", "Switch input source"),
)

private val customIdRegex = Regex("u-[a-z0-9]{8}")
private fun JsonElement?.stringOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun JsonElement?.isJsonTrue(): Boolean =
    (this as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true

/** Pure shortcut list model shared across storage, layout, panel, and manager UI. */
object RemoteShortcut {
    const val LIMIT = 50
    const val NAME_LIMIT = 24
    val presets: List<RemoteShortcutPreset> = presetTable
    val fixedPanelIds: List<String> = listOf("copy", "paste", "undo", "switchApp")

    sealed class MutationResult {
        data class Ok(val entries: List<RemoteShortcutEntry>) : MutationResult()
        data object Duplicate : MutationResult()
        data object AtLimit : MutationResult()
        data object Invalid : MutationResult()
    }

    fun presetsFor(mac: Boolean): List<RemoteShortcutPreset> =
        presetTable.filter { it.resolve(mac) != null }

    fun preset(id: String): RemoteShortcutPreset? = presetsById[id]

    fun presetKey(id: String, mac: Boolean): RemoteShortcutKey? = presetsById[id]?.resolve(mac)

    fun newId(random: Random = Random.Default): String =
        "u-" + List(8) { random.nextInt(36).toString(36) }.joinToString("")

    fun validName(name: String): Boolean =
        name.none { it.isISOControl() } && name.codePointCount(0, name.length) <= NAME_LIMIT

    /** Removes control characters and keeps at most [NAME_LIMIT] Unicode code points without splitting surrogate pairs. */
    fun clipName(raw: String): String {
        val out = StringBuilder(minOf(raw.length, NAME_LIMIT * 2))
        var index = 0
        var count = 0
        while (index < raw.length && count < NAME_LIMIT) {
            val cp = raw.codePointAt(index)
            val step = Character.charCount(cp)
            if (!Character.isISOControl(cp)) {
                out.appendCodePoint(cp)
                count++
            }
            index += step
        }
        return out.toString()
    }

    private fun parseStrictName(raw: String?): Pair<Boolean, String?> {
        if (raw == null) return true to null
        if (raw.any { it.isISOControl() }) return false to null
        val trimmed = raw.trim { it.isWhitespace() || it == '\uFEFF' }
        if (trimmed.isEmpty()) return true to null
        if (trimmed.length > NAME_LIMIT * 2 || trimmed.codePointCount(0, trimmed.length) > NAME_LIMIT) {
            return false to null
        }
        return true to trimmed
    }

    private fun validateCustom(entry: RemoteShortcutEntry.Custom, mac: Boolean): RemoteShortcutEntry.Custom? {
        if (!customIdRegex.matches(entry.id) || !entry.key.valid(mac)) return null
        val (ok, label) = parseStrictName(entry.name)
        if (!ok) return null
        return RemoteShortcutEntry.Custom(entry.id, label, entry.key, entry.hand)
    }

    fun recognize(key: RemoteShortcutKey, mac: Boolean): RecognizedShortcut? {
        for (preset in presetTable) {
            val bound = preset.resolve(mac) ?: continue
            if (bound.sameCombo(key)) {
                return RecognizedShortcut(preset.id, preset.id, preset.nameKey, preset.zh, preset.en)
            }
        }
        val extra = if (mac) recognizedMac else recognizedWindows
        for (known in extra) {
            if (known.key.sameCombo(key)) {
                return RecognizedShortcut(known.id, null, known.nameKey, known.zh, known.en)
            }
        }
        return null
    }

    private fun readEntry(element: JsonElement, mac: Boolean): RemoteShortcutEntry? {
        val obj = element as? JsonObject ?: return null
        val id = obj["id"].stringOrNull() ?: return null
        val preset = presetsById[id]
        if (preset != null) {
            if (preset.resolve(mac) == null || "name" in obj || "key" in obj) return null
            val off = obj["off"].isJsonTrue()
            val hand = obj["hand"].isJsonTrue()
            return when {
                off -> RemoteShortcutEntry.Preset(id, hand = false, off = true)
                hand -> RemoteShortcutEntry.Preset(id, hand = true, off = false)
                else -> null
            }
        }
        if (!customIdRegex.matches(id)) return null
        val keyObj = obj["key"] as? JsonObject ?: return null
        val code = keyObj["code"].stringOrNull() ?: return null
        val modsArr = keyObj["modifiers"] as? JsonArray ?: return null
        if (modsArr.size > 4) return null
        val mods = ArrayList<RemoteDesktopModifier>(modsArr.size)
        for (m in modsArr) {
            val parsed = RemoteDesktopModifier.fromRaw(m.stringOrNull()) ?: return null
            mods.add(parsed)
        }
        val combo = RemoteShortcutKey(code, mods)
        if (!combo.valid(mac)) return null
        val label: String? = if ("name" in obj) {
            val rawName = obj["name"].stringOrNull() ?: return null
            val (ok, cleaned) = parseStrictName(rawName)
            if (!ok) return null
            cleaned
        } else {
            null
        }
        val hand = obj["hand"].isJsonTrue()
        return RemoteShortcutEntry.Custom(id, label, combo, hand)
    }

    /** Missing or non-array lists mean nothing differs from factory defaults (empty hand strip). */
    fun read(raw: JsonElement?, mac: Boolean): List<RemoteShortcutEntry> {
        if (raw !is JsonArray) return emptyList()
        val seen = HashSet<String>()
        val result = ArrayList<RemoteShortcutEntry>()
        var customCount = 0
        for (element in raw) {
            val item = readEntry(element, mac) ?: continue
            if (item.id in seen) continue
            if (item is RemoteShortcutEntry.Custom && ++customCount > LIMIT) continue
            seen.add(item.id)
            result.add(item)
        }
        return result
    }

    fun encode(entries: List<RemoteShortcutEntry>): JsonArray = JsonArray(
        entries.map { entry ->
            when (entry) {
                is RemoteShortcutEntry.Preset -> buildJsonObject {
                    put("id", entry.id)
                    if (entry.off) put("off", true) else put("hand", true)
                }
                is RemoteShortcutEntry.Custom -> buildJsonObject {
                    put("id", entry.id)
                    entry.name?.let { put("name", it) }
                    put("key", entry.key.toJson())
                    if (entry.hand) put("hand", true)
                }
            }
        },
    )

    fun groups(entries: List<RemoteShortcutEntry>, mac: Boolean): RemoteShortcutGroups {
        val hand = ArrayList<RemoteShortcutItem>()
        val otherCustoms = ArrayList<RemoteShortcutItem>()
        val mentionedIds = HashSet<String>()

        for (entry in entries) {
            mentionedIds.add(entry.id)
            when (entry) {
                is RemoteShortcutEntry.Preset -> {
                    val bound = presetsById[entry.id]?.resolve(mac) ?: continue
                    if (entry.hand && !entry.off) {
                        hand.add(RemoteShortcutItem(entry.id, preset = true, name = null, key = bound, hand = true))
                    }
                }
                is RemoteShortcutEntry.Custom -> {
                    val item = RemoteShortcutItem(entry.id, preset = false, name = entry.name, key = entry.key, hand = entry.hand)
                    if (entry.hand) hand.add(item) else otherCustoms.add(item)
                }
            }
        }

        val cappedHand = hand.take(LIMIT)
        val others = ArrayList<RemoteShortcutItem>(otherCustoms.size + presetTable.size)
        others.addAll(otherCustoms)
        for (preset in presetTable) {
            val bound = preset.resolve(mac) ?: continue
            if (preset.id !in mentionedIds) {
                others.add(RemoteShortcutItem(preset.id, preset = true, name = null, key = bound, hand = false))
            }
        }
        return RemoteShortcutGroups(hand = cappedHand, others = others.take(LIMIT - cappedHand.size))
    }

    /** Desktop menu ordering used by shared cross-client vectors. */
    fun desktopMenu(entries: List<RemoteShortcutEntry>, mac: Boolean): List<RemoteShortcutItem> {
        val (hand, others) = groups(entries, mac)
        val presetMenu = others.filter { it.preset && presetsById[it.id]?.inDesktopMenu == true }
        val customOthers = others.filter { !it.preset }
        return hand + presetMenu + customOthers
    }

    /**
     * Mobile Controls panel order: copy, paste, undo, switchApp (even if deleted from the user's
     * list), then hand items in order, then remaining custom items, deduplicated by id and combo.
     */
    fun panelItems(entries: List<RemoteShortcutEntry>, mac: Boolean): List<RemoteShortcutItem> {
        val split = groups(entries, mac)
        val handById = split.hand.associateBy { it.id }
        val result = ArrayList<RemoteShortcutItem>()
        val seenIds = HashSet<String>()
        val seenKeys = ArrayList<RemoteShortcutKey>()

        fun addUnique(item: RemoteShortcutItem) {
            if (!seenIds.add(item.id)) return
            if (seenKeys.any { it.sameCombo(item.key) }) return
            seenKeys.add(item.key)
            result.add(item)
        }

        for (id in fixedPanelIds) {
            val bound = presetsById[id]?.resolve(mac) ?: continue
            val existing = handById[id]
            addUnique(existing ?: RemoteShortcutItem(id, preset = true, name = null, key = bound, hand = false))
        }
        for (item in split.hand) addUnique(item)
        for (item in split.others) {
            if (!item.preset) addUnique(item)
        }
        return result
    }

    /** Applies a cross-client shortcut edit against the last confirmed host list. */
    fun applyEdit(
        base: List<RemoteShortcutEntry>,
        mac: Boolean,
        edit: RemoteShortcutEdit,
    ): MutationResult {
        val (hand, others) = groups(base, mac)
        val rows = hand + others
        val items = base.toMutableList()
        fun remove(id: String) {
            val index = items.indexOfFirst { it.id == id }
            if (index >= 0) items.removeAt(index)
        }
        fun replace(id: String, row: RemoteShortcutEntry) {
            val index = items.indexOfFirst { it.id == id }
            if (index < 0) items.add(row) else items[index] = row
        }

        when (edit) {
            is RemoteShortcutEdit.Add -> {
                val item = validateCustom(edit.item, mac) ?: return MutationResult.Invalid
                val match = rows.firstOrNull { it.key.sameCombo(item.key) }
                if (match != null && (!match.preset || edit.nameChanged || match.hand || !item.hand)) {
                    return MutationResult.Duplicate
                }
                if (rows.size >= LIMIT) return MutationResult.AtLimit
                val preset = presetsFor(mac).firstOrNull { it.resolve(mac)?.sameCombo(item.key) == true }
                if (preset != null && !edit.nameChanged) {
                    remove(preset.id)
                    if (item.hand) items.add(RemoteShortcutEntry.Preset(preset.id, hand = true))
                    return MutationResult.Ok(items)
                }
                if (items.any { it.id == item.id }) return MutationResult.Invalid
                items.add(item)
                return MutationResult.Ok(items)
            }
            is RemoteShortcutEdit.Edit -> {
                val item = validateCustom(edit.item, mac) ?: return MutationResult.Invalid
                val old = rows.firstOrNull { it.id == edit.id } ?: return MutationResult.Invalid
                if (old.preset && !edit.nameChanged && old.key.sameCombo(item.key)) {
                    return MutationResult.Ok(base)
                }
                val match = rows.firstOrNull { it.key.sameCombo(item.key) }
                if (match != null && match.id != edit.id) return MutationResult.Duplicate
                val updatedId = if (!old.preset) old.id else item.id
                if (old.preset && items.any { it.id == updatedId }) return MutationResult.Invalid
                val updated = item.copy(id = updatedId, hand = old.hand)
                replace(old.id, updated)
                if (old.preset) items.add(RemoteShortcutEntry.Preset(old.id, off = true))
                return MutationResult.Ok(items)
            }
            is RemoteShortcutEdit.Pin -> {
                val old = rows.firstOrNull { it.id == edit.id } ?: return MutationResult.Invalid
                if (!old.hand) {
                    remove(old.id)
                    val pinned = if (old.preset) {
                        RemoteShortcutEntry.Preset(old.id, hand = true)
                    } else {
                        RemoteShortcutEntry.Custom(old.id, old.name, old.key, hand = true)
                    }
                    items.add(pinned)
                }
                return MutationResult.Ok(items)
            }
            is RemoteShortcutEdit.Unpin -> {
                val old = rows.firstOrNull { it.id == edit.id } ?: return MutationResult.Invalid
                if (!old.preset) {
                    replace(old.id, RemoteShortcutEntry.Custom(old.id, old.name, old.key, hand = false))
                } else {
                    remove(old.id)
                }
                return MutationResult.Ok(items)
            }
            is RemoteShortcutEdit.Delete -> {
                val old = rows.firstOrNull { it.id == edit.id } ?: return MutationResult.Invalid
                if (!old.preset) {
                    remove(old.id)
                } else {
                    replace(old.id, RemoteShortcutEntry.Preset(old.id, off = true))
                }
                return MutationResult.Ok(items)
            }
            is RemoteShortcutEdit.Move -> {
                val old = rows.firstOrNull { it.id == edit.id } ?: return MutationResult.Invalid
                if (!old.hand || old.id == edit.target || hand.none { it.id == edit.target }) {
                    return MutationResult.Invalid
                }
                val stored = items.firstOrNull { it.id == old.id } ?: return MutationResult.Invalid
                remove(old.id)
                val index = items.indexOfFirst { it.id == edit.target }
                if (index < 0) return MutationResult.Invalid
                items.add(index + if (edit.after) 1 else 0, stored)
                return MutationResult.Ok(items)
            }
        }
    }

    fun moveToHand(entries: List<RemoteShortcutEntry>, id: String, mac: Boolean): List<RemoteShortcutEntry> =
        (applyEdit(entries, mac, RemoteShortcutEdit.Pin(id)) as? MutationResult.Ok)?.entries ?: entries

    fun removeFromHand(entries: List<RemoteShortcutEntry>, id: String, mac: Boolean): List<RemoteShortcutEntry> =
        (applyEdit(entries, mac, RemoteShortcutEdit.Unpin(id)) as? MutationResult.Ok)?.entries ?: entries

    fun reorderHand(
        entries: List<RemoteShortcutEntry>,
        fromIndex: Int,
        toIndex: Int,
        mac: Boolean,
    ): List<RemoteShortcutEntry> {
        val hand = groups(entries, mac).hand
        if (fromIndex == toIndex || fromIndex !in hand.indices || toIndex !in hand.indices) return entries
        val edit = RemoteShortcutEdit.Move(hand[fromIndex].id, hand[toIndex].id, after = fromIndex < toIndex)
        return (applyEdit(entries, mac, edit) as? MutationResult.Ok)?.entries ?: entries
    }

    fun addShortcut(
        entries: List<RemoteShortcutEntry>,
        key: RemoteShortcutKey,
        rawName: String,
        hand: Boolean,
        mac: Boolean,
        nameEdited: Boolean = false,
        nextId: () -> String = { newId() },
    ): MutationResult {
        val normalized = key.normalized(mac)
        val existingIds = entries.mapTo(HashSet()) { it.id }
        var id = nextId()
        while (id in existingIds || id in presetsById) id = nextId()
        val candidate = RemoteShortcutEntry.Custom(id = id, name = rawName, key = normalized, hand = hand)
        return applyEdit(entries, mac, RemoteShortcutEdit.Add(candidate, nameEdited))
    }

    fun editShortcut(
        entries: List<RemoteShortcutEntry>,
        targetId: String,
        key: RemoteShortcutKey,
        rawName: String,
        hand: Boolean,
        mac: Boolean,
        nameEdited: Boolean,
        nextId: () -> String = { newId() },
    ): MutationResult {
        val split = groups(entries, mac)
        val visible = split.hand + split.others
        val current = visible.firstOrNull { it.id == targetId } ?: return MutationResult.Invalid

        val normalized = key.normalized(mac)
        val existingIds = entries.mapTo(HashSet()) { it.id }
        var id = if (current.preset) nextId() else targetId
        if (current.preset) {
            while (id in existingIds || id in presetsById) id = nextId()
        }
        val candidate = RemoteShortcutEntry.Custom(id = id, name = rawName, key = normalized, hand = current.hand)
        val edited = applyEdit(entries, mac, RemoteShortcutEdit.Edit(targetId, candidate, nameChanged = nameEdited))
        if (edited !is MutationResult.Ok || hand == current.hand) return edited
        val movedId = if (current.preset && edited.entries === entries) targetId else id
        val moved = if (hand) RemoteShortcutEdit.Pin(movedId) else RemoteShortcutEdit.Unpin(movedId)
        return applyEdit(edited.entries, mac, moved)
    }

    fun deleteShortcut(entries: List<RemoteShortcutEntry>, targetId: String, mac: Boolean): List<RemoteShortcutEntry> =
        (applyEdit(entries, mac, RemoteShortcutEdit.Delete(targetId)) as? MutationResult.Ok)?.entries ?: entries
}
