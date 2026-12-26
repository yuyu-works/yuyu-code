package com.anzhiyu.yuyucode.android.ui.home.cards

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsItemRow
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider

private const val SHOWN = "homeShownRows"
private const val SHORTENED = "homeShortenedRows"
private val shownChoices = listOf(1, 2, 3, 5, 8, 10)
private val shortChoices = listOf(1, 2, 3)

internal data class HomeListLimits(val max: Int, val short: Int)

@Composable
private fun homePreferences(): SharedPreferences =
    LocalContext.current.getSharedPreferences("kettu_app_prefs", Context.MODE_PRIVATE)

/** Keep a visible tablet sidebar in sync with Appearance, including after a settings reset. */
@Composable
internal fun rememberHomeListLimits(): HomeListLimits {
    val prefs = homePreferences()
    fun read() = HomeListLimits(
        prefs.getInt(SHOWN, 5).takeIf { it in shownChoices } ?: 5,
        prefs.getInt(SHORTENED, 1).takeIf { it in shortChoices } ?: 1,
    )
    var limits by remember(prefs) { mutableStateOf(read()) }
    DisposableEffect(prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
            if (key == null || key == SHOWN || key == SHORTENED) limits = read()
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    return limits
}

@Composable
internal fun HomeListSettings() {
    val language = LocalLanguageVersion.current
    val prefs = homePreferences()
    val limits = rememberHomeListLimits()
    SettingsGroupSection(
        header = YuyuStrings.t("Sessions on Home"),
        footer = YuyuStrings.t(
            "How many each Bot or project lists on Home. The rest go into the last stack. If none of the listed ones needs you, one that does is added.",
        ),
    ) {
        LimitRow(YuyuStrings.t("Show at most"), limits.max, shownChoices) {
            prefs.edit().putInt(SHOWN, it).apply()
        }
        SettingsRowDivider(startIndent = 14.dp)
        LimitRow(YuyuStrings.t("Show when shortened"), limits.short, shortChoices) {
            prefs.edit().putInt(SHORTENED, it).apply()
        }
    }
}

@Composable
private fun LimitRow(title: String, value: Int, choices: List<Int>, onChange: (Int) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val colors = Palette.colors
    SettingsItemRow(
        title = title,
        wraps = true,
        onClick = { expanded = true },
        trailing = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(YuyuStrings.tf("%lld rows", value), color = colors.ink2)
                YuyuIconView(YuyuIcon.UpDown, size = 13.dp, tint = colors.ink3)
                DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                    choices.forEach { n ->
                        DropdownMenuItem(
                            modifier = Modifier.semantics { selected = n == value },
                            text = { Text(YuyuStrings.tf("%lld rows", n), color = colors.ink) },
                            trailingIcon = {
                                if (n == value) YuyuIconView(YuyuIcon.Check, size = 18.dp, tint = colors.ink)
                            },
                            onClick = {
                                expanded = false
                                onChange(n)
                            },
                        )
                    }
                }
            }
        },
    )
}
