package com.anzhiyu.yuyucode.android.ui.tasks

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.TaskView

/** View mode tabs on [TaskScreen]. */
enum class TaskViewMode(val rawValue: String) {
    Timeline("timeline"),
    Flowchart("flowchart");

    companion object {
        fun fromRaw(raw: String?): TaskViewMode? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

/** In-memory UI state snapshot cached per [TaskRef] while the app process lives. */
data class TaskUiState(
    val viewMode: TaskViewMode? = null,
    /** How far its page was scrolled, in pixels. */
    val scroll: Int = 0,
    /** The step whose card was unfolded. */
    val unfolded: String? = null,
    val cachedView: TaskView? = null,
)

/** Persistence backend for surviving process restarts (global and per-task view mode). */
interface TaskScreenStateBackend {
    fun readDefaultViewMode(): String?
    fun writeDefaultViewMode(rawValue: String)
    fun readTaskViewModes(): Map<String, String>
    fun writeTaskViewModes(modes: Map<String, String>)
}

/** What is typed and picked for a step that waits, until its answer went. */
internal data class TaskStepDraft(val text: String = "", val outcome: String? = null)

/** Builds a host-scoped unique key for persisting per-task UI state across computers. */
internal fun taskStateKey(ref: TaskRef): String = "${ref.hostId}/${ref.taskId}"

/** Keep the chosen ID when a session disappears. Only an explicit pick can change it. */
internal class TaskCommentTarget(private val initialId: String) {
    private var choice by mutableStateOf<String?>(null)
    val hasChoice get() = choice != null
    var sessionId: String
        get() = choice ?: initialId
        set(value) { choice = value }

    /** The sheet supplies eligible sessions in preferred order. */
    fun resolve(sessions: List<SessionSummary>): SessionSummary? =
        sessions.firstOrNull { it.archivedAt == null && (!hasChoice || it.id == sessionId) }

    /** The live list is unfiltered. Check the displayed destination without picking a new one. */
    fun canSend(shown: SessionSummary, sessions: List<SessionSummary>): Boolean =
        (!hasChoice || shown.id == sessionId) && sessions.any {
            it.id == shown.id && it.archivedAt == null && it.projectPath == shown.projectPath
        }
}

/**
 * Manages persisted view-mode preferences and in-memory per-task UI state (where the page was left
 * and the latest loaded snapshot) for [TaskScreen].
 *
 * View-mode choices persist across app restarts via [TaskScreenStateBackend], while the rest
 * survives going to the workflow's conversation and back within the running process.
 */
class TaskScreenStateStore(
    private val backend: TaskScreenStateBackend,
    private val maxPersistedViewModes: Int = DEFAULT_MAX_PERSISTED_VIEW_MODES,
    private val maxInMemoryStates: Int = DEFAULT_MAX_IN_MEMORY_STATES,
    private val maxCachedSnapshots: Int = DEFAULT_MAX_CACHED_SNAPSHOTS,
) {
    private val lock = Any()
    private val inMemoryStates = LinkedHashMap<String, TaskUiState>()
    private val commentTargets = LinkedHashMap<Pair<String, String>, TaskCommentTarget>()
    /** Read while drawing, so every page that shows one follows it. Only what is typed or picked is kept. */
    private val stepDrafts = mutableStateMapOf<Pair<TaskRef, String>, TaskStepDraft>()
    private val persistedViewModes = LinkedHashMap<String, TaskViewMode>()
    private var defaultViewMode: TaskViewMode = TaskViewMode.fromRaw(backend.readDefaultViewMode())
        ?: TaskViewMode.Timeline

    init {
        for ((key, raw) in backend.readTaskViewModes()) {
            val mode = TaskViewMode.fromRaw(raw) ?: continue
            persistedViewModes[key] = mode
        }
        trimPersistedViewModesLocked()
    }

    /** Resolves which view mode to open for [ref]: per-task memory -> global preference -> Timeline. */
    fun resolveInitialViewMode(ref: TaskRef): TaskViewMode = synchronized(lock) {
        val key = taskStateKey(ref)
        inMemoryStates[key]?.viewMode
            ?: persistedViewModes[key]
            ?: defaultViewMode
    }

    /** Records an explicit user view-mode selection for [ref] and updates the global default. */
    fun setViewMode(ref: TaskRef, mode: TaskViewMode) = synchronized(lock) {
        val key = taskStateKey(ref)
        val existing = inMemoryStates.remove(key) ?: TaskUiState()
        inMemoryStates[key] = existing.copy(viewMode = mode)
        trimInMemoryLocked()

        persistedViewModes.remove(key)
        persistedViewModes[key] = mode
        trimPersistedViewModesLocked()
        backend.writeTaskViewModes(persistedViewModes.mapValues { it.value.rawValue })

        if (defaultViewMode != mode) {
            defaultViewMode = mode
        }
        backend.writeDefaultViewMode(mode.rawValue)
    }

    /** Returns the cached in-memory UI state for [ref], if any. */
    fun stateFor(ref: TaskRef): TaskUiState? = synchronized(lock) {
        inMemoryStates[taskStateKey(ref)]
    }

    /** Keep explicit choices across visits. Merely viewing the comments does not select a session. */
    internal fun commentTarget(hostId: String, documentId: String, firstId: String): TaskCommentTarget = synchronized(lock) {
        val key = hostId to documentId
        val target = commentTargets.remove(key)?.takeIf { it.hasChoice } ?: TaskCommentTarget(firstId)
        commentTargets[key] = target
        if (commentTargets.size > maxInMemoryStates) commentTargets.remove(commentTargets.keys.first())
        target
    }

    /** What goes with the answer to [need], named as [taskNeedKey] does, on whichever page it is answered. */
    internal fun stepDraft(ref: TaskRef, need: String): TaskStepDraft = stepDrafts[ref to need] ?: TaskStepDraft()

    internal fun writeStepDraft(ref: TaskRef, need: String, draft: TaskStepDraft) {
        if (draft == TaskStepDraft()) stepDrafts.remove(ref to need) else stepDrafts[ref to need] = draft
    }

    /** The answer went with [sent]. What was changed since then stays. */
    internal fun stepDraftSent(ref: TaskRef, need: String, sent: TaskStepDraft) {
        if (stepDrafts[ref to need] == sent) stepDrafts.remove(ref to need)
    }

    /** Records where the page of [ref] was left. */
    fun savePlace(ref: TaskRef, scroll: Int, unfolded: String?) = synchronized(lock) {
        val key = taskStateKey(ref)
        val existing = inMemoryStates.remove(key) ?: TaskUiState()
        inMemoryStates[key] = existing.copy(scroll = scroll.coerceAtLeast(0), unfolded = unfolded)
        trimInMemoryLocked()
    }

    /** Caches the latest fetched task view in memory for instant back-navigation restore. */
    fun saveView(ref: TaskRef, view: TaskView) = synchronized(lock) {
        val key = taskStateKey(ref)
        val existing = inMemoryStates.remove(key) ?: TaskUiState()
        inMemoryStates[key] = existing.copy(cachedView = view)
        trimInMemoryLocked()
    }

    /** Removes all in-memory and persisted state for a deleted or missing task. */
    fun removeTask(ref: TaskRef) = synchronized(lock) {
        val key = taskStateKey(ref)
        for (draftKey in stepDrafts.keys.filter { it.first == ref }) stepDrafts.remove(draftKey)
        inMemoryStates.remove(key)
        if (persistedViewModes.remove(key) != null) {
            backend.writeTaskViewModes(persistedViewModes.mapValues { it.value.rawValue })
        }
    }

    /**
     * Drops a stale cached [TaskView] snapshot when a live [TaskSummary] reports a status,
     * archive, or timestamp change (including archive-only updates that leave `updatedAt` unchanged).
     */
    fun syncTaskSummary(ref: TaskRef, summary: TaskSummary) = synchronized(lock) {
        val key = taskStateKey(ref)
        val existing = inMemoryStates[key] ?: return@synchronized
        val cached = existing.cachedView ?: return@synchronized
        val changed = cached.summary.archivedAt != summary.archivedAt ||
            cached.summary.status != summary.status ||
            cached.summary.end != summary.end ||
            cached.summary.updatedAt != summary.updatedAt
        if (changed) inMemoryStates[key] = existing.copy(cachedView = null)
    }

    /** Reconciles cached task views for [hostId] against an authoritative `tasks.list` snapshot. */
    fun reconcileHostTasks(hostId: String, liveTasks: Map<String, TaskSummary>) = synchronized(lock) {
        val prefix = "$hostId/"
        for (draftKey in stepDrafts.keys.filter { it.first.hostId == hostId && it.first.taskId !in liveTasks }) {
            stepDrafts.remove(draftKey)
        }
        val missingKeys = ArrayList<String>()
        for ((key, state) in inMemoryStates) {
            if (!key.startsWith(prefix)) continue
            val taskId = key.removePrefix(prefix)
            val summary = liveTasks[taskId]
            if (summary == null) {
                missingKeys.add(key)
                continue
            }
            val cached = state.cachedView ?: continue
            val changed = cached.summary.archivedAt != summary.archivedAt ||
                cached.summary.status != summary.status ||
                cached.summary.end != summary.end ||
                cached.summary.updatedAt != summary.updatedAt
            if (changed) inMemoryStates[key] = state.copy(cachedView = null)
        }
        var persistedRemoved = false
        for (key in missingKeys) {
            inMemoryStates.remove(key)
            if (persistedViewModes.remove(key) != null) {
                persistedRemoved = true
            }
        }
        if (persistedRemoved) {
            backend.writeTaskViewModes(persistedViewModes.mapValues { it.value.rawValue })
        }
    }

    /** Clears only in-memory state for a host (e.g. temporarily hidden after an account switch). */
    fun clearInMemoryForHost(hostId: String) = synchronized(lock) {
        val prefix = "$hostId/"
        for (draftKey in stepDrafts.keys.filter { it.first.hostId == hostId }) stepDrafts.remove(draftKey)
        commentTargets.keys.removeAll { it.first == hostId }
        inMemoryStates.keys.removeAll { it.startsWith(prefix) }
    }

    /** Permanently removes all in-memory and persisted state belonging to a removed host. */
    fun removeHost(hostId: String) = synchronized(lock) {
        val prefix = "$hostId/"
        for (draftKey in stepDrafts.keys.filter { it.first.hostId == hostId }) stepDrafts.remove(draftKey)
        commentTargets.keys.removeAll { it.first == hostId }
        inMemoryStates.keys.removeAll { it.startsWith(prefix) }
        val removedPersisted = persistedViewModes.keys.removeAll { it.startsWith(prefix) }
        if (removedPersisted) {
            backend.writeTaskViewModes(persistedViewModes.mapValues { it.value.rawValue })
        }
    }

    private fun trimPersistedViewModesLocked() {
        val limit = maxPersistedViewModes.coerceAtLeast(0)
        while (persistedViewModes.size > limit) {
            val oldest = persistedViewModes.entries.firstOrNull()?.key ?: break
            persistedViewModes.remove(oldest)
        }
    }

    private fun trimInMemoryLocked() {
        val limit = maxInMemoryStates.coerceAtLeast(0)
        while (inMemoryStates.size > limit) {
            val oldest = inMemoryStates.entries.firstOrNull()?.key ?: break
            inMemoryStates.remove(oldest)
        }
        val snapshotLimit = maxCachedSnapshots.coerceAtLeast(0)
        var snapshotCount = inMemoryStates.values.count { it.cachedView != null }
        if (snapshotCount > snapshotLimit) {
            val iter = inMemoryStates.entries.iterator()
            while (iter.hasNext() && snapshotCount > snapshotLimit) {
                val entry = iter.next()
                if (entry.value.cachedView != null) {
                    entry.setValue(entry.value.copy(cachedView = null))
                    snapshotCount--
                }
            }
        }
    }

    companion object {
        const val DEFAULT_MAX_PERSISTED_VIEW_MODES = 64
        const val DEFAULT_MAX_IN_MEMORY_STATES = 64
        const val DEFAULT_MAX_CACHED_SNAPSHOTS = 16
    }
}
