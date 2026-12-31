package com.anzhiyu.yuyucode.android.ui.teams

import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.TeamErrand
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AccountAvatar
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsItemRow
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.TeamAccess
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceView
import com.anzhiyu.yuyucode.kit.teams.TeamMemberView
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamProjectView
import com.anzhiyu.yuyucode.kit.teams.TeamRepositoryView
import com.anzhiyu.yuyucode.kit.teams.TeamResourceKind
import com.anzhiyu.yuyucode.kit.teams.TeamResourceView
import com.anzhiyu.yuyucode.kit.teams.TeamRole
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import kotlinx.coroutines.delay
import com.anzhiyu.yuyucode.kit.teams.TeamWait

/** The page for [route], which is about a team on the server in use. */
@Composable
internal fun TeamRoute(
    app: AppModel,
    activity: AppCompatActivity,
    route: AppRoute,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val id = when (route) {
        is AppRoute.TeamProject -> route.team
        is AppRoute.TeamMembers -> route.team
        is AppRoute.TeamResources -> route.team
        is AppRoute.TeamResource -> route.team
        is AppRoute.TeamDevices -> route.team
        else -> return
    }
    val server by app.state.collectSliceAsState { it.activeInstance }
    val known = app.teamsOn(server)
    // Its home says what became of a team that is over, or of a phone that was not let in.
    val view = known?.teams?.firstOrNull { it.id == id }
        ?.takeIf { it.ending == null && it.standing == TeamStanding.APPROVED }
    if (view == null) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Palette.colors.desk),
        )
        if (known == null || known.isLoaded) LaunchedEffect(Unit) { onBack() }
        return
    }
    val isReached = app.activeTeamLine(known) == TeamLine.OPEN
    when (route) {
        is AppRoute.TeamProject -> ProjectScreen(app, activity, view, route.project, isReached, onBack, onNavigate)
        is AppRoute.TeamMembers -> MembersScreen(app, activity, view, onBack)
        is AppRoute.TeamResources -> ResourcesScreen(app, view, server, isReached, onBack, onNavigate)
        is AppRoute.TeamResource -> {
            val login = key(app.account) { app.account.sessions.collectAsState().value }
            key(server.key, login, route) { ResourceScreen(app, view, route, onBack) }
        }
        is AppRoute.TeamDevices -> DevicesScreen(app, activity, view, onBack)
        else -> Unit
    }
}

@Composable
private fun ProjectScreen(
    app: AppModel,
    activity: AppCompatActivity,
    view: TeamView,
    id: String,
    isReached: Boolean,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val project = view.projects.firstOrNull { it.id == id }
    if (project == null) {
        if (id in view.pendingProjectLeaves) {
            LaunchedEffect(Unit) { onBack() }
            return
        }
        NoticeScreen(
            title = view.title,
            icon = YuyuIcon.Folder,
            heading = YuyuTeamStrings.t("You’re no longer in this project"),
            text = YuyuTeamStrings.t("Its content was cleared from this phone."),
            buttons = listOf(
                TeamPageButton(YuyuTeamStrings.tf("Back to %@", view.title), YuyuButtonStyle.Primary, onClick = onBack),
            ),
            onBack = onBack,
        )
        return
    }
    // Dismiss any outstanding confirmation when the team becomes read-only.
    val leave = if (view.updateRequired) null else rememberLeaveButton(app, activity, view, project)
    when {
        project.name == null && project.stop == null && view.updateRequired -> TeamUpdateScreen(
            app = app,
            title = view.title,
            close = TeamPageButton(YuyuTeamStrings.tf("Back to %@", view.title), onClick = onBack),
            onBack = onBack,
        )
        project.name == null && project.stop == null -> {
            val renewal = rememberKeyRenewal(app, view, project.id)
            val isBroken = project.access == TeamAccess.BROKEN
            NoticeScreen(
                title = view.title,
                icon = YuyuIcon.Key,
                heading = YuyuTeamStrings.t(project.keyTitle),
                text = YuyuTeamStrings.t(view.keyText(project)),
                buttons = listOfNotNull(
                    if (isBroken) {
                        TeamPageButton(YuyuTeamStrings.t("Update team keys"), YuyuButtonStyle.Primary, renewal.isBusy, renewal.begin)
                    } else {
                        TeamPageButton(YuyuTeamStrings.t("Try again"), YuyuButtonStyle.Primary, onClick = app.teams::readSoon)
                    },
                    leave,
                ),
                note = renewal.note,
                onBack = onBack,
            )
        }
        else -> ProjectPage(app, view, project, isReached, onBack, onNavigate, leave)
    }
}

