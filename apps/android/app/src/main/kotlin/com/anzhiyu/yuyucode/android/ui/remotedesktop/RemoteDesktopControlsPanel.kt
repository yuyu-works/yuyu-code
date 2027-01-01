package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuNodes
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.YuyuStepSlider
import com.anzhiyu.yuyucode.kit.remote.RelayPreference
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.kit.remote.ListedRegion
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteShortcutItem
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private const val PANEL_ANIMATION_MS = 220
private val PanelBackground = Color(0xF51C1E23)
private val PanelFill = Color(0x1AFFFFFF)
private val PanelShape = RoundedCornerShape(14.dp)

/** What the panel shows of the screen's own state. */
internal data class RemoteDesktopPanelState(
    val session: RemoteDesktopSessionUiState,
    val controlRoute: String,
    val nodes: List<ListedRegion>,
    val roundTrips: Map<String, Int>,
    val currentNodeId: String?,
    val preference: RelayPreference,
    val canControl: Boolean,
    val viewOnly: Boolean,
    val touchMode: RemoteDesktopTouchMode,
    val pointerSpeed: Float,
    val mouseKeysShown: Boolean,
    val showsLatency: Boolean,
    val mac: Boolean = false,
    val shortcuts: List<RemoteShortcutItem> = emptyList(),
    val canManageShortcuts: Boolean = false,
    val sound: Boolean?,
    val muteRemote: Boolean? = null,
    val zoomed: Boolean,
)

internal class RemoteDesktopPanelActions(
    val onDisconnect: () -> Unit,
    /** Null where the device turns freely and needs no button for it. */
    val onRotate: (() -> Unit)?,
    val onToggleViewOnly: () -> Unit,
    val onTogglePrivacy: () -> Unit,
    val onTakeOver: () -> Unit,
    val onVoice: () -> Unit,
    val onSound: () -> Unit,
    val onMuteRemote: () -> Unit = {},
    val onFitScreen: () -> Unit,
    val onSelectDisplay: (Int) -> Unit,
    val onSelectNode: (String?) -> Unit,
    val onTouchMode: (RemoteDesktopTouchMode) -> Unit,
    val onPointerSpeed: (Float) -> Unit,
    val onMouseKeysShown: (Boolean) -> Unit,
    val onShowsLatency: (Boolean) -> Unit,
    val onShortcut: (RemoteShortcutItem) -> Unit = {},
    val onManageShortcuts: () -> Unit = {},
    val onQuality: (RemoteDesktopQuality) -> Unit,
    val onLocalCursor: (Boolean) -> Unit,
)

/**
 * Everything that does not stay on screen. It rises from the bottom in portrait and stops above the
 * toolbar; in landscape and on tablets it comes from the right. A swipe the way it came closes it.
 */
@Composable
internal fun RemoteDesktopControlsPanel(
    open: Boolean,
    layout: RemoteDesktopLayout,
    fromSide: Boolean,
    state: RemoteDesktopPanelState,
    actions: RemoteDesktopPanelActions,
    onClose: () -> Unit,
) {
    // Clipped where the toolbar begins, so that the panel comes out from behind it.
    Box(Modifier.placeAt(layout.panel).clipToBounds()) {
        AnimatedVisibility(
            visible = open,
            modifier = Modifier.align(Alignment.BottomCenter),
            enter = if (fromSide) {
                slideInHorizontally(tween(PANEL_ANIMATION_MS)) { it }
            } else {
                slideInVertically(tween(PANEL_ANIMATION_MS)) { it }
            },
            exit = if (fromSide) {
                slideOutHorizontally(tween(PANEL_ANIMATION_MS)) { it }
            } else {
                slideOutVertically(tween(PANEL_ANIMATION_MS)) { it }
            },
        ) {
            PanelSheet(fromSide = fromSide, maxHeight = layout.panel.height, onClose = onClose) {
                PanelContent(width = layout.panel.width, state = state, actions = actions)
            }
        }
    }
}

