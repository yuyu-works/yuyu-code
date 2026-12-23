package com.anzhiyu.yuyucode.android.ui.teams

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.TeamErrand
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceView
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamRole
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.TeamWait
import com.anzhiyu.yuyucode.kit.teams.TeamsState

/** Asks before [device] is taken out of the team, and has that done. [onDone] is called once it is out. */
@Composable
internal fun RevokeDialogs(
    app: AppModel,
    activity: AppCompatActivity,
    view: TeamView,
    device: TeamDeviceView,
    onDone: () -> Unit,
    onClose: () -> Unit,
) {
    val t = YuyuTeamStrings::t
    val server by app.state.collectSliceAsState { it.activeInstance }
    val teams = app.teamsOn(server)
    val task = TeamTask(TeamTask.Kind.REVOKE, view.id, device.id)
    val progress = app.teams.work.progress.collectAsState().value[task]
    if (progress == TeamProgress.Done || progress == TeamProgress.Stuck(TeamTrouble.GONE)) {
        LaunchedEffect(Unit) {
            app.teams.work.end(task)
            onDone()
            teams?.alsoWith(view, device)?.let { app.teams.begin(TeamErrand.AlsoRevoke(it.id, device.kind)) }
        }
        return
    }
    val owner = rememberOwnerCheck(app, activity)
    // What is asked stays as it was while the device goes off the list.
    val isLast = remember(device.id) { view.devices.none { it.id != device.id && !it.isLost && !it.isLeaving } }
    StepDialog(
        activity = activity,
        title = if (isLast) {
            t("This is your last approved device")
        } else {
            YuyuTeamStrings.tf("Revoke this %@?", device.kind.inText)
        },
        text = t(
            when {
                isLast && view.role == TeamRole.OWNER ->
                    "After this, you’ll need the team recovery code to get back in. Make sure you have it."
                isLast -> "After this, you’ll need the owner or an admin to check a security code with you."
                device.isThisPhone ->
                    "This phone’s team keys are cleared. Your own computers and sessions aren’t affected."
                else ->
                    "It gets nothing new, and clears what it saved as soon as it’s online. Team keys update on their own. If you find it, approve it again."
            },
        ),
        note = when {
            owner.lacksLock -> t("Set a screen lock first")
            progress is TeamProgress.Stuck -> troubleText(progress.trouble)
            else -> when ((progress as? TeamProgress.Running)?.waitsFor) {
                TeamWait.SERVER ->
                    YuyuTeamStrings.tf("Can’t reach %@. This picks up once you’re back.", server.nameInText)
                TeamWait.SIGN_IN -> YuyuInstanceStrings.t("Sign in again")
                TeamWait.KEYS -> t("Waiting for a security update")
                null -> null
            }
        },
        confirm = if (owner.lacksLock) {
            StepAction(t("Open Settings"), style = YuyuButtonStyle.Primary, run = owner::openSettings)
        } else {
            StepAction(t(if (isLast) "Revoke anyway" else "Revoke"), isBusy = progress is TeamProgress.Running) {
                owner.before(t("Confirm it’s you before revoking this device")) { app.teams.revoke(view.id, device.id) }
            }
        },
        cancel = StepAction(YuyuStrings.t("Cancel"), settles = false) {
            app.teams.work.end(task)
            onClose()
        },
    )
}

/**
 * Another team that the user has such a device in, where they can take it out as well. Whether it is the same one
 * is nothing that anybody but them can tell.
 */
private fun TeamsState.alsoWith(view: TeamView, device: TeamDeviceView): TeamView? = teams.firstOrNull { other ->
    other.id != view.id && other.canSign && other.devices.any {
        !it.isLeaving && if (device.isThisPhone) it.isThisPhone else !it.isThisPhone && it.kind == device.kind
    }
}

/** Says that a device that was taken out of one team is in this one too. */
@Composable
internal fun AlsoRevokeDialog(place: ErrandPlace, errand: TeamErrand.AlsoRevoke) {
    val app = place.app
    val view = place.view
    StepDialog(
        activity = place.activity,
        title = YuyuTeamStrings.t("Revoked"),
        text = YuyuTeamStrings.tf("You’re also in %@. Revoke this %@ there too.", view.title, errand.kind.inText),
        confirm = StepAction(YuyuTeamStrings.tf("Go to %@", view.title), style = YuyuButtonStyle.Primary) {
            app.teams.leave()
            app.openTeam(place.server.key, view.id)
            app.navigateTo(AppRoute.TeamDevices(view.id))
        },
        cancel = StepAction(YuyuStrings.t("Done"), settles = false, run = app.teams::leave),
    )
}