private val TeamProjectView.keyTitle: String
    get() = if (access == TeamAccess.BROKEN) "The key we received doesn’t work" else "This project’s key hasn’t arrived"

/** Who can hand over the key to [project]: a computer of the user's own, or else anybody in it. */
private fun TeamView.keyText(project: TeamProjectView): String = when {
    project.access == TeamAccess.BROKEN -> KEY_FIX
    otherDevices.isNotEmpty() -> "Open a computer you’ve already approved. It hands the key over on its own."
    else -> "It arrives once any teammate on this project is online."
}

/** Making a new key for the team or for one of its projects, and how that goes. */
private class KeyRenewal(val isBusy: Boolean, val note: String?, val begin: () -> Unit)

/** For the team's key, or for that of [project]. */
@Composable
private fun rememberKeyRenewal(app: AppModel, view: TeamView, project: String?): KeyRenewal {
    val server by app.state.collectSliceAsState { it.activeInstance }
    val task = TeamTask(TeamTask.Kind.RENEW_KEY, view.id, project.orEmpty())
    val progress = app.teams.work.progress.collectAsState().value[task]
    if (progress == TeamProgress.Done) LaunchedEffect(Unit) { app.teams.work.end(task) }
    // What went wrong is no news any more when the page is opened again.
    DisposableEffect(task) {
        onDispose { if (app.teams.work.progress.value[task] is TeamProgress.Stuck) app.teams.work.end(task) }
    }
    return KeyRenewal(
        isBusy = progress is TeamProgress.Running,
        note = when (progress) {
            is TeamProgress.Stuck -> if (progress.trouble == TeamTrouble.TOO_OFTEN) {
                YuyuTeamStrings.t("Updated too often. Try again later.")
            } else {
                troubleText(progress.trouble, server.isOfficial)
            }
            is TeamProgress.Running -> when (progress.waitsFor) {
                TeamWait.SERVER -> YuyuTeamStrings.tf("Can’t reach %@. This picks up once you’re back.", server.nameInText)
                TeamWait.SIGN_IN -> YuyuInstanceStrings.t("Sign in again")
                TeamWait.KEYS -> YuyuTeamStrings.t("Waiting for a security update")
                null -> null
            }
            TeamProgress.Done, null -> null
        },
        begin = { app.teams.renewKey(view.id, project) },
    )
}

/** Says that a key does not work, and makes a new one. */
@Composable
private fun BrokenKey(app: AppModel, view: TeamView, project: String?) {
    val renewal = rememberKeyRenewal(app, view, project)
    SettingsGroupSection(footer = renewal.note) {
        SettingsItemRow(
            title = YuyuTeamStrings.t("The key we received doesn’t work"),
            subtitle = YuyuTeamStrings.t(KEY_FIX),
            icon = YuyuIcon.Key,
            wraps = true,
        )
        YuyuButton(
            text = YuyuTeamStrings.t("Update team keys"),
            onClick = renewal.begin,
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = 14.dp, bottom = 14.dp),
            enabled = view.canSign,
            loading = renewal.isBusy,
        )
    }
}

/** Says that nothing can be changed until a key has. */
@Composable
private fun RekeyingRow(rekeying: Rekeying) {
    SettingsGroupSection {
        SettingsItemRow(title = rekeying.title, subtitle = rekeying.text, icon = YuyuIcon.Clock, wraps = true)
    }
}

