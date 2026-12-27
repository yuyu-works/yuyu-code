package com.anzhiyu.yuyucode.kit.teams

/** A confirmation belongs to the directory that checked it, and can be used once. */
sealed interface TeamLeave {
    class Confirmation internal constructor(
        val team: String,
        val project: String?,
        private val empty: Map<String, String>,
    ) : TeamLeave {
        val emptyProjects: List<String> get() = empty.values.toList()

        internal fun covers(projects: Map<String, String>): Boolean = empty.keys == projects.keys
    }

    data class Blocked(val reason: TeamTrouble, val projects: List<String> = emptyList()) : TeamLeave

    data class Left(val cleanupPending: Boolean) : TeamLeave
}

/** Use active grants here. A signed record can still include a member who has left. */
internal suspend fun TeamApi.checkLeave(
    account: String,
    view: TeamView,
    project: String?,
    confirmation: TeamLeave.Confirmation?,
): TeamLeave {
    val changed = TeamLeave.Blocked(TeamTrouble.CHANGED)
    val team = teams().singleOrNull { it.id == view.id } ?: return changed
    if (team.isRestoring) return TeamLeave.Blocked(TeamTrouble.RESTORING)
    if (project == null && team.role == "owner") return TeamLeave.Blocked(TeamTrouble.TEAM_OWNER)
    if (team.role !in setOf("owner", "admin", "member")) return changed

    // On leaving the team, check earlier projects again after reading the later ones.
    val passes = if (confirmation != null && project == null) 2 else 1
    repeat(passes) { pass ->
        val listed = projects(team.id).filter { project == null || it.id == project }
        if (project != null && listed.size != 1) return changed
        if (listed.distinctBy { it.id }.size != listed.size) return changed
        val empty = linkedMapOf<String, String>()
        val needsLead = mutableListOf<String>()
        for (row in if (pass == 0) listed else listed.asReversed()) {
            val members = projectMembers(team.id, row.id)
            val me = members[account] ?: return changed
            val name = view.projects.firstOrNull { it.id == row.id }?.name ?: row.code
            if (members.size == 1) {
                if (project != null) return TeamLeave.Blocked(TeamTrouble.LAST_MEMBER)
                empty[row.id] = name
            } else if (me == "lead" && members.values.count { it == "lead" } == 1) {
                needsLead.add(name)
            }
        }
        if (needsLead.isNotEmpty()) return TeamLeave.Blocked(TeamTrouble.LAST_LEAD, needsLead)
        if (confirmation == null) return TeamLeave.Confirmation(team.id, project, empty)
        if (!confirmation.covers(empty)) return changed
        if (pass == 0 && project == null) beginLeaveRecheck(listed.size)
    }
    return checkNotNull(confirmation)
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
internal suspend fun TeamSession.sendLeave(api: TeamApi, store: TeamStore, account: String, project: String?) {
    val before = saved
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
    try {
        api.leave(TeamPlace(id, project), account)
    } catch (e: TeamCallException) {
        if (e is TeamCallException.Refused || e is TeamCallException.SignInNeeded) {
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
