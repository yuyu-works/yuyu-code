package com.anzhiyu.yuyucode.android.ui.teams

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.TeamErrand
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.Reach
import com.anzhiyu.yuyucode.android.ui.common.ReachDots
import com.anzhiyu.yuyucode.android.ui.common.SaysChanges
import com.anzhiyu.yuyucode.android.ui.common.StepAction
import com.anzhiyu.yuyucode.android.ui.common.StepNote
import com.anzhiyu.yuyucode.android.ui.common.StepPage
import com.anzhiyu.yuyucode.android.ui.common.StepWindow
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.instances.BrowserHelp
import com.anzhiyu.yuyucode.android.ui.instances.ServerAction
import com.anzhiyu.yuyucode.android.ui.instances.ServerActionPage
import com.anzhiyu.yuyucode.android.ui.instances.ServerCondition
import com.anzhiyu.yuyucode.android.ui.instances.activeServerCondition
import com.anzhiyu.yuyucode.android.ui.instances.serverPage
import com.anzhiyu.yuyucode.android.ui.instances.signInPage
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.RequestCodes
import com.anzhiyu.yuyucode.kit.teams.RequestStage
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.TeamWait
import kotlinx.coroutines.delay

/** Where something is done about a team: which one it is, and what stands between this phone and its server. */
internal class ErrandPlace(
    val app: AppModel,
    val activity: AppCompatActivity,
    val server: ServerInstance,
    val view: TeamView,
    val codes: RequestCodes?,
    val line: TeamLine,
    private val progress: Map<TeamTask, TeamProgress>,
) {
    fun progressOf(kind: TeamTask.Kind, about: String = ""): TeamProgress? = progress[TeamTask(kind, view.id, about)]

    /** Says that what was asked for goes on by itself once the server is there again, while it is not. */
    fun offlineNote(progress: TeamProgress? = null): String? {
        val waitsForServer = (progress as? TeamProgress.Running)?.waitsFor == TeamWait.SERVER
        return YuyuTeamStrings.tf("Can’t reach %@. This picks up once you’re back.", server.nameInText)
            .takeIf { line == TeamLine.OFFLINE || waitsForServer }
    }
}

/**
 * What the user does about a team on pages of its own. They stand over everything else, so whoever puts one off
 * is back where they came from.
 */
@Composable
internal fun TeamErrandPages(app: AppModel, activity: AppCompatActivity) {
    val errand = app.teams.errand.collectAsState().value
    if (errand == null) {
        if (app.teams.updatePrompt || app.hostedTeams.updatePrompt) TeamUpdateDialog(app)
        return
    }
    val ui by app.state.collectAsState()
    val server = ui.activeInstance
    val known = app.teamsOn(server) ?: return
    val view = known.teams.firstOrNull { it.id == errand.team }
    if (view == null) {
        if (known.isLoaded) LaunchedEffect(errand) { app.teams.leave() }
        return
    }
    if (view.updateRequired) {
        // Removing the step from composition also ends its device and approval polls.
        TeamUpdateDialog(app, app.teams::leave)
        return
    }
    val line = app.activeTeamLine(known)
    if (line == TeamLine.BLOCKED) {
        // The home says what is wrong with the server, and this goes on once that is settled.
        LaunchedEffect(errand) { app.openTeam(server.key, view.id) }
        return
    }
    val signIn by app.companySignIn.collectAsState()
    val isSigningIn = signIn?.instanceKey == server.key
    val progress by app.teams.work.progress.collectAsState()
    val place = ErrandPlace(app, activity, server, view, known.codes[view.id], line, progress)
    if (errand is TeamErrand.AlsoRevoke) {
        AlsoRevokeDialog(place, errand)
        return
    }

    StepWindow(activity, onBack = app.teams::leave) {
        key(LocalLanguageVersion.current) {
            when {
                isSigningIn || (line == TeamLine.SIGN_IN && !errand.goesOnWithoutSignIn(place)) -> SignInFirst(place)
                errand is TeamErrand.Enter -> EnterPages(place)
                errand is TeamErrand.OwnRequests -> OwnRequestsPage(place)
                errand is TeamErrand.WithoutDevices -> WithoutDevicesPage(place)
                errand is TeamErrand.LetIn -> LetInPages(place, errand.request)
                errand is TeamErrand.Scan -> ScanPages(place, errand.request)
                errand is TeamErrand.Scanned -> ScannedPages(place, errand.device)
            }
        }
    }
}