@Composable
private fun ProjectPage(
    app: AppModel,
    view: TeamView,
    project: TeamProjectView,
    isReached: Boolean,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    leave: TeamPageButton?,
) {
    val stop = project.stop
    // What was not read is shown as still to come while it can, and otherwise not at all.
    val isComing = isReached && !view.updateRequired && view.stop == null && !view.isRestoring &&
        stop == null && project.access == TeamAccess.READY
    val showsRepository = project.isRepositoryRead || project.repository != null || isComing
    val showsResources = project.areResourcesRead || project.resources.isNotEmpty() || isComing
    val note = YuyuTeamStrings.t("Change members, the repository or resources on a computer.")
    val rekeying = view.rekeying(project, rememberNow())
    SettingsLazyPage(
        title = project.title,
        subtitle = listOfNotNull(view.title, YuyuTeamStrings.t("You’re the lead").takeIf { project.isLedByMe })
            .joinToString(" · "),
        onBack = onBack,
        onRefresh = app::readTeams,
    ) {
        if (view.updateRequired) item(key = "update") { TeamUpdateBanner(app) }
        if (stop != null) {
            item(key = "stop") { StopCard(app, view, stop) }
        } else if (project.access == TeamAccess.BROKEN) {
            item(key = "key") { BrokenKey(app, view, project.id) }
        } else if (project.access != TeamAccess.READY) {
            item(key = "key") {
                SettingsGroupSection {
                    SettingsItemRow(
                        title = YuyuTeamStrings.t(project.keyTitle),
                        subtitle = YuyuTeamStrings.t(view.keyText(project)),
                        icon = YuyuIcon.Key,
                        wraps = true,
                    )
                }
            }
        }
        if (rekeying != null && stop == null) item(key = "rekeying") { RekeyingRow(rekeying) }
        // Whoever sees a project is in it, so nobody means that its records were not read.
        if (project.members.isNotEmpty()) {
            if (project.leads.isEmpty()) {
                item(key = "no_lead") {
                    PageNote("This project has no lead right now, so it’s read-only. The team owner can choose one.")
                }
            }
            item(key = "members") {
                SettingsGroupSection(
                    header = countedTitle("Project members", project.members.size),
                    footer = note.takeIf { !showsRepository && !showsResources },
                ) {
                    project.members.forEachIndexed { index, member ->
                        if (index > 0) SettingsRowDivider(PERSON_INDENT)
                        PersonRow(
                            hosted = app.state.value.activeInstance.isOfficial,
                            name = member.name,
                            detail = YuyuTeamStrings.t("You").takeIf { member.isMe },
                            tag = YuyuTeamStrings.t("Lead").takeIf { member.isLead },
                        )
                    }
                }
            }
        }
        if (showsRepository) {
            item(key = "repository") {
                SettingsGroupSection(
                    header = YuyuTeamStrings.t("Project repository"),
                    footer = note.takeIf { !showsResources },
                ) {
                    val repository = project.repository
                    if (repository != null) {
                        SettingsItemRow(
                            title = repository.title,
                            subtitle = repository.branch?.let { YuyuTeamStrings.tf("Main branch %@", it) },
                            icon = YuyuIcon.Branch,
                        )
                    } else if (project.isRepositoryRead) {
                        EmptyRow("No repository registered yet.")
                    } else {
                        GreyRow()
                    }
                }
            }
        }
        if (showsResources) {
            item(key = "resources") {
                SettingsGroupSection(
                    header = countedTitle("Active project resources", project.resources.size),
                    footer = note,
                ) {
                    project.resources.forEachIndexed { index, resource ->
                        if (index > 0) SettingsRowDivider()
                        ResourceRow(resource, namesPlace = false) { onNavigate(resource.routeIn(view, project.id)) }
                    }
                    if (project.lacksTexts) {
                        if (project.resources.isNotEmpty()) SettingsRowDivider()
                        EmptyRow("This text isn’t on this phone yet.")
                    } else if (project.resources.isEmpty()) {
                        if (project.areResourcesRead) {
                            EmptyRow("No active skills or prompts on this project yet.")
                        } else {
                            GreyRow()
                        }
                    }
                }
            }
        }
        if (leave != null) item(key = "leave_project") { LeaveButton(leave) }
    }
}

/** What people call a repository: the end of its address, unless it was given a name. */
private val TeamRepositoryView.title: String
    get() = name ?: address.substringAfter("://").trimEnd('/').removeSuffix(".git").split('/')
        .drop(1).takeLast(2).joinToString(" / ").ifEmpty { address }

