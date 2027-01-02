package com.anzhiyu.yuyucode.android.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.PopupProperties
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.formatModelChoiceLabel
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.app.shouldApplyDeferredNavigation
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.bots.PersonalAgentBadgePill
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinMenuDropdownEntry
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesDropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.SessionIdCopyActions
import com.anzhiyu.yuyucode.android.ui.common.copyResumeCommandToClipboard
import com.anzhiyu.yuyucode.android.ui.common.copySessionIdToClipboard
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.projects.ProjectRpcActions
import com.anzhiyu.yuyucode.kit.client.runningWork
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.RunningWork
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec

/** Request payload for confirming archive of a session that has running sub-sessions. */
internal data class ArchiveSessionAsk(
    val host: HostModel,
    val summary: SessionSummary,
    val kids: List<SessionSummary>,
)

/**
 * Resolves whether archiving [summary] requires confirmation (any descendant user sub-session
 * is currently working), or archives directly with an Undo toast.
 */
internal fun handleArchiveSessionRequest(
    app: AppModel,
    host: HostModel,
    summary: SessionSummary,
    onAsk: (ArchiveSessionAsk) -> Unit,
) {
    val kids = ProjectRpcActions.userSubSessionsOf(host.state.value, summary.id)
    if (kids.any { it.hasOpenTurn }) {
        onAsk(ArchiveSessionAsk(host = host, summary = summary, kids = kids))
    } else {
        archiveSessionWithUndo(app = app, host = host, summary = summary, cascadeChildren = true)
    }
}

/** Archives [summary] (clearing any pin) and shows an Undo toast that restores the pin place. */
internal fun archiveSessionWithUndo(
    app: AppModel,
    host: HostModel,
    summary: SessionSummary,
    cascadeChildren: Boolean,
) {
    host.archiveSession(
        sessionId = summary.id,
        cascadeChildren = cascadeChildren,
        showUndoToast = true,
    )
}

/**
 * Full session long-press menu:
 * Stop (while running), Pin (top-level user sessions only, opening pin places), Mark as read/unread,
 * Rename…, Mute/Unmute notifications, Fork, New sub-session, Pull request #N, Copy resume command,
 * Copy session ID, Archive (or Archive all + Archive only this session), and Delete….
 */
