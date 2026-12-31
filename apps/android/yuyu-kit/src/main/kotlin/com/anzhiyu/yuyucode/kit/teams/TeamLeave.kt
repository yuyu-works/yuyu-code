package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicReference

internal class DepartureProgress(val login: YuyuAccount.Session, val project: String?, val revoking: Boolean) {
    val full = mutableSetOf<String>()
    val obsolete = mutableSetOf<String>()
    val checkedApprovals = mutableMapOf<String, Long>()
}

/** A confirmation belongs to the directory that checked it, and can be used once. */
sealed interface TeamLeave {
    data class Project(val id: String, val code: String, val role: String, val memberCount: Long, val willEmpty: Boolean)

    class Confirmation internal constructor(
        val team: String,
        val project: String?,
        val projects: List<Project> = emptyList(),
        internal val scope: LeaveScope? = null,
    ) : TeamLeave {
        fun discard() {
            scope?.discard()
        }

        /** The dialog may be open when the login ends or the preview expires. */
        suspend fun awaitInvalidation() {
            scope?.awaitInvalidation()
        }
    }

    data class Blocked(
        val reason: TeamTrouble,
        val projects: List<String> = emptyList(),
        /** The server stopped just this exit, not all actions on the team. */
        val scopeUnavailable: Boolean = false,
        val previewUnsupported: Boolean = false,
    ) : TeamLeave

    data class Left(val cleanupPending: Boolean) : TeamLeave
}

internal const val LEAVE_SCOPE_UNAVAILABLE = "leave_scope_unavailable"

/** Only the dialog's lifetime and the original login can keep a team preview usable. */
internal class LeaveScope(
    val login: YuyuAccount.Session,
    token: String,
    private val started: Long,
    private val nowMs: () -> Long,
    timer: CoroutineScope = CoroutineScope(Dispatchers.Default),
) {
    private val remaining: Long get() = (nowMs() - started).let { if (it < 0) 0L else LIFETIME_MS - it }
    private val kept = AtomicReference<String?>(token)
    private val expiry: Job

    init {
        checkCurrent()
        // Expire even if the screen is suspended or never receives the preview.
        expiry = timer.launch { delay(remaining) }
        val observer = login.ended.invokeOnCompletion { discard() }
        expiry.invokeOnCompletion {
            kept.set(null)
            observer.dispose()
        }
    }

    fun discard() {
        kept.set(null)
        expiry.cancel()
    }

    suspend fun awaitInvalidation() = expiry.join()

    fun checkCurrent() {
        if (!login.isCurrent || remaining <= 0) throw TeamTroubleException(TeamTrouble.CHANGED)
    }

    fun take(): String {
        checkCurrent()
        val token = kept.getAndSet(null)
        expiry.cancel()
        return token ?: throw TeamTroubleException(TeamTrouble.CHANGED)
    }

    private companion object {
        const val LIFETIME_MS = 5 * 60_000L
    }
}

/** A missing preview might also mean the membership ended. Never use the cached team list here. */
internal suspend fun TeamApi.checkTeamLeave(team: String): TeamLeave {
    val login = currentLogin ?: throw TeamCallException.SignInNeeded()
    try {
        return previewLeave(team)
    } catch (missing: TeamCallException.Unreachable) {
        if (missing.status != 404) throw missing
        if (!isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
        val row = try {
            teams().singleOrNull { it.id == team }
        } catch (e: TeamCallException) {
            if (e.isEnough || e is TeamCallException.SignInNeeded || e is TeamCallException.UpdateRequired) throw e
            throw missing
        }
        if (!isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
        if (row == null || row.isRestoring || row.role !in setOf("owner", "admin", "member")) throw missing
        return TeamLeave.Blocked(TeamTrouble.FAILED, previewUnsupported = true)
    }
}

/** A single project still uses active grants and the project's own leave endpoint. */
internal suspend fun TeamApi.checkProjectLeave(account: String, view: TeamView, project: String): TeamLeave {
    val changed = TeamLeave.Blocked(TeamTrouble.CHANGED)
    val team = teams().singleOrNull { it.id == view.id } ?: return changed
    if (team.isRestoring) return TeamLeave.Blocked(TeamTrouble.RESTORING)
    if (team.role !in setOf("owner", "admin", "member")) return changed
    val row = projects(team.id).singleOrNull { it.id == project } ?: return changed
    val members = projectMembers(team.id, project)
    val me = members[account] ?: return changed
    if (members.size == 1) return TeamLeave.Blocked(TeamTrouble.LAST_MEMBER)
    if (me == "lead" && members.values.count { it == "lead" } == 1) {
        val name = view.projects.firstOrNull { it.id == project }?.name ?: row.code
        return TeamLeave.Blocked(TeamTrouble.LAST_LEAD, listOf(name))
    }
    return TeamLeave.Confirmation(team.id, project)
}

/** Hide the scope of an unanswered request without destroying its saved data. */
internal fun TeamView.withoutProjects(ids: Set<String>, recount: Boolean = true): TeamView {
    if (ids.isEmpty()) return this
    val kept = projects.filter { it.id !in ids }
    return copy(
        projects = kept,
        projectCount = if (recount) kept.size else projectCount,
        resources = resources.filter { it.project !in ids },
        waiting = waiting.filter { it.project !in ids },
    )
}

/** Record the intent before the request. Only a matching receipt authorizes immediate cleanup. */
internal suspend fun TeamSession.sendLeave(api: TeamApi, store: TeamStore, account: String, confirmation: TeamLeave.Confirmation) {
    val project = confirmation.project
    val before = saved
    fun recordIntent() {
        saved = if (project == null) {
            before.copy(leavingTeam = true)
        } else {
            before.copy(leavingProjects = before.leavingProjects + project)
        }
        try {
            saveState(store, account)
        } catch (e: TeamStoreException) {
            saved = before
            throw e
        }
    }
    try {
        if (project == null) {
            api.confirmLeave(id, account, checkNotNull(confirmation.scope), ::recordIntent)
        } else {
            recordIntent()
            api.leaveProject(id, project, account)
        }
    } catch (e: TeamTroubleException) {
        saved = before
        saveState(store, account)
        throw e
    } catch (e: TeamCallException) {
        if (e is TeamCallException.Refused || e is TeamCallException.SignInNeeded ||
            e is TeamCallException.Spent || e is TeamCallException.UpdateRequired
        ) {
            saved = before
            saveState(store, account)
        }
        throw e
    }
}

/** Keep the cleanup marker until all writes have succeeded, including after a restart. */
internal fun TeamSession.clearProject(store: TeamStore, account: String, project: String) {
    open(store, account)
    saved = saved.copy(clearingProject = project, leavingProjects = saved.leavingProjects - project)
    saveState(store, account)
    deleteProjectData(store, account, project)
    saved = saved.copy(clearingProject = null)
    saveState(store, account)
}

/** The same scoped removal for a leave receipt and a removal confirmed by synchronization. */
internal fun TeamSession.deleteProjectData(store: TeamStore, account: String, project: String) {
    val remaining = keys.without(project)
    store.saveKeys(account, id, remaining)
    keys = remaining
    for (name in store.names(account, id)) {
        if (name == TeamSession.PROJECT_RECORDS + project || name.startsWith("${TeamSync.RESOURCE_FILES}$project-")) {
            store.delete(account, id, name)
        }
    }
    drop(project)
}
