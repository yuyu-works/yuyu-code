package com.anzhiyu.yuyucode.android.ui.teams

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.LeaveTarget
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.kit.teams.TeamLeave
import com.anzhiyu.yuyucode.kit.teams.TeamProjectView
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Composable
internal fun LeaveButton(button: TeamPageButton) {
    YuyuButton(
        text = button.text,
        onClick = button.onClick,
        modifier = Modifier.fillMaxWidth(),
        style = button.style,
        loading = button.isBusy,
    )
}

/** Keep the question with the account and page that asked it, outside the scrolling list. */
@Composable
internal fun rememberLeaveButton(
    app: AppModel,
    activity: AppCompatActivity,
    view: TeamView,
    project: TeamProjectView? = null,
): TeamPageButton {
    val server by app.state.collectSliceAsState { it.activeInstance }
    val teams = app.instanceManager.teamsOf(server)
    val directory = key(teams) { teams?.directory?.collectAsState()?.value }
    val t = YuyuTeamStrings::t
    val action = t(if (project == null) "Leave team" else "Leave project")
    if (directory == null) return TeamPageButton(action, YuyuButtonStyle.Danger, onClick = {})
    val login = key(app.account) { app.account.sessions.collectAsState().value }
    val name = if (project == null) view.title else project.name ?: project.id
    return key(directory, login, view.id, project?.id, name) {
        val scope = rememberCoroutineScope()
        val target = LeaveTarget(server.key, directory.account, view.id, project?.id)
        val request = remember { app.teams.leaves.request(target) }
        fun isCurrent() = login.isCurrent && app.account.sessions.value === login && teams?.directory?.value === directory

        if (project == null) {
            DisposableEffect(request) {
                onDispose { (request.answer as? TeamLeave.Confirmation)?.discard() }
            }
            val preview = request.answer as? TeamLeave.Confirmation
            if (preview != null) LaunchedEffect(preview) {
                preview.awaitInvalidation()
                if (request.answer === preview && isCurrent()) request.answer = TeamLeave.Blocked(TeamTrouble.CHANGED)
            }
        }

        fun check() {
            if (request.busy || !isCurrent()) return
            app.teams.leaves.dismiss(target, request)
            (request.answer as? TeamLeave.Confirmation)?.discard()
            request.busy = true
            scope.launch {
                try {
                    val result = directory.checkLeave(view.id, project?.id)
                    if (!isCurrent()) {
                        (result as? TeamLeave.Confirmation)?.discard()
                        return@launch
                    }
                    request.answer = result
                    if (project == null && result is TeamLeave.Blocked && result.reason == TeamTrouble.UNREACHABLE) {
                        app.teams.reads.whileActive { directory.refresh() }
                    }
                } finally {
                    request.busy = false
                }
            }
        }

        fun confirm(asked: TeamLeave.Confirmation) {
            if (request.busy || request.answer !== asked) return
            request.busy = true
            app.lock.confirmSensitiveAction(activity, t("Confirm it’s you before leaving")) { verified ->
                if (!verified || !scope.isActive || !isCurrent() || request.answer !== asked) {
                    request.busy = false
                } else {
                    // Once approved, the app owns this request even if the page closes.
                    if (project == null) request.answer = null
                    app.teams.confirmLeave(directory, login, target.server, asked, request) { result ->
                        when (result) {
                            is TeamLeave.Left -> app.showToast(
                                t(
                                    when {
                                        result.cleanupPending -> "You’ve left. This phone will retry clearing the local data."
                                        project == null -> "You left the team."
                                        else -> "You left the project."
                                    },
                                ),
                            )
                            is TeamLeave.Blocked -> if (result.reason == TeamTrouble.UNREACHABLE) {
                                val hidden = project == null && directory.state.value.teams.none { it.id == view.id }
                                app.showToast(
                                    if (hidden) {
                                        YuyuStrings.t("Couldn’t confirm whether you left. Saved content is hidden until membership is verified.")
                                    } else {
                                        t("Couldn’t confirm whether you left. Refresh to check your access.")
                                    },
                                )
                            }
                            is TeamLeave.Confirmation -> Unit
                        }
                    }
                }
            }
        }

        var openingWebsite by remember { mutableStateOf(false) }
        if (openingWebsite && server.isOfficial) {
            val url = "${YuyuBrand.SITE}/account/teams/"
            LinkConfirmationDialog(
                url = url,
                onConfirm = {
                    openingWebsite = false
                    if (isCurrent() && app.state.value.activeInstance.isOfficial) openExternalUrl(activity, url)
                },
                onDismiss = { openingWebsite = false },
            )
        }
        val busy = request.busy
        val cancel = StepAction(YuyuStrings.t("Cancel"), isEnabled = !busy, settles = false) {
            if (!request.busy) {
                app.teams.leaves.dismiss(target, request)
                (request.answer as? TeamLeave.Confirmation)?.discard()
                request.answer = null
            }
        }
        when (val result = request.answer) {
            is TeamLeave.Confirmation -> StepDialog(
                activity = activity,
                title = YuyuTeamStrings.tf(if (project == null) "Leave the team “%@”?" else "Leave the project “%@”?", name),
                text = buildList {
                    add(
                        t(
                            if (project == null) {
                                "You’ll leave all projects in this team. This phone will clear the team and project keys and saved content. You’ll need a new invitation to rejoin."
                            } else {
                                "You’ll stay in the team. This phone will clear only this project’s keys and saved content. Ask a lead to add you back."
                            },
                        ),
                    )
                    add(YuyuStrings.t("Your running tasks here will stop. Code on your computers, including undelivered changes, will be kept, but you may lose access to it in the app. To review or deliver your work first, cancel and use your computer."))
                    if (project == null) add(result.projectList(view, server.isOfficial))
                }.joinToString("\n\n"),
                confirm = StepAction(t("Leave and keep code"), isBusy = busy, isEnabled = !busy) { confirm(result) },
                cancel = cancel,
            )
            is TeamLeave.Blocked -> StepDialog(
                activity = activity,
                title = action,
                text = result.message(wholeTeam = project == null, hosted = server.isOfficial, onlyMember = view.onlyMemberIsMe),
                confirm = if (project == null && result.reason == TeamTrouble.TEAM_OWNER && server.isOfficial) {
                    StepAction(t("Dissolve on the website"), style = YuyuButtonStyle.Primary, isEnabled = !busy) {
                        if (isCurrent()) {
                            cancel.run()
                            openingWebsite = true
                        }
                    }
                } else StepAction(
                    // A changed scope requires a fresh project review before another confirmation.
                    if (project == null && result.reason == TeamTrouble.CHANGED) action else t("Try again"),
                    style = YuyuButtonStyle.Primary,
                    isBusy = busy,
                    isEnabled = project != null || result.reason !in setOf(
                        TeamTrouble.SIGN_IN, TeamTrouble.SIGN_IN_AGAIN, TeamTrouble.NOT_ALLOWED, TeamTrouble.STOPPED,
                    ),
                    run = ::check,
                ),
                cancel = cancel,
            )
            else -> Unit
        }
        TeamPageButton(action, YuyuButtonStyle.Danger, isBusy = busy, onClick = ::check)
    }
}

