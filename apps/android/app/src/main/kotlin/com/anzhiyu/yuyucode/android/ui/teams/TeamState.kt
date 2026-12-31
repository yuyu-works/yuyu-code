package com.anzhiyu.yuyucode.android.ui.teams

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppTeams
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.instances.ServerCondition
import com.anzhiyu.yuyucode.android.ui.instances.activeServerCondition
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.TeamProjectView
import com.anzhiyu.yuyucode.kit.teams.TeamReach
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.TeamsState
import com.anzhiyu.yuyucode.kit.teams.WaitingDevice

/** The teams on [server] as this phone knows them, or null where the app has none. */
@Composable
internal fun AppModel.teamsOn(server: ServerInstance): TeamsState? {
    val teams = instanceManager.teamsOf(server) ?: return null
    return key(teams) {
        val directory by teams.directory.collectAsState()
        val isKnown by teams.isKnown.collectAsState()
        // A state of its own for each account, as the one before would stay for another frame.
        key(directory) { directory?.state?.collectAsState()?.value ?: TeamsState(isLoaded = isKnown) }
    }
}

/** What the home is about on the server in use. */
internal sealed interface HomePlace {
    /** The computers there, or how the server itself is. */
    data object Computers : HomePlace

    /** Most likely a team, once what is kept of it has been read. */
    data object Loading : HomePlace

    data class Team(val server: ServerInstance, val view: TeamView, val teams: TeamsState) : HomePlace
}

@Composable
internal fun AppModel.homePlace(): HomePlace {
    val server by state.collectSliceAsState { it.activeInstance }
    val hasComputers by state.collectSliceAsState { it.hosts.isNotEmpty() }
    val known = teamsOn(server) ?: return HomePlace.Computers
    val open by teams.open.collectAsState()
    val chosen = open[server.key]
    val team = known.teams.firstOrNull { it.id == chosen }
    return when {
        team != null -> HomePlace.Team(server, team, known)
        server.isOfficial -> if (known.isLoaded || chosen.isNullOrEmpty()) HomePlace.Computers else HomePlace.Loading
        chosen == AppTeams.COMPUTERS && hasComputers -> HomePlace.Computers
        !known.isLoaded -> HomePlace.Loading
        else -> known.teams.firstOrNull { it.ending == null || chosen == null }
            ?.let { HomePlace.Team(server, it, known) }
            ?: HomePlace.Computers
    }
}

/** A [device] that this phone can let into a team now. */
internal data class DeviceToApprove(val team: TeamView, val device: WaitingDevice)

/** What waits for the user in the teams on the server in use. */
@Composable
internal fun AppModel.devicesToApprove(nowMs: Long): List<DeviceToApprove> {
    val server by state.collectSliceAsState { it.activeInstance }
    return teamsOn(server)?.teams.orEmpty()
        .flatMap { team -> team.devicesToApprove(nowMs).map { DeviceToApprove(team, it) } }
}

/** What stands between this phone and the server of a team. */
internal enum class TeamLine {
    /** Nothing that is known of. */
    OPEN,
    OFFLINE,
    SIGN_IN,

    /** Something about the server itself has to be settled first. */
    BLOCKED,
}

internal fun teamLine(condition: ServerCondition, reach: TeamReach): TeamLine = when (condition) {
    ServerCondition.Ready, ServerCondition.Connecting -> when (reach) {
        TeamReach.UNREACHABLE -> TeamLine.OFFLINE
        TeamReach.SIGN_IN -> TeamLine.SIGN_IN
        TeamReach.UNKNOWN, TeamReach.ANSWERED -> TeamLine.OPEN
    }
    ServerCondition.DeviceOffline,
    ServerCondition.Unreachable,
    ServerCondition.Unconfirmed,
    is ServerCondition.Failing,
    -> TeamLine.OFFLINE
    ServerCondition.SignedOut,
    ServerCondition.SignInExpired,
    ServerCondition.SignedOutForSafety,
    ServerCondition.SignedOutElsewhere,
    ServerCondition.SignedOutByAdmin,
    -> TeamLine.SIGN_IN
    else -> TeamLine.BLOCKED
}

/** The line to the server in use, for a page about one of its [teams]. */
@Composable
internal fun AppModel.activeTeamLine(teams: TeamsState): TeamLine {
    val ui by state.collectAsState()
    val status by account.status.collectAsState()
    val renewal by account.renewal.collectAsState()
    val watch by companyServerWatch.collectAsState()
    return teamLine(ui.activeServerCondition(watch, status, renewal), teams.reach)
}

/**
 * The same for a server that says all is well but has not said so about teams yet, as
 * [ServerCondition.Ready] stands for a server without any.
 */
internal fun ServerCondition.beforeTeams(teams: TeamsState?): ServerCondition = when {
    this != ServerCondition.Ready || teams == null -> this
    teams.reach == TeamReach.ANSWERED -> this
    teams.reach == TeamReach.UNREACHABLE -> ServerCondition.Failing()
    else -> ServerCondition.Connecting
}

/** What to say while a key has to change first. When that [isLong], it is for those who can do something about it. */
internal class Rekeying(val isLong: Boolean) {
    val title: String = YuyuTeamStrings.t(
        if (isLong) "The security update has been waiting for an hour" else "Waiting for a security update",
    )
    val text: String = YuyuTeamStrings.t(
        if (isLong) {
            "Open an approved computer and leave it on for a few minutes. It finishes on its own."
        } else {
            "You can read, but not change anything yet. It usually takes a few minutes."
        },
    )
}

/** What holds up changes to the team itself, or null when nothing does. */
internal fun TeamView.rekeying(nowMs: Long): Rekeying? = rekeyingSinceMs?.let { Rekeying(isOwnedByMe && isLong(it, nowMs)) }

/** What holds up changes to a [project] of the team. */
internal fun TeamView.rekeying(project: TeamProjectView, nowMs: Long): Rekeying? =
    project.rekeyingSinceMs?.let { Rekeying((isOwnedByMe || project.isLedByMe) && isLong(it, nowMs)) }

/** The same for the team with all of its projects, of which one that takes long goes first. */
internal fun TeamView.anyRekeying(nowMs: Long): Rekeying? =
    (projects.map { rekeying(it, nowMs) } + rekeying(nowMs)).filterNotNull().maxByOrNull { it.isLong }

private fun isLong(sinceMs: Long, nowMs: Long) = nowMs - sinceMs >= LONG_REKEYING_MS

internal val TeamView.title: String get() = name.ifBlank { YuyuTeamStrings.t("Unnamed team") }

internal val TeamProjectView.title: String get() = name ?: YuyuTeamStrings.t("Project")

/** What a server is called next to a team. */
internal val ServerInstance.nameForTeams: String
    get() = if (isOfficial) YuyuInstanceStrings.t("Official service") else name

/** The same inside of a sentence. */
internal val ServerInstance.nameInText: String
    get() = if (isOfficial) YuyuTeamStrings.t("the official service") else name

/** The name of somebody of the company, whose account is never shown in its place. */
internal fun personName(name: String?, hosted: Boolean): String = name ?: YuyuTeamStrings.t(if (hosted) YuyuTeamStrings.hostedAccount else "Company account")

private const val LONG_REKEYING_MS = 60 * 60 * 1000L