@Composable
internal fun ColumnScope.HomeSessionContextMenuItems(
    app: AppModel,
    host: HostModel,
    session: SessionSummary,
    hasKids: Boolean,
    online: Boolean,
    showComputerPlace: Boolean,
    onDismiss: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    onOpenPinPlaces: () -> Unit,
    onPinDirect: (PinPlace?) -> Unit,
    onMarkReadToggle: () -> Unit,
    onRename: () -> Unit,
    onArchiveAll: () -> Unit,
    onArchiveOnlyThis: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val hostState = host.state.value
    val isMuted = remember(host.cachedNotificationChoices.muted, session.id) {
        session.id in host.cachedNotificationChoices.muted
    }
    val copyActions = remember(session) { SessionIdCopyActions.contextActionsFor(session) }
    val canPin = session.parentId == null && !session.isBotWork && !session.isBotMain
    val pinSpec = remember(
        canPin,
        session.pinnedAt,
        session.pinScope,
        session.scratch,
        showComputerPlace,
        hostState.supportsSidebarPins,
    ) {
        if (!canPin) {
            null
        } else {
            buildPinMenuSpec(
                kind = if (session.scratch) PinTargetKind.SCRATCH_SESSION else PinTargetKind.SESSION,
                isPinned = session.isPinned,
                rawScope = session.pinScope,
                showComputerPlace = showComputerPlace,
                hostSupportsSidebarPins = hostState.supportsSidebarPins,
            )
        }
    }

    if (session.hasOpenTurn) {
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Stop"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.Stop, size = 16.dp, tint = colors.ink) },
            enabled = online,
            onClick = {
                onDismiss()
                app.launchPersistentAction {
                    runCatchingActive { host.client.cancel(session.id) }
                        .onFailure { host.reportActionError(it.message) }
                }
            },
        )
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
    }

    if (pinSpec != null) {
        PinMenuDropdownEntry(
            spec = pinSpec,
            enabled = online,
            onDismissParent = onDismiss,
            onOpenPlaces = onOpenPinPlaces,
            onPickPlace = { place -> onPinDirect(place) },
            onUnpin = { onPinDirect(null) },
        )
    }

    DropdownMenuItem(
        text = {
            Text(
                text = if (session.isUnread) YuyuStrings.t("Mark as read") else YuyuStrings.t("Mark as unread"),
                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                color = colors.ink,
            )
        },
        leadingIcon = {
            YuyuIconView(
                icon = if (session.isUnread) YuyuIcon.Circle else YuyuIcon.Inbox,
                size = 16.dp,
                tint = colors.ink,
            )
        },
        enabled = online,
        onClick = {
            onDismiss()
            onMarkReadToggle()
        },
    )

    DropdownMenuItem(
        text = { Text(YuyuStrings.t("Rename…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
        leadingIcon = { YuyuIconView(icon = YuyuIcon.Edit, size = 16.dp, tint = colors.ink) },
        enabled = online,
        onClick = {
            onDismiss()
            onRename()
        },
    )

    DropdownMenuItem(
        text = {
            Text(
                text = if (isMuted) YuyuStrings.t("Unmute notifications") else YuyuStrings.t("Mute notifications"),
                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                color = colors.ink,
            )
        },
        leadingIcon = {
            YuyuIconView(
                icon = if (isMuted) YuyuIcon.Bell else YuyuIcon.BellOff,
                size = 16.dp,
                tint = colors.ink,
            )
        },
        enabled = online,
        onClick = {
            onDismiss()
            app.launchPersistentAction {
                ProjectRpcActions.setSessionMuted(host, session.id, !isMuted)
                    .onSuccess { mutedNow ->
                        app.showToast(
                            if (mutedNow) YuyuStrings.t("Notifications muted") else YuyuStrings.t("Notifications unmuted"),
                        )
                    }
                    .onFailure { host.reportActionError(it.message) }
            }
        },
    )

    HorizontalDivider(thickness = 0.5.dp, color = colors.line)

    DropdownMenuItem(
        text = { Text(YuyuStrings.t("Fork"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
        leadingIcon = { YuyuIconView(icon = YuyuIcon.GitFork, size = 16.dp, tint = colors.ink) },
        enabled = online,
        onClick = {
            val originPlace = app.currentNavigationPlace()
            onDismiss()
            app.launchPersistentAction {
                runCatchingActive { host.client.fork(session.id) }
                    .onSuccess { forked ->
                        host.refreshAll()
                        if (shouldApplyDeferredNavigation(originPlace, app.currentNavigationPlace())) {
                            onNavigate(AppRoute.Session(SessionRef(host.id, forked.id)))
                        }
                    }
                    .onFailure { host.reportActionError(it.message) }
            }
        },
    )

    DropdownMenuItem(
        text = { Text(YuyuStrings.t("New sub-session"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
        leadingIcon = { YuyuIconView(icon = YuyuIcon.Subsession, size = 16.dp, tint = colors.ink) },
        enabled = online,
        onClick = {
            onDismiss()
            onNavigate(AppRoute.NewSubSession(SessionRef(host.id, session.id)))
        },
    )

    if (copyActions.hasAnyAction) {
        HorizontalDivider(thickness = 0.5.dp, color = colors.line)
        if (copyActions.hasPullRequest) {
            val prUrl = copyActions.pullRequestUrl!!
            val prNumber = copyActions.pullRequestNumber!!
            DropdownMenuItem(
                text = {
                    Text(
                        text = YuyuStrings.tf("Pull request #%@", prNumber.toString()),
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Pr, size = 16.dp, tint = colors.ink) },
                onClick = {
                    onDismiss()
                    openExternalUrl(context, prUrl, inAppTab = true)
                },
            )
        }
        if (copyActions.hasCopyResumeCommand) {
            val resumeCmd = copyActions.resumeCommand!!
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Copy resume command"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Terminal, size = 16.dp, tint = colors.ink) },
                onClick = {
                    onDismiss()
                    copyResumeCommandToClipboard(context = context, app = app, resumeCommand = resumeCmd)
                },
            )
        }
        if (copyActions.hasCopySessionId) {
            val copySessionId = copyActions.sessionId!!
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Copy session ID"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Copy, size = 16.dp, tint = colors.ink) },
                onClick = {
                    onDismiss()
                    copySessionIdToClipboard(context = context, app = app, sessionId = copySessionId)
                },
            )
        }
    }

    HorizontalDivider(thickness = 0.5.dp, color = colors.line)

    if (session.parentId == null) {
        if (hasKids) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Archive all"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onArchiveAll()
                },
            )
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Archive only this session"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Doc, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onArchiveOnlyThis()
                },
            )
        } else {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Archive"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onArchiveAll()
                },
            )
        }
    }

    DropdownMenuItem(
        text = { Text(YuyuStrings.t("Delete…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.danger) },
        leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 16.dp, tint = colors.danger) },
        enabled = online,
        onClick = {
            onDismiss()
            onDelete()
        },
    )
}

