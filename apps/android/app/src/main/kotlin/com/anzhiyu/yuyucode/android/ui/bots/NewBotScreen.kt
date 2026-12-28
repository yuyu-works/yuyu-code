package com.anzhiyu.yuyucode.android.ui.bots
import com.anzhiyu.yuyucode.android.ui.common.ModelMenuText
import com.anzhiyu.yuyucode.android.ui.common.ModelWithOrigin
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.sshTargets
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.ModelLabel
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
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.bottomSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.requests.BotGrantLookup
import com.anzhiyu.yuyucode.android.ui.requests.formatBotGrantDialogTarget
import com.anzhiyu.yuyucode.android.ui.requests.resolveBotGrantDisplay
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.filterEffectiveOnlineHosts
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.client.answerBotChange
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotDraft
import com.anzhiyu.yuyucode.kit.model.BotExampleSpec
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotLimits
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.menuAgents

internal enum class BotOriginStatus { OPEN, EXPIRED, HANDLED, UNKNOWN, OFFLINE }

internal fun botOriginStatus(entryId: String, entry: ThreadEntry?): BotOriginStatus {
    val card = (entry as? ThreadEntry.BotChange)?.entry
    if (card == null || card.id != entryId || card.action != BotChangeEntry.Action.CREATE) {
        return BotOriginStatus.UNKNOWN
    }
    return when (card.outcome) {
        null -> BotOriginStatus.OPEN
        BotChangeEntry.Outcome.Expired -> BotOriginStatus.EXPIRED
        else -> BotOriginStatus.HANDLED
    }
}

internal suspend fun HostClient.botOriginStatus(sessionId: String, entryId: String): BotOriginStatus =
    botOriginStatus(entryId, ThreadEntry.fromJson(entry(sessionId, entryId)))

internal suspend fun createAndOpenBot(
    prefill: NewBotPrefill?,
    initialHostId: String?,
    homeId: String,
    checkOrigin: suspend (String, String, String) -> BotOriginStatus,
    create: suspend () -> Result<String>,
    launchAction: (suspend () -> Unit) -> Job,
    answer: suspend (BotChangeOriginAnswer) -> Unit,
    onCreated: (String, String) -> Unit,
): Result<String> {
    val originId = resolveBotChangeAnswerHostId(prefill, initialHostId)
    var reply = false
    if (originId != null && prefill != null) {
        val status = try {
            checkOrigin(originId, requireNotNull(prefill.changeSessionId), requireNotNull(prefill.changeRequestId))
        } catch (_: Exception) {
            currentCoroutineContext().ensureActive()
            BotOriginStatus.UNKNOWN
        }
        when (status) {
            BotOriginStatus.OPEN, BotOriginStatus.OFFLINE -> reply = true
            BotOriginStatus.EXPIRED -> Unit
            BotOriginStatus.HANDLED -> return Result.failure(IllegalStateException(YuyuNewBotText.cardAlreadyHandled()))
            BotOriginStatus.UNKNOWN -> return Result.failure(IllegalStateException(YuyuNewBotText.cannotCheckCard()))
        }
    }
    return create().onSuccess { id ->
        val origin = if (reply) resolveBotChangeOriginAnswer(prefill, initialHostId, homeId, id) else null
        onCreated(homeId, id)
        if (origin != null) {
            launchAction {
                try {
                    answer(origin)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // The Bot already exists. A lost reply must never invite another creation.
                }
            }
        }
    }
}

/**
 * Push-style Bot creation wizard matching iOS `NewBotPage.swift`:
 * - Top `Examples` menu with 3 built-in starter templates (`BotExampleSpec.ALL`)
 * - Avatar picker (`BotAvatarPickerSheet`), Home computer picker, name / `@handle` / summary
 * - Agent, model, default chat level, initial resources (`BotAddResourceSheet`), and `ROLE.md`
 * - Supports `bot_change` `"Edit first"` prefill and confirms the card upon creation
 */
