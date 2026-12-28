package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.kit.model.BotDispatchParams
import com.anzhiyu.yuyucode.kit.model.BotDispatchTargetOption
import com.anzhiyu.yuyucode.kit.model.BotPermissionCapInfo
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotTargetAuthorization
import com.anzhiyu.yuyucode.kit.model.BotView

/**
 * Cross-host Quick Dispatch sheet matching iOS `BotQuickDispatchSheet.swift`:
 * - Filters computers and projects via `BotTargetAuthorization.dispatchOptions`
 * - Shows offline queueing banner when targeting an offline paired computer
 * - Displays `BotPermissionCapInfo` guardrails & daily/pause blockers
 * - Supports optional worktree toggle and agent override
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotQuickDispatchSheet(
    app: AppModel,
    host: HostModel,
    bot: BotView,
    onDispatched: (BotRequest) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()

    var loadingTargets by remember { mutableStateOf(false) }
    LaunchedEffect(host.id, bot.id) {
        loadingTargets = true
        host.refreshBotTargets(bot.id)
        loadingTargets = false
    }

    val options = remember(bot, hostState.botTargets, host.id) {
        BotTargetAuthorization.dispatchOptions(bot, hostState.botTargets, host.id)
    }
    var selectedOptionId by remember(bot.id, options) {
        mutableStateOf(options.firstOrNull()?.id)
    }
    val selectedOption: BotDispatchTargetOption? = remember(options, selectedOptionId) {
        options.firstOrNull { it.id == selectedOptionId } ?: options.firstOrNull()
    }
    var targetMenuOpen by remember { mutableStateOf(false) }
    var titleText by remember(bot.id) { mutableStateOf("") }
    var promptText by remember(bot.id) { mutableStateOf("") }
    var useWorktree by remember(bot.id) { mutableStateOf(true) }
    var dispatching by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    val capInfo = remember(bot) { BotPermissionCapInfo(bot) }
    val derivedTitle = remember(titleText, promptText) {
        BotTargetAuthorization.derivedTaskTitle(titleText, promptText)
    }
    val canSubmit = host.isOnline &&
        capInfo.canDispatch &&
        selectedOption != null &&
        promptText.trim().isNotEmpty() &&
        !dispatching

    ModalBottomSheet(
        onDismissRequest = { if (!dispatching) onDismiss() },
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
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 34.dp,
                    botId = bot.id,
                    host = host,
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.t("Quick dispatch"),
                        style = YuyuType.navTitle.copy(fontSize = 17.sp),
                        color = colors.ink,
                    )
                    Text(text = bot.name, style = YuyuType.tag, color = colors.ink3)
                }
                TextButton(enabled = !dispatching, onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            // Blocker banner (paused or daily limit)
            when (val blocker = capInfo.dispatchBlocker) {
                BotPermissionCapInfo.DispatchBlocker.Paused -> {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        color = colors.warningTint,
                        border = BorderStroke(0.5.dp, colors.warning.copy(alpha = 0.3f)),
                    ) {
                        Text(
                            text = YuyuStrings.t("This Bot is paused. Resume it before dispatching new work."),
                            style = YuyuType.facts,
                            color = colors.warning,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
                is BotPermissionCapInfo.DispatchBlocker.DailyLimitReached -> {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        color = colors.dangerTint,
                        border = BorderStroke(0.5.dp, colors.dangerBorder),
                    ) {
                        Text(
                            text = YuyuStrings.tf("Daily dispatch limit (%lld) reached.", blocker.limit.toLong()),
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
                null -> Unit
            }

            // Target computer & project picker
            BotFormSectionCard(title = YuyuStrings.t("Target project")) {
                if (loadingTargets && options.isEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        DotMatrix(size = 16.dp, color = colors.ink3, animated = true)
                    }
                } else if (options.isEmpty()) {
                    Text(
                        text = YuyuStrings.t("No authorized projects found. Grant access to a project in Settings › Resources."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                        modifier = Modifier.padding(14.dp),
                    )
                } else {
                    Box {
                        val opt = selectedOption!!
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { targetMenuOpen = true }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HostSystemIcon(system = opt.platform, size = 17.dp, tint = colors.ink2)
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = opt.projectName,
                                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = "${opt.hostName} · ${BotV2Labels.shortenGrantPath(opt.projectPath)}",
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (!opt.online) {
                                BotMiniTag(
                                    text = YuyuStrings.t("Offline · queues"),
                                    fg = colors.warning,
                                    bg = colors.warningTint,
                                )
                            }
                            YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                        }
                        DropdownMenu(
                            expanded = targetMenuOpen,
                            onDismissRequest = { targetMenuOpen = false },
                            containerColor = colors.raised,
                        ) {
                            options.forEach { choice ->
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text(
                                                text = choice.projectName,
                                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                                color = colors.ink,
                                            )
                                            Text(
                                                text = if (choice.online) choice.hostName else "${choice.hostName} · ${YuyuStrings.t("Offline")}",
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                            )
                                        }
                                    },
                                    trailingIcon = if (choice.id == selectedOption?.id) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        selectedOptionId = choice.id
                                        targetMenuOpen = false
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // Task title & prompt
            BotFormSectionCard(title = YuyuStrings.t("Bot task")) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        if (titleText.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("Title (optional — derived from instructions)"),
                                style = YuyuType.facts,
                                color = colors.faint,
                            )
                        }
                        BasicTextField(
                            value = titleText,
                            onValueChange = { titleText = it.take(160) },
                            singleLine = true,
                            textStyle = YuyuType.facts.copy(color = colors.ink, fontWeight = FontWeight.Medium),
                            cursorBrush = SolidColor(colors.control),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        if (promptText.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("Describe what the Bot should do…"),
                                style = YuyuType.facts,
                                color = colors.faint,
                            )
                        }
                        BasicTextField(
                            value = promptText,
                            onValueChange = { promptText = it },
                            minLines = 4,
                            maxLines = 10,
                            textStyle = YuyuType.body.copy(color = colors.ink),
                            cursorBrush = SolidColor(colors.control),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }

            // Worktree option + Permission Cap Info
            BotFormSectionCard {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .kettuSwitchRow(
                            checked = useWorktree,
                            onCheckedChange = { useWorktree = it },
                        )
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = YuyuStrings.t("Isolate in git worktree"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                        Text(
                            text = YuyuStrings.t("Keeps changes on a separate branch away from your working tree."),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                    YuyuSwitch(checked = useWorktree, onCheckedChange = { useWorktree = it }, decorative = true)
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Shield, size = 15.dp, tint = colors.ink3)
                    // Only show daily usage when a daily limit is configured (matching iOS & HarmonyOS).
                    val capSummary = formatQuickDispatchCapSummary(capInfo)
                    Text(
                        text = capSummary,
                        style = YuyuType.tag,
                        color = colors.ink3,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.facts, color = colors.dangerStrong)
            }

            YuyuButton(
                text = if (dispatching) YuyuStrings.t("Dispatching…") else YuyuStrings.t("Dispatch task"),
                icon = YuyuIcon.Bolt,
                style = YuyuButtonStyle.Primary,
                enabled = canSubmit,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val opt = selectedOption ?: return@YuyuButton
                    val cleanTitle = derivedTitle.ifBlank { YuyuStrings.t("Bot task") }
                    dispatching = true
                    error = null
                    scope.launch {
                        host.dispatchBot(
                            BotDispatchParams(
                                botId = bot.id,
                                targetHostId = opt.hostId,
                                projectPath = opt.projectPath,
                                title = cleanTitle,
                                prompt = promptText.trim(),
                                worktree = useWorktree,
                            ),
                        ).onSuccess { req ->
                            dispatching = false
                            onDispatched(req)
                        }.onFailure { err ->
                            dispatching = false
                            error = err.message ?: YuyuStrings.t("Dispatch failed")
                        }
                    }
                },
            )
        }
    }
}

internal fun formatQuickDispatchCapSummary(capInfo: BotPermissionCapInfo): String = buildList {
    add(YuyuStrings.t(capInfo.canonicalLevelTitle))
    val dailyCap = capInfo.maxDaily
    if (dailyCap != null) {
        add(YuyuStrings.tf("%lld/%lld today", capInfo.todayCount.toLong(), dailyCap.toLong()))
    }
    val timeCap = capInfo.timeLimitMinutes
    if (timeCap != null) {
        add(YuyuStrings.tf("%lldm limit", timeCap.toLong()))
    }
}.joinToString(" · ")
