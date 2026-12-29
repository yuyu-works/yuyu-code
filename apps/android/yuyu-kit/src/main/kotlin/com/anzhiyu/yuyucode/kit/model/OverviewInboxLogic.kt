package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.isMethodUnavailable
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

sealed interface InboxDoneDayBucket {
    data object Today : InboxDoneDayBucket
    data object Yesterday : InboxDoneDayBucket
    data class Day(val date: LocalDate) : InboxDoneDayBucket
}

data class InboxDoneDaySection<T>(val bucket: InboxDoneDayBucket, val items: List<T>)

object InboxOrdering {
    fun <T> sortRunningNow(
        items: List<T>,
        needsYou: (T) -> Boolean,
        updatedAt: (T) -> Long,
        id: (T) -> String,
    ): List<T> = items.sortedWith(compareByDescending<T> { needsYou(it) }.thenByDescending { updatedAt(it) }.thenBy { id(it) })

    fun <T> groupDoneByDay(
        items: List<T>,
        doneAt: (T) -> Long,
        id: (T) -> String,
        now: Long,
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): List<InboxDoneDaySection<T>> {
        fun day(at: Long): LocalDate = Instant.ofEpochMilli(at).atZone(zoneId).toLocalDate()
        val today = day(now)
        val yesterday = today.minusDays(1)
        return items.sortedWith(compareByDescending<T> { doneAt(it) }.thenByDescending { id(it) })
            .groupBy { day(doneAt(it)) }
            .map { (date, entries) ->
                val bucket = when (date) {
                    today -> InboxDoneDayBucket.Today
                    yesterday -> InboxDoneDayBucket.Yesterday
                    else -> InboxDoneDayBucket.Day(date)
                }
                InboxDoneDaySection(bucket, entries)
            }
    }
}

data class ScopedInboxSender(val hostId: String, val sender: AgentInboxSender) {
    val id: String get() = "$hostId/${sender.kind.rawValue}:${sender.id}"
}

data class InboxSenderThread(
    val hostId: String,
    val sender: AgentInboxSender,
    val latest: AgentInboxItem,
    val earlier: List<AgentInboxItem>,
    val isMuted: Boolean,
    val supportsSenderActions: Boolean,
) {
    val scopedSender: ScopedInboxSender get() = ScopedInboxSender(hostId, sender)
    val id: String get() = scopedSender.id
    val allItems: List<AgentInboxItem> get() = listOf(latest) + earlier
    val hasWaitingHandOff: Boolean get() = !isMuted && allItems.any {
        it.kind == AgentInboxKind.HAND_OFF && it.status == AgentInboxStatus.OPEN
    }
    val hasUnread: Boolean get() = !isMuted && !hasWaitingHandOff && allItems.any { it.unread }
    val isUnreadFailure: Boolean get() = !isMuted && latest.kind == AgentInboxKind.FAILED && latest.unread
    val sortTimestamp: Double get() = maxOf(latest.createdAt, latest.done?.at ?: 0.0)
}

enum class InboxTabDot { NONE, UNREAD, WAITING }

object InboxArchiveState {
    fun isSessionArchived(summary: SessionSummary?, item: AgentInboxItem): Boolean =
        if (summary != null) summary.archivedAt != null else item.sessionArchived == true

    fun isVisibleInInbox(
        scoped: HostedAgentInboxItem,
        isSessionArchived: (String, String) -> Boolean = { _, _ -> false },
        isTaskArchived: (String, String) -> Boolean = { _, _ -> false },
        taskIdForSession: (String, String) -> String? = { _, _ -> null },
    ): Boolean {
        val (host, item) = scoped
        if (item.isArchivedInInbox) return false
        val sender = item.resolvedSender
        if (item.autoArchiveSummary != true) {
            if (isSessionArchived(host, item.sessionId)) return false
            if (sender.kind == AgentInboxSenderKind.SESSION && sender.id != item.sessionId &&
                isSessionArchived(host, sender.id)
            ) return false
        }
        val task = item.taskId ?: sender.id.takeIf { sender.kind == AgentInboxSenderKind.TASK }
            ?: taskIdForSession(host, item.sessionId)
        return task.isNullOrEmpty() || !isTaskArchived(host, task)
    }
}