@Composable
private fun PanelSheet(
    fromSide: Boolean,
    maxHeight: Float,
    onClose: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val currentClose by rememberUpdatedState(onClose)
    val drag = remember(fromSide) {
        with(density) {
            PanelDrag(
                scope = scope,
                horizontal = fromSide,
                closeDistance = 64.dp.toPx(),
                closeVelocity = 700.dp.toPx(),
                onClose = { currentClose() },
            )
        }
    }
    val title = YuyuStrings.t("Controls (remote desktop)")
    val shape = if (fromSide) RoundedCornerShape(0.dp) else RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)
    Column(
        modifier = Modifier
            .graphicsLayer {
                if (fromSide) translationX = drag.offset else translationY = drag.offset
            }
            .then(if (fromSide) Modifier.fillMaxSize() else Modifier.fillMaxWidth().heightIn(max = maxHeight.dp))
            .clip(shape)
            .background(PanelBackground)
            .semantics {
                paneTitle = title
                dismiss {
                    currentClose()
                    true
                }
            }
            .draggable(
                state = rememberDraggableState { drag.dragBy(it) },
                orientation = if (fromSide) Orientation.Horizontal else Orientation.Vertical,
                onDragStopped = { drag.settle(it) },
            )
            .nestedScroll(drag),
    ) {
        if (!fromSide) {
            Box(Modifier.fillMaxWidth().height(20.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(36.dp, 4.dp).background(Color.White.copy(alpha = 0.28f), CircleShape))
            }
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(
                    top = if (fromSide) RemoteDesktopMetrics.PANEL_PADDING.dp else 0.dp,
                    bottom = RemoteDesktopMetrics.PANEL_PADDING.dp,
                ),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            content = content,
        )
    }
}

/** Follows a finger that pulls the panel out of the screen, and lets go of it or puts it back. */
private class PanelDrag(
    private val scope: CoroutineScope,
    private val horizontal: Boolean,
    private val closeDistance: Float,
    private val closeVelocity: Float,
    private val onClose: () -> Unit,
) : NestedScrollConnection {
    var offset by mutableFloatStateOf(0f)
        private set

    fun dragBy(delta: Float): Float {
        val next = max(0f, offset + delta)
        val used = next - offset
        offset = next
        return used
    }

    fun settle(velocity: Float) {
        if (offset > closeDistance || (offset > 0f && velocity > closeVelocity)) {
            onClose()
        } else if (offset > 0f) {
            scope.launch { animate(offset, 0f, animationSpec = tween(200)) { value, _ -> offset = value } }
        }
    }

    private fun along(value: Float): Offset = if (horizontal) Offset(value, 0f) else Offset(0f, value)

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        val delta = if (horizontal) available.x else available.y
        return if (offset > 0f && delta < 0f) along(dragBy(delta)) else Offset.Zero
    }

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        val delta = if (horizontal) available.x else available.y
        return if (source == NestedScrollSource.UserInput && delta > 0f) along(dragBy(delta)) else Offset.Zero
    }

    override suspend fun onPreFling(available: Velocity): Velocity {
        if (offset <= 0f) return Velocity.Zero
        settle(if (horizontal) available.x else available.y)
        return available
    }
}

