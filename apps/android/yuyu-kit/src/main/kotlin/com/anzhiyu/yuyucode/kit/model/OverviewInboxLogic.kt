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

/** Managing computer and task ID for a workflow task referenced by an inbox message. */
data class InboxTaskRef(val hostId: String, val taskId: String)

/**
 * Precomputed O(1) lookup tables for workflow task archive visibility across paired computers.
 * Built once per visibility pass so every task's [TaskSummary.steps] list is traversed only once.
 */
class InboxTaskArchiveIndex private constructor(
    private val knownTasks: Set<InboxTaskRef>,
    private val archivedTasks: Set<InboxTaskRef>,
    private val crossHostBySession: Map<Pair<String, String>, InboxTaskRef>,
    private val crossHostBySessionAndTask: Map<Triple<String, String, String>, InboxTaskRef>?,
) {
    fun isTaskArchived(hostId: String, taskId: String): Boolean =
        InboxTaskRef(hostId, taskId) in archivedTasks

    fun resolveTaskRef(
        sessionHostId: String,
        sessionId: String,
        explicitTaskId: String?,
    ): InboxTaskRef? {
        val cleanExplicit = explicitTaskId?.takeIf { it.isNotEmpty() }
        if (cleanExplicit != null) {
            val local = InboxTaskRef(sessionHostId, cleanExplicit)
            if (local in knownTasks) return local
            val collision = crossHostBySessionAndTask?.get(Triple(sessionHostId, sessionId, cleanExplicit))
            if (collision != null) return collision
            val indexed = crossHostBySession[sessionHostId to sessionId]
            if (indexed != null && indexed.taskId == cleanExplicit) return indexed
            return local
        }
        return crossHostBySession[sessionHostId to sessionId]
    }

    companion object {
        fun build(tasksByHost: Map<String, List<TaskSummary>>): InboxTaskArchiveIndex {
            val knownTasks = HashSet<InboxTaskRef>()
            val archivedTasks = HashSet<InboxTaskRef>()
            val crossHostBySession = HashMap<Pair<String, String>, InboxTaskRef>()
            var crossHostBySessionAndTask: HashMap<Triple<String, String, String>, InboxTaskRef>? = null

            fun recordByTask(
                table: HashMap<Triple<String, String, String>, InboxTaskRef>,
                stepHostId: String,
                stepSessionId: String,
                candidate: InboxTaskRef,
                candidateArchived: Boolean,
            ) {
                val key = Triple(stepHostId, stepSessionId, candidate.taskId)
                val prev = table[key]
                if (prev == null || (prev in archivedTasks && !candidateArchived)) {
                    table[key] = candidate
                }
            }

            fun recordSession(
                stepHostId: String,
                stepSessionId: String,
                ref: InboxTaskRef,
                isArchived: Boolean,
            ) {
                val sessionKey = stepHostId to stepSessionId
                val existing = crossHostBySession[sessionKey]
                if (existing == null) {
                    crossHostBySession[sessionKey] = ref
                    return
                }
                if (existing == ref) return
                val byTask = crossHostBySessionAndTask
                    ?: HashMap<Triple<String, String, String>, InboxTaskRef>().also { crossHostBySessionAndTask = it }
                recordByTask(byTask, stepHostId, stepSessionId, existing, existing in archivedTasks)
                recordByTask(byTask, stepHostId, stepSessionId, ref, isArchived)
                if (existing in archivedTasks && !isArchived) {
                    crossHostBySession[sessionKey] = ref
                }
            }

            for ((taskHostId, tasks) in tasksByHost) {
                for (task in tasks) {
                    val ref = InboxTaskRef(taskHostId, task.id)
                    val isArchived = task.archivedAt != null
                    knownTasks.add(ref)
                    if (isArchived) archivedTasks.add(ref)
                    for (step in task.steps) {
                        val stepHost = step.hostId
                        val stepSid = step.sessionId
                        if (!stepHost.isNullOrEmpty() && stepHost != taskHostId && !stepSid.isNullOrEmpty()) {
                            recordSession(stepHost, stepSid, ref, isArchived)
                        }
                        val rounds = step.roundSessions
                        if (rounds != null) {
                            for (round in rounds) {
                                val rHost = round.hostId ?: stepHost
                                val rSid = round.sessionId
                                if (!rHost.isNullOrEmpty() && rHost != taskHostId && rSid.isNotEmpty()) {
                                    recordSession(rHost, rSid, ref, isArchived)
                                }
                            }
                        }
                    }
                }
            }

            return InboxTaskArchiveIndex(
                knownTasks = knownTasks,
                archivedTasks = archivedTasks,
                crossHostBySession = crossHostBySession,
                crossHostBySessionAndTask = crossHostBySessionAndTask,
            )
        }
    }
}

object InboxArchiveState {
    fun isSessionArchived(summary: SessionSummary?, item: AgentInboxItem): Boolean =
        if (summary != null) summary.archivedAt != null else item.sessionArchived == true

    /**
     * Resolves which paired computer manages the workflow task owning ([sessionHostId], [sessionId]).
     * Cross-host workflow steps live on the managing computer's [TaskSummary.steps] / `roundSessions`
     * with `hostId == sessionHostId`. Returns null when unknown (e.g. managing computer unpaired).
     */
    fun resolveTaskRef(
        tasksByHost: Map<String, List<TaskSummary>>,
        sessionHostId: String,
        sessionId: String,
        explicitTaskId: String?,
    ): InboxTaskRef? {
        val cleanExplicit = explicitTaskId?.takeIf { it.isNotEmpty() }
        if (cleanExplicit != null && tasksByHost[sessionHostId]?.any { it.id == cleanExplicit } == true) {
            return InboxTaskRef(sessionHostId, cleanExplicit)
        }
        var archivedMatch: InboxTaskRef? = null
        for ((taskHostId, tasks) in tasksByHost) {
            if (taskHostId == sessionHostId) continue
            for (task in tasks) {
                if (cleanExplicit != null && task.id != cleanExplicit) continue
                val ownsSession = task.steps.any { step ->
                    (step.hostId == sessionHostId && step.sessionId == sessionId) ||
                        step.roundSessions.orEmpty().any { r ->
                            (r.hostId ?: step.hostId) == sessionHostId && r.sessionId == sessionId
                        }
                }
                if (!ownsSession) continue
                val ref = InboxTaskRef(taskHostId, task.id)
                if (task.archivedAt == null) return ref
                if (archivedMatch == null) archivedMatch = ref
            }
        }
        return archivedMatch ?: cleanExplicit?.let { InboxTaskRef(sessionHostId, it) }
    }

    fun isVisibleInInbox(
        scoped: HostedAgentInboxItem,
        isSessionArchived: (String, String) -> Boolean = { _, _ -> false },
        isTaskArchived: (String, String) -> Boolean = { _, _ -> false },
        taskIdForSession: (String, String) -> String? = { _, _ -> null },
        taskRefForSession: ((String, String, String?) -> InboxTaskRef?)? = null,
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
        val explicitTask = item.taskId ?: sender.id.takeIf { sender.kind == AgentInboxSenderKind.TASK }
            ?: taskIdForSession(host, item.sessionId)
        val resolved = taskRefForSession?.invoke(host, item.sessionId, explicitTask)
            ?: explicitTask?.takeIf { it.isNotEmpty() }?.let { InboxTaskRef(host, it) }
        return resolved == null || resolved.taskId.isEmpty() || !isTaskArchived(resolved.hostId, resolved.taskId)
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
