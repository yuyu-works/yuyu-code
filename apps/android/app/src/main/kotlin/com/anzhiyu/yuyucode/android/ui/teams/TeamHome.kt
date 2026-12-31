package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.ThemeBackgroundLayer
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarScrollReporter
import com.anzhiyu.yuyucode.android.ui.common.PullToRefresh
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.quantizedPingPongPhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberLazyListScrolledState
import com.anzhiyu.yuyucode.android.ui.home.greetingForNow
import com.anzhiyu.yuyucode.android.ui.instances.CompanyServerCard
import com.anzhiyu.yuyucode.android.ui.instances.CompanyServerHome
import com.anzhiyu.yuyucode.android.ui.instances.ServerAction
import com.anzhiyu.yuyucode.android.ui.settings.SettingsItemRow
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.model.YuyuThemeBackgroundRegion
import com.anzhiyu.yuyucode.kit.teams.TeamEnding
import com.anzhiyu.yuyucode.kit.teams.TeamProjectView
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import com.anzhiyu.yuyucode.kit.teams.TeamStop
import com.anzhiyu.yuyucode.kit.teams.TeamView
import kotlinx.coroutines.delay
import java.time.Instant

/**
 * The home while a team is open: whether something waits for the user, the projects, and the way to
 * the pages about the team. All of it is what this phone keeps, so it is there without the server.
 */
@Composable
internal fun TeamHome(
    app: AppModel,
    place: HomePlace,
    onNavigate: (AppRoute) -> Unit,
    isTransparent: Boolean = false,
) {
    val account by app.account.status.collectAsState()
    val signIn by app.companySignIn.collectAsState()
    val passed by app.teams.passed.collectAsState()
    val name = (account as? AccountStatus.SignedIn)?.account?.profile?.name
    val team = place as? HomePlace.Team
    val line = team?.let { app.activeTeamLine(it.teams) } ?: TeamLine.OPEN
    val now = rememberNow()

    TeamHomeFrame(app = app, isTransparent = isTransparent) { pageHeight ->
        if (team == null) {
            item(key = "team_greeting") { TeamGreeting(name = name, sentence = null) }
            item(key = "team_skeleton") { TeamSkeleton(serverName = null) }
            return@TeamHomeFrame
        }
        val view = team.view
        val stop = view.stop
        val isServerFirst = signIn?.instanceKey == team.server.key || line == TeamLine.BLOCKED ||
            (line != TeamLine.OPEN && view.standing == TeamStanding.UNKNOWN && !team.server.isOfficial)
        when {
            view.ending != null -> item(key = "team_over") { TeamOver(app, view, pageHeight) }
            isServerFirst -> item(key = "team_server") { CompanyServerHome(app = app, onNavigate = onNavigate) }
            stop != null && stop.isAnotherRecord && stop.keyIn(view) !in passed ->
                item(key = "team_other_record") { AnotherRecord(app, view, stop, pageHeight) }
            else -> {
                item(key = "team_greeting") { TeamGreeting(name = name, sentence = team.sentence(line)) }
                if (line == TeamLine.SIGN_IN) {
                    item(key = "team_sign_in") { SignInAgain(app, isOfficial = team.server.isOfficial, onNavigate) }
                }
                teamContent(app, team, line, now, onNavigate)
            }
        }
    }
}

/** The list every form of the home is in: it goes under the top bar, and can be pulled to read anew. */
@Composable
private fun TeamHomeFrame(app: AppModel, isTransparent: Boolean, content: LazyListScope.(pageHeight: Dp) -> Unit) {
    val listState = rememberLazyListState()
    val reportScrolled = LocalTopBarScrollReporter.current
    val isScrolled by rememberLazyListScrolledState(listState)
    LaunchedEffect(isScrolled, reportScrolled) { reportScrolled?.invoke(isScrolled) }
    val requestBarHeightDp by app.requests.state.collectSliceAsState { it.barHeightDp }
    val top = LocalTopBarOverlayPadding.current + 6.dp
    val bottom = rememberClosedBottomSafeClearanceDp(minBottomWhenNoNavBar = 10.dp) + requestBarHeightDp.dp + 24.dp
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .then(if (isTransparent) Modifier else Modifier.background(Palette.colors.app)),
    ) {
        if (!isTransparent) ThemeBackgroundLayer(region = YuyuThemeBackgroundRegion.WINDOW)
        val pageHeight = (maxHeight - top - bottom).coerceAtLeast(0.dp)
        PullToRefresh(topPadding = top, onRefresh = app::readTeams) {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(top = top, bottom = bottom),
            ) { content(pageHeight) }
        }
    }
}