@Composable
private fun PanelContent(
    width: Float,
    state: RemoteDesktopPanelState,
    actions: RemoteDesktopPanelActions,
) {
    val session = state.session
    var showDiagnostics by remember { mutableStateOf(false) }
    var showDisplays by remember { mutableStateOf(false) }
    var showNodes by remember { mutableStateOf(false) }
    val inset = Modifier.padding(horizontal = RemoteDesktopMetrics.PANEL_PADDING.dp)

    Column(inset) {
        StatusRow(
            session = session,
            expanded = showDiagnostics,
            onToggle = { showDiagnostics = !showDiagnostics },
            onTakeOver = actions.onTakeOver,
        )
        AnimatedVisibility(
            visible = showDiagnostics,
            enter = expandVertically(tween(200)) + fadeIn(tween(200)),
            exit = shrinkVertically(tween(200)) + fadeOut(tween(200)),
        ) {
            Diagnostics(session, state.controlRoute, actions.onLocalCursor)
        }
    }

    val privacyRestriction = if (session.privacy.removalRestricted) {
        YuyuStrings.t("Only the device in control can uncover the screen")
    } else null
    val tiles = buildList {
        add(PanelTile(YuyuIcon.Logout, YuyuStrings.t("Disconnect"), warning = true, onClick = actions.onDisconnect))
        actions.onRotate?.let {
            add(PanelTile(YuyuIcon.ScreenRotate, YuyuStrings.t("Rotate screen"), onClick = it))
        }
        add(
            PanelTile(
                icon = YuyuIcon.Eye,
                label = YuyuStrings.t("View only"),
                on = state.viewOnly,
                enabled = session.viewerId != null,
                onClick = actions.onToggleViewOnly,
            ),
        )
        if (session.privacy.visible) {
            add(
                PanelTile(
                    icon = YuyuIcon.PrivacyScreen,
                    label = YuyuStrings.t("Privacy screen"),
                    on = session.privacy.selected,
                    enabled = session.privacy.enabled,
                    hint = privacyRestriction,
                    onClick = actions.onTogglePrivacy,
                ),
            )
        }
        add(
            PanelTile(
                icon = YuyuIcon.Mic,
                label = YuyuStrings.t("Voice input"),
                enabled = state.canControl,
                onClick = actions.onVoice,
            ),
        )
        state.sound?.let { selected ->
            add(PanelTile(YuyuIcon.Volume, YuyuStrings.t("Sound"), on = selected, onClick = actions.onSound))
        }
        state.muteRemote?.let { selected ->
            add(PanelTile(YuyuIcon.VolumeOff, YuyuStrings.t("Mute remote"), on = selected, onClick = actions.onMuteRemote))
        }
        if (session.hasOtherDisplay) {
            add(
                PanelTile(
                    icon = YuyuIcon.Computer,
                    label = YuyuStrings.t("Switch display"),
                    enabled = session.canSelectDisplay,
                    // A single alternative needs no picker.
                    onClick = {
                        showNodes = false
                        val other = session.singleOtherDisplay
                        if (other != null) actions.onSelectDisplay(other.index) else showDisplays = !showDisplays
                    },
                ),
            )
        }
        if (state.nodes.isNotEmpty()) {
            add(
                PanelTile(
                    icon = YuyuIcon.Server,
                    label = YuyuStrings.t("Switch node"),
                    onClick = {
                        showDisplays = false
                        showNodes = !showNodes
                    },
                ),
            )
        }
        if (state.zoomed) {
            add(PanelTile(YuyuIcon.Fit, YuyuStrings.t("Fit screen"), onClick = actions.onFitScreen))
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = RemoteDesktopMetrics.PANEL_PADDING.dp)
                .height(IntrinsicSize.Min),
            horizontalArrangement = Arrangement.spacedBy(RemoteDesktopMetrics.PANEL_TILE_GAP.dp),
        ) {
            val tileWidth = panelTileWidth(width, tiles.size, LocalDensity.current.fontScale)
            for (tile in tiles) Tile(tile, tileWidth)
        }
        if (privacyRestriction != null) {
            Text(text = privacyRestriction, style = YuyuType.facts, color = HudInkMuted, modifier = inset)
        }
    }
    AnimatedVisibility(
        visible = showDisplays && session.canSelectDisplay && session.singleOtherDisplay == null,
        modifier = inset,
        enter = expandVertically(tween(200)) + fadeIn(tween(200)),
        exit = shrinkVertically(tween(200)) + fadeOut(tween(200)),
    ) {
        Column(Modifier.fillMaxWidth().clip(PanelShape).background(PanelFill).selectableGroup()) {
            session.displays.forEachIndexed { index, display ->
                ChoiceRow(
                    name = display.name.ifBlank { YuyuStrings.tf("Display %lld", index + 1) },
                    detail = if (display.width > 0 && display.height > 0) "${display.width} × ${display.height}" else null,
                    on = display.index == session.activeDisplayIndex,
                ) { actions.onSelectDisplay(display.index) }
            }
        }
    }
    AnimatedVisibility(
        visible = showNodes && state.nodes.isNotEmpty(),
        modifier = inset,
        enter = expandVertically(tween(200)) + fadeIn(tween(200)),
        exit = shrinkVertically(tween(200)) + fadeOut(tween(200)),
    ) {
        Column(Modifier.fillMaxWidth().clip(PanelShape).background(PanelFill).selectableGroup()) {
            ChoiceRow(YuyuStrings.t("Automatic"), null, state.preference == RelayPreference.Automatic) {
                actions.onSelectNode(null)
            }
            for (node in state.nodes) {
                val latency = state.roundTrips[node.origin]?.let { "$it ms" } ?: "—"
                ChoiceRow(
                    name = node.localizedName(RelayDisplay.activeRegionLanguageTag()),
                    detail = if (node.id == state.currentNodeId) YuyuStrings.tf("%@ · In use", latency) else latency,
                    on = state.preference == RelayPreference.Official(node.id),
                ) { actions.onSelectNode(node.id) }
            }
        }
    }

    val inner = width - 2 * RemoteDesktopMetrics.PANEL_PADDING
    Column(inset.fillMaxWidth().clip(PanelShape).background(PanelFill)) {
        Segments(
            width = inner,
            options = listOf(
                RemoteDesktopTouchMode.DIRECT to YuyuStrings.t("Touch (remote desktop)"),
                RemoteDesktopTouchMode.TRACKPAD to YuyuStrings.t("Pointer (remote desktop)"),
            ),
            selected = state.touchMode,
            onSelect = actions.onTouchMode,
        )
    }

    PanelShortcutsSection(
        panelWidth = width,
        items = state.shortcuts,
        mac = state.mac,
        canControl = state.canControl && session.allowsShortcuts,
        supportsLiteral = session.supportsLiteralInput,
        canManage = state.canManageShortcuts,
        onSend = actions.onShortcut,
        onManage = actions.onManageShortcuts,
    )

    Column(inset.fillMaxWidth().clip(PanelShape).background(PanelFill)) {
        PointerSpeedRow(
            speed = state.pointerSpeed,
            enabled = state.touchMode == RemoteDesktopTouchMode.TRACKPAD,
            onChange = actions.onPointerSpeed,
        )
        ToggleRow(
            label = YuyuStrings.t("Show mouse buttons"),
            on = state.mouseKeysShown,
            onChange = actions.onMouseKeysShown,
        )
        ToggleRow(YuyuStrings.t("Show latency"), state.showsLatency, actions.onShowsLatency)
    }

    DesktopQualityRow(inner, session, actions.onQuality, inset)
}

