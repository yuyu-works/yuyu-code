package com.anzhiyu.yuyucode.android.ui.instances

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.ServerReach
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.system.AppUpdateState
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.common.quantizedPingPongPhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.android.ui.teams.beforeTeams
import com.anzhiyu.yuyucode.android.ui.teams.teamsOn
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.TeamReach
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The home of the company server in use while no team there can be shown: how the server is, and the
 * one thing to do about it. With [onlyProblems] it shows nothing while all is well.
 */
@Composable
internal fun CompanyServerHome(
    app: AppModel,
    onNavigate: (AppRoute) -> Unit,
    modifier: Modifier = Modifier,
    onlyProblems: Boolean = false,
) {
    val ui by app.state.collectAsState()
    val account by app.account.status.collectAsState()
    val renewal by app.account.renewal.collectAsState()
    val watch by app.companyServerWatch.collectAsState()
    val signIn by app.companySignIn.collectAsState()
    val server = ui.activeInstance
    val ownSignIn = signIn?.takeIf { it.instanceKey == server.key }
    val condition = ui.activeServerCondition(watch, account, renewal).beforeTeams(app.teamsOn(server))
    val isWell = condition == ServerCondition.Ready || condition == ServerCondition.Connecting
    val endsAtMs = renewal.endsSoonAtMs.takeIf { ownSignIn == null && condition == ServerCondition.Ready }
    if (onlyProblems && ownSignIn == null && isWell) {
        if (endsAtMs != null) CompanySignInEnds(app, server, endsAtMs, modifier)
        return
    }
    if (ownSignIn == null && condition == ServerCondition.Connecting) {
        ServerPageSkeleton(serverName = server.name, modifier = modifier)
        return
    }
    Column(modifier = modifier) {
        if (endsAtMs != null) CompanySignInEnds(app, server, endsAtMs)
        ServerActionPage(
            app = app,
            server = server,
            page = ownSignIn?.let { signInPage(it, server, ui.instancePolicy, isInUse = true) }
                ?: serverPage(condition, server, ui.instancePolicy),
            onNavigate = onNavigate,
            below = { if (ownSignIn != null) BrowserHelp(server, ownSignIn) },
        )
    }
}

/** One quiet line in the last hour before [server] asks for the browser again. */
@Composable
private fun CompanySignInEnds(app: AppModel, server: ServerInstance, atMs: Long, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = signInEndsText(server, atMs),
            style = YuyuType.facts,
            color = Palette.colors.ink3,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = { app.startCompanySignIn(context, server.key) }) {
            Text(text = YuyuInstanceStrings.t("Sign in now"), style = YuyuType.facts, color = Palette.colors.control)
        }
    }
}

/** [CompanyServerHome] as a page of its own, for places with only enough room to name a problem. */
@Composable
fun CompanyServerScreen(app: AppModel, onBack: () -> Unit, onNavigate: (AppRoute) -> Unit) {
    val ui by app.state.collectAsState()
    val isOfficial = ui.activeInstance.isOfficial && !ui.instancePolicy.isLockedDown
    // Whatever was wrong is settled once the teams there are at hand.
    if (isOfficial || app.teamsOn(ui.activeInstance)?.let { it.reach == TeamReach.ANSWERED && it.teams.isNotEmpty() } == true) {
        LaunchedEffect(Unit) { onBack() }
        return
    }
    SettingsLazyPage(title = YuyuInstanceStrings.t("Server"), subtitle = ui.activeInstance.name, onBack = onBack) {
        item(key = "server") { CompanyServerHome(app = app, onNavigate = onNavigate) }
    }
}

/**
 * The company server in use in a few words, for a settings page. The first step of signing in is
 * right here, and anything else opens [CompanyServerScreen].
 */