/** Whether the user is in the middle of something that this phone can do on its own. */
private fun TeamErrand.goesOnWithoutSignIn(place: ErrandPlace): Boolean = when (this) {
    is TeamErrand.Enter -> place.view.request?.stage in setOf(RequestStage.COMPARING, RequestStage.MATCHED, RequestStage.CONFIRMING)
    is TeamErrand.LetIn -> place.app.teams.letIn(request).typed.isNotEmpty() &&
        place.progressOf(TeamTask.Kind.APPROVE, request) != TeamProgress.Running(TeamWait.SIGN_IN)
    else -> false
}

/** Has the user sign in, and is gone after that. */
@Composable
private fun SignInFirst(place: ErrandPlace) {
    val app = place.app
    if (place.server.isOfficial) {
        StepPage(
            reach = Reach.Cut,
            title = YuyuStrings.t("Sign in to Kettu"),
            lead = null,
            marks = YuyuIcon.Phone to YuyuIcon.ServerStack,
            primary = StepAction(ServerAction.SignIn.label) { leaveFor(app, AppRoute.You) },
            secondary = notNow(app),
        )
        return
    }
    val ui by app.state.collectAsState()
    val account by app.account.status.collectAsState()
    val renewal by app.account.renewal.collectAsState()
    val watch by app.companyServerWatch.collectAsState()
    val signIn = app.companySignIn.collectAsState().value?.takeIf { it.instanceKey == place.server.key }
    val condition = ui.activeServerCondition(watch, account, renewal)
        .takeUnless { it == ServerCondition.Ready || it == ServerCondition.Connecting } ?: ServerCondition.SignInExpired
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(Palette.colors.app)
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .heightIn(min = maxHeight)
                .padding(top = 48.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            ServerActionPage(
                app = app,
                server = place.server,
                page = signIn?.let { signInPage(it, place.server, ui.instancePolicy, isInUse = true) }
                    ?: serverPage(condition, place.server, ui.instancePolicy),
                onNavigate = { leaveFor(app, it) },
                below = { if (signIn != null) BrowserHelp(place.server, signIn) },
            )
        }
        YuyuGlassIconButton(
            icon = YuyuIcon.Back,
            contentDescription = YuyuStrings.t("Back"),
            onClick = app.teams::leave,
            modifier = Modifier.padding(start = 6.dp, top = 6.dp),
            hazeState = null,
        )
    }
}

/** The user is signed in, and has to do that once more to show that it is them. */
@Composable
internal fun SignInOncePage(place: ErrandPlace, onSignIn: () -> Unit) {
    val app = place.app
    StepPage(
        reach = Reach.Cut,
        marks = YuyuIcon.Phone to YuyuIcon.ServerStack,
        title = YuyuInstanceStrings.t("Sign in again"),
        lead = YuyuTeamStrings.t("To keep things safe, sign in to this server again, then try once more."),
        primary = StepAction(ServerAction.SignIn.label) {
            onSignIn()
            if (place.server.isOfficial) {
                leaveFor(app, AppRoute.You)
            } else {
                app.startCompanySignIn(place.activity, place.server.key)
            }
        },
        secondary = notNow(app),
    )
}

private fun leaveFor(app: AppModel, route: AppRoute) {
    app.teams.leave()
    app.navigateTo(route)
}

/** The way out that changes nothing. */
internal fun notNow(app: AppModel) = StepAction(YuyuTeamStrings.t("Not now"), settles = false, run = app.teams::leave)

/** What is said, in English, about something that cannot be done for a reason that has no page of its own. */
internal fun TeamTrouble.said(hosted: Boolean): Pair<String, String> = when (this) {
    TeamTrouble.RESTORING -> (if (hosted) YuyuTeamStrings.hostedRestoring else "Your company is restoring the server") to
        "You can read, but not change anything for now. It picks up on its own."
    TeamTrouble.STOPPED -> "Team actions are paused for safety" to
        "The team record didn’t pass this phone’s safety check. You can still read what’s saved."
    TeamTrouble.TOO_OFTEN -> "That was too quick" to "Try again in a bit."
    TeamTrouble.STORAGE -> "This phone can’t store team keys right now" to
        "Restart it and try again. If that doesn’t help, use a computer for now."
    else -> "This can’t be done right now" to
        if (hosted) YuyuTeamStrings.hostedRetry else "Try again in a bit, and ask your company’s IT if it keeps happening."
}