@Composable
private fun PanelShortcutsSection(
    panelWidth: Float,
    items: List<RemoteShortcutItem>,
    mac: Boolean,
    canControl: Boolean,
    supportsLiteral: Boolean,
    canManage: Boolean,
    onSend: (RemoteShortcutItem) -> Unit,
    onManage: () -> Unit,
) {
    val style = YuyuType.button.copy(fontSize = 13.5.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium)
    val labels = items.map { it.label(mac) }
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val widths = remember(items, labels, style, density, measurer, panelWidth, mac) {
        val natural = items.indices.map { idx ->
            val item = items[idx]
            val contentWidth = if (!item.hasDisplayName && mac) {
                val mainText = shortcutMainKeyText(item.key.code, mac = true)
                val mainW = with(density) { measurer.measure(mainText, style = style, softWrap = false).size.width.toDp().value }
                item.key.modifiers.size * 18f + mainW
            } else {
                with(density) { measurer.measure(labels[idx], style = style, softWrap = false).size.width.toDp().value }
            }
            maxOf(81f, contentWidth + 26f)
        }
        shortcutWidths(panelWidth, natural, gap = RemoteDesktopMetrics.PANEL_GAP, padding = RemoteDesktopMetrics.PANEL_PADDING)
    }
    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = RemoteDesktopMetrics.PANEL_PADDING.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = YuyuStrings.t("Shortcuts"),
                style = YuyuType.facts.copy(fontSize = 12.5.sp),
                color = Color.White.copy(alpha = 0.6f),
                modifier = Modifier.padding(start = 2.dp),
            )
            if (canManage) {
                Box(
                    modifier = Modifier
                        .sizeIn(minWidth = 44.dp, minHeight = 44.dp)
                        .clickable(role = Role.Button, onClick = onManage)
                        .padding(horizontal = 2.dp),
                    contentAlignment = Alignment.CenterEnd,
                ) {
                    Text(
                        text = YuyuStrings.t("Manage"),
                        style = YuyuType.buttonSmall.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium),
                        color = DarkYuyuColors.control,
                    )
                }
            }
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = RemoteDesktopMetrics.PANEL_PADDING.dp)
                .alpha(if (canControl) 1f else 0.4f),
            horizontalArrangement = Arrangement.spacedBy(RemoteDesktopMetrics.PANEL_GAP.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            for (index in items.indices) {
                val item = items[index]
                val label = labels[index]
                val source = remember(item.id) { MutableInteractionSource() }
                val pressed by source.collectIsPressedAsState()
                val itemEnabled = canControl && item.key.canSend(mac, supportsLiteral)
                val description = YuyuStrings.tf("Shortcut, %@", label)
                val fill = if (pressed && itemEnabled) DarkYuyuColors.control else PanelFill
                val ink = if (pressed && itemEnabled) DarkYuyuColors.onFill else HudInk
                Box(
                    modifier = Modifier
                        .width(widths[index].dp)
                        .heightIn(min = RemoteDesktopMetrics.PANEL_BUTTON.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(fill)
                        .clickable(
                            interactionSource = source,
                            indication = null,
                            enabled = itemEnabled,
                            role = Role.Button,
                        ) { onSend(item) }
                        .semantics {
                            contentDescription = description
                            if (!itemEnabled) stateDescription = YuyuStrings.t("Unavailable")
                        }
                        .alpha(if (canControl && !itemEnabled) 0.38f else 1f)
                        .padding(horizontal = 13.dp, vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (!item.hasDisplayName) {
                        ShortcutKeyFace(
                            key = item.key,
                            mac = mac,
                            style = style,
                            color = ink,
                            iconSize = 16.dp,
                            modifier = Modifier.clearAndSetSemantics {},
                        )
                    } else {
                        Text(
                            text = label,
                            style = style,
                            color = ink,
                            maxLines = 1,
                            softWrap = false,
                            modifier = Modifier.clearAndSetSemantics {},
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun DesktopQualityRow(
    width: Float,
    session: RemoteDesktopSessionUiState,
    onSelect: (RemoteDesktopQuality) -> Unit,
    modifier: Modifier = Modifier,
) {
    val qualityLabel = YuyuStrings.t("Quality (remote desktop)")
    Column(modifier.fillMaxWidth().clip(PanelShape).background(PanelFill).semantics { contentDescription = qualityLabel }) {
        Segments(
            width = width,
            options = listOf(
                RemoteDesktopQuality.SMOOTH to YuyuStrings.t("Smooth"),
                RemoteDesktopQuality.AUTO to YuyuStrings.t("Auto"),
                RemoteDesktopQuality.CRISP to YuyuStrings.t("Crisp"),
                RemoteDesktopQuality.NATIVE to YuyuStrings.t("Native"),
            ),
            selected = session.quality,
            enabled = session.canSelectQuality,
            onSelect = onSelect,
        )
    }
}

/** The label of one of several cells side by side, each [width] dp wide. */
@Composable
private fun CellLabel(label: String, width: Float, color: Color) {
    FittedLabel(label = label, width = width - 10f, style = YuyuType.buttonSmall, color = color)
}

@Composable
private fun <T> Segments(
    width: Float,
    options: List<Pair<T, String>>,
    selected: T?,
    enabled: Boolean = true,
    onSelect: (T) -> Unit,
) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).selectableGroup().alpha(if (enabled) 1f else 0.4f)) {
        for ((value, label) in options) {
            val on = value == selected
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .heightIn(min = RemoteDesktopMetrics.PANEL_BUTTON.dp)
                    .selectable(selected = on, enabled = enabled, role = Role.RadioButton) { onSelect(value) }
                    // The whole half reacts; the highlight leaves a margin around itself.
                    .padding(4.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (on) DarkYuyuColors.control else Color.Transparent),
                contentAlignment = Alignment.Center,
            ) {
                CellLabel(label, width / options.size, if (on) DarkYuyuColors.onFill else HudInkMuted)
            }
        }
    }
}

@Composable
private fun ToggleRow(label: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = RemoteDesktopMetrics.PANEL_ROW.dp)
            .toggleable(value = on, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text = label, style = YuyuType.button, color = HudInk, modifier = Modifier.weight(1f))
        Switch(
            checked = on,
            onCheckedChange = null,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = DarkYuyuColors.switchOn,
                uncheckedThumbColor = HudInkMuted,
                uncheckedTrackColor = Color(0x33FFFFFF),
                uncheckedBorderColor = Color.Transparent,
            ),
        )
    }
}

