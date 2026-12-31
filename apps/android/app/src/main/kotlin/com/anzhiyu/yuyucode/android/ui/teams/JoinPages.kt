package com.anzhiyu.yuyucode.android.ui.teams

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppUiState
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.instances.BrowserHelp
import com.anzhiyu.yuyucode.android.ui.instances.FactDetailRow
import com.anzhiyu.yuyucode.android.ui.instances.PolicyBulletRow
import com.anzhiyu.yuyucode.android.ui.instances.ServerAction
import com.anzhiyu.yuyucode.android.ui.instances.ServerActionPage
import com.anzhiyu.yuyucode.android.ui.instances.ServerCondition
import com.anzhiyu.yuyucode.android.ui.instances.ServerLoadingCard
import com.anzhiyu.yuyucode.android.ui.instances.ServerPage
import com.anzhiyu.yuyucode.android.ui.instances.ServerReviewScaffold
import com.anzhiyu.yuyucode.android.ui.instances.ServerTextInputField
import com.anzhiyu.yuyucode.android.ui.instances.conditionOf
import com.anzhiyu.yuyucode.android.ui.instances.keepsSignIn
import com.anzhiyu.yuyucode.android.ui.instances.serverPage
import com.anzhiyu.yuyucode.android.ui.instances.signInPage
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsItemRow
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.android.ui.settings.localizedNotice
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.instance.InstanceOrigin
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.HostedTeamGate
import com.anzhiyu.yuyucode.kit.teams.InviteAnswer
import com.anzhiyu.yuyucode.kit.teams.InvitePreview
import com.anzhiyu.yuyucode.kit.teams.InvitedTo
import com.anzhiyu.yuyucode.kit.teams.TeamInvitation
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamWait
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/** What the pages of an invitation share. */
private class JoinPlace(
    val app: AppModel,
    val activity: AppCompatActivity,
    val ui: AppUiState,
    val account: AccountStatus,
    /** One step back, which leaves the invitation where there is none before it. */
    val onBack: () -> Unit,
    val onLeave: () -> Unit,
    val onNavigate: (AppRoute) -> Unit,
) {
    val open = app.teams.invitation

    fun addServer(origin: String? = null) = onNavigate(AppRoute.AddServer(origin))
}

/** The saved servers that this phone may use. */
private val AppUiState.usableServers: List<ServerInstance>
    get() = instances.filter { !it.isOfficial || instancePolicy.allowPersonalOfficialInstance }

/**
 * Joins a team with an invitation that was pasted or came as a link: what stands between this phone and the server
 * that it is from, what it is to, and what came of it. Nothing is joined before the user says so.
 */
@Composable
internal fun JoinTeamScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val ui by app.state.collectAsState()
    val account by app.account.status.collectAsState()
    val signIn by app.companySignIn.collectAsState()
    val open = app.teams.invitation
    val invitation = open.invitation
    val named = invitation?.let { ui.serverNamedBy(it, isSignedIn = account is AccountStatus.SignedIn) }
    val server = when {
        YuyuBrand.TEAM_INSTANCES -> named ?: ui.usableServers.firstOrNull { it.key == open.server }
        else -> invitation?.let { HostedTeamGate.inviteServer(it, ui.activeInstance) }
    }
    val progress = invitationProgress(app)
    val leave = {
        app.leaveInvitation()
        onBack()
    }
    val stepBack: (() -> Unit)? = when {
        signIn != null && signIn?.instanceKey == server?.key -> app::cancelCompanySignIn
        !open.isEntered || progress.isOver(open.answer) -> null
        YuyuBrand.TEAM_INSTANCES && server != null && named == null -> { -> app.teams.chooseInvitationServer(null) }
        open.isLink -> null
        else -> { -> app.teams.editInvitation() }
    }
    BackHandler(enabled = stepBack != null) { stepBack?.invoke() }
    DisposableEffect(app) {
        open.pages++
        onDispose {
            open.pages--
            app.closeLeftInvitation()
        }
    }
    val place = JoinPlace(app, activity, ui, account, onBack = stepBack ?: leave, onLeave = leave, onNavigate = onNavigate)

    YuyuProtectedSurface {
        key(LocalLanguageVersion.current) {
            when {
                !open.isEntered -> PastePage(place)
                invitation == null -> UnreadablePage(place)
                server == null && !YuyuBrand.TEAM_INSTANCES -> UnsupportedInvite(place)
                server == null -> UnsavedServerPages(place, invitation)
                server.isOfficial -> OfficialPages(place, server, invitation)
                else -> CompanyPages(place, server, invitation)
            }
        }
    }
}

