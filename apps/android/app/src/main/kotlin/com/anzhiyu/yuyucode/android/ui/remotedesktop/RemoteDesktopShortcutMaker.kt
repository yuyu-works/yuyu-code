package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutKey
import com.anzhiyu.yuyucode.kit.model.shortcutSymbol

private val specialCodes = listOf(
    "Escape", "Tab", "Space", "Enter", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
) + (1..12).map { "F$it" } + "Backspace"

private fun specialLabel(code: String, mac: Boolean) = when (code) {
    "Escape" -> "Esc"
    "Tab" -> "Tab"
    "Enter" -> YuyuStrings.t("Return")
    "Delete" -> YuyuStrings.t("Delete")
    "Backspace" -> YuyuStrings.t("Backspace")
    else -> RemoteShortcutKey(code).symbol(mac, YuyuStrings.t("Space"))
}

@Composable
internal fun ShortcutMaker(
    draft: ShortcutDraft,
    mac: Boolean,
    onChange: (ShortcutDraft) -> Unit,
    onSend: (RemoteShortcut) -> Unit,
) {
    val accent = DarkYuyuColors.control
    Column(
        Modifier.fillMaxWidth().imePadding().sheetProtectedBody().verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        ShortcutPreview(draft, mac, onChange)
        val faces = modifierKeys(mac).toMap()
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val cell = ((maxWidth - 24.dp) / 4).coerceAtLeast(48.dp)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (mod in shortcutModifiers) {
                    val face = faces.getValue(mod)
                    val selected = mod in draft.modifiers
                    Column(
                        Modifier.width(cell).heightIn(min = 56.dp).clip(RoundedCornerShape(13.dp))
                            .background(if (selected) accent else SheetFill)
                            .toggleable(value = selected, role = Role.Switch) { onChange(draft.toggle(mod)) }
                            .padding(vertical = 5.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(1.dp, Alignment.CenterVertically),
                    ) {
                        if (face.icon != null) {
                            YuyuIconView(face.icon, size = 21.dp, tint = HudInk)
                            Text(face.name, style = YuyuType.facts.copy(fontSize = 11.5.sp), textAlign = TextAlign.Center,
                                color = if (selected) HudInk else HudInkMuted)
                        } else {
                            Text(face.word, style = YuyuType.button.copy(fontSize = 18.sp),
                                textAlign = TextAlign.Center, color = HudInk)
                        }
                    }
                }
            }
        }
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            for (code in specialCodes) {
                val selected = draft.code == code
                Box(
                    Modifier.sizeIn(minWidth = 46.dp, minHeight = 44.dp).clip(RoundedCornerShape(11.dp))
                        .background(if (selected) accent else SheetFill)
                        .toggleable(selected, role = Role.Button) {
                            onChange(draft.copy(key = if (it) RemoteShortcutKey(code) else null))
                        }
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(specialLabel(code, mac), style = YuyuType.body.copy(fontSize = 15.sp), color = HudInk)
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().heightIn(min = 50.dp).background(SheetFill, RoundedCornerShape(14.dp))
                .padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            val name = YuyuStrings.t("Name (optional)")
            Text(YuyuStrings.t("Name (shortcut)"), color = HudInkMuted, style = YuyuType.body)
            BasicTextField(
                value = draft.name,
                onValueChange = { if (RemoteShortcut.validName(it)) onChange(draft.copy(name = it)) },
                singleLine = true,
                cursorBrush = SolidColor(accent),
                textStyle = YuyuType.body.copy(color = HudInk, fontSize = 16.sp),
                modifier = Modifier.weight(1f).heightIn(min = 44.dp).semantics { contentDescription = name },
                decorationBox = { input ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (draft.name.isEmpty()) Text(name, color = HudInkMuted, style = YuyuType.facts)
                        input()
                    }
                },
            )
        }
        ShortcutAction(YuyuStrings.t("Try on the computer"), enabled = draft.code != null) {
            draft.item()?.let(onSend)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ShortcutPreview(draft: ShortcutDraft, mac: Boolean, onChange: (ShortcutDraft) -> Unit) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(focus) {
        focus.requestFocus()
        keyboard?.show()
    }
    val cap = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).clip(RoundedCornerShape(11.dp))
    val fill = Color.White.copy(alpha = 0.1f)
    val style = YuyuType.button.copy(fontSize = 20.sp, lineHeight = 24.sp, color = HudInk, textAlign = TextAlign.Center)
    FlowRow(
        Modifier.fillMaxWidth().heightIn(min = 92.dp).background(SheetFill, RoundedCornerShape(16.dp))
            .padding(horizontal = 8.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
    ) {
        for (modifier in draft.modifiers) {
            Box(cap.background(fill).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                Text(modifier.shortcutSymbol(mac), style = style)
            }
        }
        val prompt = YuyuStrings.t("Press a key")
        val face = draft.code?.let { RemoteShortcutKey(it).symbol(mac, YuyuStrings.t("Space")) }.orEmpty()
        // Show Shift separately, but keep '?' in the editor so typing '/' counts as a replacement.
        val text = draft.key?.shiftedSymbol()?.toString() ?: face
        // Keep the selection on the current key so the next keystroke replaces it.
        BasicTextField(
            value = TextFieldValue(text, selection = TextRange(0, text.length)),
            onValueChange = { if (it.text != text) onChange(draft.type(it.text)) },
            visualTransformation = if (text == face) VisualTransformation.None else VisualTransformation { value ->
                TransformedText(if (value.text == text) AnnotatedString(face) else value, OffsetMapping.Identity)
            },
            modifier = cap.width(IntrinsicSize.Min).focusRequester(focus)
                .then(if (face.isEmpty()) Modifier.dashedShortcutBorder() else Modifier.background(fill))
                .semantics { contentDescription = prompt },
            textStyle = style,
            cursorBrush = SolidColor(DarkYuyuColors.control),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false),
            singleLine = true,
            decorationBox = { input ->
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                    if (face.isEmpty()) Text(prompt, style = YuyuType.facts, color = HudInkMuted)
                    input()
                }
            },
        )
    }
}