/** What was asked for cannot be done, for a reason that has no page of its own. */
@Composable
internal fun TroublePage(place: ErrandPlace, trouble: TeamTrouble, retry: (() -> Unit)?) {
    val t = YuyuTeamStrings::t
    val (title, text) = trouble.said(place.server.isOfficial)
    StepPage(
        reach = Reach.Cut,
        title = t(title),
        lead = t(text),
        marks = YuyuIcon.Phone to YuyuIcon.Users,
        primary = retry?.let { StepAction(t("Try again"), run = it) },
        secondary = notNow(place.app),
        note = { StepNotes(place.offlineNote()) },
    )
}

/** What to know before one of the buttons is pressed, the first of [lines] on top, and below them how long there is. */
@Composable
internal fun StepNotes(vararg lines: String?, timeLeft: String? = null) {
    val said = lines.filterNotNull()
    SaysChanges(said.joinToString(" "))
    val shown = said + listOfNotNull(timeLeft)
    if (shown.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(4.dp)) { shown.forEach { StepNote(it) } }
}

/** What is being waited for, with dots that move. */
@Composable
internal fun WaitingLine(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ReachDots(busy = true)
        Text(
            text = text,
            style = YuyuType.facts.tabular.copy(fontSize = 14.sp, lineHeight = 20.sp),
            color = Palette.colors.ink2,
            textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f, fill = false),
        )
    }
}

/** Has a screen reader say when there are three minutes left until [untilMs], and one. */
@Composable
internal fun SaysTimeLeft(untilMs: Long, nowMs: Long) {
    SaysChanges(
        when (minutesLeft(untilMs, nowMs)) {
            1L -> minutesText(1)
            in 2..CALLED_FIRST -> minutesText(CALLED_FIRST)
            else -> null
        },
    )
}

/** Looks after this phone's request in [team] every [pauseMs] while it is on the screen, and at once when it comes back. */
@Composable
internal fun LookAfterRequest(app: AppModel, team: String, pauseMs: Long) {
    WhileShown(app, team, pauseMs) {
        while (true) {
            app.teams.lookAtRequest(team)
            delay(pauseMs)
        }
    }
}

/** Looks after who waits to be let in to [team] in the same way. */
@Composable
internal fun LookAfterWaiting(app: AppModel, team: String, pauseMs: Long = WAITING_PAUSE_MS) {
    WhileShown(app, team, pauseMs) {
        while (true) {
            app.teams.lookAtWaiting(team)
            delay(pauseMs)
        }
    }
}

/** Resume the page's checks whenever it is visible and online again. */
@Composable
internal fun WhileShown(app: AppModel, vararg keys: Any?, block: suspend () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, app, *keys) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { app.teams.reads.repeatWhileActive(block) }
    }
}

/** The minutes until [untilMs], the last one counted in full. */
internal fun minutesLeft(untilMs: Long, nowMs: Long): Long = ((untilMs - nowMs + 59_999) / 60_000).coerceAtLeast(0)

private fun minutesText(minutes: Long) = YuyuTeamStrings.count(minutes.toInt(), "%@ minute left", "%@ minutes left")

/** "47 hours left", or null when the time is over. */
internal fun timeLeft(untilMs: Long, nowMs: Long): String? {
    val minutes = minutesLeft(untilMs, nowMs)
    val hours = (minutes / 60).toInt()
    return when {
        minutes == 0L -> null
        hours > 0 -> YuyuTeamStrings.count(hours, "%@ hour left", "%@ hours left")
        else -> minutesText(minutes)
    }
}

/** How often to look while this phone waits for somebody to come to it. */
internal const val WAITING_PAUSE_MS = 5_000L

/** The same while both sides are at it. */
internal const val COMPARING_PAUSE_MS = 2_000L

private const val CALLED_FIRST = 3L
