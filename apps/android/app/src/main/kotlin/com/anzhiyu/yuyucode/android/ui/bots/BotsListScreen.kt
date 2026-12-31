package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.ui.platform.LocalDensity
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.BotSortEntry
import com.anzhiyu.yuyucode.android.app.BotSortMode
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.botPinKey
import com.anzhiyu.yuyucode.android.app.isBotPinned
import com.anzhiyu.yuyucode.android.app.orderBots
import com.anzhiyu.yuyucode.android.app.resolveBotLastConversationAt
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinSheetRequest
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.showsComputerPinPlace
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotPin
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinPlaceOption
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec

/** Aggregated Bot item paired with its owning Home Host state, channels, pin state, and activity time. */
internal data class ScopedBotItem(
    val host: HostModel,
    val hostState: HostUiState,
    val bot: BotView,
    val channels: List<BotChannelView>,
    val lastConversationAt: Double? = null,
    val isPinned: Boolean = false,
    val isPersonalAgent: Boolean = false,
    val hostPin: BotPin? = null,
) {
    val stableKey: String get() = botPinKey(host.id, bot.id)
    val displayTimestamp: Double get() = lastConversationAt ?: bot.sortTimestamp
}

/**
 * Collects Bots across scoped hosts and sorts them with the Personal Agent and pinned Bots
 * fixed at the top, using resolved main/work session and dispatch timestamps for deterministic ordering.
 */
internal fun buildOrderedScopedBots(
    scopedHostPairs: List<Pair<HostModel, HostUiState>>,
    pinnedBots: Set<String>,
    sortMode: BotSortMode,
): List<ScopedBotItem> {
    val effectivePinnedKeys = HashSet<String>(pinnedBots)
    val entries = scopedHostPairs.flatMap { (host, st) ->
        st.bots.map { bot ->
            val lastConversationAt = resolveBotLastConversationAt(
                bot = bot,
                sessions = st.sessions,
                requests = st.botRequests,
            )
            val hostPin = st.botPins[bot.id]
            val pinned = hostPin != null || isBotPinned(pinnedBots, host.id, bot.id)
            if (pinned) effectivePinnedKeys.add(botPinKey(host.id, bot.id))
            val isPersonal = st.isPersonalBot(bot.id)
            BotSortEntry(
                hostId = host.id,
                bot = bot,
                lastConversationAt = lastConversationAt,
                isPersonalAgent = isPersonal,
                payload = ScopedBotItem(
                    host = host,
                    hostState = st,
                    bot = bot,
                    channels = st.botChannels,
                    lastConversationAt = lastConversationAt,
                    isPinned = pinned,
                    isPersonalAgent = isPersonal,
                    hostPin = hostPin,
                ),
            )
        }
    }
    return orderBots(entries = entries, pinnedBotKeys = effectivePinnedKeys, sortMode = sortMode).map { it.payload }
}

/**
 * Bots directory screen supporting both the top-level Bots tab (`isTabRoot = true`,
 * filtered by the global computer selector and padded for the floating bottom bar)
 * and a pushed secondary route (`isTabRoot = false`, with back-arrow top bar).
 */
