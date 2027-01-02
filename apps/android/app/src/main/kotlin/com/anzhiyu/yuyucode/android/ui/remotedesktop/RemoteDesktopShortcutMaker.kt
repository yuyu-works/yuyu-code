package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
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
    busy: Boolean = false,
    canDelete: Boolean = true,
    onChange: (ShortcutDraft) -> Unit,
    onDelete: (() -> Unit)? = null,
) {
    val accent = DarkYuyuColors.control
    val onAccent = DarkYuyuColors.onFill
    val captureFocus = remember { FocusRequester() }
    val capturedKeys = remember { mutableSetOf<Pair<Int, Int>>() }
    var nameFocused by remember { mutableStateOf(false) }
    var nameValue by remember(draft.sessionId) {
        mutableStateOf(TextFieldValue(draft.name, TextRange(draft.name.length)))
    }
    if (nameValue.text != draft.name && (nameValue.composition == null || nameValue.composition!!.collapsed)) {
        nameValue = TextFieldValue(draft.name, TextRange(draft.name.length))
    }
    val focusCapture: () -> Unit = { runCatching { captureFocus.requestFocus() } }

    LaunchedEffect(Unit) {
        focusCapture()
    }

    LaunchedEffect(busy) {
        if (busy && nameFocused) focusCapture()
    }

    Column(
        Modifier
            .fillMaxWidth()
            .imePadding()
            .sheetProtectedBody()
            .alpha(if (busy) 0.55f else 1f)
            .onPreviewKeyEvent { event ->
                val native = event.nativeKeyEvent
                val token = native.deviceId to native.keyCode
                if (event.type == KeyEventType.KeyUp) {
                    return@onPreviewKeyEvent capturedKeys.remove(token)
                }
                if (busy || nameFocused || event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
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
        ModifierPickerRow(draft, mac, accent, onAccent, enabled = !busy) { next ->
            focusCapture()
            onChange(next)
        }

        // Then press: 3 tabs (Letters and numbers / Function keys / Other)
        PickerSectionLabel(YuyuStrings.t("Then press"))
        KeyTabSelector(draft.tab, enabled = !busy) { tab ->
            focusCapture()
            onChange(draft.copy(tab = tab))
        }
        when (draft.tab) {
            ShortcutKeyTab.LETTERS_NUMBERS -> LettersAndNumbersGrid(draft.code, accent, onAccent, enabled = !busy) { code ->
                focusCapture()
                onChange(draft.selectCode(code, mac))
            }
            ShortcutKeyTab.FUNCTION_KEYS -> FunctionKeysGrid(draft.code, accent, onAccent, enabled = !busy) { code ->
                focusCapture()
                onChange(draft.selectCode(code, mac))
            }
            ShortcutKeyTab.OTHER -> OtherKeysGrid(draft.code, accent, onAccent, enabled = !busy) { code ->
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
                value = nameValue,
                onValueChange = { incoming ->
                    if (busy) return@BasicTextField
                    val nextValue = clipShortcutNameValue(incoming)
                    val composing = nextValue.composition != null && !nextValue.composition!!.collapsed
                    nameValue = nextValue
                    val nextDraft = draft.editName(nextValue.text, composing = composing)
                    if (nextDraft != draft) onChange(nextDraft)
                },
                enabled = !busy,
                singleLine = true,
                cursorBrush = SolidColor(accent),
                textStyle = YuyuType.body.copy(color = HudInk, fontSize = 16.sp),
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 44.dp)
                    .onFocusChanged { state ->
                        nameFocused = state.hasFocus
                        if (!state.hasFocus) {
                            val finalized = clipShortcutNameValue(nameValue.copy(composition = null))
                            if (finalized != nameValue) nameValue = finalized
                            val nextDraft = draft.editName(finalized.text, composing = false)
                            if (nextDraft != draft) onChange(nextDraft)
                        }
                    }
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
                .toggleable(value = draft.hand, enabled = !busy, role = Role.Switch) { onChange(draft.copy(hand = it)) }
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
                enabled = !busy,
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
                enabled = canDelete && !busy,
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
    listOf(
        RemoteDesktopModifier.META to KeyFace("Command", icon = YuyuIcon.KeyCommand),
        RemoteDesktopModifier.ALT to KeyFace("Option", icon = YuyuIcon.KeyOption),
        RemoteDesktopModifier.CTRL to KeyFace("Control", icon = YuyuIcon.KeyControl),
        RemoteDesktopModifier.SHIFT to KeyFace("Shift", icon = YuyuIcon.KeyShift),
    )
} else {
    listOf(
        RemoteDesktopModifier.META to KeyFace("Win"),
        RemoteDesktopModifier.ALT to KeyFace("Alt"),
        RemoteDesktopModifier.CTRL to KeyFace("Ctrl"),
        RemoteDesktopModifier.SHIFT to KeyFace("Shift"),
    )
}

internal fun fitPickerTextScale(
    text: String,
    style: TextStyle,
    roomPx: Int,
    maxLines: Int,
    measurer: TextMeasurer,
    minScale: Float,
): Float {
    if (roomPx <= 0) return 1f
    val words = if (maxLines > 1) text.split(Regex("\\s+")).filter { it.isNotEmpty() } else emptyList()
    fun fitsAt(scale: Float): Boolean {
        val scaled = style.scaledText(scale)
        if (maxLines == 1) {
            return measurer.measure(text, style = scaled, softWrap = false, maxLines = 1).size.width <= roomPx
        }
        if (words.size > 1 && words.any { measurer.measure(it, style = scaled, softWrap = false, maxLines = 1).size.width > roomPx }) {
            return false
        }
        val measured = measurer.measure(
            text = text,
            style = scaled,
            softWrap = true,
            maxLines = maxLines,
            constraints = Constraints(maxWidth = roomPx),
        )
        return !measured.hasVisualOverflow
    }
    if (fitsAt(1f)) return 1f
    val floor = minScale.coerceIn(0.45f, 1f)
    if (!fitsAt(floor)) return floor
    var lo = floor
    var hi = 1f
    repeat(6) {
        val mid = (lo + hi) / 2f
        if (fitsAt(mid)) lo = mid else hi = mid
    }
    return lo
}

@Composable
private fun FittedPickerText(
    text: String,
    style: TextStyle,
    color: Color,
    maxLines: Int,
    measurer: TextMeasurer,
) {
    BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val density = LocalDensity.current
        val roomPx = constraints.maxWidth.coerceAtLeast(0)
        val minScale = (0.75f / density.fontScale).coerceAtMost(0.75f)
        val scale = remember(text, style, roomPx, maxLines, minScale, density, measurer) {
            fitPickerTextScale(text, style, roomPx, maxLines, measurer, minScale)
        }
        Text(
            text = text,
            style = style.scaledText(scale),
            color = color,
            textAlign = TextAlign.Center,
            softWrap = maxLines > 1,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ModifierPickerRow(
    draft: ShortcutDraft,
    mac: Boolean,
    accent: Color,
    onAccent: Color,
    enabled: Boolean = true,
    onChange: (ShortcutDraft) -> Unit,
) {
    val measurer = rememberTextMeasurer()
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
                    .toggleable(value = selected, enabled = enabled, role = Role.Switch) { onChange(draft.toggleModifier(mod, mac)) }
                    .padding(horizontal = 4.dp, vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
            ) {
                if (mac && face.icon != null) {
                    YuyuIconView(icon = face.icon, size = 20.dp, tint = ink)
                    FittedPickerText(
                        text = face.name,
                        style = YuyuType.facts.copy(
                            fontSize = 11.5.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        ),
                        color = ink,
                        maxLines = 1,
                        measurer = measurer,
                    )
                } else {
                    FittedPickerText(
                        text = mod.shortcutSymbol(false),
                        style = YuyuType.button.copy(
                            fontSize = 15.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        ),
                        color = ink,
                        maxLines = 1,
                        measurer = measurer,
                    )
                }
            }
        }
    }
}

@Composable
private fun KeyTabSelector(
    selected: ShortcutKeyTab,
    enabled: Boolean = true,
    onSelect: (ShortcutKeyTab) -> Unit,
) {
    val options = listOf(
        ShortcutKeyTab.LETTERS_NUMBERS to YuyuStrings.t("Letters and numbers"),
        ShortcutKeyTab.FUNCTION_KEYS to YuyuStrings.t("Function keys"),
        ShortcutKeyTab.OTHER to YuyuStrings.t("Other"),
    )
    val measurer = rememberTextMeasurer()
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
                    .selectable(selected = on, enabled = enabled, role = Role.Tab) { onSelect(tab) }
                    .padding(horizontal = 6.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                FittedPickerText(
                    text = label,
                    style = YuyuType.buttonSmall.copy(
                        fontSize = 13.5.sp,
                        fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                    ),
                    color = if (on) HudInk else Color.White.copy(alpha = 0.7f),
                    maxLines = 2,
                    measurer = measurer,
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
    enabled: Boolean = true,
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
                            .clickable(enabled = enabled, role = Role.Button) { onPick(code) },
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
    enabled: Boolean = true,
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
                            .clickable(enabled = enabled, role = Role.Button) { onPick(code) },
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
    enabled: Boolean = true,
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
                    .clickable(enabled = enabled, role = Role.Button) { onPick(option.code) }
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
