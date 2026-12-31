package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppUiState
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.kit.model.BotPin
import com.anzhiyu.yuyucode.kit.model.HOME_PINNED_FOLD_KEY
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinPlaceOption
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.PinSnapshot

// ============================================================================
// Shared Pin places menu, bottom sheet, and optimistic action / Undo helpers
// ============================================================================

/** True when Home is listed by computer with several computers shown. */
internal fun showComputerPinPlace(
    hostCount: Int,
    hostFilter: String?,
    layout: HomeProjectLayout,
): Boolean = hostCount > 1 && hostFilter == null && layout == HomeProjectLayout.COMPUTER

/** Convenience overload reading Home layout and computer filter from [AppUiState]. */
internal fun AppUiState.showsComputerPinPlace(): Boolean = showComputerPinPlace(
    hostCount = hosts.size,
    hostFilter = hostFilter,
    layout = homeProjectLayout,
)

/** Localized label for a pin place in menus and sheets. */
internal fun pinPlaceLabel(place: PinPlace): String = when (place) {
    PinPlace.PROJECT -> YuyuStrings.t("Pin in project")
    PinPlace.COMPUTER -> YuyuStrings.t("Pin on this computer")
    PinPlace.GLOBAL -> YuyuStrings.t("Pin globally")
}

/** Localized short toast notice after choosing [place] (or unpinning when null). */
internal fun pinnedNoticeMessage(place: PinPlace?): String = when (place) {
    PinPlace.PROJECT -> YuyuStrings.t("Pinned in project")
    PinPlace.COMPUTER -> YuyuStrings.t("Pinned on this computer")
    PinPlace.GLOBAL -> YuyuStrings.t("Pinned globally")
    null -> YuyuStrings.t("Unpinned")
}

/** Localized disabled subtitle for a pin option whose host does not support it yet. */
internal fun pinDisabledReasonText(
    reason: PinPlaceOption.DisabledReason,
    hostName: String,
): String = when (reason) {
    PinPlaceOption.DisabledReason.UPDATE_HOST_FIRST -> YuyuStrings.tf("Update %@ first", hostName)
}

/** Payload for presenting [PinPlacesBottomSheet] from a swipe, button, or sheet menu. */
internal data class PinSheetRequest(
    val title: String,
    val hostName: String,
    val spec: PinMenuSpec.Places,
    val onPickPlace: (PinPlace) -> Unit,
    val onUnpin: () -> Unit,
)

/**
 * Emits the top-level **Pin** (or plain **Pin** / **Unpin** when only one place remains) item
 * inside a [DropdownMenu].
 */
@Composable
internal fun ColumnScope.PinMenuDropdownEntry(
    spec: PinMenuSpec,
    enabled: Boolean,
    onDismissParent: () -> Unit,
    onOpenPlaces: () -> Unit,
    onPickPlace: (PinPlace) -> Unit,
    onUnpin: () -> Unit,
) {
    val colors = Palette.colors
    when (spec) {
        is PinMenuSpec.PlainToggle -> {
            DropdownMenuItem(
                text = {
                    Text(
                        text = if (spec.isPinned) YuyuStrings.t("Unpin") else YuyuStrings.t("Pin"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = {
                    YuyuIconView(
                        icon = if (spec.isPinned) YuyuIcon.Unpin else YuyuIcon.Pin,
                        size = 16.dp,
                        tint = colors.ink,
                    )
                },
                enabled = enabled,
                onClick = {
                    onDismissParent()
                    if (spec.isPinned) onUnpin() else onPickPlace(spec.targetPlace)
                },
            )
        }

        is PinMenuSpec.Places -> {
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Pin"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = {
                    YuyuIconView(
                        icon = YuyuIcon.Pin,
                        size = 16.dp,
                        tint = colors.ink,
                    )
                },
                trailingIcon = {
                    YuyuIconView(
                        icon = YuyuIcon.ChevronRight,
                        size = 14.dp,
                        tint = colors.faint,
                    )
                },
                enabled = enabled,
                onClick = {
                    onDismissParent()
                    onOpenPlaces()
                },
            )
        }
    }
}

/**
 * Secondary [DropdownMenu] listing the pin places in fixed order (`Pin in project`,
 * `Pin on this computer`, `Pin globally`) with the tick at the row's end and no leading slot,
 * followed by a separator and `Unpin` once pinned.
 */
@Composable
internal fun PinPlacesDropdownMenu(
    expanded: Boolean,
    spec: PinMenuSpec.Places,
    hostName: String,
    onDismiss: () -> Unit,
    onPickPlace: (PinPlace) -> Unit,
    onUnpin: () -> Unit,
) {
    val colors = Palette.colors
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
    ) {
        spec.options.forEach { option ->
            DropdownMenuItem(
                text = {
                    if (option.enabled) {
                        Text(
                            text = pinPlaceLabel(option.place),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = pinPlaceLabel(option.place),
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.faint,
                            )
                            option.disabledReason?.let { reason ->
                                Text(
                                    text = pinDisabledReasonText(reason, hostName),
                                    style = YuyuType.facts,
                                    color = colors.faint,
                                )
                            }
                        }
                    }
                },
                trailingIcon = if (option.selected) {
                    { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                } else {
                    null
                },
                enabled = option.enabled,
                onClick = {
                    onDismiss()
                    if (option.enabled && !option.selected) {
                        onPickPlace(option.place)
                    }
                },
            )
        }
        if (spec.showUnpin) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.t("Unpin"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                onClick = {
                    onDismiss()
                    onUnpin()
                },
            )
        }
    }
}

