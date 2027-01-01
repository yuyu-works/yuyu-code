package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.shortcutSymbol

private val LetterRows = listOf("1234567890", "QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM")
private val FunctionRows = (1..24).map { "F$it" }.chunked(6)

private data class OtherKeyOption(val code: String, val label: () -> String)

private val OtherKeyOptions = listOf(
    OtherKeyOption("ArrowUp") { "↑" },
    OtherKeyOption("ArrowDown") { "↓" },
    OtherKeyOption("ArrowLeft") { "←" },
    OtherKeyOption("ArrowRight") { "→" },
    OtherKeyOption("Space") { YuyuStrings.t("Space") },
    OtherKeyOption("Tab") { "Tab" },
    OtherKeyOption("Escape") { "Esc" },
    OtherKeyOption("Enter") { YuyuStrings.t("Return") },
    OtherKeyOption("Backspace") { YuyuStrings.t("Backspace") },
    OtherKeyOption("Delete") { YuyuStrings.t("Delete") },
    OtherKeyOption("Home") { "Home" },
    OtherKeyOption("End") { "End" },
    OtherKeyOption("PageUp") { "PageUp" },
    OtherKeyOption("PageDown") { "PageDown" },
    OtherKeyOption("Backquote") { "`" },
    OtherKeyOption("Minus") { "-" },
    OtherKeyOption("Equal") { "=" },
    OtherKeyOption("BracketLeft") { "[" },
    OtherKeyOption("BracketRight") { "]" },
    OtherKeyOption("Backslash") { "\\" },
    OtherKeyOption("Semicolon") { ";" },
    OtherKeyOption("Quote") { "'" },
    OtherKeyOption("Comma") { "," },
    OtherKeyOption("Period") { "." },
    OtherKeyOption("Slash") { "/" },
)

private val PreviewBg = Color.White.copy(alpha = 0.05f)
private val PreviewCapBg = Color.White.copy(alpha = 0.14f)
private val PreviewCapBorder = Color.White.copy(alpha = 0.18f)
private val PickerKeyBg = Color.White.copy(alpha = 0.12f)

@Composable
internal fun ShortcutMaker(
    draft: ShortcutDraft,
    mac: Boolean,
    error: String? = null,
    canDelete: Boolean = true,
    onChange: (ShortcutDraft) -> Unit,
    onDelete: (() -> Unit)? = null,
) {
    val accent = DarkYuyuColors.control
    val onAccent = DarkYuyuColors.onFill
    val captureFocus = remember { FocusRequester() }
    val capturedKeys = remember { mutableSetOf<Pair<Int, Int>>() }
    var nameFocused by remember { mutableStateOf(false) }
    val focusCapture: () -> Unit = { runCatching { captureFocus.requestFocus() } }

    LaunchedEffect(Unit) {
        focusCapture()
    }

    Column(
        Modifier
            .fillMaxWidth()
            .imePadding()
            .sheetProtectedBody()
            .onPreviewKeyEvent { event ->
                val native = event.nativeKeyEvent
                val token = native.deviceId to native.keyCode
                if (event.type == KeyEventType.KeyUp) {
                    return@onPreviewKeyEvent capturedKeys.remove(token)
                }
                if (nameFocused || event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                val key = shortcutCaptureKey(native, mac) ?: return@onPreviewKeyEvent false
                capturedKeys.add(token)
                if (native.repeatCount == 0) {
                    onChange(draft.applyExternalKey(key, mac))
                }
                true
            }
            .focusRequester(captureFocus)
            .focusable()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ShortcutPreviewBox(draft, mac)

        if (error != null) {
            Text(
                text = error,
                color = DarkYuyuColors.danger,
                style = YuyuType.facts.copy(fontSize = 13.sp),
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }

        // Hold modifiers
        PickerSectionLabel(YuyuStrings.t("Hold (shortcut)"))
        ModifierPickerRow(draft, mac, accent, onAccent) { next ->
            focusCapture()
            onChange(next)
        }

        // Then press: 3 tabs (Letters and numbers / Function keys / Other)
        PickerSectionLabel(YuyuStrings.t("Then press"))
        KeyTabSelector(draft.tab) { tab ->
            focusCapture()
            onChange(draft.copy(tab = tab))
        }
        when (draft.tab) {
            ShortcutKeyTab.LETTERS_NUMBERS -> LettersAndNumbersGrid(draft.code, accent, onAccent) { code ->
                focusCapture()
                onChange(draft.selectCode(code, mac))
            }
            ShortcutKeyTab.FUNCTION_KEYS -> FunctionKeysGrid(draft.code, accent, onAccent) { code ->
                focusCapture()
                onChange(draft.selectCode(code, mac))
            }
            ShortcutKeyTab.OTHER -> OtherKeysGrid(draft.code, accent, onAccent) { code ->
                focusCapture()
                onChange(draft.selectCode(code, mac))
            }
        }

        // Name field
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(SheetFill)
                .padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            val fieldLabel = YuyuStrings.t("Name (shortcut)")
            Text(fieldLabel, color = Color.White.copy(alpha = 0.6f), style = YuyuType.body.copy(fontSize = 15.sp))
            BasicTextField(
                value = draft.name,
                onValueChange = { onChange(draft.editName(it)) },
                singleLine = true,
                cursorBrush = SolidColor(accent),
                textStyle = YuyuType.body.copy(color = HudInk, fontSize = 16.sp),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 44.dp)
                    .onFocusChanged { nameFocused = it.hasFocus }
                    .semantics { contentDescription = fieldLabel },
                decorationBox = { input ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        input()
                    }
                },
            )
        }

        // Keep at hand toggle
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(SheetFill)
                .toggleable(value = draft.hand, role = Role.Switch) { onChange(draft.copy(hand = it)) }
                .padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = YuyuStrings.t("Keep at hand"),
                style = YuyuType.body.copy(fontSize = 15.sp),
                color = HudInk,
                modifier = Modifier.weight(1f),
            )
            Switch(
                checked = draft.hand,
                onCheckedChange = null,
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color.White,
                    checkedTrackColor = DarkYuyuColors.switchOn,
                    uncheckedThumbColor = HudInkMuted,
                    uncheckedTrackColor = Color(0x33FFFFFF),
                    uncheckedBorderColor = Color.Transparent,
                ),
            )
        }

        if (onDelete != null) {
            ShortcutAction(
                text = YuyuStrings.t("Delete (shortcut)"),
                enabled = canDelete,
                danger = true,
                onClick = onDelete,
            )
        }
    }
}

