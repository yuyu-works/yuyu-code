package com.anzhiyu.yuyucode.android.ui.overview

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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AgentInboxStore
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.teams.asStart
import com.anzhiyu.yuyucode.android.ui.teams.byWhom
import com.anzhiyu.yuyucode.android.ui.teams.icon
import com.anzhiyu.yuyucode.android.ui.teams.title
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.ResolvedDayBucket
import com.anzhiyu.yuyucode.kit.model.defaultAgentInboxAnswerLabel
import com.anzhiyu.yuyucode.kit.model.groupResolvedByDay
import com.anzhiyu.yuyucode.kit.teams.HandledDevice
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * View 3 · Resolved history (centered 820dp single column on wide screens):
 * Groups resolved blocking approvals and completed `agentInbox` items by calendar day
 * (`Today` / `Yesterday` / `Earlier`), displaying chosen outcomes, notes, timestamps,
 * one-click Reopen, and Open session.
 */
@Composable
internal fun OverviewResolvedView(
    inbox: AgentInboxStore,
    entries: List<OverviewResolvedEntry>,
    busyItemId: String?,
    showHostName: Boolean,
    nowMs: Long,
    onReopenMessage: (host: HostModel, item: AgentInboxItem) -> Unit,
    onOpenEntry: (OverviewResolvedEntry) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val grouped = remember(entries, nowMs) {
        groupResolvedByDay(items = entries, nowMs = nowMs) { it.atMs }
    }

    if (entries.isEmpty()) {
        Box(
            modifier = modifier
                .fillMaxSize()
                .padding(32.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.History, size = 32.dp, tint = colors.faint)
                Text(
                    text = YuyuStrings.t("Nothing resolved yet"),
                    style = YuyuType.rowTitle,
                    color = colors.ink2,
                )
                Text(
                    text = YuyuStrings.t("Permissions, decisions, and deliveries you resolve appear here with what you chose."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
            }
        }
        return
    }

    Box(
        modifier = modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter,
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 820.dp)
                .navigationBarsPadding(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item(key = "resolved_header") {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = YuyuStrings.t("Resolved history"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                    )
                    Text(
                        // A device that was let in or turned down cannot be reopened, which the other text promises.
                        text = if (entries.any { it is OverviewResolvedEntry.Device }) {
                            YuyuTeamStrings.tf("%@ decisions recorded", entries.size)
                        } else {
                            YuyuStrings.tf("%lld decisions recorded", entries.size.toLong())
                        },
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }

            grouped.forEach { dayGroup ->
                item(key = "day_${dayGroup.bucket.name}") {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        val dayTitle = when (dayGroup.bucket) {
                            ResolvedDayBucket.TODAY -> YuyuStrings.t("Today")
                            ResolvedDayBucket.YESTERDAY -> YuyuStrings.t("Yesterday")
                            ResolvedDayBucket.EARLIER -> YuyuStrings.t("Earlier")
                        }
                        Text(
                            text = dayTitle,
                            style = YuyuType.tag.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink3,
                            modifier = Modifier.padding(start = 2.dp),
                        )

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(colors.card)
                                .border(0.5.dp, colors.line, RoundedCornerShape(12.dp)),
                        ) {
                            dayGroup.items.forEachIndexed { idx, entry ->
                                if (idx > 0) {
                                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                                }
                                val isToday = dayGroup.bucket == ResolvedDayBucket.TODAY
                                when (entry) {
                                    is OverviewResolvedEntry.OnHost -> ResolvedHistoryRow(
                                        inbox = inbox,
                                        entry = entry,
                                        isToday = isToday,
                                        showHostName = showHostName,
                                        busy = entry is OverviewResolvedEntry.InboxMessage && busyItemId == entry.item.id,
                                        onReopen = {
                                            if (entry is OverviewResolvedEntry.InboxMessage) {
                                                onReopenMessage(entry.host, entry.item)
                                            }
                                        },
                                        onOpen = { onOpenEntry(entry) },
                                    )
                                    is OverviewResolvedEntry.Device ->
                                        HandledDeviceRow(entry = entry, isToday = isToday, onOpen = { onOpenEntry(entry) })
                                }
                            }
                        }
                    }
                }
            }

            item(key = "bottom_spacer") {
                Spacer(Modifier.height(20.dp))
            }
        }
    }
}