@Composable
internal fun CompanyServerCard(app: AppModel, onNavigate: (AppRoute) -> Unit) {
    val colors = Palette.colors
    val context = LocalContext.current
    val ui by app.state.collectAsState()
    val account by app.account.status.collectAsState()
    val renewal by app.account.renewal.collectAsState()
    val watch by app.companyServerWatch.collectAsState()
    val signIn by app.companySignIn.collectAsState()
    val server = ui.activeInstance
    val page = signIn?.takeIf { it.instanceKey == server.key }
        ?.let { signInPage(it, server, ui.instancePolicy, isInUse = true) }
        ?: serverPage(ui.activeServerCondition(watch, account, renewal), server, ui.instancePolicy)
    val offersSignIn = page.primary == ServerAction.SignIn
    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = !offersSignIn) { onNavigate(AppRoute.CompanyServer) },
        cornerRadius = 16.dp,
        padding = PaddingValues(14.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ServerPageIcon(page.icon, page.isAlarming)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(text = page.title, style = YuyuType.navTitle.copy(fontSize = 18.sp), color = colors.ink)
                Text(text = page.body, style = YuyuType.facts.copy(fontSize = 13.5.sp), color = colors.ink3)
            }
            if (!offersSignIn) YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
        }
        if (offersSignIn) {
            Spacer(Modifier.height(12.dp))
            YuyuButton(
                text = if (page.isConnecting) YuyuInstanceStrings.t("Connecting…") else ServerAction.SignIn.label,
                icon = YuyuIcon.User,
                onClick = { app.startCompanySignIn(context, server.key) },
                modifier = Modifier.fillMaxWidth(),
                loading = page.isConnecting,
            )
        }
    }
}

/** A [page] about a saved [server] whose buttons do what they say. */
@Composable
internal fun ServerActionPage(
    app: AppModel,
    server: ServerInstance,
    page: ServerPage,
    onNavigate: (AppRoute) -> Unit,
    modifier: Modifier = Modifier,
    /** The user went back to their own computers from here. */
    onLeave: () -> Unit = {},
    below: @Composable () -> Unit = {},
) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    val watch by app.companyServerWatch.collectAsState()
    val signIn by app.companySignIn.collectAsState()
    var isRemoving by remember(server.key) { mutableStateOf(false) }

    fun copy(text: String) {
        clipboard.setText(AnnotatedString(text))
        app.showToast(YuyuStrings.t("Copied"))
    }

    ServerPageView(
        page = page,
        modifier = modifier,
        busyLabel = YuyuInstanceStrings.t("Connecting…")
            .takeIf { signIn == null && watch.isChecking && watch.instanceKey == server.key },
        below = below,
        onUpdateCheck = { app.updater.checkForUpdates(manual = true) },
        updateState = app.updater.state.collectAsState().value,
    ) { action ->
        when (action) {
            ServerAction.SignIn, ServerAction.SignInAgain -> app.startCompanySignIn(context, server.key)
            ServerAction.OpenBrowserAgain -> app.retryCompanySignIn(context)
            ServerAction.TryAgain, ServerAction.CheckAgain ->
                if (signIn != null) app.retryCompanySignIn(context) else app.recheckActiveCompanyServer()
            ServerAction.CancelSignIn, ServerAction.NotNow -> app.cancelCompanySignIn()
            ServerAction.CopyAddress -> signIn?.address?.let(::copy)
            ServerAction.CopyDetails ->
                (watch.reach as? ServerReach.BadCertificate)?.let { copy(it.certificate.copyText()) }
            ServerAction.CheckCertificate -> {
                app.cancelCompanySignIn()
                onNavigate(AppRoute.VerifyServerCertificate(server.key))
            }
            ServerAction.ChooseServer -> onNavigate(AppRoute.Servers)
            ServerAction.AddServer, ServerAction.ChangeAddress -> onNavigate(AppRoute.AddServer())
            ServerAction.RemoveServer -> isRemoving = true
            ServerAction.SignOut -> {
                app.cancelCompanySignIn()
                scope.launch { app.account.signOut() }
            }
            ServerAction.BackToMyComputer -> {
                app.cancelCompanySignIn()
                app.switchInstance(ServerInstance.OFFICIAL_KEY)
                onLeave()
            }
            ServerAction.JoinTeam -> onNavigate(AppRoute.JoinTeam)
            ServerAction.CheckForUpdates -> Unit
        }
    }
    if (isRemoving) RemoveServerDialog(app = app, server = server, onDismiss = { isRemoving = false })
}