private fun LazyListScope.teamContent(
    app: AppModel,
    team: HomePlace.Team,
    line: TeamLine,
    now: Long,
    onNavigate: (AppRoute) -> Unit,
) {
    val view = team.view
    val stop = view.stop
    if (view.updateRequired) {
        item(key = "team_update") { TeamUpdateBanner(app, BANNER_PADDING) }
    }
    items(view.notices.filterNot { it.isRead }, key = { "team_notice_${it.id}" }) { notice ->
        HomeBanner(icon = notice.icon, title = notice.title(team.server.isOfficial), text = notice.text(team.server.isOfficial), modifier = Modifier.animateItem()) {
            YuyuButton(
                text = YuyuTeamStrings.t("Got it"),
                onClick = { app.teams.markRead(view.id, notice.id) },
                modifier = Modifier.fillMaxWidth(),
                style = YuyuButtonStyle.Subtle,
            )
        }
    }
    if (stop != null) {
        item(key = "team_stop") { StopCard(app, view, stop, Modifier.animateItem().then(BANNER_PADDING)) }
    } else if (view.isRestoring) {
        item(key = "team_restoring") {
            HomeBanner(
                icon = YuyuIcon.ServerStack,
                title = YuyuTeamStrings.t(if (team.server.isOfficial) YuyuTeamStrings.hostedRestoring else "Your company is restoring the server"),
                text = YuyuTeamStrings.t("You can read, but not change anything for now. It picks up on its own."),
                modifier = Modifier.animateItem(),
            )
        }
    }
    when (view.standing) {
        TeamStanding.UNKNOWN -> if (line == TeamLine.OPEN && stop == null && !view.updateRequired) {
            item(key = "team_skeleton") { TeamSkeleton(serverName = team.server.nameForTeams) }
        }
        TeamStanding.NOT_APPROVED -> {
            if (stop == null && !view.isRestoring && !view.updateRequired) {
                item(key = "team_enter") {
                    EnterCard(app, view, now, Modifier.animateItem(fadeOutSpec = tween(CARD_OUT_MS)).then(BANNER_PADDING))
                }
            }
            hiddenProjects(view)
        }
        TeamStanding.APPROVED -> {
            waitingDevices(app, view, now)
            projects(view, team.server.isOfficial, onNavigate)
            remarks(view, now)
            item(key = "team_pages") { TeamPages(view, onNavigate) }
        }
    }
}

@Composable
private fun TeamGreeting(name: String?, sentence: String?) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = greetingForNow(name),
            style = YuyuType.hello,
            color = colors.ink,
            modifier = Modifier.semantics { heading() },
        )
        if (sentence != null) {
            Text(
                text = sentence,
                style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp),
                color = colors.ink2,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
}