/** The saved server that [invitation] says it is from. */
private fun AppUiState.serverNamedBy(invitation: TeamInvitation, isSignedIn: Boolean): ServerInstance? =
    usableServers.firstOrNull { invitation.isFrom(it) }
        // Only the official service can still turn out to be an unknown one, and whoever is signed in there can ask it.
        ?: activeInstance.takeIf { it.isOfficial && isSignedIn && invitation.to is InvitedTo.Server }

/** How far joining and turning down are. */
private class InvitationProgress(val joining: TeamProgress?, val turningDown: TeamProgress?) {
    /** The server wants to know once more who is asking. */
    val waitsForSignIn: Boolean
        get() = listOf(joining, turningDown).any { it == TeamProgress.Running(TeamWait.SIGN_IN) }

    /** Whether there is nothing left to do about the invitation. */
    fun isOver(answer: InviteAnswer?): Boolean = turningDown == TeamProgress.Done ||
        answer == InviteAnswer.Stuck(TeamTrouble.DIFFERENT) || joining == TeamProgress.Stuck(TeamTrouble.DIFFERENT)
}

@Composable
private fun invitationProgress(app: AppModel): InvitationProgress {
    val all by app.teams.work.progress.collectAsState()
    val team = app.teams.invitation.preview?.team ?: return InvitationProgress(null, null)
    return InvitationProgress(
        joining = all[TeamTask(TeamTask.Kind.JOIN, team)],
        turningDown = all[TeamTask(TeamTask.Kind.TURN_DOWN, team)],
    )
}

// Putting the invitation in.

