package com.anzhiyu.yuyucode.android.ui.workflow

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.resolveThreadRefRoute
import com.anzhiyu.yuyucode.android.ui.home.displayTitle
import com.anzhiyu.yuyucode.kit.client.sessionSummary
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskDeliveryEntry
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadRefRecord
import com.anzhiyu.yuyucode.kit.model.waitsToReturn
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withTimeoutOrNull

/**
 * What became of the conversation a workflow started from. Only its computer's own answer says that
 * it is gone: one missing from the lists here was just not asked about yet.
 */
internal sealed interface SourceState {
    /** The workflow did not start from a conversation. */
    data object None : SourceState

    /** An older host kept no record of where it started. */
    data object Missing : SourceState

    data object Checking : SourceState

    data class Here(val at: SessionSummary) : SourceState

    data class Archived(val at: SessionSummary) : SourceState

    /** Its computer is out of reach; the conversation as it was last seen here, if it was. */
    data class Away(val at: SessionSummary?) : SourceState

    data object Deleted : SourceState

    /** Asking for it failed, which says nothing about it. */
    data object Unknown : SourceState
}

internal val SourceState.session: SessionSummary?
    get() = when (this) {
        is SourceState.Here -> at
        is SourceState.Archived -> at
        is SourceState.Away -> at
        else -> null
    }

/** What became of it, in place of its agent's mark. */
internal val SourceState.icon: YuyuIcon?
    get() = when (this) {
        SourceState.Missing -> YuyuIcon.Unlink
        is SourceState.Archived -> YuyuIcon.Archive
        is SourceState.Away -> YuyuIcon.WifiOff
        SourceState.Deleted -> YuyuIcon.Trash
        SourceState.Unknown -> YuyuIcon.Help
        SourceState.None, SourceState.Checking, is SourceState.Here -> null
    }

internal val SourceState.name: String
    get() = session?.displayTitle ?: YuyuStrings.t("Original conversation")

/** There is no conversation to go back to. */
internal val SourceState.isLost: Boolean get() = this == SourceState.Deleted || this == SourceState.Missing

/** The state of a conversation the lists hold. */
internal fun sourceState(at: SessionSummary, away: Boolean, archived: Boolean): SourceState = when {
    away -> SourceState.Away(at)
    archived || at.archivedAt != null -> SourceState.Archived(at)
    else -> SourceState.Here(at)
}

/** Whether a computer is out of reach, and the try to reach it that was asked for on this page. */
@Stable
internal class Reach(val away: Boolean, val trying: Boolean, val retry: () -> Unit)

@Composable
internal fun rememberReach(host: HostModel): Reach {
    val (online, isAway) = host.state.collectSliceAsState(host.id) {
        (it.linkVisual == HostLinkVisual.Online) to it.isAway()
    }.value
    var asked by remember(host.id) { mutableIntStateOf(0) }
    var trying by remember(host.id) { mutableStateOf(false) }
    LaunchedEffect(host.id, asked) {
        if (asked == 0) return@LaunchedEffect
        // The try has begun once the computer no longer counts as away, and ends as it is back or away again.
        withTimeoutOrNull(3_000) { host.state.first { !it.isAway() } }
        host.state.first { it.linkVisual == HostLinkVisual.Online || it.isAway() }
        trying = false
    }
    return Reach(away = !online && (trying || isAway), trying = !online && trying) {
        trying = true
        asked++
        host.remote?.retry()
    }
}

/** Whether a computer is connected, for a view that shows nothing else of it. */
@Composable
internal fun rememberOnline(host: HostModel): Boolean {
    val online = remember(host) { host.state.map { it.linkVisual == HostLinkVisual.Online }.distinctUntilChanged() }
    return online.collectAsState(host.isOnline).value
}

/** What a computer said of a conversation its lists here do not hold. */
private sealed interface Asked {
    data class Found(val session: SessionSummary) : Asked
    data object Gone : Asked
    data object Failed : Asked
}

/** Where the conversation a workflow started from is, and how to ask [again] when that failed. */
@Stable
internal class SourceLookup(val state: SourceState, val asking: Boolean, val again: () -> Unit)