/** The one sentence under the greeting. Null while there is nothing certain to say. */
private fun HomePlace.Team.sentence(line: TeamLine): String? {
    val saved = view.savedAtMs
    return when {
        line == TeamLine.SIGN_IN -> null
        view.updateRequired -> YuyuTeamStrings.t("Read-only for now")
        line == TeamLine.OFFLINE -> when {
            saved == null -> YuyuTeamStrings.tf("Can’t reach %@. It keeps trying on its own.", server.nameInText)
            isToday(saved) ->
                YuyuTeamStrings.tf("Can’t reach %@. This is what was saved at %@.", server.nameInText, clockText(saved))
            else -> YuyuTeamStrings.tf("Can’t reach %@. This is what was saved on %@.", server.nameInText, dayText(saved))
        }
        view.stop != null || view.isRestoring -> YuyuTeamStrings.t("Read-only for now")
        view.standing == TeamStanding.NOT_APPROVED -> YuyuTeamStrings.t("This phone isn’t approved yet")
        view.standing == TeamStanding.UNKNOWN -> null
        view.waiting.isNotEmpty() -> YuyuTeamStrings.count(
            view.waiting.size,
            "%@ device is waiting for your approval",
            "%@ devices are waiting for your approval",
        )
        else -> YuyuTeamStrings.t("Nothing needs you here")
    }
}