@Composable
private fun PastePage(place: JoinPlace) {
    val t = YuyuTeamStrings::t
    val open = place.open
    val clipboard = LocalClipboardManager.current
    ServerReviewScaffold(
        title = t("Team invite"),
        subtitle = null,
        onBack = place.onBack,
        primaryLabel = t("View invite"),
        primaryEnabled = open.text.isNotBlank(),
        onPrimary = open::view,
    ) { _, _ ->
        JoinHeadline(
            title = t("Paste an invite link"),
            text = t("Nothing changes, and nobody gets your phone, until you choose Join team."),
        )
        SettingsGroupSection(contentPadding = PaddingValues(14.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                ServerTextInputField(
                    value = open.text,
                    onValueChange = open::type,
                    label = t("Paste an invite link"),
                    placeholder = t("Paste an invite link or an invite code."),
                    singleLine = false,
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                        keyboardType = KeyboardType.Uri,
                        imeAction = ImeAction.Go,
                    ),
                    keyboardActions = KeyboardActions(onGo = { if (open.text.isNotBlank()) open.view() }),
                )
                YuyuButton(
                    text = YuyuStrings.t("Paste"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = {
                        clipboard.getText()?.text?.trim()?.takeIf { it.isNotEmpty() }?.let { text ->
                            open.type(text)
                            // One that is whole needs nothing more from the user here.
                            if (TeamInvitation.of(text) != null) open.view()
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun UnreadablePage(place: JoinPlace) {
    val isLink = TeamInvitation.isOfLink(place.open.text)
    JoinNotice(
        place = place,
        icon = YuyuIcon.Link,
        heading = if (isLink) "This link is incomplete" else "Invite code isn’t valid",
        text = if (isLink) {
            "Copy the whole link, including the part after #."
        } else {
            "Check that you pasted the full invite code and chose the matching server, then try again."
        },
        TeamPageButton(YuyuTeamStrings.t("Paste again"), YuyuButtonStyle.Primary) {
            place.app.teams.editInvitation(isAnew = true)
        },
    )
}

// Getting to the server.

@Composable
private fun UnsavedServerPages(place: JoinPlace, invitation: TeamInvitation) {
    when (val to = invitation.to) {
        is InvitedTo.Address -> ServerToCheckPage(place, to.origin)
        is InvitedTo.Server -> UnknownServerPage(place, mayBeOfficial = place.ui.usableServers.any { it.isOfficial })
        InvitedTo.Unsaid -> ServerChoicePage(place)
    }
}

@Composable
private fun ServerToCheckPage(place: JoinPlace, origin: String) {
    // The official service is among the saved servers wherever it may be used.
    val isOfficial = InstanceOrigin.hostAndPort(origin)?.let { (host, _) -> InstanceOrigin.isOfficialHost(host) } == true
    if (isOfficial || !place.app.instanceManager.isOriginAllowedByManagedPolicy(origin)) {
        JoinNotice(
            place,
            YuyuIcon.ServerStack,
            "Your company’s settings don’t allow this invite",
            "Ask your company’s IT.",
            closeButton(place),
        )
        return
    }
    WayPage(
        place = place,
        host = InstanceOrigin.hostAuthority(origin) ?: origin,
        done = 0,
        text = "You haven’t used this server before. Check it, then sign in with your company account to see the invite.",
        primaryLabel = YuyuTeamStrings.t("Check server"),
        onPrimary = { place.addServer(origin) },
    )
}

/** What there is to do before an invitation from [host] can be seen, of which the first [done] steps are over. */
@Composable
private fun WayPage(
    place: JoinPlace,
    host: String,
    done: Int,
    text: String,
    primaryLabel: String,
    onPrimary: () -> Unit,
    note: String? = null,
) {
    val t = YuyuTeamStrings::t
    ServerReviewScaffold(
        title = t("Team invite"),
        subtitle = t(if (done == 0) "2 steps left" else "One step left"),
        onBack = place.onBack,
        primaryLabel = primaryLabel,
        onPrimary = onPrimary,
        notes = listOfNotNull(note, t("The link stays on this phone until you sign in.")),
    ) { _, _ ->
        JoinHeadline(title = YuyuTeamStrings.tf("This invite is from %@", host), text = t(text))
        JoinSteps(done)
    }
}

@Composable
private fun JoinSteps(done: Int) {
    val colors = Palette.colors
    val steps = listOf(
        YuyuTeamStrings.t("Check the server"),
        YuyuTeamStrings.companySignInStep,
        YuyuTeamStrings.t("Review the invite"),
    )
    SettingsGroupSection {
        steps.forEachIndexed { index, step ->
            val isDone = index < done
            if (index > 0) SettingsRowDivider(startIndent = 50.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics(mergeDescendants = true) { if (isDone) stateDescription = YuyuStrings.t("Done") }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(24.dp)
                        .clip(CircleShape)
                        .background(if (isDone) colors.successTint else colors.subtle),
                    contentAlignment = Alignment.Center,
                ) {
                    if (isDone) {
                        YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.success)
                    } else {
                        Text(
                            text = "${index + 1}",
                            style = YuyuType.facts.tabular.copy(fontWeight = FontWeight.SemiBold),
                            color = if (index == done) colors.ink else colors.ink3,
                        )
                    }
                }
                Text(
                    text = step,
                    style = YuyuType.rowTitle.copy(
                        fontWeight = if (index == done) FontWeight.SemiBold else FontWeight.Normal,
                    ),
                    color = if (index <= done) colors.ink else colors.ink3,
                )
            }
        }
    }
}

/** The invitation says only by an id which server it is from, and none of the saved ones has that. */
@Composable
private fun UnknownServerPage(place: JoinPlace, mayBeOfficial: Boolean) {
    val addServer = TeamPageButton(ServerAction.AddServer.label, YuyuButtonStyle.Primary) { place.addServer() }
    val isElsewhere = !place.ui.activeInstance.isOfficial
    val official = TeamPageButton(
        if (isElsewhere) ServerAction.BackToMyComputer.label else YuyuStrings.t("Sign in to Kettu"),
    ) {
        place.app.teams.chooseInvitationServer(ServerInstance.OFFICIAL_KEY)
        if (isElsewhere) place.app.switchInstance(ServerInstance.OFFICIAL_KEY)
    }
    JoinNotice(
        place = place,
        icon = YuyuIcon.ServerStack,
        heading = "You’re not connected to this invite’s server yet",
        text = if (mayBeOfficial) {
            "For a company team, ask whoever invited you for the server’s address. For any other team, sign in to Yuyu Code."
        } else {
            "Ask whoever invited you for your company server’s address. You’ll come back here once it’s added."
        },
        buttons = listOfNotNull(addServer, official.takeIf { mayBeOfficial }).toTypedArray(),
    )
}

/** A code says nothing about its server, and it is not tried on one after the other. */
@Composable
private fun ServerChoicePage(place: JoinPlace) {
    SettingsLazyPage(title = YuyuTeamStrings.t("Team invite"), onBack = place.onBack) {
        item(key = "headline") {
            JoinHeadline(title = YuyuTeamStrings.t("Which server is this invite from?"))
        }
        item(key = "servers") {
            SettingsGroupSection {
                for (server in place.ui.usableServers) {
                    SettingsItemRow(
                        title = server.nameForTeams,
                        subtitle = InstanceOrigin.hostAuthority(server.origin),
                        icon = if (server.isOfficial) YuyuIcon.Globe else YuyuIcon.ServerStack,
                        showChevron = true,
                        onClick = { place.app.teams.chooseInvitationServer(server.key) },
                    )
                    SettingsRowDivider()
                }
                SettingsItemRow(
                    title = YuyuInstanceStrings.t("Add company server…"),
                    titleColor = Palette.colors.primaryInk,
                    icon = YuyuIcon.Plus,
                    iconTint = Palette.colors.primaryInk,
                    onClick = { place.addServer() },
                )
            }
        }
    }
}

@Composable
private fun OfficialPages(place: JoinPlace, server: ServerInstance, invitation: TeamInvitation) {
    val inUse = place.ui.activeInstance
    if (!inUse.isOfficial) {
        NoticeScreen(
            title = YuyuTeamStrings.t("Team invite"),
            icon = YuyuIcon.Computer,
            heading = YuyuTeamStrings.tf("This invite isn’t from %@", inUse.name),
            text = YuyuTeamStrings.tf(
                "It’s from a team on the official service. Switch back to your computer to see it. That signs you out of %@.",
                inUse.name,
            ),
            buttons = listOf(
                TeamPageButton(ServerAction.BackToMyComputer.label, YuyuButtonStyle.Primary) {
                    place.app.switchInstance(ServerInstance.OFFICIAL_KEY)
                },
                TeamPageButton(ServerAction.NotNow.label, onClick = place.onLeave),
            ),
            onBack = place.onBack,
        )
        return
    }
    if (place.account is AccountStatus.SignedIn) {
        ReadsInvitation(place, server, invitation)
        if (!needsSignIn(place)) {
            ReviewPages(place, server, invitation)
            return
        }
    }
    OfficialSignInPage(place, isSigningIn = place.account is AccountStatus.SigningIn)
}

/** Whether the server wants the user to sign in once more, although nobody was signed out here. */
@Composable
private fun needsSignIn(place: JoinPlace): Boolean =
    place.open.answer == InviteAnswer.Stuck(TeamTrouble.SIGN_IN) || invitationProgress(place.app).waitsForSignIn

@Composable
private fun OfficialSignInPage(place: JoinPlace, isSigningIn: Boolean) {
    val app = place.app
    val scope = rememberCoroutineScope()
    var problem by remember { mutableStateOf<String?>(null) }
    val signIn = TeamPageButton(ServerAction.SignIn.label, YuyuButtonStyle.Primary, isSigningIn) {
        problem = null
        scope.launch {
            val status = app.signInWithBrowser(place.activity)
            problem = (status as? AccountStatus.SignedOut)?.failure?.localizedNotice()
        }
    }
    val cancel = TeamPageButton(ServerAction.CancelSignIn.label) {
        app.cancelPendingOAuth()
        scope.launch { app.account.cancelSignIn() }
    }
    NoticeScreen(
        title = YuyuTeamStrings.t("Team invite"),
        icon = YuyuIcon.User,
        heading = YuyuTeamStrings.t("Sign in to Yuyu Code first"),
        text = YuyuTeamStrings.t("Then you’ll see the invite."),
        buttons = listOfNotNull(signIn, cancel.takeIf { isSigningIn }),
        note = problem,
        onBack = place.onBack,
    )
}

@Composable
private fun CompanyPages(place: JoinPlace, server: ServerInstance, invitation: TeamInvitation) {
    val app = place.app
    val ui = place.ui
    val renewal by app.account.renewal.collectAsState()
    val watch by app.companyServerWatch.collectAsState()
    val signIn = app.companySignIn.collectAsState().value?.takeIf { it.instanceKey == server.key }
    val condition = ui.conditionOf(server, app.instanceManager, watch, place.account, renewal)
    if (condition.keepsSignIn) ReadsInvitation(place, server, invitation)
    when {
        signIn != null -> ServerCarePage(
            place = place,
            server = server,
            page = signInPage(signIn, server, ui.instancePolicy, isInUse = server.key == ui.activeInstance.key),
            below = { BrowserHelp(server, signIn) },
        )
        condition == ServerCondition.SignedOut -> WayPage(
            place = place,
            host = InstanceOrigin.hostAuthority(server.origin) ?: server.name,
            done = 1,
            text = "Server checked. Sign in with your company account to see the invite.",
            primaryLabel = ServerAction.SignIn.label,
            onPrimary = { app.startCompanySignIn(place.activity, server.key) },
            note = YuyuInstanceStrings.tf(
                "Signing in switches you to %@. Your own computers keep running, and you can switch back any time.",
                server.name,
            ).takeIf { server.key != ui.activeInstance.key && ui.usableServers.any { it.isOfficial } },
        )
        !condition.keepsSignIn -> ServerCarePage(place, server, serverPage(condition, server, ui.instancePolicy))
        needsSignIn(place) ->
            ServerCarePage(place, server, serverPage(ServerCondition.SignInExpired, server, ui.instancePolicy))
        else -> ReviewPages(place, server, invitation)
    }
}

/** Something about [server] has to be settled first, for which its own [page] is there. */
@Composable
private fun ServerCarePage(
    place: JoinPlace,
    server: ServerInstance,
    page: ServerPage,
    below: @Composable () -> Unit = {},
) {
    SettingsLazyPage(title = YuyuTeamStrings.t("Team invite"), subtitle = server.name, onBack = place.onBack) {
        item(key = "server") {
            ServerActionPage(
                app = place.app,
                server = server,
                page = page,
                onNavigate = place.onNavigate,
                onLeave = place.onLeave,
                below = below,
            )
        }
    }
}

// What the invitation is to.

/** Reads [invitation], and does that again as long as only something that passes stands in the way. */
@Composable
private fun ReadsInvitation(place: JoinPlace, server: ServerInstance, invitation: TeamInvitation) {
    val (app, open) = place.app to place.open
    if (!YuyuBrand.TEAM_INSTANCES) {
        LaunchedEffect(invitation, place.account, app.hostedTeams.session) { app.hostedTeams.prepareInvitation() }
    }
    val teams = (app.instanceManager.teamsOf(server) ?: app.hostedTeams.active) ?: return
    key(teams) {
        val directory by teams.directory.collectAsState()
        WhileShown(app, invitation, directory, place.account) {
            // The user may have signed in since.
            if (open.answer == InviteAnswer.Stuck(TeamTrouble.SIGN_IN)) open.forgetAnswer()
            snapshotFlow { open.answer }.collectLatest { answer ->
                if (answer != null) delay(READ_PAUSE_MS)
                while (open.answer.mayChange) {
                    app.teams.readInvitation()
                    delay(READ_PAUSE_MS)
                }
            }
        }
    }
}

private val InviteAnswer?.mayChange: Boolean
    get() = this == null || this == InviteAnswer.Stuck(TeamTrouble.UNREACHABLE) || this == InviteAnswer.Stuck(TeamTrouble.RESTORING)

@Composable
private fun ReviewPages(place: JoinPlace, server: ServerInstance, invitation: TeamInvitation) {
    val app = place.app
    val progress = invitationProgress(app)
    val joining = progress.joining
    val turningDown = progress.turningDown
    val answer = place.open.answer
    val preview = place.open.preview
    if (joining == TeamProgress.Done && preview != null) {
        LaunchedEffect(preview.team) {
            app.hostedTeams.joined()
            place.onLeave()
            app.openJoinedTeam(preview.team)
        }
    }
    // Asked for with another invitation, or on another device, before. A restore can leave the user out of the team again.
    val team = app.teamsOn(server)?.teams?.firstOrNull { it.id == preview?.team }
    val isIn = joining == null && team != null && team.ending == null && team.standing == TeamStanding.APPROVED && !team.isRestoring
    when {
        answer is InviteAnswer.Stuck -> JoinTrouble(place, server, invitation, answer.trouble, place.open::forgetAnswer)
        preview == null -> LoadingPage(place, server)
        team?.updateRequired == true -> JoinTrouble(place, server, invitation, TeamTrouble.UPDATE_REQUIRED, place.open::forgetAnswer)
        isIn -> JoinTrouble(place, server, invitation, TeamTrouble.ALREADY, app.teams::join)
        joining is TeamProgress.Stuck -> JoinTrouble(place, server, invitation, joining.trouble, app.teams::join)
        turningDown is TeamProgress.Stuck -> JoinTrouble(place, server, invitation, turningDown.trouble, app.teams::turnDown)
        turningDown == TeamProgress.Done -> NoticeScreen(
            title = YuyuTeamStrings.t("Team invite"),
            icon = YuyuIcon.Users,
            heading = YuyuTeamStrings.tf("You didn’t join %@", preview.title),
            text = YuyuTeamStrings.t("Nothing changed on this phone."),
            buttons = listOf(closeButton(place)),
            onBack = place.onBack,
        )
        else -> PreviewPage(place, server, preview, joining, turningDown)
    }
}

private val InvitePreview.title: String get() = name.ifBlank { YuyuTeamStrings.t("Unnamed team") }

@Composable
private fun LoadingPage(place: JoinPlace, server: ServerInstance) {
    var isSlow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(SLOW_AFTER_MS)
        isSlow = true
    }
    ServerReviewScaffold(
        title = YuyuTeamStrings.t("Team invite"),
        subtitle = null,
        onBack = place.onBack,
        primaryLabel = YuyuTeamStrings.t("Join team"),
        primaryEnabled = false,
        onPrimary = {},
        secondaryLabel = YuyuTeamStrings.declineInvite,
        secondaryEnabled = false,
    ) { _, _ ->
        ServerLoadingCard(
            if (isSlow) {
                YuyuInstanceStrings.tf("Still connecting to %@…", server.nameInText)
            } else {
                YuyuTeamStrings.t("Loading invite…")
            },
        )
    }
}

@Composable
private fun PreviewPage(
    place: JoinPlace,
    server: ServerInstance,
    preview: InvitePreview,
    joining: TeamProgress?,
    turningDown: TeamProgress?,
) {
    val t = YuyuTeamStrings::t
    val app = place.app
    val inviter = preview.inviter ?: t("The inviter")
    // The buttons take the place of the one that led here, so a double tap must not decide anything.
    val shownAtMs = remember(preview) { SystemClock.uptimeMillis() }
    fun decide(run: () -> Unit) {
        if (SystemClock.uptimeMillis() - shownAtMs >= SETTLE_MS) run()
    }
    val isIdle = joining == null && turningDown == null
    ServerReviewScaffold(
        title = t("Team invite"),
        subtitle = expiryText(preview.expiresAtMs, rememberNow()),
        onBack = place.onBack,
        primaryLabel = t("Join team"),
        primaryEnabled = turningDown == null,
        isBusy = joining != null,
        onPrimary = { if (isIdle) decide(app.teams::join) },
        secondaryLabel = YuyuTeamStrings.declineInvite,
        secondaryEnabled = isIdle,
        onSecondary = { decide(app.teams::turnDown) },
        notes = listOfNotNull(waitingText(joining ?: turningDown, server)),
        wideTwoColumn = true,
    ) { useTwoColumns, _ ->
        JoinHeadline(
            title = YuyuTeamStrings.tf("%@ invited you to %@", inviter, preview.title),
            text = t("Check that you know this person and this server before you decide."),
        )
        val facts: @Composable () -> Unit = { PreviewFacts(server, preview) }
        val afterwards: @Composable () -> Unit = { AfterJoining(inviter) }
        if (useTwoColumns) {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Box(Modifier.weight(1.1f)) { facts() }
                Box(Modifier.weight(1f)) { afterwards() }
            }
        } else {
            facts()
            afterwards()
        }
    }
}

/** What is waited for, where that goes on by itself. */
private fun waitingText(progress: TeamProgress?, server: ServerInstance): String? =
    when ((progress as? TeamProgress.Running)?.waitsFor) {
        TeamWait.SERVER -> YuyuTeamStrings.tf("Can’t reach %@. This picks up once you’re back.", server.nameInText)
        TeamWait.KEYS -> YuyuTeamStrings.t("The team’s keys are updating. You’ll join once that’s done.")
        TeamWait.SIGN_IN, null -> null
    }

private fun expiryText(atMs: Long, nowMs: Long): String {
    val minutes = minutesLeft(atMs, nowMs)
    return when {
        minutes >= 60 -> YuyuTeamStrings.tf("Expires in %@ h", minutes / 60)
        minutes > 1 -> YuyuTeamStrings.tf("Expires in %@ min", minutes)
        else -> YuyuTeamStrings.t("Expiring soon")
    }
}

@Composable
private fun PreviewFacts(server: ServerInstance, preview: InvitePreview) {
    val t = YuyuTeamStrings::t
    SettingsGroupSection {
        FactDetailRow(label = t("Server"), value = server.nameForTeams, monoTag = InstanceOrigin.hostAuthority(server.origin))
        SettingsRowDivider(startIndent = 14.dp)
        preview.inviter?.let { inviter ->
            FactDetailRow(label = t("Invited by"), value = inviter)
            SettingsRowDivider(startIndent = 14.dp)
        }
        preview.project?.let { project ->
            FactDetailRow(label = YuyuTeamStrings.projectToJoin, value = project)
            SettingsRowDivider(startIndent = 14.dp)
        }
        if (!server.isOfficial) FactDetailRow(
            label = t("Who can decrypt"),
            note = t(
                if (preview.facts.isRecoverable) {
                    "Your company can recover it: two people approve, it goes to one chosen device, and it’s always on record."
                } else {
                    "Only members’ devices. Not the server, not your company."
                },
            ),
        )
        CheckLine(preview.isChecked)
    }
}

/** Whether what stands above was compared with something that did not come from the server. */
@Composable
private fun CheckLine(isChecked: Boolean) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 14.dp, end = 14.dp, bottom = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        YuyuIconView(
            icon = if (isChecked) YuyuIcon.CheckCircle else YuyuIcon.Clock,
            size = 15.dp,
            tint = if (isChecked) colors.success else colors.warning,
            modifier = Modifier.padding(top = 1.5.dp),
        )
        Text(
            text = YuyuTeamStrings.t(
                if (isChecked) "Verified against the team record" else "Not checked yet. You’ll confirm it after approval.",
            ),
            style = YuyuType.facts.copy(lineHeight = 18.sp),
            color = colors.ink2,
        )
    }
}

@Composable
private fun AfterJoining(inviter: String) {
    val t = YuyuTeamStrings::t
    val tint = Palette.colors.ink2
    SettingsGroupSection(header = t("After you join"), contentPadding = PaddingValues(14.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            PolicyBulletRow(
                icon = YuyuIcon.Computer,
                iconTint = tint,
                title = t("Your computer is never handed over to anyone"),
                detail = t("Every task waits for your review and confirmation before running on your computer."),
            )
            PolicyBulletRow(
                icon = YuyuIcon.User,
                iconTint = tint,
                title = t("Your own skills, prompts, memory and sessions stay private"),
                detail = t("The team can’t see or change them."),
            )
            PolicyBulletRow(
                icon = YuyuIcon.Key,
                iconTint = tint,
                title = YuyuTeamStrings.tf("Task details unlock once %@ checks your device", inviter),
                detail = t("Until then, only IDs and status are shown."),
            )
        }
    }
}

// What stands in the way.

@Composable
private fun JoinTrouble(
    place: JoinPlace,
    server: ServerInstance,
    invitation: TeamInvitation,
    trouble: TeamTrouble,
    onRetry: () -> Unit,
) {
    val again = TeamPageButton(YuyuTeamStrings.t("Try again"), YuyuButtonStyle.Primary, onClick = onRetry)
    when (trouble) {
        TeamTrouble.UPDATE_REQUIRED -> TeamUpdateScreen(
            app = place.app,
            title = YuyuTeamStrings.t("Team invite"),
            close = closeButton(place),
            onBack = place.onBack,
        )
        TeamTrouble.NOT_ALLOWED -> if (YuyuBrand.TEAM_INSTANCES) UnknownServerPage(place, mayBeOfficial = false)
            else UnsupportedInvite(place)
        TeamTrouble.GONE -> if (YuyuBrand.TEAM_INSTANCES && invitation.to == InvitedTo.Unsaid) {
            JoinNotice(
                place,
                YuyuIcon.Link,
                "Can’t find this invite",
                "Check that you chose the right server. If you did, ask whoever invited you for a new one.",
                TeamPageButton(ServerAction.ChooseServer.label, YuyuButtonStyle.Primary) {
                    place.app.teams.chooseInvitationServer(null)
                },
                closeButton(place),
            )
        } else {
            JoinNotice(
                place,
                YuyuIcon.Link,
                "This invite doesn’t work anymore",
                "It may have expired, been withdrawn or used, or be for another account. Ask whoever invited you for a new one.",
                closeButton(place),
            )
        }
        TeamTrouble.DIFFERENT -> JoinNotice(
            place,
            YuyuIcon.Alert,
            "This invite doesn’t match the team on the server",
            if (server.isOfficial) YuyuTeamStrings.hostedBadLink else "We stopped, and you haven’t joined. Don’t use this link again. Tell whoever invited you and your company’s IT.",
            TeamPageButton(YuyuTeamStrings.t("Got it"), onClick = place.onLeave),
            isAlarming = true,
        )
        TeamTrouble.ALREADY -> {
            val preview = place.open.preview
            JoinNotice(
                place,
                YuyuIcon.Users,
                "You’re already in this team",
                "You don’t need to join again.",
                TeamPageButton(YuyuTeamStrings.tf("Open %@", preview?.title.orEmpty()), YuyuButtonStyle.Primary) {
                    place.onLeave()
                    if (preview != null) place.app.openTeam(server.key, preview.team)
                },
            )
        }
        TeamTrouble.UNREACHABLE -> JoinNotice(
            place,
            YuyuIcon.ServerStack,
            "Can’t reach the server",
            "Check your connection and try again. The invite link is still valid.",
            again,
        )
        TeamTrouble.RESTORING, TeamTrouble.STOPPED, TeamTrouble.TOO_OFTEN, TeamTrouble.STORAGE -> {
            val (heading, text) = trouble.said(server.isOfficial)
            val isWorthTrying = trouble == TeamTrouble.TOO_OFTEN || trouble == TeamTrouble.STORAGE
            JoinNotice(place, YuyuIcon.Alert, heading, text, if (isWorthTrying) again else closeButton(place))
        }
        else -> JoinNotice(
            place,
            YuyuIcon.ServerStack,
            "Something went wrong on the server",
            if (server.isOfficial) YuyuTeamStrings.hostedRetry else "Try again in a bit, and ask IT if it keeps happening.",
            again,
        )
    }
}

private fun closeButton(place: JoinPlace) = TeamPageButton(YuyuStrings.t("Close"), onClick = place.onLeave)

@Composable
private fun UnsupportedInvite(place: JoinPlace) {
    JoinNotice(
        place, YuyuIcon.Link, YuyuTeamStrings.hostedUnsupported,
        "Nothing changed on this phone.", closeButton(place),
    )
}

/** One thing about the invitation, with [heading] and [text] in English. */
@Composable
private fun JoinNotice(
    place: JoinPlace,
    icon: YuyuIcon,
    heading: String,
    text: String,
    vararg buttons: TeamPageButton,
    isAlarming: Boolean = false,
) {
    NoticeScreen(
        title = YuyuTeamStrings.t("Team invite"),
        icon = icon,
        heading = YuyuTeamStrings.t(heading),
        text = YuyuTeamStrings.t(text),
        buttons = buttons.asList(),
        isAlarming = isAlarming,
        onBack = place.onBack,
    )
}

@Composable
private fun JoinHeadline(title: String, text: String? = null) {
    Column(
        modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            text = title,
            style = YuyuType.navTitle.copy(fontSize = 21.sp, lineHeight = 28.sp),
            color = Palette.colors.ink,
            modifier = Modifier.semantics { heading() },
        )
        if (text != null) Text(text = text, style = YuyuType.body, color = Palette.colors.ink2)
    }
}

private const val READ_PAUSE_MS = 5_000L
private const val SLOW_AFTER_MS = 10_000L
private const val SETTLE_MS = 500L