private fun TeamLeave.Confirmation.projectList(view: TeamView, hosted: Boolean): String {
    val t = YuyuTeamStrings::t
    if (projects.isEmpty()) return t("You’re not in any projects in this team.")
    val names = view.projects.associate { it.id to it.name }
    fun line(row: TeamLeave.Project): String {
        val name = names[row.id]?.takeIf { it.isNotBlank() && it != row.code }
        val title = if (name == null) row.code else "$name (${row.code})"
        val role = t(if (row.role == "lead") "Lead" else "Member")
        val count = YuyuTeamStrings.tf(if (row.memberCount == 1L) "%@ member" else "%@ members", row.memberCount)
        return "$title · $role · $count"
    }

    val (empty, others) = projects.partition { it.willEmpty }
    return buildList {
        if (empty.isNotEmpty()) {
            add(t(if (hosted) YuyuTeamStrings.hostedEmpty else "These projects will be empty. Only a project recovery code or the company’s recovery key can reopen them."))
            add(empty.joinToString("\n", transform = ::line))
        }
        if (others.isNotEmpty()) {
            add(YuyuStrings.t("These projects will still have members. Counts include you."))
            add(others.joinToString("\n", transform = ::line))
        }
    }.joinToString("\n\n")
}

private fun TeamLeave.Blocked.message(wholeTeam: Boolean, hosted: Boolean, onlyMember: Boolean): String {
    val t = YuyuTeamStrings::t
    if (wholeTeam) {
        when {
            previewUnsupported && hosted -> return t("You can’t leave from this phone yet. Leave from a computer.")
            previewUnsupported -> return YuyuStrings.t(
                "This server doesn’t support leaving a team from your phone yet. Leave from your computer, or ask an admin to update the server.",
            )
            scopeUnavailable -> return YuyuStrings.t("The server can’t verify which projects you’d leave. You’re still in the team.")
            reason == TeamTrouble.CHANGED -> return YuyuStrings.t(
                "Membership changed or the preview expired. Tap Leave team to review the projects again.",
            )
            reason == TeamTrouble.TOO_OFTEN -> return YuyuStrings.t("Too many requests. Wait before reviewing the projects again.")
            reason == TeamTrouble.SIGN_IN || reason == TeamTrouble.SIGN_IN_AGAIN || reason == TeamTrouble.NOT_ALLOWED ->
                return YuyuStrings.t("Sign in again or use another approved device to leave.")
        }
    }
    return when (reason) {
        TeamTrouble.TEAM_OWNER -> t(if (onlyMember) YuyuTeamStrings.ownerOnly else YuyuTeamStrings.owner)
        TeamTrouble.LAST_LEAD -> (listOf(t("You’re the only lead. Make another member a lead on each affected project first.")) + projects)
            .joinToString("\n")
        TeamTrouble.LAST_MEMBER -> t("You’re the only member. Add another member and make them a lead, or leave the whole team.")
        TeamTrouble.CHANGED, TeamTrouble.GONE -> t("Membership has changed. Refresh and check the affected projects again.")
        TeamTrouble.SIGN_IN, TeamTrouble.SIGN_IN_AGAIN -> YuyuInstanceStrings.t("Sign in again")
        TeamTrouble.UNREACHABLE -> t("Couldn’t reach the server. Check your connection and try again.")
        else -> troubleText(reason, hosted)
    }
}
