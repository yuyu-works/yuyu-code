package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.system.copySensitiveText
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.model.BotChannelBinding
import com.anzhiyu.yuyucode.kit.model.BotChannelConnectionState
import com.anzhiyu.yuyucode.kit.model.BotChannelReplyModes
import com.anzhiyu.yuyucode.kit.model.BotChannelTestResult
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotView
import java.util.Locale

/**
 * Dynamic plugin-based Bot channels management sheet.
 * Renders every installed Bot channel plugin on the host without hardcoding any platform,
 * supporting host-level toggles, default Bot selection, per-Bot bindings, reply modes,
 * routing scopes, connection testing, and 6-digit `/pair` code generation.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotChannelsSheet(
    app: AppModel,
    host: HostModel,
    bot: BotView,
    onNavigate: (AppRoute) -> Unit,
    onDismiss: () -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    val liveBot = remember(hostState.bots, bot.id) {
        hostState.bots.firstOrNull { it.id == bot.id } ?: bot
    }
    val channels = hostState.botChannels
    val isOnline = host.isOnline
    val activeLocale = YuyuStrings.activeLocale().toLanguageTag()

    val testingKeys = remember { mutableStateMapOf<String, Boolean>() }
    val testResults = remember { mutableStateMapOf<String, BotChannelTestResult>() }
    val pairingKeys = remember { mutableStateMapOf<String, Boolean>() }
    val savingKeys = remember { mutableStateMapOf<String, Boolean>() }

    LaunchedEffect(host.id, isOnline) {
        if (isOnline) {
            host.refreshBotChannels()
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 640.dp)
                .padding(horizontal = 16.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Sheet header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                BotAvatarView(
                    avatar = liveBot.avatar,
                    name = liveBot.name,
                    size = 32.dp,
                    botId = liveBot.id,
                    host = host,
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("External channels"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = "${liveBot.name} · ${hostState.name}",
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, CircleShape)
                        .clickable(enabled = isOnline) {
                            scope.launch { host.refreshBotChannels() }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Refresh, size = 15.dp, tint = colors.ink)
                }
            }

            if (channels.isEmpty()) {
                BotChannelsEmptyCard(
                    isOnline = isOnline,
                    onOpenMarketplace = {
                        onDismiss()
                        onNavigate(AppRoute.Marketplace(host.id, MarketTabKind.Discover))
                    },
                )
                Spacer(Modifier.height(14.dp))
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(LazyListKeyUtils.deduplicateByKey(channels) { it.channelKey }, key = { "channel:${it.channelKey}" }) { channel ->
                        val binding = liveBot.channels?.get(channel.channelKey) ?: BotChannelBinding()
                        val defaultBotName = channel.config.defaultBotId?.let { defId ->
                            hostState.bots.firstOrNull { it.id == defId }?.name
                        }
                        BotPluginChannelCard(
                            channel = channel,
                            bot = liveBot,
                            binding = binding,
                            defaultBotName = defaultBotName,
                            locale = activeLocale,
                            clockOffsetMs = hostState.clockOffsetMs,
                            isOnline = isOnline,
                            saving = savingKeys[channel.channelKey] == true,
                            testing = testingKeys[channel.channelKey] == true,
                            pairing = pairingKeys[channel.channelKey] == true,
                            testResult = testResults[channel.channelKey],
                            onToggleHostEnabled = { enabled ->
                                scope.launch {
                                    savingKeys[channel.channelKey] = true
                                    host.configureBotChannel(
                                        channelKey = channel.channelKey,
                                        enabled = enabled,
                                    ).onFailure {
                                        app.showToast(it.message ?: YuyuStrings.t("Failed to update channel"))
                                    }
                                    savingKeys[channel.channelKey] = false
                                }
                            },
                            onSetAsDefault = { setDefault ->
                                scope.launch {
                                    savingKeys[channel.channelKey] = true
                                    host.configureBotChannel(
                                        channelKey = channel.channelKey,
                                        defaultBotId = if (setDefault) liveBot.id else null,
                                        clearDefaultBotId = !setDefault,
                                    ).onFailure {
                                        app.showToast(it.message ?: YuyuStrings.t("Failed to update channel"))
                                    }
                                    savingKeys[channel.channelKey] = false
                                }
                            },
                            onUpdateBinding = { nextBinding ->
                                scope.launch {
                                    savingKeys[channel.channelKey] = true
                                    host.bindBotChannel(
                                        botId = liveBot.id,
                                        channelKey = channel.channelKey,
                                        binding = nextBinding,
                                    ).onFailure {
                                        app.showToast(it.message ?: YuyuStrings.t("Failed to update channel"))
                                    }
                                    savingKeys[channel.channelKey] = false
                                }
                            },
                            onTest = {
                                scope.launch {
                                    testingKeys[channel.channelKey] = true
                                    host.testBotChannel(channel.channelKey)
                                        .onSuccess { res -> testResults[channel.channelKey] = res }
                                        .onFailure { err ->
                                            testResults[channel.channelKey] = BotChannelTestResult(
                                                ok = false,
                                                error = err.message ?: YuyuStrings.t("Connection test failed"),
                                            )
                                        }
                                    testingKeys[channel.channelKey] = false
                                }
                            },
                            onStartPairing = {
                                scope.launch {
                                    pairingKeys[channel.channelKey] = true
                                    host.startBotChannelPairing(channel.channelKey)
                                        .onFailure { err ->
                                            app.showToast(err.message ?: YuyuStrings.t("Failed to generate pairing code"))
                                        }
                                    pairingKeys[channel.channelKey] = false
                                }
                            },
                            onCopiedPairing = {
                                app.showToast(YuyuStrings.t("Copied"))
                            },
                        )
                    }

                    item(key = "channels_marketplace_footer") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.card)
                                .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
                                .clickable(enabled = isOnline) {
                                    onDismiss()
                                    onNavigate(AppRoute.Marketplace(host.id, MarketTabKind.Discover))
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Marketplace, size = 18.dp, tint = colors.control)
                            Text(
                                text = YuyuStrings.t("Browse more channel plugins in Marketplace"),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.control,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 15.dp, tint = colors.control)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BotChannelsEmptyCard(
    isOnline: Boolean,
    onOpenMarketplace: () -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(
        modifier = Modifier.fillMaxWidth(),
        cornerRadius = 16.dp,
        padding = PaddingValues(horizontal = 20.dp, vertical = 22.dp),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(46.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Marketplace, size = 22.dp, tint = colors.ink2)
            }
            Text(
                text = YuyuStrings.t("No channel plugins installed"),
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            Text(
                text = YuyuStrings.t("Install Bot channel plugins from Kettu Marketplace to connect external messaging platforms and bridges."),
                style = YuyuType.facts,
                color = colors.ink3,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(2.dp))
            YuyuButton(
                text = YuyuStrings.t("Open Marketplace"),
                icon = YuyuIcon.Marketplace,
                style = YuyuButtonStyle.Primary,
                enabled = isOnline,
                onClick = onOpenMarketplace,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BotPluginChannelCard(
    channel: BotChannelView,
    bot: BotView,
    binding: BotChannelBinding,
    defaultBotName: String?,
    locale: String,
    clockOffsetMs: Long,
    isOnline: Boolean,
    saving: Boolean,
    testing: Boolean,
    pairing: Boolean,
    testResult: BotChannelTestResult?,
    onToggleHostEnabled: (Boolean) -> Unit,
    onSetAsDefault: (Boolean) -> Unit,
    onUpdateBinding: (BotChannelBinding) -> Unit,
    onTest: () -> Unit,
    onStartPairing: () -> Unit,
    onCopiedPairing: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val title = remember(channel, locale) { channel.localizedTitle(locale) }
    val description = remember(channel, locale) { channel.localizedDescription(locale) }
    val isDefaultForBot = channel.config.defaultBotId == bot.id
    val replyModes = channel.capabilities.replyModes.orEmpty()
    val supportsScopes = channel.capabilities.scopes == true
    val supportsPairing = channel.capabilities.pairing == true

    var scopeDraft by remember(channel.channelKey, binding.scope) {
        mutableStateOf(binding.scope.orEmpty().joinToString("\n"))
    }
    val parsedScopes = remember(scopeDraft) {
        scopeDraft.split('\n', ',')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
    }
    val scopeDirty = parsedScopes != binding.scope.orEmpty()

    // Live countdown for an active 6-digit pairing code.
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val pairCodeEndsAt = channel.pairingCode?.let { it.expiresAt + clockOffsetMs }
    val activePairCode = channel.pairingCode?.takeIf { pairCodeEndsAt != null && pairCodeEndsAt > nowMs }
    LaunchedEffect(channel.pairingCode?.code, pairCodeEndsAt) {
        val endsAt = pairCodeEndsAt ?: return@LaunchedEffect
        while (System.currentTimeMillis() < endsAt) {
            nowMs = System.currentTimeMillis()
            delay(1000L)
        }
        nowMs = System.currentTimeMillis()
    }

    val stateLabel = when (channel.state) {
        BotChannelConnectionState.CONNECTED -> YuyuStrings.t("Connected")
        BotChannelConnectionState.CONNECTING -> YuyuStrings.t("Connecting…")
        BotChannelConnectionState.RECONNECTING -> YuyuStrings.t("Reconnecting…")
        BotChannelConnectionState.ERROR -> YuyuStrings.t("Error")
        BotChannelConnectionState.OFF -> YuyuStrings.t("Off")
    }

    YuyuCard(
        modifier = Modifier.fillMaxWidth(),
        cornerRadius = 16.dp,
        borderColor = if (channel.state == BotChannelConnectionState.ERROR) colors.danger else colors.line,
        padding = PaddingValues(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // Header: title, shortLabel badge, plugin subtitle, live status + host-level switch
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .kettuSwitchRow(
                        checked = channel.config.enabled,
                        enabled = isOnline && !saving,
                        onCheckedChange = onToggleHostEnabled,
                    ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = title,
                            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        BotChannelPill(
                            shortLabel = channel.displayShortLabel,
                            connectionState = channel.state,
                            showStateDot = true,
                        )
                    }
                    Text(
                        text = buildString {
                            append(stateLabel)
                            if (channel.pluginTitle.isNotBlank() && channel.pluginTitle != title) {
                                append(" · ")
                                append(channel.pluginTitle)
                            }
                        },
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                YuyuSwitch(
                    checked = channel.config.enabled,
                    enabled = isOnline && !saving,
                    onCheckedChange = onToggleHostEnabled,
                    decorative = true,
                )
            }

            if (!description.isNullOrBlank()) {
                Text(
                    text = description,
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            }

            // Missing required plugin settings warning
            if (channel.missingRequiredSettings.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.warningTint)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.AlertCircle, size = 15.dp, tint = colors.warning)
                    SelectionContainer(modifier = Modifier.weight(1f)) {
                        Text(
                            text = YuyuStrings.tf(
                                "Missing plugin settings: %@",
                                channel.missingRequiredSettings.joinToString(", "),
                            ),
                            style = YuyuType.tag,
                            color = colors.warning,
                        )
                    }
                }
            }

            // Live runtime error detail
            if (!channel.detail.isNullOrBlank()) {
                SelectionContainer {
                    Text(
                        text = channel.detail!!,
                        style = YuyuType.tag,
                        color = if (channel.state == BotChannelConnectionState.ERROR) colors.danger else colors.ink3,
                    )
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            // Default Bot indicator & quick toggle (host-level shared setting)
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Default Bot"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    Text(
                        text = when {
                            isDefaultForBot -> YuyuStrings.t("This Bot receives unaddressed messages")
                            !defaultBotName.isNullOrBlank() -> YuyuStrings.tf("Currently %@", defaultBotName)
                            else -> YuyuStrings.t("None (value)")
                        },
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    text = if (isDefaultForBot) YuyuStrings.t("Clear default") else YuyuStrings.t("Set as default"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = if (isDefaultForBot) colors.ink2 else colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.subtle)
                        .clickable(enabled = isOnline && !saving) { onSetAsDefault(!isDefaultForBot) }
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            // Per-Bot binding switch (`bots.channelBind`)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .kettuSwitchRow(
                        checked = binding.enabled,
                        enabled = isOnline && !saving,
                        onCheckedChange = { enabled ->
                            onUpdateBinding(binding.copy(enabled = enabled))
                        },
                    ),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Enable for this Bot"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    if (channel.howToAsk.isNotBlank() && bot.handle.isNotBlank()) {
                        Text(
                            text = channel.formatHowToAsk(bot.handle),
                            style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                YuyuSwitch(
                    checked = binding.enabled,
                    enabled = isOnline && !saving,
                    onCheckedChange = { enabled ->
                        onUpdateBinding(binding.copy(enabled = enabled))
                    },
                    decorative = true,
                )
            }

            // Optional replyMode picker when supported by the plugin
            if (replyModes.isNotEmpty() && binding.enabled) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = YuyuStrings.t("Reply mode"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        val activeMode = binding.replyMode ?: replyModes.first()
                        replyModes.forEach { mode ->
                            val selected = mode == activeMode
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (selected) colors.primaryBg else colors.subtle)
                                    .border(
                                        width = if (selected) 1.dp else 0.5.dp,
                                        color = if (selected) colors.control else colors.line,
                                        shape = RoundedCornerShape(999.dp),
                                    )
                                    .clickable(enabled = isOnline && !saving) {
                                        onUpdateBinding(binding.copy(replyMode = mode))
                                    }
                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                            ) {
                                Text(
                                    text = localizedReplyMode(mode),
                                    style = YuyuType.tag.copy(
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    ),
                                    color = if (selected) colors.primaryInk else colors.ink2,
                                )
                            }
                        }
                    }
                }
            }

            // Optional scopes editor when `capabilities.scopes == true`
            if (supportsScopes && binding.enabled) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = YuyuStrings.t("Routing scopes"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                    OutlinedTextField(
                        value = scopeDraft,
                        onValueChange = { scopeDraft = it },
                        placeholder = {
                            Text(
                                text = YuyuStrings.t("One scope per line (e.g. owner/repo)"),
                                style = YuyuType.facts,
                            )
                        },
                        textStyle = YuyuType.code.copy(color = colors.ink),
                        minLines = 1,
                        maxLines = 4,
                        enabled = isOnline && !saving,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (scopeDirty) {
                        YuyuButton(
                            text = YuyuStrings.t("Save scopes"),
                            style = YuyuButtonStyle.Primary,
                            compact = true,
                            enabled = isOnline && !saving,
                            onClick = {
                                onUpdateBinding(binding.copy(scope = parsedScopes))
                            },
                            modifier = Modifier.align(Alignment.End),
                        )
                    }
                }
            }

            // Active 6-digit pairing code banner
            if (activePairCode != null && pairCodeEndsAt != null) {
                val remainSec = ((pairCodeEndsAt - nowMs) / 1000L).coerceAtLeast(0L)
                val pairCommand = "/pair ${activePairCode.code}"
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.primaryBg)
                        .clickable {
                            copySensitiveText(context, "pairing-code", pairCommand)
                            onCopiedPairing()
                        }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = pairCommand,
                            style = YuyuType.rowTitle.copy(
                                fontFamily = YuyuMonoFont,
                                fontWeight = FontWeight.Bold,
                            ),
                            color = colors.primaryInk,
                        )
                        Text(
                            text = YuyuStrings.tf("Expires in %lld s · Tap to copy", remainSec),
                            style = YuyuType.tag,
                            color = colors.primaryInk.copy(alpha = 0.8f),
                        )
                    }
                    YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.primaryInk)
                }
            }

            // Connection test result feedback
            if (testResult != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (testResult.ok) colors.successTint else colors.dangerTint)
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    YuyuIconView(
                        icon = if (testResult.ok) YuyuIcon.CheckCircle else YuyuIcon.AlertCircle,
                        size = 14.dp,
                        tint = if (testResult.ok) colors.success else colors.danger,
                    )
                    SelectionContainer(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (testResult.ok) {
                                testResult.label?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Connection verified")
                            } else {
                                testResult.shownError?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Connection test failed")
                            },
                            style = YuyuType.tag,
                            color = if (testResult.ok) colors.success else colors.danger,
                        )
                    }
                }
            }

            // Action row: Test + optional /pair code generator
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Surface(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(10.dp))
                        .clickable(enabled = isOnline && !testing, onClick = onTest),
                    shape = RoundedCornerShape(10.dp),
                    color = colors.subtle,
                    border = BorderStroke(0.5.dp, colors.line),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                    ) {
                        if (testing) {
                            DotMatrix(size = 13.dp, color = colors.control, animated = true)
                        } else {
                            YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.ink)
                        }
                        Text(
                            text = YuyuStrings.t("Test"),
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                        )
                    }
                }
                if (supportsPairing) {
                    Surface(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable(enabled = isOnline && !pairing, onClick = onStartPairing),
                        shape = RoundedCornerShape(10.dp),
                        color = colors.primaryBg,
                        border = BorderStroke(0.5.dp, colors.control.copy(alpha = 0.4f)),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                        ) {
                            if (pairing) {
                                DotMatrix(size = 13.dp, color = colors.primaryInk, animated = true)
                            } else {
                                YuyuIconView(icon = YuyuIcon.Key, size = 14.dp, tint = colors.primaryInk)
                            }
                            Text(
                                text = YuyuStrings.t("Pair code"),
                                style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium),
                                color = colors.primaryInk,
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun localizedReplyMode(mode: String): String = when (mode) {
    BotChannelReplyModes.REVIEW_FIRST -> YuyuStrings.t("Review first")
    BotChannelReplyModes.AUTO -> YuyuStrings.t("Auto")
    BotChannelReplyModes.KETTU_ONLY -> YuyuStrings.t("Kettu only")
    BotChannelReplyModes.SUMMARY -> YuyuStrings.t("Summary")
    BotChannelReplyModes.FULL -> YuyuStrings.t("Full (content)")
    else -> mode
}
