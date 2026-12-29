package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch

enum class OverviewSide { OVERVIEW, INBOX }
enum class OverviewKind { ALL, WORKFLOW, SESSION, BOT, ROUTINE }
enum class OverviewBucket { WAITING, STOPPED, RUNNING, DONE_UNREAD, IDLE }

data class OverviewAwayTracker(
    var backgroundedAt: Long? = null,
    var awayDurationMs: Long? = null,
    var awaySinceMs: Long? = null,
    var dismissedBatchKey: String? = null,
) {
    fun didLeaveForeground(nowMs: Long) {
        if (backgroundedAt == null) backgroundedAt = nowMs
    }

    fun didBecomeActive(nowMs: Long, thresholdMs: Long = 15L * 60_000L) {
        val start = backgroundedAt ?: return
        backgroundedAt = null
        if (nowMs - start >= thresholdMs) {
            awaySinceMs = start
            awayDurationMs = nowMs - start
        }
    }

    fun activeBatchKey(waitingIds: List<String>, summaryIds: List<String>): String? {
        if (awayDurationMs == null || (waitingIds.isEmpty() && summaryIds.isEmpty())) return null
        return (waitingIds.sorted() + "|" + summaryIds.sorted()).joinToString(",").takeUnless { it == dismissedBatchKey }
    }

    fun shouldShow(waitingIds: List<String>, summaryIds: List<String>): Boolean = activeBatchKey(waitingIds, summaryIds) != null

    fun dismiss(waitingIds: List<String>, summaryIds: List<String>) {
        activeBatchKey(waitingIds, summaryIds)?.let { dismiss(it) }
    }

    fun dismiss(batchKey: String) {
        dismissedBatchKey = batchKey
        awaySinceMs = null
        awayDurationMs = null
    }
}

/** Every request and every hand-off for the same owner count as one waiting item. */
data class OverviewWaitingKey(val hostId: String, val kind: AgentInboxSenderKind, val id: String) {
    companion object {
        fun fromInboxSender(
            hostId: String,
            sender: AgentInboxSender,
            taskId: String? = null,
            routineId: String? = null,
            sessionId: String? = null,
        ): OverviewWaitingKey {
            val owner = when {
                sender.kind == AgentInboxSenderKind.TASK || sender.kind == AgentInboxSenderKind.ROUTINE -> sender
                !taskId.isNullOrEmpty() -> AgentInboxSender(AgentInboxSenderKind.TASK, taskId)
                !routineId.isNullOrEmpty() -> AgentInboxSender(AgentInboxSenderKind.ROUTINE, routineId)
                sender.id.isEmpty() && !sessionId.isNullOrEmpty() -> AgentInboxSender(AgentInboxSenderKind.SESSION, sessionId)
                else -> sender
            }
            return OverviewWaitingKey(hostId, owner.kind, owner.id)
        }
    }
}

object OverviewWaitingDeduplicator {
    fun uniqueKeys(blocking: List<OverviewWaitingKey>, handOffs: List<OverviewWaitingKey>) = (blocking + handOffs).distinct()
}

object OverviewDocumentExcerpt {
    private val links = Regex("""\[([^\]]*)]\([^)]*\)""")
    private fun clean(line: String): String = links.replace(line, "$1")
        .replace("**", "").replace("__", "").replace("~~", "").replace("`", "").trim()

    fun extract(markdown: String, title: String? = null, maxCharacters: Int = 260): String {
        val source = markdown.replace("\r\n", "\n")
        val body = if (source.startsWith("---\n")) source.substringAfter("\n---\n", source) else source
        val paragraphs = mutableListOf<String>()
        val paragraph = mutableListOf<String>()
        var inFence = false
        var headingSeen = false
        fun flush() {
            val line = paragraph.joinToString(" ").trim()
            if (line.isNotBlank()) paragraphs.add(line)
            paragraph.clear()
        }
        for (raw in body.lineSequence()) {
            val line = raw.trim()
            when {
                line.startsWith("```") -> inFence = !inFence
                inFence -> continue
                line.isEmpty() -> {
                    flush()
                    if (paragraphs.size >= 2) break
                }
                line.startsWith("#") -> {
                    if (paragraphs.isNotEmpty() || paragraph.isNotEmpty()) break
                    val heading = line.trimStart('#').trim()
                    val skip = !headingSeen && (title == null || heading.equals(title.trim(), true))
                    headingSeen = true
                    if (!skip) paragraph.add(clean(heading))
                }
                line.all { it in "-_*|: " } -> continue
                line.startsWith("- ") || line.startsWith("* ") -> {
                    flush()
                    paragraphs.add("• " + clean(line.drop(2)))
                    if (paragraphs.size >= 3) break
                }
                else -> paragraph.add(clean(line.removePrefix("> ")))
            }
        }
        flush()
        val text = paragraphs.joinToString("\n").trim()
        val limit = maxCharacters.coerceAtLeast(0)
        return if (text.codePointCount(0, text.length) > limit) {
            text.substring(0, text.offsetByCodePoints(0, limit)).trimEnd() + "…"
        } else text
    }
}

/** Main-thread coordinator. The app's scope owns sends even after a detail page closes. */
class DeferredWorkflowAnswerCoordinator(
    private val scope: CoroutineScope,
    private val holdMs: Long = 5_000L,
) {
    private class Entry(
        val send: suspend () -> Unit,
        val onSuccess: () -> Unit,
        val onFailure: (Throwable) -> Unit,
        val onUndo: () -> Unit,
    ) {
        var delayJob: Job? = null
        var sending: Job? = null
    }

    private val pending = mutableMapOf<String, Entry>()
    private val failures = mutableMapOf<String, () -> Unit>()
    private var foreground = true

    fun isPending(key: String): Boolean = key in pending

    fun schedule(
        key: String,
        send: suspend () -> Unit,
        onSuccess: () -> Unit = {},
        onFailure: (Throwable) -> Unit = {},
        onUndo: () -> Unit = {},
    ): Boolean {
        if (key in pending || !scope.isActive) return false
        val record = Entry(send, onSuccess, onFailure, onUndo)
        pending[key] = record
        if (foreground) {
            record.delayJob = scope.launch {
                delay(holdMs)
                if (pending[key] === record) commit(key, record)
            }
        } else {
            commit(key, record)
        }
        return true
    }

    fun undo(key: String): Boolean {
        val record = pending[key] ?: return false
        if (record.sending != null) return false
        pending.remove(key)
        record.delayJob?.cancel()
        record.onUndo()
        return true
    }

    fun didEnterBackground() {
        foreground = false
        pending.toMap().forEach { (key, record) -> commit(key, record) }
    }

    fun didBecomeActive() {
        foreground = true
        val callbacks = failures.values.toList()
        failures.clear()
        callbacks.forEach { it() }
    }

    suspend fun flushAll() {
        pending.toMap().map { (key, entry) -> commit(key, entry) }.joinAll()
    }

    private fun commit(key: String, entry: Entry): Job {
        entry.sending?.let { return it }
        entry.delayJob?.cancel()
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val failure = try {
                entry.send()
                null
            } catch (error: Throwable) {
                error
            }
            if (pending.remove(key) !== entry) return@launch
            if (failure == null) {
                entry.onSuccess()
            } else {
                entry.onUndo()
                if (failure is CancellationException && !isActive) throw failure
                if (foreground) entry.onFailure(failure) else failures[key] = { entry.onFailure(failure) }
            }
        }
        entry.sending = job
        job.start()
        return job
    }
}