/** A sender detail must actually be visible before its unread items are acknowledged. */
class InboxDetailReadTracker {
    var activeSender: ScopedInboxSender? = null
        private set
    var suppressedLatestItemId: String? = null
        private set
    private val attemptedUnreadIds = mutableSetOf<String>()

    fun reset() {
        activeSender = null
        suppressedLatestItemId = null
        attemptedUnreadIds.clear()
    }

    fun didMarkUnread(sender: ScopedInboxSender, latestItemId: String) {
        activeSender = sender
        suppressedLatestItemId = latestItemId
        attemptedUnreadIds.clear()
    }

    fun shouldAutoMarkSenderRead(
        thread: InboxSenderThread?,
        isPageVisible: Boolean,
        isAppForeground: Boolean,
    ): Boolean {
        if (!isPageVisible || !isAppForeground) {
            attemptedUnreadIds.clear()
            return false
        }
        if (thread == null) return false
        if (activeSender != thread.scopedSender) {
            reset()
            activeSender = thread.scopedSender
        }
        val unread = thread.allItems.filter { it.unread }.map { it.id }
        if (unread.isEmpty()) {
            attemptedUnreadIds.clear()
            return false
        }
        if (suppressedLatestItemId == thread.latest.id) return false
        suppressedLatestItemId = null
        return attemptedUnreadIds.addAll(unread)
    }
}

enum class AgentInboxApprovalAction { PRIMARY, DECLINE }

data class AgentInboxApprovalSubmission(val answer: AgentInboxAnswer, val label: String?) {
    val consumesNote: Boolean get() = !(answer as? AgentInboxAnswer.Response)?.text.isNullOrBlank()

    companion object {
        fun resolve(action: AgentInboxApprovalAction, note: String): AgentInboxApprovalSubmission = when {
            action == AgentInboxApprovalAction.DECLINE -> AgentInboxApprovalSubmission(AgentInboxAnswer.Decline, "Declined")
            note.isBlank() -> AgentInboxApprovalSubmission(AgentInboxAnswer.Approve, "Approved")
            else -> AgentInboxApprovalSubmission(AgentInboxAnswer.Response(text = note.trim()), null)
        }
    }
}

class AgentInboxOptionSelection(var itemId: String? = null, var optionId: String? = null) {
    fun select(optionId: String, itemId: String) {
        this.itemId = itemId
        this.optionId = optionId
    }

    fun sync(itemId: String?) {
        if (this.itemId != itemId) optionId = null
        this.itemId = itemId
    }

    fun reset() {
        itemId = null
        optionId = null
    }

    fun activeOption(item: AgentInboxItem): AgentInboxOption? {
        if (item.status != AgentInboxStatus.OPEN) return null
        return item.options?.firstOrNull { itemId == item.id && optionId == it.id } ?: item.recommendedOption
    }
}

data class AgentInboxHandOffSubmission(val answer: AgentInboxAnswer, val label: String?) {
    companion object {
        fun resolve(item: AgentInboxItem, selectedOption: AgentInboxOption?): AgentInboxHandOffSubmission {
            if (item.status == AgentInboxStatus.OPEN && selectedOption != null &&
                item.options?.any { it.id == selectedOption.id } == true
            ) return AgentInboxHandOffSubmission(AgentInboxAnswer.Response(option = selectedOption.id), null)
            return AgentInboxHandOffSubmission(AgentInboxAnswer.Approve, "Done")
        }
    }
}

/** Never restore a session that belongs to a project the user archived. */
object LegacyUnarchiveFallback {
    fun shouldFallback(error: Throwable): Boolean {
        if (error !is HostRpcException) return false
        val message = error.message.orEmpty().lowercase()
        return when {
            error.code == "restricted" -> !message.contains("project") && !message.contains("项目") &&
                (message.contains("archived") || message.contains("已归档"))
            error.code == "invalid_params" -> message.contains("unarchive")
            else -> error.isMethodUnavailable
        }
    }
}

data class ResolvedInboxPullRequest(
    val key: String,
    val url: String,
    val repo: String,
    val number: Int,
    val state: String?,
) {
    val isMerged: Boolean get() = state == "merged"
}