/**
 * Confirmation bottom sheet shown before archiving a session whose sub-sessions are still running
 * (1:1 parity with iOS `ArchiveSheet`).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ArchiveSessionConfirmSheet(
    ask: ArchiveSessionAsk,
    app: AppModel,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    var workById by remember(ask.summary.id) { mutableStateOf<Map<String, RunningWork>>(emptyMap()) }

    LaunchedEffect(ask.summary.id, ask.kids) {
        val ids = ask.kids.map { it.id }
        if (ids.isEmpty()) return@LaunchedEffect
        val list = runCatching { ask.host.client.runningWork(ids) }.getOrNull().orEmpty()
        workById = list.associateBy { it.sessionId }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(top = 6.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = YuyuStrings.tf("Archive “%@”?", ask.summary.displayTitle),
                style = YuyuType.navTitle.copy(fontSize = 20.sp),
                color = colors.ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )

            Text(
                text = YuyuStrings.tf("It has %lld sub-sessions:", ask.kids.size),
                style = YuyuType.facts.copy(fontSize = 14.5.sp),
                color = colors.ink2,
            )

            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 14.dp,
                padding = PaddingValues(0.dp),
            ) {
                ask.kids.forEachIndexed { idx, kid ->
                    if (idx > 0) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    }
                    val rw = workById[kid.id]
                    val hasWork = rw != null && (
                        rw.turn || rw.waiting > 0 || rw.commands.isNotEmpty() ||
                            rw.tasks.isNotEmpty() || rw.subagents.isNotEmpty()
                        )
                    val live = kid.hasOpenTurn || hasWork
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        AgentMark(agentId = kid.agentId, size = 18.dp)
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = kid.displayTitle,
                                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val detail = buildRunningWorkDetail(rw, kid.hasOpenTurn)
                            if (detail != null) {
                                Text(
                                    text = detail,
                                    style = YuyuType.tag,
                                    color = if (live) colors.att else colors.ink3,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        if (live) {
                            DotMatrix(size = 12.dp, color = colors.fox, animated = true)
                        }
                    }
                }
            }

            // Amber warning banner
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(colors.warningTint)
                    .border(0.5.dp, colors.warning.copy(alpha = 0.25f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Alert, size = 16.dp, tint = colors.warning)
                Text(
                    text = YuyuStrings.t("Archiving all stops running sub-sessions."),
                    style = YuyuType.facts,
                    color = colors.ink,
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Archive only this"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = {
                        archiveSessionWithUndo(app, ask.host, ask.summary, cascadeChildren = false)
                        onDismiss()
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .clickable {
                            archiveSessionWithUndo(app, ask.host, ask.summary, cascadeChildren = true)
                            onDismiss()
                        },
                    shape = RoundedCornerShape(12.dp),
                    color = colors.danger,
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = YuyuStrings.t("Stop and archive all"),
                            style = YuyuType.button.copy(fontWeight = FontWeight.SemiBold),
                            color = Color.White,
                        )
                    }
                }
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Ghost,
                    onClick = onDismiss,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

private fun buildRunningWorkDetail(rw: RunningWork?, working: Boolean): String? {
    if (rw != null) {
        val parts = mutableListOf<String>()
        if (rw.waiting > 0) parts.add(YuyuStrings.tf("%lld waiting", rw.waiting))
        if (rw.turn) parts.add(YuyuStrings.t("Running"))
        if (rw.commands.isNotEmpty()) parts.add(rw.commands.first())
        if (rw.subagents.isNotEmpty()) parts.add(YuyuStrings.tf("%d sub-agents", rw.subagents.size))
        if (rw.tasks.isNotEmpty()) parts.add(YuyuStrings.tf("%d tasks", rw.tasks.size))
        if (parts.isNotEmpty()) return parts.joinToString(" · ")
    }
    return if (working) YuyuStrings.t("Running") else null
}

/**
 * Full iOS-parity project context menu for Home project rows (both Project List & Tree modes).
 */