@Composable
private fun MembersScreen(app: AppModel, activity: AppCompatActivity, view: TeamView, onBack: () -> Unit) {
    val now = rememberNow()
    val leave = if (view.updateRequired) null else rememberLeaveButton(app, activity, view)
    SettingsLazyPage(
        title = YuyuTeamStrings.t("Members & approvals"),
        subtitle = view.title,
        onBack = onBack,
        onRefresh = app::readTeams,
    ) {
        if (view.updateRequired) item(key = "update") { TeamUpdateBanner(app) }
        if (view.waiting.isNotEmpty()) {
            view.signingTrouble(app.state.value.activeInstance.isOfficial)?.let { item(key = "trouble") { PageNote(it) } }
            item(key = "waiting") {
                SettingsGroupSection(header = countedTitle("Waiting for device approval", view.waiting.size)) {
                    view.waiting.forEachIndexed { index, device ->
                        if (index > 0) SettingsRowDivider(PERSON_INDENT)
                        MarkedRow(
                            title = device.title,
                            detail = device.detail(now),
                            modifier = Modifier.clickable(
                                enabled = view.canSign,
                                onClickLabel = device.action,
                                role = Role.Button,
                            ) { app.teams.beginWith(view.id, device) },
                            trailing = { RowPill(device.action, isEnabled = view.canSign) },
                        ) { WaitingDeviceMark(device) }
                    }
                }
            }
        }
        item(key = "members") {
            SettingsGroupSection(
                header = countedTitle("Team members", view.members.size),
                footer = YuyuTeamStrings.t("Invite people, change roles, suspend or remove on a computer or on the web."),
            ) {
                view.members.forEachIndexed { index, member ->
                    if (index > 0) SettingsRowDivider(PERSON_INDENT)
                    PersonRow(hosted = app.state.value.activeInstance.isOfficial, name = member.name, detail = member.detail, tag = member.role.label)
                }
            }
        }
        if (leave != null) item(key = "leave_team") { LeaveButton(leave) }
    }
}

/** Why this phone may not let anybody in or take anything out now, or null when it may. */
private fun TeamView.signingTrouble(hosted: Boolean): String? = when {
    stop != null -> "Team actions are paused for safety"
    isRestoring -> if (hosted) YuyuTeamStrings.hostedRestoring else "Your company is restoring the server"
    else -> null
}

private val TeamMemberView.detail: String
    get() {
        val state = when {
            isSuspended -> YuyuTeamStrings.t("Suspended")
            deviceCount == 0 -> YuyuTeamStrings.t("Needs device check")
            else -> YuyuTeamStrings.count(deviceCount, "%@ device", "%@ devices")
        }
        return if (isMe) "${YuyuTeamStrings.t("You")} · $state" else state
    }

private val TeamRole.label: String?
    get() = when (this) {
        TeamRole.OWNER -> YuyuTeamStrings.t("Owner")
        TeamRole.ADMIN -> YuyuTeamStrings.t("Admin")
        TeamRole.MEMBER -> null
    }

@Composable
private fun ResourcesScreen(
    app: AppModel,
    view: TeamView,
    server: ServerInstance,
    isReached: Boolean,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    SettingsLazyPage(
        title = YuyuTeamStrings.t("Team resources"),
        subtitle = view.title,
        onBack = onBack,
        onRefresh = app::readTeams,
    ) {
        if (view.updateRequired) item(key = "update") { TeamUpdateBanner(app) }
        if (view.access == TeamAccess.BROKEN) item(key = "key") { BrokenKey(app, view, project = null) }
        if (view.updateRequired && view.resources.isEmpty() && !view.areResourcesRead) return@SettingsLazyPage
        item(key = "resources") {
            SettingsGroupSection {
                if (view.resources.isEmpty()) {
                    when {
                        view.areResourcesRead -> EmptyRow("No resources published in this scope yet.")
                        !isReached -> Remark(YuyuInstanceStrings.tf("Can’t connect to %@", server.nameForTeams))
                        else -> view.resourcesTrouble(server.isOfficial)?.let { EmptyRow(it) } ?: GreyRow()
                    }
                }
                view.resources.forEachIndexed { index, resource ->
                    if (index > 0) SettingsRowDivider()
                    ResourceRow(resource, namesPlace = true) { onNavigate(resource.routeIn(view)) }
                }
            }
        }
    }
}

/** Why resources that are there cannot be listed, or null while they are on their way. */
private fun TeamView.resourcesTrouble(hosted: Boolean): String? = access.trouble ?: when {
    stop != null || projects.any { it.stop != null } -> "Paused for safety"
    isRestoring -> if (hosted) YuyuTeamStrings.hostedRestoring else "Your company is restoring the server"
    else -> projects.firstNotNullOfOrNull { it.access.trouble } ?: "Older content is still filling in".takeIf { isFilling }
}

