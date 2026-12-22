package com.anzhiyu.yuyucode.android.ui.plugins

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.PluginPanelEntry
import com.anzhiyu.yuyucode.kit.model.PluginPanelId
import com.anzhiyu.yuyucode.kit.model.collectPluginPanels
import java.util.Locale

// ============================================================================
// "Add a panel" Bottom Sheet (hi-fi `g6-live/plugin-add.html` & iOS AddPanelSheet)
// ============================================================================

/**
 * Modal sheet content listing installed enabled plugins that declare Workbench pane views,
 * marking opened vs. `Needs setup` plugins, plus a `Find plugins in Marketplace` link.
 */
@Composable
fun AddPanelSheetContent(
    plugins: List<InstalledYuyuPlugin>,
    openedPanelIds: Set<PluginPanelId>,
    onSelectPanel: (PluginPanelEntry) -> Unit,
    onOpenMarketplace: () -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val locale = remember(langVersion) { YuyuStrings.activeLocale().toLanguageTag() }
    val entries = remember(plugins) { collectPluginPanels(plugins) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = YuyuStrings.t("Add a panel"),
            style = YuyuType.navTitle,
            color = colors.ink,
            modifier = Modifier.padding(horizontal = 4.dp),
        )

        if (entries.isEmpty()) {
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(16.dp)) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Puzzle, size = 26.dp, tint = colors.faint)
                    Text(
                        text = YuyuStrings.t("No plugin panels installed"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("Install plugins that provide panels (such as Linear, Sentry, or Vercel) from Marketplace."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }
        } else {
            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                entries.forEachIndexed { idx, entry ->
                    if (idx > 0) {
                        HorizontalDivider(
                            thickness = 0.5.dp,
                            color = colors.lineSubtle,
                            modifier = Modifier.padding(start = 56.dp),
                        )
                    }
                    val opened = entry.panelId in openedPanelIds
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectPanel(entry) }
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        PluginPanelMark(plugin = entry.plugin, locale = locale, size = 32.dp, cornerRadius = 9.dp)
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = entry.displayTitle(locale),
                                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val desc = entry.view.shownDescription(locale)
                                ?: entry.plugin.contents.shownDescription(locale).takeIf { it.isNotBlank() }
                            if (desc != null) {
                                Text(
                                    text = desc,
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        when {
                            entry.needsSetup -> YuyuTag(
                                text = YuyuStrings.t("Needs setup"),
                                color = colors.warning,
                                background = colors.warningTint,
                            )
                            opened -> YuyuTag(
                                text = YuyuStrings.t("Opened"),
                                color = colors.primaryInk,
                                background = colors.primaryBg,
                            )
                            else -> YuyuIconView(icon = YuyuIcon.Plus, size = 16.dp, tint = colors.control)
                        }
                    }
                }
            }
        }

        // Find plugins in Marketplace row
        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onOpenMarketplace)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Marketplace, size = 20.dp, tint = colors.control)
                Text(
                    text = YuyuStrings.t("Find plugins in Marketplace"),
                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
            }
        }

        Text(
            text = YuyuStrings.t("Panels stay pinned in your Workbench on this computer. Remove one anytime from its menu."),
            style = YuyuType.tag,
            color = colors.ink3,
            modifier = Modifier.padding(horizontal = 6.dp),
        )
        Spacer(Modifier.height(10.dp))
    }
}
