package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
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
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.YuyuSheetDragHandle
import com.anzhiyu.yuyucode.android.ui.common.sheetProtectedBody
import com.anzhiyu.yuyucode.android.ui.home.rememberVerticalDragReorderState
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutItem

internal val SheetFill = Color.White.copy(alpha = 0.07f)
private val SheetDivider = Color.White.copy(alpha = 0.1f)
private val SheetCardBackground = Color(0xFF1C1C1C)

@OptIn(ExperimentalMaterial3Api::class)
internal val ShortcutSheetProperties = ModalBottomSheetProperties(shouldDismissOnBackPress = false)

@OptIn(ExperimentalMaterial3Api::class)
internal fun allowShortcutSheetStateChange(target: SheetValue, editingDraft: Boolean): Boolean =
    !(target == SheetValue.Hidden && editingDraft)

@Composable
internal fun ShortcutSheetDragHandle(editingDraft: Boolean) {
    if (editingDraft) {
        Spacer(Modifier.fillMaxWidth().height(24.dp))
    } else {
        YuyuSheetDragHandle()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemoteDesktopShortcutSheet(
    mac: Boolean,
    shortcuts: DesktopShortcutList,
    onClose: () -> Unit,
) {
    var draft by remember(shortcuts) { mutableStateOf<ShortcutDraft?>(null) }
    var draftError by remember(shortcuts) { mutableStateOf<String?>(null) }
    val editingDraft = rememberUpdatedState(draft != null)
    val confirmSheetChange = remember<(SheetValue) -> Boolean> {
        { target -> allowShortcutSheetStateChange(target, editingDraft.value) }
    }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(
            skipPartiallyExpanded = true,
            confirmValueChange = confirmSheetChange,
        ),
        modifier = Modifier.fillMaxHeight(),
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
        containerColor = SheetCardBackground,
        contentColor = HudInk,
        dragHandle = { ShortcutSheetDragHandle(editingDraft = draft != null) },
        properties = ShortcutSheetProperties,
    ) {
        RemoteDesktopShortcutSheetContent(
            mac = mac,
            shortcuts = shortcuts,
            draft = draft,
            draftError = draftError,
            onDraftChange = { draft = it },
            onDraftErrorChange = { draftError = it },
            onClose = onClose,
        )
    }
}

@Composable
internal fun ColumnScope.RemoteDesktopShortcutSheetContent(
    mac: Boolean,
    shortcuts: DesktopShortcutList,
    draft: ShortcutDraft?,
    draftError: String?,
    onDraftChange: (ShortcutDraft?) -> Unit,
    onDraftErrorChange: (String?) -> Unit,
    onClose: () -> Unit,
) {
    val groups = shortcuts.groups
    val hand = groups.hand
    val others = groups.others
    val ready = shortcuts.canEdit
    val atLimit = groups.atLimit
    val making = draft != null
    val listState = rememberLazyListState()
    val reorder = rememberVerticalDragReorderState(listState)
    val handIds by rememberUpdatedState(hand.map { it.id })
    val latestDraft by rememberUpdatedState(draft)
    LaunchedEffect(handIds, ready) {
        val dragging = reorder.draggingItemKey
        if (dragging != null && (!ready || dragging !in handIds)) reorder.endDrag(cancelled = true)
    }
    val current = draft
    BackHandler {
        if (current != null) {
            onDraftChange(null)
            onDraftErrorChange(null)
        } else {
            onClose()
        }
    }
    val canSave = current != null && ready && current.canSave(mac) && (current.isEditing || !atLimit)
    val canAdd = ready && !atLimit

    // Top navigation bar: Done / Shortcuts / Add (or Cancel / Add a shortcut / Save)
    Box(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp)) {
        if (making) {
            Box(
                Modifier
                    .align(Alignment.CenterStart)
                    .sizeIn(minWidth = 48.dp, minHeight = 44.dp)
                    .clickable(role = Role.Button) {
                        onDraftChange(null)
                        onDraftErrorChange(null)
                    },
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuType.button.copy(fontSize = 16.sp, fontWeight = FontWeight.Normal),
                    color = DarkYuyuColors.control,
                )
            }
        } else {
            Row(
                Modifier.align(Alignment.CenterStart),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 44.dp)
                        .clickable(role = Role.Button, onClick = onClose),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    Text(
                        text = YuyuStrings.t("Done"),
                        style = YuyuType.button.copy(fontSize = 16.sp, fontWeight = FontWeight.Normal),
                        color = DarkYuyuColors.control,
                    )
                }
                if (shortcuts.saving) {
                    DotMatrix(size = 18.dp, color = DarkYuyuColors.control, animated = true)
                }
            }
        }

        Text(
            text = when {
                current == null -> YuyuStrings.t("Shortcuts")
                current.isEditing -> YuyuStrings.t("Shortcuts")
                else -> YuyuStrings.t("Add a shortcut")
            },
            style = YuyuType.button.copy(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.align(Alignment.Center).padding(horizontal = 76.dp),
        )

        val rightEnabled = if (making) canSave else canAdd
        Box(
            Modifier
                .align(Alignment.CenterEnd)
                .sizeIn(minWidth = 48.dp, minHeight = 44.dp)
                .clickable(enabled = rightEnabled, role = Role.Button) {
                    if (current == null) {
                        onDraftErrorChange(null)
                        onDraftChange(ShortcutDraft())
                    } else {
                        val key = current.currentKey(mac) ?: return@clickable
                        val submittedId = current.sessionId
                        val finish: (Boolean) -> Unit = { ok ->
                            if (latestDraft?.sessionId == submittedId) {
                                if (ok) {
                                    onDraftChange(null)
                                    onDraftErrorChange(null)
                                } else {
                                    onDraftErrorChange(YuyuStrings.t("Couldn’t save. Try again."))
                                }
                            }
                        }
                        if (current.targetId != null && !current.deletedElsewhere) {
                            val visible = hand + others
                            if (visible.none { it.id == current.targetId }) {
                                onDraftChange(current.copy(deletedElsewhere = true))
                                onDraftErrorChange(
                                    YuyuStrings.t("This shortcut was deleted. Save again to add it as a new one."),
                                )
                                return@clickable
                            }
                        }
                        onDraftErrorChange(null)
                        val cleanName = RemoteShortcut.clipName(current.name)
                        val result = if (current.targetId == null || current.deletedElsewhere) {
                            shortcuts.addShortcut(key, cleanName, current.hand, current.nameEdited, finish)
                        } else {
                            shortcuts.editShortcut(
                                current.targetId, key, cleanName, current.hand, current.nameEdited, finish,
                            )
                        }
                        when (result) {
                            is RemoteShortcut.MutationResult.Ok -> Unit
                            RemoteShortcut.MutationResult.Duplicate -> {
                                onDraftErrorChange(YuyuStrings.t("You already have this one"))
                            }
                            RemoteShortcut.MutationResult.AtLimit -> {
                                onDraftErrorChange(YuyuStrings.t("50 at most"))
                            }
                            RemoteShortcut.MutationResult.Invalid -> Unit
                        }
                    }
                },
            contentAlignment = Alignment.CenterEnd,
        ) {
            Text(
                text = YuyuStrings.t(if (making) "Save (shortcut)" else "Add (shortcut)"),
                style = YuyuType.button.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                color = if (rightEnabled) DarkYuyuColors.control else HudInkMuted,
            )
        }
    }

    if (current != null) {
        if (shortcuts.loading || shortcuts.saving) {
            Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                DotMatrix(size = 18.dp, color = DarkYuyuColors.control, animated = true)
            }
        } else if (shortcuts.readFailed) {
            ShortcutAction(
                text = YuyuStrings.t("Couldn’t load. Try again."),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                onClick = shortcuts::retry,
            )
        }
        val visibleDraftError = if (shortcuts.readFailed || shortcuts.loading || shortcuts.saving) null else draftError
        key("shortcut-maker") {
            ShortcutMaker(
                draft = current,
                mac = mac,
                error = visibleDraftError,
                busy = shortcuts.saving,
                canDelete = ready,
                onChange = { next ->
                    onDraftErrorChange(null)
                    onDraftChange(next)
                },
                onDelete = current.targetId?.takeUnless { current.deletedElsewhere }?.let { id ->
                    {
                        if (shortcuts.canEdit) {
                            val submittedId = current.sessionId
                            onDraftErrorChange(null)
                            shortcuts.deleteShortcut(id) { ok ->
                                if (latestDraft?.sessionId != submittedId) return@deleteShortcut
                                if (ok) {
                                    onDraftChange(null)
                                    onDraftErrorChange(null)
                                } else {
                                    onDraftErrorChange(YuyuStrings.t("Couldn’t save. Try again."))
                                }
                            }
                        }
                    }
                },
            )
        }
        return
    }

    if (shortcuts.saveFailed) {
        Text(
            text = YuyuStrings.t("Couldn’t save. Try again."),
            color = DarkYuyuColors.danger,
            style = YuyuType.body,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
        )
    }
    if (shortcuts.loading) {
        Box(Modifier.fillMaxWidth().padding(28.dp), contentAlignment = Alignment.Center) {
            DotMatrix(size = 24.dp, color = DarkYuyuColors.control, animated = true)
        }
        return
    }
    if (shortcuts.readFailed) {
        ShortcutAction(
            text = YuyuStrings.t("Couldn’t load. Try again."),
            modifier = Modifier.padding(16.dp),
            onClick = shortcuts::retry,
        )
        return
    }

    val orderedHand = reorder.orderedForGroup("shortcuts", hand) { it.id }
    LazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxWidth()
            .imePadding()
            .sheetProtectedBody()
            .alpha(if (ready) 1f else 0.45f),
        userScrollEnabled = ready,
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 34.dp),
    ) {
        if (atLimit) {
            item(key = "limit-note") {
                Text(
                    text = YuyuStrings.t("50 at most"),
                    style = YuyuType.facts.copy(fontSize = 13.sp),
                    color = HudInkMuted,
                    modifier = Modifier.padding(start = 4.dp, bottom = 8.dp),
                )
            }
        }
        if (orderedHand.isNotEmpty()) {
            item(key = "header-hand") {
                SectionHeading(YuyuStrings.t("At hand"), topPadding = 4.dp)
            }
            itemsIndexed(orderedHand, key = { _, item -> item.id }) { index, item ->
                val top = if (index == 0) 14.dp else 0.dp
                val bottom = if (index == orderedHand.lastIndex) 14.dp else 0.dp
                val moving = item.id == reorder.draggingItemKey
                val shape = RoundedCornerShape(top, top, bottom, bottom)
                Column(
                    Modifier
                        .fillMaxWidth()
                        .zIndex(if (moving) 1f else 0f)
                        .graphicsLayer { translationY = if (moving) reorder.dragOffsetY else 0f }
                        .clip(shape)
                        .background(if (moving) DarkYuyuColors.control.copy(alpha = 0.28f) else SheetFill),
                ) {
                    if (index > 0) {
                        Box(Modifier.fillMaxWidth().padding(start = 50.dp).height(0.75.dp).background(SheetDivider))
                    }
                    ShortcutListRow(
                        item = item,
                        mac = mac,
                        inHand = true,
                        ready = ready,
                        showDrag = orderedHand.size > 1,
                        index = index,
                        total = orderedHand.size,
                        ids = handIds,
                        reorder = reorder,
                        onAction = { shortcuts.removeFromHand(item.id) },
                        onOpen = {
                            onDraftErrorChange(null)
                            onDraftChange(ShortcutDraft.forEdit(item, mac))
                        },
                        onReorder = shortcuts::reorderHand,
                    )
                }
            }
        }
        if (others.isNotEmpty()) {
            item(key = "header-others") {
                SectionHeading(
                    text = YuyuStrings.t("Others"),
                    topPadding = if (orderedHand.isNotEmpty()) 18.dp else 4.dp,
                )
            }
            itemsIndexed(others, key = { _, item -> "other-${item.id}" }) { index, item ->
                val top = if (index == 0) 14.dp else 0.dp
                val bottom = if (index == others.lastIndex) 14.dp else 0.dp
                val shape = RoundedCornerShape(top, top, bottom, bottom)
                Column(Modifier.fillMaxWidth().clip(shape).background(SheetFill)) {
                    if (index > 0) {
                        Box(Modifier.fillMaxWidth().padding(start = 50.dp).height(0.75.dp).background(SheetDivider))
                    }
                    ShortcutListRow(
                        item = item,
                        mac = mac,
                        inHand = false,
                        ready = ready,
                        showDrag = false,
                        index = index,
                        total = others.size,
                        ids = handIds,
                        reorder = reorder,
                        onAction = { shortcuts.moveToHand(item.id) },
                        onOpen = {
                            onDraftErrorChange(null)
                            onDraftChange(ShortcutDraft.forEdit(item, mac))
                        },
                        onReorder = shortcuts::reorderHand,
                    )
                }
            }
        }
    }
}

