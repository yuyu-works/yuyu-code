package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.hosts.HostBanner
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.yuyu.askedAccess
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess

/**
 * The access a permission asks for, a row each with its whole path, so nobody allows what they
 * haven't seen; or a warning where the computer doesn't say. Nothing for a permission that asks
 * for no more than its title and command say.
 */
@Composable
internal fun AskedAccessRows(tool: ToolEntry) {
    val colors = Palette.colors
    val rows = tool.askedAccess
    if (rows.isEmpty()) {
        if (tool.asksForAccess) {
            HostBanner(
                text = YuyuStrings.t(
                    "The access it asks for isn’t listed here. Find out what it needs before you allow it.",
                ),
                icon = YuyuIcon.Alert,
                tone = "warn",
            )
        }
        return
    }
    var showsAll by remember(tool.id) { mutableStateOf(false) }
    val folds = rows.size > 6
    RegisterRequestFold(folded = folds && !showsAll) { showsAll = true }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // Codex's request for access alone has this for its title already.
        val title = HostMessage("codex.approval.permissionsTitle").text
        if (title != null && tool.toolKind == ToolEntry.Kind.EXECUTE && tool.asksForAccess) {
            Text(text = title, style = YuyuType.tag, color = colors.ink3)
        }
        val visibleRows = rows.take(if (folds && !showsAll) 5 else rows.size)
        SelectableAsSent(*visibleRows.toTypedArray()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.subtle)
                    .padding(horizontal = 12.dp, vertical = 2.dp),
            ) {
                visibleRows.forEachIndexed { index, row ->
                    if (index > 0) HorizontalDivider(color = colors.line, thickness = 0.5.dp)
                    Text(
                        text = visibleAskedAccessRow(row),
                        style = YuyuType.facts,
                        color = colors.ink,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 8.dp),
                    )
                }
            }
        }
        if (folds) {
            Text(
                text = if (showsAll) YuyuStrings.t("Show less") else YuyuStrings.tf("Show all %lld", rows.size),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { showsAll = !showsAll }
                    .padding(horizontal = 4.dp, vertical = 2.dp),
            )
        }
    }
}

internal fun visibleAskedAccessRow(row: String): String = visibleRequestText(row)
