package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.kit.teams.EndedRequest
import com.anzhiyu.yuyucode.kit.teams.RequestEnd
import com.anzhiyu.yuyucode.kit.teams.RequestStage
import com.anzhiyu.yuyucode.kit.teams.RequestView
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView

/** On the home of a team that this phone is not in: how it gets in, how far that is, or what became of it. */
@Composable
internal fun EnterCard(app: AppModel, view: TeamView, now: Long, modifier: Modifier = Modifier) {
    val progress by app.teams.work.progress.collectAsState()
    // Outlives the request that it is about.
    var withdrawal by remember(view.id) { mutableStateOf<TeamTask?>(null) }
    val withdrawing = withdrawal?.let { progress[it] }
    LaunchedEffect(withdrawing) {
        if (withdrawing == null || withdrawing is TeamProgress.Running) return@LaunchedEffect
        val trouble = (withdrawing as? TeamProgress.Stuck)?.trouble
        if (trouble != null && trouble != TeamTrouble.GONE) app.showToast(troubleText(trouble, app.state.value.activeInstance.isOfficial))
        withdrawal?.let(app.teams.work::end)
        withdrawal = null
    }
    val request = view.request
    val last = view.lastRequest
    when {
        request != null -> RequestCard(app, view, request, now, isWithdrawing = withdrawing != null, modifier = modifier) {
            withdrawal = TeamTask(TeamTask.Kind.WITHDRAW, view.id, request.id)
            app.teams.withdraw(view.id, request.id)
        }
        last != null -> EndedCard(app, view, last, modifier)
        else -> BeginCard(app, view, modifier)
    }
}

@Composable
private fun BeginCard(app: AppModel, view: TeamView, modifier: Modifier) {
    val isMoved = app.teams.wasIn(view.id)
    TeamBanner(
        icon = YuyuIcon.Phone,
        title = YuyuTeamStrings.t(
            if (isMoved) "New phone? Approve it once more" else "Approve this phone to see your projects",
        ),
        text = if (isMoved && view.otherDevices.isNotEmpty() && !view.goesByDigits) {
            YuyuTeamStrings.t(
                "Team keys don’t move with a backup. Scan it with your old phone, or check 3 groups of digits on a computer.",
            )
        } else {
            view.wayIn
        },
        modifier = modifier,
    ) { CardButton("Approve this phone") { app.teams.enter(view.id) } }
}

@Composable
private fun RequestCard(
    app: AppModel,
    view: TeamView,
    request: RequestView,
    now: Long,
    isWithdrawing: Boolean,
    modifier: Modifier,
    onWithdraw: () -> Unit,
) {
    val errand by app.teams.errand.collectAsState()
    val isOver = request.stage == RequestStage.TIMED_OUT
    // The pages about it look more often.
    if (errand == null && !isOver && request.stage != RequestStage.CONFIRMING) LookAfterRequest(app, view.id, HOME_PAUSE_MS)
    val (title, text) = request.nextStep(view, now)
    TeamBanner(icon = YuyuIcon.Phone, title = title, text = text, modifier = modifier) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (isOver) {
                CardButton("Request again") { app.teams.enterAnew(view.id) }
            } else {
                CardButton("Continue") { app.teams.enter(view.id) }
            }
            if (request.stage in setOf(RequestStage.SENDING, RequestStage.WAITING, RequestStage.READY)) {
                CardButton("Withdraw request", YuyuButtonStyle.Subtle, isBusy = isWithdrawing, onClick = onWithdraw)
            }
        }
    }
}

