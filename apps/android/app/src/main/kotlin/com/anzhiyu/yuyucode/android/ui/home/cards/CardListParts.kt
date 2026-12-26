package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletDetailHasBack
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarDocked
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarOpen
import com.anzhiyu.yuyucode.android.ui.main.LocalTabletSidebarToggle
import com.anzhiyu.yuyucode.android.ui.main.TabletSidebarToggleButton
import com.anzhiyu.yuyucode.android.ui.projects.formatYearMonthHeader
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.model.HomeListState
import com.anzhiyu.yuyucode.kit.model.ProjectSessionGroup.Kind
import com.anzhiyu.yuyucode.kit.model.SessionListSection
import com.anzhiyu.yuyucode.kit.model.sessionSectionCount
import kotlinx.coroutines.delay

@Composable
internal fun listClock(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    return now
}

@Composable
internal fun CardListHeader(
    title: String,
    subtitle: String,
    onBack: () -> Unit,
    waitingElsewhere: Int = 0,
    mark: (@Composable () -> Unit)? = null,
    onTitle: (() -> Unit)? = null,
    titleMenu: @Composable () -> Unit = {},
    actions: @Composable () -> Unit,
) {
    val colors = Palette.colors
    val toggle = LocalTabletSidebarToggle.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (toggle != null) TabletSidebarToggleButton(isOpen = LocalTabletSidebarOpen.current, onClick = toggle)
        if (toggle == null || !LocalTabletSidebarDocked.current || LocalTabletDetailHasBack.current) {
            SessionBackButton(otherWaitingCount = waitingElsewhere, onClick = onBack)
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Column(
                Modifier.then(if (onTitle != null) Modifier.clickable(role = Role.Button, onClick = onTitle) else Modifier)
                    .padding(horizontal = 8.dp, vertical = 5.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    mark?.invoke()
                    Text(
                        title, Modifier.weight(1f, false), fontSize = 17.sp, fontWeight = FontWeight.SemiBold,
                        color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(subtitle, fontSize = 13.sp, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            titleMenu()
        }
        Box { actions() }
    }
}

@Composable
internal fun CardListButton(
    label: String,
    enabled: Boolean = true,
    icon: YuyuIcon? = null,
    onClick: () -> Unit,
) {
    Row(
        Modifier.defaultMinSize(minWidth = 44.dp, minHeight = 44.dp).clip(CircleShape)
            .background(Palette.colors.card).clickable(enabled, role = Role.Button, onClick = onClick)
            .alpha(if (enabled) 1f else 0.45f).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        if (icon != null) YuyuIconView(icon, tint = Palette.colors.ink, contentDescription = label)
        else Text(label, color = Palette.colors.ink, fontSize = 15.sp)
    }
}

@Composable
internal fun ListMenuItem(label: String, enabled: Boolean = true, checked: Boolean = false, action: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label, color = if (enabled) Palette.colors.ink else Palette.colors.ink3) },
        trailingIcon = if (checked) {
            { YuyuIconView(YuyuIcon.Check, size = 16.dp, tint = Palette.colors.ink) }
        } else null,
        enabled = enabled,
        onClick = action,
    )
}

@Composable
internal fun CardSearch(query: String, hint: String, onChange: (String) -> Unit) {
    val colors = Palette.colors
    BasicTextField(
        value = query,
        onValueChange = onChange,
        singleLine = true,
        textStyle = YuyuType.rowTitle.copy(color = colors.ink, fontSize = 16.sp),
        cursorBrush = SolidColor(colors.control),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = hint },
        decorationBox = { input ->
            Row(
                Modifier.fillMaxWidth().background(colors.card, RoundedCornerShape(15.dp))
                    .heightIn(min = 44.dp).padding(start = 13.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(YuyuIcon.Search, tint = colors.ink3, size = 17.dp)
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) Text(hint, color = colors.ink3, fontSize = 16.sp)
                    input()
                }
                if (query.isNotEmpty()) {
                    Box(Modifier.size(44.dp).clickable { onChange("") }, contentAlignment = Alignment.Center) {
                        YuyuIconView(YuyuIcon.XCircle, tint = colors.ink3, contentDescription = YuyuStrings.t("Clear"))
                    }
                }
            }
        },
    )
}

@Composable
internal fun ListMessage(text: String) {
    Text(text, Modifier.fillMaxWidth().padding(12.dp), color = Palette.colors.ink2, fontSize = 14.sp)
}