/** Lays out [page], where the main button makes way for [busyLabel] while its work is under way. */
@Composable
internal fun ServerPageView(
    page: ServerPage,
    updateState: AppUpdateState,
    onUpdateCheck: () -> Unit,
    modifier: Modifier = Modifier,
    busyLabel: String? = null,
    below: @Composable () -> Unit = {},
    onAction: (ServerAction) -> Unit,
) {
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        AnimatedContent(
            targetState = page,
            contentKey = { it.title },
            transitionSpec = {
                if (animationsOn) {
                    fadeIn(tween(PAGE_FADE_MS)) togetherWith fadeOut(tween(PAGE_FADE_MS)) using
                        SizeTransform(clip = false) { _, _ -> snap() }
                } else {
                    EnterTransition.None togetherWith ExitTransition.None using null
                }
            },
            modifier = Modifier.widthIn(max = 460.dp),
            label = "server_page",
        ) { shown ->
            ServerPageColumn {
                ServerPageIcon(shown.icon, shown.isAlarming)
                Spacer(Modifier.height(16.dp))
                ServerPageTexts(shown)
                Spacer(Modifier.height(24.dp))
                ServerPageButtons(shown, updateState, onUpdateCheck, busyLabel, onAction)
                below()
            }
        }
    }
}

@Composable
private fun ServerPageColumn(content: @Composable () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 24.dp, top = 36.dp, end = 24.dp, bottom = 44.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) { content() }
}

@Composable
private fun ServerPageIcon(icon: YuyuIcon, isAlarming: Boolean) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(48.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(if (isAlarming) colors.dangerTint else colors.subtle),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = 24.dp, tint = if (isAlarming) colors.danger else colors.ink2)
    }
}

@Composable
private fun ServerPageTexts(page: ServerPage) {
    val colors = Palette.colors
    if (page.status != null) {
        Text(text = page.status, style = YuyuType.facts, color = colors.ink3, textAlign = TextAlign.Center)
        Spacer(Modifier.height(4.dp))
    }
    Text(
        text = page.title,
        style = YuyuType.navTitle,
        color = colors.ink,
        textAlign = TextAlign.Center,
        modifier = Modifier.semantics {
            heading()
            liveRegion = LiveRegionMode.Polite
        },
    )
    Spacer(Modifier.height(8.dp))
    Text(text = page.body, style = YuyuType.body, color = colors.ink2, textAlign = TextAlign.Center)
    if (page.note != null) {
        Spacer(Modifier.height(10.dp))
        Text(text = page.note, style = YuyuType.facts, color = colors.ink3, textAlign = TextAlign.Center)
    }
}

@Composable
private fun ServerPageButtons(
    page: ServerPage,
    updateState: AppUpdateState,
    onUpdateCheck: () -> Unit,
    busyLabel: String?,
    onAction: (ServerAction) -> Unit,
) {
    val offersUpdate = page.primary == ServerAction.CheckForUpdates
    val label = when {
        offersUpdate && updateState is AppUpdateState.Checking -> YuyuInstanceStrings.t("Checking…")
        page.isConnecting -> YuyuInstanceStrings.t("Connecting…")
        page.primary == ServerAction.TryAgain || page.primary == ServerAction.CheckAgain -> busyLabel
        else -> null
    }
    if (offersUpdate && updateState is AppUpdateState.UpToDate) {
        Text(
            text = YuyuInstanceStrings.t("Up to date"),
            style = YuyuType.facts,
            color = Palette.colors.ink3,
            modifier = Modifier
                .padding(bottom = 12.dp)
                .semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        page.primary?.let { action ->
            YuyuButton(
                text = label ?: action.label,
                onClick = { if (offersUpdate) onUpdateCheck() else onAction(action) },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp),
                style = when (action) {
                    ServerAction.RemoveServer -> YuyuButtonStyle.Danger
                    // The next step is in the browser, so nothing here asks for attention.
                    ServerAction.OpenBrowserAgain -> YuyuButtonStyle.Subtle
                    else -> YuyuButtonStyle.Primary
                },
                loading = label != null,
                maxLines = 2,
            )
        }
        listOfNotNull(page.secondary, page.tertiary).forEach { action ->
            YuyuButton(
                text = action.label,
                onClick = { onAction(action) },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp),
                style = YuyuButtonStyle.Subtle,
                maxLines = 2,
            )
        }
    }
}

