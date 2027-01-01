package com.anzhiyu.yuyucode.android.ui.overview

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.InboxReplyDraft
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AnswerRow
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.requests.formatCompactRelativeMs
import com.anzhiyu.yuyucode.kit.model.AgentInboxAnswer
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.InboxArchiveState
import com.anzhiyu.yuyucode.kit.model.InboxAttachmentResolver
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.InboxSenderThread
import com.anzhiyu.yuyucode.kit.model.ResolvedInboxAttachmentItem

/** Translates standard English inbox outcome labels while keeping custom answers verbatim. */
internal fun localizedInboxOutcomeLabel(raw: String): String = when (raw.trim()) {
    "Archived" -> YuyuStrings.t("Archived")
    "Kept the default" -> YuyuStrings.t("Kept the default")
    "Approved" -> YuyuStrings.t("Approved")
    "Declined" -> YuyuStrings.t("Declined")
    "Replied" -> YuyuStrings.t("Replied")
    else -> raw
}

@Composable
internal fun InboxSenderMenu(
    app: AppModel,
    thread: InboxSenderThread,
    host: HostModel,
    tracker: InboxDetailReadTracker,
    toast: OverviewStageToast,
) {
    val colors = Palette.colors
    var shown by remember(thread.id) { mutableStateOf(false) }
    var busy by remember(thread.id) { mutableStateOf(false) }
    fun failed(error: Throwable) = toast(host.sendFailureWords(error).orEmpty().ifBlank { YuyuStrings.t("Action failed") }, null, null)
    Box {
        InboxIcon(YuyuIcon.More, YuyuStrings.t("More")) { shown = true }
        DropdownMenu(shown, onDismissRequest = { shown = false }) {
            val unread = thread.allItems.none { it.unread }
            DropdownMenuItem(
                text = { Text(if (unread) YuyuStrings.t("Mark as unread") else YuyuStrings.t("Mark as read"), color = colors.ink) },
                enabled = host.isOnline && !busy,
                onClick = {
                    shown = false
                    if (unread && tracker.activeSender == thread.scopedSender) {
                        tracker.didMarkUnread(thread.scopedSender, thread.latest.id)
                    }
                    app.agentInbox.markSenderRead(host, thread, unread)
                },
            )
            if (thread.supportsSenderActions) {
                DropdownMenuItem(
                    text = { Text(if (thread.isMuted) YuyuStrings.t("Unmute") else YuyuStrings.t("Mute"), color = colors.ink) },
                    enabled = host.isOnline && !busy,
                    onClick = {
                        shown = false
                        busy = true
                        app.launchPersistentAction {
                            try {
                                app.agentInbox.setMuted(host, thread).onFailure(::failed)
                            } finally {
                                busy = false
                            }
                        }
                    },
                )
                DropdownMenuItem(
                    text = { Text(YuyuStrings.t("Remove from inbox"), color = colors.danger) },
                    enabled = host.isOnline && !busy,
                    onClick = {
                        shown = false
                        busy = true
                        app.launchPersistentAction {
                            try {
                                app.agentInbox.removeSender(host, thread).onFailure(::failed).onSuccess { saved ->
                                    toast(YuyuStrings.t("Removed from inbox"), YuyuStrings.t("Undo")) {
                                        app.agentInbox.restoreSender(host, thread, saved).onFailure(::failed)
                                    }
                                }
                            } finally {
                                busy = false
                            }
                        }
                    },
                )
            }
        }
    }
}

