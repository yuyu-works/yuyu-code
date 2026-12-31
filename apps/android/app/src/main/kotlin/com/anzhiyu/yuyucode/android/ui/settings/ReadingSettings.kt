package com.anzhiyu.yuyucode.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.ReadingPreferences
import com.anzhiyu.yuyucode.android.app.ReadingStore
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.TextSizeStep
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl

@Composable
internal fun ReadingSizes() {
    val language = LocalLanguageVersion.current
    val prefs = ReadingStore.current
    val choices = listOf(null to YuyuStrings.t("Follow interface")) +
        TextSizeStep.entries.map { it.index to it.localizedName() }
    SettingsGroupSection {
        ReadingSizeRow(YuyuStrings.t("Reply size"), ReadingPreferences.REPLY, prefs.reply, choices)
        SettingsRowDivider(startIndent = 14.dp)
        ReadingSizeRow(YuyuStrings.t("Code size"), ReadingPreferences.CODE, prefs.code, choices)
        SettingsRowDivider(startIndent = 14.dp)
        ReadingSizeRow(
            YuyuStrings.t("Terminal size"), ReadingPreferences.TERMINAL, prefs.terminal,
            ReadingPreferences.terminalSizes.map { it to it.toString() },
        )
    }
}

@Composable
private fun ReadingSizeRow(title: String, key: String, value: Int?, choices: List<Pair<Int?, String>>) {
    var expanded by remember { mutableStateOf(false) }
    val colors = Palette.colors
    SettingsItemRow(
        title = title,
        wraps = true,
        onClick = { expanded = true },
        trailing = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(choices.first { it.first == value }.second, color = colors.ink2)
                YuyuIconView(YuyuIcon.UpDown, size = 13.dp, tint = colors.ink3)
                DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                    choices.forEach { (size, label) ->
                        DropdownMenuItem(
                            modifier = Modifier.semantics { selected = size == value },
                            text = { Text(label, color = colors.ink) },
                            trailingIcon = {
                                if (size == value) YuyuIconView(YuyuIcon.Check, size = 18.dp, tint = colors.ink)
                            },
                            onClick = {
                                expanded = false
                                ReadingStore.setSize(key, size)
                            },
                        )
                    }
                }
            }
        },
    )
}

@Composable
internal fun TokenUnitSettings() {
    val language = LocalLanguageVersion.current
    SettingsGroupSection(
        header = YuyuStrings.t("Token unit"),
        footer = YuyuStrings.t("How large token counts are shortened."),
        contentPadding = PaddingValues(12.dp),
    ) {
        YuyuSegmentedControl(
            options = listOf(false to YuyuStrings.t("Follow language"), true to "K / M / B"),
            selected = ReadingStore.current.kmb ?: true,
            onSelect = ReadingStore::setKmb,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