@Composable
private fun PointerSpeedRow(speed: Float, enabled: Boolean, onChange: (Float) -> Unit) {
    val label = YuyuStrings.t("Pointer speed")
    val value = "${if (speed % 1f == 0f) speed.toInt() else speed}×"
    // The slider dims itself.
    val text = Modifier.alpha(if (enabled) 1f else 0.4f).clearAndSetSemantics {}
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = RemoteDesktopMetrics.PANEL_ROW.dp)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text = label, style = YuyuType.button, color = HudInk, modifier = text)
        YuyuStepSlider(
            value = PointerSpeeds.indexOf(speed),
            steps = PointerSpeeds.size,
            onValueChange = { onChange(PointerSpeeds[it]) },
            modifier = Modifier.weight(1f).semantics {
                contentDescription = label
                stateDescription = value
                if (!enabled) disabled()
            },
            enabled = enabled,
        )
        Text(
            text = value,
            style = YuyuType.facts.tabular,
            color = HudInkMuted,
            textAlign = TextAlign.End,
            modifier = text.widthIn(min = 38.dp),
        )
    }
}

private class PanelTile(
    val icon: YuyuIcon,
    val label: String,
    /** Null for a tile that acts once instead of staying on. */
    val on: Boolean? = null,
    val warning: Boolean = false,
    val enabled: Boolean = true,
    val onClick: () -> Unit,
    val hint: String? = null,
)