@Composable
private fun SectionHeading(text: String, topPadding: androidx.compose.ui.unit.Dp) {
    Text(
        text = text,
        style = YuyuType.facts.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        color = HudInkMuted,
        modifier = Modifier.padding(start = 4.dp, top = topPadding, bottom = 8.dp),
    )
}

@Composable
private fun ShortcutListRow(
    item: RemoteShortcutItem,
    mac: Boolean,
    inHand: Boolean,
    ready: Boolean,
    showDrag: Boolean,
    index: Int,
    total: Int,
    ids: List<String>,
    reorder: com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState,
    onAction: () -> Unit,
    onOpen: () -> Unit,
    onReorder: (Int, Int, List<String>, List<String>) -> Unit,
) {
    val label = item.label(mac)
    val latestIds by rememberUpdatedState(ids)
    val latestOnReorder by rememberUpdatedState(onReorder)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 54.dp)
            .clickable(enabled = ready, role = Role.Button, onClick = onOpen)
            .padding(end = if (showDrag) 4.dp else 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(48.dp)
                .clickable(enabled = ready, role = Role.Button, onClick = onAction),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = if (inHand) YuyuIcon.MinusCircle else YuyuIcon.PlusCircle,
                size = 22.dp,
                tint = Color.White.copy(alpha = 0.55f),
                contentDescription = if (inHand) {
                    YuyuStrings.tf("Remove %@", label)
                } else {
                    YuyuStrings.tf("Add %@", label)
                },
            )
        }
        if (item.hasDisplayName) {
            Text(
                text = label,
                style = YuyuType.body.copy(fontSize = 16.sp),
                color = HudInk,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(vertical = 8.dp, horizontal = 2.dp),
            )
            ShortcutKeyFace(
                key = item.key,
                mac = mac,
                style = YuyuType.body.copy(fontSize = 14.sp),
                color = Color.White.copy(alpha = 0.55f),
                iconSize = 15.dp,
                modifier = Modifier.padding(start = 8.dp),
            )
        } else {
            Box(
                Modifier
                    .weight(1f)
                    .padding(vertical = 8.dp, horizontal = 2.dp)
                    .clearAndSetSemantics { contentDescription = item.symbol(mac) },
                contentAlignment = Alignment.CenterStart,
            ) {
                ShortcutKeyFace(
                    key = item.key,
                    mac = mac,
                    style = YuyuType.body.copy(fontSize = 16.sp),
                    color = HudInk,
                    iconSize = 18.dp,
                )
            }
        }
        if (showDrag) {
            fun move(to: Int): Boolean {
                val currentIds = latestIds
                if (currentIds.getOrNull(index) != item.id || to !in currentIds.indices) return false
                val final = currentIds.toMutableList()
                final.add(to, final.removeAt(index))
                latestOnReorder(index, to, currentIds, final)
                return true
            }
            val actions = buildList {
                if (index > 0) add(CustomAccessibilityAction(YuyuStrings.t("Move up")) { move(index - 1) })
                if (index < total - 1) {
                    add(CustomAccessibilityAction(YuyuStrings.t("Move down")) { move(index + 1) })
                }
            }
            Box(
                Modifier
                    .size(44.dp)
                    .semantics(mergeDescendants = true) { if (ready) customActions = actions }
                    .pointerInput(reorder, item.id, ready) {
                        if (!ready) return@pointerInput
                        val threshold = 68.dp.toPx()
                        detectDragGestures(
                            onDragStart = {
                                reorder.startDrag("shortcuts", item.id, latestIds, latestOnReorder)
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
                YuyuIconView(
                    icon = YuyuIcon.Drag,
                    size = 20.dp,
                    tint = Color.White.copy(alpha = 0.35f),
                    contentDescription = YuyuStrings.t("Drag to reorder"),
                )
            }
        }
    }
}

@Composable
internal fun ShortcutAction(
    text: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    val fill = if (danger) DarkYuyuColors.dangerStrong.copy(alpha = 0.16f) else Color.White.copy(alpha = 0.1f)
    val ink = when {
        !enabled -> HudInkMuted
        danger -> DarkYuyuColors.danger
        else -> HudInk
    }
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = 50.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(fill)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = YuyuType.button.copy(fontSize = 16.sp), textAlign = TextAlign.Center, color = ink)
    }
}
