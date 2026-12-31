package com.anzhiyu.yuyucode.android.ui.main

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.instances.ServerCondition
import com.anzhiyu.yuyucode.android.ui.instances.conditionOf
import com.anzhiyu.yuyucode.android.ui.instances.rowStatus
import com.anzhiyu.yuyucode.android.ui.teams.HomePlace
import com.anzhiyu.yuyucode.android.ui.teams.TeamDot
import com.anzhiyu.yuyucode.android.ui.teams.TeamLine
import com.anzhiyu.yuyucode.android.ui.teams.beforeTeams
import com.anzhiyu.yuyucode.android.ui.teams.homePlace
import com.anzhiyu.yuyucode.android.ui.teams.nameForTeams
import com.anzhiyu.yuyucode.android.ui.teams.teamLine
import com.anzhiyu.yuyucode.android.ui.teams.teamsOn
import com.anzhiyu.yuyucode.android.ui.teams.title
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.TeamEnding
import com.anzhiyu.yuyucode.kit.teams.TeamReach
import com.anzhiyu.yuyucode.kit.teams.TeamRowState
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.rowState

/** The open team in the capsule. A long name takes the room of the server's first. */
@Composable
internal fun RowScope.TeamCapsuleContent(team: HomePlace.Team) {
    val colors = Palette.colors
    YuyuIconView(icon = YuyuIcon.Users, size = 16.dp, tint = colors.ink)
    Row(
        modifier = Modifier.weight(1f, fill = false),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Text(
            text = team.view.title,
            style = YuyuType.buttonSmall.copy(fontSize = 14.5.sp),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = team.server.nameForTeams,
            style = YuyuType.facts.copy(fontSize = 12.5.sp),
            color = colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
    }
}

/** What stands in the list for a server: each team there, or the server itself while there is none. */
private class PickerServer(
    val server: ServerInstance,
    val condition: ServerCondition,
    val teams: List<TeamView>,
    val line: TeamLine,
)

/** The way back to the user's own computers from a company server, and the teams on all saved servers. */
@Composable
internal fun PickerTeams(
    app: AppModel,
    hasComputers: Boolean,
    onDismiss: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val ui by app.state.collectAsState()
    val account by app.account.status.collectAsState()
    val renewal by app.account.renewal.collectAsState()
    val watch by app.companyServerWatch.collectAsState()
    val inUse = ui.activeInstance
    val openTeam = app.homePlace() as? HomePlace.Team
    val mayUseOwn = ui.instancePolicy.allowPersonalOfficialInstance
    val servers = ui.instances.filter { YuyuBrand.TEAM_INSTANCES || it.isOfficial }.sortedByDescending { it.isOfficial }
        .filter { !it.isOfficial || mayUseOwn || it.key == inUse.key }
        .map { server ->
            key(server.key) {
                val teams = app.teamsOn(server)
                LaunchedEffect(Unit) { app.instanceManager.teamsOf(server)?.load() }
                val condition = ui.conditionOf(server, app.instanceManager, watch, account, renewal)
                val isInUse = server.key == inUse.key
                val line = teamLine(condition, if (isInUse && teams != null) teams.reach else TeamReach.UNKNOWN)
                PickerServer(
                    server = server,
                    condition = if (isInUse) condition.beforeTeams(teams) else condition,
                    teams = teams?.teams.orEmpty(),
                    // Only the sign-in to a company server is given up when another server is taken into use.
                    line = if (!isInUse && server.isOfficial && line == TeamLine.SIGN_IN) TeamLine.OPEN else line,
                )
            }
        }
    if (!inUse.isOfficial && mayUseOwn) {
        OwnComputers(app, isBesideOthers = hasComputers, onDismiss)
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        PickerGroupTitle(YuyuInstanceStrings.t("Teams"))
        PickerCard {
            for (entry in servers) {
                key(entry.server.key) {
                    if (entry.teams.isEmpty() && !entry.server.isOfficial) {
                        ServerRow(entry, isOpen = entry.server.key == inUse.key) {
                            // One in trouble is switched to as well: its home says what is wrong.
                            if (app.switchInstance(entry.server.key)) onDismiss() else onNavigate(AppRoute.Servers)
                        }
                        PickerDivider()
                    }
                    for (team in entry.teams) {
                        TeamRow(
                            entry = entry,
                            team = team,
                            isOpen = entry.server.key == inUse.key && openTeam?.view?.id == team.id,
                        ) {
                            if (app.openTeam(entry.server.key, team.id)) onDismiss() else onNavigate(AppRoute.Servers)
                        }
                        PickerDivider()
                    }
                }
            }
            PickerActionRow(
                icon = YuyuIcon.Link,
                iconTint = Palette.colors.primaryInk,
                title = YuyuTeamStrings.t("Join with invite link…"),
                titleColor = Palette.colors.primaryInk,
                showChevron = false,
                onClick = { onNavigate(AppRoute.JoinTeam) },
            )
            if (YuyuBrand.TEAM_INSTANCES) {
                PickerDivider()
                PickerActionRow(
                    icon = YuyuIcon.Plus,
                    iconTint = Palette.colors.primaryInk,
                    title = YuyuInstanceStrings.t("Add company server…"),
                    titleColor = Palette.colors.primaryInk,
                    showChevron = false,
                    onClick = { onNavigate(AppRoute.AddServer()) },
                )
                if (ui.instances.any { !it.isOfficial } || !inUse.isOfficial) {
                    PickerDivider()
                    PickerActionRow(
                        icon = YuyuIcon.ServerStack,
                        iconTint = Palette.colors.iconInk,
                        title = YuyuInstanceStrings.t("Manage servers…"),
                        titleColor = Palette.colors.ink,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.Servers) },
                    )
                }
            }
        }
    }
}