/** Stands in for the page until the server has answered for the first time. */
@Composable
private fun ServerPageSkeleton(serverName: String, modifier: Modifier = Modifier) {
    val colors = Palette.colors
    var isSlow by remember(serverName) { mutableStateOf(false) }
    LaunchedEffect(serverName) {
        delay(SLOW_AFTER_MS)
        isSlow = true
    }
    val timeMs = remember30FpsTimeMsState(active = true)
    val pulse = Modifier.graphicsLayer {
        alpha = 0.45f + 0.45f * quantizedPingPongPhase(elapsedMs = timeMs.value, halfPeriodMs = 900L)
    }
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
        Box(modifier = Modifier.widthIn(max = 460.dp)) {
            ServerPageColumn {
                ServerPageIcon(YuyuIcon.ServerStack, isAlarming = false)
                Spacer(Modifier.height(16.dp))
                Text(
                    text = if (isSlow) {
                        YuyuInstanceStrings.tf("Still connecting to %@…", serverName)
                    } else {
                        YuyuInstanceStrings.t("Connecting…")
                    },
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
                Spacer(Modifier.height(12.dp))
                listOf(0.5f to 18.dp, 0.85f to 14.dp, 0.65f to 14.dp).forEach { (width, height) ->
                    Box(
                        modifier = pulse
                            .padding(bottom = 10.dp)
                            .fillMaxWidth(width)
                            .height(height)
                            .clip(RoundedCornerShape(5.dp))
                            .background(colors.subtle),
                    )
                }
            }
        }
    }
}

/** Asks before a saved [server] is forgotten, and does it. */
@Composable
internal fun RemoveServerDialog(app: AppModel, server: ServerInstance, onDismiss: () -> Unit) {
    val colors = Palette.colors
    val isBusy = app.serverBeingRemoved.collectAsState().value == server.key
    LaunchedEffect(server.key) { app.instanceManager.teamsOf(server)?.load() }
    // As long as it was not read what is kept, there may be keys.
    val hasKeys = app.teamsOn(server)
        ?.let { known -> !known.isLoaded || known.teams.any { it.standing == TeamStanding.APPROVED } } == true
    AlertDialog(
        onDismissRequest = { if (!isBusy) onDismiss() },
        title = {
            Text(
                text = YuyuInstanceStrings.tf("Remove %@?", server.name),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
        },
        text = {
            Text(
                text = if (hasKeys) {
                    YuyuTeamStrings.t(
                        "This phone forgets its certificate, your sign-in and its team keys. To use it again, you’ll add it, sign in and get approved again.",
                    )
                } else {
                    YuyuInstanceStrings.t(
                        "This device forgets its certificate and your sign-in there. Nothing on the server is deleted. To use it again, you’ll add, check and sign in again.",
                    )
                },
                style = YuyuType.body,
                color = colors.ink2,
            )
        },
        confirmButton = {
            TextButton(
                enabled = !isBusy,
                onClick = { app.removeCompanyServer(server.key, onRemoved = onDismiss) },
            ) {
                Text(
                    text = if (isBusy) YuyuStrings.t("Removing…") else YuyuInstanceStrings.t("Remove"),
                    style = YuyuType.button,
                    color = colors.dangerStrong,
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isBusy) {
                Text(YuyuInstanceStrings.t("Cancel"), style = YuyuType.button, color = colors.ink2)
            }
        },
        containerColor = colors.card,
    )
}

private const val PAGE_FADE_MS = 180
private const val SLOW_AFTER_MS = 10_000L
