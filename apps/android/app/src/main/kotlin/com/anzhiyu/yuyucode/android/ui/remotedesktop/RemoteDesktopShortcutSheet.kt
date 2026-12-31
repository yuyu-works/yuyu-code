package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.zIndex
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
import com.anzhiyu.yuyucode.android.ui.home.rememberVerticalDragReorderState
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut

internal val SheetFill = Color.White.copy(alpha = 0.07f)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemoteDesktopShortcutSheet(
    mac: Boolean,
    shortcuts: DesktopShortcutList,
    onSend: (RemoteShortcut) -> Unit,
    onClose: () -> Unit,
) {
    val items = shortcuts.items
    val ready = shortcuts.canEdit
    var draft by remember(shortcuts) { mutableStateOf<ShortcutDraft?>(null) }
    val making = draft != null
    val canAdd = items.size < RemoteShortcut.LIMIT
    val listState = rememberLazyListState()
    val reorder = rememberVerticalDragReorderState(listState)
    val ids by rememberUpdatedState(items.map { it.id })
    LaunchedEffect(ids, ready) {
        val dragging = reorder.draggingItemKey
        if (dragging != null && (!ready || dragging !in ids)) reorder.endDrag(cancelled = true)
    }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.fillMaxHeight(if (making) 1f else 0.92f),
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
        containerColor = DarkYuyuColors.card,
        contentColor = HudInk,
    ) {
        val current = draft
        BackHandler(enabled = making) { draft = null }
        val enabled = !making || (ready && canAdd && current?.code != null)
        Box(Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(horizontal = 18.dp)) {
            if (shortcuts.saving) {
                CircularProgressIndicator(Modifier.align(Alignment.CenterStart).size(20.dp),
                    color = DarkYuyuColors.control, strokeWidth = 2.dp)
            } else if (making) {
                Box(
                    Modifier.align(Alignment.CenterStart).size(44.dp)
                        .clickable(role = Role.Button) { draft = null },
                    contentAlignment = Alignment.CenterStart,
                ) {
                    YuyuIconView(YuyuIcon.ArrowLeft, size = 24.dp, tint = DarkYuyuColors.control,
                        contentDescription = YuyuStrings.t("Back"))
                }
            }
            Text(
                YuyuStrings.t(if (making) "Create a shortcut" else "Shortcuts"),
                style = YuyuType.button.copy(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                textAlign = TextAlign.Center,
                modifier = Modifier.align(Alignment.Center).padding(horizontal = 54.dp),
            )
            Box(
                Modifier.align(Alignment.CenterEnd).sizeIn(minWidth = 44.dp, minHeight = 44.dp)
                    .clickable(enabled = enabled, role = Role.Button) {
                        if (current == null) onClose() else current.item()?.let {
                            shortcuts.add(it)
                            draft = null
                        }
                    },
                contentAlignment = Alignment.CenterEnd,
            ) {
                Text(YuyuStrings.t(if (making) "Add (shortcut)" else "Done"), style = YuyuType.button,
                    color = if (enabled) DarkYuyuColors.control else HudInkMuted)
            }
        }
        if (shortcuts.saveFailed) {
            Text(YuyuStrings.t("Couldn't save shortcuts. Try again."), color = DarkYuyuColors.danger,
                style = YuyuType.body, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp))
        }
        if (shortcuts.loading) {
            Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(24.dp), color = DarkYuyuColors.control, strokeWidth = 2.dp)
            }
            return@ModalBottomSheet
        }
        if (shortcuts.readFailed) {
            ShortcutAction(YuyuStrings.t("Couldn't load shortcuts. Try again."), Modifier.padding(16.dp),
                onClick = shortcuts::retry)
            return@ModalBottomSheet
        }
        if (current != null) {
            ShortcutMaker(current, mac, onChange = { draft = it }, onSend = onSend)
            return@ModalBottomSheet
        }
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxWidth().imePadding().sheetProtectedBody().alpha(if (ready) 1f else 0.45f),
            userScrollEnabled = ready,
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 34.dp),
        ) {
            val ordered = reorder.orderedForGroup("shortcuts", items) { it.id }
            itemsIndexed(ordered, key = { _, item -> item.id }) { index, item ->
                val top = if (index == 0) 14.dp else 0.dp
                val bottom = if (index == items.lastIndex) 14.dp else 0.dp
                val moving = item.id == reorder.draggingItemKey
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp)
                        .zIndex(if (moving) 1f else 0f)
                        .graphicsLayer { translationY = if (moving) reorder.dragOffsetY else 0f }
                        .background(if (moving) DarkYuyuColors.control else SheetFill,
                            RoundedCornerShape(top, top, bottom, bottom)),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val label = item.label(mac)
                    Box(
                        Modifier.size(48.dp).clickable(enabled = ready, role = Role.Button) { shortcuts.remove(item) },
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
                    if (items.size > 1) {
                        fun move(to: Int): Boolean {
                            val initial = ids
                            if (initial.getOrNull(index) != item.id || to !in initial.indices) return false
                            val final = initial.toMutableList()
                            final.add(to, final.removeAt(index))
                            shortcuts.reorder(index, to, initial, final)
                            return true
                        }
                        val actions = buildList {
                            if (index > 0) add(CustomAccessibilityAction(YuyuStrings.t("Move up")) { move(index - 1) })
                            if (index < items.lastIndex) {
                                add(CustomAccessibilityAction(YuyuStrings.t("Move down")) { move(index + 1) })
                            }
                        }
                        Box(
                            Modifier.size(48.dp)
                                .semantics(mergeDescendants = true) { if (ready) customActions = actions }
                                .pointerInput(reorder, item.id, ready) {
                                    if (!ready) return@pointerInput
                                    val threshold = 68.dp.toPx()
                                    detectDragGestures(
                                        onDragStart = {
                                            reorder.startDrag("shortcuts", item.id, ids, shortcuts::reorder)
                                        },
                                        onDragEnd = { reorder.endDrag() },
                                        onDragCancel = { reorder.endDrag(cancelled = true) },
                                    ) { change, delta ->
                                        change.consume()
                                        reorder.onDragDelta(delta.y, threshold)
                                    }
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(YuyuIcon.Drag, size = 22.dp, tint = HudInkMuted,
                                contentDescription = YuyuStrings.t("Drag to reorder"))
                        }
                    }
                }
            }
            val available = RemoteShortcut.presets.filterNot { preset -> items.any { it.id == preset.id } }
            if (available.isNotEmpty() && canAdd) {
                item { PresetChoices(available, mac, ready, shortcuts::add) }
            }
            if (canAdd) {
                item {
                    ShortcutAction(YuyuStrings.t("Create a shortcut"), Modifier.padding(top = 16.dp), enabled = ready) {
                        if (shortcuts.canEdit) draft = ShortcutDraft()
                    }
                }
            }
        }
    }
}

@Composable
internal fun ShortcutAction(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier.fillMaxWidth().heightIn(min = 50.dp).clip(RoundedCornerShape(14.dp))
            .background(Color.White.copy(alpha = 0.1f))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = YuyuType.button.copy(fontSize = 16.sp), textAlign = TextAlign.Center,
            color = if (enabled) HudInk else HudInkMuted)
    }
}

@Composable
private fun ShortcutLabel(item: RemoteShortcut, mac: Boolean, modifier: Modifier) {
    val label = item.label(mac)
    val symbol = item.symbol(mac)
    Row(modifier.padding(vertical = 6.dp), horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically) {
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
private fun PresetChoices(items: List<RemoteShortcut>, mac: Boolean, enabled: Boolean, onAdd: (RemoteShortcut) -> Unit) {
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
                        .clickable(enabled = enabled, role = Role.Button) { onAdd(item) }
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuIconView(YuyuIcon.Plus, size = 18.dp, tint = DarkYuyuColors.control)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        Text(item.label(mac), style = YuyuType.body.copy(fontSize = 15.sp), color = HudInk)
                        Text(item.symbol(mac), style = YuyuType.body.copy(fontSize = 14.sp), color = HudInkMuted)
                    }
                }
            }
        }
    }
}