@Composable
internal fun HomeProjectContextMenu(
    item: HomeProject,
    expanded: Boolean,
    showOpenProject: Boolean,
    online: Boolean,
    showComputerPlace: Boolean,
    onDismiss: () -> Unit,
    onOpenProject: () -> Unit,
    onNewSession: () -> Unit,
    onMarkAllRead: () -> Unit,
    onPinPlace: (PinPlace?) -> Unit,
    onChangeSessionSort: (SessionSort) -> Unit,
    onEditProject: () -> Unit,
    onWorktreeSettings: () -> Unit,
    onImportSessions: () -> Unit,
    onShowArchived: () -> Unit,
    onOpenPanel: (SessionPanelKind) -> Unit,
    onOpenTerminal: () -> Unit,
    onArchiveProject: () -> Unit,
    onRemoveProject: () -> Unit,
    focusable: Boolean = true,
) {
    val colors = Palette.colors
    var sortSubmenuOpen by remember(item.id) { mutableStateOf(false) }
    var pinSubmenuOpen by remember(item.id) { mutableStateOf(false) }
    val pinSpec = remember(
        item.project == null,
        item.pinnedAt,
        item.pinScope,
        showComputerPlace,
        item.hostState.supportsSidebarPins,
    ) {
        buildPinMenuSpec(
            kind = if (item.project == null) PinTargetKind.NO_PROJECT else PinTargetKind.PROJECT,
            isPinned = item.isPinned,
            rawScope = item.pinScope,
            showComputerPlace = showComputerPlace,
            hostSupportsSidebarPins = item.hostState.supportsSidebarPins,
        )
    }

    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = focusable),
    ) {
        if (showOpenProject) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Open project"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.FolderOpen, size = 16.dp, tint = colors.ink) },
                onClick = {
                    onDismiss()
                    onOpenProject()
                },
            )
        }
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("New session"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.NewSession, size = 16.dp, tint = colors.ink) },
            enabled = online && item.project?.missing != true,
            onClick = {
                onDismiss()
                onNewSession()
            },
        )
        DropdownMenuItem(
            text = { Text(YuyuStrings.t("Mark all as read"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.CheckDouble, size = 16.dp, tint = colors.ink) },
            enabled = item.hasUnread,
            onClick = {
                onDismiss()
                onMarkAllRead()
            },
        )

        HorizontalDivider(thickness = 0.5.dp, color = colors.line)

        PinMenuDropdownEntry(
            spec = pinSpec,
            enabled = online,
            onDismissParent = onDismiss,
            onOpenPlaces = { pinSubmenuOpen = true },
            onPickPlace = { place -> onPinPlace(place) },
            onUnpin = { onPinPlace(null) },
        )

        DropdownMenuItem(
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(YuyuStrings.t("Sort by"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink)
                    Text(sessionSortLabel(item.currentSessionSort), style = YuyuType.facts, color = colors.ink3)
                }
            },
            leadingIcon = { YuyuIconView(icon = YuyuIcon.Sort, size = 16.dp, tint = colors.ink) },
            trailingIcon = { YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint) },
            enabled = online,
            onClick = {
                onDismiss()
                sortSubmenuOpen = true
            },
        )

        if (item.project != null) {
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Edit project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Edit, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onEditProject()
                },
            )
            if (item.project.isRepository) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Worktree settings…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.GitFork, size = 16.dp, tint = colors.ink) },
                    enabled = online && !item.project.missing,
                    onClick = {
                        onDismiss()
                        onWorktreeSettings()
                    },
                )
            }
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Import sessions…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Download, size = 16.dp, tint = colors.ink) },
                enabled = online && !item.project.missing,
                onClick = {
                    onDismiss()
                    onImportSessions()
                },
            )
        }

        if (item.archivedCount > 0) {
            DropdownMenuItem(
                text = {
                    Text(
                        text = "${YuyuStrings.t("Archived sessions")} (${item.archivedCount})",
                        style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                        color = colors.ink,
                    )
                },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                onClick = {
                    onDismiss()
                    onShowArchived()
                },
            )
        }

        if (item.project != null) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Files"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Folder, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onOpenPanel(SessionPanelKind.Files)
                },
            )
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Changes"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Branch, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onOpenPanel(SessionPanelKind.Changes)
                },
            )
            if (item.panelSession != null) {
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Artifacts"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                    leadingIcon = { YuyuIconView(icon = YuyuIcon.Artifacts, size = 16.dp, tint = colors.ink) },
                    enabled = online,
                    onClick = {
                        onDismiss()
                        onOpenPanel(SessionPanelKind.Artifacts)
                    },
                )
                if (item.hostState.terminalAllowed && !item.project.missing) {
                    DropdownMenuItem(
                        text = { Text(YuyuStrings.t("Open in terminal"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                        leadingIcon = { YuyuIconView(icon = YuyuIcon.Terminal, size = 16.dp, tint = colors.ink) },
                        enabled = online,
                        onClick = {
                            onDismiss()
                            onOpenTerminal()
                        },
                    )
                }
            }
        }

        if (item.project != null) {
            HorizontalDivider(thickness = 0.5.dp, color = colors.line)
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Archive project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Archive, size = 16.dp, tint = colors.ink) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onArchiveProject()
                },
            )
            DropdownMenuItem(
                text = { Text(YuyuStrings.t("Remove project…"), style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.danger) },
                leadingIcon = { YuyuIconView(icon = YuyuIcon.Trash, size = 16.dp, tint = colors.danger) },
                enabled = online,
                onClick = {
                    onDismiss()
                    onRemoveProject()
                },
            )
        }
    }

    if (pinSubmenuOpen && pinSpec is PinMenuSpec.Places) {
        PinPlacesDropdownMenu(
            expanded = pinSubmenuOpen,
            spec = pinSpec,
            hostName = item.hostState.name,
            onDismiss = { pinSubmenuOpen = false },
            onPickPlace = { place -> onPinPlace(place) },
            onUnpin = { onPinPlace(null) },
        )
    }

    if (sortSubmenuOpen) {
        DropdownMenu(
            expanded = sortSubmenuOpen,
            onDismissRequest = { sortSubmenuOpen = false },
        ) {
            listOf(
                SessionSort.ACTIVITY to YuyuStrings.t("Recent activity"),
                SessionSort.CREATED to YuyuStrings.t("Created"),
                SessionSort.NAME to YuyuStrings.t("Name"),
                SessionSort.CUSTOM to YuyuStrings.t("Custom"),
            ).forEach { (option, label) ->
                DropdownMenuItem(
                    text = { Text(label, style = YuyuType.rowTitle.copy(fontSize = 14.5.sp), color = colors.ink) },
                    trailingIcon = if (item.currentSessionSort == option) {
                        { YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control) }
                    } else null,
                    onClick = {
                        sortSubmenuOpen = false
                        onChangeSessionSort(option)
                    },
                )
            }
        }
    }
}