@Composable
private fun Tile(tile: PanelTile, width: Float) {
    val on = tile.on == true
    val ink = when {
        on -> DarkYuyuColors.onFill
        tile.warning -> DarkYuyuColors.danger
        else -> HudInk
    }
    val fill = when {
        on -> DarkYuyuColors.control
        tile.warning -> DarkYuyuColors.dangerStrong.copy(alpha = 0.2f)
        else -> PanelFill
    }
    Column(
        modifier = Modifier
            .width(width.dp)
            .fillMaxHeight()
            .heightIn(min = RemoteDesktopMetrics.PANEL_TILE.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(fill)
            .then(
                if (tile.on != null) {
                    Modifier.toggleable(value = on, enabled = tile.enabled, role = Role.Switch) { tile.onClick() }
                } else {
                    Modifier.clickable(enabled = tile.enabled, role = Role.Button, onClick = tile.onClick)
                },
            )
            .then(
                if (tile.hint != null) Modifier.semantics { contentDescription = "${tile.label}. ${tile.hint}" }
                else Modifier,
            )
            .alpha(if (tile.enabled) 1f else 0.4f)
            .padding(horizontal = 3.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
    ) {
        YuyuIconView(icon = tile.icon, size = 26.dp, tint = ink)
        FittedLabel(
            label = tile.label,
            width = width - 6f,
            style = YuyuType.pill.copy(fontSize = 12.sp, lineHeight = 15.sp),
            color = ink,
            oneLine = false,
        )
    }
}

@Composable
private fun ChoiceRow(name: String, detail: String?, on: Boolean, select: () -> Unit) {
    val ink = if (on) DarkYuyuColors.control else HudInk
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = RemoteDesktopMetrics.PANEL_ROW.dp)
            .selectable(selected = on, role = Role.RadioButton, onClick = select)
            .padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = name,
                style = YuyuType.button,
                color = ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (detail != null) Text(detail, style = YuyuType.facts, color = HudInkMuted)
        }
        if (on) YuyuIconView(icon = YuyuIcon.Check, size = 18.dp, tint = ink)
    }
}