/**
 * Bottom sheet presenting the pin places (used by swipe actions, pin buttons, and sheet menus
 * such as the session page's own menu). Tick stands at the row's end with no leading slot.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PinPlacesBottomSheet(
    request: PinSheetRequest,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = request.title,
                    style = YuyuType.navTitle.copy(fontSize = 16.5.sp),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (request.hostName.isNotBlank()) {
                    Text(
                        text = request.hostName,
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 16.dp,
                padding = PaddingValues(0.dp),
            ) {
                request.spec.options.forEachIndexed { idx, option ->
                    if (idx > 0) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clickable(enabled = option.enabled) {
                                onDismiss()
                                if (!option.selected) {
                                    request.onPickPlace(option.place)
                                }
                            }
                            .alpha(if (option.enabled) 1f else 0.5f)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = pinPlaceLabel(option.place),
                                style = YuyuType.rowTitle.copy(
                                    fontSize = 15.sp,
                                    fontWeight = if (option.selected) FontWeight.Medium else FontWeight.Normal,
                                ),
                                color = if (option.enabled) colors.ink else colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (!option.enabled && option.disabledReason != null) {
                                Text(
                                    text = pinDisabledReasonText(option.disabledReason!!, request.hostName),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        if (option.selected) {
                            YuyuIconView(
                                icon = YuyuIcon.Check,
                                size = 17.dp,
                                tint = colors.control,
                            )
                        }
                    }
                }

                if (request.spec.showUnpin) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clickable {
                                onDismiss()
                                request.onUnpin()
                            }
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = YuyuStrings.t("Unpin"),
                            style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

/**
 * Runs a pin/unpin mutation, opens the Pinned section if moving into it while collapsed,
 * and shows an Undo toast when [alwaysShowToast] is true or when [targetItemKey] is out of view
 * in [listState].
 */
internal object PinActionRunner {

    private fun maybeExpandPinnedSection(app: AppModel, place: PinPlace?, showComputerPlace: Boolean) {
        val landsInPinned = place == PinPlace.GLOBAL || (place == PinPlace.COMPUTER && !showComputerPlace)
        if (landsInPinned && !app.state.value.isHomeFoldOpen(HOME_PINNED_FOLD_KEY, defaultOpen = true)) {
            app.setHomeFold(HOME_PINNED_FOLD_KEY, true)
        }
    }

