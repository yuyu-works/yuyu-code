package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.ui.common.ModelMenuText
import com.anzhiyu.yuyucode.android.ui.common.ModelWithOrigin
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.BotSshTarget
import com.anzhiyu.yuyucode.android.app.botSshTarget
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.ModelLabel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.modelLabel
import com.anzhiyu.yuyucode.android.app.selectableModels
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.requests.BotGrantLookup
import com.anzhiyu.yuyucode.android.ui.requests.formatBotGrantDialogTarget
import com.anzhiyu.yuyucode.android.ui.requests.resolveBotGrantDisplay
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.filterEffectiveOnlineHosts
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.android.ui.routines.BotRoutinesPage
import com.anzhiyu.yuyucode.android.ui.routines.rememberBotRoutines
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.model.BotChatLevelSelectionAction
import com.anzhiyu.yuyucode.kit.model.BotChannelMode
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotCheckFolderResult
import com.anzhiyu.yuyucode.kit.model.BotCollab
import com.anzhiyu.yuyucode.kit.model.BotExportResult
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHandoffEntry
import com.anzhiyu.yuyucode.kit.model.BotNotify
import com.anzhiyu.yuyucode.kit.model.BotPermissionMode
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotSpaceList
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWebhookSecretResult
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.isCutOff
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.remote.BOT_MOVE_KEEPS_CHATS_FEATURE
import java.util.Locale

private val DELIVERY_SECTION_REGEX = Regex("(?im)^#{1,3}\\s*(delivery|交付|交付规则)")

private data class PendingBotChatLevelConfirm(
    val expectedAgentId: String,
    val expectedChatLevel: BotGrantLevel?,
    val changes: BotChanges,
)

/**
 * Unified single-page 8-section Bot Settings screen matching Desktop 12-08 hi-fi & iOS PR #222:
 * - Sticky horizontal section-jump pill bar: Role, Model, Access, Who can call it, Notifications, Limits, Computer, Pause or delete
 * - Top Identity card (avatar w/ edit badge -> avatar picker; name, `@handle · on <Host>`, description -> identity editor sheet)
 * - Preserves ALL PR #193 capabilities: ROLE.md full-page editor, persistent default chat level, pending grantAsks,
 *   Projects/Folders/Computers/SSH grants, MCP tool grants, channel permission rules, flexible webhook auth modes,
 *   Routines, Private/Handoffs, Notifications, Optional limits, Move home computer, Pause, Reset default chat, Export .zip, Delete.
 */