/** The user's own computers while a company server is in use. Only their names are known then. */
@Composable
private fun OwnComputers(app: AppModel, isBesideOthers: Boolean, onDismiss: () -> Unit) {
    val names = remember { app.instanceManager.peekPersonalComputerNames() }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        PickerGroupTitle(
            if (isBesideOthers) YuyuInstanceStrings.t("My computers") else YuyuTeamStrings.t("Computers"),
        )
        PickerCard {
            names.ifEmpty { listOf(YuyuInstanceStrings.t("Official service")) }.forEachIndexed { index, name ->
                if (index > 0) PickerDivider()
                PickerChoiceRow(
                    selected = false,
                    needs = 0,
                    onClick = {
                        app.backToMyComputers()
                        onDismiss()
                    },
                    leadingIcon = {
                        YuyuIconView(
                            icon = if (names.isEmpty()) YuyuIcon.Globe else YuyuIcon.Computer,
                            size = 18.dp,
                            tint = Palette.colors.ink,
                        )
                    },
                ) { RowTexts(title = name, detail = YuyuInstanceStrings.t("Switch back to use it")) }
            }
        }
    }
}

@Composable
private fun ServerRow(entry: PickerServer, isOpen: Boolean, onClick: () -> Unit) {
    val colors = Palette.colors
    val (status, isTrouble) = entry.condition.rowStatus(entry.server)
    PickerChoiceRow(
        selected = isOpen,
        needs = 0,
        onClick = onClick,
        leadingIcon = {
            YuyuIconView(
                icon = YuyuIcon.ServerStack,
                size = 18.dp,
                tint = if (isTrouble) colors.danger else colors.ink,
            )
        },
    ) { RowTexts(title = entry.server.name, detail = status, detailColor = if (isTrouble) colors.danger else colors.ink3) }
}

@Composable
private fun TeamRow(entry: PickerServer, team: TeamView, isOpen: Boolean, onClick: () -> Unit) {
    val colors = Palette.colors
    val state = when (entry.line) {
        TeamLine.OFFLINE -> TeamRowState.UNREACHABLE
        TeamLine.SIGN_IN -> TeamRowState.SIGN_IN
        TeamLine.OPEN, TeamLine.BLOCKED -> team.rowState(TeamReach.ANSWERED)
    }
    val status = if (entry.line == TeamLine.BLOCKED) entry.condition.rowStatus(entry.server).first else state.text(team)
    PickerChoiceRow(
        selected = isOpen,
        needs = 0,
        onClick = onClick,
        leadingIcon = { YuyuIconView(icon = YuyuIcon.Users, size = 18.dp, tint = colors.ink) },
    ) {
        RowTexts(
            title = team.title,
            detail = "${entry.server.nameForTeams} · $status",
            dot = when {
                entry.line == TeamLine.BLOCKED -> null
                state == TeamRowState.ENDED || state == TeamRowState.STOPPED -> colors.danger
                state == TeamRowState.NOT_APPROVED || state == TeamRowState.WAITING_FOR_ME -> colors.attDot
                else -> null
            },
        )
    }
}

private fun TeamRowState.text(team: TeamView): String = when (this) {
    TeamRowState.UNREACHABLE -> YuyuInstanceStrings.t("Can’t connect")
    TeamRowState.SIGN_IN -> YuyuInstanceStrings.t("Sign in again")
    TeamRowState.ENDED -> YuyuTeamStrings.t(
        when (team.ending) {
            TeamEnding.SUSPENDED -> "Suspended"
            TeamEnding.INVITE_OVER -> "This invite is no longer valid"
            else -> "Removed"
        },
    )
    TeamRowState.STOPPED -> YuyuTeamStrings.t("Paused for safety")
    TeamRowState.NOT_APPROVED ->
        YuyuTeamStrings.t(if (team.request == null) "Phone not approved yet" else "Waiting for approval")
    TeamRowState.WAITING_FOR_ME -> YuyuTeamStrings.tf("%@ waiting", team.waiting.size)
    TeamRowState.ORDINARY -> YuyuTeamStrings.count(team.projectCount, "%@ project", "%@ projects")
}

@Composable
private fun PickerCard(content: @Composable () -> Unit) {
    YuyuCard(
        modifier = Modifier.fillMaxWidth(),
        cornerRadius = PickerCardRadius,
        borderColor = Palette.colors.lineSubtle,
        padding = PaddingValues(0.dp),
    ) { content() }
}

@Composable
private fun PickerDivider() {
    HorizontalDivider(
        thickness = 0.5.dp,
        color = Palette.colors.lineSubtle,
        modifier = Modifier.padding(start = PickerDividerStartIndent),
    )
}

@Composable
private fun RowTexts(title: String, detail: String, detailColor: Color = Palette.colors.ink3, dot: Color? = null) {
    Text(
        text = title,
        style = YuyuType.rowTitle.copy(fontSize = 15.sp, lineHeight = 20.sp),
        color = Palette.colors.ink,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
    Row(horizontalArrangement = Arrangement.spacedBy(5.5.dp)) {
        if (dot != null) {
            // Beside the first line, also where the text goes on in another one.
            Box(
                modifier = Modifier.height(with(LocalDensity.current) { DETAIL_LINE.toDp() }),
                contentAlignment = Alignment.Center,
            ) { TeamDot(dot) }
        }
        Text(
            text = detail,
            style = YuyuType.facts.copy(fontSize = 12.5.sp, lineHeight = DETAIL_LINE),
            color = detailColor,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private val DETAIL_LINE = 17.sp
