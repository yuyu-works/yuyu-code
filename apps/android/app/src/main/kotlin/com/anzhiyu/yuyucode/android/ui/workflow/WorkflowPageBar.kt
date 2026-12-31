package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.PinMenuDropdownEntry
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletDetailHasBack
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarDocked
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarOpen
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarToggle
import com.anzhiyu.yuyucode.android.ui.main.TabletSidebarToggleButton
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView

/**
 * The bar of a workflow's page, on the page's own ground: where [middle] stands, the conversation's
 * page has the same switch, so going between the two moves nothing. [menu] is null while there is
 * no workflow to do anything with.
 */
@Composable
internal fun WorkflowPageBar(
    onBack: () -> Unit,
    open: Boolean,
    onOpen: (Boolean) -> Unit,
    menu: (@Composable ColumnScope.() -> Unit)?,
    places: @Composable () -> Unit = {},
    middle: @Composable () -> Unit,
) {
    val sidebar = LocalTabletSidebarToggle.current
    Row(
        Modifier.fillMaxWidth().topSafeInsetPadding().heightIn(min = 54.dp).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (sidebar != null) TabletSidebarToggleButton(isOpen = LocalTabletSidebarOpen.current, onClick = sidebar)
        if (sidebar == null || !LocalTabletSidebarDocked.current || LocalTabletDetailHasBack.current) {
            SessionBackButton(otherWaitingCount = 0, onClick = onBack)
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { middle() }
        if (menu == null) Spacer(Modifier.size(48.dp)) else Box {
            YuyuGlassIconButton(
                icon = YuyuIcon.More, contentDescription = YuyuStrings.t("More"), onClick = { onOpen(true) },
                visualSize = 42.dp, hazeState = null,
            )
            DropdownMenu(
                expanded = open, onDismissRequest = { onOpen(false) }, modifier = Modifier.background(Palette.colors.card),
                content = menu,
            )
            places()
        }
    }
}

/** What can be done with a workflow and what it works on, in the menu of its page. */
@Composable
internal fun ColumnScope.WorkflowPageMenu(
    task: TaskSummary,
    enabled: Boolean,
    stopping: Boolean,
    pinSpec: PinMenuSpec,
    dismiss: () -> Unit,
    places: () -> Unit,
    pin: (PinPlace?) -> Unit,
    act: (WorkflowPageAct) -> Unit,
) {
    val line = @Composable { HorizontalDivider(thickness = 0.5.dp, color = Palette.colors.lineSubtle) }
    val row = @Composable { text: String, icon: YuyuIcon, does: WorkflowPageAct, danger: Boolean ->
        val takes = enabled && !(stopping && does == WorkflowPageAct.Stop)
        MenuRow(YuyuStrings.t(text), icon, enabled = takes, danger = danger) { act(does) }
    }
    row("Files", YuyuIcon.Folder, WorkflowPageAct.Files, false)
    row("Changes", YuyuIcon.Branch, WorkflowPageAct.Changes, false)
    line()
    PinMenuDropdownEntry(
        spec = pinSpec, enabled = enabled, onDismissParent = dismiss, onOpenPlaces = places,
        onPickPlace = pin, onUnpin = { pin(null) },
    )
    if (task.unread) row("Mark as read", YuyuIcon.Circle, WorkflowPageAct.Unread, false)
    else row("Mark as unread", YuyuIcon.MailOpen, WorkflowPageAct.Unread, false)
    row("Rename…", YuyuIcon.Edit, WorkflowPageAct.Rename, false)
    line()
    row(if (task.archivedAt == null) "Archive" else "Unarchive", YuyuIcon.Archive, WorkflowPageAct.Archive, false)
    if (task.status == TaskStatus.RUNNING) row("Stop workflow", YuyuIcon.StopCircle, WorkflowPageAct.Stop, true)
    else row("Delete…", YuyuIcon.Trash, WorkflowPageAct.Delete, true)
}

internal enum class WorkflowPageAct { Files, Changes, Unread, Rename, Archive, Stop, Delete }

/** A workflow's own name in its bar, for one that came from no conversation. It opens the [menu]. */
@Composable
internal fun WorkflowPageTitle(task: TaskSummary, view: TaskView?, away: Boolean, menu: () -> Unit) {
    val colors = Palette.colors
    val hint = YuyuStrings.t("Opens the workflow menu")
    val progress = when (task.status) {
        TaskStatus.DONE -> YuyuStrings.t("Done (workflow)")
        TaskStatus.DROPPED -> YuyuStrings.t("Ended early")
        TaskStatus.CANCELLED -> YuyuStrings.tf("Stopped at step %lld", task.stepNumber)
        else -> YuyuStrings.tf("Step %lld of %lld", task.stepNumber, task.steps.size)
    }
    Column(
        Modifier.clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = hint, role = Role.Button, onClick = menu)
            .padding(horizontal = 6.dp, vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            WorkflowRing(task, 16.dp, away = away, stroke = 2f)
            Text(
                task.title, Modifier.weight(1f, fill = false), style = cardText(15.5, 20.0, FontWeight.SemiBold),
                color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            Box(Modifier.size(16.dp).background(colors.selected, CircleShape), contentAlignment = Alignment.Center) {
                YuyuIconView(YuyuIcon.ChevronDown, size = 10.dp, tint = colors.ink3)
            }
        }
        Text(
            listOf(view?.workflow?.text(workflowLocale)?.first ?: task.workflowName, progress).filter { it.isNotBlank() }
                .joinToString(" · "),
            style = cardText(11.5, 15.0).tabular, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
}