@Composable
fun BotSettingsScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    initialTab: BotSettingsTab = BotSettingsTab.Brain,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
    onDeleted: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val appState by app.state.collectAsState()
    val hostState by host.state.collectAsState()
    val bot = hostState.bot(botId)
    val isOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online

    val initialAnchor = remember(initialTab) { BotSettingsAnchor.fromInitialTab(initialTab) }
    val listState = rememberLazyListState()
    var manualAnchor by remember(host.id, botId, initialTab) { mutableStateOf<BotSettingsAnchor?>(initialAnchor) }
    var didInitialScroll by remember(host.id, botId, initialTab) { mutableStateOf(false) }

    val scrollDerivedAnchor by remember {
        derivedStateOf {
            val idx = listState.firstVisibleItemIndex
            val anchorIdx = (idx - 1).coerceIn(0, BotSettingsAnchor.entries.lastIndex)
            BotSettingsAnchor.entries[anchorIdx]
        }
    }
    val activeAnchor = if (listState.isScrollInProgress) scrollDerivedAnchor else (manualAnchor ?: scrollDerivedAnchor)

    LaunchedEffect(listState.isScrollInProgress) {
        if (listState.isScrollInProgress) {
            manualAnchor = null
        }
    }

    var spaceSummary by remember(host.id, botId) { mutableStateOf<BotSpaceList?>(null) }
    val botRoutines = rememberBotRoutines(host, botId)
    var showRoutines by rememberSaveable(host.id, botId) { mutableStateOf(false) }

    var avatarPickerOpen by remember { mutableStateOf(false) }
    var identitySheetOpen by remember { mutableStateOf(false) }
    var roleEditorOpen by remember { mutableStateOf(false) }
    var addResourceOpen by remember { mutableStateOf(false) }
    var pendingFullConfirm by remember { mutableStateOf<BotGrant?>(null) }
    var pendingFullChatLevelConfirm by remember { mutableStateOf<PendingBotChatLevelConfirm?>(null) }
    var newWebhookOpen by remember { mutableStateOf(false) }
    var secretResult by remember { mutableStateOf<BotWebhookSecretResult?>(null) }
    var confirmMoveHost by remember { mutableStateOf<HostModel?>(null) }
    var movingHome by remember { mutableStateOf(false) }
    var confirmResetMain by remember { mutableStateOf(false) }
    var showDeleteSheet by remember { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }
    var pendingExport by remember { mutableStateOf<BotExportResult?>(null) }

    val saveLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/zip"),
    ) { uri ->
        val payload = pendingExport
        pendingExport = null
        if (payload == null || uri == null) {
            exporting = false
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri)?.use { it.write(payload.bytes) }
                        ?: error("Cannot open output stream")
                }
            }.onSuccess {
                app.showToast(YuyuStrings.t("Backup exported"))
            }.onFailure { err ->
                app.showToast(err.message ?: YuyuStrings.t("Couldn't save it"))
            }
            exporting = false
        }
    }

    LaunchedEffect(host.id, botId, isOnline) {
        if (isOnline) {
            host.refreshBot(botId)
            host.refreshBotTargets(botId)
            host.refreshSshServers()
            host.refreshBotChannels()
            host.refreshAgentOptions()
            host.botSpaceList(botId).onSuccess { spaceSummary = it }
        }
    }

    LaunchedEffect(isOnline, bot?.agentId, bot?.work?.agentId) {
        val currentBot = bot
        val missingMain = currentBot != null && hostState.agentOptions.none { it.agentId == currentBot.agentId }
        val workAgentId = currentBot?.work?.agentId
        val missingWork = workAgentId != null && hostState.agentOptions.none { it.agentId == workAgentId }
        if (isOnline && (missingMain || missingWork)) {
            host.refreshAgentOptions()
        }
    }

    LaunchedEffect(bot?.id, initialAnchor) {
        if (bot != null && !didInitialScroll) {
            didInitialScroll = true
            if (initialAnchor != BotSettingsAnchor.Role) {
                listState.scrollToItem(initialAnchor.ordinal + 1)
            }
        }
    }

    if (showRoutines && bot != null) {
        BackHandler { showRoutines = false }
        BotRoutinesPage(host, bot, botRoutines, onNavigate, onBack = { showRoutines = false })
        return
    }

    val allHostPairs = collectKeyedHostStates(appState.hosts)
    val otherOnlineHosts = remember(allHostPairs, host.id) {
        filterEffectiveOnlineHosts(
            hostStates = allHostPairs,
            hostIdOf = HostModel::id,
            excludeHostId = host.id,
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        // Top bar + sticky horizontal 8-section jump bar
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
                        text = YuyuStrings.t("Bot settings"),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    if (bot != null) {
                        Text(
                            text = "${bot.name} · ${hostState.name}",
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            if (bot != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    BotSettingsAnchor.entries.forEach { anchor ->
                        val active = activeAnchor == anchor
                        Box(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(if (active) colors.primaryBg else colors.card)
                                .border(
                                    width = 0.5.dp,
                                    color = if (active) colors.control.copy(alpha = 0.35f) else colors.line,
                                    shape = CircleShape,
                                )
                                .clickable {
                                    manualAnchor = anchor
                                    scope.launch {
                                        listState.animateScrollToItem(anchor.ordinal + 1)
                                    }
                                }
                                .padding(horizontal = 11.dp, vertical = 6.dp),
                        ) {
                            Text(
                                text = anchor.localizedTitle(),
                                style = YuyuType.tag.copy(
                                    fontSize = 12.5.sp,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                                ),
                                color = if (active) colors.primaryInk else colors.ink2,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        if (bot == null) {
            BotDetailEmptyStage(
                icon = YuyuIcon.Bot,
                title = YuyuStrings.t("Bot not found"),
            )
            return
        }

        suspend fun saveChanges(changes: BotChanges, successToast: String? = null) {
            val edit = if (changes.grants == null) changes else changes.copy(baseGrants = bot.effectiveGrants)
            host.updateBot(bot.id, edit)
                .onSuccess { if (successToast != null) app.showToast(successToast) }
                .onFailure {
                    if (edit.grants != null && it is HostRpcException && (it.code == "conflict" || it.code == "stale")) {
                        app.showToast(YuyuStrings.t("This request changed. Review it and confirm again."))
                        host.refreshBot(bot.id)
                    } else {
                        app.showToast(it.message ?: YuyuStrings.t("Save failed"))
                    }
                }
        }

        fun instantUpdate(changes: BotChanges, successToast: String? = null) {
            if (!isOnline) return
            scope.launch { saveChanges(changes, successToast) }
        }

        suspend fun saveSshGrant(grant: BotGrant.Ssh, shown: BotSshTarget?) {
            val latest = host.state.value
            if (shown == null || shown != latest.sshServers.botSshTarget(latest.id, grant.serverId)) {
                app.showToast(YuyuStrings.t("Could not load SSH server details."))
                return
            }
            // The update replaces the entire list. Do not restore grants removed during verification.
            if (latest.effectiveLinkVisual() != HostLinkVisual.Online ||
                latest.bot(bot.id)?.effectiveGrants != bot.effectiveGrants
            ) {
                app.showToast(YuyuStrings.t("Save failed"))
                return
            }
            val next = BotGrant.merging(bot.effectiveGrants, listOf(grant))
            saveChanges(BotChanges(grants = next))
        }

        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .navigationBarsPadding(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            // Index 0: Top Identity Card
            item(key = "section_identity") {
                BotIdentitySummaryCard(
                    host = host,
                    hostName = hostState.name,
                    bot = bot,
                    isOnline = isOnline,
                    onEditAvatar = { avatarPickerOpen = true },
                    onEditIdentity = { identitySheetOpen = true },
                )
            }

            // Index 1 (Role): Section 1 — Role (ROLE.md summary -> full-page editor)
            item(key = "section_role") {
                BotRoleSettingsCard(
                    bot = bot,
                    onOpenEditor = { roleEditorOpen = true },
                )
            }

            // Index 2 (Model): Section 2 — Model (Agent, Model, Effort, Default chat level)
            item(key = "section_model") {
                BotModelSettingsCard(
                    hostState = hostState,
                    bot = bot,
                    isOnline = isOnline,
                    onRequestFullChatLevel = { changes ->
                        pendingFullChatLevelConfirm = PendingBotChatLevelConfirm(
                            expectedAgentId = bot.agentId,
                            expectedChatLevel = bot.chatLevel,
                            changes = changes,
                        )
                    },
                    onUpdate = ::instantUpdate,
                )
            }

            // Index 3 (Access): Section 3 — Access (grantAsks, Projects/Folders/Computers, SSH, Bot files, MCP tool grants)
            item(key = "section_access") {
                BotAccessSettingsBlock(
                    host = host,
                    hostState = hostState,
                    bot = bot,
                    spaceSummary = spaceSummary,
                    isOnline = isOnline,
                    onAddResource = { addResourceOpen = true },
                    onRequestFullAccess = { pendingFullConfirm = it },
                    onRequestSshExec = { target, shown ->
                        scope.launch {
                            if (!app.lock.mayChooseFullAccess()) return@launch
                            saveSshGrant(target.copy(level = BotSshGrantLevel.EXEC), shown)
                        }
                    },
                    onUpdateGrants = { nextGrants, toast ->
                        instantUpdate(BotChanges(grants = nextGrants), toast)
                    },
                    onNavigate = onNavigate,
                )
            }

            // Index 4 (WhoCanCall): Section 4 — Who can call it (You, Channels, Webhooks, Routines, Privacy & Collab)
            item(key = "section_who_can_call") {
                BotWhoCanCallSettingsBlock(
                    host = host,
                    hostState = hostState,
                    bot = bot,
                    botRoutines = botRoutines.rows,
                    onOpenRoutines = { showRoutines = true },
                    isOnline = isOnline,
                    onNewWebhook = { newWebhookOpen = true },
                    onUpdateCollab = { next -> instantUpdate(BotChanges(collab = next)) },
                    onNavigate = onNavigate,
                )
            }

            // Index 5 (Notifications): Section 5 — Notifications
            item(key = "section_notifications") {
                val notify = bot.notify ?: BotNotify.STANDARD
                BotFormSectionCard(
                    title = YuyuStrings.t("Notifications"),
                    footer = YuyuStrings.t("Choose when Kettu notifies you about this Bot’s background work."),
                ) {
                    BotSwitchRow(
                        title = YuyuStrings.t("Waiting for approval"),
                        checked = notify.waiting,
                        enabled = isOnline,
                        onCheckedChange = { instantUpdate(BotChanges(notify = notify.copy(waiting = it))) },
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotSwitchRow(
                        title = YuyuStrings.t("Task finished"),
                        checked = notify.done,
                        enabled = isOnline,
                        onCheckedChange = { instantUpdate(BotChanges(notify = notify.copy(done = it))) },
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotSwitchRow(
                        title = YuyuStrings.t("Task failed"),
                        checked = notify.failed,
                        enabled = isOnline,
                        onCheckedChange = { instantUpdate(BotChanges(notify = notify.copy(failed = it))) },
                    )
                }
            }

            // Index 6 (Limits): Section 6 — Limits
            item(key = "section_limits") {
                val limits = bot.limits
                BotFormSectionCard(
                    title = YuyuStrings.t("Limits"),
                    footer = YuyuStrings.t("Guardrails for unattended triggers (channels, Routines, and webhooks). Your own direct chats are never blocked."),
                ) {
                    BotOptionalLimitRow(
                        title = YuyuStrings.t("At the same time"),
                        hint = YuyuStrings.t("Unlimited by default; set a cap to queue extra jobs first come, first served"),
                        value = limits.maxConcurrent,
                        choices = botLimitChoicesWithCurrent(BOT_CONCURRENT_CHOICES, limits.maxConcurrent),
                        formatValue = { count ->
                            if (count == null) YuyuStrings.t("Unlimited")
                            else YuyuStrings.tf("^[%lld session](inflect: true)", count.toLong())
                        },
                        enabled = isOnline,
                        onChange = { instantUpdate(BotChanges(limits = limits.copy(maxConcurrent = it))) },
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotOptionalLimitRow(
                        title = YuyuStrings.t("A day at most"),
                        hint = YuyuStrings.t("Unlimited by default; caps unattended triggers only (your direct chats are never blocked)"),
                        value = limits.maxDaily,
                        choices = botLimitChoicesWithCurrent(BOT_DAILY_CHOICES, limits.maxDaily),
                        formatValue = { count ->
                            if (count == null) YuyuStrings.t("Unlimited")
                            else YuyuStrings.tf("^[%lld session](inflect: true)", count.toLong())
                        },
                        enabled = isOnline,
                        onChange = { instantUpdate(BotChanges(limits = limits.copy(maxDaily = it))) },
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotOptionalLimitRow(
                        title = YuyuStrings.t("Time limit for triggered sessions"),
                        hint = YuyuStrings.t("Unlimited by default; counts working time only, not time waiting for you or a computer"),
                        value = limits.timeLimitMinutes,
                        choices = botLimitChoicesWithCurrent(Routine.TIME_LIMITS, limits.timeLimitMinutes),
                        formatValue = { minutes ->
                            if (minutes == null) YuyuStrings.t("Unlimited")
                            else formatBotTimeLimitMinutes(minutes)
                        },
                        enabled = isOnline,
                        onChange = { instantUpdate(BotChanges(limits = limits.copy(timeLimitMinutes = it))) },
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotOptionalLimitRow(
                        title = YuyuStrings.t("Unattended back-and-forth"),
                        hint = YuyuStrings.t("Unlimited by default; pauses unattended report wakeups after this many rounds"),
                        value = limits.maxUnattendedRounds,
                        choices = botLimitChoicesWithCurrent(BOT_UNATTENDED_ROUND_CHOICES, limits.maxUnattendedRounds),
                        formatValue = { rounds ->
                            if (rounds == null) YuyuStrings.t("Unlimited")
                            else YuyuStrings.tf("^[%lld round](inflect: true)", rounds.toLong())
                        },
                        enabled = isOnline,
                        onChange = { instantUpdate(BotChanges(limits = limits.copy(maxUnattendedRounds = it))) },
                    )
                }
            }

            // Index 7 (Computer): Section 7 — Computer (Lives on + Move to another computer)
            item(key = "section_computer") {
                var moveMenuOpen by remember { mutableStateOf(false) }
                BotFormSectionCard(
                    title = YuyuStrings.t("Computer"),
                    footer = YuyuStrings.tf(
                        "Where %@’s chats, memory, and files live. It can still dispatch tasks to any authorized computer.",
                        bot.name,
                    ),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        HostSystemIcon(system = hostState.platform, size = 18.dp, tint = colors.ink2)
                        Text(
                            text = YuyuStrings.t("Lives on"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        Spacer(Modifier.weight(1f))
                        Text(
                            text = hostState.name,
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (otherOnlineHosts.isNotEmpty() && isOnline) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        val moveEnabled = !movingHome && bot.activeCount == 0
                        Box {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = moveEnabled) { moveMenuOpen = true }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                if (movingHome) {
                                    DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                                } else {
                                    YuyuIconView(
                                        icon = YuyuIcon.Swap,
                                        size = 16.dp,
                                        tint = if (moveEnabled) colors.control else colors.disabled,
                                    )
                                }
                                Text(
                                    text = YuyuStrings.t("Move to another computer…"),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = if (moveEnabled) colors.control else colors.disabled,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                            }
                            DropdownMenu(
                                expanded = moveMenuOpen,
                                onDismissRequest = { moveMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                otherOnlineHosts.forEach { (target, targetState) ->
                                    DropdownMenuItem(
                                        text = { Text(targetState.name, style = YuyuType.facts, color = colors.ink) },
                                        onClick = {
                                            moveMenuOpen = false
                                            confirmMoveHost = target
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Index 8 (PauseOrDelete): Section 8 — Pause or delete
            item(key = "section_pause_or_delete") {
                BotFormSectionCard(
                    title = YuyuStrings.t("Pause or delete"),
                    footer = YuyuStrings.tf(
                        "Pausing keeps %@’s memory and files intact while turning away new work. Deleting can export a .zip first.",
                        bot.name,
                    ),
                ) {
                    // Pause / Resume
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = isOnline) { host.setBotPaused(bot.id, !bot.paused) }
                            .padding(horizontal = 14.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = if (bot.paused) YuyuIcon.Play else YuyuIcon.Pause,
                            size = 16.dp,
                            tint = if (isOnline) colors.ink else colors.disabled,
                        )
                        Text(
                            text = if (bot.paused) YuyuStrings.tf("Resume %@", bot.name) else YuyuStrings.tf("Pause %@", bot.name),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = if (isOnline) colors.ink else colors.disabled,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                    // Reset default conversation
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = isOnline) { confirmResetMain = true }
                            .padding(horizontal = 14.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = YuyuIcon.Refresh,
                            size = 16.dp,
                            tint = if (isOnline) colors.ink else colors.disabled,
                        )
                        Text(
                            text = YuyuStrings.t("Reset default conversation"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = if (isOnline) colors.ink else colors.disabled,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                    // Export Bot (.zip)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = isOnline && !exporting) {
                                exporting = true
                                scope.launch {
                                    host.exportBot(bot.id)
                                        .onSuccess { res ->
                                            pendingExport = res
                                            runCatching {
                                                saveLauncher.launch(res.fileName.ifBlank { "${bot.handle.ifBlank { bot.id }}.zip" })
                                            }.onFailure {
                                                pendingExport = null
                                                shareBotExportZip(context, res)
                                                exporting = false
                                                app.showToast(YuyuStrings.t("Backup ready to share"))
                                            }
                                        }
                                        .onFailure { err ->
                                            exporting = false
                                            app.showToast(err.message ?: YuyuStrings.t("Export failed"))
                                        }
                                }
                            }
                            .padding(horizontal = 14.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (exporting) {
                            DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                        } else {
                            YuyuIconView(
                                icon = YuyuIcon.Download,
                                size = 16.dp,
                                tint = if (isOnline) colors.ink else colors.disabled,
                            )
                        }
                        Text(
                            text = if (exporting) YuyuStrings.t("Exporting .zip…") else YuyuStrings.t("Export Bot (.zip)"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = if (isOnline) colors.ink else colors.disabled,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                    // Delete Bot
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = isOnline) { showDeleteSheet = true }
                            .padding(horizontal = 14.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = YuyuIcon.Trash,
                            size = 16.dp,
                            tint = if (isOnline) colors.dangerStrong else colors.disabled,
                        )
                        Text(
                            text = YuyuStrings.tf("Delete %@…", bot.name),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                            color = if (isOnline) colors.dangerStrong else colors.disabled,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        // Sheets & confirmation dialogs
        if (avatarPickerOpen) {
            BotAvatarPickerSheet(
                initialAvatar = bot.avatar,
                botName = bot.name,
                host = host,
                botId = bot.id,
                onPick = { picked ->
                    if (picked !is com.anzhiyu.yuyucode.kit.model.BotAvatar.Image) {
                        instantUpdate(BotChanges(avatar = picked), YuyuStrings.t("Avatar updated"))
                    } else {
                        app.showToast(YuyuStrings.t("Avatar updated"))
                    }
                },
                onDismiss = { avatarPickerOpen = false },
            )
        }

        if (identitySheetOpen) {
            BotIdentityEditorSheet(
                bot = bot,
                isOnline = isOnline,
                onSave = { changes ->
                    identitySheetOpen = false
                    instantUpdate(changes, YuyuStrings.t("Saved"))
                },
                onDismiss = { identitySheetOpen = false },
            )
        }

        if (roleEditorOpen) {
            BotRoleEditorSheet(
                bot = bot,
                isOnline = isOnline,
                onSave = { markdown ->
                    roleEditorOpen = false
                    instantUpdate(BotChanges(roleMarkdown = markdown), YuyuStrings.t("ROLE.md saved"))
                },
                onDismiss = { roleEditorOpen = false },
            )
        }

        if (addResourceOpen) {
            val grants = bot.effectiveGrants
            val shownServers = hostState.sshServers
            BotAddResourceSheet(
                host = host,
                existingGrants = grants,
                onAdd = { added ->
                    addResourceOpen = false
                    if (added.isFullAccess) {
                        pendingFullConfirm = added
                    } else if (added is BotGrant.Ssh) {
                        if (added.level == BotSshGrantLevel.READ) {
                            val shown = shownServers.botSshTarget(host.id, added.serverId)
                            scope.launch { saveSshGrant(added, shown) }
                        }
                    } else {
                        instantUpdate(BotChanges(grants = BotGrant.merging(grants, listOf(added))), null)
                    }
                },
                onSshExecution = { added, server ->
                    addResourceOpen = false
                    val shown = server.botSshTarget(host.id)
                    val previous = grants.singleOrNull { it.id == added.id } as? BotGrant.Ssh
                    scope.launch {
                        if (previous?.level != BotSshGrantLevel.EXEC && !app.lock.mayChooseFullAccess()) return@launch
                        saveSshGrant(added, shown)
                    }
                },
                onDismiss = { addResourceOpen = false },
            )
        }

        pendingFullConfirm?.let { target ->
            val grants = bot.effectiveGrants
            val dialogLookup = remember(hostState, appState.hosts) {
                BotGrantLookup.from(hostState, appState.hosts)
            }
            AlertDialog(
                onDismissRequest = { pendingFullConfirm = null },
                containerColor = colors.card,
                title = { Text(YuyuStrings.t("Grant Full access?"), style = YuyuType.navTitle, color = colors.dangerStrong) },
                text = {
                    Text(
                        text = YuyuStrings.tf(
                            "%@ will be able to edit files and run commands in “%@” without asking for confirmation each step.",
                            visibleRequestSingleLine(bot.name),
                            formatBotGrantDialogTarget(target, dialogLookup),
                        ),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                },
                dismissButton = {
                    TextButton(onClick = { pendingFullConfirm = null }) {
                        Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            val g = target.withLevel(BotGrantLevel.FULL)
                            scope.launch {
                                if (!app.lock.mayChooseFullAccess()) return@launch
                                pendingFullConfirm = null
                                instantUpdate(BotChanges(grants = BotGrant.merging(grants, listOf(g))), null)
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Grant Full access"), color = colors.dangerStrong)
                    }
                },
            )
        }

        pendingFullChatLevelConfirm?.let { pending ->
            AlertDialog(
                onDismissRequest = { pendingFullChatLevelConfirm = null },
                containerColor = colors.card,
                title = { Text(YuyuStrings.t("Grant Full access?"), style = YuyuType.navTitle, color = colors.dangerStrong) },
                text = {
                    Text(
                        text = BotV2Labels.grantLevelSummary(BotGrantLevel.FULL),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                },
                dismissButton = {
                    TextButton(onClick = { pendingFullChatLevelConfirm = null }) {
                        Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            scope.launch {
                                if (!app.lock.mayChooseFullAccess()) return@launch
                                pendingFullChatLevelConfirm = null
                                val latest = host.state.value
                                val latestBot = latest.bot(bot.id)
                                if (latest.effectiveLinkVisual() != HostLinkVisual.Online ||
                                    latestBot == null ||
                                    latestBot.agentId != pending.expectedAgentId ||
                                    latestBot.chatLevel != pending.expectedChatLevel
                                ) {
                                    return@launch
                                }
                                instantUpdate(pending.changes, null)
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Grant Full access"), color = colors.dangerStrong)
                    }
                },
            )
        }

        if (newWebhookOpen) {
            BotNewWebhookSheet(
                host = host,
                bot = bot,
                onCreated = { secret ->
                    newWebhookOpen = false
                    secretResult = secret
                },
                onDismiss = { newWebhookOpen = false },
            )
        }

        secretResult?.let { secret ->
            BotWebhookSecretSheet(
                result = secret,
                onCopied = { app.showToast(YuyuStrings.t("Copied")) },
                onDismiss = { secretResult = null },
            )
        }

        confirmMoveHost?.let { target ->
            val targetName = target.state.value.name
            val moves = YuyuStrings.tf(
                "Its memory, files, and configuration will move to %@. Make sure no active tasks are running.",
                targetName,
            )
            // A chat has a session from its first message on.
            val chats = if (bot.allChats.none { !it.sessionId.isNullOrEmpty() }) {
                null
            } else if (host.channel.hasFeature(BOT_MOVE_KEEPS_CHATS_FEATURE)) {
                YuyuStrings.tf(
                    "Its chats don’t move: they stay in Archived on %@, where you can read but not continue them.",
                    hostState.name,
                )
            } else {
                YuyuStrings.tf("Its chats don’t move: they will be permanently deleted from %@.", hostState.name)
            }
            AlertDialog(
                onDismissRequest = { confirmMoveHost = null },
                containerColor = colors.card,
                title = {
                    Text(
                        text = YuyuStrings.tf("Move %@ to %@?", bot.name, targetName),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                    )
                },
                text = {
                    Text(
                        text = listOfNotNull(moves, chats).joinToString("\n\n"),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                },
                dismissButton = {
                    TextButton(onClick = { confirmMoveHost = null }) {
                        Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            val targetId = target.id
                            confirmMoveHost = null
                            movingHome = true
                            scope.launch {
                                host.moveBotHome(bot.id, targetId)
                                    .onSuccess {
                                        movingHome = false
                                        app.showToast(YuyuStrings.tf("Moved to %@", targetName))
                                        onDeleted()
                                    }
                                    .onFailure { err ->
                                        movingHome = false
                                        app.showToast(err.message ?: YuyuStrings.t("Move failed"))
                                    }
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Move computer"), color = colors.control)
                    }
                },
            )
        }

        if (confirmResetMain) {
            AlertDialog(
                onDismissRequest = { confirmResetMain = false },
                containerColor = colors.card,
                title = { Text(YuyuStrings.t("Reset default conversation?"), style = YuyuType.navTitle, color = colors.ink) },
                text = {
                    Text(
                        text = YuyuStrings.t("Starts a fresh default conversation. ROLE.md, memory, space, and previous work sessions stay untouched."),
                        style = YuyuType.body,
                        color = colors.ink2,
                    )
                },
                dismissButton = {
                    TextButton(onClick = { confirmResetMain = false }) {
                        Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            confirmResetMain = false
                            scope.launch {
                                host.resetBotMain(bot.id)
                                    .onSuccess { app.showToast(YuyuStrings.t("Conversation reset")) }
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Reset failed")) }
                            }
                        },
                    ) {
                        Text(YuyuStrings.t("Reset"), color = colors.dangerStrong)
                    }
                },
            )
        }

        if (showDeleteSheet) {
            BotDeleteSheet(
                bot = bot,
                host = host,
                onDeleted = {
                    showDeleteSheet = false
                    app.setBotPinned(host.id, bot.id, pinned = false)
                    app.showToast(YuyuStrings.t("Bot deleted"))
                    onDeleted()
                },
                onToast = { app.showToast(it) },
                onDismiss = { showDeleteSheet = false },
            )
        }
    }
}

// ============================================================================
// Top Identity Summary Card & Modal Identity Editor
// ============================================================================

@Composable
private fun BotIdentitySummaryCard(
    host: HostModel,
    hostName: String,
    bot: BotView,
    isOnline: Boolean,
    onEditAvatar: () -> Unit,
    onEditIdentity: () -> Unit,
) {
    val colors = Palette.colors
    BotFormSectionCard {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(13.dp),
        ) {
            Box(
                modifier = Modifier
                    .clickable(enabled = isOnline, onClick = onEditAvatar),
            ) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 52.dp,
                    botId = bot.id,
                    host = host,
                    status = bot.effectiveStatus,
                    isPrivate = bot.isPrivate,
                    offline = !isOnline,
                    motionMode = BotAvatarMotionMode.HERO,
                )
                if (isOnline) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .offset(x = 3.dp, y = 3.dp)
                            .size(19.dp)
                            .clip(CircleShape)
                            .background(colors.ink),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Edit, size = 10.dp, tint = Color.White)
                    }
                }
            }

            Row(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(10.dp))
                    .clickable(enabled = isOnline, onClick = onEditIdentity)
                    .padding(vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = bot.name,
                        style = YuyuType.navTitle.copy(fontSize = 16.5.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val handleHost = if (bot.handle.isNotBlank()) {
                        YuyuStrings.tf("@%@ · on %@", bot.handle, hostName)
                    } else {
                        YuyuStrings.tf("on %@", hostName)
                    }
                    Text(
                        text = handleHost,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (bot.description.isNotBlank()) {
                        Text(
                            text = bot.description,
                            style = YuyuType.tag,
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotIdentityEditorSheet(
    bot: BotView,
    isOnline: Boolean,
    onSave: (BotChanges) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    var name by remember(bot.id, bot.name) { mutableStateOf(bot.name) }
    var handle by remember(bot.id, bot.handle) { mutableStateOf(bot.handle) }
    var description by remember(bot.id, bot.description) { mutableStateOf(bot.description) }

    val canSave = isOnline && name.trim().isNotEmpty() &&
        (name.trim() != bot.name || handle.trim() != bot.handle || description.trim() != bot.description)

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
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
                Text(
                    text = YuyuStrings.t("Edit identity"),
                    style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
                TextButton(
                    enabled = canSave,
                    onClick = {
                        onSave(
                            BotChanges(
                                name = name.trim(),
                                handle = handle.trim().takeIf { it.isNotEmpty() },
                                description = description.trim(),
                            ),
                        )
                    },
                ) {
                    Text(
                        text = YuyuStrings.t("Save"),
                        color = if (canSave) colors.control else colors.disabled,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            BotFormSectionCard(title = YuyuStrings.t("Name & handle")) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    BotInlineField(
                        value = name,
                        onValueChange = { name = it.take(48) },
                        placeholder = YuyuStrings.t("Bot name"),
                    )
                    BotInlineField(
                        value = handle,
                        onValueChange = { raw ->
                            handle = raw.lowercase().filter { it.isLetterOrDigit() || it == '-' || it == '_' }.take(24)
                        },
                        placeholder = "@handle",
                        mono = true,
                    )
                }
            }

            BotFormSectionCard(title = YuyuStrings.t("One-line summary")) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                ) {
                    BotInlineField(
                        value = description,
                        onValueChange = { description = it.take(200) },
                        placeholder = YuyuStrings.t("What does this Bot help you with?"),
                    )
                }
            }
        }
    }
}

// ============================================================================
// Section 1: Role (ROLE.md summary card & full-height editor sheet)
// ============================================================================

@Composable
private fun BotRoleSettingsCard(
    bot: BotView,
    onOpenEditor: () -> Unit,
) {
    val colors = Palette.colors
    val trimmedRole = remember(bot.roleMarkdown) { bot.roleMarkdown.trim() }
    val lineCount = remember(trimmedRole) { if (trimmedRole.isEmpty()) 0 else trimmedRole.lines().size }
    val hasDeliveryRules = remember(trimmedRole) { DELIVERY_SECTION_REGEX.containsMatchIn(trimmedRole) }
    val headline = remember(bot.roleMarkdown, bot.name, bot.description) {
        extractRoleFirstSentence(bot.roleMarkdown, bot.name, "")
    }
    val updatedAt = BotV2Labels.formatRelativeTime(bot.roleChangedAt)

    BotFormSectionCard(
        title = YuyuStrings.t("Role"),
        footer = YuyuStrings.tf(
            "Include a Delivery section if you want %@ to push, open PRs, or merge automatically.",
            bot.name,
        ),
        headerTrailing = if (updatedAt.isNotBlank()) {
            { Text(YuyuStrings.tf("Updated %@", updatedAt), style = YuyuType.tag, color = colors.faint) }
        } else null,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onOpenEditor)
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = headline.ifBlank { YuyuStrings.t("No role written yet") },
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = if (headline.isBlank()) colors.ink3 else colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (hasDeliveryRules) {
                        BotMiniTag(
                            text = YuyuStrings.t("Delivery rules"),
                            fg = colors.ink2,
                            bg = colors.subtle,
                        )
                    }
                }
                Text(
                    text = if (lineCount > 0) {
                        YuyuStrings.tf("ROLE.md · ^[%lld line](inflect: true) · Tap to read or edit", lineCount.toLong())
                    } else {
                        YuyuStrings.t("Describe responsibilities and code delivery rules")
                    },
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotRoleEditorSheet(
    bot: BotView,
    isOnline: Boolean,
    onSave: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    var roleText by remember(bot.id, bot.roleMarkdown) { mutableStateOf(bot.roleMarkdown) }
    val dirty = roleText != bot.roleMarkdown

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .heightIn(min = 380.dp, max = 660.dp)
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
                Text(
                    text = "ROLE.md",
                    style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
                TextButton(
                    enabled = isOnline && dirty,
                    onClick = { onSave(roleText) },
                ) {
                    Text(
                        text = YuyuStrings.t("Save"),
                        color = if (isOnline && dirty) colors.control else colors.disabled,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                shape = RoundedCornerShape(14.dp),
                color = colors.card,
                border = BorderStroke(0.5.dp, colors.line),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(14.dp),
                ) {
                    if (roleText.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("Write instructions, boundaries, and delivery preferences…"),
                            style = YuyuType.facts,
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = roleText,
                        onValueChange = { roleText = it },
                        readOnly = !isOnline,
                        minLines = 12,
                        textStyle = YuyuType.code.copy(fontSize = 13.5.sp, lineHeight = 20.sp, color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

// ============================================================================
// Section 2: Model (Agent, Model, Reasoning effort, Default chat level)
// ============================================================================

internal fun botChatLevelSettingsFooter(chatLevel: BotGrantLevel?): String =
    if (chatLevel != null) {
        YuyuStrings.t("New chats of your own start at this level. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant.")
    } else {
        YuyuStrings.t("New chats of your own follow each agent’s permission mode; pick a level to pin it. Work you give it in a project you granted runs at the higher of the chat level and the project’s grant, unless you pick a lower level for that run. Routines, group chats, outside channels and handoffs from other Bots stay within the project’s grant.")
    }

@Composable
private fun BotModelSettingsCard(
    hostState: HostUiState,
    bot: BotView,
    isOnline: Boolean,
    onRequestFullChatLevel: (BotChanges) -> Unit,
    onUpdate: (BotChanges, String?) -> Unit,
) {
    val colors = Palette.colors
    var agentMenuOpen by remember { mutableStateOf(false) }
    var modelMenuOpen by remember { mutableStateOf(false) }
    var effortMenuOpen by remember { mutableStateOf(false) }
    var levelMenuOpen by remember { mutableStateOf(false) }
    var workPickerOpen by remember(bot.id) { mutableStateOf(false) }

    val availableAgents = remember(hostState.agents) {
        val listed = hostState.agents.menuAgents()
        if (listed.isNotEmpty()) listed else hostState.agents
    }
    val agentEntry = remember(hostState.agentOptions, bot.agentId) {
        hostState.agentOptions.firstOrNull { it.agentId == bot.agentId }
    }
    val modelChoices = remember(hostState.agentOptions, hostState.providers, hostState.agentProviders, bot.agentId) {
        hostState.selectableModels(bot.agentId)
    }
    val effectiveModelId = bot.model?.takeIf { it.isNotBlank() }
        ?: (agentEntry?.config?.firstOrNull { it.category == ConfigOption.Category.MODEL }?.value as? com.anzhiyu.yuyucode.kit.model.ConfigValue.Text)?.value
    val effortOption = remember(hostState.agentOptions, hostState.providers, bot.agentId, effectiveModelId) {
        hostState.selectableEffortOption(bot.agentId, effectiveModelId)
    }
    // The menu's first row already stands for the agent's own Default.
    val effortChoices = effortOption?.choices.orEmpty()
        .filterNot { it.value.equals("default", ignoreCase = true) }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
    BotFormSectionCard(
        title = YuyuStrings.t("Model"),
        footer = botChatLevelSettingsFooter(bot.chatLevel),
    ) {
        // Agent
        Box {
            val agentName = availableAgents.firstOrNull { it.id == bot.agentId }?.name ?: bot.agentId
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = isOnline && availableAgents.isNotEmpty()) { agentMenuOpen = true }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                AgentMark(agentId = bot.agentId, size = 18.dp)
                Text(text = YuyuStrings.t("Agent"), style = YuyuType.facts, color = colors.ink3)
                Spacer(Modifier.weight(1f))
                Text(text = agentName, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
            }
            DropdownMenu(
                expanded = agentMenuOpen,
                onDismissRequest = { agentMenuOpen = false },
                containerColor = colors.raised,
            ) {
                availableAgents.forEach { a ->
                    DropdownMenuItem(
                        text = { Text(a.name, style = YuyuType.facts, color = colors.ink) },
                        trailingIcon = if (a.id == bot.agentId) {
                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                        } else null,
                        onClick = {
                            agentMenuOpen = false
                            onUpdate(BotChanges(agentId = a.id, clearModel = true, clearEffort = true), null)
                        },
                    )
                }
            }
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

        // Model
        Box {
            val modelLabel = hostState.modelLabel(bot.agentId, bot.model)
                ?: ModelLabel(null, YuyuStrings.t("Agent default"))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = isOnline && modelChoices.isNotEmpty()) { modelMenuOpen = true }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(text = YuyuStrings.t("Model"), style = YuyuType.facts, color = colors.ink3)
                Spacer(Modifier.weight(1f))
                ModelWithOrigin(
                    origin = modelLabel.origin,
                    name = modelLabel.name,
                    nameStyle = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    quietStyle = YuyuType.facts,
                    quietColor = colors.ink3,
                )
                if (modelChoices.isNotEmpty()) {
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                }
            }
            DropdownMenu(
                expanded = modelMenuOpen,
                onDismissRequest = { modelMenuOpen = false },
                containerColor = colors.raised,
            ) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Agent default"), style = YuyuType.facts, color = colors.ink) },
                    trailingIcon = if (bot.model.isNullOrBlank()) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        modelMenuOpen = false
                        onUpdate(BotChanges(clearModel = true, clearEffort = true), null)
                    },
                )
                modelChoices.forEach { ch ->
                    DropdownMenuItem(
                        text = { ModelMenuText(ch) },
                        trailingIcon = if (ch.value == bot.model) {
                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                        } else null,
                        onClick = {
                            modelMenuOpen = false
                            val currentEffort = bot.effort?.trim().orEmpty()
                            val nextEffort = hostState.selectableEffortOption(bot.agentId, ch.value)
                            val clearEffort = currentEffort.isNotEmpty() &&
                                (nextEffort == null || nextEffort.choices.orEmpty().none { it.value == currentEffort })
                            onUpdate(BotChanges(model = ch.value, clearEffort = clearEffort), null)
                        },
                    )
                }
            }
        }

        // Reasoning effort (when supported by selected model)
        if (effortChoices.isNotEmpty()) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            Box {
                val effortLabel = hostState.formatEffortChoiceLabel(bot.agentId, bot.model, bot.effort)
                    ?: YuyuStrings.t("Model default")
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = isOnline) { effortMenuOpen = true }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(text = YuyuStrings.t("Reasoning effort"), style = YuyuType.facts, color = colors.ink3)
                    Spacer(Modifier.weight(1f))
                    Text(text = effortLabel, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                }
                DropdownMenu(
                    expanded = effortMenuOpen,
                    onDismissRequest = { effortMenuOpen = false },
                    containerColor = colors.raised,
                ) {
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Model default"), style = YuyuType.facts, color = colors.ink) },
                        trailingIcon = if (bot.effort.isNullOrBlank() || bot.effort == "default") {
                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                        } else null,
                        onClick = {
                            effortMenuOpen = false
                            onUpdate(BotChanges(clearEffort = true), null)
                        },
                    )
                    effortChoices.forEach { ch ->
                        DropdownMenuItem(
                            text = { Text(ch.name, style = YuyuType.facts, color = colors.ink) },
                            trailingIcon = if (ch.value == bot.effort) {
                                { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                            } else null,
                            onClick = {
                                effortMenuOpen = false
                                onUpdate(BotChanges(effort = ch.value), null)
                            },
                        )
                    }
                }
            }
        }

        // Persistent Default chat level (Desktop #4807)
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        Box {
            val followEnabled = isOnline && agentEntry != null
            val followWidensToFull = bot.chatLevel != BotGrantLevel.FULL &&
                BotPermissionMode.isAgentDefaultFullAccess(bot.agentId, agentEntry)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = isOnline) { levelMenuOpen = true }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(text = YuyuStrings.t("Default chat level"), style = YuyuType.facts, color = colors.ink3)
                Spacer(Modifier.weight(1f))
                val pinnedLevel = bot.chatLevel
                if (pinnedLevel != null) {
                    BotGrantLevelPill(pinnedLevel)
                } else {
                    Text(
                        text = YuyuStrings.t("Follow agent default"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                }
                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
            }
            fun applyChatLevelSelection(target: BotGrantLevel?) {
                when (
                    val action = BotPermissionMode.chatLevelSelectionAction(
                        current = bot.chatLevel,
                        target = target,
                        agentId = bot.agentId,
                        agentOptions = agentEntry,
                    )
                ) {
                    BotChatLevelSelectionAction.Ignore -> Unit
                    is BotChatLevelSelectionAction.Apply -> onUpdate(action.changes, null)
                    is BotChatLevelSelectionAction.ConfirmFullAccess -> onRequestFullChatLevel(action.changes)
                }
            }
            DropdownMenu(
                expanded = levelMenuOpen,
                onDismissRequest = { levelMenuOpen = false },
                containerColor = colors.raised,
            ) {
                DropdownMenuItem(
                    enabled = followEnabled,
                    text = {
                        Text(
                            text = YuyuStrings.t("Follow agent default"),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = when {
                                !followEnabled -> colors.disabled
                                followWidensToFull -> colors.dangerStrong
                                else -> colors.ink
                            },
                        )
                    },
                    trailingIcon = if (bot.chatLevel == null) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        levelMenuOpen = false
                        applyChatLevelSelection(null)
                    },
                )
                BotGrantLevel.entries.forEach { lvl ->
                    DropdownMenuItem(
                        text = {
                            Column {
                                Text(
                                    text = BotV2Labels.grantLevelLabel(lvl),
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = if (lvl == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
                                )
                                Text(text = BotV2Labels.grantLevelSummary(lvl), style = YuyuType.tag, color = colors.ink3)
                            }
                        },
                        trailingIcon = if (lvl == bot.chatLevel) {
                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                        } else null,
                        onClick = {
                            levelMenuOpen = false
                            applyChatLevelSelection(lvl)
                        },
                    )
                }
            }
        }
    }

        if (hostState.supportsBotWorkSpend) {
            BotFormSectionCard(
                footer = YuyuStrings.t("Same as main chat by default. Pick a cheaper one to save."),
            ) {
                val workSummary = botWorkModelSummary(hostState, bot.work)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { workPickerOpen = true }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Dispatched work (Bot)"),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                    Text(
                        text = workSummary,
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = androidx.compose.ui.text.style.TextAlign.End,
                        modifier = Modifier.weight(1f),
                    )
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
                }
            }
        }
    }

    if (workPickerOpen && hostState.supportsBotWorkSpend) {
        BotWorkModelPickerSheet(
            hostState = hostState,
            bot = bot,
            isOnline = isOnline,
            onUpdate = onUpdate,
            onDismiss = { workPickerOpen = false },
        )
    }
}

// ============================================================================
// Section 3: Access (Pending grantAsks, Projects/Folders/Computers, SSH, Files, MCP Tool Grants)
// ============================================================================

@Composable
private fun BotAccessSettingsBlock(
    host: HostModel,
    hostState: HostUiState,
    bot: BotView,
    spaceSummary: BotSpaceList?,
    isOnline: Boolean,
    onAddResource: () -> Unit,
    onRequestFullAccess: (BotGrant) -> Unit,
    onRequestSshExec: (BotGrant.Ssh, BotSshTarget?) -> Unit,
    onUpdateGrants: (List<BotGrant>, String?) -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    // Always mutate against the full `grants` list so BotGrant.McpTool entries are never dropped.
    val grants = bot.effectiveGrants
    val pairedHosts = host.app?.state?.collectAsState()?.value?.hosts.orEmpty()
    val grantLookup = remember(hostState, pairedHosts) { BotGrantLookup.from(hostState, pairedHosts) }
    val placeGrants = remember(grants) { grants.filter { it.isPlaceGrant } }
    val sshGrants = remember(grants) { grants.filterIsInstance<BotGrant.Ssh>() }
    val mcpToolGrants = remember(grants) { grants.filterIsInstance<BotGrant.McpTool>() }
    val grantAsks = bot.grantAsks.orEmpty()

    fun applyLevel(grant: BotGrant, level: BotGrantLevel) {
        if (level == BotGrantLevel.FULL && !grant.isFullAccess) {
            onRequestFullAccess(grant)
            return
        }
        onUpdateGrants(BotGrant.updating(grants, grant.withLevel(level)), null)
    }

    fun applySshLevel(grant: BotGrant.Ssh, level: BotSshGrantLevel) {
        if (level == BotSshGrantLevel.EXEC && grant.level != BotSshGrantLevel.EXEC) {
            onRequestSshExec(grant, grantLookup.sshServers.botSshTarget(grantLookup.selfHostId, grant.serverId))
            return
        }
        onUpdateGrants(BotGrant.updating(grants, grant.withSshLevel(level)), null)
    }

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Pending access requests (grantAsks)
        if (grantAsks.isNotEmpty()) {
            BotFormSectionCard(
                title = YuyuStrings.tf("Pending access requests (%lld)", grantAsks.size.toLong()),
            ) {
                grantAsks.forEachIndexed { idx, ask ->
                    val matchingChat = bot.allChats.firstOrNull { it.sessionId == ask.sessionId }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                if (matchingChat != null) {
                                    onNavigate(AppRoute.BotChat(host.id, bot.id, matchingChat.id))
                                } else {
                                    onNavigate(AppRoute.Session(SessionRef(host.id, ask.sessionId)))
                                }
                            }
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = when {
                                ask.registerProjectOnly -> YuyuIcon.FolderAdd
                                ask.ssh != null -> YuyuIcon.Server
                                else -> YuyuIcon.Shield
                            },
                            size = 17.dp,
                            tint = colors.att,
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = ask.ssh?.alias
                                    ?: ask.projectName?.takeIf { it.isNotBlank() }
                                    ?: ask.hostName.ifBlank { YuyuStrings.t("Resource access") },
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val sub = when {
                                ask.registerProjectOnly -> YuyuStrings.t("Register folder as project")
                                ask.hostName.isNotBlank() -> ask.hostName
                                else -> YuyuStrings.t("Waiting for your approval")
                            }
                            Text(text = sub, style = YuyuType.tag, color = colors.att, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        ask.ssh?.let { ssh ->
                            BotSshLevelPill(ssh.level)
                        } ?: if (!ask.registerProjectOnly) {
                            BotGrantLevelPill(ask.level)
                        } else {
                            BotMiniTag(text = YuyuStrings.t("Project"), fg = colors.ink2, bg = colors.subtle)
                        }
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                    }
                    if (idx < grantAsks.lastIndex) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                }
            }
        }

        // Main Access card (Add resource, Projects/Folders/Computers, SSH, <Bot>'s files)
        BotFormSectionCard(
            title = YuyuStrings.t("Access"),
            footer = YuyuStrings.tf(
                "Projects, computers, and SSH servers %@ may touch when dispatched. Outside channels stay capped by their own entry limit.",
                bot.name,
            ),
            headerTrailing = if (isOnline) {
                {
                    Text(
                        text = YuyuStrings.t("+ Add"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable(onClick = onAddResource)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            } else null,
        ) {
            if (placeGrants.isEmpty() && sshGrants.isEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = isOnline, onClick = onAddResource)
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.PlusCircle, size = 17.dp, tint = colors.control)
                    Text(
                        text = YuyuStrings.t("Add projects, computers, or SSH servers…"),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            } else {
                placeGrants.forEach { grant ->
                    var levelMenuOpen by remember(grant.id) { mutableStateOf(false) }
                    val display = resolveBotGrantDisplay(grant, grantLookup)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = BotV2Labels.grantKindIcon(grant),
                            size = 17.dp,
                            tint = if (grant.isFullAccess) colors.dangerStrong else colors.ink2,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = display.title,
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                                softWrap = true,
                            )
                            display.detail?.let { detail ->
                                Text(
                                    text = detail,
                                    style = YuyuType.code.copy(fontSize = 11.5.sp),
                                    color = colors.ink3,
                                    softWrap = true,
                                )
                            }
                        }
                        Box {
                            Box(modifier = Modifier.clickable(enabled = isOnline) { levelMenuOpen = true }) {
                                when (grant) {
                                    is BotGrant.Project -> BotGrantLevelPill(grant.level)
                                    is BotGrant.Folder -> BotGrantLevelPill(grant.level)
                                    is BotGrant.Computer -> BotGrantLevelPill(grant.level)
                                    else -> Unit
                                }
                            }
                            DropdownMenu(
                                expanded = levelMenuOpen,
                                onDismissRequest = { levelMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                BotGrantLevel.entries.forEach { lvl ->
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                text = BotV2Labels.grantLevelLabel(lvl),
                                                style = YuyuType.facts,
                                                color = if (lvl == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
                                            )
                                        },
                                        onClick = {
                                            levelMenuOpen = false
                                            applyLevel(grant, lvl)
                                        },
                                    )
                                }
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Remove"), style = YuyuType.facts, color = colors.dangerStrong) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 14.dp, tint = colors.dangerStrong) },
                                    onClick = {
                                        levelMenuOpen = false
                                        onUpdateGrants(BotGrant.removing(grants, grant.id), null)
                                    },
                                )
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                }

                sshGrants.forEach { grant ->
                    var levelMenuOpen by remember(grant.id) { mutableStateOf(false) }
                    val display = resolveBotGrantDisplay(grant, grantLookup)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(
                            icon = YuyuIcon.Server,
                            size = 17.dp,
                            tint = colors.ink2,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = display.title,
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                                softWrap = true,
                            )
                            Text(
                                text = display.detail ?: YuyuStrings.t("Managed SSH server"),
                                style = YuyuType.tag,
                                color = colors.ink3,
                                softWrap = true,
                            )
                        }
                        Box {
                            Box(modifier = Modifier.clickable(enabled = isOnline) { levelMenuOpen = true }) {
                                BotSshLevelPill(grant.level)
                            }
                            DropdownMenu(
                                expanded = levelMenuOpen,
                                onDismissRequest = { levelMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                BotSshGrantLevel.entries.forEach { lvl ->
                                    DropdownMenuItem(
                                        text = { Text(BotV2Labels.sshLevelLabel(lvl), style = YuyuType.facts, color = colors.ink) },
                                        trailingIcon = if (grant.level == lvl) {
                                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                        } else null,
                                        onClick = {
                                            levelMenuOpen = false
                                            applySshLevel(grant, lvl)
                                        },
                                    )
                                }
                                HorizontalDivider(thickness = 0.5.dp, color = colors.line)
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Remove"), style = YuyuType.facts, color = colors.dangerStrong) },
                                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 14.dp, tint = colors.dangerStrong) },
                                    onClick = {
                                        levelMenuOpen = false
                                        onUpdateGrants(BotGrant.removing(grants, grant.id), null)
                                    },
                                )
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                }
            }

            // <Bot>'s files (Always accessible)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onNavigate(AppRoute.BotPanel(host.id, bot.id, BotPanelSection.Space)) }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.FolderOpen, size = 17.dp, tint = colors.folder)
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = YuyuStrings.tf("%@’s files", bot.name),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val sub = if (spaceSummary != null && spaceSummary.totalFileCount > 0) {
                        YuyuStrings.tf(
                            "%lld files · %@",
                            spaceSummary.totalFileCount.toLong(),
                            BotV2Labels.formatBytes(spaceSummary.totalBytes),
                        )
                    } else {
                        YuyuStrings.t("Notes, files you send, and temporary files")
                    }
                    Text(text = sub, style = YuyuType.tag, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                BotMiniTag(text = YuyuStrings.t("Always"), fg = colors.success, bg = colors.successTint)
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
            }
        }

        // Bot-scoped MCP tool grants (preserving PR #193 / Kettu#4605 parity)
        if (mcpToolGrants.isNotEmpty()) {
            BotFormSectionCard(
                title = YuyuStrings.tf("MCP tool grants (%lld)", mcpToolGrants.size.toLong()),
                footer = YuyuStrings.tf(
                    "MCP tools permanently allowed for %@ run without asking again. Revoke any tool to require confirmation.",
                    bot.name,
                ),
            ) {
                mcpToolGrants.forEachIndexed { idx, grant ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Mcp, size = 16.dp, tint = colors.iconInk)
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = resolveBotGrantDisplay(grant, grantLookup).title,
                                style = YuyuType.rowTitle.copy(fontSize = 14.sp),
                                color = colors.ink,
                                softWrap = true,
                            )
                            val sub = grant.grantedAt?.let { ts ->
                                val rel = BotV2Labels.formatRelativeTime(ts.toDouble())
                                if (rel.isNotBlank()) YuyuStrings.tf("Allowed %@", rel) else null
                            } ?: YuyuStrings.t("Always allowed for this Bot")
                            Text(text = sub, style = YuyuType.tag, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Text(
                            text = YuyuStrings.t("Revoke (MCP grant)"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = if (isOnline) colors.dangerStrong else colors.disabled,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (isOnline) colors.dangerTint else colors.subtle)
                                .clickable(enabled = isOnline) {
                                    onUpdateGrants(
                                        BotGrant.removing(grants, grant.id),
                                        YuyuStrings.t("MCP tool grant revoked"),
                                    )
                                }
                                .padding(horizontal = 9.dp, vertical = 4.dp),
                        )
                    }
                    if (idx < mcpToolGrants.lastIndex) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                }
            }
        }
    }
}

// ============================================================================
// Section 4: Who can call it (You, Channels, Webhooks, Routines, Privacy & Handoffs)
// ============================================================================

@Composable
private fun BotWhoCanCallSettingsBlock(
    host: HostModel,
    hostState: HostUiState,
    bot: BotView,
    botRoutines: List<Routine>,
    onOpenRoutines: () -> Unit,
    isOnline: Boolean,
    onNewWebhook: () -> Unit,
    onUpdateCollab: (BotCollab) -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val isZh = YuyuStrings.isChinese()
    val locale = if (isZh) "zh-CN" else "en"
    val scheduleLocale = if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH

    val collab = bot.collab ?: BotCollab.STANDARD
    val isPrivate = collab.isPrivate
    val otherBots = remember(hostState.bots, bot.id) { hostState.bots.filter { it.id != bot.id } }
    val recentHandoffs = bot.handoffs.orEmpty()
    val channels = hostState.botChannels
    val webhooks = bot.webhooks.orEmpty()

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        BotFormSectionCard(
            title = YuyuStrings.t("Who can call it"),
            footer = YuyuStrings.tf(
                "Ways to reach %@ besides your own chats: chat channels, webhooks, Routines, and handoffs from other Bots.",
                bot.name,
            ),
        ) {
            if (isPrivate) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.subtle)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Lock, size = 15.dp, tint = colors.ink2)
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = YuyuStrings.t("Private mode is on"),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                        )
                        Text(
                            text = YuyuStrings.t("It only takes your private chats and work from the Bots you list as exceptions. Groups, comments and webhooks are paused."),
                            style = YuyuType.tag.copy(lineHeight = 16.sp),
                            color = colors.ink2,
                        )
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            }

            // You (direct chats — always on)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Chat, size = 17.dp, tint = colors.iconInk)
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = YuyuStrings.t("Bot page & mobile"),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                    Text(
                        text = YuyuStrings.t("Default chat and any extra chats you open"),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
                BotMiniTag(text = YuyuStrings.t("Always on"), fg = colors.success, bg = colors.successTint)
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            // Chat channels
            if (channels.isEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onNavigate(AppRoute.Marketplace(host.id, MarketTabKind.Discover)) }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Plug, size = 17.dp, tint = colors.ink2)
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = YuyuStrings.t("No channel plugin installed"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                        Text(
                            text = YuyuStrings.t("Install Telegram, Feishu, or GitHub from Marketplace"),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            } else {
                channels.forEach { ch ->
                    val conn = ch.connection(bot.id)
                    val binding = bot.binding(ch.channelKey)
                    val connected = if (ch.effectiveMode == BotChannelMode.CONNECTIONS) {
                        conn?.active == true
                    } else {
                        binding?.enabled == true
                    }
                    val hears = !isPrivate || ch.takesPrivateChats(bot.id)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .alpha(if (hears) 1f else 0.55f)
                            .clickable { onNavigate(AppRoute.BotChannelEntry(host.id, bot.id, ch.channelKey)) }
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        BotPluginIconTile(label = ch.displayShortLabel, size = 32.dp)
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = ch.localizedTitle(locale),
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val sub = botSettingsChannelSubtitle(ch, bot.id, isPrivate = isPrivate, connected = connected)
                            Text(
                                text = sub,
                                style = YuyuType.tag,
                                color = if (conn?.conflict == true) colors.dangerStrong else colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (connected && hears) {
                            Box(
                                modifier = Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(colors.success),
                            )
                        }
                        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                }
            }

            // Webhooks (preserving PR #193 flexible auth modes)
            webhooks.forEach { wh ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .alpha(if (isPrivate) 0.55f else 1f)
                        .clickable { onNavigate(AppRoute.BotWebhookDetail(host.id, bot.id, wh.id)) }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(
                        icon = YuyuIcon.Link,
                        size = 16.dp,
                        tint = if (wh.enabled) colors.ink2 else colors.ink3,
                    )
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = wh.name.ifBlank { wh.id },
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (wh.enabled) YuyuStrings.t("Enabled (status)") else YuyuStrings.t("Disabled"),
                            style = YuyuType.tag,
                            color = if (wh.enabled) colors.success else colors.ink3,
                        )
                    }
                    BotWebhookAuthModePill(wh.authMode)
                    BotGrantLevelPill(wh.maxLevel)
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .alpha(if (!isOnline || isPrivate) 0.5f else 1f)
                    .clickable(enabled = isOnline && !isPrivate, onClick = onNewWebhook)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.PlusCircle, size = 16.dp, tint = colors.control)
                Text(
                    text = YuyuStrings.t("New webhook…"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.control,
                    modifier = Modifier.weight(1f),
                )
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            Row(
                modifier = Modifier.fillMaxWidth().clickable(onClick = onOpenRoutines)
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Routines, size = 16.dp, tint = colors.ink2)
                Text(YuyuStrings.t("Bound routines"), Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            botRoutines.forEach { routine ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onNavigate(AppRoute.RoutineDetail(host.id, routine.id)) }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    YuyuIconView(
                        icon = YuyuIcon.Routines,
                        size = 16.dp,
                        tint = if (routine.enabled) colors.ink2 else colors.ink3,
                    )
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = routine.name.ifBlank { routine.id },
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = routine.schedule.describe(scheduleLocale),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (!routine.enabled) {
                        BotMiniTag(text = YuyuStrings.t("Off (routine)"), fg = colors.ink3, bg = colors.subtle)
                    }
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onNavigate(AppRoute.Routines(host.id)) }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Routines, size = 16.dp, tint = colors.control)
                Text(
                    text = YuyuStrings.t("Manage Routines"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.control,
                    modifier = Modifier.weight(1f),
                )
                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            // Privacy & Bot handoffs switches
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .kettuSwitchRow(
                        checked = collab.isPrivate,
                        enabled = isOnline,
                        onCheckedChange = { priv -> onUpdateCollab(collab.copy(isPrivate = priv)) },
                    )
                    .padding(horizontal = 14.dp, vertical = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(text = YuyuStrings.t("Private Bot"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink)
                    Text(text = YuyuStrings.t("Hidden from other Bots and outside group chats."), style = YuyuType.tag, color = colors.ink3)
                }
                YuyuSwitch(
                    checked = collab.isPrivate,
                    enabled = isOnline,
                    onCheckedChange = { priv -> onUpdateCollab(collab.copy(isPrivate = priv)) },
                    decorative = true,
                )
            }

            if (!collab.isPrivate) {
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .kettuSwitchRow(
                            checked = collab.acceptHandoffs,
                            enabled = isOnline,
                            onCheckedChange = { onUpdateCollab(collab.copy(acceptHandoffs = it)) },
                        )
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(text = YuyuStrings.t("Accept handoffs from other Bots"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink)
                        Text(text = YuyuStrings.t("Allow other Bots on this computer to delegate work here."), style = YuyuType.tag, color = colors.ink3)
                    }
                    YuyuSwitch(
                        checked = collab.acceptHandoffs,
                        enabled = isOnline,
                        onCheckedChange = { onUpdateCollab(collab.copy(acceptHandoffs = it)) },
                        decorative = true,
                    )
                }
            }
        }

        // Handoff exceptions (when Private Bot is enabled)
        if (collab.isPrivate && otherBots.isNotEmpty()) {
            BotFormSectionCard(
                title = YuyuStrings.t("Handoff exceptions"),
                footer = YuyuStrings.tf("Bots selected here may still hand work to %@ when you ask them directly.", bot.name),
            ) {
                otherBots.forEachIndexed { idx, other ->
                    val isException = other.id in collab.exceptions
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = isOnline) {
                                val next = if (isException) collab.exceptions - other.id else collab.exceptions + other.id
                                onUpdateCollab(collab.copy(exceptions = next))
                            }
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        BotAvatarView(avatar = other.avatar, name = other.name, size = 28.dp, botId = other.id, host = host)
                        Text(
                            text = other.name,
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        if (isException) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                        }
                    }
                    if (idx < otherBots.lastIndex) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                }
            }
        }

        // Recent handoffs
        if (recentHandoffs.isNotEmpty()) {
            BotFormSectionCard(title = YuyuStrings.t("Recent handoffs")) {
                recentHandoffs.take(10).forEachIndexed { idx, ho ->
                    val linkedRequest = resolveLinkedHandoffRequest(hostState.botRequests, ho.id)
                    val status = resolveEffectiveHandoffStatus(
                        entryStatus = BotHandoffEntry.Status.SENT,
                        liveHandoff = ho,
                        linkedRequest = linkedRequest,
                        result = ho.summary ?: ho.error,
                    )
                    val (statusFg, statusBg) = when {
                        ho.reassignedTo != null -> colors.ink3 to colors.subtle
                        status.waitsForUser -> colors.att to colors.attTint
                        status == BotRequestStatus.Running -> colors.att to colors.attTint
                        status == BotRequestStatus.Delivered -> colors.success to colors.successTint
                        status == BotRequestStatus.Failed -> colors.dangerStrong to colors.dangerTint
                        else -> colors.ink3 to colors.subtle
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = ho.title.ifBlank { YuyuStrings.t("Handoff") },
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(text = BotV2Labels.formatRelativeTime(ho.createdAt), style = YuyuType.tag, color = colors.ink3)
                        }
                        BotMiniTag(
                            text = when {
                                ho.reassignedTo != null -> YuyuStrings.t("Reassigned")
                                status.waitsForUser && linkedRequest?.isCutOff == true -> YuyuStrings.t("Interrupted")
                                status.waitsForUser -> YuyuStrings.t("Needs you")
                                else -> BotV2Labels.requestStatusLabel(status)
                            },
                            fg = statusFg,
                            bg = statusBg,
                        )
                    }
                    if (idx < minOf(recentHandoffs.lastIndex, 9)) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                }
            }
        }
    }
}

@Composable
private fun BotSwitchRow(
    title: String,
    checked: Boolean,
    enabled: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .kettuSwitchRow(
                checked = checked,
                enabled = enabled,
                onCheckedChange = onCheckedChange,
            )
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = title,
            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
        YuyuSwitch(checked = checked, enabled = enabled, onCheckedChange = onCheckedChange, decorative = true)
    }
}

/** 同时运行会话数可选档位（与桌面端保持一致）。 */
internal val BOT_CONCURRENT_CHOICES: List<Int> = listOf(1, 2, 3, 4, 5, 6, 8, 10)

/** 每日无人值守派发上限可选档位（与桌面端保持一致）。 */
internal val BOT_DAILY_CHOICES: List<Int> = listOf(10, 20, 50, 100, 200, 500)

/** 无人值守来回唤醒次数可选档位（与桌面端保持一致）。 */
internal val BOT_UNATTENDED_ROUND_CHOICES: List<Int> = listOf(5, 10, 20, 50)

/**
 * 组合可选限额下拉选项：首项始终为 `null`（无限制），后续为升序去重档位；
 * 若当前值不在默认预设中也会合并保留，防止自定义值在菜单中丢失。
 */
internal fun botLimitChoicesWithCurrent(presets: List<Int>, current: Int?): List<Int?> {
    val numeric = if (current == null || current in presets) {
        presets
    } else {
        (presets + current).sorted()
    }
    return listOf<Int?>(null) + numeric
}

/** 格式化 Bot 触发会话单次时长上限文本（与定时任务时限格式一致）。 */
internal fun formatBotTimeLimitMinutes(minutes: Int): String = when {
    minutes == 60 -> YuyuStrings.t("1 hour")
    minutes > 0 && minutes % 60 == 0 -> YuyuStrings.tf("%lld hours", (minutes / 60).toLong())
    else -> YuyuStrings.tf("%lld minutes", minutes.toLong())
}

/** 可选防跑飞限额配置行：首项提供「无限制（null）」，支持下拉选择预设档位。 */
@Composable
private fun BotOptionalLimitRow(
    title: String,
    hint: String,
    value: Int?,
    choices: List<Int?>,
    formatValue: (Int?) -> String,
    enabled: Boolean,
    onChange: (Int?) -> Unit,
) {
    val colors = Palette.colors
    var menuOpen by remember { mutableStateOf(false) }

    Box {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(enabled = enabled) { menuOpen = true }
                .padding(horizontal = 14.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                    color = colors.ink,
                )
                Text(
                    text = hint,
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = formatValue(value),
                    style = YuyuType.facts.copy(
                        fontWeight = if (value == null) FontWeight.Normal else FontWeight.Medium,
                    ),
                    color = if (value == null) colors.ink3 else colors.ink,
                    maxLines = 1,
                )
                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
            }
        }
        DropdownMenu(
            expanded = menuOpen,
            onDismissRequest = { menuOpen = false },
            containerColor = colors.raised,
        ) {
            choices.forEach { choice ->
                val selected = choice == value
                DropdownMenuItem(
                    text = {
                        Text(
                            text = formatValue(choice),
                            style = YuyuType.facts.copy(
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            ),
                            color = colors.ink,
                        )
                    },
                    trailingIcon = if (selected) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        menuOpen = false
                        if (choice != value) {
                            onChange(choice)
                        }
                    },
                )
            }
        }
    }
}

// ============================================================================
// BotAddResourceSheet (Projects, Folders via bots.checkFolder, Whole Computer, Managed SSH)
// ============================================================================

private enum class ResourcePickerKind { Project, Folder, Computer, Ssh }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotAddResourceSheet(
    host: HostModel,
    existingGrants: List<BotGrant>,
    onAdd: (BotGrant) -> Unit,
    onDismiss: () -> Unit,
    onSshExecution: ((BotGrant.Ssh, ManagedSshServer) -> Unit)? = null,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    val targets = hostState.botTargets
    val sshServers: List<ManagedSshServer> = hostState.sshServers

    LaunchedEffect(host.id) {
        host.refreshBotTargets()
        host.refreshSshServers()
    }

    var kind by remember { mutableStateOf(ResourcePickerKind.Project) }
    var level by remember { mutableStateOf(BotGrantLevel.COMMANDS) }
    var sshLevel by remember { mutableStateOf(BotSshGrantLevel.READ) }
    var folderHostId by remember(targets) { mutableStateOf<String?>(null) }
    var folderPath by remember { mutableStateOf("") }
    var checkingFolder by remember { mutableStateOf(false) }
    var folderError by remember { mutableStateOf<String?>(null) }

    val existingIds = remember(existingGrants) { existingGrants.map { it.id }.toSet() }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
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
                    text = YuyuStrings.t("Add resource"),
                    style = YuyuType.navTitle.copy(fontSize = 17.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            YuyuSegmentedControl(
                options = listOf(
                    ResourcePickerKind.Project to YuyuStrings.t("Project"),
                    ResourcePickerKind.Folder to YuyuStrings.t("Folder"),
                    ResourcePickerKind.Computer to YuyuStrings.t("Computer"),
                    ResourcePickerKind.Ssh to "SSH",
                ),
                selected = kind,
                onSelect = {
                    kind = it
                    folderError = null
                },
                modifier = Modifier.fillMaxWidth(),
            )

            // Level picker
            if (kind == ResourcePickerKind.Ssh) {
                YuyuSegmentedControl(
                    options = listOf(
                        BotSshGrantLevel.READ to BotV2Labels.sshLevelLabel(BotSshGrantLevel.READ),
                        BotSshGrantLevel.EXEC to BotV2Labels.sshLevelLabel(BotSshGrantLevel.EXEC),
                    ),
                    selected = sshLevel,
                    onSelect = { sshLevel = it },
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                YuyuSegmentedControl(
                    options = BotGrantLevel.entries.map { it to BotV2Labels.grantLevelLabel(it) },
                    selected = level,
                    onSelect = { level = it },
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            when (kind) {
                ResourcePickerKind.Project -> {
                    val allProjects = targets.flatMap { t ->
                        t.projects.map { p -> Triple(t, p.path, p.name.ifBlank { p.path.substringAfterLast('/') }) }
                    }
                    if (allProjects.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("No projects registered on connected computers."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    } else {
                        BotFormSectionCard {
                            allProjects.forEachIndexed { idx, (target, path, pName) ->
                                val candidate = BotGrant.Project(
                                    hostId = if (target.isSelf) null else target.hostId,
                                    hostName = target.name,
                                    path = path,
                                    name = pName,
                                    level = level,
                                )
                                val added = candidate.id in existingIds
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onAdd(candidate) }
                                        .padding(horizontal = 14.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Branch, size = 16.dp, tint = colors.ink2)
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = pName, style = YuyuType.facts.copy(fontWeight = FontWeight.Medium), color = colors.ink)
                                        Text(text = "${target.name} · ${BotV2Labels.shortenGrantPath(path)}", style = YuyuType.tag, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    if (added) {
                                        YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                    }
                                }
                                if (idx < allProjects.lastIndex) {
                                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                }
                            }
                        }
                    }
                }

                ResourcePickerKind.Folder -> {
                    if (targets.size > 1) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            targets.forEach { t ->
                                val tid = if (t.isSelf) null else t.hostId
                                val selected = folderHostId == tid
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(if (selected) colors.control else colors.card)
                                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                                        .clickable { folderHostId = tid }
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                ) {
                                    Text(
                                        text = t.name,
                                        style = YuyuType.tag,
                                        color = if (selected) colors.onFill else colors.ink2,
                                    )
                                }
                            }
                        }
                    }
                    BotInlineField(
                        value = folderPath,
                        onValueChange = {
                            folderPath = it
                            folderError = null
                        },
                        placeholder = "/Users/you/notes",
                        mono = true,
                    )
                    if (!folderError.isNullOrBlank()) {
                        Text(text = folderError!!, style = YuyuType.tag, color = colors.dangerStrong)
                    }
                    YuyuButton(
                        text = if (checkingFolder) YuyuStrings.t("Checking…") else YuyuStrings.t("Add folder"),
                        style = YuyuButtonStyle.Primary,
                        enabled = folderPath.trim().isNotEmpty() && !checkingFolder,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            val trimmed = folderPath.trim()
                            checkingFolder = true
                            folderError = null
                            scope.launch {
                                host.checkBotFolder(folderHostId, trimmed)
                                    .onSuccess { res ->
                                        checkingFolder = false
                                        when (res) {
                                            is BotCheckFolderResult.Ok -> {
                                                val hName = targets.firstOrNull { (if (it.isSelf) null else it.hostId) == folderHostId }?.name
                                                    ?: hostState.name
                                                onAdd(
                                                    BotGrant.Folder(
                                                        hostId = folderHostId,
                                                        hostName = hName,
                                                        path = res.path,
                                                        name = res.name.ifBlank { null },
                                                        level = level,
                                                    ),
                                                )
                                            }
                                            is BotCheckFolderResult.Denied -> {
                                                folderError = res.reason.ifBlank { YuyuStrings.t("Folder cannot be added.") }
                                            }
                                        }
                                    }
                                    .onFailure { err ->
                                        checkingFolder = false
                                        folderError = err.message ?: YuyuStrings.t("Check failed")
                                    }
                            }
                        },
                    )
                }

                ResourcePickerKind.Computer -> {
                    BotFormSectionCard {
                        targets.forEachIndexed { idx, target ->
                            val candidate = BotGrant.Computer(
                                hostId = if (target.isSelf) null else target.hostId,
                                hostName = target.name,
                                level = level,
                            )
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onAdd(candidate) }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                HostSystemIcon(system = target.platform, size = 17.dp, tint = colors.ink2)
                                Text(
                                    text = target.name,
                                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                if (candidate.id in existingIds) {
                                    YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                }
                            }
                            if (idx < targets.lastIndex) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            }
                        }
                    }
                }

                ResourcePickerKind.Ssh -> {
                    if (sshServers.isEmpty()) {
                        Text(
                            text = YuyuStrings.t("No Managed SSH servers configured on this computer."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    } else {
                        BotFormSectionCard {
                            sshServers.forEachIndexed { idx, srv ->
                                val candidate = BotGrant.Ssh(
                                    serverId = srv.id,
                                    name = srv.alias.ifBlank { srv.endpoint },
                                    level = sshLevel,
                                )
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            if (candidate.level == BotSshGrantLevel.EXEC && onSshExecution != null) {
                                                onSshExecution(candidate, srv)
                                            } else onAdd(candidate)
                                        }
                                        .padding(horizontal = 14.dp, vertical = 11.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    YuyuIconView(
                                        icon = YuyuIcon.Server,
                                        size = 16.dp,
                                        tint = if (srv.tier == ManagedSshServer.Tier.PRODUCTION) colors.dangerStrong else colors.ink2,
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = visibleRequestSingleLine(srv.name?.takeIf { it.isNotBlank() } ?: srv.alias.ifBlank { srv.endpoint }),
                                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                            color = colors.ink,
                                        )
                                        Text(
                                            text = visibleRequestSingleLine(srv.endpoint),
                                            style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                                            color = colors.ink3,
                                        )
                                    }
                                    if (srv.tier == ManagedSshServer.Tier.PRODUCTION) {
                                        BotMiniTag(
                                            text = YuyuStrings.t("Production"),
                                            fg = colors.dangerStrong,
                                            bg = colors.dangerTint,
                                        )
                                    }
                                    if (candidate.id in existingIds) {
                                        YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                                    }
                                }
                                if (idx < sshServers.lastIndex) {
                                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

internal fun botSettingsChannelSubtitle(
    channel: BotChannelView,
    botId: String,
    isPrivate: Boolean,
    connected: Boolean,
): String {
    val conn = channel.connection(botId)
    if (conn?.conflict == true) return YuyuStrings.t("Credential conflict")
    val base = when {
        conn?.identity != null -> conn.identity!!.label
        connected -> YuyuStrings.t("Connected")
        else -> YuyuStrings.t("Not connected")
    }
    if (!connected || !isPrivate) return base
    val hears = channel.takesPrivateChats(botId)
    return if (hears) "$base · ${YuyuStrings.t("only you")}" else YuyuStrings.t("Off, private")
}