private fun TeamResourceView.routeIn(view: TeamView, from: String? = null) =
    AppRoute.TeamResource(view.id, id, version, from)

private fun TeamResourceView.detail(namesPlace: Boolean): String = listOfNotNull(
    YuyuTeamStrings.t(if (kind == TeamResourceKind.SKILL) "Skill" else "Prompt"),
    "v$version",
    YuyuTeamStrings.t(if (project == null) "Team shared" else "Project only").takeIf { namesPlace },
).joinToString(" · ")

@Composable
private fun ResourceRow(resource: TeamResourceView, namesPlace: Boolean, onClick: () -> Unit) {
    SettingsItemRow(
        title = resource.name,
        subtitle = resource.detail(namesPlace),
        icon = if (resource.kind == TeamResourceKind.SKILL) YuyuIcon.Magic else YuyuIcon.Text,
        showChevron = true,
        onClick = onClick,
    )
}

/** The text of a skill or prompt, as it was written: nothing in it is followed or run. */
@Composable
private fun ResourceScreen(app: AppModel, view: TeamView, route: AppRoute.TeamResource, onBack: () -> Unit) {
    val all = view.resources + view.projects.flatMap { it.resources }
    val versions = all.filter { it.id == route.resource }
    val resource = versions.firstOrNull { it.version == route.version } ?: versions.maxByOrNull { it.version }
    if (resource == null) {
        LaunchedEffect(Unit) { onBack() }
        return
    }
    val clipboard = LocalClipboardManager.current
    val login = remember { app.account.sessions.value }
    var text by remember(view.id, resource.id, resource.version) { mutableStateOf<String?>(null) }
    var isRead by remember(view.id, resource.id, resource.version) { mutableStateOf(false) }
    LaunchedEffect(view.id, resource.id, resource.version, view.savedAtMs) {
        text = app.teams.text(view.id, resource)
        isRead = true
    }
    var copyCount by remember(view.id, resource) { mutableStateOf(0) }
    LaunchedEffect(copyCount, view.id, resource) {
        if (copyCount > 0) {
            delay(2_000)
            copyCount = 0
        }
    }
    val parts = remember(text) { text?.inParts().orEmpty() }
    SettingsLazyPage(
        title = resource.name,
        subtitle = resource.detail(namesPlace = true),
        onBack = onBack,
        trailing = if (text.isNullOrEmpty() || resource.version != route.version || !view.canCopy(resource, route.fromProject)) {
            null
        } else {
            {
                TextButton(onClick = {
                    val body = text
                    if (!body.isNullOrEmpty() && login.isCurrent && app.account.sessions.value === login &&
                        app.teams.canCopy(view, resource, route.fromProject)
                    ) {
                        clipboard.setText(AnnotatedString(body))
                        copyCount++
                    }
                }) {
                    Text(YuyuStrings.t(if (copyCount > 0) "Copied" else "Copy"), color = Palette.colors.ink)
                }
            }
        },
        horizontalPadding = 20.dp,
        itemSpacing = 0.dp,
    ) {
        resource.summary?.let { summary ->
            item(key = "summary") {
                Text(
                    text = summary,
                    style = YuyuType.facts,
                    color = Palette.colors.ink3,
                    modifier = Modifier.padding(bottom = 14.dp),
                )
            }
        }
        if (isRead && text == null) {
            item(key = "none") { PageNote("This text isn’t on this phone yet.") }
        }
        itemsIndexed(parts) { _, part ->
            SelectionContainer {
                Text(
                    text = part,
                    style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 23.sp),
                    color = Palette.colors.ink,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/** Cuts a long text at the ends of lines, so that only what is on the screen is laid out. */
private fun String.inParts(): List<String> = lineSequence().chunked(LINES_AT_ONCE) { it.joinToString("\n") }.toList()

@Composable
private fun DevicesScreen(app: AppModel, activity: AppCompatActivity, view: TeamView, onBack: () -> Unit) {
    val t = YuyuTeamStrings::t
    val mine = view.devices.firstOrNull { it.isThisPhone }
    val others = view.devices.filterNot { it.isThisPhone }
    val notices = view.notices.filter { it.isRead }
    val rekeying = view.anyRekeying(rememberNow())
    var openDevice by rememberSaveable { mutableStateOf<String?>(null) }
    fun toggle(device: TeamDeviceView) {
        openDevice = device.id.takeIf { it != openDevice }
    }
    var asked by rememberSaveable { mutableStateOf<String?>(null) }
    // It is off the list before the user has heard that it is out.
    remember(asked) { view.devices.firstOrNull { it.id == asked } }?.takeUnless { view.updateRequired }?.let { device ->
        RevokeDialogs(app, activity, view, device, onDone = { asked = null }, onClose = { asked = null })
    }
    SettingsLazyPage(
        title = t("Devices & security"),
        subtitle = view.title,
        onBack = onBack,
        onRefresh = app::readTeams,
    ) {
        if (view.updateRequired) item(key = "update") { TeamUpdateBanner(app) }
        view.signingTrouble(app.state.value.activeInstance.isOfficial)?.let { item(key = "trouble") { PageNote(it) } }
        if (mine != null) {
            item(key = "this_phone") {
                SettingsGroupSection(header = t("This phone")) {
                    ThisPhoneRow(mine)
                    SettingsRowDivider()
                    val isOpen = openDevice == mine.id
                    SettingsItemRow(
                        title = t("Device fingerprint"),
                        subtitle = if (isOpen) null else mine.fingerprint.shortened(groups = 3),
                        icon = YuyuIcon.Fingerprint,
                        showChevron = !isOpen,
                        wraps = true,
                        onClick = { toggle(mine) },
                    )
                    AnimatedVisibility(visible = isOpen) {
                        Column {
                            DeviceDetails(mine)
                            YuyuButton(
                                text = t("Revoke this phone"),
                                onClick = { asked = mine.id },
                                modifier = Modifier.padding(start = 50.dp, end = 14.dp, bottom = 14.dp),
                                style = YuyuButtonStyle.Danger,
                                enabled = view.canSign && !mine.isLeaving,
                                compact = true,
                            )
                        }
                    }
                    if (rekeying != null || view.access != TeamAccess.UNREAD) {
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = rekeying?.title ?: t(view.access.trouble ?: "All device keys are up to date."),
                            subtitle = rekeying?.text ?: t(KEY_FIX).takeIf { view.access == TeamAccess.BROKEN },
                            icon = YuyuIcon.Key,
                            wraps = true,
                        )
                    }
                }
            }
        }
        item(key = "scan") {
            SettingsGroupSection {
                SettingsItemRow(
                    title = t("Scan to approve a device"),
                    icon = YuyuIcon.Scan,
                    iconTint = Palette.colors.primaryInk,
                    titleColor = Palette.colors.primaryInk,
                    showChevron = true,
                    enabled = view.canSign,
                    wraps = true,
                    onClick = { app.teams.begin(TeamErrand.Scan(view.id)) },
                )
            }
        }
        item(key = "others") {
            SettingsGroupSection(
                header = countedTitle("My other devices", others.size),
                footer = listOfNotNull(
                    t("Lost a phone? Revoke it here and it gets nothing new.").takeIf { others.isNotEmpty() },
                    t("Use a computer for recovery codes and ownership transfer."),
                ).joinToString("\n"),
            ) {
                if (others.isEmpty()) {
                    SettingsItemRow(
                        title = t("No other devices"),
                        subtitle = t("Approve one more, so losing this phone won’t lock you out."),
                        icon = YuyuIcon.Devices,
                        wraps = true,
                    )
                }
                others.forEachIndexed { index, device ->
                    if (index > 0) SettingsRowDivider()
                    val isOpen = openDevice == device.id
                    val revoking = listOfNotNull(t("Revoke"), device.kind.label, device.model).joinToString(", ")
                    val button = @Composable {
                        YuyuButton(
                            text = t("Revoke"),
                            onClick = { asked = device.id },
                            modifier = Modifier.semantics { contentDescription = revoking },
                            style = YuyuButtonStyle.Danger,
                            enabled = view.canSign,
                            compact = true,
                        )
                    }
                    SettingsItemRow(
                        title = device.kind.label,
                        subtitle = if (device.isLost && !device.isLeaving) {
                            t("What this phone was before. It doesn’t work any more.")
                        } else {
                            listOfNotNull(device.model, device.sinceWhen).joinToString(" · ")
                        },
                        icon = device.kind.icon,
                        trailing = button.takeUnless { device.isLeaving },
                        wraps = true,
                        onClick = { toggle(device) },
                    )
                    AnimatedVisibility(visible = isOpen) { DeviceDetails(device) }
                }
            }
        }
        if (notices.isNotEmpty()) {
            item(key = "notices") {
                SettingsGroupSection(header = t("Earlier notices")) {
                    notices.forEachIndexed { index, notice ->
                        if (index > 0) SettingsRowDivider(14.dp)
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Text(text = notice.title(app.state.value.activeInstance.isOfficial), style = YuyuType.rowTitle, color = Palette.colors.ink)
                            Text(text = notice.text(app.state.value.activeInstance.isOfficial), style = YuyuType.facts, color = Palette.colors.ink2)
                            Text(text = dayText(notice.atMs), style = YuyuType.facts, color = Palette.colors.ink3)
                        }
                    }
                }
            }
        }
    }
}

/** When it was let in, or that it is about to be out. */
private val TeamDeviceView.sinceWhen: String
    get() = if (isLeaving) YuyuTeamStrings.t("Revoking…") else YuyuTeamStrings.tf("Approved %@", dayText(approvedAtMs))

/** The tag goes below the rest where there is no room for it at the end. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ThisPhoneRow(phone: TeamDeviceView) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        YuyuIconView(icon = YuyuIcon.Phone, size = 20.dp, tint = colors.iconInk, modifier = Modifier.padding(start = 2.dp))
        FlowRow(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(text = YuyuTeamStrings.t("This phone"), style = YuyuType.rowTitle, color = colors.ink)
                Text(
                    text = phone.sinceWhen,
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            YuyuTag(
                text = YuyuTeamStrings.t("Approved device"),
                color = colors.success,
                background = colors.successTint,
                modifier = Modifier.align(Alignment.CenterVertically),
            )
        }
    }
}

/** All of a device's fingerprint, to compare it with the one on the device, and who let it in. */
@Composable
private fun DeviceDetails(device: TeamDeviceView) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 50.dp, end = 14.dp, bottom = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        SelectionContainer {
            Text(
                text = device.fingerprint.inLines,
                style = YuyuType.mono,
                color = colors.ink,
            )
        }
        device.approvedBy?.let {
            Text(text = YuyuTeamStrings.tf("Approved by %@", it), style = YuyuType.facts, color = colors.ink3)
        }
    }
}

