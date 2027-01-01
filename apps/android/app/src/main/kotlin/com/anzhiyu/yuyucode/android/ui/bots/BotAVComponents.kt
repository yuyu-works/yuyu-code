package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.ui.session.shownWaitingTitle
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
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
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.hosts.MemoryDegradedLayerCard
import com.anzhiyu.yuyucode.android.ui.hosts.MemorySourcePill
import com.anzhiyu.yuyucode.kit.client.memoryEntries
import com.anzhiyu.yuyucode.kit.client.memoryOverview
import com.anzhiyu.yuyucode.kit.client.queryMemory
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.archivedChatCount
import com.anzhiyu.yuyucode.kit.model.chatCursor
import com.anzhiyu.yuyucode.kit.model.openChatCount
import com.anzhiyu.yuyucode.kit.model.BotHandoffView
import com.anzhiyu.yuyucode.kit.model.BotMemoryProposal
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotSpaceList
import com.anzhiyu.yuyucode.kit.model.BotTaskSections
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceEntry
import com.anzhiyu.yuyucode.kit.model.MemoryEntry
import com.anzhiyu.yuyucode.kit.model.MemoryLayer
import com.anzhiyu.yuyucode.kit.model.MemoryLayerBackendStatus
import com.anzhiyu.yuyucode.kit.model.MemoryOverview
import com.anzhiyu.yuyucode.kit.model.MemoryScope
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.isCutOff
import com.anzhiyu.yuyucode.kit.model.isInterruptedWaiting
import com.anzhiyu.yuyucode.kit.model.parsePluginMemoryBackendId
import java.time.LocalDate
import java.time.ZoneId

/**
 * Centered Bot A·V profile header shared by [BotPageScreen] and [BotColumnSheet]
 * (aligned 1:1 with Desktop 12-08 A·V and iOS `BotAVProfileHeader`).
 */