/**
 * How the picture gets here, or who controls the computer instead of this device. A tap shows the
 * numbers behind it.
 */
@Composable
private fun StatusRow(
    session: RemoteDesktopSessionUiState,
    expanded: Boolean,
    onToggle: () -> Unit,
    onTakeOver: () -> Unit,
) {
    val watching = session.isActiveSession && session.mode == RemoteDesktopMode.VIEW
    val controller = session.activeController?.deviceName?.takeIf { it.isNotBlank() }
    val tone = when (session.phase) {
        is RemoteDesktopSessionUiState.Phase.Live ->
            if (watching || session.poorNetwork || session.reconnecting) DarkYuyuColors.warning else DarkYuyuColors.online
        is RemoteDesktopSessionUiState.Phase.Closed,
        is RemoteDesktopSessionUiState.Phase.Failed,
        -> DarkYuyuColors.dangerStrong
        else -> DarkYuyuColors.warning
    }
    val state = YuyuStrings.t(if (expanded) "Expanded" else "Collapsed")
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(RemoteDesktopMetrics.PANEL_GAP.dp),
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .heightIn(min = RemoteDesktopMetrics.PANEL_ROW.dp)
                .clip(PanelShape)
                .background(tone.copy(alpha = 0.13f))
                .clickable(role = Role.Button, onClick = onToggle)
                .semantics { stateDescription = state }
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            Text(
                text = when {
                    watching && controller != null -> YuyuStrings.tf("%@ is controlling", controller)
                    watching -> YuyuStrings.t("Viewing read-only")
                    else -> connectionSummary(session)
                },
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = HudInk,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            YuyuIconView(
                icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                size = 16.dp,
                tint = HudInkMuted,
            )
        }
        if (watching) {
            Box(
                modifier = Modifier
                    .widthIn(min = 72.dp)
                    .heightIn(min = RemoteDesktopMetrics.PANEL_BUTTON.dp)
                    .clip(PanelShape)
                    .background(DarkYuyuColors.control)
                    .clickable(enabled = !session.takingOver, role = Role.Button, onClick = onTakeOver)
                    .alpha(if (session.takingOver) 0.5f else 1f)
                    .padding(horizontal = 14.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = YuyuStrings.t(if (controller != null) "Take Over" else "Control (remote desktop)"),
                    style = YuyuType.buttonSmall,
                    color = DarkYuyuColors.onFill,
                    softWrap = false,
                    maxLines = 1,
                )
            }
        }
    }
}

/** The route, the delay and the frame rate, as far as each is known, or why there is no picture. */
internal fun connectionSummary(session: RemoteDesktopSessionUiState): String {
    if (session.reconnecting) return YuyuStrings.t("Reconnecting…")
    when (session.phase) {
        is RemoteDesktopSessionUiState.Phase.Live -> Unit
        is RemoteDesktopSessionUiState.Phase.Connecting,
        is RemoteDesktopSessionUiState.Phase.ConnectingP2p,
        is RemoteDesktopSessionUiState.Phase.Reconnecting,
        -> return YuyuStrings.t("Connecting…")
        is RemoteDesktopSessionUiState.Phase.Paused -> return YuyuStrings.t("Stream paused")
        is RemoteDesktopSessionUiState.Phase.Closed -> return YuyuStrings.t("Remote desktop disconnected")
        is RemoteDesktopSessionUiState.Phase.Restricted,
        is RemoteDesktopSessionUiState.Phase.Failed,
        -> return YuyuStrings.t("Couldn't connect to remote desktop")
    }
    return listOfNotNull(
        when (session.routeKind) {
            null -> null
            RemoteDesktopRouteKind.RD_RELAY -> videoRouteLabel(session.rdNodeName)
            else -> session.videoTransport()
        },
        session.displayRttMs?.let { "${max(1, it.roundToInt())} ms" },
        session.displayFps?.takeIf { it > 0.0 }?.let { "${it.roundToInt()} fps" },
        "JPEG".takeIf { session.usingJpegFallback },
    ).joinToString(" · ").ifEmpty { YuyuStrings.t("Active") }
}