internal fun sessionSortLabel(sort: SessionSort): String = when (sort) {
    SessionSort.ACTIVITY -> YuyuStrings.t("Recent activity")
    SessionSort.CREATED -> YuyuStrings.t("Created")
    SessionSort.NAME -> YuyuStrings.t("Name")
    SessionSort.CUSTOM -> YuyuStrings.t("Custom")
    SessionSort.PIN -> YuyuStrings.t("Pinned")
}

/** Confirmation dialog for archiving a project on its host (with Undo toast support). */
@Composable
internal fun ArchiveProjectConfirmDialog(
    app: AppModel,
    host: HostModel,
    project: Project,
    onDismiss: () -> Unit,
    onArchived: () -> Unit = {},
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var working by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = { if (!working) onDismiss() },
        containerColor = colors.card,
        title = {
            Text(
                text = YuyuStrings.tf("Archive “%@”?", project.name),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
        },
        text = {
            Text(
                text = YuyuStrings.t("Hides the project and its sessions from Home. Your files on disk stay untouched."),
                style = YuyuType.body,
                color = colors.ink2,
            )
        },
        dismissButton = {
            TextButton(enabled = !working, onClick = onDismiss) {
                Text(YuyuStrings.t("Cancel"), color = colors.ink2)
            }
        },
        confirmButton = {
            TextButton(
                enabled = !working,
                onClick = {
                    working = true
                    val prevPinned = project.isPinned
                    val prevScope = project.pinScope
                    scope.launch {
                        ProjectRpcActions.archiveProject(host, project.path)
                            .onSuccess {
                                working = false
                                onDismiss()
                                onArchived()
                                app.showAsyncToast(
                                    message = YuyuStrings.t("Project archived"),
                                    actionLabel = YuyuStrings.t("Undo"),
                                    onAction = {
                                        ProjectRpcActions.unarchiveProject(host, project.path)
                                            .onSuccess {
                                                if (prevPinned) {
                                                    val restoreScope = if (
                                                        prevScope == PinScope.SIDEBAR &&
                                                        host.state.value.supportsSidebarPins
                                                    ) {
                                                        PinScope.SIDEBAR
                                                    } else {
                                                        PinScope.GLOBAL
                                                    }
                                                    ProjectRpcActions.pinProject(
                                                        host = host,
                                                        path = project.path,
                                                        pinned = true,
                                                        scope = restoreScope,
                                                    )
                                                }
                                            }
                                            .onFailure { err ->
                                                app.showToast(
                                                    err.message?.takeIf { it.isNotBlank() }
                                                        ?: YuyuStrings.t("Undo failed"),
                                                )
                                            }
                                    },
                                )
                            }
                            .onFailure { err ->
                                working = false
                                host.reportActionError(err.message)
                            }
                    }
                },
            ) {
                if (working) {
                    // color-role: the dots take the button's own ink
                    DotMatrix(size = 13.dp, color = colors.control, animated = true)
                } else {
                    Text(YuyuStrings.t("Archive"), color = colors.control)
                }
            }
        },
    )
}

