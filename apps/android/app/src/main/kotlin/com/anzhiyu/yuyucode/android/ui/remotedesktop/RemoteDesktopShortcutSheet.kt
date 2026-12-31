package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut

private val SheetFill = Color.White.copy(alpha = 0.07f)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemoteDesktopShortcutSheet(
    items: List<RemoteShortcut>,
    mac: Boolean,
    shortcuts: DesktopShortcutList,
    onClose: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.fillMaxHeight(0.92f),
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
        containerColor = DarkYuyuColors.card,
        contentColor = HudInk,
    ) {
        Box(Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(horizontal = 18.dp)) {
            Text(
                YuyuStrings.t("Shortcuts"),
                style = YuyuType.button.copy(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                modifier = Modifier.align(Alignment.Center),
            )
            Box(
                Modifier.align(Alignment.CenterEnd).sizeIn(minWidth = 44.dp, minHeight = 44.dp)
                    .clickable(role = Role.Button, onClick = onClose),
                contentAlignment = Alignment.CenterEnd,
            ) {
                Text(YuyuStrings.t("Done"), style = YuyuType.button, color = DarkYuyuColors.control)
            }
        }
        LazyColumn(
            modifier = Modifier.fillMaxWidth().sheetProtectedBody(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 34.dp),
        ) {
            itemsIndexed(items, key = { _, item -> item.id }) { index, item ->
                val top = if (index == 0) 14.dp else 0.dp
                val bottom = if (index == items.lastIndex) 14.dp else 0.dp
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp)
                        .background(SheetFill, RoundedCornerShape(top, top, bottom, bottom)),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val label = item.label(mac)
                    Box(
                        Modifier.size(48.dp).clickable(role = Role.Button) { shortcuts.remove(item) },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(
                            YuyuIcon.MinusCircle,
                            size = 22.dp,
                            tint = DarkYuyuColors.danger,
                            contentDescription = YuyuStrings.tf("Remove %@", label),
                        )
                    }
                    ShortcutLabel(item, mac, Modifier.weight(1f))
                }
            }
            val available = RemoteShortcut.presets.filterNot { preset -> items.any { it.id == preset.id } }
            if (available.isNotEmpty() && items.size < RemoteShortcut.LIMIT) {
                item { PresetChoices(available, mac, shortcuts::add) }
            }
        }
    }
}

@Composable
private fun ShortcutLabel(item: RemoteShortcut, mac: Boolean, modifier: Modifier) {
    val label = item.label(mac)
    val symbol = item.symbol(mac)
    Row(modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = YuyuType.body.copy(fontSize = 16.sp), color = HudInk, modifier = Modifier.weight(1f))
        if (symbol != label) {
            Text(
                symbol,
                style = YuyuType.body.copy(fontSize = 15.sp),
                color = HudInkMuted,
                modifier = Modifier.weight(1f, fill = false).padding(start = 6.dp),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PresetChoices(items: List<RemoteShortcut>, mac: Boolean, onAdd: (RemoteShortcut) -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        Text(
            YuyuStrings.t("Tap to add"),
            style = YuyuType.facts.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
            color = HudInkMuted,
            modifier = Modifier.padding(start = 4.dp, top = 18.dp, bottom = 8.dp),
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (item in items) {
                Row(
                    Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(12.dp)).background(SheetFill)
                        .clickable(role = Role.Button) { onAdd(item) }.padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuIconView(YuyuIcon.Plus, size = 18.dp, tint = DarkYuyuColors.control)
                    Text(item.label(mac), style = YuyuType.body.copy(fontSize = 15.sp), color = HudInk)
                    Text(item.symbol(mac), style = YuyuType.body.copy(fontSize = 14.sp), color = HudInkMuted)
                }
            }
        }
    }
}