@Composable
private fun SignInAgain(app: AppModel, isOfficial: Boolean, onNavigate: (AppRoute) -> Unit) {
    if (!isOfficial) {
        Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
            CompanyServerCard(app = app, onNavigate = onNavigate)
        }
        return
    }
    HomeBanner(icon = YuyuIcon.User, title = YuyuStrings.t("Sign in to Kettu"), text = null) {
        YuyuButton(
            text = ServerAction.SignIn.label,
            onClick = { onNavigate(AppRoute.You) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun HomeBanner(
    icon: YuyuIcon,
    title: String,
    text: String?,
    modifier: Modifier = Modifier,
    buttons: (@Composable () -> Unit)? = null,
) = TeamBanner(icon, title, text, modifier.then(BANNER_PADDING), buttons = buttons)

/** Says that a team, or one project of it, can only be read for now, and checks all of the team again. */
@Composable
internal fun StopCard(app: AppModel, view: TeamView, stop: TeamStop, modifier: Modifier = Modifier) {
    val checking by app.teams.checking.collectAsState()
    val isChecking = view.id in checking
    val isWhole = stop.project == null
    TeamBanner(
        icon = YuyuIcon.Alert,
        title = YuyuTeamStrings.t(
            when {
                stop.isConfirmed -> "It still doesn’t match"
                isWhole -> "Team actions are paused for safety"
                else -> "This project is paused for safety"
            },
        ),
        text = YuyuTeamStrings.t(
            when {
                stop.isConfirmed -> if (app.state.value.activeInstance.isOfficial) YuyuTeamStrings.hostedPaused else "Don’t approve devices on this phone for now. Send the details to your company’s IT."
                isWhole -> "The team record didn’t pass this phone’s safety check. You can still read what’s saved."
                else -> "The project record didn’t pass this phone’s safety check. You can still read what’s saved."
            },
        ),
        modifier = modifier,
        isAlarming = true,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (stop.isConfirmed) {
                YuyuButton(
                    text = YuyuTeamStrings.t("Copy details"),
                    onClick = detailsCopier(app, view, stop),
                    modifier = Modifier.fillMaxWidth(),
                    style = YuyuButtonStyle.Subtle,
                    icon = YuyuIcon.Copy,
                )
            }
            YuyuButton(
                text = YuyuTeamStrings.t(
                    when {
                        isChecking -> "Checking again…"
                        stop.isConfirmed -> "Try again"
                        else -> "Resync now"
                    },
                ),
                onClick = { app.teams.checkAgain(view.id) },
                modifier = Modifier.fillMaxWidth(),
                style = YuyuButtonStyle.Subtle,
                icon = YuyuIcon.Refresh,
                enabled = !view.updateRequired,
                loading = isChecking,
            )
        }
    }
}

/** What to see first when the server gives another record than the one this phone has checked before. */
@Composable
private fun AnotherRecord(app: AppModel, view: TeamView, stop: TeamStop, pageHeight: Dp) {
    TeamPage(
        icon = YuyuIcon.Alert,
        title = YuyuTeamStrings.t("The team record doesn’t match, so we stopped"),
        text = YuyuTeamStrings.t(
            if (app.state.value.activeInstance.isOfficial) YuyuTeamStrings.hostedStopped else "The server’s record differs from what this phone checked before. It may have been restored from a backup, or someone may have changed it. Contact your company’s IT.",
        ),
        buttons = listOf(
            TeamPageButton(
                text = YuyuTeamStrings.t("Copy details"),
                style = YuyuButtonStyle.Primary,
                onClick = detailsCopier(app, view, stop),
            ),
            TeamPageButton(YuyuTeamStrings.t("View saved content")) { app.teams.pass(stop.keyIn(view)) },
        ),
        minHeight = pageHeight,
        isAlarming = true,
    )
}

/** Copies what helps whoever looks into it: when, which team and why. Nothing of its content is in there. */
@Composable
internal fun detailsCopier(app: AppModel, view: TeamView, stop: TeamStop): () -> Unit {
    val clipboard = LocalClipboardManager.current
    return {
        clipboard.setText(AnnotatedString("time: ${Instant.ofEpochMilli(stop.atMs)}\nteam: ${view.id}\nreason: ${stop.reason}"))
        app.showToast(YuyuStrings.t("Copied"))
    }
}

private fun TeamStop.keyIn(view: TeamView): String = "${view.id}/$atMs"

@Composable
private fun TeamOver(app: AppModel, view: TeamView, pageHeight: Dp) {
    val t = YuyuTeamStrings::t
    val back = TeamPageButton(t("Back to my computer"), YuyuButtonStyle.Primary, onClick = app::backToMyComputers)
    TeamPage(
        icon = YuyuIcon.Lock,
        title = when (view.ending) {
            TeamEnding.REVOKED -> t("This phone was revoked")
            TeamEnding.SUSPENDED -> YuyuTeamStrings.tf("Your access to %@ is suspended", view.title)
            TeamEnding.INVITE_OVER -> t("This invite is no longer valid")
            else -> YuyuTeamStrings.tf("You were removed from %@", view.title)
        },
        text = t(
            when (view.ending) {
                TeamEnding.REVOKED -> "Its team keys were cleared. To use it again, approve it once more."
                TeamEnding.SUSPENDED ->
                    "This phone’s team keys were cleared. Ask the owner or an admin. Once you’re back, approve this phone again."
                TeamEnding.INVITE_OVER -> "It expired or was withdrawn. Ask whoever invited you for a new one."
                else ->
                    "This phone’s team keys and saved content were cleared. Your own computers, sessions and skills weren’t touched."
            },
        ),
        buttons = when (view.ending) {
            TeamEnding.REVOKED -> listOf(
                TeamPageButton(t("Approve this phone again"), YuyuButtonStyle.Primary) { app.teams.enter(view.id) },
                TeamPageButton(back.text, onClick = back.onClick),
            )
            TeamEnding.REMOVED -> listOf(back, TeamPageButton(t("Remove from list")) { app.teams.forget(view.id) })
            // There is nothing to come back to.
            TeamEnding.INVITE_OVER -> listOf(
                TeamPageButton(back.text, back.style) {
                    app.teams.forget(view.id)
                    app.backToMyComputers()
                },
            )
            else -> listOf(back)
        },
        minHeight = pageHeight,
    )
}

private fun LazyListScope.waitingDevices(app: AppModel, view: TeamView, now: Long) {
    if (view.waiting.isEmpty()) return
    item(key = "team_waiting") {
        TeamGroupTitle(YuyuTeamStrings.t("Needs your approval"), count = view.waiting.size, waits = true)
    }
    items(view.waiting, key = { "team_waiting_${it.request}" }) { device ->
        TeamRow(
            title = device.title,
            detail = device.detail(now),
            modifier = Modifier
                .animateItem()
                .clickable(enabled = view.canSign, onClickLabel = device.action, role = Role.Button) {
                    app.teams.beginWith(view.id, device)
                },
            trailing = { RowPill(device.action, isEnabled = view.canSign) },
        ) { WaitingDeviceMark(device) }
    }
}

private fun LazyListScope.projects(view: TeamView, hosted: Boolean, onNavigate: (AppRoute) -> Unit) {
    // Those that only wait for their key are one row. What else is wrong with one is said of it alone.
    val (own, waiting) = view.projects.partition { it.name != null || it.stop != null }
    // A project that is known to be there and was not read yet does not count as none.
    val unread = view.projectCount - view.projects.size
    item(key = "team_projects") {
        val count = maxOf(view.projects.size, view.projectCount).takeIf { view.projects.isNotEmpty() }
        TeamGroupTitle(YuyuTeamStrings.t("Projects"), count = count)
    }
    if (view.projects.isEmpty() && unread == 0) item(key = "team_projects_none") { NoProjects() }
    items(own, key = { "team_project_${it.id}" }) { project ->
        TeamRow(
            title = project.title,
            detail = project.detail(hosted),
            modifier = Modifier
                .animateItem(fadeInSpec = tween(NAMES_IN_MS))
                .clickable { onNavigate(AppRoute.TeamProject(view.id, project.id)) },
            trailing = { ForwardMark() },
        ) { TeamTile(YuyuIcon.Folder, tint = Palette.colors.folder) }
    }
    for ((access, hidden) in waiting.groupBy { it.access }) {
        item(key = "team_nameless_$access") {
            TeamRow(
                title = YuyuTeamStrings.t(access.trouble ?: "Waiting for its key"),
                detail = YuyuTeamStrings.count(hidden.size, "%@ project", "%@ projects"),
                modifier = Modifier.clickable { onNavigate(AppRoute.TeamProject(view.id, hidden.first().id)) },
                trailing = { ForwardMark() },
            ) { TeamTile(YuyuIcon.Key) }
        }
    }
    if (unread > 0 && !view.updateRequired) item(key = "team_projects_unread") { GreyRows(minOf(unread, GREY_ROWS)) }
}

private fun TeamProjectView.detail(hosted: Boolean): String {
    if (stop != null) return YuyuTeamStrings.t("Paused for safety")
    access.trouble?.let { return YuyuTeamStrings.t(it) }
    val people = YuyuTeamStrings.count(members.size, "%@ person", "%@ people")
    val lead = leads.firstOrNull()
    return when {
        isLedByMe -> YuyuTeamStrings.tf("You’re the lead · %@", people)
        lead != null -> YuyuTeamStrings.tf("Led by %@ · %@", personName(lead.name, hosted), people)
        else -> people
    }
}

@Composable
private fun NoProjects() {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(text = YuyuTeamStrings.t("No projects yet"), style = YuyuType.rowTitle, color = colors.ink)
        Text(
            text = YuyuTeamStrings.t("Projects show up here once a lead adds you."),
            style = YuyuType.facts,
            color = colors.ink3,
        )
    }
}

/** The projects while this phone may not know more than how many there are. */
private fun LazyListScope.hiddenProjects(view: TeamView) {
    item(key = "team_projects") {
        Column {
            TeamGroupTitle(YuyuTeamStrings.t("Projects"))
            if (view.projectCount == 0) {
                NoProjects()
            } else {
                Text(
                    text = YuyuTeamStrings.count(
                        view.projectCount,
                        "%@ project. Its name shows after approval.",
                        "%@ projects. Names show after approval.",
                    ),
                    style = YuyuType.facts,
                    color = Palette.colors.ink3,
                    modifier = Modifier.padding(horizontal = 20.dp),
                )
                if (!view.updateRequired) GreyRows(minOf(view.projectCount, GREY_ROWS))
            }
        }
    }
}

private fun LazyListScope.remarks(view: TeamView, now: Long) {
    view.rekeying(now)?.let { rekeying ->
        item(key = "team_rekeying") {
            TeamRemark(
                icon = YuyuIcon.Key,
                title = rekeying.title,
                text = rekeying.text,
                modifier = Modifier.animateItem(),
            )
        }
    }
    if (view.isFilling) {
        item(key = "team_filling") {
            TeamRemark(
                icon = YuyuIcon.Clock,
                title = YuyuTeamStrings.t("Older content is still filling in"),
                text = YuyuTeamStrings.t("It continues while your computer or a teammate’s device is online."),
            )
        }
    }
    if (view.rejected > 0) {
        item(key = "team_rejected") {
            TeamRemark(
                icon = YuyuIcon.AlertCircle,
                title = YuyuTeamStrings.count(
                    view.rejected,
                    "%@ item couldn’t be verified",
                    "%@ items couldn’t be verified",
                ),
                text = YuyuTeamStrings.t(
                    if (view.rejected == 1) {
                        "We didn’t open it. Everything else is fine."
                    } else {
                        "We didn’t open them. Everything else is fine."
                    },
                ),
            )
        }
    }
}

@Composable
private fun TeamPages(view: TeamView, onNavigate: (AppRoute) -> Unit) {
    val trouble = view.access.trouble
    val knowsResources = view.areResourcesRead || view.resources.isNotEmpty()
    Column {
        TeamGroupTitle(YuyuTeamStrings.t("Team"))
        YuyuCard(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            borderColor = Palette.colors.lineSubtle,
            padding = PaddingValues(0.dp),
        ) {
            SettingsItemRow(
                title = YuyuTeamStrings.t("Members & approvals"),
                icon = YuyuIcon.Users,
                value = YuyuTeamStrings.count(view.members.size, "%@ person", "%@ people"),
                showChevron = true,
                wraps = true,
                onClick = { onNavigate(AppRoute.TeamMembers(view.id)) },
            )
            SettingsRowDivider()
            SettingsItemRow(
                title = YuyuTeamStrings.t("Team resources"),
                subtitle = trouble?.let(YuyuTeamStrings::t),
                icon = YuyuIcon.Book,
                value = YuyuTeamStrings.count(view.resources.size, "%@ item", "%@ items")
                    .takeIf { trouble == null && knowsResources },
                showChevron = true,
                wraps = true,
                onClick = { onNavigate(AppRoute.TeamResources(view.id)) },
            )
            SettingsRowDivider()
            SettingsItemRow(
                title = YuyuTeamStrings.t("Devices & security"),
                subtitle = YuyuTeamStrings.t("This phone is approved"),
                icon = YuyuIcon.ShieldCheck,
                showChevron = true,
                wraps = true,
                onClick = { onNavigate(AppRoute.TeamDevices(view.id)) },
            )
        }
    }
}

@Composable
private fun ForwardMark() {
    YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = Palette.colors.faint)
}

