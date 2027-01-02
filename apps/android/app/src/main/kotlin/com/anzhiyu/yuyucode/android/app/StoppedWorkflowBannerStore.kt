package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary

/** Persistence backend for dismissed stopped-workflow session banners across app restarts. */
interface StoppedWorkflowBannerBackend {
    fun readDismissedKeys(): Set<String>
    fun writeDismissedKeys(keys: Set<String>)
}

/**
 * Remembers which user-stopped (`CANCELLED`) workflow task cards have been dismissed inside a
 * session, scoped per `(hostId, taskId)` and the timestamp of that specific stop (`endedAt`,
 * falling back to `updatedAt`).
 *
 * - Persists across app restarts via [StoppedWorkflowBannerBackend].
 * - Reappears whenever a task stops again with a newer stop timestamp, even if it resumed and
 *   stopped again while this phone was offline.
 * - Reads legacy unstamped entries (`hostId/taskId`) as dismissing the currently observed stop so
 *   upgrading does not bring back already-dismissed cards, then pins them to that stop timestamp.
 */
class StoppedWorkflowBannerStore(
    private val backend: StoppedWorkflowBannerBackend,
) {
    private val lock = Any()
    private val _dismissedKeys = MutableStateFlow(backend.readDismissedKeys().toSet())
    val dismissedKeys: StateFlow<Set<String>> = _dismissedKeys.asStateFlow()

    fun isDismissed(hostId: String, taskId: String): Boolean {
        val keys = _dismissedKeys.value
        val base = key(hostId, taskId)
        val prefix = "$base$STAMP_SEPARATOR"
        return base in keys || keys.any { it.startsWith(prefix) }
    }

    fun isDismissed(hostId: String, task: TaskSummary): Boolean =
        isDismissed(hostId, task, _dismissedKeys.value)

    fun dismiss(hostId: String, task: TaskSummary) {
        val base = key(hostId, task.id)
        val entry = stampedKey(hostId, task)
        synchronized(lock) {
            val cur = _dismissedKeys.value
            val next = withoutTask(cur, base) + entry
            if (next == cur) return
            _dismissedKeys.value = next
            backend.writeDismissedKeys(next)
        }
    }

    fun dismiss(hostId: String, taskId: String) {
        val base = key(hostId, taskId)
        synchronized(lock) {
            val cur = _dismissedKeys.value
            if (base in cur && cur.none { it.startsWith("$base$STAMP_SEPARATOR") }) return
            val next = withoutTask(cur, base) + base
            _dismissedKeys.value = next
            backend.writeDismissedKeys(next)
        }
    }

    /** Reconciles a task update against stored dismissals, migrating legacy keys on first sight. */
    fun onTaskChanged(hostId: String, task: TaskSummary) {
        synchronized(lock) {
            val cur = _dismissedKeys.value
            val next = reconcileOne(cur, hostId, task)
            if (next != cur) {
                _dismissedKeys.value = next
                backend.writeDismissedKeys(next)
            }
        }
    }

    /** Cleans up stored dismissal state if the task is deleted from the host. */
    fun onTaskRemoved(hostId: String, taskId: String) {
        forget(hostId, taskId)
    }

    /** Reconciles stored dismissals against an authoritative live `tasks.list` snapshot. */
    fun reconcileHostTasks(hostId: String, liveTasks: Map<String, TaskSummary>) {
        synchronized(lock) {
            val cur = _dismissedKeys.value
            if (cur.isEmpty()) return
            var next = cur
            for ((_, summary) in liveTasks) {
                next = reconcileOne(next, hostId, summary)
            }
            if (next != cur) {
                _dismissedKeys.value = next
                backend.writeDismissedKeys(next)
            }
        }
    }

    private fun reconcileOne(keys: Set<String>, hostId: String, task: TaskSummary): Set<String> {
        val base = key(hostId, task.id)
        val prefix = "$base$STAMP_SEPARATOR"
        val hasLegacy = base in keys
        val hasStamped = keys.any { it.startsWith(prefix) }
        if (!hasLegacy && !hasStamped) return keys
        return when (task.status) {
            TaskStatus.CANCELLED -> {
                val expected = stampedKey(hostId, task)
                when {
                    expected in keys && !hasLegacy && keys.count { it.startsWith(prefix) } == 1 -> keys
                    hasLegacy -> withoutTask(keys, base) + expected
                    else -> withoutTask(keys, base)
                }
            }
            TaskStatus.RUNNING, TaskStatus.DONE, TaskStatus.DROPPED -> withoutTask(keys, base)
            TaskStatus.UNKNOWN -> keys
        }
    }

    private fun forget(hostId: String, taskId: String) {
        val base = key(hostId, taskId)
        synchronized(lock) {
            val cur = _dismissedKeys.value
            val next = withoutTask(cur, base)
            if (next == cur) return
            _dismissedKeys.value = next
            backend.writeDismissedKeys(next)
        }
    }

    companion object {
        private const val STAMP_SEPARATOR = "|"

        internal fun key(hostId: String, taskId: String): String = "$hostId/$taskId"

        internal fun stopStampToken(task: TaskSummary): String {
            val stamp = task.endedAt ?: task.updatedAt
            val normalized = if (stamp == 0.0) 0.0 else stamp
            val whole = normalized.toLong()
            return if (whole.toDouble() == normalized) whole.toString() else normalized.toRawBits().toString()
        }

        internal fun stampedKey(hostId: String, task: TaskSummary): String =
            "${key(hostId, task.id)}$STAMP_SEPARATOR${stopStampToken(task)}"

        fun isDismissed(hostId: String, task: TaskSummary, dismissedKeys: Set<String>): Boolean {
            val base = key(hostId, task.id)
            return stampedKey(hostId, task) in dismissedKeys || base in dismissedKeys
        }

        private fun withoutTask(keys: Set<String>, base: String): Set<String> {
            val prefix = "$base$STAMP_SEPARATOR"
            return keys.filterTo(LinkedHashSet()) { it != base && !it.startsWith(prefix) }
        }
    }
}