/** What there is to do about a request now, as the title and the text of its card. */
private fun RequestView.nextStep(view: TeamView, now: Long): Pair<String, String?> {
    val t = YuyuTeamStrings::t
    val check = checks.firstOrNull()
    val minutes = check?.let { minutesLeft(it.endsAtMs(now), now) } ?: 0
    return when (stage) {
        RequestStage.SENDING, RequestStage.WAITING -> {
            val left = expiresAtMs?.let { timeLeft(it, now) }
            val title = if (left == null) t("Waiting for approval") else YuyuTeamStrings.tf("Waiting for approval · %@", left)
            title to if (isByLink) {
                YuyuTeamStrings.tf(
                    "Waiting for %@ to approve this phone",
                    view.invitedBy ?: t("the team owner or an admin"),
                )
            } else {
                view.wayIn
            }
        }
        RequestStage.READY, RequestStage.CHOSEN -> when {
            check == null || checks.size > 1 -> t("Choose who you’re checking with") to null
            check.isMine -> YuyuTeamStrings.tf("Check with %@", check.who) to timeLeft(check.endsAtMs(now), now)
            else -> YuyuTeamStrings.tf("%@ is ready to check", check.who.asStart) to timeLeft(check.endsAtMs(now), now)
        }
        RequestStage.COMPARING -> t("Did the numbers match?") to null
        RequestStage.MATCHED -> {
            val who = check?.who ?: t("the team owner or an admin")
            val title = if (minutes > 0) {
                YuyuTeamStrings.tf("Waiting for %@ · %@ min left", who, minutes)
            } else {
                YuyuTeamStrings.tf("Waiting for %@ to approve…", who)
            }
            title to null
        }
        RequestStage.CONFIRMING ->
            t("Confirm this team") to t("These couldn’t be checked before the approval. Now they have been. Take a look.")
        RequestStage.TIMED_OUT ->
            t("This check timed out") to t("The code works for 10 minutes. Agree on a time, then request again.")
    }
}

@Composable
private fun EndedCard(app: AppModel, view: TeamView, last: EndedRequest, modifier: Modifier) {
    val isAlarming = last.reason != RequestEnd.EXPIRED && last.reason != RequestEnd.DECLINED
    TeamBanner(
        icon = if (isAlarming) YuyuIcon.Alert else YuyuIcon.Phone,
        title = last.titleText,
        text = last.explanation(app.state.value.activeInstance.isOfficial),
        modifier = modifier,
        isAlarming = isAlarming,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val before = last.before
            val now = last.now
            if (!app.state.value.activeInstance.isOfficial && before != null && now != null) ChangedFacts(before, now)
            CardButton("Request again", if (isAlarming) YuyuButtonStyle.Subtle else YuyuButtonStyle.Primary) {
                app.teams.enterAnew(view.id)
            }
        }
    }
}

@Composable
private fun CardButton(
    text: String,
    style: YuyuButtonStyle = YuyuButtonStyle.Primary,
    isBusy: Boolean = false,
    onClick: () -> Unit,
) = YuyuButton(
    text = YuyuTeamStrings.t(text),
    onClick = onClick,
    modifier = Modifier.fillMaxWidth(),
    style = style,
    loading = isBusy,
    maxLines = 2,
)

/**
 * What lets this phone in: a device of the user's own, or else somebody who manages the team, or a recovery code.
 * Null where only the pages can say it, as with another phone and no code for it to scan.
 */
private val TeamView.wayIn: String?
    get() = when {
        !goesByDigits && otherDevices.any { it.kind == TeamDeviceKind.PHONE } ->
            YuyuTeamStrings.t("Scan it with a phone you’ve already approved.")
        otherDevices.any { it.kind == TeamDeviceKind.COMPUTER } ->
            YuyuTeamStrings.t("Check 3 groups of digits on a computer you’ve already approved.")
        otherDevices.isNotEmpty() -> null
        isOwnedByMe -> YuyuTeamStrings.tf(RECOVERING, title)
        else -> YuyuTeamStrings.t("Check 3 groups of digits with the owner or an admin.")
    }

/** How somebody who owns the team and has none of its devices gets back in. */
internal const val RECOVERING =
    "Install Yuyu Code on a computer, open Devices & security in %@ and choose Recover team with recovery code. Then approve this phone from that computer."

/** How often the home looks after a request. */
private const val HOME_PAUSE_MS = 10_000L