@Composable
fun NewBotScreen(
    app: AppModel,
    initialHostId: String?,
    prefill: NewBotPrefill?,
    onCreated: (hostId: String, botId: String) -> Unit,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val appState by app.state.collectAsState()

    val allHostPairs = collectKeyedHostStates(appState.hosts)
    val onlineHostPairs = remember(allHostPairs) {
        filterEffectiveOnlineHosts(
            hostStates = allHostPairs,
            hostIdOf = HostModel::id,
        )
    }
    val onlineHostIds = remember(onlineHostPairs) { onlineHostPairs.map { it.first.id }.toSet() }
    val hostChoices = remember(allHostPairs, onlineHostIds) {
        allHostPairs.map { (candidate, st) ->
            NewBotHostChoice(
                id = candidate.id,
                name = st.name.ifBlank { candidate.knownHost.name.ifBlank { candidate.id } },
                online = candidate.id in onlineHostIds,
            )
        }
    }

    var avatar by remember(prefill) { mutableStateOf(prefill?.avatar ?: BotAvatar.DEFAULT) }
    var name by remember(prefill) { mutableStateOf(prefill?.name.orEmpty()) }
    var handle by remember(prefill) { mutableStateOf(prefill?.handle.orEmpty()) }
    var description by remember(prefill) { mutableStateOf(prefill?.description.orEmpty()) }
    var roleMarkdown by remember(prefill) { mutableStateOf(prefill?.roleMarkdown.orEmpty()) }
    var limits by remember { mutableStateOf(BotLimits.STANDARD) }
    var model by remember(prefill) { mutableStateOf(prefill?.model.orEmpty()) }
    var effort by remember(prefill) { mutableStateOf(prefill?.effort.orEmpty()) }
    var addResourceOpen by remember { mutableStateOf(false) }
    val accessSwitchRef = remember { arrayOf<(String) -> Unit>({}) }

    val homeSelection = rememberNewBotHomeSelection(
        initialHostId = initialHostId,
        hosts = hostChoices,
        onHomeComputerSwitched = { _, toHostId, _, _ ->
            model = ""
            effort = ""
            addResourceOpen = false
            accessSwitchRef[0](toHostId)
        },
    )
    val selectedHostId = homeSelection.selectedHostId
    val latestHomeId by rememberUpdatedState(selectedHostId)
    var creating by remember { mutableStateOf(false) }
    val verificationEnabled by app.lock.confirmFullAccess.collectAsState()
    val host: HostModel? = remember(appState.hosts, selectedHostId) {
        selectedHostId?.let { app.hostById(it) }
    }
    val hostState = host?.let { target ->
        allHostPairs.firstOrNull { it.first.id == target.id }?.second
            ?: key(target.id, target.state) { target.state.collectAsState().value }
    }
    val online = hostState?.linkVisual == HostLinkVisual.Online
    val directory = rememberBotSshDirectory(host?.id, online, hostState?.sshServersRevision ?: 0L) {
        host?.refreshSshServers()?.isSuccess == true
    }
    val latestDirectory by rememberUpdatedState(directory)
    val accessState = rememberNewBotFullAccessState(
        prefillKey = prefill,
        currentHostId = selectedHostId,
        initialGrants = prefill?.grants.orEmpty(),
        initialDefaultChatLevel = prefill?.defaultChatLevel ?: BotGrantLevel.COMMANDS,
        verificationEnabled = verificationEnabled,
        sshStatus = directory.status,
        sshServers = {
            if (directory.status == SshStatus.READY && host != null && host.isOnline) {
                host.state.value.sshServers
            } else emptyList()
        },
        creating = { creating },
    )
    accessSwitchRef[0] = { toHostId -> accessState.onHomeComputerSwitched(toHostId) }
    val latestAccess by rememberUpdatedState(accessState)
    val grants = accessState.grants
    val servers = hostState?.sshServers.orEmpty()
    val unresolved = grants.filterIsInstance<BotGrant.Ssh>().firstOrNull {
        directory.status.forServer(servers, it.serverId, selectedHostId) != SshStatus.READY
    }
    val shownSsh = if (unresolved == null) grants.sshTargets(selectedHostId, servers) else null
    val defaultChatLevel = accessState.defaultChatLevel
    val grantLookup = remember(hostState, appState.hosts) {
        BotGrantLookup.from(hostState, appState.hosts)
    }

    LaunchedEffect(host?.id) {
        if (host != null && host.isOnline) {
            host.refreshAgentOptions()
            host.refreshBotTargets()
        }
    }

    val availableAgents = remember(hostState?.agents) {
        val raw = hostState?.agents.orEmpty()
        val listed = raw.menuAgents()
        if (listed.isNotEmpty()) listed else raw
    }
    val availableAgentIds = remember(availableAgents) { availableAgents.map { it.id } }
    val agentSelection = rememberNewBotAgentSelection(
        prefillKey = prefill,
        prefillAgentId = prefill?.agentId,
        selectedHostId = selectedHostId,
        availableAgentIds = availableAgentIds,
        onAgentChanged = {
            model = ""
            effort = ""
        },
    )
    val agentId = agentSelection.agentId

    var examplesMenuOpen by remember { mutableStateOf(false) }
    var hostMenuOpen by remember { mutableStateOf(false) }
    var agentMenuOpen by remember { mutableStateOf(false) }
    var modelMenuOpen by remember { mutableStateOf(false) }
    var levelMenuOpen by remember { mutableStateOf(false) }
    var avatarPickerOpen by remember { mutableStateOf(false) }

    var error by remember { mutableStateOf<String?>(null) }

    fun applyExample(spec: BotExampleSpec) {
        if (creating) return
        avatar = spec.avatar
        name = BotV2Labels.exampleTitle(spec)
        handle = spec.defaultHandle
        description = BotV2Labels.exampleSubtitle(spec)
        roleMarkdown = BotV2Labels.exampleRoleMarkdown(spec)
        accessState.setChatLevel(spec.defaultChatLevel)
        limits = spec.limits
    }

    val agentEntry = remember(hostState?.agentOptions, agentId) {
        hostState?.agentOptions?.firstOrNull { it.agentId == agentId }
    }
    val modelChoices = remember(hostState?.agentOptions, hostState?.providers, hostState?.agentProviders, agentId) {
        hostState?.selectableModels(agentId).orEmpty()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        // Top bar with Examples menu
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
                Text(
                    text = YuyuStrings.t("New Bot"),
                    style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                Box {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .alpha(if (creating) 0.4f else 1f)
                            .clickable(enabled = !creating) { examplesMenuOpen = true }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Sparkles, size = 14.dp, tint = colors.control)
                        Text(
                            text = YuyuStrings.t("Examples"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                        )
                    }
                    DropdownMenu(
                        expanded = examplesMenuOpen,
                        onDismissRequest = { examplesMenuOpen = false },
                        containerColor = colors.raised,
                    ) {
                        BotExampleSpec.ALL.forEach { spec ->
                            DropdownMenuItem(
                                text = {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        BotAvatarView(
                                            avatar = spec.avatar,
                                            name = BotV2Labels.exampleTitle(spec),
                                            size = 28.dp,
                                        )
                                        Column {
                                            Text(
                                                text = BotV2Labels.exampleTitle(spec),
                                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                                color = colors.ink,
                                            )
                                            Text(
                                                text = "@${spec.defaultHandle}",
                                                style = YuyuType.tag.copy(fontFamily = YuyuMonoFont),
                                                color = colors.ink3,
                                            )
                                        }
                                    }
                                },
                                onClick = {
                                    examplesMenuOpen = false
                                    applyExample(spec)
                                },
                            )
                        }
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Identity header (Avatar + Name + Handle + Summary)
            item(key = "newbot_identity") {
                BotFormSectionCard(title = YuyuStrings.t("Identity")) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(16.dp))
                                    .clickable { avatarPickerOpen = true },
                            ) {
                                BotAvatarView(
                                    avatar = avatar,
                                    name = name.ifBlank { "B" },
                                    size = 58.dp,
                                )
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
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
                        BotInlineField(
                            value = description,
                            onValueChange = { description = it.take(200) },
                            placeholder = YuyuStrings.t("Short description (optional)"),
                        )
                    }
                }
            }

            // Home computer selector (when 2+ hosts exist, current host is offline, or a fallback switch occurred)
            if ((appState.hosts.size > 1 || homeSelection.homeSwitchedNotice != null || host?.isOnline == false) && host != null) {
                val canSwitchHost = !creating && onlineHostPairs.any { it.first.id != host.id }
                item(key = "newbot_host") {
                    BotFormSectionCard(title = YuyuStrings.t("Home computer")) {
                        Box {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = canSwitchHost) { hostMenuOpen = true }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                HostSystemIcon(
                                    system = hostState?.platform ?: "darwin",
                                    size = 17.dp,
                                    tint = colors.ink2,
                                )
                                Text(
                                    text = formatNewBotHomeLabel(hostState?.name, host.id),
                                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (canSwitchHost) {
                                    YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                                }
                            }
                            DropdownMenu(
                                expanded = hostMenuOpen,
                                onDismissRequest = { hostMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                onlineHostPairs.forEach { (candidate, st) ->
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                text = formatNewBotHomeLabel(
                                                    st.name.ifBlank { candidate.knownHost.name },
                                                    candidate.id,
                                                ),
                                                style = YuyuType.facts,
                                                color = colors.ink,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        },
                                        trailingIcon = if (candidate.id == host.id) {
                                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                        } else null,
                                        onClick = {
                                            if (creating) return@DropdownMenuItem
                                            homeSelection.selectHost(
                                                candidate.id,
                                                st.name.ifBlank { candidate.knownHost.name.ifBlank { candidate.id } },
                                            )
                                            hostMenuOpen = false
                                        },
                                    )
                                }
                            }
                        }
                        if (!host.isOnline) {
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(
                                    icon = YuyuIcon.Alert,
                                    size = 15.dp,
                                    tint = colors.ink3,
                                )
                                Text(
                                    text = YuyuStrings.t("Computer is offline"),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                        homeSelection.homeSwitchedNotice?.let { notice ->
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(colors.warningTint)
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(
                                    icon = YuyuIcon.Alert,
                                    size = 15.dp,
                                    tint = colors.warning,
                                    modifier = Modifier.padding(top = 2.dp),
                                )
                                Text(
                                    text = YuyuNewBotText.homeComputerSwitched(notice.fromName, notice.toName),
                                    style = YuyuType.tag,
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }
            }

            // Agent, Model, Default Chat Level
            item(key = "newbot_engine") {
                BotFormSectionCard(title = YuyuStrings.t("Default agent & level")) {
                    // Agent row
                    Box {
                        val agentName = availableAgents.firstOrNull { it.id == agentId }?.name ?: agentId
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = availableAgents.isNotEmpty()) { agentMenuOpen = true }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            AgentMark(agentId = agentId, size = 18.dp)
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
                                    trailingIcon = if (a.id == agentId) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        agentSelection.selectAgent(a.id)
                                        agentMenuOpen = false
                                    },
                                )
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                    // Model row
                    Box {
                        val modelDisplay = hostState?.modelLabel(agentId, model)
                            ?: ModelLabel(null, AgentProviderRouting.formatModelChoiceLabel(model) ?: YuyuStrings.t("Agent default"))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = modelChoices.isNotEmpty()) { modelMenuOpen = true }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(text = YuyuStrings.t("Model"), style = YuyuType.facts, color = colors.ink3)
                            Spacer(Modifier.weight(1f))
                            ModelWithOrigin(
                                origin = modelDisplay.origin,
                                name = modelDisplay.name,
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
                                trailingIcon = if (model.isBlank()) {
                                    { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                } else null,
                                onClick = {
                                    model = ""
                                    effort = ""
                                    modelMenuOpen = false
                                },
                            )
                            modelChoices.forEach { ch ->
                                DropdownMenuItem(
                                    text = { ModelMenuText(ch) },
                                    trailingIcon = if (ch.value == model) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        model = ch.value
                                        val nextEffort = hostState?.selectableEffortOption(agentId, ch.value)
                                        if (
                                            effort.isNotBlank() &&
                                            (nextEffort == null || nextEffort.choices.orEmpty().none { it.value == effort })
                                        ) {
                                            effort = ""
                                        }
                                        modelMenuOpen = false
                                    },
                                )
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

                    // Default chat level row
                    Box {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .alpha(if (creating) 0.4f else 1f)
                                .clickable(enabled = !creating) { levelMenuOpen = true }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(text = YuyuStrings.t("Default chat level"), style = YuyuType.facts, color = colors.ink3)
                            Spacer(Modifier.weight(1f))
                            BotGrantLevelPill(defaultChatLevel)
                            YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                        }
                        DropdownMenu(
                            expanded = levelMenuOpen,
                            onDismissRequest = { levelMenuOpen = false },
                            containerColor = colors.raised,
                        ) {
                            BotGrantLevel.entries.forEach { lvl ->
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text(
                                                text = BotV2Labels.grantLevelLabel(lvl),
                                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                                color = if (lvl == BotGrantLevel.FULL) colors.dangerStrong else colors.ink,
                                            )
                                            Text(
                                                text = BotV2Labels.grantLevelSummary(lvl),
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                            )
                                        }
                                    },
                                    trailingIcon = if (lvl == defaultChatLevel) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        levelMenuOpen = false
                                        if (lvl == BotGrantLevel.FULL && defaultChatLevel != BotGrantLevel.FULL) {
                                            accessState.confirmFullChatLevelPrompt()
                                        } else {
                                            accessState.setChatLevel(lvl)
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // Initial resources
            item(key = "newbot_resources") {
                BotFormSectionCard(
                    title = YuyuStrings.t("Resources"),
                    headerTrailing = if (host != null && host.isOnline) {
                        {
                            Text(
                                text = YuyuStrings.t("+ Add"),
                                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.control,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .alpha(if (creating) 0.4f else 1f)
                                    .clickable(enabled = !creating) { addResourceOpen = true }
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    } else null,
                ) {
                    if (grants.isEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .alpha(if (creating) 0.4f else 1f)
                                .clickable(enabled = !creating && host?.isOnline == true) { addResourceOpen = true }
                                .padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.PlusCircle, size = 17.dp, tint = colors.control)
                            Text(
                                text = YuyuStrings.t("Add projects, folders, computers, or SSH servers"),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    } else {
                        grants.forEachIndexed { idx, grant ->
                            val display = resolveBotGrantDisplay(grant, grantLookup)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(
                                    icon = BotV2Labels.grantKindIcon(grant),
                                    size = 16.dp,
                                    tint = colors.ink2,
                                    modifier = Modifier.padding(top = 2.dp),
                                )
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(
                                        text = display.title,
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.ink,
                                        softWrap = true,
                                    )
                                    val sub = display.detail ?: when (grant) {
                                        is BotGrant.Ssh -> YuyuStrings.t("Managed SSH server")
                                        is BotGrant.McpTool -> YuyuStrings.t("Always allowed for this Bot")
                                        else -> null
                                    }
                                    if (!sub.isNullOrBlank()) {
                                        Text(
                                            text = sub,
                                            style = YuyuType.code.copy(fontSize = 11.5.sp),
                                            color = colors.ink3,
                                            softWrap = true,
                                        )
                                    }
                                }
                                when (grant) {
                                    is BotGrant.Ssh -> BotSshLevelPill(grant.level)
                                    is BotGrant.Project -> BotGrantLevelPill(grant.level)
                                    is BotGrant.Folder -> BotGrantLevelPill(grant.level)
                                    is BotGrant.Computer -> BotGrantLevelPill(grant.level)
                                    is BotGrant.McpTool -> BotMiniTag(
                                        text = YuyuStrings.t("Always allow"),
                                        fg = colors.control,
                                        bg = colors.controlTint,
                                    )
                                }
                                YuyuIconView(
                                    icon = YuyuIcon.Close,
                                    size = 15.dp,
                                    tint = colors.faint,
                                    modifier = Modifier
                                        .alpha(if (creating) 0.4f else 1f)
                                        .clickable(enabled = !creating) { accessState.removeGrant(grant.id) },
                                )
                            }
                            if (idx < grants.lastIndex) {
                                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            }
                        }
                    }
                }
            }

            // ROLE.md editor
            item(key = "newbot_role") {
                BotFormSectionCard(title = "ROLE.md") {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                    ) {
                        if (roleMarkdown.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("Instructions, responsibilities, and delivery rules for this Bot…"),
                                style = YuyuType.facts,
                                color = colors.faint,
                            )
                        }
                        BasicTextField(
                            value = roleMarkdown,
                            onValueChange = { roleMarkdown = it },
                            minLines = 5,
                            maxLines = 14,
                            textStyle = YuyuType.code.copy(fontSize = 13.sp, color = colors.ink),
                            cursorBrush = SolidColor(colors.control),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }

        // Bottom Create CTA
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .bottomSafeInsetPadding(minBottomWhenNoNavBar = 10.dp),
            color = colors.card,
            border = BorderStroke(0.5.dp, colors.line),
        ) {
            Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)) {
                if (unresolved != null) {
                    val status = directory.status.forServer(servers, unresolved.serverId, selectedHostId)
                    Text(
                        text = sshStatusMessage(status, visibleRequestSingleLine(unresolved.serverId)),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                    if (status == SshStatus.FAILED && online) {
                        TextButton(onClick = directory.retry) { Text(YuyuStrings.t("Retry")) }
                    }
                }
                error?.let { Text(text = it, style = YuyuType.facts, color = colors.dangerStrong) }
                YuyuButton(
                    text = if (creating) YuyuStrings.t("Creating…") else YuyuStrings.t("Create Bot"),
                    style = YuyuButtonStyle.Primary,
                    enabled = host != null && host.isOnline && name.trim().isNotEmpty() && !creating && shownSsh != null,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        if (creating || accessState.confirmFullChatLevel || accessState.pendingFullGrant != null) return@YuyuButton
                        val h = host ?: return@YuyuButton
                        val expectedSsh = shownSsh ?: return@YuyuButton
                        val verifyFull = verificationEnabled
                        creating = true
                        error = null
                        scope.launch {
                            val answeringChange = !prefill?.changeSessionId.isNullOrBlank() &&
                                !prefill?.changeRequestId.isNullOrBlank()
                            val grantsFull = accessState.hasUnverifiedFullAccess
                            if (!h.answers.verifyAllow(allows = answeringChange, grantsFullAccess = grantsFull)) {
                                creating = false
                                return@launch
                            }
                            val draft = BotDraft(
                                name = name.trim(),
                                handle = handle.trim().takeIf { it.isNotEmpty() },
                                description = description.trim(),
                                avatar = avatar,
                                agentId = agentId,
                                model = model.trim().takeIf { it.isNotEmpty() },
                                effort = effort.trim().takeIf { it.isNotEmpty() },
                                grants = grants,
                                limits = limits,
                                roleMarkdown = roleMarkdown.trim(),
                                chatLevel = defaultChatLevel,
                            )
                            createAndOpenBot(
                                prefill = prefill,
                                initialHostId = initialHostId,
                                homeId = h.id,
                                checkOrigin = { hostId, sessionId, entryId ->
                                    val source = app.hostById(hostId)
                                    if (source?.isOnline == true) {
                                        source.client.botOriginStatus(sessionId, entryId)
                                    } else {
                                        source?.loadedThread(sessionId)?.let { thread ->
                                            botOriginStatus(entryId, thread.entries.firstOrNull { it.id == entryId })
                                        } ?: BotOriginStatus.OFFLINE
                                    }
                                },
                                create = {
                                    if (latestHomeId == h.id && app.hostById(h.id) === h && h.isOnline &&
                                        latestAccess.grants == draft.grants && latestAccess.defaultChatLevel == draft.chatLevel &&
                                        (expectedSsh.isEmpty() || latestDirectory.status == SshStatus.READY) &&
                                        expectedSsh == grants.sshTargets(h.id, h.state.value.sshServers) &&
                                        verifyFull == app.lock.confirmFullAccess.value
                                    ) {
                                        h.createBot(draft).map { it.id }
                                    } else {
                                        Result.failure(IllegalStateException(YuyuStrings.t("Failed to create Bot")))
                                    }
                                },
                                launchAction = app::launchPersistentAction,
                                answer = { origin ->
                                    app.hostById(origin.hostId)?.client?.answerBotChange(
                                        sessionId = origin.sessionId,
                                        entryId = origin.entryId,
                                        decision = origin.decision,
                                        createdBotId = origin.createdBotId,
                                    )
                                },
                                onCreated = onCreated,
                            ).onFailure { err ->
                                creating = false
                                error = err.message ?: YuyuStrings.t("Failed to create Bot")
                            }
                        }
                    },
                )
            }
        }
    }

    if (avatarPickerOpen) {
        BotAvatarPickerSheet(
            initialAvatar = avatar,
            botName = name.ifBlank { "B" },
            onPick = { avatar = it },
            onDismiss = { avatarPickerOpen = false },
        )
    }

    if (addResourceOpen && host != null && !creating && accessState.pendingFullGrant == null) {
        val sheetHostId = host.id
        BotAddResourceSheet(
            host = host,
            existingGrants = grants,
            onAdd = { added ->
                addResourceOpen = false
                accessState.requestAddGrant(added, expectedHostId = sheetHostId)
            },
            onSshExecution = { grant, server ->
                addResourceOpen = false
                scope.launch {
                    accessState.requestSshExecution(grant, sheetHostId, server) { app.lock.mayChooseFullAccess() }
                }
            },
            onDismiss = { addResourceOpen = false },
        )
    }

    if (accessState.confirmFullChatLevel) {
        val promptHostId = accessState.confirmFullChatLevelHostId
        val promptHostName = allHostPairs.firstOrNull { it.first.id == promptHostId }?.let { (candidate, st) ->
            st.name.takeIf { it.isNotBlank() } ?: candidate.knownHost.name.takeIf { it.isNotBlank() } ?: candidate.id
        } ?: promptHostId.orEmpty()
        AlertDialog(
            onDismissRequest = { accessState.dismissFullChatLevel() },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Grant Full access?"), style = YuyuType.navTitle, color = colors.dangerStrong) },
            text = {
                Text(
                    text = YuyuNewBotText.fullChatLevelConfirmation(promptHostName),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(onClick = { accessState.dismissFullChatLevel() }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val expectedHostId = promptHostId
                        scope.launch {
                            if (!app.lock.mayChooseFullAccess()) return@launch
                            accessState.confirmFullChatLevelAccess(expectedHostId)
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Grant Full access"), color = colors.dangerStrong)
                }
            },
        )
    }

    accessState.pendingFullGrantPrompt?.let { pending ->
        val target = pending.grant
        val ssh = target as? BotGrant.Ssh
        val promptHostState = allHostPairs.firstOrNull { it.first.id == pending.hostId }?.second
        val promptLookup = remember(promptHostState, appState.hosts) {
            BotGrantLookup.from(promptHostState, appState.hosts)
        }
        val botLabel = visibleRequestSingleLine(name.trim().ifBlank { YuyuStrings.t("Bot") })
        val status = accessState.pendingSshStatus
        val message = if (status != null && status != SshStatus.READY) {
            sshStatusMessage(status, accessState.pendingSshLabel.orEmpty())
        } else if (ssh != null) {
            val resource = accessState.pendingSshLabel
            val computer = formatNewBotHomeLabel(promptHostState?.name, pending.hostId.orEmpty())
            "$botLabel · $computer\n$resource\n" + BotV2Labels.sshLevelSummary(ssh.level)
        } else {
            YuyuStrings.tf(
                "%@ will be able to edit files and run commands in “%@” without asking for confirmation each step.",
                botLabel,
                formatBotGrantDialogTarget(target, promptLookup),
            )
        }
        AlertDialog(
            onDismissRequest = { accessState.dismissCurrentPendingGrant() },
            containerColor = colors.card,
            title = {
                Text(
                    if (ssh != null) YuyuStrings.t("SSH access") else YuyuStrings.t("Grant Full access?"),
                    style = YuyuType.navTitle,
                    color = colors.dangerStrong,
                )
            },
            text = { Text(message, style = YuyuType.body, color = colors.ink2) },
            dismissButton = {
                TextButton(onClick = { accessState.dismissCurrentPendingGrant() }) {
                    Text(YuyuStrings.t(if (status == SshStatus.MISSING) "Remove" else "Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                if (status == SshStatus.FAILED) {
                    TextButton(onClick = directory.retry, enabled = online) { Text(YuyuStrings.t("Retry")) }
                } else if (status == SshStatus.MISSING) {
                    TextButton(onClick = {
                        accessState.dismissCurrentPendingGrant()
                        addResourceOpen = true
                    }) { Text(YuyuStrings.t("Choose another server")) }
                } else if (status != SshStatus.LOADING) {
                    TextButton(
                        onClick = {
                            val expectedHostId = pending.hostId
                            val expectedGrantId = pending.grant.id
                            scope.launch {
                                if (!app.lock.mayChooseFullAccess()) return@launch
                                accessState.confirmCurrentPendingGrant(expectedHostId, expectedGrantId)
                            }
                        },
                    ) {
                        Text(
                            if (ssh != null) YuyuStrings.t("Allow") else YuyuStrings.t("Grant Full access"),
                            color = colors.dangerStrong,
                        )
                    }
                }
            },
        )
    }
}

private fun sshStatusMessage(status: SshStatus, serverId: String): String = when (status) {
    SshStatus.LOADING -> YuyuStrings.t("Loading server details…")
    SshStatus.FAILED -> YuyuStrings.t("Could not load SSH server details.")
    SshStatus.MISSING -> YuyuStrings.tf("SSH server %@ was not found on this computer.", serverId)
    SshStatus.READY -> ""
}

@Composable
internal fun BotInlineField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    mono: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.subtle)
            .padding(horizontal = 11.dp, vertical = 9.dp),
    ) {
        if (value.isEmpty()) {
            Text(
                text = placeholder,
                style = if (mono) YuyuType.code.copy(fontSize = 13.sp) else YuyuType.facts,
                color = colors.faint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = (if (mono) YuyuType.code.copy(fontSize = 13.sp) else YuyuType.facts).copy(color = colors.ink),
            cursorBrush = SolidColor(colors.control),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