@Composable
internal fun CardComposeButton(title: String, agentId: String?, enabled: Boolean, onClick: () -> Unit) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).clip(CircleShape)
            .background(colors.card).border(0.5.dp, colors.lineSubtle, CircleShape)
            .clickable(enabled, role = Role.Button, onClick = onClick).alpha(if (enabled) 1f else 0.45f)
            .heightIn(min = 56.dp).padding(horizontal = 17.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!agentId.isNullOrBlank()) AgentMark(agentId, size = 22.dp)
        Text(title, Modifier.weight(1f), fontSize = 16.sp, color = colors.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
        YuyuIconView(YuyuIcon.NewSession, size = 20.dp, tint = colors.ink2)
    }
}

@Composable
internal fun SectionLabel(
    title: String,
    count: Int,
    waiting: Boolean = false,
    expanded: Boolean? = null,
    onClick: () -> Unit = {},
) {
    val colors = Palette.colors
    Row(
        Modifier.fillMaxWidth().background(colors.app).then(
            if (expanded == null) Modifier.heightIn(min = 36.dp)
            else Modifier.clip(RoundedCornerShape(18.dp)).background(colors.card)
                .clickable(role = Role.Button, onClick = onClick).heightIn(min = 54.dp),
        ).padding(horizontal = if (expanded == null) 8.dp else 14.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            title, Modifier.weight(1f, false), fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
            color = if (waiting) colors.att else colors.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        Text(count.toString(), color = colors.ink3, fontSize = 15.sp)
        if (expanded != null) {
            YuyuIconView(
                if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                size = 16.dp, tint = colors.ink3,
                contentDescription = YuyuStrings.t(if (expanded) "Collapse" else "Expand"),
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
internal fun <T> LazyListScope.cardSections(
    sections: Map<SessionListSection, List<T>>,
    expanded: List<String>,
    onExpand: (List<String>) -> Unit,
    searching: Boolean,
    key: (T) -> String,
    projectLabel: (T) -> String = { "" },
    batchStates: (T) -> List<HomeListState> = { emptyList() },
    row: @Composable (T) -> Unit,
) {
    for ((section, entries) in sections) {
        val id = "section/$section"
        val kind = (section as? SessionListSection.Group)?.kind
        val folded = kind == Kind.ThisWeek || kind is Kind.Month || section is SessionListSection.Project
        val open = !folded || searching || id in expanded
        if (section != SessionListSection.Main) {
            stickyHeader(key = id) {
                val title = when (section) {
                    SessionListSection.Waiting -> YuyuStrings.t("Needs you")
                    SessionListSection.Running -> YuyuStrings.t("Running")
                    is SessionListSection.Project -> projectLabel(entries.first())
                    else -> when (kind) {
                        Kind.Pinned -> YuyuStrings.t("Pinned")
                        Kind.Today -> YuyuStrings.t("Today")
                        Kind.Yesterday -> YuyuStrings.t("Yesterday")
                        Kind.ThisWeek -> YuyuStrings.t("Earlier this week")
                        is Kind.Month -> formatYearMonthHeader(kind.yearMonth)
                        else -> YuyuStrings.t("Sessions")
                    }
                }
                SectionLabel(
                    title, sessionSectionCount(section, entries, batchStates), waiting = section == SessionListSection.Waiting,
                    expanded = open.takeIf { folded && !searching },
                ) { onExpand(if (open) expanded - id else expanded + id) }
            }
        }
        if (open) items(entries, key = { "row/${key(it)}" }) { row(it) }
    }
}

@Composable
internal fun ListRenameDialog(
    title: String,
    initial: String,
    enabled: Boolean,
    onDismiss: () -> Unit,
    onSave: (String) -> Unit,
) {
    var name by rememberSaveable(initial) { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Palette.colors.card,
        title = { Text(title, color = Palette.colors.ink) },
        text = { YuyuDialogTextField(name, { name = it }) },
        dismissButton = { TextButton(onClick = onDismiss) { Text(YuyuStrings.t("Cancel")) } },
        confirmButton = {
            TextButton(enabled = enabled && name.isNotBlank(), onClick = { onSave(name.trim()) }) {
                Text(YuyuStrings.t("Save"))
            }
        },
    )
}

@Composable
internal fun ListConfirmDialog(
    title: String,
    detail: String,
    action: String,
    enabled: Boolean,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Palette.colors.card,
        title = { Text(title, color = Palette.colors.ink) },
        text = { Text(detail, Modifier.verticalScroll(rememberScrollState()), color = Palette.colors.ink2) },
        dismissButton = { TextButton(onClick = onDismiss) { Text(YuyuStrings.t("Cancel")) } },
        confirmButton = {
            TextButton(enabled = enabled, onClick = onConfirm) { Text(action, color = Palette.colors.danger) }
        },
    )
}