/** A notification may point at a specific earlier item, never implicitly answer the newest one. */
@Composable
internal fun InboxDetailPage(
    app: AppModel,
    row: OverviewReviewItem.InboxMessage,
    thread: InboxSenderThread,
    tracker: InboxDetailReadTracker,
    onSelectMessage: (String) -> Unit,
    onOpenLink: (String) -> Unit,
    onOpenSource: (() -> Unit)?,
    toast: OverviewStageToast,
    nowMs: Long,
) {
    val colors = Palette.colors
    val item = row.item
    val session = row.hostState.session(item.sessionId)
    val sent = app.agentInbox.localReplies(row.host.id, item.id)
    val archived = InboxArchiveState.isSessionArchived(session, item)
    val earlier = thread.allItems.filterNot { it.id == item.id }
    val attachments = remember(item, session) { InboxAttachmentResolver.resolve(item, session, item.sessionId.isNotBlank()) }
    val replies = buildList {
        val answer = item.done?.answer as? AgentInboxAnswer.Response
        val reply = answer?.text?.takeIf { it.isNotBlank() }
            ?: item.options?.find { it.id == answer?.option }?.title
        if (reply != null) add(reply)
        addAll(sent)
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val state = when {
            thread.isMuted -> YuyuStrings.t("Muted")
            archived && replies.isEmpty() -> YuyuStrings.t("Archived")
            item.status == AgentInboxStatus.DONE -> localizedInboxOutcomeLabel(item.done?.label ?: YuyuStrings.t("Done"))
            else -> formatCompactRelativeMs(item.createdAtMs, nowMs)
        }
        Text(
            state, style = YuyuType.tag, color = colors.ink,
            modifier = Modifier.weight(1f).background(colors.subtle, RoundedCornerShape(8.dp)).padding(10.dp),
        )
        InboxSenderMenu(app, thread, row.host, tracker, toast)
    }
    item.notDone?.takeIf { it.isNotBlank() }?.let { Text(it, style = YuyuType.body, color = colors.ink2) }
    if (attachments.isNotEmpty()) {
        Column(
            Modifier.fillMaxWidth().background(colors.card, RoundedCornerShape(12.dp)),
        ) {
            for (attachment in attachments) {
                when (attachment) {
                    is ResolvedInboxAttachmentItem.PullRequest -> {
                        val pr = attachment.pr
                        val state = when (pr.state) {
                            "merged" -> YuyuStrings.t("Merged")
                            "closed" -> YuyuStrings.t("Closed")
                            "open" -> YuyuStrings.t("Open")
                            else -> null
                        }
                        InboxAttachment("${pr.repo} #${pr.number}", state) { onOpenLink(pr.url) }
                    }
                    is ResolvedInboxAttachmentItem.Link ->
                        InboxAttachment(attachment.title, attachment.subtitle) { onOpenLink(attachment.url) }
                    is ResolvedInboxAttachmentItem.Fact ->
                        InboxAttachment(attachment.label, attachment.value, if (attachment.opensSession) onOpenSource else null)
                }
            }
        }
    }
    for (reply in replies) {
        Text(
            reply, style = YuyuType.body, color = colors.ink,
            modifier = Modifier.fillMaxWidth().background(colors.controlTint, RoundedCornerShape(10.dp)).padding(12.dp),
        )
    }
    if (earlier.isNotEmpty()) {
        HorizontalDivider(color = colors.line)
        Text(YuyuStrings.t("More from this sender"), style = YuyuType.rowTitle, color = colors.ink)
        for (message in earlier) {
            InboxAttachment(
                message.title,
                listOfNotNull(
                    formatCompactRelativeMs(message.createdAtMs, nowMs),
                    message.done?.label?.let(::localizedInboxOutcomeLabel),
                ).joinToString(" · "),
            ) { onSelectMessage(message.id) }
        }
    }
}

@Composable
private fun InboxAttachment(title: String, detail: String?, onOpen: (() -> Unit)? = null) {
    val colors = Palette.colors
    Column(
        modifier = Modifier.fillMaxWidth().then(if (onOpen == null) Modifier else Modifier.clickable(onClick = onOpen))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(title, style = YuyuType.body.copy(fontWeight = FontWeight.Medium), color = if (onOpen == null) colors.ink else colors.control)
        if (!detail.isNullOrBlank()) Text(detail, style = YuyuType.facts, color = colors.ink2)
    }
}

@Composable
internal fun InboxReplyFooter(
    app: AppModel,
    row: OverviewReviewItem.InboxMessage,
    draft: InboxReplyDraft,
    connected: Boolean,
    busy: Boolean,
    toast: OverviewStageToast,
) {
    val colors = Palette.colors
    val item = row.item
    val sending = app.agentInbox.isReplying(row.host.id, item.id)
    val archived = InboxArchiveState.isSessionArchived(row.hostState.session(item.sessionId), item)
    if (item.sessionId.isBlank()) return
    Column(
        Modifier.fillMaxWidth().background(colors.card).dropsPausedTaps().navigationBarsPadding().padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        StageNoteInput(
            value = draft.reply,
            onValueChange = { text ->
                app.agentInbox.editDraft(row.host.id, item.id) { it.copy(text = text, suggestion = null) }
            },
            placeholder = YuyuStrings.t("Write a reply…"),
        )
        AnswerRow {
            if (!archived) {
                YuyuButton(
                    text = YuyuStrings.t("Reopen"),
                    style = YuyuButtonStyle.Subtle,
                    enabled = connected && !busy && !sending,
                    compact = true,
                    maxLines = Int.MAX_VALUE,
                    onClick = {
                        app.launchPersistentAction {
                            app.agentInbox.reopen(row.host, item.id, reviewed = item).onFailure {
                                toast(it.message ?: YuyuStrings.t("Action failed"), null, null)
                            }
                        }
                    },
                )
            }
            YuyuButton(
                text = if (archived) YuyuStrings.t("Restore and send") else YuyuStrings.t("Send"),
                modifier = Modifier.mainAnswer().weight(1f),
                enabled = connected && !sending && draft.reply.isNotBlank(),
                compact = true,
                maxLines = Int.MAX_VALUE,
                loading = sending,
                onClick = {
                    app.launchPersistentAction {
                        app.agentInbox.sendFollowUp(row.host, item, draft).onFailure {
                            toast(row.host.sendFailureWords(it).orEmpty().ifBlank { YuyuStrings.t("Action failed") }, null, null)
                        }
                    }
                },
            )
        }
    }
}