internal fun RemoteDesktopSessionUiState.videoTransport(): String =
    if (mediaActive) videoRouteLabel(routeDisplayName(RemoteDesktopRouteKind.P2P)) else routeDisplayName(routeKind)

internal fun videoRouteLabel(node: String?): String =
    YuyuStrings.tf("Video via %@", node ?: YuyuNodes.sponsoredNode())

@Composable
private fun Diagnostics(
    session: RemoteDesktopSessionUiState,
    controlRoute: String,
    onLocalCursor: (Boolean) -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().clip(PanelShape).background(PanelFill).padding(top = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (session.mediaActive || session.routeKind == RemoteDesktopRouteKind.RD_RELAY) {
            Text(
                text = YuyuStrings.tf("Session connection · %@", controlRoute),
                style = YuyuType.facts,
                color = HudInkMuted,
                modifier = Modifier.padding(horizontal = 14.dp),
            )
        }
        for ((left, right) in listOf(
            (YuyuStrings.t("Transport") to session.videoTransport()) to
                (YuyuStrings.t("E2E RTT") to formatMs(session.displayRttMs)),
            (YuyuStrings.t("Encode") to formatEncode(session)) to
                (YuyuStrings.t("Decode") to formatMs(session.displayDecodeMs)),
            (YuyuStrings.t("Frame rate") to formatFps(session.displayFps)) to
                (YuyuStrings.t("Bitrate") to formatBitrate(session.displayBitrateBps)),
            (YuyuStrings.t("Est. bandwidth") to formatBitrate(session.displayEstimatedBandwidthBps)) to
                (YuyuStrings.t("Resolution") to formatResolution(session)),
            (YuyuStrings.t("IDR / min") to "${session.displayIdrPerMin}") to
                (YuyuStrings.t("Dropped frames") to "${session.displayDroppedFrames}"),
        )) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                DiagnosticsCell(left.first, left.second, Modifier.weight(1f))
                DiagnosticsCell(right.first, right.second, Modifier.weight(1f))
            }
        }
        if (session.isBinaryDataLane) {
            ToggleRow(YuyuStrings.t("Local cursor"), session.localCursorPreferred, onLocalCursor)
        } else {
            Box(Modifier.height(2.dp))
        }
    }
}

@Composable
private fun DiagnosticsCell(label: String, value: String, modifier: Modifier) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(
            text = label,
            style = YuyuType.tag,
            color = HudInkMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = value,
            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
            color = HudInk,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private fun formatMs(value: Double?): String {
    if (value == null || !value.isFinite() || value < 0.0) return "—"
    return "${maxOf(0, value.roundToInt())} ms"
}

private fun formatFps(value: Double?): String {
    if (value == null || !value.isFinite() || value <= 0.0) return "—"
    return "${value.roundToInt()} fps"
}

private fun formatBitrate(bps: Double?): String {
    if (bps == null || !bps.isFinite() || bps <= 0.0) return "—"
    return if (bps >= 1_000_000.0) {
        String.format(Locale.US, "%.1f Mbps", bps / 1_000_000.0)
    } else {
        String.format(Locale.US, "%.0f Kbps", bps / 1_000.0)
    }
}

private fun formatEncode(session: RemoteDesktopSessionUiState): String {
    val encoder = YuyuStrings.t(if (session.displayHardwareEncoded) "HW" else "SW")
    val ms = session.displayEncodeMs
    return if (ms != null) "$encoder · ${maxOf(0, ms.roundToInt())} ms" else encoder
}

private fun formatResolution(session: RemoteDesktopSessionUiState): String {
    val stats = session.sessionStats
    if (stats != null && stats.width > 0 && stats.height > 0) return "${stats.width}×${stats.height}"
    if (session.videoWidth > 0 && session.videoHeight > 0) return "${session.videoWidth}×${session.videoHeight}"
    return "—"
}
