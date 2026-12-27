package com.anzhiyu.yuyucode.android.ui.teams

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.kit.teams.TeamLeave
import com.anzhiyu.yuyucode.kit.teams.TeamProjectView
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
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
    val name = if (project == null) view.title else project.name ?: project.id
    return key(directory, view.id, project?.id, name) {
        val scope = rememberCoroutineScope()
        var busy by remember { mutableStateOf(false) }
        var answer by remember { mutableStateOf<TeamLeave?>(null) }

        fun check() {
            if (busy || directory == null) return
            busy = true
            scope.launch {
                try {
                    answer = directory.checkLeave(view.id, project?.id)
                } finally {
                    busy = false
                }
            }
        }

        fun confirm(asked: TeamLeave.Confirmation) {
            if (busy || directory == null || answer !== asked) return
            busy = true
            app.lock.confirmSensitiveAction(activity, t("Confirm it’s you before leaving")) { verified ->
                if (!verified || !scope.isActive || answer !== asked) {
                    busy = false
                } else {
                    app.teams.confirmLeave(directory, server.key, asked) { result ->
                        busy = false
                        answer = result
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
                                app.showToast(t("Couldn’t confirm whether you left. Refresh to check your access."))
                            }
                            is TeamLeave.Confirmation -> Unit
                        }
                    }
                }
            }
        }

        val cancel = StepAction(YuyuStrings.t("Cancel"), isEnabled = !busy, settles = false) {
            if (!busy) answer = null
        }
        when (val result = answer) {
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
                    add(t("Your running tasks here will stop. Code on your computers, including undelivered changes, will be kept. You may lose access to it in the app."))
                    if (result.emptyProjects.isNotEmpty()) {
                        add(t("These projects will be empty. Only a project recovery code or the company’s recovery key can reopen them."))
                        add(result.emptyProjects.joinToString("\n"))
                    }
                }.joinToString("\n\n"),
                confirm = StepAction(t("Leave and keep code"), isBusy = busy, isEnabled = !busy) { confirm(result) },
                cancel = cancel,
            )
            is TeamLeave.Blocked -> StepDialog(
                activity = activity,
                title = action,
                text = result.message(),
                confirm = StepAction(t("Try again"), style = YuyuButtonStyle.Primary, isBusy = busy, run = ::check),
                cancel = cancel,
            )
            else -> Unit
        }
        TeamPageButton(action, YuyuButtonStyle.Danger, isBusy = busy, onClick = ::check)
    }
}

private fun TeamLeave.Blocked.message(): String {
    val t = YuyuTeamStrings::t
    return when (reason) {
        TeamTrouble.TEAM_OWNER -> t("You own this team. Transfer ownership to another member or dissolve the team first.")
        TeamTrouble.LAST_LEAD -> (listOf(t("You’re the only lead. Make another member a lead on each affected project first.")) + projects)
            .joinToString("\n")
        TeamTrouble.LAST_MEMBER -> t("You’re the only member. Add another member and make them a lead, or leave the whole team.")
        TeamTrouble.CHANGED, TeamTrouble.GONE -> t("Membership has changed. Refresh and check the affected projects again.")
        TeamTrouble.SIGN_IN, TeamTrouble.SIGN_IN_AGAIN -> YuyuInstanceStrings.t("Sign in again")
        TeamTrouble.UNREACHABLE -> t("Couldn’t reach the server. Check your connection and try again.")
        else -> troubleText(reason)
    }
}
