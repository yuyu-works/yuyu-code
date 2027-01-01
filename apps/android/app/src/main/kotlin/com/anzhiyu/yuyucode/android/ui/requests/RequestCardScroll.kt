package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.approvalSubject
import com.anzhiyu.yuyucode.android.ui.tasks.taskNeedKey
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.BotDelivery
import com.anzhiyu.yuyucode.kit.model.TaskNeed
import com.anzhiyu.yuyucode.kit.model.ThreadRequest

/**
 * Which version of its content the card of this entry shows: the request and what it asks, without
 * what moves while it waits, such as progress, times and the connection. Null while that is loading.
 */
internal fun WaitingRequestEntry.cardVersion(snapshot: RequestStore.Snapshot): Any? {
    if (isPlaceholder) return null
    suggestion?.let { return it }
    request?.let { return it.answerKey to it.cardContent() }
    val task = (needItem.kind as? NeedItem.Kind.Task)?.task ?: return null
    val need = needItem.taskNeed(snapshot.taskViewFor(host.id, task.id)) ?: return null
    return taskNeedKey(need) to (need as? TaskNeed.Asking)?.question
}

private fun ThreadRequest.cardContent(): Any = when (this) {
    is ThreadRequest.Questions -> permission
    is ThreadRequest.HostAccess -> entry.copy(done = emptyList())
    is ThreadRequest.BotTargetAccess -> entry.copy(
        online = true,
        availableProjects = emptyList(),
        expiresAt = 0.0,
        after = null,
        grantsChecked = false,
        grantRevision = null,
    )
    is ThreadRequest.BotDelivery -> entry.copy(delivery = entry.delivery.cardContent(), workedMs = null, after = null)
    is ThreadRequest.GenUi -> entry.copy(state = emptyMap(), after = null, at = null)
    is ThreadRequest.SshExec -> entry.copy(progress = null, expiresAt = null, after = null)
    is ThreadRequest.SshRollout -> entry.copy(progress = null, expiresAt = null, after = null)
    is ThreadRequest.Decision -> entry.copy(at = null, updatedAt = null, history = null)
    else -> approvalSubject() ?: this
}

/** A delivery without how far its steps have come. */
internal fun BotDelivery.cardContent(): BotDelivery = copy(
    checksMs = null,
    steps = emptyList(),
    held = null,
    choice = null,
    cleanedAt = null,
    stoppedAt = null,
    triaging = null,
    passedAt = null,
    reportedAt = 0.0,
    passedInChat = null,
)

/** A message without whether it was read, put off or answered. */
internal fun AgentInboxItem.cardContent(): AgentInboxItem = copy(
    agentName = null,
    taskTitle = "",
    updatedAt = 0.0,
    unread = false,
    laterAt = null,
    status = AgentInboxStatus.OPEN,
    done = null,
    sessionArchived = null,
    wasArchived = null,
)

/**
 * The scroll position of a card. It goes back to the top once the card shows another [version], and
 * waits with that while the user is [writing]. Every other refresh leaves it where it is.
 */
@Composable
internal fun rememberCardScrollState(version: Any?, writing: Boolean): ScrollState {
    val scroll = rememberScrollState()
    // Saved with the position, for a page that is turned away and back. The text says the same content in few bytes.
    val current = remember(version) { version?.toString()?.hashCode() }
    var shown by rememberSaveable { mutableStateOf(current) }
    LaunchedEffect(current, writing) {
        if (current == null || current == shown || writing) return@LaunchedEffect
        if (shown != null) scroll.scroll(MutatePriority.PreventUserInput) { scrollBy(-scroll.value.toFloat()) }
        shown = current
    }
    return scroll
}
