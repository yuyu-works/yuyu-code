package com.anzhiyu.yuyucode.android.ui.session

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.find
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.plainText
import com.anzhiyu.yuyucode.kit.model.visibleUserText
import com.anzhiyu.yuyucode.kit.yuyu.shownDescription
import com.anzhiyu.yuyucode.kit.yuyu.shownTitle

internal data class SessionFindOutcome(
    val matchIds: List<String>,
    val usingLocalFallback: Boolean,
)

internal data class SessionFindStepResult(
    val matchIndex: Int,
    val entryId: String,
    val timelineIndex: Int,
    val needsLoadOlder: Boolean,
)

/**
 * Runs in-session search for [sessionId] via `sessions.find`, falling back to loaded entries
 * when offline or when the host returns no matches.
 */
internal suspend fun searchSessionFind(
    client: HostClient,
    sessionId: String,
    query: String,
    isOnline: Boolean,
    loadedEntries: List<ThreadEntry>,
): SessionFindOutcome {
    val q = query.trim()
    if (q.isEmpty()) {
        return SessionFindOutcome(matchIds = emptyList(), usingLocalFallback = false)
    }
    val remoteIds = if (isOnline) {
        runCatchingActive { client.find(sessionId, q).matches.map { it.entryId }.distinct() }
            .getOrDefault(emptyList())
    } else {
        emptyList()
    }
    val usingLocal = remoteIds.isEmpty()
    val ids = if (!usingLocal) {
        remoteIds
    } else {
        loadedEntries.filter { entryMatchesQuery(it, q) }.map { it.id }
    }
    return SessionFindOutcome(matchIds = ids, usingLocalFallback = usingLocal)
}

/**
 * Resolves stepping to [nextIndex] in [matchIds] (wrapping around) and locates the matching row
 * in the visible timeline.
 */
internal fun resolveSessionFindStep(
    matchIds: List<String>,
    nextIndex: Int,
    hasOlder: Boolean,
    findTimelineIndexForEntry: (String) -> Int,
): SessionFindStepResult? {
    if (matchIds.isEmpty()) return null
    val wrapped = ((nextIndex % matchIds.size) + matchIds.size) % matchIds.size
    val entryId = matchIds[wrapped]
    val idx = findTimelineIndexForEntry(entryId)
    return SessionFindStepResult(
        matchIndex = wrapped,
        entryId = entryId,
        timelineIndex = idx,
        needsLoadOlder = idx < 0 && hasOlder,
    )
}