/**
 * Bot long-press peek preview & context actions sheet (opened when holding a Bot tile without
 * dragging it to reorder). [place] is the Bot's among the [places] a move can take it to, -1 for one
 * that keeps the front.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotPeekContextSheet(
    item: HomeBotItem,
    place: Int,
    places: Int,
    onMoveTo: (place: Int) -> Unit,
    pinSpec: PinMenuSpec,
    onDismiss: () -> Unit,
    onOpenBot: () -> Unit,
    onNewChat: () -> Unit,
    onOpenPinPlaces: () -> Unit,
    onPinDirect: (PinPlace?) -> Unit,
    onOpenTasks: () -> Unit,
    onTogglePause: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val colors = Palette.colors
    val bot = item.bot
    val hostState = item.hostState
    val online = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val botRequests = remember(hostState.botRequests, bot.id) {
        hostState.botRequests.filter { it.botId == bot.id }
    }
    val workingReqs = remember(botRequests) {
        botRequests.filter { it.status == BotRequestStatus.Running }
    }
    val queuedReqs = remember(botRequests) {
        botRequests.filter {
            it.status == BotRequestStatus.Queued || it.status == BotRequestStatus.WaitingHost
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Peek summary card
            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 16.dp,
                padding = PaddingValues(14.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    BotAvatarView(
                        avatar = bot.avatar,
                        name = bot.name,
                        size = 46.dp,
                        botId = bot.id,
                        host = item.host,
                        status = bot.effectiveStatus,
                        isPrivate = bot.isPrivate,
                        offline = !online,
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = bot.name,
                                style = YuyuType.navTitle.copy(fontSize = 16.5.sp),
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            if (hostState.isPersonalBot(bot.id)) {
                                PersonalAgentBadgePill()
                            }
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            HostSystemIcon(system = hostState.platform, size = 11.dp, tint = colors.ink3)
                            val meta = listOfNotNull(
                                hostState.name,
                                hostState.formatModelChoiceLabel(bot.agentId, bot.model),
                            ).joinToString(" · ")
                            Text(
                                text = meta,
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                Spacer(Modifier.height(10.dp))
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                Spacer(Modifier.height(10.dp))

                when {
                    bot.paused -> {
                        Text(
                            text = YuyuStrings.t("Paused"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                    workingReqs.isNotEmpty() || queuedReqs.isNotEmpty() -> {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (workingReqs.isNotEmpty()) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    DotMatrix(size = 11.dp, color = colors.fox, animated = online)
                                    Text(
                                        text = YuyuStrings.tf("%d running", workingReqs.size),
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.ink,
                                    )
                                }
                                workingReqs.take(2).forEach { req ->
                                    Text(
                                        text = req.title.ifBlank { req.prompt },
                                        style = YuyuType.facts,
                                        color = colors.ink2,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            if (queuedReqs.isNotEmpty()) {
                                Text(
                                    text = YuyuStrings.tf("%lld queued", queuedReqs.size),
                                    style = YuyuType.tag,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                    else -> {
                        Text(
                            text = YuyuStrings.t("Nothing to do right now"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }

            // Action menu card
            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                cornerRadius = 16.dp,
                padding = PaddingValues(0.dp),
            ) {
                BotPeekActionRow(
                    icon = YuyuIcon.Chat,
                    title = YuyuStrings.t("Open Bot"),
                    enabled = true,
                    onClick = {
                        onDismiss()
                        onOpenBot()
                    },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                BotPeekActionRow(
                    icon = YuyuIcon.NewSession,
                    title = YuyuStrings.t("New chat"),
                    enabled = online,
                    onClick = {
                        onDismiss()
                        onNewChat()
                    },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                val pinEnabled = online || !hostState.supportsSidebarPins
                when (pinSpec) {
                    is PinMenuSpec.PlainToggle -> {
                        BotPeekActionRow(
                            icon = if (pinSpec.isPinned) YuyuIcon.Unpin else YuyuIcon.Pin,
                            title = if (pinSpec.isPinned) YuyuStrings.t("Unpin") else YuyuStrings.t("Pin"),
                            enabled = pinEnabled,
                            onClick = {
                                onDismiss()
                                onPinDirect(if (pinSpec.isPinned) null else pinSpec.targetPlace)
                            },
                        )
                    }
                    is PinMenuSpec.Places -> {
                        BotPeekActionRow(
                            icon = YuyuIcon.Pin,
                            title = YuyuStrings.t("Pin"),
                            enabled = pinEnabled,
                            showChevron = true,
                            onClick = {
                                onDismiss()
                                onOpenPinPlaces()
                            },
                        )
                    }
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                BotPeekActionRow(
                    icon = YuyuIcon.TaskDaily,
                    title = YuyuStrings.t("Tasks"),
                    enabled = true,
                    onClick = {
                        onDismiss()
                        onOpenTasks()
                    },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                BotPeekActionRow(
                    icon = if (bot.paused) YuyuIcon.Play else YuyuIcon.Pause,
                    title = if (bot.paused) YuyuStrings.t("Resume") else YuyuStrings.t("Pause"),
                    enabled = online,
                    onClick = {
                        onDismiss()
                        onTogglePause()
                    },
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                BotPeekActionRow(
                    icon = YuyuIcon.Settings,
                    title = YuyuStrings.t("Bot settings"),
                    enabled = online,
                    onClick = {
                        onDismiss()
                        onOpenSettings()
                    },
                )
                if (place >= 0 && places > 1) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 46.dp))
                    BotPeekReorderRow(place = place, places = places, onMoveTo = onMoveTo)
                }
            }
        }
    }
}

/** The moves dragging makes in the strip. The sheet stays open, so that one can follow another. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BotPeekReorderRow(place: Int, places: Int, onMoveTo: (place: Int) -> Unit) {
    val colors = Palette.colors
    val chinese = YuyuStrings.isChinese()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        YuyuIconView(icon = YuyuIcon.Drag, size = 18.dp, tint = colors.ink)
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(start = 12.dp),
        ) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = YuyuServiceText.botReorder(chinese),
                    style = YuyuType.rowTitle.copy(fontSize = 15.sp),
                    color = colors.ink,
                    modifier = Modifier.alignByBaseline(),
                )
                Text(
                    text = "${place + 1}/$places",
                    style = YuyuType.facts,
                    color = colors.ink3,
                    modifier = Modifier
                        .alignByBaseline()
                        .semantics {
                            contentDescription = YuyuStrings.tf("%lld of %lld", place + 1, places)
                            liveRegion = LiveRegionMode.Polite
                        },
                )
            }
            Text(text = YuyuServiceText.botReorderHint(chinese), style = YuyuType.facts, color = colors.ink3)
        }
        // The icon set has the arrow to a line on the right only.
        BotPeekMoveButton(
            icon = YuyuIcon.ArrowRightToLine,
            label = YuyuStrings.t("Move to front"),
            enabled = place > 0,
            modifier = Modifier.graphicsLayer { scaleX = -1f },
            onClick = { onMoveTo(0) },
        )
        BotPeekMoveButton(
            icon = YuyuIcon.ArrowLeft,
            label = YuyuStrings.t("Move left"),
            enabled = place > 0,
            onClick = { onMoveTo(place - 1) },
        )
        BotPeekMoveButton(
            icon = YuyuIcon.ArrowRight,
            label = YuyuStrings.t("Move right"),
            enabled = place < places - 1,
            onClick = { onMoveTo(place + 1) },
        )
    }
}

@Composable
private fun BotPeekMoveButton(
    icon: YuyuIcon,
    label: String,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val haptics = rememberYuyuHaptics()
    Box(
        modifier = modifier
            .size(44.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button) {
                haptics.segmentTick()
                onClick()
            }
            .alpha(if (enabled) 1f else 0.45f),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = Palette.colors.ink, contentDescription = label)
    }
}

@Composable
private fun BotPeekActionRow(
    icon: YuyuIcon,
    title: String,
    enabled: Boolean,
    showChevron: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(enabled = enabled, onClick = onClick)
            .alpha(if (enabled) 1f else 0.45f)
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        YuyuIconView(icon = icon, size = 18.dp, tint = colors.ink)
        Text(
            text = title,
            style = YuyuType.rowTitle.copy(fontSize = 15.sp),
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
        if (showChevron) {
            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 14.dp, tint = colors.faint)
        }
    }
}
