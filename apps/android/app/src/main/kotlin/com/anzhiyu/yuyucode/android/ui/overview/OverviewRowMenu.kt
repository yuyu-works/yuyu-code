package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.PinActionRunner
import com.anzhiyu.yuyucode.android.ui.common.PinMenuDropdownEntry
import com.anzhiyu.yuyucode.android.ui.common.PinPlacesBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.PinSheetRequest
import com.anzhiyu.yuyucode.android.ui.home.cards.ListConfirmDialog
import com.anzhiyu.yuyucode.android.ui.home.cards.ListMenuItem
import com.anzhiyu.yuyucode.android.ui.home.cards.ListRenameDialog
import com.anzhiyu.yuyucode.kit.client.updateTask
import com.anzhiyu.yuyucode.kit.model.PinMenuSpec
import com.anzhiyu.yuyucode.kit.model.PinPlace
import com.anzhiyu.yuyucode.kit.model.PinTargetKind
import com.anzhiyu.yuyucode.kit.model.buildPinMenuSpec
import kotlinx.coroutines.CancellationException

/** Use the same pin destinations and confirmation dialogs as Home. */
@Composable
internal fun OverviewRowMenu(
    app: AppModel,
    item: OverviewWorkItem,
    expanded: Boolean,
    busy: Boolean,
    dismiss: () -> Unit,
    navigate: (AppRoute) -> Unit,
    apply: (OverviewAction) -> Unit,
) {
    val host = item.host
    val session = item.session
    val task = item.task
    var rename by remember(host, item.id) { mutableStateOf(false) }
    var delete by remember(host, item.id) { mutableStateOf(false) }
    var showPlaces by remember(host, item.id) { mutableStateOf(false) }
    if (!expanded && !rename && !delete && !showPlaces) return
    val canEdit = task != null || (session != null && !session.isBotMain && !session.isBotWork)
    fun connected() = host.isOnline && app.hostById(host.id) === host && item.state.accountId == host.state.value.accountId
    val enabled = connected() && !busy
    val computers = app.state.value.hosts.size > 1
    val pinKind = when {
        task != null -> PinTargetKind.TASK
        !canEdit || session == null || session.parentId != null -> null
        session.scratch -> PinTargetKind.SCRATCH_SESSION
        else -> PinTargetKind.SESSION
    }
    val pin = pinKind?.let {
        buildPinMenuSpec(
            it, task?.isPinned == true || session?.isPinned == true, task?.pinScope ?: session?.pinScope,
            computers, item.state.supportsSidebarPins,
        )
    }
    fun choose(place: PinPlace?) {
        if (!connected()) return
        if (session != null) PinActionRunner.pinSession(app, host, session.id, place, computers, alwaysShowToast = true)
        if (task != null) PinActionRunner.pinTask(app, host, task.id, place, computers, alwaysShowToast = true)
    }
    DropdownMenu(expanded = expanded, onDismissRequest = dismiss) {
        item.destination(app)?.let { route ->
            val open = when {
                item.routine != null -> YuyuStrings.t("Open routine")
                task != null -> YuyuStrings.t("Open task")
                route is AppRoute.BotChat -> YuyuStrings.t("Open Bot")
                session != null -> YuyuStrings.t("Open session")
                else -> YuyuStrings.t("Open")
            }
            ListMenuItem(open) { dismiss(); navigate(route) }
        }
        if (pin != null) PinMenuDropdownEntry(
            spec = pin, enabled = enabled, onDismissParent = dismiss,
            onOpenPlaces = { showPlaces = true }, onPickPlace = ::choose, onUnpin = { choose(null) },
        )
        if (canEdit) {
            val unread = task?.unread == true || session?.isUnread == true
            ListMenuItem(if (unread) YuyuStrings.t("Mark as read") else YuyuStrings.t("Mark as unread"), enabled) {
                dismiss()
                if (connected()) {
                    task?.let { host.markTaskUnread(it.id, !unread) }
                    session?.let { host.markSessionUnread(it.id, !unread) }
                }
            }
            ListMenuItem(YuyuStrings.t("Rename…"), enabled) { dismiss(); rename = true }
            if (session != null) ListMenuItem(YuyuStrings.t("New sub-session"), enabled) {
                dismiss()
                navigate(AppRoute.NewSubSession(SessionRef(host.id, session.id)))
            }
        }
        if (item.canResume) ListMenuItem(YuyuStrings.t("Resume"), enabled) {
            dismiss()
            apply(OverviewAction.RESUME)
        }
        if (item.canStop) ListMenuItem(YuyuStrings.t("Stop"), enabled) {
            dismiss()
            apply(OverviewAction.STOP)
        }
        if (item.canArchive) {
            ListMenuItem(YuyuStrings.t("Archive"), enabled) { dismiss(); apply(OverviewAction.ARCHIVE) }
            if (canEdit) ListMenuItem(YuyuStrings.t("Delete…"), enabled) { dismiss(); delete = true }
        }
    }
    if (showPlaces && enabled && pin is PinMenuSpec.Places) {
        PinPlacesBottomSheet(
            request = PinSheetRequest(item.title, item.state.name, pin, ::choose) { choose(null) },
            onDismiss = { showPlaces = false },
        )
    }
    if (rename && canEdit) {
        ListRenameDialog(
            if (task == null) YuyuStrings.t("Rename session") else YuyuStrings.t("Rename task"),
            item.title, enabled, { rename = false },
        ) { name ->
            rename = false
            if (session != null && connected()) host.renameSession(session.id, name)
            if (task != null) app.launchPersistentAction {
                if (!connected()) return@launchPersistentAction
                try {
                    host.client.updateTask(task.id, title = name)
                    host.scheduleRefresh()
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    app.showToast(error.message ?: YuyuStrings.t("Could not update item"))
                }
            }
        }
    }
    if (delete && canEdit && item.canArchive) {
        ListConfirmDialog(
            if (task == null) YuyuStrings.t("Delete session?") else YuyuStrings.t("Delete task?"),
            YuyuStrings.tf("This permanently deletes \"%@\".", item.title),
            YuyuStrings.t("Delete"), enabled, { delete = false },
        ) {
            delete = false
            if (connected()) {
                if (task != null && host.state.value.tasks.firstOrNull { it.id == task.id } == task) host.deleteTask(task.id)
                if (session != null && host.state.value.session(session.id) == session) host.deleteSession(session.id)
            }
        }
    }
}
