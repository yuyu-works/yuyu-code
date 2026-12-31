package com.anzhiyu.yuyucode.android.system

import android.content.Context
import android.os.Bundle
import androidx.core.app.NotificationManagerCompat
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.TaskAttention

private const val EXTRA_TASK_KIND = "task_notice_kind"
private val TaskRef.tag get() = "task:$hostId:$taskId"

internal fun taskNoticeStep(kind: TaskAttention.Kind, applied: Boolean, task: TaskSummary): NoticeStep {
    if (task.archivedAt != null) return NoticeStep.WITHDRAW
    if (task.status == TaskStatus.CANCELLED && !task.unread) return NoticeStep.WITHDRAW
    val applies = when (kind) {
        TaskAttention.Kind.NEEDS_YOU -> task.needsYou
        TaskAttention.Kind.ENDED -> task.unread
    }
    return when {
        applies -> NoticeStep.KEEP
        applied -> NoticeStep.WITHDRAW
        else -> NoticeStep.WAIT
    }
}

/** A task can change both before its notice and while reading this device's preferences. */
internal class TaskNotifications(context: Context, private val notifications: YuyuNotificationManager) {
    private class Notice(
        val kind: TaskAttention.Kind,
        var applied: Boolean = false,
        private var previousCancellation: TaskSummary? = null,
    ) {
        fun keep(task: TaskSummary): Boolean {
            if (previousCancellation == task) return true
            previousCancellation = null
            return when (taskNoticeStep(kind, applied, task)) {
                NoticeStep.WAIT -> true
                NoticeStep.KEEP -> {
                    applied = true
                    true
                }
                NoticeStep.WITHDRAW -> false
            }
        }
    }

    private val manager by lazy { NotificationManagerCompat.from(context) }
    private val pending = mutableMapOf<TaskRef, Notice>()
    private val shown by lazy {
        // A new process has no pending event for a notice Android kept from the previous run.
        val restored = mutableMapOf<TaskRef, Notice>()
        for (posted in runCatching { manager.activeNotifications }.getOrNull().orEmpty()) {
            if (posted.id != 0 || posted.tag?.startsWith("task:") != true) continue
            val extras = posted.notification.extras
            val host = extras.getString(YuyuNotificationManager.EXTRA_HOST_ID) ?: continue
            val task = extras.getString(MainActivity.EXTRA_TASK_ID) ?: continue
            val ref = TaskRef(host, task)
            val kind = TaskAttention.Kind.entries.firstOrNull { it.name == extras.getString(EXTRA_TASK_KIND) } ?: continue
            if (posted.tag == ref.tag) restored[ref] = Notice(kind, applied = true)
        }
        restored
    }

    suspend fun receive(
        hostId: String,
        hostName: String,
        attention: TaskAttention,
        currentTask: () -> TaskSummary?,
        inForeground: () -> Boolean,
        viewing: (TaskRef) -> Boolean,
        readChoices: suspend () -> NotificationChoices?,
    ) {
        if (!notifications.enabled || !notifications.hasPermission()) return
        val ref = TaskRef(hostId, attention.taskId)
        // A retrigger can ask or finish before the host sends the new task summary.
        // Ignore only the cached cancellation, never a later cancellation of the new run.
        val current = currentTask()
        val previousCancellation = current?.takeIf {
            it.status == TaskStatus.CANCELLED && it.archivedAt == null &&
                (attention.kind == TaskAttention.Kind.NEEDS_YOU ||
                    attention.endStatus == TaskStatus.DONE || attention.endStatus == TaskStatus.DROPPED)
        }
        val notice = Notice(attention.kind, previousCancellation = previousCancellation)
        pending[ref] = notice
        try {
            current?.let { onTaskChanged(hostId, it) }
            val choices = readChoices() ?: return
            if (pending[ref] !== notice || (inForeground() && viewing(ref))) return
            val needsYou = attention.kind == TaskAttention.Kind.NEEDS_YOU
            val wanted = if (needsYou) choices.permission else choices.turnEnded
            if (!wanted) return
            val extras = Bundle().apply {
                putString(YuyuNotificationManager.EXTRA_HOST_ID, hostId)
                putString(MainActivity.EXTRA_TASK_ID, ref.taskId)
                putString(EXTRA_TASK_KIND, attention.kind.name)
            }
            val posted = notifications.postTaggedNotification(
                tag = ref.tag,
                hostName = hostName,
                title = attention.title,
                body = attention.body,
                details = choices.details,
                kind = if (needsYou) HostAttention.Kind.PERMISSION else HostAttention.Kind.TURN_ENDED,
                extras = extras,
            ) {
                putExtras(extras)
            }
            if (posted) {
                shown[ref] = notice
                currentTask()?.let { onTaskChanged(hostId, it) }
            }
        } finally {
            pending.remove(ref, notice)
        }
    }

    fun onTaskChanged(hostId: String, task: TaskSummary) {
        val ref = TaskRef(hostId, task.id)
        if (pending[ref]?.keep(task) == false) pending.remove(ref)
        if (shown[ref]?.keep(task) == false) {
            shown.remove(ref)
            manager.cancel(ref.tag, 0)
        }
    }

    fun onTaskRemoved(hostId: String, taskId: String) {
        val ref = TaskRef(hostId, taskId)
        pending.remove(ref)
        shown.remove(ref)
        manager.cancel(ref.tag, 0)
    }

    fun reconcileHostTasks(hostId: String, liveTasks: Map<String, TaskSummary>) {
        for (ref in shown.keys + pending.keys) {
            if (ref.hostId != hostId) continue
            val task = liveTasks[ref.taskId]
            if (task == null) onTaskRemoved(hostId, ref.taskId) else onTaskChanged(hostId, task)
        }
    }

    fun removeHost(hostId: String) = reconcileHostTasks(hostId, emptyMap())

    fun clear() {
        pending.clear()
        shown.clear()
    }
}
