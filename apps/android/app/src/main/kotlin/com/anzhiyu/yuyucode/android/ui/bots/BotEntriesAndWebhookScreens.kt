package com.anzhiyu.yuyucode.android.ui.bots
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.system.copySensitiveText
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.secretFieldKeyboardOptions
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.model.BotChannelBindingPatch
import com.anzhiyu.yuyucode.kit.model.BotChannelGroupState
import com.anzhiyu.yuyucode.kit.model.BotChannelMode
import com.anzhiyu.yuyucode.kit.model.BotChannelProject
import com.anzhiyu.yuyucode.kit.model.BotChannelReplyModes
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotPairingCode
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS
import com.anzhiyu.yuyucode.kit.model.BotWebhookAnswerStatus
import com.anzhiyu.yuyucode.kit.model.BotWebhookAuthMode
import com.anzhiyu.yuyucode.kit.model.BotWebhookInput
import com.anzhiyu.yuyucode.kit.model.BotWebhookSecretResult
import com.anzhiyu.yuyucode.kit.model.PluginSetting
import com.anzhiyu.yuyucode.kit.model.PluginText
import com.anzhiyu.yuyucode.kit.model.cleanBotWebhookAuthHeader
import com.anzhiyu.yuyucode.kit.model.isValidBotWebhookAuthHeaderInput
import java.util.Locale

// ============================================================================
// 1. BotChannelEntryScreen (1:1 & shared channel credentials, /pair, owners, groups, safety)
// ============================================================================

internal fun channelSelectableGrantLevels(currentLevel: BotGrantLevel): List<BotGrantLevel> =
    if (currentLevel == BotGrantLevel.FULL) {
        BotGrantLevel.upTo(BotGrantLevel.FULL)
    } else {
        BotGrantLevel.upTo(BotGrantLevel.COMMANDS)
    }