@Composable
private fun PickerSectionLabel(text: String) {
    Text(
        text = text,
        style = YuyuType.facts.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = Color.White.copy(alpha = 0.6f),
        modifier = Modifier.padding(horizontal = 4.dp),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ShortcutPreviewBox(draft: ShortcutDraft, mac: Boolean) {
    val capShape = RoundedCornerShape(12.dp)
    val key = draft.currentKey(mac)
    val hasAny = draft.modifiers.isNotEmpty() || key != null
    Box(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 104.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(PreviewBg)
            .padding(horizontal = 12.dp, vertical = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        if (!hasAny) {
            Text(
                text = YuyuStrings.t("Press the keys to add"),
                style = YuyuType.facts.copy(fontSize = 15.sp),
                color = HudInkMuted,
                textAlign = TextAlign.Center,
            )
        } else {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
            ) {
                val mods = key?.modifiers ?: draft.modifiers
                for (mod in mods) {
                    Box(
                        Modifier
                            .sizeIn(minWidth = 56.dp, minHeight = 56.dp)
                            .clip(capShape)
                            .background(PreviewCapBg)
                            .border(0.75.dp, PreviewCapBorder, capShape)
                            .padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (mac) {
                            YuyuIconView(icon = mod.keyIcon(), size = 28.dp, tint = HudInk)
                        } else {
                            Text(
                                text = mod.shortcutSymbol(false),
                                style = YuyuType.button.copy(fontSize = 20.sp, fontWeight = FontWeight.Medium),
                                color = HudInk,
                            )
                        }
                    }
                }
                if (key != null) {
                    Box(
                        Modifier
                            .sizeIn(minWidth = 56.dp, minHeight = 56.dp)
                            .clip(capShape)
                            .background(PreviewCapBg)
                            .border(0.75.dp, PreviewCapBorder, capShape)
                            .padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = shortcutMainKeyText(key.code, mac),
                            style = YuyuType.button.copy(fontSize = 24.sp, fontWeight = FontWeight.Medium),
                            color = HudInk,
                        )
                    }
                }
            }
        }
    }
}

internal fun shortcutPickerModifiers(mac: Boolean): List<Pair<RemoteDesktopModifier, KeyFace>> = if (mac) {
    modifierKeys(mac = true)
} else {
    listOf(
        RemoteDesktopModifier.META to KeyFace("Win"),
        RemoteDesktopModifier.ALT to KeyFace("Alt"),
        RemoteDesktopModifier.CTRL to KeyFace("Ctrl"),
        RemoteDesktopModifier.SHIFT to KeyFace("Shift"),
    )
}

@Composable
private fun ModifierPickerRow(
    draft: ShortcutDraft,
    mac: Boolean,
    accent: Color,
    onAccent: Color,
    onChange: (ShortcutDraft) -> Unit,
) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((mod, face) in shortcutPickerModifiers(mac)) {
            val selected = mod in draft.modifiers
            val ink = if (selected) onAccent else Color.White.copy(alpha = 0.78f)
            Column(
                Modifier
                    .weight(1f)
                    .heightIn(min = 56.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (selected) accent else PickerKeyBg)
                    .toggleable(value = selected, role = Role.Switch) { onChange(draft.toggleModifier(mod, mac)) }
                    .padding(horizontal = 4.dp, vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
            ) {
                if (mac && face.icon != null) {
                    YuyuIconView(icon = face.icon, size = 20.dp, tint = ink)
                    Text(
                        text = face.name,
                        style = YuyuType.facts.copy(
                            fontSize = 11.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        ),
                        color = ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    Text(
                        text = mod.shortcutSymbol(false),
                        style = YuyuType.button.copy(
                            fontSize = 15.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        ),
                        color = ink,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun KeyTabSelector(selected: ShortcutKeyTab, onSelect: (ShortcutKeyTab) -> Unit) {
    val options = listOf(
        ShortcutKeyTab.LETTERS_NUMBERS to YuyuStrings.t("Letters and numbers"),
        ShortcutKeyTab.FUNCTION_KEYS to YuyuStrings.t("Function keys"),
        ShortcutKeyTab.OTHER to YuyuStrings.t("Other"),
    )
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(SheetFill)
            .padding(3.dp)
            .selectableGroup(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for ((tab, label) in options) {
            val on = tab == selected
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = 44.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(if (on) Color.White.copy(alpha = 0.2f) else Color.Transparent)
                    .selectable(selected = on, role = Role.Tab) { onSelect(tab) }
                    .padding(horizontal = 6.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = label,
                    style = YuyuType.buttonSmall.copy(
                        fontSize = 13.5.sp,
                        fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                    ),
                    color = if (on) HudInk else Color.White.copy(alpha = 0.7f),
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun LettersAndNumbersGrid(
    selectedCode: String?,
    accent: Color,
    onAccent: Color,
    onPick: (String) -> Unit,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in LetterRows) {
            val padRatio = (10 - row.length) / 2f
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = (padRatio * 14f).dp),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                for (ch in row) {
                    val code = if (ch.isDigit()) "Digit$ch" else "Key$ch"
                    val on = selectedCode == code
                    Box(
                        Modifier
                            .weight(1f)
                            .height(44.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (on) accent else PickerKeyBg)
                            .clickable(role = Role.Button) { onPick(code) },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = ch.toString(),
                            style = YuyuType.button.copy(
                                fontSize = 18.sp,
                                fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                            ),
                            color = if (on) onAccent else HudInk,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FunctionKeysGrid(
    selectedCode: String?,
    accent: Color,
    onAccent: Color,
    onPick: (String) -> Unit,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in FunctionRows) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (code in row) {
                    val on = selectedCode == code
                    Box(
                        Modifier
                            .weight(1f)
                            .height(44.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (on) accent else PickerKeyBg)
                            .clickable(role = Role.Button) { onPick(code) },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = code,
                            style = YuyuType.buttonSmall.copy(
                                fontSize = 14.sp,
                                fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium,
                            ),
                            color = if (on) onAccent else HudInk,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OtherKeysGrid(
    selectedCode: String?,
    accent: Color,
    onAccent: Color,
    onPick: (String) -> Unit,
) {
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (option in OtherKeyOptions) {
            val on = selectedCode == option.code
            Box(
                Modifier
                    .sizeIn(minWidth = 46.dp, minHeight = 44.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (on) accent else PickerKeyBg)
                    .clickable(role = Role.Button) { onPick(option.code) }
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = option.label(),
                    style = YuyuType.body.copy(
                        fontSize = 15.sp,
                        fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                    ),
                    color = if (on) onAccent else HudInk,
                    maxLines = 1,
                )
            }
        }
    }
}