@Composable
fun BotsListScreen(
    app: AppModel,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    isTabRoot: Boolean = false,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val appState by app.state.collectAsState()
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    val allHostPairs = collectKeyedHostStates(appState.hosts)
    val scopedHostPairs = remember(allHostPairs, appState.hostFilter, isTabRoot) {
        val filterId = if (isTabRoot) appState.hostFilter else null
        if (filterId == null) allHostPairs else allHostPairs.filter { it.first.id == filterId }
    }
    val multiHost = scopedHostPairs.size > 1
    val primaryOnlineHost = remember(scopedHostPairs) {
        scopedHostPairs.firstOrNull { it.second.linkVisual == HostLinkVisual.Online }?.first
    }
    val canCreate = primaryOnlineHost != null
    var actionSheetTarget by remember { mutableStateOf<ScopedBotItem?>(null) }
    var deleteTarget by remember { mutableStateOf<Pair<HostModel, BotView>?>(null) }
    var pinSheetRequest by remember { mutableStateOf<PinSheetRequest?>(null) }
    val showComputerPlace = appState.showsComputerPinPlace()

    fun openBotPinPlaces(target: ScopedBotItem) {
        val spec = buildPinMenuSpec(
            kind = PinTargetKind.BOT,
            isPinned = target.isPinned,
            rawScope = target.hostPin?.pinScope,
            showComputerPlace = showComputerPlace,
            hostSupportsSidebarPins = target.hostState.supportsSidebarPins,
        )
        val placesSpec = when (spec) {
            is PinMenuSpec.Places -> spec
            is PinMenuSpec.PlainToggle -> PinMenuSpec.Places(
                options = listOf(PinPlaceOption(spec.targetPlace, selected = spec.isPinned, enabled = true)),
                showUnpin = spec.isPinned,
                currentPlace = if (spec.isPinned) spec.targetPlace else null,
            )
        }
        pinSheetRequest = PinSheetRequest(
            title = target.bot.name,
            hostName = target.hostState.name,
            spec = placesSpec,
            onPickPlace = { place ->
                PinActionRunner.pinBot(
                    app = app,
                    host = target.host,
                    botId = target.bot.id,
                    place = place,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
            onUnpin = {
                PinActionRunner.pinBot(
                    app = app,
                    host = target.host,
                    botId = target.bot.id,
                    place = null,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
        )
    }

    fun openNewBot(template: BotStarterTemplate? = null) {
        val host = primaryOnlineHost
        if (host == null) {
            app.showToast(YuyuStrings.t("Computer is offline"))
            return
        }
        val prefill = template?.let { tpl ->
            val defaultLevel = when (tpl.scope.level) {
                PermissionScope.Level.READ -> BotGrantLevel.READ
                PermissionScope.Level.EDIT -> BotGrantLevel.WRITE
                PermissionScope.Level.COMMANDS -> BotGrantLevel.COMMANDS
            }
            NewBotPrefill(
                name = tpl.name,
                handle = tpl.handle,
                description = tpl.description,
                avatar = tpl.avatar,
                defaultChatLevel = defaultLevel,
                roleMarkdown = tpl.roleMarkdown,
            )
        }
        onNavigate(AppRoute.NewBot(hostId = host.id, prefill = prefill))
    }

    val botItems = remember(scopedHostPairs, appState.pinnedBots, appState.botSortMode) {
        buildOrderedScopedBots(
            scopedHostPairs = scopedHostPairs,
            pinnedBots = appState.pinnedBots,
            sortMode = appState.botSortMode,
        )
    }

    val activeCount = remember(botItems) { botItems.count { it.bot.activeCount > 0 || it.bot.needsYouCount > 0 } }
    val subtitle = when {
        botItems.isEmpty() -> null
        activeCount > 0 -> YuyuStrings.tf("%lld bots · %lld active", botItems.size, activeCount)
        else -> YuyuStrings.tf("%lld bots", botItems.size)
    }

    fun refreshVisibleHosts() {
        scopedHostPairs
            .filter { it.second.linkVisual == HostLinkVisual.Online }
            .forEach { it.first.scheduleRefresh() }
    }

    val closedBottomSafe = rememberClosedBottomSafeClearanceDp(minBottomWhenNoNavBar = 10.dp)
    val largeText = LocalDensity.current.fontScale > 1.3f

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(if (isTabRoot) colors.app else colors.desk)
            .then(
                if (isTabRoot) Modifier
                else Modifier.bottomSafeInsetPadding().then(if (largeText) Modifier.padding(bottom = 8.dp) else Modifier),
            ),
    ) {
        if (isTabRoot) {
            // Inline tab-root header matching sibling primary tabs (YuyuAppRoot draws top & bottom bars).
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Bots"),
                        style = YuyuType.pageTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!subtitle.isNullOrBlank()) {
                        Text(
                            text = subtitle,
                            style = YuyuType.facts,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (botItems.isNotEmpty()) {
                    BotSortMenuButton(
                        sortMode = appState.botSortMode,
                        onSelectSortMode = app::setBotSortMode,
                        circularButtonSize = 34.dp,
                    )
                }
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, CircleShape)
                        .clickable(onClick = ::refreshVisibleHosts),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Refresh, size = 15.dp, tint = colors.ink)
                }
                if (scopedHostPairs.isNotEmpty()) {
                    val newBotLabel = YuyuStrings.t("New Bot")
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .alpha(if (canCreate) 1f else 0.45f)
                            .semantics {
                                contentDescription = newBotLabel
                                role = Role.Button
                            }
                            .clip(CircleShape)
                            .background(colors.control)
                            .clickable { openNewBot(template = null) },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Plus, size = 16.dp, tint = colors.onFill)
                    }
                }
            }
        } else {
            SettingsTopBar(
                title = YuyuStrings.t("Bots"),
                subtitle = subtitle,
                onBack = onBack,
                trailing = {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (botItems.isNotEmpty()) {
                            BotSortMenuButton(
                                sortMode = appState.botSortMode,
                                onSelectSortMode = app::setBotSortMode,
                                circularButtonSize = 38.dp,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .background(colors.card)
                                .border(0.5.dp, colors.line, CircleShape)
                                .clickable(onClick = ::refreshVisibleHosts),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Refresh, size = 16.dp, tint = colors.ink)
                        }
                        if (scopedHostPairs.isNotEmpty()) {
                            val newBotLabel = YuyuStrings.t("New Bot")
                            Box(
                                modifier = Modifier
                                    .size(38.dp)
                                    .alpha(if (canCreate) 1f else 0.45f)
                                    .semantics {
                                        contentDescription = newBotLabel
                                        role = Role.Button
                                    }
                                    .clip(CircleShape)
                                    .background(colors.control)
                                    .clickable { openNewBot(template = null) },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.Plus, size = 17.dp, tint = colors.onFill)
                            }
                        }
                    }
                },
            )
        }

        if (botItems.isEmpty()) {
            BotsEmptyState(
                hasHosts = scopedHostPairs.isNotEmpty(),
                canCreate = canCreate,
                onCreateWithTemplate = { tpl -> openNewBot(template = tpl) },
                onCreateBlank = { openNewBot(template = null) },
                bottomPadding = if (isTabRoot) closedBottomSafe + 108.dp else 24.dp,
                modifier = Modifier.weight(1f),
            )
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(
                    start = 16.dp,
                    end = 16.dp,
                    top = if (isTabRoot) 8.dp else 14.dp,
                    bottom = if (isTabRoot) closedBottomSafe + 112.dp else 32.dp,
                ),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(botItems, key = { it.stableKey }) { item ->
                    BotDirectoryCard(
                        item = item,
                        showHostName = multiHost,
                        onOpenChat = { onNavigate(AppRoute.BotPage(item.host.id, item.bot.id)) },
                        onOpenChannels = {
                            onNavigate(AppRoute.BotSettings(item.host.id, item.bot.id, BotSettingsTab.Triggers))
                        },
                        onTogglePin = {
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            openBotPinPlaces(item)
                        },
                        onLongPress = {
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            actionSheetTarget = item
                        },
                        onTogglePaused = { paused ->
                            item.host.setBotPaused(item.bot.id, paused)
                        },
                    )
                }
            }
        }
    }

    actionSheetTarget?.let { target ->
        val liveItem = botItems.firstOrNull { it.stableKey == target.stableKey } ?: target
        val botPinSpec = buildPinMenuSpec(
            kind = PinTargetKind.BOT,
            isPinned = liveItem.isPinned,
            rawScope = liveItem.hostPin?.pinScope,
            showComputerPlace = showComputerPlace,
            hostSupportsSidebarPins = liveItem.hostState.supportsSidebarPins,
        )
        BotActionSheet(
            item = liveItem,
            pinSpec = botPinSpec,
            onDismiss = { actionSheetTarget = null },
            onOpenPinPlaces = { openBotPinPlaces(liveItem) },
            onPinDirect = { place ->
                PinActionRunner.pinBot(
                    app = app,
                    host = liveItem.host,
                    botId = liveItem.bot.id,
                    place = place,
                    showComputerPlace = showComputerPlace,
                    alwaysShowToast = true,
                )
            },
            onTogglePersonalAgent = if (liveItem.hostState.supportsPersonalAgent) {
                {
                    val makePersonal = !liveItem.isPersonalAgent
                    scope.launch {
                        liveItem.host.setPersonalBot(if (makePersonal) liveItem.bot.id else null)
                            .onSuccess {
                                app.showToast(
                                    if (makePersonal) {
                                        YuyuStrings.t("Set as your Personal Assistant")
                                    } else {
                                        YuyuStrings.t("Removed Personal Assistant role")
                                    },
                                )
                            }
                            .onFailure { err ->
                                app.showToast(err.message ?: YuyuStrings.t("Action failed"))
                            }
                    }
                }
            } else {
                null
            },
            onOpenChat = { onNavigate(AppRoute.BotPage(liveItem.host.id, liveItem.bot.id)) },
            onOpenChannels = {
                onNavigate(AppRoute.BotSettings(liveItem.host.id, liveItem.bot.id, BotSettingsTab.Triggers))
            },
            onEdit = {
                onNavigate(AppRoute.BotSettings(liveItem.host.id, liveItem.bot.id, BotSettingsTab.Brain))
            },
            onTogglePaused = { liveItem.host.setBotPaused(liveItem.bot.id, !liveItem.bot.paused) },
            onDelete = { deleteTarget = liveItem.host to liveItem.bot },
        )
    }

    pinSheetRequest?.let { request ->
        PinPlacesBottomSheet(
            request = request,
            onDismiss = { pinSheetRequest = null },
        )
    }

    deleteTarget?.let { (targetHost, targetBot) ->
        BotDeleteSheet(
            bot = targetBot,
            host = targetHost,
            onDeleted = {
                deleteTarget = null
                app.setBotPinned(targetHost.id, targetBot.id, pinned = false)
                app.showToast(YuyuStrings.t("Bot deleted"))
            },
            onToast = { app.showToast(it) },
            onDismiss = { deleteTarget = null },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
internal fun BotDirectoryCard(
    item: ScopedBotItem,
    showHostName: Boolean,
    onOpenChat: () -> Unit,
    onOpenChannels: () -> Unit,
    onTogglePin: () -> Unit,
    onLongPress: () -> Unit,
    onTogglePaused: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    val bot = item.bot
    val isOnline = item.hostState.linkVisual == HostLinkVisual.Online
    val boundChannels = remember(bot, item.channels) {
        resolvedBotChannels(bot, item.channels)
    }
    // 仅在用户设置了每日/并发上限时才展示配额占比与 `/ max`
    val maxDaily = bot.limits.maxDaily?.takeIf { it > 0 }
    val maxConcurrent = bot.limits.maxConcurrent?.takeIf { it > 0 }
    val dailyFraction = if (maxDaily != null) {
        (bot.todayCount.toFloat() / maxDaily.toFloat()).coerceIn(0f, 1f)
    } else {
        null
    }
    val dailyBarColor = when {
        dailyFraction == null -> colors.limitOk
        dailyFraction >= 1f -> colors.limitBad
        dailyFraction >= 0.85f -> colors.limitWarn
        else -> colors.limitOk
    }
    val clockLabel = remember(item.displayTimestamp) {
        if (item.displayTimestamp > 0.0) formatShortAgo(item.displayTimestamp) else ""
    }

    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (isOnline) 1f else 0.72f)
            .combinedClickable(
                onClick = onOpenChat,
                onLongClick = onLongPress,
            ),
        cornerRadius = 16.dp,
        borderColor = if (bot.needsYouCount > 0) colors.attRing else colors.line,
        padding = PaddingValues(14.dp),
    ) {
        val identity: @Composable RowScope.(Boolean) -> Unit = { stacked ->
            BotAvatarView(
                avatar = bot.avatar,
                name = bot.name,
                size = 44.dp,
                botId = bot.id,
                host = item.host,
                status = bot.effectiveStatus,
                unread = bot.unread,
                isPrivate = bot.isPrivate,
                offline = !isOnline,
                ground = colors.card,
                showStatusDot = true,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    val name: @Composable RowScope.() -> Unit = {
                        Text(
                            text = bot.name,
                            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            maxLines = if (stacked) 2 else 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = stacked),
                        )
                    }
                    // The handle gives way first beside a badge, so the name stays readable.
                    val handleGivesWay = item.hostState.supportsPersonalAgent
                    if (handleGivesWay && !stacked) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            name()
                            if (item.isPersonalAgent) {
                                PersonalAgentBadgePill()
                            }
                        }
                    } else {
                        name()
                    }
                    if (!stacked && bot.handle.isNotBlank()) {
                        Text(
                            text = "@${bot.handle}",
                            style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = if (handleGivesWay) TextOverflow.Ellipsis else TextOverflow.Clip,
                            modifier = if (handleGivesWay) Modifier.weight(1f, fill = false) else Modifier,
                        )
                    }
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    AgentMark(agentId = bot.agentId, size = 13.dp)
                    val agentName = item.hostState.agents.firstOrNull { it.id == bot.agentId }?.name ?: bot.agentId
                    val metaParts = buildList {
                        if (showHostName) add(item.hostState.name)
                        add(agentName)
                        if (bot.paused) add(YuyuStrings.t("Paused"))
                        if (clockLabel.isNotBlank()) add(clockLabel)
                    }
                    Text(
                        text = metaParts.joinToString(" · "),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        val controls: @Composable () -> Unit = {
            val pinLabel = if (item.isPinned) YuyuStrings.t("Unpin Bot") else YuyuStrings.t("Pin Bot")
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .semantics {
                        contentDescription = pinLabel
                        role = Role.Button
                    }
                    .clip(CircleShape)
                    .background(if (item.isPinned) colors.controlTint else colors.subtle)
                    .clickable(onClick = onTogglePin),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Pin,
                    size = 15.dp,
                    tint = if (item.isPinned) colors.control else colors.ink3,
                )
            }
            YuyuSwitch(
                checked = !bot.paused,
                enabled = isOnline,
                onCheckedChange = { active -> onTogglePaused(!active) },
                label = bot.name,
            )
        }

        BoxWithConstraints(Modifier.fillMaxWidth()) {
            // Leave room for the avatar, pin, switch and a readable name at this text size.
            val stacked = maxWidth < 148.dp + 134.dp * LocalDensity.current.fontScale
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    identity(stacked)
                    if (!stacked) controls()
                }
                if (stacked) {
                    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            if (item.isPersonalAgent) PersonalAgentBadgePill()
                            if (bot.handle.isNotBlank()) {
                                Text("@${bot.handle}", style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                                    color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        controls()
                    }
                }
            }
        }

        // Description
        if (bot.description.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(
                text = bot.description,
                style = YuyuType.facts,
                color = colors.ink2,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }

        // Status counts & dynamically bound plugin channels
        val hasBadges = bot.needsYouCount > 0 || bot.activeCount > 0 || bot.pendingHostCount > 0 || boundChannels.isNotEmpty()
        if (hasBadges) {
            Spacer(Modifier.height(10.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (bot.needsYouCount > 0) {
                    BotMetricPill(
                        text = YuyuStrings.tf("%lld waiting", bot.needsYouCount),
                        bg = colors.attTint,
                        fg = colors.att,
                    )
                }
                if (bot.activeCount > 0) {
                    BotMetricPill(
                        text = YuyuStrings.tf("%lld active", bot.activeCount),
                        bg = colors.attTint,
                        fg = colors.att,
                    )
                }
                if (bot.pendingHostCount > 0) {
                    BotMetricPill(
                        text = YuyuStrings.tf("%lld waiting host", bot.pendingHostCount),
                        bg = colors.warningTint,
                        fg = colors.warning,
                    )
                }
                boundChannels.forEach { channel ->
                    BotChannelPill(
                        shortLabel = channel.displayShortLabel,
                        connectionState = channel.state,
                        showStateDot = true,
                    )
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        Spacer(Modifier.height(9.dp))

        // 底栏：计数（仅配置上限时展示 / max 与每日进度条）+ 渠道入口 + 对话入口
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val listedTodayCount = remember(bot, item.hostState.botRequests) {
                    val ownRequests = item.hostState.botRequests.filter { it.botId == bot.id }
                    val handedOff = handedOffJobs(bot, item.hostState.botRequests)
                    jobsToday(bot, ownRequests, handedOff)
                }
                val todayText = if (maxDaily != null) {
                    YuyuStrings.tf("Today %lld / %lld", bot.todayCount.toLong(), maxDaily.toLong())
                } else {
                    YuyuStrings.tf("Today %lld", listedTodayCount.toLong())
                }
                val concurrentText = if (maxConcurrent != null) {
                    YuyuStrings.tf("Concurrent %lld / %lld", bot.activeCount.toLong(), maxConcurrent.toLong())
                } else {
                    YuyuStrings.tf("Running %lld", bot.activeCount.toLong())
                }
                Text(
                    text = "$todayText · $concurrentText",
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (dailyFraction != null) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(4.dp)
                            .clip(CircleShape)
                            .background(colors.ringTrack),
                    ) {
                        if (dailyFraction > 0f) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(dailyFraction.coerceAtLeast(0.04f))
                                    .fillMaxHeight()
                                    .clip(CircleShape)
                                    .background(dailyBarColor),
                            )
                        }
                    }
                }
            }
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.subtle)
                    .clickable(onClick = onOpenChannels)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Plug, size = 12.dp, tint = colors.ink2)
                Text(
                    text = YuyuStrings.t("Channels"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Chat"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                )
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.control)
            }
        }
    }
}