@Composable
fun BotChannelEntryScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    channelKey: String,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val pairContext = LocalContext.current

    val hostState by host.state.collectAsState()
    val isOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val bot = hostState.bot(botId)
    val channel = remember(hostState.botChannels, channelKey) {
        hostState.botChannels.firstOrNull { it.channelKey == channelKey }
    }

    LaunchedEffect(host.id, botId, channelKey, isOnline) {
        if (isOnline) {
            host.refreshBotChannels()
            host.refreshBot(botId)
        }
    }

    var connectSheetOpen by remember { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }
    var testNotice by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var pairingCode by remember { mutableStateOf<BotPairingCode?>(null) }
    var pairingBusy by remember { mutableStateOf(false) }
    var confirmDisconnect by remember { mutableStateOf(false) }
    var replyMenuOpen by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = channel?.localizedTitle(locale) ?: YuyuStrings.t("Channel"),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (bot != null) {
                        Text(text = bot.name, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        if (bot == null || channel == null) {
            BotDetailEmptyStage(
                icon = YuyuIcon.Plug,
                title = YuyuStrings.t("Channel unavailable"),
            )
            return
        }

        val isOneToOne = channel.effectiveMode == BotChannelMode.CONNECTIONS
        val conn = channel.connection(bot.id)
        val binding = bot.binding(channel.channelKey)
        val effectiveCode = pairingCode ?: conn?.pairingCode ?: channel.pairingCode
        val currentLevel = binding?.maxLevel ?: BotGrantLevel.READ
        val maxLevels = remember(currentLevel) { channelSelectableGrantLevels(currentLevel) }

        fun updateBinding(patch: BotChannelBindingPatch) {
            if (!isOnline) return
            scope.launch {
                host.bindBotChannel(bot.id, channel.channelKey, patch)
                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Save failed")) }
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Conflict warning banner
            if (conn?.conflict == true) {
                item(key = "ch_conflict") {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.dangerTint,
                        border = BorderStroke(0.5.dp, colors.dangerBorder),
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.dangerStrong)
                            Text(
                                text = YuyuStrings.t("Another Bot is already connected with these credentials. Update credentials to resolve the conflict."),
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                        }
                    }
                }
            }

            // 1:1 Connection status & credentials
            if (isOneToOne) {
                item(key = "ch_conn") {
                    val noun = channel.connection?.shownNoun(locale) ?: channel.localizedTitle(locale)
                    BotFormSectionCard(
                        title = YuyuStrings.t("Connection"),
                        footer = channel.connection?.shownHelp(locale),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                BotPluginIconTile(label = channel.displayShortLabel, size = 36.dp)
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = conn?.identity?.label ?: noun,
                                        style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = conn?.detail?.takeIf { it.isNotBlank() }
                                            ?: if (conn?.active == true) YuyuStrings.t("Connected") else YuyuStrings.t("Not connected"),
                                        style = YuyuType.tag,
                                        color = if (conn?.active == true) colors.success else colors.ink3,
                                    )
                                }
                            }

                            testNotice?.let { (ok, msg) ->
                                Text(
                                    text = msg,
                                    style = YuyuType.tag,
                                    color = if (ok) colors.success else colors.dangerStrong,
                                )
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = if (conn?.active == true) YuyuStrings.t("Update credentials") else YuyuStrings.t("Connect"),
                                    icon = YuyuIcon.Key,
                                    style = YuyuButtonStyle.Primary,
                                    compact = true,
                                    enabled = isOnline,
                                    modifier = Modifier.weight(1f),
                                    onClick = { connectSheetOpen = true },
                                )
                                if (conn?.active == true) {
                                    YuyuButton(
                                        text = if (testing) YuyuStrings.t("Testing connection…") else YuyuStrings.t("Test"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = isOnline && !testing,
                                        onClick = {
                                            testing = true
                                            testNotice = null
                                            scope.launch {
                                                host.testBotChannel(channel.channelKey, bot.id)
                                                    .onSuccess { res ->
                                                        testing = false
                                                        testNotice = if (res.ok) {
                                                            true to (res.label?.let { YuyuStrings.tf("Connected as %@", it) } ?: YuyuStrings.t("Connection verified"))
                                                        } else {
                                                            false to (res.error ?: YuyuStrings.t("Connection test failed"))
                                                        }
                                                    }
                                                    .onFailure { err ->
                                                        testing = false
                                                        testNotice = false to (err.message ?: YuyuStrings.t("Test failed"))
                                                    }
                                            }
                                        },
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Disconnect"),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        enabled = isOnline,
                                        onClick = { confirmDisconnect = true },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Owner pairing (/pair <code>) & paired owners list
            if (!isOneToOne || conn?.active == true) {
                item(key = "ch_owners") {
                    val owners = conn?.owners.orEmpty()
                    BotFormSectionCard(
                        title = YuyuStrings.t("Owner pairing"),
                        footer = YuyuStrings.t("Send the 6-digit code in a direct message to pair your account as owner."),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            if (effectiveCode != null) {
                                val cmd = "/pair ${effectiveCode.code}"
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = colors.subtle,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(12.dp))
                                        .clickable {
                                            copySensitiveText(pairContext, "pairing-code", cmd)
                                            app.showToast(YuyuStrings.t("Copied"))
                                        },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = cmd,
                                            style = YuyuType.navTitle.copy(fontFamily = YuyuMonoFont, fontSize = 18.sp),
                                            color = colors.ink,
                                            modifier = Modifier.weight(1f),
                                        )
                                        YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.control)
                                    }
                                }
                            }

                            YuyuButton(
                                text = if (pairingBusy) YuyuStrings.t("Generating…") else YuyuStrings.t("Generate /pair code"),
                                icon = YuyuIcon.UserCheck,
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                enabled = isOnline && !pairingBusy,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    pairingBusy = true
                                    scope.launch {
                                        host.startBotChannelPairing(
                                            channelKey = channel.channelKey,
                                            botId = if (isOneToOne) bot.id else null,
                                        ).onSuccess { code ->
                                            pairingCode = code
                                            pairingBusy = false
                                        }.onFailure { err ->
                                            pairingBusy = false
                                            app.showToast(err.message ?: YuyuStrings.t("Action failed"))
                                        }
                                    }
                                },
                            )

                            owners.forEach { owner ->
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = owner.label, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                                        Text(text = owner.id, style = YuyuType.tag.copy(fontFamily = YuyuMonoFont), color = colors.ink3)
                                    }
                                    if (isOnline && isOneToOne) {
                                        Text(
                                            text = YuyuStrings.t("Unbind"),
                                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.dangerStrong,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(6.dp))
                                                .clickable {
                                                    scope.launch {
                                                        host.unbindBotChannelOwner(bot.id, channel.channelKey, owner.id)
                                                            .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
                                                    }
                                                }
                                                .padding(horizontal = 6.dp, vertical = 3.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Group admission list (approve / decline / remove)
            val groups = conn?.groups.orEmpty()
            if (groups.isNotEmpty()) {
                item(key = "ch_groups") {
                    BotFormSectionCard(title = YuyuStrings.tf("Groups (%lld)", groups.size.toLong())) {
                        groups.forEachIndexed { idx, grp ->
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Users, size = 16.dp, tint = colors.ink2)
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = grp.title.ifBlank { grp.chatId },
                                            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                                            color = colors.ink,
                                        )
                                        grp.ask?.let { ask ->
                                            Text(
                                                text = "${ask.senderLabel}: ${ask.text}",
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                    BotMiniTag(
                                        text = when (grp.state) {
                                            BotChannelGroupState.JOINED -> YuyuStrings.t("Joined")
                                            BotChannelGroupState.ASKING -> YuyuStrings.t("Asking")
                                            BotChannelGroupState.DECLINED -> YuyuStrings.t("Declined")
                                        },
                                        fg = when (grp.state) {
                                            BotChannelGroupState.JOINED -> colors.success
                                            BotChannelGroupState.ASKING -> colors.att
                                            BotChannelGroupState.DECLINED -> colors.ink3
                                        },
                                        bg = when (grp.state) {
                                            BotChannelGroupState.JOINED -> colors.successTint
                                            BotChannelGroupState.ASKING -> colors.attTint
                                            BotChannelGroupState.DECLINED -> colors.subtle
                                        },
                                    )
                                }
                                if (isOnline) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        if (grp.state == BotChannelGroupState.ASKING) {
                                            YuyuButton(
                                                text = YuyuStrings.t("Approve"),
                                                style = YuyuButtonStyle.Primary,
                                                compact = true,
                                                onClick = {
                                                    scope.launch {
                                                        host.answerBotChannelGroup(bot.id, channel.channelKey, grp.chatId, join = true)
                                                    }
                                                },
                                            )
                                            YuyuButton(
                                                text = YuyuStrings.t("Decline"),
                                                style = YuyuButtonStyle.Ghost,
                                                compact = true,
                                                onClick = {
                                                    scope.launch {
                                                        host.answerBotChannelGroup(bot.id, channel.channelKey, grp.chatId, join = false)
                                                    }
                                                },
                                            )
                                        } else {
                                            YuyuButton(
                                                text = YuyuStrings.t("Remove"),
                                                style = YuyuButtonStyle.Danger,
                                                compact = true,
                                                onClick = {
                                                    scope.launch {
                                                        host.removeBotChannelGroup(bot.id, channel.channelKey, grp.chatId)
                                                    }
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                            if (idx < groups.lastIndex) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            }
                        }
                    }
                }
            }

            // Behavior & safety
            item(key = "ch_behavior") {
                BotFormSectionCard(
                    title = YuyuStrings.t("Behavior & safety"),
                    footer = YuyuStrings.t("External channels are capped at Commands and never grant Full access."),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .kettuSwitchRow(
                                checked = binding?.enabled == true,
                                enabled = isOnline,
                                onCheckedChange = { updateBinding(BotChannelBindingPatch(enabled = it)) },
                            )
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = YuyuStrings.t("Enabled for this Bot"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        YuyuSwitch(
                            checked = binding?.enabled == true,
                            enabled = isOnline,
                            onCheckedChange = { updateBinding(BotChannelBindingPatch(enabled = it)) },
                            decorative = true,
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                    // Group reply mode
                    val replyMode = binding?.replyMode ?: channel.defaultReplyMode
                    Box {
                        val replyLabel = when (replyMode) {
                            BotChannelReplyModes.REVIEW_FIRST -> YuyuStrings.t("Review before sending")
                            BotChannelReplyModes.AUTO -> YuyuStrings.t("Reply automatically")
                            BotChannelReplyModes.KETTU_ONLY -> YuyuStrings.t("Keep in Kettu only")
                            else -> replyMode
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = isOnline) { replyMenuOpen = true }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(text = YuyuStrings.t("Group replies"), style = YuyuType.facts, color = colors.ink3)
                            Spacer(Modifier.weight(1f))
                            Text(text = replyLabel, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                            YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                        }
                        DropdownMenu(
                            expanded = replyMenuOpen,
                            onDismissRequest = { replyMenuOpen = false },
                            containerColor = colors.raised,
                        ) {
                            listOf(
                                BotChannelReplyModes.REVIEW_FIRST to YuyuStrings.t("Review before sending"),
                                BotChannelReplyModes.AUTO to YuyuStrings.t("Reply automatically"),
                                BotChannelReplyModes.KETTU_ONLY to YuyuStrings.t("Keep in Kettu only"),
                            ).forEach { (key, label) ->
                                DropdownMenuItem(
                                    text = { Text(label, style = YuyuType.facts, color = colors.ink) },
                                    trailingIcon = if (key == replyMode) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        replyMenuOpen = false
                                        updateBinding(BotChannelBindingPatch(replyMode = key))
                                    },
                                )
                            }
                        }
                    }
                    if (replyMode == BotChannelReplyModes.REVIEW_FIRST && binding?.choosesWhoAsks == true) {
                        Text(
                            text = YuyuStrings.t(
                                "You, and people you set to “Act without asking” on the computer, are answered right away.",
                            ),
                            style = YuyuType.tag.copy(lineHeight = 16.sp),
                            color = colors.ink3,
                            modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 11.dp),
                        )
                    }

                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(text = YuyuStrings.t("Maximum permission level"), style = YuyuType.facts, color = colors.ink3)
                        YuyuSegmentedControl(
                            options = maxLevels.map { it to BotV2Labels.grantLevelLabel(it) },
                            selected = currentLevel,
                            onSelect = { lvl ->
                                if (isOnline && lvl != BotGrantLevel.FULL) {
                                    updateBinding(BotChannelBindingPatch(maxLevel = lvl))
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }

        if (connectSheetOpen) {
            BotChannelConnectSheet(
                host = host,
                bot = bot,
                channel = channel,
                locale = locale,
                onConnected = {
                    connectSheetOpen = false
                    app.showToast(YuyuStrings.t("Channel connected"))
                },
                onDismiss = { connectSheetOpen = false },
            )
        }

        if (confirmDisconnect) {
            AlertDialog(
                onDismissRequest = { confirmDisconnect = false },
                containerColor = colors.card,
                title = { Text(YuyuStrings.t("Disconnect channel?"), style = YuyuType.navTitle, color = colors.ink) },
                text = {
                    Text(
                        text = YuyuStrings.t("Removes stored credentials and stops receiving messages from this channel."),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                },
                dismissButton = {
                    TextButton(onClick = { confirmDisconnect = false }) {
                        Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            confirmDisconnect = false
                            scope.launch {
                                host.disconnectBotChannel(bot.id, channel.channelKey)
                                    .onSuccess { app.showToast(YuyuStrings.t("Disconnected")) }
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Disconnect"), color = colors.dangerStrong)
                    }
                },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotChannelConnectSheet(
    host: HostModel,
    bot: BotView,
    channel: BotChannelView,
    locale: String,
    onConnected: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val fields = channel.connection?.fields.orEmpty()
    val values = remember(channel.channelKey, bot.id) {
        mutableStateMapOf<String, String>().apply {
            channel.connection?.let { putAll(it.startingValues(channel.connection(bot.id))) }
        }
    }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.tf("Connect %@", channel.localizedTitle(locale)),
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(enabled = !saving, onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            fields.forEach { field ->
                val label = field.titles?.takeIf { it.isNotEmpty() }?.let { PluginText.pick(it, field.title, locale) }
                    ?: field.title
                val desc = field.descriptions?.takeIf { it.isNotEmpty() }?.let { PluginText.pick(it, field.description.orEmpty(), locale) }
                    ?: field.description
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = if (field.required == true) "$label *" else label,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                    if (field.isSelect) {
                        ConnectionChoiceField(
                            field = field,
                            value = values[field.key].orEmpty(),
                            locale = locale,
                            onPick = { values[field.key] = it },
                        )
                    } else {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.card)
                                .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            BasicTextField(
                                value = values[field.key].orEmpty(),
                                onValueChange = { values[field.key] = it },
                                singleLine = true,
                                visualTransformation = if (field.isSecret) PasswordVisualTransformation() else VisualTransformation.None,
                                keyboardOptions = secretFieldKeyboardOptions(field.isSecret),
                                textStyle = YuyuType.code.copy(fontSize = 13.sp, color = colors.ink),
                                cursorBrush = SolidColor(colors.control),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                    if (!desc.isNullOrBlank()) {
                        Text(text = desc, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.facts, color = colors.dangerStrong)
            }

            YuyuButton(
                text = if (saving) YuyuStrings.t("Connecting…") else YuyuStrings.t("Save & connect"),
                style = YuyuButtonStyle.Primary,
                enabled = !saving,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    saving = true
                    error = null
                    scope.launch {
                        val cleaned = values.filterValues { it.isNotBlank() }
                        host.connectBotChannel(bot.id, channel.channelKey, cleaned)
                            .onSuccess {
                                saving = false
                                onConnected()
                            }
                            .onFailure { err ->
                                saving = false
                                error = err.message ?: YuyuStrings.t("Connection failed")
                            }
                    }
                },
            )
        }
    }
}

/** A field whose plugin lists its values, such as the region a service runs in. */
@Composable
private fun ConnectionChoiceField(
    field: PluginSetting,
    value: String,
    locale: String,
    onPick: (String) -> Unit,
) {
    val colors = Palette.colors
    val options = field.options.orEmpty()
    val chosen = options.firstOrNull { it.value == value }
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(colors.card)
                .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                .clickable(role = Role.DropdownList) { open = true }
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = chosen?.shownTitle(locale) ?: YuyuStrings.t("Choose"),
                style = YuyuType.body.copy(fontSize = 13.sp),
                color = if (chosen == null) colors.ink3 else colors.ink,
                modifier = Modifier.weight(1f),
            )
            YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
        }
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            containerColor = colors.raised,
        ) {
            options.forEach { option ->
                DropdownMenuItem(
                    text = { Text(text = option.shownTitle(locale), style = YuyuType.body, color = colors.ink) },
                    trailingIcon = if (option.value == value) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                    } else {
                        null
                    },
                    onClick = {
                        open = false
                        onPick(option.value)
                    },
                )
            }
        }
    }
}

// ============================================================================
// 2. BotWebhookDetailScreen + BotNewWebhookSheet + BotWebhookSecretSheet
// ============================================================================

@Composable
fun BotWebhookDetailScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    webhookId: String,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val hostState by host.state.collectAsState()
    val isOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val bot = hostState.bot(botId)
    val webhook = remember(bot?.webhooks, webhookId) {
        bot?.webhooks?.firstOrNull { it.id == webhookId }
    }

    var name by remember(webhook?.id, webhook?.name) { mutableStateOf(webhook?.name.orEmpty()) }
    var instruction by remember(webhook?.id, webhook?.instruction) { mutableStateOf(webhook?.instruction.orEmpty()) }
    var callbackUrl by remember(webhook?.id, webhook?.callbackUrl) { mutableStateOf(webhook?.callbackUrl.orEmpty()) }
    var maxLevel by remember(webhook?.id, webhook?.maxLevel) { mutableStateOf(webhook?.maxLevel ?: BotGrantLevel.READ) }
    var authMode by remember(webhook?.id, webhook?.authMode) {
        mutableStateOf(webhook?.authMode ?: BotWebhookAuthMode.SIGNATURE)
    }
    var authHeader by remember(webhook?.id, webhook?.authHeader) {
        mutableStateOf(webhook?.authHeader.orEmpty())
    }
    var secretSheet by remember { mutableStateOf<BotWebhookSecretResult?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = webhook?.name?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Webhook"),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (bot != null) {
                        Text(text = bot.name, style = YuyuType.tag, color = colors.ink3)
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        if (bot == null || webhook == null) {
            BotDetailEmptyStage(icon = YuyuIcon.Bolt, title = YuyuStrings.t("Webhook not found"))
            return
        }

        val endpointUrl = bot.webhookBaseUrl?.let { base -> "${base.trimEnd('/')}/${webhook.id}" }
        val deliveries = remember(bot.webhookDeliveries, webhook.id) {
            bot.webhookDeliveries.orEmpty().filter { it.webhookId == webhook.id }
        }
        val authHeaderValid = authMode != BotWebhookAuthMode.TOKEN || isValidBotWebhookAuthHeaderInput(authHeader)
        val normalizedHeaderForCompare = if (authMode == BotWebhookAuthMode.TOKEN) {
            cleanBotWebhookAuthHeader(authHeader) ?: authHeader.trim().lowercase(Locale.ROOT)
        } else {
            ""
        }
        val dirty = name.trim() != webhook.name ||
            instruction != webhook.instruction ||
            callbackUrl.trim() != webhook.callbackUrl.orEmpty() ||
            maxLevel != webhook.maxLevel ||
            authMode != webhook.authMode ||
            (authMode == BotWebhookAuthMode.TOKEN && normalizedHeaderForCompare != webhook.authHeader.orEmpty())

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item(key = "wh_toggle") {
                BotFormSectionCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .kettuSwitchRow(
                                checked = webhook.enabled,
                                enabled = isOnline,
                                onCheckedChange = { on ->
                                    scope.launch {
                                        host.updateBotWebhook(bot.id, webhook.id, BotWebhookInput(enabled = on))
                                            .onFailure { app.showToast(it.message ?: YuyuStrings.t("Save failed")) }
                                    }
                                },
                            )
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Enabled"),
                            style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        BotWebhookAuthModePill(webhook.authMode)
                        YuyuSwitch(
                            checked = webhook.enabled,
                            enabled = isOnline,
                            onCheckedChange = { on ->
                                scope.launch {
                                    host.updateBotWebhook(bot.id, webhook.id, BotWebhookInput(enabled = on))
                                        .onFailure { app.showToast(it.message ?: YuyuStrings.t("Save failed")) }
                                }
                            },
                            decorative = true,
                        )
                    }
                    if (webhook.authMode == BotWebhookAuthMode.TOKEN && !webhook.authHeader.isNullOrBlank()) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = YuyuStrings.t("Custom auth header"),
                                style = YuyuType.tag,
                                color = colors.ink3,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                text = webhook.authHeader!!,
                                style = YuyuType.code.copy(fontSize = 12.sp),
                                color = colors.ink,
                            )
                        }
                    }
                    if (!endpointUrl.isNullOrBlank()) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    clipboard.setText(AnnotatedString(endpointUrl))
                                    app.showToast(YuyuStrings.t("Copied"))
                                }
                                .padding(horizontal = 14.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(text = YuyuStrings.t("Endpoint URL"), style = YuyuType.tag, color = colors.ink3)
                                Text(
                                    text = endpointUrl,
                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                    color = colors.ink,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            YuyuIconView(icon = YuyuIcon.Copy, size = 15.dp, tint = colors.control)
                        }
                    }
                }
            }

            item(key = "wh_config") {
                BotFormSectionCard(title = YuyuStrings.t("Configuration")) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        BotInlineField(
                            value = name,
                            onValueChange = { name = it.take(80) },
                            placeholder = YuyuStrings.t("Webhook name"),
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.subtle)
                                .padding(horizontal = 11.dp, vertical = 9.dp),
                        ) {
                            if (instruction.isEmpty()) {
                                Text(
                                    text = YuyuStrings.t("Instruction when triggered…"),
                                    style = YuyuType.facts,
                                    color = colors.faint,
                                )
                            }
                            BasicTextField(
                                value = instruction,
                                onValueChange = { instruction = it },
                                minLines = 3,
                                maxLines = 10,
                                textStyle = YuyuType.facts.copy(color = colors.ink),
                                cursorBrush = SolidColor(colors.control),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        BotInlineField(
                            value = callbackUrl,
                            onValueChange = { callbackUrl = it },
                            placeholder = YuyuStrings.t("Callback URL (optional)"),
                            mono = true,
                        )
                        BotWebhookAuthSection(
                            authMode = authMode,
                            onAuthModeChange = { authMode = it },
                            authHeader = authHeader,
                            onAuthHeaderChange = { authHeader = it.take(BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS) },
                        )
                        Text(text = YuyuStrings.t("Maximum permission level"), style = YuyuType.tag, color = colors.ink3)
                        YuyuSegmentedControl(
                            options = channelSelectableGrantLevels(maxLevel).map { it to BotV2Labels.grantLevelLabel(it) },
                            selected = maxLevel,
                            onSelect = { lvl -> if (lvl != BotGrantLevel.FULL) maxLevel = lvl },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        if (dirty && isOnline) {
                            YuyuButton(
                                text = YuyuStrings.t("Save changes"),
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                enabled = name.trim().isNotEmpty() && authHeaderValid,
                                modifier = Modifier.fillMaxWidth(),
                                onClick = {
                                    scope.launch {
                                        val cleanCb = callbackUrl.trim()
                                        val cleanedHeader = if (authMode == BotWebhookAuthMode.TOKEN) {
                                            cleanBotWebhookAuthHeader(authHeader)
                                        } else {
                                            null
                                        }
                                        val shouldClearHeader = when {
                                            authMode != BotWebhookAuthMode.TOKEN -> webhook.authHeader != null
                                            else -> cleanedHeader == null && webhook.authHeader != null
                                        }
                                        host.updateBotWebhook(
                                            botId = bot.id,
                                            webhookId = webhook.id,
                                            changes = BotWebhookInput(
                                                name = name.trim(),
                                                instruction = instruction,
                                                maxLevel = maxLevel,
                                                callbackUrl = cleanCb.takeIf { it.isNotEmpty() },
                                                clearCallbackUrl = cleanCb.isEmpty(),
                                                authMode = authMode,
                                                authHeader = cleanedHeader,
                                                clearAuthHeader = shouldClearHeader,
                                            ),
                                        ).onSuccess {
                                            app.showToast(YuyuStrings.t("Saved"))
                                        }.onFailure { err ->
                                            app.showToast(err.message ?: YuyuStrings.t("Save failed"))
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
            }

            // Recent deliveries
            if (deliveries.isNotEmpty()) {
                item(key = "wh_deliveries") {
                    BotFormSectionCard(title = YuyuStrings.t("Recent deliveries")) {
                        deliveries.take(15).forEachIndexed { idx, d ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = BotV2Labels.formatDateTime(d.at),
                                        style = YuyuType.facts,
                                        color = colors.ink,
                                    )
                                    val detail = listOfNotNull(
                                        d.outcome?.rawValue,
                                        d.cause?.rawValue,
                                        d.reason?.takeIf { it.isNotBlank() },
                                    ).joinToString(" · ")
                                    if (detail.isNotBlank()) {
                                        Text(text = detail, style = YuyuType.tag, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                                BotMiniTag(
                                    text = when (d.status) {
                                        BotWebhookAnswerStatus.ACCEPTED -> YuyuStrings.t("Accepted")
                                        BotWebhookAnswerStatus.INVALID_SIGNATURE -> YuyuStrings.t("Bad signature")
                                        BotWebhookAnswerStatus.RATE_LIMITED -> YuyuStrings.t("Rate limited")
                                        BotWebhookAnswerStatus.REJECTED -> YuyuStrings.t("Rejected")
                                    },
                                    fg = if (d.status == BotWebhookAnswerStatus.ACCEPTED) colors.success else colors.dangerStrong,
                                    bg = if (d.status == BotWebhookAnswerStatus.ACCEPTED) colors.successTint else colors.dangerTint,
                                )
                            }
                            if (idx < minOf(deliveries.lastIndex, 14)) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            }
                        }
                    }
                }
            }

            // Rotate secret & Delete
            item(key = "wh_actions") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (webhook.authMode == BotWebhookAuthMode.NONE) {
                        Text(
                            text = YuyuStrings.t("No-auth mode does not require a secret for incoming calls; the secret is only used to sign callback responses."),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 4.dp),
                        )
                    }
                    val rotateLabel = when (webhook.authMode) {
                        BotWebhookAuthMode.SIGNATURE -> YuyuStrings.t("Rotate signing secret")
                        BotWebhookAuthMode.TOKEN -> YuyuStrings.t("Rotate webhook token")
                        BotWebhookAuthMode.NONE -> YuyuStrings.t("Rotate callback secret")
                    }
                    YuyuButton(
                        text = rotateLabel,
                        icon = YuyuIcon.Rotate,
                        style = if (webhook.authMode == BotWebhookAuthMode.NONE) YuyuButtonStyle.Ghost else YuyuButtonStyle.Subtle,
                        enabled = isOnline,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            scope.launch {
                                host.rotateBotWebhook(bot.id, webhook.id)
                                    .onSuccess { secretSheet = it }
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Rotate failed")) }
                            }
                        },
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Delete webhook"),
                        icon = YuyuIcon.Trash,
                        style = YuyuButtonStyle.Danger,
                        enabled = isOnline,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { confirmDelete = true },
                    )
                }
            }
        }

        secretSheet?.let { secret ->
            BotWebhookSecretSheet(
                result = secret,
                authMode = webhook.authMode,
                authHeader = webhook.authHeader,
                onCopied = { app.showToast(YuyuStrings.t("Copied")) },
                onDismiss = { secretSheet = null },
            )
        }

        if (confirmDelete) {
            AlertDialog(
                onDismissRequest = { confirmDelete = false },
                containerColor = colors.card,
                title = { Text(YuyuStrings.t("Delete webhook?"), style = YuyuType.navTitle, color = colors.ink) },
                text = {
                    Text(
                        text = YuyuStrings.t("Incoming requests to this endpoint will stop immediately."),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                },
                dismissButton = {
                    TextButton(onClick = { confirmDelete = false }) {
                        Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            confirmDelete = false
                            scope.launch {
                                host.removeBotWebhook(bot.id, webhook.id)
                                    .onSuccess {
                                        app.showToast(YuyuStrings.t("Webhook deleted"))
                                        onBack()
                                    }
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Delete failed")) }
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                    }
                },
            )
        }
    }
}

@Composable
private fun BotWebhookAuthSection(
    authMode: BotWebhookAuthMode,
    onAuthModeChange: (BotWebhookAuthMode) -> Unit,
    authHeader: String,
    onAuthHeaderChange: (String) -> Unit,
) {
    val colors = Palette.colors
    val headerValid = authMode != BotWebhookAuthMode.TOKEN || isValidBotWebhookAuthHeaderInput(authHeader)

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(text = YuyuStrings.t("Authentication"), style = YuyuType.tag, color = colors.ink3)
        YuyuSegmentedControl(
            options = BotWebhookAuthMode.entries.map { it to BotV2Labels.webhookAuthModeShortLabel(it) },
            selected = authMode,
            onSelect = onAuthModeChange,
            modifier = Modifier.fillMaxWidth(),
        )
        Text(
            text = BotV2Labels.webhookAuthModeDescription(authMode),
            style = YuyuType.tag.copy(lineHeight = 16.sp),
            color = colors.ink3,
        )
        if (authMode == BotWebhookAuthMode.TOKEN) {
            BotInlineField(
                value = authHeader,
                onValueChange = onAuthHeaderChange,
                placeholder = YuyuStrings.t("Custom header (optional, e.g. X-Codeup-Token)"),
                mono = true,
            )
            if (!headerValid) {
                Text(
                    text = YuyuStrings.t("Header name may only contain letters, digits, and hyphens (max 64 characters)."),
                    style = YuyuType.tag,
                    color = colors.dangerStrong,
                )
            } else {
                Text(
                    text = YuyuStrings.t("Leave empty to accept built-in token headers, Authorization: Bearer, or ?token= / ?secret=."),
                    style = YuyuType.tag.copy(lineHeight = 15.5.sp),
                    color = colors.faint,
                )
            }
        } else if (authMode == BotWebhookAuthMode.NONE) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = colors.warningTint,
                border = BorderStroke(0.5.dp, colors.warning.copy(alpha = 0.3f)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    YuyuIconView(icon = YuyuIcon.Alert, size = 15.dp, tint = colors.warning)
                    Text(
                        text = YuyuStrings.t("Anyone with this URL can trigger this Bot without a secret. Keep the maximum permission level as low as possible."),
                        style = YuyuType.tag.copy(lineHeight = 16.sp),
                        color = colors.ink,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotNewWebhookSheet(
    host: HostModel,
    bot: BotView,
    onCreated: (BotWebhookSecretResult) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var instruction by remember { mutableStateOf("") }
    var maxLevel by remember { mutableStateOf(BotGrantLevel.READ) }
    var callbackUrl by remember { mutableStateOf("") }
    var authMode by remember { mutableStateOf(BotWebhookAuthMode.SIGNATURE) }
    var authHeader by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val authHeaderValid = authMode != BotWebhookAuthMode.TOKEN || isValidBotWebhookAuthHeaderInput(authHeader)

    ModalBottomSheet(
        onDismissRequest = { if (!busy) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("New webhook"),
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(enabled = !busy, onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            BotInlineField(
                value = name,
                onValueChange = { name = it.take(80) },
                placeholder = YuyuStrings.t("Webhook name (e.g. GitHub CI)"),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.card)
                    .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                    .padding(horizontal = 11.dp, vertical = 9.dp),
            ) {
                if (instruction.isEmpty()) {
                    Text(
                        text = YuyuStrings.t("What should the Bot do when this webhook fires?"),
                        style = YuyuType.facts,
                        color = colors.faint,
                    )
                }
                BasicTextField(
                    value = instruction,
                    onValueChange = { instruction = it },
                    minLines = 3,
                    maxLines = 8,
                    textStyle = YuyuType.facts.copy(color = colors.ink),
                    cursorBrush = SolidColor(colors.control),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            BotInlineField(
                value = callbackUrl,
                onValueChange = { callbackUrl = it },
                placeholder = YuyuStrings.t("Callback URL (optional)"),
                mono = true,
            )
            BotWebhookAuthSection(
                authMode = authMode,
                onAuthModeChange = { authMode = it },
                authHeader = authHeader,
                onAuthHeaderChange = { authHeader = it.take(BOT_WEBHOOK_AUTH_HEADER_MAX_CHARS) },
            )
            Text(text = YuyuStrings.t("Maximum permission level"), style = YuyuType.tag, color = colors.ink3)
            YuyuSegmentedControl(
                options = channelSelectableGrantLevels(maxLevel).map { it to BotV2Labels.grantLevelLabel(it) },
                selected = maxLevel,
                onSelect = { lvl -> if (lvl != BotGrantLevel.FULL) maxLevel = lvl },
                modifier = Modifier.fillMaxWidth(),
            )

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.facts, color = colors.dangerStrong)
            }

            YuyuButton(
                text = if (busy) YuyuStrings.t("Creating…") else YuyuStrings.t("Create webhook"),
                style = YuyuButtonStyle.Primary,
                enabled = name.trim().isNotEmpty() && authHeaderValid && !busy,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    busy = true
                    error = null
                    scope.launch {
                        host.createBotWebhook(
                            botId = bot.id,
                            webhook = BotWebhookInput(
                                name = name.trim(),
                                instruction = instruction.trim(),
                                maxLevel = maxLevel,
                                callbackUrl = callbackUrl.trim().takeIf { it.isNotEmpty() },
                                enabled = true,
                                authMode = authMode,
                                authHeader = if (authMode == BotWebhookAuthMode.TOKEN) {
                                    cleanBotWebhookAuthHeader(authHeader)
                                } else {
                                    null
                                },
                            ),
                        ).onSuccess { result ->
                            busy = false
                            onCreated(result)
                        }.onFailure { err ->
                            busy = false
                            error = err.message ?: YuyuStrings.t("Create failed")
                        }
                    }
                },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotWebhookSecretSheet(
    result: BotWebhookSecretResult,
    authMode: BotWebhookAuthMode? = null,
    authHeader: String? = null,
    onCopied: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val matchedWebhook = remember(result) {
        result.webhookId?.let { id -> result.bot.webhooks?.firstOrNull { it.id == id } }
    }
    val effectiveMode = authMode ?: matchedWebhook?.authMode ?: BotWebhookAuthMode.SIGNATURE
    val effectiveHeader = authHeader ?: matchedWebhook?.authHeader

    val sheetTitle = when (effectiveMode) {
        BotWebhookAuthMode.SIGNATURE -> YuyuStrings.t("Save your signing secret")
        BotWebhookAuthMode.TOKEN -> YuyuStrings.t("Save your webhook token")
        BotWebhookAuthMode.NONE -> YuyuStrings.t("Webhook URL ready")
    }
    val sheetHint = when (effectiveMode) {
        BotWebhookAuthMode.SIGNATURE ->
            YuyuStrings.t("This secret is shown only once. Copy it now to sign incoming webhook requests.")
        BotWebhookAuthMode.TOKEN -> if (!effectiveHeader.isNullOrBlank()) {
            YuyuStrings.tf(
                "This token is shown only once. Send it in the %@ header, Authorization: Bearer, or ?token=.",
                effectiveHeader,
            )
        } else {
            YuyuStrings.t("This token is shown only once. Send it in a supported token header, Authorization: Bearer, or ?token=.")
        }
        BotWebhookAuthMode.NONE ->
            YuyuStrings.t("No-auth mode accepts requests to this URL without verification. Save the secret below only if you verify callback responses.")
    }
    val secretSectionTitle = when (effectiveMode) {
        BotWebhookAuthMode.SIGNATURE -> YuyuStrings.t("Signing secret")
        BotWebhookAuthMode.TOKEN -> YuyuStrings.t("Webhook token")
        BotWebhookAuthMode.NONE -> YuyuStrings.t("Callback secret")
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = sheetTitle,
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                BotWebhookAuthModePill(effectiveMode)
            }
            Text(
                text = sheetHint,
                style = YuyuType.facts,
                color = colors.ink2,
            )
            BotFormSectionCard(title = YuyuStrings.t("Endpoint URL")) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            clipboard.setText(AnnotatedString(result.url))
                            onCopied()
                        }
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SelectionContainer(modifier = Modifier.weight(1f)) {
                        Text(text = result.url, style = YuyuType.code.copy(fontSize = 12.sp), color = colors.ink)
                    }
                    YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.control)
                }
            }
            BotFormSectionCard(title = secretSectionTitle) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            copySensitiveText(context, secretSectionTitle, result.secret)
                            onCopied()
                        }
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    SelectionContainer(modifier = Modifier.weight(1f)) {
                        Text(text = result.secret, style = YuyuType.code.copy(fontSize = 12.5.sp), color = colors.ink)
                    }
                    YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.control)
                }
            }
            YuyuButton(
                text = YuyuStrings.t("Done"),
                style = YuyuButtonStyle.Primary,
                modifier = Modifier.fillMaxWidth(),
                onClick = onDismiss,
            )
        }
    }
}