@Composable
fun BotAVProfileHeader(
    bot: BotView,
    host: HostModel,
    hostName: String,
    online: Boolean,
    waitingCount: Int,
    activeCount: Int,
    compact: Boolean = false,
    isPersonalAgent: Boolean = false,
    modifier: Modifier = Modifier,
    waitingLabel: String = YuyuStrings.t("Waiting for you (board)"),
    todaySpendSegments: List<String> = emptyList(),
) {
    val colors = Palette.colors
    val avatarSize = if (compact) 54.dp else 64.dp
    val roleLine = remember(bot.roleMarkdown, bot.name, bot.description) {
        extractRoleFirstSentence(
            roleMarkdown = bot.roleMarkdown,
            botName = bot.name,
            fallbackDescription = bot.description,
        )
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(if (compact) 5.dp else 7.dp),
    ) {
        Box(
            modifier = Modifier
                .shadow(
                    elevation = 4.dp,
                    shape = RoundedCornerShape(percent = 26),
                    clip = false,
                    ambientColor = Color.Black.copy(alpha = 0.08f),
                    spotColor = Color.Black.copy(alpha = 0.08f),
                )
                .alpha(if (bot.paused) 0.58f else 1f),
        ) {
            BotAvatarView(
                avatar = bot.avatar,
                name = bot.name,
                size = avatarSize,
                botId = bot.id,
                host = host,
                status = bot.effectiveStatus,
                showStatusDot = false,
                isPrivate = bot.isPrivate,
                offline = !online,
                motionMode = BotAvatarMotionMode.HERO,
                interactive = true,
            )
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = bot.name,
                style = YuyuType.navTitle.copy(
                    fontSize = if (compact) 17.sp else 19.sp,
                    fontWeight = FontWeight.SemiBold,
                ),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (isPersonalAgent) {
                PersonalAgentBadgePill()
            }
            if (bot.handle.isNotBlank()) {
                Text(
                    text = "@${bot.handle}",
                    style = YuyuType.tag.copy(fontFamily = YuyuMonoFont, fontSize = 12.5.sp),
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        // Live status indicator + computer name
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            when {
                !online -> {
                    YuyuIconView(icon = YuyuIcon.WifiOff, size = 12.dp, tint = colors.ink3)
                    Text(
                        text = YuyuStrings.t("Offline"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink3,
                    )
                }
                bot.paused -> {
                    YuyuIconView(icon = YuyuIcon.Pause, size = 12.dp, tint = colors.warning)
                    Text(
                        text = YuyuStrings.t("Paused"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.warning,
                    )
                }
                waitingCount > 0 -> {
                    Text(
                        text = waitingLabel,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.att,
                    )
                }
                activeCount > 0 -> {
                    DotMatrix(size = 11.dp, color = colors.fox, animated = true)
                    Text(
                        text = YuyuStrings.t("Working"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.fox,
                    )
                }
                else -> {
                    Text(
                        text = YuyuStrings.t("Ready"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                }
            }

            if (hostName.isNotBlank()) {
                Text(text = "·", style = YuyuType.tag, color = colors.faint)
                Text(
                    text = hostName,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        if (roleLine.isNotBlank()) {
            Text(
                text = roleLine,
                style = YuyuType.facts.copy(lineHeight = 18.sp),
                color = colors.ink2,
                textAlign = TextAlign.Center,
                maxLines = if (compact) 2 else 3,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 310.dp),
            )
        }

        if (todaySpendSegments.isNotEmpty()) {
            BotSpendSummaryLine(segments = todaySpendSegments)
        }
    }
}

/**
 * 3-segment Bot A·V switcher (`Tasks | Memory | Files`) with fox-soft attention count badges
 * shown ONLY when Tasks are waiting for you or Memory proposals need approval.
 */
@Composable
fun BotAVSegmentedBar(
    selected: BotPanelSection,
    onSelect: (BotPanelSection) -> Unit,
    waitingTasksCount: Int,
    memoryProposalsCount: Int,
    modifier: Modifier = Modifier,
    /** Opens the terminals of the chat on a page of their own; null where there are none to open. */
    onOpenTerminal: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val containerShape = RoundedCornerShape(12.dp)
    val itemShape = RoundedCornerShape(9.5.dp)

    // Each name keeps the room it needs, on a second row where large text leaves none.
    AnswerRow(
        modifier = modifier
            .fillMaxWidth()
            .clip(containerShape)
            .background(colors.subtle)
            .border(0.5.dp, colors.lineSubtle, containerShape)
            .padding(3.dp),
        spacing = 3.dp,
    ) {
        BotPanelSection.entries.forEach { section ->
            val isSelected = selected == section
            val badgeCount = when (section) {
                BotPanelSection.Tasks -> waitingTasksCount
                BotPanelSection.Memory -> memoryProposalsCount
                BotPanelSection.Space -> 0
            }
            Row(
                modifier = Modifier
                    .weight(1f)
                    .then(if (section == BotPanelSection.Tasks) Modifier.mainAnswer() else Modifier)
                    .clip(itemShape)
                    .background(if (isSelected) colors.card else Color.Transparent)
                    .then(
                        if (isSelected) {
                            Modifier.border(0.5.dp, colors.line, itemShape)
                        } else {
                            Modifier
                        },
                    )
                    .clickable { onSelect(section) }
                    .padding(horizontal = 6.dp, vertical = 7.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = section.localizedTitle(),
                    style = YuyuType.buttonSmall.copy(
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    color = if (isSelected) colors.ink else colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (badgeCount > 0) {
                    Spacer(Modifier.size(4.dp))
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(colors.attTint)
                            .padding(horizontal = 5.dp, vertical = 1.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = badgeCount.toString(),
                            style = YuyuType.tag.copy(
                                fontSize = 10.5.sp,
                                fontWeight = FontWeight.SemiBold,
                            ).tabular,
                            color = colors.att,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
        if (onOpenTerminal != null) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .clip(itemShape)
                    .clickable(onClick = onOpenTerminal)
                    .padding(horizontal = 6.dp, vertical = 7.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Terminal"),
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** Under a job that waits for the user: that a restart interrupted it, then where it runs. */
internal fun waitingJobSubtitle(request: BotRequest): String = listOfNotNull(
    if (request.isInterruptedWaiting) YuyuStrings.t("Interrupted") else null,
    request.projectName.takeIf { it.isNotBlank() },
    request.targetHostName.takeIf { it.isNotBlank() },
).joinToString(" · ").ifBlank { YuyuStrings.t("Waiting for approval") }

/** What a Bot's page says while something waits for the user: "Interrupted" when a restart left it all to resume. */
internal fun botWaitingLabel(
    bot: BotView,
    own: List<BotRequest>,
    handedOff: List<BotHandoffView>,
    requests: List<BotRequest>,
): String {
    val asks = !bot.grantAsks.isNullOrEmpty() || !bot.channelReplies.isNullOrEmpty() ||
        own.any { !it.isInterruptedWaiting } ||
        handedOff.any { resolveLinkedHandoffRequest(requests, it.id)?.isCutOff != true }
    val interrupted = !asks && (own.isNotEmpty() || handedOff.isNotEmpty())
    return if (interrupted) YuyuStrings.t("Interrupted") else YuyuStrings.t("Waiting for you (board)")
}

/** The same under a job handed to another Bot, which [request] follows. */
internal fun waitingHandoffSubtitle(handedTo: String, request: BotRequest?): String =
    if (request?.isCutOff == true) "${YuyuStrings.t("Interrupted")} · $handedTo" else handedTo

/**
 * Compact inline preview for the active Bot A·V segment (`Tasks`, `Memory`, or `Files`),
 * showing top actionable items + a quiet summary footer with `"All ›"` to the full panel.
 */
@Composable
internal fun BotAVSegmentPreview(
    app: AppModel,
    host: HostModel,
    bot: BotView,
    selected: BotPanelSection,
    taskSections: BotTaskSections,
    handedOff: HandedOffJobs,
    memoryEntries: List<MemoryEntry>,
    memoryProposals: List<BotMemoryProposal>,
    memoryOverview: MemoryOverview? = null,
    spaceList: BotSpaceList?,
    isOnline: Boolean,
    onNavigate: ((AppRoute) -> Unit)? = null,
    onOpenFull: (BotPanelSection) -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenChat: (String) -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenPausedCalls: () -> Unit,
    onMemoryChanged: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var answeringProposalId by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        when (selected) {
            BotPanelSection.Tasks -> {
                val heldCalls = bot.pausedCalls.orEmpty()
                val grantAsks = bot.grantAsks.orEmpty()
                val heldReplies = bot.channelReplies.orEmpty()
                val needsYou = taskSections.needsYou
                val runningReqs = taskSections.running
                val hostState by host.state.collectAsState()
                fun handedTo(handoff: BotHandoffView) =
                    YuyuStrings.tf("Handoff · %@", hostState.bot(handoff.toBotId)?.name ?: handoff.toBotId)

                if (heldCalls.isNotEmpty()) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .clickable(onClick = onOpenPausedCalls),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.warningTint,
                        border = BorderStroke(0.5.dp, colors.warning.copy(alpha = 0.35f)),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Pause, size = 15.dp, tint = colors.warning)
                            Text(
                                text = YuyuStrings.tf("%lld incoming calls held while paused", heldCalls.size.toLong()),
                                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.ink3)
                        }
                    }
                }

                // Waiting for you block (grant asks, held channel replies, waiting tasks)
                val hasWaiting = grantAsks.isNotEmpty() || heldReplies.isNotEmpty() || needsYou.isNotEmpty() ||
                    handedOff.needsYou.isNotEmpty()
                if (hasWaiting) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.attTint,
                        border = BorderStroke(0.5.dp, colors.attRing),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                AttentionDot(size = 7.dp)
                                Text(
                                    text = botWaitingLabel(bot, needsYou, handedOff.needsYou, hostState.botRequests),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.att,
                                )
                            }

                            var shownCount = 0
                            grantAsks.take(2).forEach { ask ->
                                if (shownCount > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.attRing.copy(alpha = 0.5f))
                                shownCount++
                                val matchChat = bot.allChats.firstOrNull { it.sessionId == ask.sessionId }
                                BotAVPreviewRow(
                                    icon = if (ask.ssh != null) YuyuIcon.Server else YuyuIcon.Shield,
                                    iconTint = colors.att,
                                    title = ask.ssh?.alias
                                        ?: ask.projectName?.takeIf { it.isNotBlank() }
                                        ?: ask.hostName.ifBlank { YuyuStrings.t("Access request") },
                                    subtitle = if (ask.registerProjectOnly) {
                                        YuyuStrings.t("Register folder as project")
                                    } else {
                                        YuyuStrings.t("Waiting for your approval")
                                    },
                                    onClick = {
                                        if (matchChat != null) onOpenChat(matchChat.id) else onOpenSession(ask.sessionId)
                                    },
                                )
                            }

                            heldReplies.take((3 - shownCount).coerceAtLeast(0)).forEach { reply ->
                                if (shownCount > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.attRing.copy(alpha = 0.5f))
                                shownCount++
                                BotAVPreviewRow(
                                    icon = YuyuIcon.Reply,
                                    iconTint = colors.att,
                                    title = reply.chatTitle.ifBlank { reply.channelKey },
                                    subtitle = YuyuStrings.t("Review reply before posting"),
                                    onClick = { onOpenChat(reply.chatId) },
                                )
                            }

                            needsYou.take((3 - shownCount).coerceAtLeast(0)).forEach { req ->
                                if (shownCount > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.attRing.copy(alpha = 0.5f))
                                shownCount++
                                BotAVPreviewRow(
                                    icon = YuyuIcon.TaskDaily,
                                    iconTint = colors.att,
                                    title = req.shownWaitingTitle
                                        ?: req.title.ifBlank { req.projectName.ifBlank { YuyuStrings.t("Task") } },
                                    subtitle = waitingJobSubtitle(req),
                                    onClick = { onOpenTask(req.id) },
                                )
                            }

                            handedOff.needsYou.take((3 - shownCount).coerceAtLeast(0)).forEach { ho ->
                                if (shownCount > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.attRing.copy(alpha = 0.5f))
                                shownCount++
                                // What it asks waits in the chat that handed the job out.
                                val askedIn = bot.chatForSessionId(ho.fromSessionId)
                                BotAVPreviewRow(
                                    icon = YuyuIcon.Bot,
                                    iconTint = colors.att,
                                    title = ho.title.ifBlank { YuyuStrings.t("Handoff") },
                                    subtitle = waitingHandoffSubtitle(
                                        handedTo(ho),
                                        resolveLinkedHandoffRequest(hostState.botRequests, ho.id),
                                    ),
                                    onClick = {
                                        if (askedIn != null) onOpenChat(askedIn.id) else onOpenFull(BotPanelSection.Tasks)
                                    },
                                )
                            }
                        }
                    }
                }

                // Working block (top 2 running tasks / handoffs)
                val hasWorking = runningReqs.isNotEmpty() || handedOff.running.isNotEmpty()
                if (hasWorking) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(0.5.dp, colors.line),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                DotMatrix(size = 10.dp, color = colors.fox, animated = true)
                                Text(
                                    text = YuyuStrings.t("Working"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.ink2,
                                )
                            }
                            var shown = 0
                            runningReqs.take(2).forEach { req ->
                                if (shown > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                shown++
                                BotAVPreviewRow(
                                    icon = YuyuIcon.TaskDaily,
                                    iconTint = colors.fox,
                                    title = req.title.ifBlank { req.projectName.ifBlank { YuyuStrings.t("Running task") } },
                                    subtitle = listOfNotNull(
                                        req.projectName.takeIf { it.isNotBlank() },
                                        req.targetHostName.takeIf { it.isNotBlank() },
                                    ).joinToString(" · "),
                                    onClick = { onOpenTask(req.id) },
                                )
                            }
                            handedOff.running.take((2 - shown).coerceAtLeast(0)).forEach { ho ->
                                if (shown > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                shown++
                                BotAVPreviewRow(
                                    icon = YuyuIcon.Bot,
                                    iconTint = colors.fox,
                                    title = ho.title.ifBlank { YuyuStrings.t("Handoff") },
                                    subtitle = handedTo(ho),
                                    onClick = { onOpenFull(BotPanelSection.Tasks) },
                                )
                            }
                        }
                    }
                }

                // Quiet empty state + Today's completed tasks when idle
                if (!hasWaiting && !hasWorking) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(0.5.dp, colors.line),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            val doneReqs = taskSections.todayDone.take(2)
                            val doneHandoffs = handedOff.todayDone.take(2 - doneReqs.size)
                            if (doneReqs.isEmpty() && doneHandoffs.isEmpty()) {
                                Text(
                                    text = YuyuStrings.t("Nothing running or waiting right now."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                )
                            } else {
                                doneReqs.forEachIndexed { idx, req ->
                                    if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                    BotAVPreviewRow(
                                        icon = YuyuIcon.CheckCircle,
                                        iconTint = colors.success,
                                        title = req.title.ifBlank { req.projectName.ifBlank { YuyuStrings.t("Done") } },
                                        subtitle = listOfNotNull(
                                            req.projectName.takeIf { it.isNotBlank() },
                                            BotV2Labels.formatRelativeTime(req.updatedAt).takeIf { it.isNotBlank() },
                                        ).joinToString(" · "),
                                        onClick = { onOpenTask(req.id) },
                                    )
                                }
                                doneHandoffs.forEachIndexed { idx, ho ->
                                    if (doneReqs.size + idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                    BotAVPreviewRow(
                                        icon = YuyuIcon.CheckCircle,
                                        iconTint = colors.success,
                                        title = ho.title.ifBlank { YuyuStrings.t("Handoff") },
                                        subtitle = listOfNotNull(
                                            handedTo(ho),
                                            BotV2Labels.formatRelativeTime(ho.endedAt ?: ho.createdAt).takeIf { it.isNotBlank() },
                                        ).joinToString(" · "),
                                        onClick = { onOpenFull(BotPanelSection.Tasks) },
                                    )
                                }
                            }
                        }
                    }
                }

                val summaryParts = buildList {
                    val queued = taskSections.queued.size + handedOff.queued.size
                    val waitingHost = taskSections.waitingHost.size + handedOff.waitingHost.size
                    if (queued > 0) add(YuyuStrings.tf("Queued %lld", queued.toLong()))
                    if (waitingHost > 0) add(YuyuStrings.tf("For a computer %lld", waitingHost.toLong()))
                    add(YuyuStrings.tf("Today %lld", (taskSections.todayCount() + handedOff.todayCount()).toLong()))
                }.joinToString(" · ")
                BotAVSegmentFooterRow(
                    summary = summaryParts,
                    onOpenAll = { onOpenFull(BotPanelSection.Tasks) },
                )
            }

            BotPanelSection.Memory -> {
                val botMemoryStatus = memoryOverview?.layerStatus(MemoryLayer.BOT) ?: MemoryLayerBackendStatus.BUILTIN
                val canRememberProposal = isOnline && botMemoryStatus.canWrite

                if (!botMemoryStatus.isBuiltin) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = YuyuStrings.t("Memory provider"),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                        MemorySourcePill(
                            status = botMemoryStatus,
                            backends = memoryOverview?.availableBackends,
                            onClick = {
                                val nav = onNavigate
                                if (nav != null) {
                                    val parsed = parsePluginMemoryBackendId(botMemoryStatus.backendId)
                                    if (botMemoryStatus.state != "missing" && parsed != null) {
                                        nav(AppRoute.PluginHome(host.id, parsed.pluginId))
                                    } else {
                                        nav(AppRoute.HostManage(host.id, HostManagePage.Memory))
                                    }
                                } else {
                                    onOpenFull(BotPanelSection.Memory)
                                }
                            },
                        )
                    }
                }

                if (memoryProposals.isNotEmpty()) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.attTint,
                        border = BorderStroke(0.5.dp, colors.attRing),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                AttentionDot(size = 7.dp)
                                Text(
                                    text = YuyuStrings.t("Waiting for your OK"),
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.att,
                                )
                            }
                            memoryProposals.take(2).forEachIndexed { idx, prop ->
                                if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.attRing.copy(alpha = 0.5f))
                                BotMemoryProposalCard(
                                    proposal = prop,
                                    busy = answeringProposalId == prop.id,
                                    canRemember = canRememberProposal && answeringProposalId == null,
                                    canSkip = isOnline && answeringProposalId == null,
                                    onOpenSession = {
                                        host.sessionModel(prop.sessionId).memoryEntryToReveal.value = prop.entryId
                                        onOpenSession(prop.sessionId)
                                    },
                                    onAnswer = { remember ->
                                        answeringProposalId = prop.id
                                        scope.launch {
                                            host.answerBotMemoryProposal(bot.id, prop.sessionId, prop.entryId, remember, prop.digest)
                                                .onSuccess { onMemoryChanged() }
                                                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
                                            answeringProposalId = null
                                        }
                                    },
                                )
                            }
                        }
                    }
                }

                if (botMemoryStatus.isDegraded && memoryOverview != null && onNavigate != null) {
                    MemoryDegradedLayerCard(
                        app = app,
                        host = host,
                        layer = MemoryLayer.BOT,
                        status = botMemoryStatus,
                        providers = memoryOverview.effectiveProviders,
                        backends = memoryOverview.availableBackends,
                        onNavigate = onNavigate,
                        onSwitchedToBuiltin = onMemoryChanged,
                        compact = true,
                    )
                } else {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = colors.card,
                        border = BorderStroke(0.5.dp, colors.line),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            if (memoryEntries.isEmpty()) {
                                Text(
                                    text = YuyuStrings.t("No shared memories yet."),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                )
                            } else {
                                memoryEntries.take(2).forEachIndexed { idx, entry ->
                                    if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                    BotAVPreviewRow(
                                        icon = YuyuIcon.Idea,
                                        iconTint = colors.ink2,
                                        title = entry.title.ifBlank { entry.id },
                                        subtitle = entry.description.ifBlank { entry.body }.trim(),
                                        trailingTag = if (entry.isReadOnly) YuyuStrings.t("Read-only") else null,
                                        onClick = { onOpenFull(BotPanelSection.Memory) },
                                    )
                                }
                            }
                        }
                    }
                }

                val memCount = maxOf(bot.memoryCount, memoryEntries.size)
                val footerSummary = if (botMemoryStatus.isDegraded) {
                    YuyuStrings.t("Memory provider needs attention")
                } else {
                    YuyuStrings.tf("%lld remembered · shared by every chat", memCount.toLong())
                }
                BotAVSegmentFooterRow(
                    summary = footerSummary,
                    onOpenAll = { onOpenFull(BotPanelSection.Memory) },
                )
            }

            BotPanelSection.Space -> {
                val notes = spaceList?.notes.orEmpty().take(2)
                val inbox = spaceList?.inbox.orEmpty().take(2)
                val todayStart = remember {
                    LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli().toDouble()
                }
                val hasFiles = notes.isNotEmpty() || inbox.isNotEmpty()

                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = colors.card,
                    border = BorderStroke(0.5.dp, colors.line),
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        if (!hasFiles) {
                            Text(
                                text = YuyuStrings.t("No files yet."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                            )
                        } else {
                            val combined: List<Pair<BotWorkspaceEntry, String>> = buildList {
                                notes.forEach { add(it to YuyuStrings.t("Notes")) }
                                inbox.forEach { add(it to YuyuStrings.t("From you")) }
                            }
                            combined.forEachIndexed { idx, (entry, groupLabel) ->
                                if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                val isNew = entry.updatedAt >= todayStart && entry.updatedAt > 0.0
                                BotAVPreviewRow(
                                    icon = if (entry.kind == BotWorkspaceEntry.Kind.FOLDER) YuyuIcon.Folder else YuyuIcon.File,
                                    iconTint = if (entry.kind == BotWorkspaceEntry.Kind.FOLDER) colors.folder else colors.ink2,
                                    title = entry.name,
                                    subtitle = "$groupLabel · ${BotV2Labels.formatBytes(entry.size)}",
                                    trailingTag = if (isNew) YuyuStrings.t("NEW") else null,
                                    isNew = isNew,
                                    onClick = { onOpenFull(BotPanelSection.Space) },
                                )
                            }
                        }
                    }
                }

                val totalFiles = spaceList?.totalFileCount ?: 0
                val totalSize = BotV2Labels.formatBytes(spaceList?.totalBytes ?: 0L)
                val tempCount = spaceList?.temp?.size ?: 0
                val filesSummary = if (tempCount > 0) {
                    YuyuStrings.tf("%lld files · %@ · %lld temporary", totalFiles.toLong(), totalSize, tempCount.toLong())
                } else {
                    YuyuStrings.tf("%lld files · %@", totalFiles.toLong(), totalSize)
                }
                BotAVSegmentFooterRow(
                    summary = filesSummary,
                    onOpenAll = { onOpenFull(BotPanelSection.Space) },
                )
            }
        }
    }
}