@Composable
private fun BotMetricPill(
    text: String,
    bg: androidx.compose.ui.graphics.Color,
    fg: androidx.compose.ui.graphics.Color,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(5.dp))
            .background(bg)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    ) {
        Text(
            text = text,
            style = YuyuType.tag.copy(fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold),
            color = fg,
            maxLines = 1,
        )
    }
}

@Composable
private fun BotsEmptyState(
    hasHosts: Boolean,
    canCreate: Boolean,
    onCreateWithTemplate: (BotStarterTemplate) -> Unit,
    onCreateBlank: () -> Unit,
    bottomPadding: androidx.compose.ui.unit.Dp = 24.dp,
    modifier: Modifier = Modifier,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors

    if (!hasHosts) {
        Box(
            modifier = modifier
                .fillMaxWidth()
                .padding(start = 24.dp, end = 24.dp, top = 24.dp, bottom = bottomPadding),
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = colors.card,
                border = BorderStroke(0.5.dp, colors.line),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp, vertical = 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(52.dp)
                            .clip(RoundedCornerShape(percent = 26))
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Bot, size = 26.dp, tint = colors.ink2)
                    }
                    Text(
                        text = YuyuStrings.t("No Bots yet"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("Pair a computer running Kettu to chat with your Bots and approve work on the go."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
        return
    }

    val templates = remember(langVersion) { BotStarterTemplates.presets() }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = bottomPadding),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Three overlapping preset avatars matching iOS onboarding hero. Side bursts render in a
        // zIndex(3f) sibling layer so hearts float above the center tile instead of clipping under it.
        val sideBurstControllers = remember { mutableStateMapOf<Any, BotFigureMotionController>() }
        Box(
            modifier = Modifier.padding(bottom = 14.dp),
            contentAlignment = Alignment.Center,
        ) {
            CompositionLocalProvider(
                LocalBotBurstSink provides { key, controller ->
                    if (sideBurstControllers[key] !== controller) {
                        sideBurstControllers[key] = controller
                    }
                },
            ) {
                BotAvatarView(
                    avatar = BotAvatar.Preset(BotAvatarPreset.Owl, BotAvatarPalette.INDIGO),
                    name = BotAvatarPreset.Owl.displayLabel(),
                    size = 46.dp,
                    botId = "onboarding-left",
                    motionMode = BotAvatarMotionMode.HERO,
                    interactive = true,
                    modifier = Modifier
                        .offset(x = (-42).dp)
                        .alpha(0.92f),
                )
                BotAvatarView(
                    avatar = BotAvatar.Preset(BotAvatarPreset.Sentinel, BotAvatarPalette.AMBER),
                    name = BotAvatarPreset.Penguin.displayLabel(),
                    size = 46.dp,
                    botId = "onboarding-right",
                    motionMode = BotAvatarMotionMode.HERO,
                    interactive = true,
                    modifier = Modifier
                        .offset(x = 42.dp)
                        .alpha(0.92f),
                )
            }
            Box(
                modifier = Modifier
                    .zIndex(2f)
                    .background(colors.app, RoundedCornerShape(20.dp))
                    .padding(3.dp),
            ) {
                BotAvatarView(
                    avatar = BotAvatar.Preset(BotAvatarPreset.Architect, BotAvatarPalette.FOX),
                    name = BotAvatarPreset.Fox.displayLabel(),
                    size = 64.dp,
                    motionMode = BotAvatarMotionMode.HERO,
                    interactive = true,
                )
            }
            sideBurstControllers["onboarding-left"]?.let { ctrl ->
                Box(
                    modifier = Modifier
                        .zIndex(3f)
                        .offset(x = (-42).dp)
                        .size(46.dp),
                ) {
                    BotParticleBurstOverlay(controller = ctrl)
                }
            }
            sideBurstControllers["onboarding-right"]?.let { ctrl ->
                Box(
                    modifier = Modifier
                        .zIndex(3f)
                        .offset(x = 42.dp)
                        .size(46.dp),
                ) {
                    BotParticleBurstOverlay(controller = ctrl)
                }
            }
        }

        Text(
            text = YuyuStrings.t("Meet Kettu Bots"),
            style = YuyuType.pageTitle.copy(fontSize = 21.sp, fontWeight = FontWeight.Bold),
            color = colors.ink,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = YuyuStrings.t("Always-on coordinators that manage projects across your computers and reply in your connected channels."),
            style = YuyuType.facts,
            color = colors.ink2,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = 310.dp),
        )

        Spacer(Modifier.height(18.dp))

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = YuyuStrings.t("Start from a template"),
                style = YuyuType.section,
                color = colors.ink3,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = YuyuStrings.t("1-tap setup"),
                style = YuyuType.tag,
                color = colors.faint,
            )
        }

        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .alpha(if (canCreate) 1f else 0.6f),
            cornerRadius = 18.dp,
            padding = PaddingValues(0.dp),
        ) {
            templates.forEachIndexed { index, tpl ->
                if (index > 0) {
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = colors.lineSubtle,
                        modifier = Modifier.padding(start = 65.dp),
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onCreateWithTemplate(tpl) }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(11.dp),
                ) {
                    BotAvatarView(
                        avatar = tpl.avatar,
                        name = tpl.name,
                        size = 40.dp,
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = tpl.name,
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            BotMetricPill(
                                text = permissionCeilingLabel(tpl.scope.level),
                                bg = colors.subtle,
                                fg = colors.ink2,
                            )
                        }
                        Text(
                            text = tpl.description,
                            style = YuyuType.facts,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                }
            }
        }

        Spacer(Modifier.height(16.dp))

        BotPrimaryActionButton(
            text = YuyuStrings.t("Create custom Bot"),
            loading = false,
            enabled = canCreate,
            icon = YuyuIcon.Plus,
            onClick = onCreateBlank,
            modifier = Modifier.fillMaxWidth(),
        )

        if (!canCreate) {
            Spacer(Modifier.height(8.dp))
            Text(
                text = YuyuStrings.t("Connect a computer to create a Bot."),
                style = YuyuType.tag,
                color = colors.ink3,
                textAlign = TextAlign.Center,
            )
        }
    }
}
