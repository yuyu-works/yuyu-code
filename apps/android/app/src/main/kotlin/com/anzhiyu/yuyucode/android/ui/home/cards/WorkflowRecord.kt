package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.home.HomeProject
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.android.ui.workflow.endedText
import com.anzhiyu.yuyucode.android.ui.workflow.stepNumber
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary

// A project's record: its workflows that were stopped, or whose result went back to the
// conversation they came from. They leave the list for a button at the end of the project's row.

@Composable
internal fun WorkflowRecordButton(count: Int, onClick: () -> Unit) {
    val colors = Palette.colors
    val spoken = YuyuStrings.tf("Stopped and finished workflows, %lld", count)
    Box(
        Modifier.heightIn(min = 44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = spoken }.padding(horizontal = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.heightIn(min = 32.dp).background(colors.card, CircleShape).border(0.5.dp, colors.line, CircleShape)
                .padding(start = 9.dp, end = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            YuyuIconView(YuyuIcon.Flow, size = 18.dp, tint = colors.ink2)
            Text(count.toString(), Modifier.clearAndSetSemantics {}, color = colors.ink2, fontSize = 15.sp)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkflowRecordSheet(project: HomeProject, onOpen: (TaskSummary) -> Unit, onDismiss: () -> Unit) {
    val colors = Palette.colors
    val now = listClock()
    val away = project.hostState.isAway(now)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(44.dp).clip(CircleShape).background(colors.card).border(0.5.dp, colors.line, CircleShape)
                    .clickable(role = Role.Button, onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(YuyuIcon.Close, size = 19.dp, tint = colors.ink, contentDescription = YuyuStrings.t("Close"))
            }
            Text(
                YuyuStrings.t("Stopped and finished workflows"),
                Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() },
                color = colors.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
                maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.width(44.dp))
        }
        LazyColumn(
            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 34.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(project.history, key = { it.id }) { run ->
                HomeSessionCard(
                    title = run.title.ifBlank { run.workflowName },
                    subtitle = listOfNotNull(
                        when (run.status) {
                            TaskStatus.DONE -> YuyuStrings.t("Done (workflow)")
                            TaskStatus.DROPPED -> YuyuStrings.t("Ended early")
                            else -> YuyuStrings.tf("Stopped at step %lld", run.stepNumber)
                        },
                        endedText(project.hostState.phoneTime(run.endedAt ?: run.updatedAt), now),
                        run.from?.sessionId?.let(project.hostState::session)?.let { YuyuStrings.tf("From %@ (workflow)", it.displayTitle) },
                    ).joinToString(" · "),
                    agentId = "",
                    onClick = { onOpen(run) },
                    unread = run.unread,
                    dimmed = away,
                    mark = { HomeMarkTile("", run = run) },
                    trailing = { YuyuIconView(YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint) },
                )
            }
        }
    }
}

private const val RECORD_SINCE = "workflowRecordSince"

/** When the record first ran here, for the one notice about what it took in; 0 once that was read. */
internal class WorkflowRecordNotice(val since: Long, val dismiss: () -> Unit)

@Composable
internal fun rememberWorkflowRecordNotice(): WorkflowRecordNotice {
    val prefs = homePreferences()
    var since by remember(prefs) {
        val kept = if (prefs.contains(RECORD_SINCE)) prefs.getLong(RECORD_SINCE, 0) else null
        mutableLongStateOf(kept ?: System.currentTimeMillis().also { prefs.edit().putLong(RECORD_SINCE, it).apply() })
    }
    return WorkflowRecordNotice(since) {
        prefs.edit().putLong(RECORD_SINCE, 0).apply()
        since = 0
    }
}

/** The workflows that stood in a project's list, in place of their conversations, until the record took them in. */
internal fun HomeProject.movedToRecord(since: Long): List<TaskSummary> {
    if (since == 0L) return emptyList()
    val listed = nodes.mapNotNullTo(hashSetOf()) { it.session?.id }
    return history.filter {
        it.status != TaskStatus.DONE && (it.endedAt ?: it.updatedAt) < since && it.from?.sessionId in listed
    }
}

@Composable
internal fun MovedToRecordCard(project: HomeProject, moved: List<TaskSummary>, onDismiss: () -> Unit) {
    val colors = Palette.colors
    val sources = moved.mapNotNull { it.from?.sessionId }.distinct()
    val back = sources.singleOrNull()?.let(project.hostState::session)?.displayTitle
    Row(
        Modifier.fillMaxWidth().background(colors.primaryBg, RoundedCornerShape(18.dp)).padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(
            YuyuStrings.tf("%lld stopped workflows moved to the record.", moved.size) + "\n" +
                if (back == null) YuyuStrings.t("Their conversations are back in their own places.")
                else YuyuStrings.tf("“%@” is back in its own place.", back),
            Modifier.weight(1f).padding(vertical = 6.dp), color = colors.ink2, fontSize = 14.sp, lineHeight = 20.sp,
        )
        Box(
            Modifier.heightIn(min = 44.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onDismiss).padding(horizontal = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(YuyuStrings.t("Got it"), color = colors.primaryInk, fontSize = 14.sp, fontWeight = FontWeight.Medium)
        }
    }
}