/** [view] tells a workflow that never had a conversation from one whose host kept no record of it. */
@Composable
internal fun rememberSource(host: HostModel, task: TaskSummary?, view: TaskView?, away: Boolean): SourceLookup {
    val lists by host.state.collectAsState()
    val id = task?.from?.sessionId ?: view?.from?.sessionId
    var asked by remember(host.id, id) { mutableStateOf<Asked?>(null) }
    var tries by remember(host.id, id) { mutableIntStateOf(0) }
    var asking by remember(host.id, id) { mutableStateOf(false) }
    val listed = id?.let(lists::session)
    val online = lists.linkVisual == HostLinkVisual.Online
    LaunchedEffect(host.id, id, listed == null, online, tries) {
        if (id == null || listed != null || !online) return@LaunchedEffect
        asking = true
        try {
            runCatchingActive { host.client.sessionSummary(id) }
                .onSuccess { asked = if (it == null) Asked.Gone else Asked.Found(it) }
                .onFailure { asked = if ((it as? HostRpcException)?.code == "not_found") Asked.Gone else Asked.Failed }
        } finally {
            asking = false
        }
    }
    val known = listed ?: (asked as? Asked.Found)?.session
    val state = when {
        away -> SourceState.Away(known)
        id == null -> when {
            view == null -> SourceState.Checking
            view.hasSourceRecord -> SourceState.None
            else -> SourceState.Missing
        }
        known != null -> sourceState(known, away = false, archived = lists.isSessionArchived(id))
        asked == Asked.Gone -> SourceState.Deleted
        asked == Asked.Failed -> SourceState.Unknown
        else -> SourceState.Checking
    }
    return SourceLookup(state, asking) { tries++ }
}

/** A conversation, asked for when no list here holds it; null once it is gone, or when asking failed. */
internal suspend fun HostModel.conversation(id: String): SessionSummary? =
    state.value.session(id) ?: runCatchingActive { client.sessionSummary(id) }.getOrNull()

/** The page of a conversation, which for a Bot's is its chat. */
internal fun AppModel.conversationRoute(host: HostModel, session: SessionSummary): AppRoute =
    resolveThreadRefRoute(
        ThreadRefRecord(hostId = host.id, session = session, request = null, requestHostId = null),
        state.value.hosts.associate { it.id to it.state.value },
    ) ?: AppRoute.Session(SessionRef(host.id, session.id))

/** What is missing of a workflow's conversation, in words, with the one thing to do about it. */
internal class SourceLack(val icon: YuyuIcon, val title: String, val detail: String?, val remedy: Remedy) {
    enum class Remedy { Restore, Reconnect, Carry, Start, Retry }
}

/** Null while the conversation is simply there. */
internal fun SourceState.lack(task: TaskSummary, view: TaskView?, state: HostUiState): SourceLack? {
    // Outputs an older host does not list may still be there.
    val made = view?.deliverables?.isEmpty() != true
    val carry = if (made) SourceLack.Remedy.Carry else SourceLack.Remedy.Start
    val icon = icon ?: return null
    return when (this) {
        is SourceState.Archived -> SourceLack(
            icon, YuyuStrings.t("The original conversation is archived"),
            if (task.status == TaskStatus.RUNNING || task.waitsToReturn(state.sessionArchivedAt(at.id) ?: at.archivedAt)) {
                YuyuStrings.t("Nothing is lost. Restore it to keep chatting and to get the result there.")
            } else {
                YuyuStrings.t("Nothing is lost. Restore it to keep chatting.")
            },
            SourceLack.Remedy.Restore,
        )
        is SourceState.Away -> SourceLack(
            icon, YuyuStrings.tf("%@ is offline (workflow)", state.name),
            if (task.from == null) {
                YuyuStrings.t("This is how it was when the computer disconnected. It goes on once it is back.")
            } else {
                YuyuStrings.t("The conversation and the workflow are both on that computer. This is how they were when it disconnected; they go on once it is back.")
            },
            SourceLack.Remedy.Reconnect,
        )
        SourceState.Deleted -> SourceLack(
            icon, YuyuStrings.t("The original conversation was deleted"),
            if (made) YuyuStrings.t("It can’t be recovered, but everything the workflow made is still here. Take it into a new conversation.")
            else YuyuStrings.t("It can’t be recovered, and this workflow made nothing."),
            carry,
        )
        SourceState.Missing -> SourceLack(
            icon, YuyuStrings.t("No record of where it started"),
            YuyuStrings.t("This workflow is older than that record. A conversation with a similar name proves nothing, so none is guessed."),
            carry,
        )
        SourceState.Unknown -> SourceLack(
            icon, YuyuStrings.t("Couldn’t check the original conversation"), null, SourceLack.Remedy.Retry,
        )
        SourceState.None, SourceState.Checking, is SourceState.Here -> null
    }
}

/** New session with what a workflow made and a line about it, written but not sent. */
internal fun carriedOn(host: HostModel, view: TaskView): NewSessionTarget {
    val lines = mutableListOf(YuyuStrings.tf("Use the results of “%@” to list what still needs checking.", view.title))
    val documents = mutableListOf<NewSessionDraftDocument>()
    for (output in view.deliverables.orEmpty()) {
        when (output) {
            is TaskDeliveryEntry.Deliverable.Document -> documents += NewSessionDraftDocument(output.artifactId, output.title)
            is TaskDeliveryEntry.Deliverable.PullRequest -> lines += output.url
            is TaskDeliveryEntry.Deliverable.File -> lines += output.path
            is TaskDeliveryEntry.Deliverable.Link -> lines += output.title + " " + output.url
        }
    }
    return NewSessionTarget(
        hostId = host.id, projectPath = view.summary.projectPath, draft = lines.joinToString("\n"), carried = documents,
    )
}