sealed interface ResolvedInboxAttachmentItem {
    data class PullRequest(val pr: ResolvedInboxPullRequest) : ResolvedInboxAttachmentItem
    data class Link(val title: String, val subtitle: String?, val url: String) : ResolvedInboxAttachmentItem
    data class Fact(val label: String, val value: String, val mono: Boolean, val opensSession: Boolean) : ResolvedInboxAttachmentItem
}

object InboxAttachmentResolver {
    private val github = Regex("""https?://github\.com/([^/\s]+/[^/\s]+)/pull/(\d+)(?:[/?#].*)?""", RegexOption.IGNORE_CASE)
    private val pullLabel = Regex("""(?:(?:合并请求|pull\s*request|pr)\s*)?#(\d+)""", RegexOption.IGNORE_CASE)
    private val repoMention = Regex("""\b([\w.-]+/[\w.-]+)\b""")

    private fun parsed(url: String): AgentInboxPullRequest? {
        val match = github.matchEntire(url.trim()) ?: return null
        val number = match.groupValues[2].toIntOrNull()?.takeIf { it > 0 } ?: return null
        return AgentInboxPullRequest(url.trim(), match.groupValues[1], number)
    }

    private val AgentInboxPullRequest.key get() = "${repo.lowercase()}#$number"

    fun resolve(
        item: AgentInboxItem,
        summary: SessionSummary?,
        hasSessionTarget: Boolean,
    ): List<ResolvedInboxAttachmentItem> {
        val result = mutableListOf<ResolvedInboxAttachmentItem>()
        val live = summary?.prs.orEmpty().map {
            AgentInboxPullRequest(it.url, "${it.owner}/${it.repo}", it.number, it.state)
        }
        val legacy = summary?.pr?.let { parsed(it.url)?.copy(state = it.state) }
        val known = linkedMapOf<String, ResolvedInboxPullRequest>()
        fun addPullRequest(pr: AgentInboxPullRequest) {
            if (!isSafeAgentInboxUrl(pr.url)) return
            val resolved = parsed(pr.url) ?: pr
            if (resolved.key in known) return
            val state = live.firstOrNull { it.key == resolved.key || it.url == pr.url }?.state
                ?: legacy?.takeIf { it.key == resolved.key }?.state ?: pr.state
            val row = ResolvedInboxPullRequest(resolved.key, pr.url, resolved.repo, resolved.number, state?.trim()?.lowercase())
            known[row.key] = row
            result.add(ResolvedInboxAttachmentItem.PullRequest(row))
        }
        fun addLink(label: String, subtitle: String?, url: String) {
            val pr = parsed(url)
            if (pr != null) {
                addPullRequest(pr)
            } else {
                val host = URI(url).host?.removePrefix("www.")?.takeIf { it != label }
                result.add(ResolvedInboxAttachmentItem.Link(label, subtitle?.trim()?.takeIf { it.isNotEmpty() } ?: host, url))
            }
        }
        val prs = item.finished?.pullRequests.orEmpty().ifEmpty { live.ifEmpty { listOfNotNull(legacy) } }
        prs.forEach(::addPullRequest)
        item.link?.takeIf { isSafeAgentInboxUrl(it.url) }?.let { addLink(it.label, it.subtitle, it.url.trim()) }
        for (fact in item.facts.orEmpty()) {
            val url = fact.url?.trim().orEmpty()
            if (isSafeAgentInboxUrl(url)) {
                addLink(fact.label, fact.value, url)
                continue
            }
            if (listOf(fact.label, fact.value).mapNotNull { parsed(it)?.key }.any { it in known }) continue
            val number = pullLabel.matchEntire(fact.label.trim())?.groupValues?.get(1)?.toIntOrNull()
            if (number != null) {
                val matches = known.values.filter { it.number == number }
                val repo = repoMention.find(fact.value)?.value
                if (if (repo == null) matches.size == 1 else matches.any { it.repo.equals(repo, true) }) continue
            }
            result.add(ResolvedInboxAttachmentItem.Fact(
                fact.label, fact.value.trim(), fact.mono == true, item.autoArchiveSummary == true && hasSessionTarget,
            ))
        }
        return result
    }
}