@Composable
private fun BotAVPreviewRow(
    icon: YuyuIcon,
    iconTint: Color,
    title: String,
    subtitle: String,
    trailingTag: String? = null,
    isNew: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(icon = icon, size = 15.dp, tint = iconTint)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.5.dp)) {
            Text(
                text = title,
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (!trailingTag.isNullOrBlank()) {
            BotMiniTag(
                text = trailingTag,
                fg = if (isNew) colors.control else colors.ink2,
                bg = if (isNew) colors.controlTint else colors.subtle,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
    }
}

@Composable
private fun BotAVSegmentFooterRow(
    summary: String,
    onOpenAll: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = summary,
            style = YuyuType.tag.tabular,
            color = colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onOpenAll)
                .padding(horizontal = 6.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = YuyuStrings.t("All"),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.control,
            )
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.control)
        }
    }
}

/**
 * Top-right status capsule inside [BotChatScreen] (Desktop A·V hidden-column equivalent):
 * priority Offline > Paused > Waiting(count) > Working(count) > Idle icon button.
 * Tapping opens [BotColumnSheet].
 */
@Composable
fun BotStatusCapsuleButton(
    online: Boolean,
    paused: Boolean,
    waitingCount: Int,
    activeCount: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    when (val state = resolveBotStatusCapsule(online, paused, waitingCount, activeCount)) {
        BotStatusCapsuleState.Idle -> {
            YuyuGlassIconButton(
                icon = YuyuIcon.Panel,
                contentDescription = YuyuStrings.t("Bot overview"),
                onClick = onClick,
                iconSize = 17.dp,
                hazeState = null,
                modifier = modifier,
            )
        }

        BotStatusCapsuleState.Offline -> {
            Surface(
                modifier = modifier
                    .clip(CircleShape)
                    .clickable(onClick = onClick),
                shape = CircleShape,
                color = colors.subtle,
                border = BorderStroke(0.5.dp, colors.line),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.WifiOff, size = 12.dp, tint = colors.ink3)
                    Text(
                        text = YuyuStrings.t("Offline"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink3,
                    )
                }
            }
        }

        BotStatusCapsuleState.Paused -> {
            Surface(
                modifier = modifier
                    .clip(CircleShape)
                    .clickable(onClick = onClick),
                shape = CircleShape,
                color = colors.warningTint,
                border = BorderStroke(0.5.dp, colors.warning.copy(alpha = 0.4f)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Pause, size = 12.dp, tint = colors.warning)
                    Text(
                        text = YuyuStrings.t("Paused"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.warning,
                    )
                }
            }
        }

        is BotStatusCapsuleState.Waiting -> {
            Surface(
                modifier = modifier
                    .clip(CircleShape)
                    .clickable(onClick = onClick),
                shape = CircleShape,
                color = colors.attTint,
                border = BorderStroke(0.5.dp, colors.attRing),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = YuyuStrings.tf("Waiting · %lld", state.count.toLong()),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold).tabular,
                        color = colors.att,
                    )
                }
            }
        }

        is BotStatusCapsuleState.Working -> {
            Surface(
                modifier = modifier
                    .clip(CircleShape)
                    .clickable(onClick = onClick),
                shape = CircleShape,
                color = colors.subtle,
                border = BorderStroke(0.5.dp, colors.line),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    DotMatrix(size = 11.dp, color = colors.fox, animated = true)
                    Text(
                        text = YuyuStrings.tf("Working · %lld", state.count.toLong()),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold).tabular,
                        color = colors.ink,
                    )
                }
            }
        }
    }
}