@Composable
internal fun SessionFindBar(
    query: String,
    matchIndex: Int,
    matchCount: Int,
    searching: Boolean,
    onQueryChange: (String) -> Unit,
    onPrev: () -> Unit,
    onNext: () -> Unit,
    onClose: () -> Unit,
) {
    val colors = Palette.colors
    Column(modifier = Modifier.fillMaxWidth().background(colors.subtle)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Search, size = 15.dp, tint = colors.faint)
            Box(modifier = Modifier.weight(1f)) {
                if (query.isEmpty()) {
                    Text(YuyuStrings.t("Find in session…"), style = YuyuType.body.copy(fontSize = 15.sp), color = colors.faint)
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = YuyuType.body.copy(fontSize = 15.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.control),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (query.isNotBlank()) {
                Text(
                    text = when {
                        searching -> "…"
                        matchCount == 0 -> "0/0"
                        else -> "${matchIndex + 1}/$matchCount"
                    },
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            YuyuIconView(
                icon = YuyuIcon.ChevronUp,
                size = 16.dp,
                tint = if (matchCount > 0) colors.ink else colors.disabled,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(enabled = matchCount > 0, onClick = onPrev)
                    .padding(4.dp),
            )
            YuyuIconView(
                icon = YuyuIcon.ChevronDown,
                size = 16.dp,
                tint = if (matchCount > 0) colors.ink else colors.disabled,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(enabled = matchCount > 0, onClick = onNext)
                    .padding(4.dp),
            )
            YuyuIconView(
                icon = YuyuIcon.Close,
                size = 16.dp,
                tint = colors.ink2,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(onClick = onClose)
                    .padding(4.dp),
            )
        }
        HorizontalDivider(color = colors.line, thickness = 0.5.dp)
    }
}

internal fun entryMatchesQuery(entry: ThreadEntry, query: String): Boolean {
    return when (entry) {
        is ThreadEntry.User -> visibleUserText(entry.entry.content.plainText().trim()).contains(query, ignoreCase = true)
        is ThreadEntry.Agent -> ReplyCard.plain(entry.entry.markdown).contains(query, ignoreCase = true)
        is ThreadEntry.Thought -> entry.entry.markdown.contains(query, ignoreCase = true)
        is ThreadEntry.Tool -> entry.entry.displayTitle.contains(query, ignoreCase = true) ||
            (entry.entry.rawInput?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.Notice -> entry.entry.shownTitle.contains(query, ignoreCase = true) ||
            (entry.entry.shownDescription?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.BotDispatch -> entry.entry.title.contains(query, ignoreCase = true) ||
            entry.entry.projectName.contains(query, ignoreCase = true) ||
            (entry.entry.summary?.let { ReplyCard.plain(it).contains(query, ignoreCase = true) } == true)
        is ThreadEntry.BotHandoff -> entry.entry.botName.contains(query, ignoreCase = true) ||
            entry.entry.prompt.contains(query, ignoreCase = true) ||
            (entry.entry.summary?.let { ReplyCard.plain(it).contains(query, ignoreCase = true) } == true)
        is ThreadEntry.BotChange -> entry.entry.bot.name.contains(query, ignoreCase = true) ||
            entry.entry.bot.handle.contains(query, ignoreCase = true) ||
            entry.entry.bot.description.contains(query, ignoreCase = true)
        is ThreadEntry.BotTargetAccess -> entry.entry.hostName.contains(query, ignoreCase = true) ||
            (entry.entry.requestedProjectName?.contains(query, ignoreCase = true) == true) ||
            entry.entry.reason.contains(query, ignoreCase = true)
        is ThreadEntry.BotSshAccess -> entry.entry.alias.contains(query, ignoreCase = true) ||
            entry.entry.name?.contains(query, ignoreCase = true) == true ||
            entry.entry.endpoint.contains(query, ignoreCase = true) ||
            entry.entry.reason.contains(query, ignoreCase = true)
        is ThreadEntry.BotWorkRequest -> entry.entry.displayTitle.contains(query, ignoreCase = true) ||
            entry.entry.workSessionTitle.contains(query, ignoreCase = true) ||
            (entry.entry.reason?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.BotChannelReply -> entry.entry.body.contains(query, ignoreCase = true) ||
            entry.entry.channelTitle.contains(query, ignoreCase = true) ||
            (entry.entry.chatTitle?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.BotReceipt -> entry.entry.jobs.any {
            it.title.contains(query, ignoreCase = true) || it.projectName.contains(query, ignoreCase = true)
        }
        is ThreadEntry.BotNotice -> entry.entry.sourceLabel.contains(query, ignoreCase = true) ||
            entry.entry.asked.contains(query, ignoreCase = true) ||
            entry.entry.job.title.contains(query, ignoreCase = true)
        is ThreadEntry.BotEvent -> entry.entry.botName.contains(query, ignoreCase = true)
        is ThreadEntry.BotDelivery -> entry.entry.title.contains(query, ignoreCase = true) ||
            entry.entry.projectName.contains(query, ignoreCase = true) ||
            ReplyCard.plain(entry.entry.delivery.summary).contains(query, ignoreCase = true)
        is ThreadEntry.RoutineChange -> entry.entry.routine.name.contains(query, ignoreCase = true) ||
            entry.entry.routine.prompt.contains(query, ignoreCase = true) ||
            (entry.entry.before?.name?.contains(query, ignoreCase = true) == true) ||
            (entry.entry.before?.prompt?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.ExtensionChange -> entry.entry.install?.let {
            it.title.contains(query, true) || it.sourceLabel.contains(query, true) || it.version?.contains(query, true) == true
        } ?: entry.entry.items.any { it.title.contains(query, true) }
        is ThreadEntry.McpChange -> mcpChangeMatchesQuery(entry.entry, query)
        is ThreadEntry.GenUi -> entry.entry.title.contains(query, ignoreCase = true) ||
            (entry.entry.spec?.subtitle?.contains(query, ignoreCase = true) == true) ||
            (entry.entry.fallbackMarkdown?.contains(query, ignoreCase = true) == true) ||
            (entry.entry.submission?.summary?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.SshAccess -> entry.entry.reason.contains(query, ignoreCase = true) ||
            (entry.entry.groupLabel?.contains(query, ignoreCase = true) == true) ||
            entry.entry.targets.any {
                it.alias.contains(query, ignoreCase = true) || it.endpoint.contains(query, ignoreCase = true)
            }
        is ThreadEntry.SshExec -> entry.entry.command.contains(query, ignoreCase = true) ||
            (entry.entry.cwd?.contains(query, ignoreCase = true) == true) ||
            entry.entry.targets.any {
                it.alias.contains(query, ignoreCase = true) || it.endpoint.contains(query, ignoreCase = true)
            }
        is ThreadEntry.SshAlert -> entry.entry.alias.contains(query, ignoreCase = true) ||
            entry.entry.endpoint.contains(query, ignoreCase = true) ||
            (entry.entry.expectedFingerprint?.contains(query, ignoreCase = true) == true) ||
            (entry.entry.receivedFingerprint?.contains(query, ignoreCase = true) == true)
        is ThreadEntry.Decision -> entry.entry.title.contains(query, ignoreCase = true) ||
            (entry.entry.prompt?.contains(query, ignoreCase = true) == true) ||
            entry.entry.options.any {
                it.label.contains(query, ignoreCase = true) || it.summary.contains(query, ignoreCase = true)
            }
        else -> false
    }
}