    private fun showNoticeIfOutOfView(
        app: AppModel,
        scope: CoroutineScope?,
        listState: LazyListState?,
        targetItemKey: String?,
        place: PinPlace?,
        alwaysShowToast: Boolean,
        onUndo: () -> Unit,
    ) {
        val msg = pinnedNoticeMessage(place)
        if (alwaysShowToast || listState == null || targetItemKey == null || scope == null) {
            app.showToast(
                message = msg,
                actionLabel = YuyuStrings.t("Undo"),
                onAction = onUndo,
            )
            return
        }
        scope.launch {
            // Wait two frames so LazyColumn applies the new placement before checking visibility.
            withFrameNanos { }
            withFrameNanos { }
            val layout = listState.layoutInfo
            val visible = layout.visibleItemsInfo.any { info ->
                info.key == targetItemKey &&
                    info.offset + info.size > layout.viewportStartOffset &&
                    info.offset < layout.viewportEndOffset
            }
            if (!visible) {
                app.showToast(
                    message = msg,
                    actionLabel = YuyuStrings.t("Undo"),
                    onAction = onUndo,
                )
            }
        }
    }

    private fun PinSnapshot.toRestoreScope(): PinScope? =
        if (pinnedAt != null) (pinScope ?: PinScope.GLOBAL) else null

    fun pinSession(
        app: AppModel,
        host: HostModel,
        sessionId: String,
        place: PinPlace?,
        showComputerPlace: Boolean,
        scope: CoroutineScope? = null,
        listState: LazyListState? = null,
        targetItemKey: String? = null,
        alwaysShowToast: Boolean = false,
    ) {
        maybeExpandPinnedSection(app, place, showComputerPlace)
        val prev = host.pinSession(sessionId, place?.toWireScope()) ?: return
        showNoticeIfOutOfView(
            app = app,
            scope = scope,
            listState = listState,
            targetItemKey = targetItemKey,
            place = place,
            alwaysShowToast = alwaysShowToast,
            onUndo = { host.pinSession(sessionId, prev.toRestoreScope()) },
        )
    }

    fun pinTask(
        app: AppModel,
        host: HostModel,
        taskId: String,
        place: PinPlace?,
        showComputerPlace: Boolean,
        scope: CoroutineScope? = null,
        listState: LazyListState? = null,
        targetItemKey: String? = null,
        alwaysShowToast: Boolean = false,
    ) {
        maybeExpandPinnedSection(app, place, showComputerPlace)
        val prev = host.pinTask(taskId, place?.toWireScope()) ?: return
        showNoticeIfOutOfView(
            app = app,
            scope = scope,
            listState = listState,
            targetItemKey = targetItemKey,
            place = place,
            alwaysShowToast = alwaysShowToast,
            onUndo = { host.pinTask(taskId, prev.toRestoreScope()) },
        )
    }

    fun pinProject(
        app: AppModel,
        host: HostModel,
        projectPath: String?,
        place: PinPlace?,
        showComputerPlace: Boolean,
        scope: CoroutineScope? = null,
        listState: LazyListState? = null,
        targetItemKey: String? = null,
        alwaysShowToast: Boolean = false,
    ) {
        maybeExpandPinnedSection(app, place, showComputerPlace)
        val prev = host.pinProject(projectPath, place?.toWireScope()) ?: return
        showNoticeIfOutOfView(
            app = app,
            scope = scope,
            listState = listState,
            targetItemKey = targetItemKey,
            place = place,
            alwaysShowToast = alwaysShowToast,
            onUndo = { host.pinProject(projectPath, prev.toRestoreScope()) },
        )
    }

    fun pinBot(
        app: AppModel,
        host: HostModel,
        botId: String,
        place: PinPlace?,
        showComputerPlace: Boolean,
        scope: CoroutineScope? = null,
        listState: LazyListState? = null,
        targetItemKey: String? = null,
        alwaysShowToast: Boolean = false,
    ) {
        maybeExpandPinnedSection(app, place, showComputerPlace)
        val prev: Pair<BotPin?, Boolean> = host.pinBot(botId, place?.toWireScope()) ?: return
        showNoticeIfOutOfView(
            app = app,
            scope = scope,
            listState = listState,
            targetItemKey = targetItemKey,
            place = place,
            alwaysShowToast = alwaysShowToast,
            onUndo = { host.restoreBotPin(botId, prev.first, prev.second) },
        )
    }
}