/** Stands in until something is known about the team. */
@Composable
private fun TeamSkeleton(serverName: String?) {
    var isSlow by remember(serverName) { mutableStateOf(false) }
    LaunchedEffect(serverName) {
        delay(SLOW_AFTER_MS)
        isSlow = true
    }
    val timeMs = remember30FpsTimeMsState(active = true)
    Column(
        modifier = Modifier.graphicsLayer {
            alpha = 0.45f + 0.45f * quantizedPingPongPhase(elapsedMs = timeMs.value, halfPeriodMs = 900L)
        },
    ) { GreyRows(GREY_ROWS) }
    if (isSlow && serverName != null) {
        Text(
            text = YuyuInstanceStrings.tf("Still connecting to %@…", serverName),
            style = YuyuType.facts,
            color = Palette.colors.ink3,
            modifier = Modifier
                .padding(horizontal = 20.dp, vertical = 8.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

@Composable
private fun GreyRows(count: Int) {
    Column {
        repeat(count) { index ->
            GreyRow(index, PaddingValues(horizontal = 20.dp, vertical = 12.dp)) {
                TeamTile(YuyuIcon.Folder, tint = Palette.colors.faint)
            }
        }
    }
}

/** What is around a card on the home. */
private val BANNER_PADDING = Modifier.padding(horizontal = 16.dp, vertical = 6.dp)
private const val GREY_ROWS = 3
private const val CARD_OUT_MS = 240
private const val NAMES_IN_MS = 200
private const val SLOW_AFTER_MS = 10_000L