/**
 * Modal sheet opened when tapping the Bot chat title chevron:
 * lets users switch among open chats & channels, create a new chat, browse archived chats,
 * or manage the current chat (rename, set default, archive/restore, delete).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotChatSwitcherSheet(
    host: HostModel,
    bot: BotView,
    currentChatId: String,
    sessionsById: Map<String, SessionSummary>,
    isOnline: Boolean,
    isDefaultChat: Boolean,
    canDismissCurrent: Boolean,
    canDeleteCurrent: Boolean,
    isEmptyCurrent: Boolean,
    onSelectChat: (String) -> Unit,
    onNewChat: () -> Unit,
    onFindInChat: (() -> Unit)? = null,
    onOpenSideChat: (() -> Unit)? = null,
    onOpenBotPage: () -> Unit,
    onCopySessionId: (String) -> Unit,
    onRenameCurrent: () -> Unit,
    onSetDefaultCurrent: () -> Unit,
    onArchiveCurrent: () -> Unit,
    onRestoreCurrent: () -> Unit,
    onDeleteCurrent: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val hostState by host.state.collectAsState()
    var showArchived by remember { mutableStateOf(false) }

    val allChats = remember(bot.chats, bot.defaultChatId, bot.mainSessionId) { bot.allChats }
    val defaultChat = remember(bot.chats, bot.defaultChatId, bot.mainSessionId) { bot.defaultChat }
    val openChats = remember(allChats, defaultChat) {
        val list = allChats.filterNot { it.archived }
        list.sortedWith(
            compareByDescending<BotChat> { it.id == defaultChat?.id }
                .thenByDescending { it.kind != BotChatKind.CHANNEL }
                .thenByDescending { it.updatedAt },
        )
    }
    val archivedChats = remember(allChats) {
        allChats.filter { it.archived }.sortedByDescending { it.updatedAt }
    }
    val openTotal = maxOf(bot.openChatCount, openChats.size)
    val archivedTotal = maxOf(bot.archivedChatCount, archivedChats.size)
    val openMore = bot.chatCursor(archived = false) != null
    val archivedMore = bot.chatCursor(archived = true) != null
    val openLoader = rememberBotChatPagesLoader(
        host = host,
        hostState = hostState,
        bot = bot,
        archived = false,
        enabled = true,
        online = isOnline,
    )
    val archivedLoader = rememberBotChatPagesLoader(
        host = host,
        hostState = hostState,
        bot = bot,
        archived = true,
        enabled = showArchived,
        online = isOnline,
    )
    val currentChat = remember(allChats, currentChatId) {
        allChats.firstOrNull { it.id == currentChatId }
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
                .heightIn(max = 640.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Header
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
                    status = bot.effectiveStatus,
                    offline = !isOnline,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = YuyuStrings.tf("%@’s chats", bot.name),
                        style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = YuyuStrings.t("One shared memory"),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
                YuyuButton(
                    text = YuyuStrings.t("New chat"),
                    icon = YuyuIcon.NewSession,
                    style = YuyuButtonStyle.Primary,
                    compact = true,
                    enabled = isOnline,
                    onClick = {
                        onDismiss()
                        onNewChat()
                    },
                )
            }

            // Open chats list
            BotFormSectionCard {
                openChats.forEachIndexed { idx, item ->
                    val isCurrent = item.id == currentChatId
                    val isMain = item.id == defaultChat?.id
                    val sess = item.sessionId?.let { sessionsById[it] }
                    val isRunning = sess?.status?.isRunning == true
                    val isWaiting = (sess?.permissionCount ?: 0) > 0
                    val title = chatDisplayTitle(item, bot, sessionsById)

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                onDismiss()
                                if (!isCurrent) onSelectChat(item.id)
                            }
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        when {
                            isWaiting -> AttentionDot(size = 8.dp)
                            isRunning -> DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                            else -> YuyuIconView(
                                icon = if (item.kind == BotChatKind.CHANNEL) YuyuIcon.Plug else YuyuIcon.Chat,
                                size = 15.dp,
                                tint = if (isCurrent) colors.control else colors.ink3,
                            )
                        }
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = title,
                                    style = YuyuType.rowTitle.copy(
                                        fontSize = 14.5.sp,
                                        fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Medium,
                                    ),
                                    color = colors.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (isMain) {
                                    BotMiniTag(
                                        text = YuyuStrings.t("Main"),
                                        fg = colors.ink2,
                                        bg = colors.subtle,
                                    )
                                } else if (item.kind == BotChatKind.CHANNEL) {
                                    val badge = if (item.isOutsideGroup) YuyuStrings.t("Group") else YuyuStrings.t("DM")
                                    BotMiniTag(text = badge, fg = colors.ink2, bg = colors.subtle)
                                }
                            }
                            val rel = BotV2Labels.formatRelativeTime(item.updatedAt)
                            if (rel.isNotBlank()) {
                                Text(text = rel, style = YuyuType.tag, color = colors.ink3)
                            }
                        }
                        if (isCurrent) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.control)
                        }
                    }
                    if (idx < openChats.lastIndex) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                }
                if (openMore) {
                    if (openChats.isNotEmpty()) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                    BotChatPagesFooterRow(
                        listedCount = openChats.size,
                        totalCount = openTotal,
                        state = openLoader,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    )
                }
            }

            // Archived chats toggleable sub-list
            if (archivedTotal > 0) {
                BotFormSectionCard {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { showArchived = !showArchived }
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(
                            icon = if (showArchived) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                            size = 13.dp,
                            tint = colors.ink3,
                        )
                        Text(
                            text = YuyuStrings.tf("Archived chats (%lld)", archivedTotal.toLong()),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink2,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (showArchived) {
                        archivedChats.forEach { item ->
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            val isCurrent = item.id == currentChatId
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        onDismiss()
                                        if (!isCurrent) onSelectChat(item.id)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Archive, size = 14.dp, tint = colors.ink3)
                                Text(
                                    text = chatDisplayTitle(item, bot, sessionsById),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (isCurrent) {
                                    YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control)
                                }
                            }
                        }
                        if (archivedMore) {
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            BotChatPagesFooterRow(
                                listedCount = archivedChats.size,
                                totalCount = archivedTotal,
                                state = archivedLoader,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                            )
                        }
                    }
                }
            }

            // This chat actions + Bot home link
            if (currentChat != null) {
                BotFormSectionCard(title = YuyuStrings.t("This chat")) {
                    var rows = 0
                    if (onFindInChat != null) {
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Search,
                            title = YuyuStrings.t("Find in session"),
                            onClick = {
                                onDismiss()
                                onFindInChat()
                            },
                        )
                        rows++
                    }
                    if (onOpenSideChat != null) {
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.SideChat,
                            title = YuyuStrings.t("Open side chat"),
                            onClick = {
                                onDismiss()
                                onOpenSideChat()
                            },
                        )
                        rows++
                    }
                    val shownSession = currentChat.sessionId?.takeIf { it.isNotBlank() }
                    currentChat.copyableSessionId(shownSession?.let { sessionsById[it] })?.let { id ->
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Copy,
                            title = YuyuStrings.t("Copy session ID"),
                            onClick = {
                                onDismiss()
                                onCopySessionId(id)
                            },
                        )
                        rows++
                    }
                    if (isOnline && (!currentChat.archived || shownSession != null)) {
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Edit,
                            title = YuyuStrings.t("Rename chat"),
                            onClick = {
                                onDismiss()
                                onRenameCurrent()
                            },
                        )
                        rows++
                    }
                    if (isOnline && shownSession != null) {
                        val unread = sessionsById[shownSession]?.hasUnreadMark
                            ?: (currentChat.unread == true)
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = if (unread) YuyuIcon.MailOpen else YuyuIcon.Mail,
                            title = YuyuStrings.t(if (unread) "Mark as read" else "Mark as unread"),
                            onClick = {
                                onDismiss()
                                host.state.value.bot(bot.id)?.chat(currentChat.id)?.readTarget(shownSession)?.let {
                                    host.markSessionUnread(it, !unread)
                                }
                            },
                        )
                        rows++
                    }
                    if (isOnline && !isDefaultChat && currentChat.isDefaultCandidate) {
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Home,
                            title = YuyuStrings.t("Set as default chat"),
                            onClick = {
                                onDismiss()
                                onSetDefaultCurrent()
                            },
                        )
                        rows++
                    }
                    if (isOnline && currentChat.archived) {
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Undo,
                            title = YuyuStrings.t("Restore"),
                            onClick = {
                                onDismiss()
                                onRestoreCurrent()
                            },
                        )
                        rows++
                    } else if (isOnline && canDismissCurrent) {
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Archive,
                            title = when {
                                isEmptyCurrent -> YuyuStrings.t("Close empty chat")
                                currentChat.kind == BotChatKind.CHANNEL -> YuyuStrings.t("Close chat")
                                else -> YuyuStrings.t("Archive this chat")
                            },
                            onClick = {
                                onDismiss()
                                onArchiveCurrent()
                            },
                        )
                        rows++
                    }
                    if (isOnline && canDeleteCurrent) {
                        if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        BotSwitcherActionRow(
                            icon = YuyuIcon.Trash,
                            title = YuyuStrings.t("Delete this chat…"),
                            tint = colors.dangerStrong,
                            onClick = {
                                onDismiss()
                                onDeleteCurrent()
                            },
                        )
                        rows++
                    }
                    if (rows > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    BotSwitcherActionRow(
                        icon = YuyuIcon.Bot,
                        title = YuyuStrings.tf("Open %@’s page", bot.name),
                        tint = colors.control,
                        onClick = {
                            onDismiss()
                            onOpenBotPage()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun BotSwitcherActionRow(
    icon: YuyuIcon,
    title: String,
    tint: Color = Palette.colors.ink,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(icon = icon, size = 16.dp, tint = tint)
        Text(
            text = title,
            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
            color = tint,
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * Large modal sheet opened from [BotStatusCapsuleButton] inside [BotChatScreen]
 * (phone equivalent of Desktop's right-hand Bot column).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotColumnSheet(
    app: AppModel,
    host: HostModel,
    botId: String,
    waitingCount: Int,
    activeCount: Int,
    onOpenSettings: () -> Unit,
    onOpenPanel: (BotPanelSection) -> Unit,
    onOpenTerminal: (() -> Unit)?,
    onOpenWorkRecord: () -> Unit,
    onOpenTask: (String) -> Unit,
    onOpenChat: (String) -> Unit,
    onOpenSession: (String) -> Unit,
    onOpenPausedCalls: () -> Unit,
    onNavigate: ((AppRoute) -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostState by host.state.collectAsState()
    val bot = hostState.bot(botId) ?: return
    val isOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online

    var selectedSegment by rememberSaveable(host.id, botId) { mutableStateOf(BotPanelSection.Tasks) }
    var spaceList by remember(host.id, botId) { mutableStateOf<BotSpaceList?>(null) }
    var memoryOverview by remember(host.id, botId) { mutableStateOf<MemoryOverview?>(null) }
    var memoryEntries by remember(host.id, botId) { mutableStateOf<List<MemoryEntry>>(emptyList()) }

    suspend fun loadBotMemoryPreview() {
        val ov = runCatching { host.client.memoryOverview() }.getOrNull()
        if (ov != null) memoryOverview = ov
        val botLayer = (ov ?: memoryOverview)?.layerStatus(MemoryLayer.BOT)
        if (botLayer?.isDegraded == true) {
            memoryEntries = emptyList()
            return
        }
        val botScope = MemoryScope.Bot(botId)
        val fetched = if (botLayer != null && !botLayer.isBuiltin) {
            runCatching { host.client.queryMemory(botScope, limit = 5).items }.getOrNull()
        } else {
            runCatching { host.client.memoryEntries(botScope) }.getOrNull()
        }
        if (fetched != null) memoryEntries = fetched
    }

    fun reloadMemories() {
        if (!isOnline) return
        scope.launch {
            host.refreshBotMemoryProposals(botId)
            loadBotMemoryPreview()
            host.refreshBot(botId)
        }
    }

    LaunchedEffect(host.id, botId, isOnline) {
        if (isOnline) {
            host.refreshBotMemoryProposals(botId)
            host.botSpaceList(botId).onSuccess { spaceList = it }
            loadBotMemoryPreview()
        }
    }

    val botRequests = remember(hostState.botRequests, botId) {
        hostState.botRequests.filter { it.botId == botId }
    }
    val taskSections = remember(botRequests) { BotTaskSections.build(botRequests) }
    val handedOff = remember(bot, hostState.botRequests) { handedOffJobs(bot, hostState.botRequests) }
    val memoryProposals = hostState.botMemoryProposals[botId].orEmpty()
    val todaySpendSegments = rememberBotTodaySpendSegments(
        app = app,
        host = host,
        hostState = hostState,
        botId = bot.id,
        isOnline = isOnline,
    )

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .heightIn(max = 680.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Top bar: Settings gear + Close
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable {
                            onDismiss()
                            onOpenSettings()
                        }
                        .padding(horizontal = 8.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Settings, size = 16.dp, tint = colors.ink2)
                    Text(
                        text = YuyuStrings.t("Settings"),
                        style = YuyuType.buttonSmall,
                        color = colors.ink2,
                    )
                }

                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(CircleShape)
                        .background(colors.subtle)
                        .clickable(onClick = onDismiss),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.ink2)
                }
            }

            BotAVProfileHeader(
                bot = bot,
                host = host,
                hostName = hostState.name,
                online = isOnline,
                waitingCount = waitingCount,
                activeCount = activeCount,
                compact = true,
                waitingLabel = botWaitingLabel(bot, taskSections.needsYou, handedOff.needsYou, hostState.botRequests),
                todaySpendSegments = todaySpendSegments,
            )

            BotAVSegmentedBar(
                selected = selectedSegment,
                onSelect = { selectedSegment = it },
                waitingTasksCount = waitingCount,
                memoryProposalsCount = memoryProposals.size,
                onOpenTerminal = onOpenTerminal?.let { open ->
                    {
                        onDismiss()
                        open()
                    }
                },
            )

            BotAVSegmentPreview(
                app = app,
                host = host,
                bot = bot,
                selected = selectedSegment,
                taskSections = taskSections,
                handedOff = handedOff,
                memoryEntries = memoryEntries,
                memoryProposals = memoryProposals,
                memoryOverview = memoryOverview,
                spaceList = spaceList,
                isOnline = isOnline,
                onNavigate = onNavigate?.let { nav ->
                    { route ->
                        onDismiss()
                        nav(route)
                    }
                },
                onOpenFull = { sec ->
                    onDismiss()
                    onOpenPanel(sec)
                },
                onOpenTask = { reqId ->
                    onDismiss()
                    onOpenTask(reqId)
                },
                onOpenChat = { cid ->
                    onDismiss()
                    onOpenChat(cid)
                },
                onOpenSession = { sid ->
                    onDismiss()
                    onOpenSession(sid)
                },
                onOpenPausedCalls = {
                    onDismiss()
                    onOpenPausedCalls()
                },
                onMemoryChanged = ::reloadMemories,
            )

            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = YuyuStrings.tf(
                        "%lld today · %lld working",
                        (taskSections.todayCount() + handedOff.todayCount()).toLong(),
                        activeCount.toLong(),
                    ),
                    style = YuyuType.tag.tabular,
                    color = colors.ink3,
                )
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable {
                            onDismiss()
                            onOpenWorkRecord()
                        }
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Work record"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.control,
                    )
                    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 12.dp, tint = colors.control)
                }
            }
        }
    }
}