private fun countedTitle(title: String, count: Int): String =
    if (count == 0) YuyuTeamStrings.t(title) else "${YuyuTeamStrings.t(title)}  $count"

@Composable
private fun PersonRow(hosted: Boolean, name: String?, detail: String?, tag: String?) {
    val colors = Palette.colors
    MarkedRow(
        title = personName(name, hosted),
        detail = detail,
        trailing = if (tag == null) {
            null
        } else {
            { YuyuTag(text = tag, color = colors.ink2, background = colors.subtle) }
        },
    ) { AccountAvatar(name = name, avatarUrl = null, size = AVATAR_SIZE) }
}

/** A row of a card with a mark as big as an avatar. */
@Composable
private fun MarkedRow(
    title: String,
    detail: String?,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
    mark: @Composable () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 54.dp)
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        mark()
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                text = title,
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (detail != null) {
                Text(
                    text = detail,
                    style = YuyuType.facts,
                    color = colors.ink3,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        trailing?.invoke()
    }
}

@Composable
private fun EmptyRow(text: String) = Remark(YuyuTeamStrings.t(text))

@Composable
private fun Remark(text: String) {
    Text(
        text = text,
        style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
        color = Palette.colors.ink3,
        modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp),
    )
}

@Composable
private fun PageNote(text: String) {
    Text(
        text = YuyuTeamStrings.t(text),
        style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
        color = Palette.colors.ink2,
        modifier = Modifier.padding(horizontal = 6.dp),
    )
}

/** Where the text of a row with an avatar begins. */
private val PERSON_INDENT = 14.dp + AVATAR_SIZE + 12.dp
private const val LINES_AT_ONCE = 40
private const val KEY_FIX = "Updating the team’s keys fixes it, and nobody’s work is interrupted."