/** Translates standard English inbox outcome labels while keeping custom answers verbatim. */
internal fun localizedInboxOutcomeLabel(raw: String): String = when (raw.trim()) {
    "Archived" -> YuyuStrings.t("Archived")
    "Kept the default" -> YuyuStrings.t("Kept the default")
    "Approved" -> YuyuStrings.t("Approved")
    "Declined" -> YuyuStrings.t("Declined")
    "Replied" -> YuyuStrings.t("Replied")
    else -> raw
}

/** When it was resolved, for a list that names the day only of what is not from today. */
@Composable
private fun resolvedTime(atMs: Long, isToday: Boolean): String = remember(atMs, isToday, LocalLanguageVersion.current) {
    val pattern = if (isToday) "HH:mm" else "MM-dd HH:mm"
    SimpleDateFormat(pattern, YuyuStrings.activeLocale()).format(Date(atMs))
}

/** What became of a device that waited to be let into a team. */
@Composable
private fun HandledDeviceRow(entry: OverviewResolvedEntry.Device, isToday: Boolean, onOpen: () -> Unit) {
    val colors = Palette.colors
    val device = entry.device
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(modifier = Modifier.padding(top = 2.dp).size(20.dp), contentAlignment = Alignment.Center) {
            YuyuIconView(icon = device.kind.icon, size = 16.dp, tint = colors.ink3)
        }
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                text = device.outcome,
                style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = listOfNotNull(
                    YuyuTeamStrings.t("Device"),
                    // The title is about who it was then.
                    device.title.takeIf { device.isApproved && !device.isByMe },
                    entry.team.title,
                    resolvedTime(entry.atMs, isToday),
                ).joinToString(" · "),
                style = YuyuType.facts.copy(fontSize = 12.sp).tabular,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** "Approved Tang Tang’s phone", or who else did. */
private val HandledDevice.outcome: String
    get() {
        val isPhone = kind == TeamDeviceKind.PHONE
        return when {
            isApproved && !isByMe ->
                YuyuTeamStrings.tf("%@ already approved it", byWhom.asStart)
            isMine -> YuyuTeamStrings.t(
                when {
                    isApproved -> if (isPhone) "Approved your new phone" else "Approved your new computer"
                    else -> if (isPhone) "Didn’t approve your new phone" else "Didn’t approve your new computer"
                },
            )
            else -> YuyuTeamStrings.tf(
                when {
                    isApproved -> if (isPhone) "Approved %@’s phone" else "Approved %@’s computer"
                    else -> if (isPhone) "Didn’t approve %@’s phone" else "Didn’t approve %@’s computer"
                },
                name ?: YuyuTeamStrings.t("the new member"),
            )
        }
    }

@Composable
private fun ResolvedHistoryRow(
    inbox: AgentInboxStore,
    entry: OverviewResolvedEntry.OnHost,
    isToday: Boolean,
    showHostName: Boolean,
    busy: Boolean,
    onReopen: () -> Unit,
    onOpen: () -> Unit,
) {
    val colors = Palette.colors
    val isInbox = entry is OverviewResolvedEntry.InboxMessage

    val title: String
    val outcomeLabel: String
    val declined: Boolean
    val note: String?
    val draft: String?
    val agentId: String?
    val botId: String?
    val agentLabel: String
    val projectLabel: String
    val hostName: String?

    when (entry) {
        is OverviewResolvedEntry.InboxMessage -> {
            val msg = entry.item
            val bot = msg.botId?.let { entry.hostState.bot(it) }
            title = msg.title
            val rawOutcome = msg.done?.label?.takeIf { it.isNotBlank() }
                ?: defaultAgentInboxAnswerLabel(msg, msg.done?.answer ?: AgentInboxAnswer.Archive)
            outcomeLabel = localizedInboxOutcomeLabel(rawOutcome)
            declined = msg.done?.answer is AgentInboxAnswer.Decline
            note = (msg.done?.answer as? AgentInboxAnswer.Response)?.text
            draft = inbox.draft(entry.hostId, msg.id).text
            agentId = msg.agentId
            botId = msg.botId
            agentLabel = bot?.name
                ?: msg.agentName?.takeIf { it.isNotBlank() }
                ?: msg.agentId?.let { entry.hostState.agentName(it) }
                ?: ""
            projectLabel = msg.projectPath?.takeIf { it.isNotBlank() }?.let { entry.hostState.projectName(it) }
                ?: YuyuStrings.t("No project")
            hostName = if (showHostName) entry.hostState.name else null
        }
        is OverviewResolvedEntry.DoneBlocking -> {
            val rec = entry.record
            val bot = rec.botId?.let { entry.hostState?.bot(it) }
            title = rec.title
            outcomeLabel = localizedInboxOutcomeLabel(rec.answerLabel)
            declined = rec.declined
            note = rec.note
            draft = rec.draftKey?.let { inbox.draft(entry.hostId, it, blocking = true).text }
            agentId = rec.agentId
            botId = rec.botId
            agentLabel = bot?.name
                ?: rec.agentId?.let { entry.hostState?.agentName(it) }
                ?: ""
            projectLabel = rec.projectPath?.takeIf { it.isNotBlank() }?.let { entry.hostState?.projectName(it) ?: it }
                ?: YuyuStrings.t("No project")
            hostName = if (showHostName) entry.hostState?.name else null
        }
    }

    val timeLabel = resolvedTime(entry.atMs, isToday)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(modifier = Modifier.padding(top = 2.dp)) {
                val hostState = when (entry) {
                    is OverviewResolvedEntry.InboxMessage -> entry.hostState
                    is OverviewResolvedEntry.DoneBlocking -> entry.hostState
                }
                val host = (entry as? OverviewResolvedEntry.InboxMessage)?.host
                val bot = botId?.let { hostState?.bot(it) }
                when {
                    bot != null -> BotAvatarView(
                        avatar = bot.avatar,
                        name = bot.name,
                        size = 20.dp,
                        botId = bot.id,
                        host = host,
                    )
                    !agentId.isNullOrBlank() -> AgentMark(agentId = agentId, size = 18.dp)
                    else -> YuyuIconView(icon = YuyuIcon.Layers, size = 16.dp, tint = colors.ink3)
                }
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = title,
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                    color = colors.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(if (declined) colors.danger else colors.ok),
                    )
                    val meta = buildList {
                        add(outcomeLabel)
                        if (agentLabel.isNotBlank()) add(agentLabel)
                        if (projectLabel.isNotBlank()) add(projectLabel)
                        if (!hostName.isNullOrBlank()) add(hostName)
                        add(timeLabel)
                    }.joinToString(" · ")
                    Text(
                        text = meta,
                        style = YuyuType.facts.copy(fontSize = 12.sp).tabular,
                        color = colors.ink3,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                if (!draft.isNullOrBlank()) {
                    SelectionContainer {
                        Text(
                            text = YuyuStrings.t("Draft") + " · " + draft,
                            style = YuyuType.facts.copy(fontSize = 12.sp),
                            color = colors.ink2,
                        )
                    }
                }
                if (!note.isNullOrBlank()) {
                    Text(
                        text = YuyuStrings.tf("Note: %@", note),
                        style = YuyuType.facts.copy(fontSize = 12.sp),
                        color = colors.ink2,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 30.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (isInbox) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(7.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(7.dp))
                        .clickable(enabled = !busy, onClick = onReopen)
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Undo, size = 12.dp, tint = colors.ink2)
                    Text(
                        text = YuyuStrings.t("Reopen"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                }
            }
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(7.dp))
                    .clickable(onClick = onOpen)
                    .padding(horizontal = 8.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = YuyuStrings.t("Open session"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink2,
                )
                YuyuIconView(icon = YuyuIcon.External, size = 11.dp, tint = colors.ink3)
            }
        }
    }
}
