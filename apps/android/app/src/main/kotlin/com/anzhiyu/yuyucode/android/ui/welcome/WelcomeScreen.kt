package com.anzhiyu.yuyucode.android.ui.welcome
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.common.rememberTopSafeInsetDp
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.R
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.instances.AddCompanyServerScreen
import com.anzhiyu.yuyucode.android.system.YuyuAppIcon
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuBrandIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuSerifFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.ConnectionStatusDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.hosts.AccountPairingModalContent
import com.anzhiyu.yuyucode.android.ui.hosts.rememberDiscoveryConsent
import com.anzhiyu.yuyucode.android.ui.hosts.PairingScreen
import com.anzhiyu.yuyucode.android.ui.hosts.describeAccountPairFailure
import com.anzhiyu.yuyucode.android.ui.hosts.describePairingCodeRoute
import com.anzhiyu.yuyucode.android.ui.hosts.offlineStatus
import com.anzhiyu.yuyucode.android.ui.hosts.ownRelayLinkInPairingHint
import com.anzhiyu.yuyucode.android.ui.hosts.remoteOffNote
import com.anzhiyu.yuyucode.android.ui.main.SecondaryRouteHost
import com.anzhiyu.yuyucode.kit.account.AccountClient
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.NotificationsUpdate
import com.anzhiyu.yuyucode.kit.remote.AccountComputer
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.ShortPairingCode
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

private const val GITHUB_REPO_URL = YuyuBrand.REPOSITORY_URL

private fun downloadClip(url: String): ClipData {
    val label = "${YuyuBrand.shownName(YuyuStrings.isChinese())} ${YuyuStrings.t("Download")}"
    return ClipData.newPlainText(label, url)
}

/**
 * First-run onboarding steps aligned with `g13-system` mobile hi-fi and iOS PR #222.
 * Existing persisted names (`Welcome`, `Computers`, `Notifications`, `PairOrDone`) are preserved
 * so in-progress onboarding restores cleanly across app upgrades.
 */
internal enum class WelcomeStep {
    /** Brand paper-snow welcome stage with language selector and Get started CTA. */
    Welcome,

    /** Step 1: Choose between "With a Kettu account" and "Local". */
    Choose,

    /** Step 2 (account): Sign in via kettu.sh or handle device-limit full state. */
    SignIn,

    /** Step 3 (account): Account computer discovery and one-tap pairing. */
    Computers,

    /** Desktop download / install guidance reachable from Computers or PairOrDone. */
    Install,

    /** Step 4 (account): Notification permission, 4 event toggles, and GitHub Star prompt. */
    Notifications,

    /** Step 2 (local): Direct Wi-Fi / Tailscale local network overview. */
    LocalNetwork,

    /** Step 3 (local) or fallback: Scan QR / paste pairing link, or paired confirmation. */
    PairOrDone,
}

private enum class OnboardingModeChoice {
    Account,
    Local,
}

/**
 * Restores previously saved onboarding steps, stopping before Notifications (which depend on
 * paired computers) and resetting account-only steps if the account is no longer signed in.
 */
private fun restoredSteps(saved: List<String>, status: AccountStatus): List<WelcomeStep> {
    val kept = saved
        .map { name -> WelcomeStep.entries.firstOrNull { it.name == name } ?: return listOf(WelcomeStep.Welcome) }
        .takeWhile { it != WelcomeStep.Notifications }
    if (kept.size < 2 || kept.first() != WelcomeStep.Welcome) return listOf(WelcomeStep.Welcome)
    if (WelcomeStep.Computers in kept && status !is AccountStatus.SignedIn) return listOf(WelcomeStep.Welcome)
    return kept
}

private val EaseOutQuint = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

/**
 * Kettu Android onboarding flow aligned 1:1 with `g13-system` hi-fi screens and iOS PR #222.
 * Features the paper-snow stage, Source Serif 4 titles, localized step pager, Kettu blue toggles,
 * 3x3 DotMatrix loading indicators, and thumb-reachable footer actions.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WelcomeScreen(
    app: AppModel,
    activity: AppCompatActivity,
) {
    // Subscribe to language version so changing the top-right language pill refreshes copy immediately.
    val langVersion = LocalLanguageVersion.current
    val _langGuard = langVersion

    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val resumedSignIn by app.resumedSignIn.collectAsState()
    val companySignIn by app.companySignIn.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var backStack by remember { mutableStateOf(restoredSteps(app.savedOnboardingSteps(), app.account.status.value)) }
    val step = backStack.last()

    var selectedMode by remember {
        mutableStateOf(if (ui.localMode) OnboardingModeChoice.Local else OnboardingModeChoice.Account)
    }
    var signInError by remember { mutableStateOf<String?>(null) }
    var deviceLimitHit by remember { mutableStateOf(false) }

    // Account computers discovery & one-tap pairing state
    var accountComputers by remember { mutableStateOf<List<AccountComputer>?>(null) }
    var activeAccountPair by remember { mutableStateOf<AccountHost?>(null) }
    var accountPairError by remember { mutableStateOf<String?>(null) }
    var computersError by remember { mutableStateOf(false) }
    var computersRefreshTick by remember { mutableIntStateOf(0) }

    // Full-screen camera QR scanner state
    var scannerVisible by remember { mutableStateOf(false) }
    var scannerSubmission by remember { mutableStateOf<String?>(null) }
    var scannerOpens by remember { mutableIntStateOf(0) }
    var addCompanyServerVisible by remember { mutableStateOf(false) }

    // Notifications step preferences (4 switches matching g13-system/notify.html)
    var notifyPermissions by remember { mutableStateOf(true) }
    var notifyTurnEnded by remember { mutableStateOf(true) }
    var notifyErrors by remember { mutableStateOf(true) }
    var notifyLive by remember { mutableStateOf(app.notifications.liveUpdatesEnabled) }
    var notifPermissionGranted by remember { mutableStateOf(app.notifications.hasPermission()) }

    // Pairing link manual entry state
    var pairingInput by remember { mutableStateOf("") }
    var pairingError by remember { mutableStateOf<String?>(null) }

    fun openScanner(submittedCode: String? = null) {
        scannerSubmission = submittedCode
        scannerOpens++
        scannerVisible = true
    }

    fun openGitHubStar() {
        app.dismissStar()
        openExternalUrl(activity, GITHUB_REPO_URL, inAppTab = true)
    }

    fun applyNotificationChoicesToHosts() {
        val update = NotificationsUpdate(
            permission = notifyPermissions,
            turnEnded = notifyTurnEnded,
            errors = notifyErrors,
        )
        val hosts = ui.hosts
        if (hosts.isEmpty()) return
        scope.launch {
            hosts.forEach { host ->
                val remote = host.remote ?: return@forEach
                val result = runCatching { remote.setNotifications(update) }.getOrNull()
                if (result != null) {
                    host.rememberNotificationChoices(result.choices)
                } else {
                    host.rememberNotificationChoices(
                        NotificationChoices(
                            permission = notifyPermissions,
                            turnEnded = notifyTurnEnded,
                            errors = notifyErrors,
                        ),
                    )
                }
            }
        }
    }

    fun push(next: WelcomeStep) {
        if (backStack.lastOrNull() != next) {
            backStack = backStack + next
        }
    }

    fun pop() {
        if (backStack.size > 1) {
            backStack = backStack.dropLast(1)
        }
    }

    // Android 13+ POST_NOTIFICATIONS permission launcher
    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        notifPermissionGranted = granted
        app.notifications.liveUpdatesEnabled = notifyLive
        applyNotificationChoicesToHosts()
        if (ui.hosts.isNotEmpty()) {
            app.finishWelcome()
        } else {
            push(WelcomeStep.PairOrDone)
        }
    }

    BackHandler(enabled = addCompanyServerVisible) {
        addCompanyServerVisible = false
    }

    BackHandler(enabled = !addCompanyServerVisible && scannerVisible) {
        scannerVisible = false
        scannerSubmission = null
    }

    BackHandler(enabled = !addCompanyServerVisible && !scannerVisible && backStack.size > 1) {
        pop()
    }

    LaunchedEffect(backStack) {
        app.saveOnboardingSteps(backStack.map { it.name })
    }

    fun signedIn(result: AccountStatus) {
        when (result) {
            is AccountStatus.SignedIn -> {
                app.setLocalMode(false)
                deviceLimitHit = false
                signInError = null
                push(WelcomeStep.Computers)
            }
            is AccountStatus.SignedOut -> {
                when (result.failure) {
                    SignInFailure.DEVICE_LIMIT -> {
                        deviceLimitHit = true
                        if (step != WelcomeStep.SignIn) push(WelcomeStep.SignIn)
                    }
                    null -> Unit
                    else -> {
                        signInError = YuyuStrings.t("Couldn't sign in. Please try again.")
                        if (step != WelcomeStep.SignIn) push(WelcomeStep.SignIn)
                    }
                }
            }
            AccountStatus.SigningIn -> Unit
        }
    }

    // Resume an OAuth sign-in if Android recreated the process while the browser tab was open.
    LaunchedEffect(resumedSignIn) {
        val result = resumedSignIn ?: return@LaunchedEffect
        app.consumeResumedSignIn()
        if (step == WelcomeStep.Welcome || step == WelcomeStep.Choose || step == WelcomeStep.SignIn) {
            signedIn(result)
        }
    }

    LaunchedEffect(ui.scannerRequest) {
        val request = ui.scannerRequest ?: return@LaunchedEffect
        if (app.consumeScannerRequest(request)) openScanner()
    }

    // Poll account computers on Computers or Install (account mode), matching iOS OnboardingInstall.watch().
    LaunchedEffect(step, accountStatus, computersRefreshTick, ui.hosts.size, scannerVisible) {
        val shouldPoll = step == WelcomeStep.Computers || (step == WelcomeStep.Install && !ui.localMode)
        if (!shouldPoll || accountStatus is AccountStatus.SigningIn) return@LaunchedEffect
        if (accountStatus !is AccountStatus.SignedIn) {
            if (step == WelcomeStep.Computers && !scannerVisible) {
                backStack = listOf(WelcomeStep.Welcome)
            }
            return@LaunchedEffect
        }
        computersError = false
        while (isActive) {
            val read = app.accountComputers()
            if (read != null) {
                accountComputers = read.rows
                computersError = false
            } else if (accountComputers == null) {
                computersError = true
            }
            if (accountComputers.isNullOrEmpty()) {
                delay(4_000L)
            } else {
                break
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Top paper-snow stage sized per step to keep body + footer thumb-reachable
            // while reserving top clearance below the floating back button on narrow screens.
            val topSafeInset = rememberTopSafeInsetDp()
            val hasAccountComputers = accountComputers == null || accountComputers!!.isNotEmpty()
            val stageHeight = welcomeStageHeightDp(
                step = step,
                topSafeInset = topSafeInset,
                hasAccountComputers = hasAccountComputers,
                hasPairedHosts = ui.hosts.isNotEmpty(),
            )
            AnimatedContent(
                targetState = step,
                transitionSpec = {
                    fadeIn(tween(380)) togetherWith fadeOut(tween(220))
                },
                label = "onboardingStage",
            ) { currentStep ->
                val reserveBackClearance = currentStep != WelcomeStep.Welcome &&
                    !(currentStep == WelcomeStep.PairOrDone && ui.hosts.isNotEmpty())
                OnboardingSnowStage(
                    height = stageHeight,
                    showNearHill = currentStep == WelcomeStep.Welcome ||
                        currentStep == WelcomeStep.Choose ||
                        currentStep == WelcomeStep.Computers ||
                        (currentStep == WelcomeStep.PairOrDone && ui.hosts.isNotEmpty()),
                    reserveBackButtonClearance = reserveBackClearance,
                ) {
                    when (currentStep) {
                        WelcomeStep.Welcome -> WelcomeStageArt()
                        WelcomeStep.Choose -> ChooseStageArt()
                        WelcomeStep.SignIn -> SignInStageArt(deviceLimitHit = deviceLimitHit)
                        WelcomeStep.Computers -> ComputersStageArt(
                            hasComputers = !accountComputers.isNullOrEmpty() || ui.hosts.isNotEmpty(),
                        )
                        WelcomeStep.Install -> ComputersStageArt(hasComputers = false)
                        WelcomeStep.Notifications -> NotificationsStageArt()
                        WelcomeStep.LocalNetwork -> LocalNetworkStageArt()
                        WelcomeStep.PairOrDone -> PairStageArt(paired = ui.hosts.isNotEmpty())
                    }
                }
            }

            // Body & footer content with smooth upward rise
            AnimatedContent(
                targetState = step,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                transitionSpec = {
                    (fadeIn(tween(420, easing = EaseOutQuint)) +
                        slideInVertically(tween(420, easing = EaseOutQuint)) { it / 16 })
                        .togetherWith(fadeOut(tween(160)))
                },
                label = "onboardingContent",
            ) { currentStep ->
                when (currentStep) {
                    WelcomeStep.Welcome -> WelcomeStepLandingContent(
                        onGetStarted = { push(WelcomeStep.Choose) },
                        onDemoClick = if (BuildConfig.DEBUG) {
                            { app.loadDemoHostIfEmpty() }
                        } else {
                            null
                        },
                    )

                    WelcomeStep.Choose -> WelcomeStepChooseMode(
                        selected = selectedMode,
                        onSelect = { selectedMode = it },
                        onContinue = {
                            when (selectedMode) {
                                OnboardingModeChoice.Account -> {
                                    app.setLocalMode(false)
                                    if (accountStatus is AccountStatus.SignedIn) {
                                        push(WelcomeStep.Computers)
                                    } else {
                                        push(WelcomeStep.SignIn)
                                    }
                                }
                                OnboardingModeChoice.Local -> {
                                    app.setLocalMode(true)
                                    push(WelcomeStep.LocalNetwork)
                                }
                            }
                        },
                        onAddCompanyServer = if (YuyuBrand.TEAM_INSTANCES) {
                            { addCompanyServerVisible = true }
                        } else {
                            null
                        },
                    )

                    WelcomeStep.SignIn -> WelcomeStepSignIn(
                        signingIn = accountStatus is AccountStatus.SigningIn,
                        deviceLimitHit = deviceLimitHit,
                        signInError = signInError,
                        onSignIn = {
                            signInError = null
                            deviceLimitHit = false
                            scope.launch { signedIn(app.signInWithBrowser(activity)) }
                        },
                        onCancelSignIn = {
                            signInError = null
                            cancelWelcomeSignIn(
                                cancelPendingOAuth = app::cancelPendingOAuth,
                                cancelAccountSignIn = { scope.launch { app.account.cancelSignIn() } },
                            )
                        },
                        onManageDevices = {
                            openExternalUrl(activity, app.account.page("/account/devices/"), inAppTab = true)
                        },
                        onUseLocalInstead = {
                            deviceLimitHit = false
                            signInError = null
                            selectedMode = OnboardingModeChoice.Local
                            app.setLocalMode(true)
                            push(WelcomeStep.LocalNetwork)
                        },
                    )

                    WelcomeStep.Computers -> WelcomeStepComputers(
                        email = (accountStatus as? AccountStatus.SignedIn)?.account?.profile?.email,
                        computers = accountComputers,
                        failed = computersError,
                        pairError = accountPairError,
                        downloadUrl = app.account.page("/download/"),
                        onRetry = {
                            accountComputers = null
                            computersError = false
                            accountPairError = null
                            computersRefreshTick++
                        },
                        onPairComputer = { host ->
                            accountPairError = null
                            activeAccountPair = host
                        },
                        onOpenPairing = { openScanner() },
                        onOpenInstall = { push(WelcomeStep.Install) },
                        onContinue = { push(WelcomeStep.Notifications) },
                        onSkip = { app.finishWelcome() },
                    )

                    WelcomeStep.Install -> WelcomeStepInstall(
                        localMode = ui.localMode,
                        email = (accountStatus as? AccountStatus.SignedIn)?.account?.profile?.email,
                        downloadUrl = app.account.page("/download/"),
                        onInstalled = { pop() },
                        onSkip = { app.finishWelcome() },
                    )

                    WelcomeStep.Notifications -> WelcomeStepNotifications(
                        notifyPermissions = notifyPermissions,
                        onNotifyPermissionsChange = { notifyPermissions = it },
                        notifyTurnEnded = notifyTurnEnded,
                        onNotifyTurnEndedChange = { notifyTurnEnded = it },
                        notifyErrors = notifyErrors,
                        onNotifyErrorsChange = { notifyErrors = it },
                        liveOn = notifyLive,
                        onLiveChange = { notifyLive = it },
                        permissionGranted = notifPermissionGranted,
                        hasPairedHost = ui.hosts.isNotEmpty(),
                        showGitHubStar = !ui.starDismissed,
                        onOpenGitHubStar = ::openGitHubStar,
                        onEnableNotifications = {
                            app.notifications.liveUpdatesEnabled = notifyLive
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !app.notifications.hasPermission()) {
                                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                            } else {
                                applyNotificationChoicesToHosts()
                                if (ui.hosts.isNotEmpty()) {
                                    app.finishWelcome()
                                } else {
                                    push(WelcomeStep.PairOrDone)
                                }
                            }
                        },
                        onNotNow = {
                            app.notifications.liveUpdatesEnabled = false
                            if (ui.hosts.isNotEmpty()) {
                                app.finishWelcome()
                            } else {
                                push(WelcomeStep.PairOrDone)
                            }
                        },
                    )

                    WelcomeStep.LocalNetwork -> WelcomeStepLocalNetwork(
                        onContinue = { push(WelcomeStep.PairOrDone) },
                    )

                    WelcomeStep.PairOrDone -> WelcomeStepPairOrDone(
                        localMode = ui.localMode,
                        pairedCount = ui.hosts.size,
                        pairedNames = ui.hosts.map { it.state.value.name },
                        rawCode = pairingInput,
                        onRawCodeChange = {
                            pairingInput = it
                            pairingError = null
                        },
                        errorText = pairingError,
                        showGitHubStar = !ui.starDismissed,
                        onOpenGitHubStar = ::openGitHubStar,
                        onScanQr = { openScanner() },
                        onPair = {
                            val trimmed = pairingInput.trim()
                            val validLink = PairingCode.parseLink(trimmed) != null || PairingCode.parseFragment(trimmed) != null
                            val validShortCode = ShortPairingCode.normalize(trimmed) != null
                            if (!validLink && !validShortCode) {
                                pairingError = if (OwnRelay.parse(trimmed)?.key != null) {
                                    ownRelayLinkInPairingHint()
                                } else {
                                    YuyuStrings.t("Not a valid Kettu pairing code")
                                }
                                return@WelcomeStepPairOrDone
                            }
                            pairingError = null
                            openScanner(trimmed)
                        },
                        onOpenInstall = { push(WelcomeStep.Install) },
                        onGetStarted = { app.finishWelcome() },
                    )
                }
            }
        }

        // Top-left back button on steps after Welcome (hidden while full-screen scanner is open)
        if (backStack.size > 1 && !scannerVisible && !(step == WelcomeStep.PairOrDone && ui.hosts.isNotEmpty())) {
            WelcomeBackButton(
                onClick = ::pop,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .topSafeInsetPadding()
                    .padding(start = 16.dp, top = 8.dp),
            )
        }

        // Top-right language selector pill on the landing step
        if (step == WelcomeStep.Welcome && !scannerVisible) {
            WelcomeLanguagePill(
                currentLocale = ui.language,
                onSelect = { app.setLanguage(it) },
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .topSafeInsetPadding()
                    .padding(end = 16.dp, top = 8.dp),
            )
        }

        // Full-screen company server setup flow (only reachable when TEAM_INSTANCES is enabled)
        if (app.acceptsTeamInvite && app.teams.invitation.isOverWelcome) {
            OpenedInvitation(app, activity)
        } else if (YuyuBrand.TEAM_INSTANCES && (addCompanyServerVisible || companySignIn != null)) {
            AddCompanyServerScreen(app = app, onBack = { addCompanyServerVisible = false })
        }

        // Full-screen QR scanner & link connector
        if (scannerVisible) {
            key(scannerOpens) {
                PairingScreen(
                    app = app,
                    activity = activity,
                    submittedCode = scannerSubmission,
                    onBack = {
                        scannerVisible = false
                        scannerSubmission = null
                    },
                    onNavigate = {
                        scannerVisible = false
                        scannerSubmission = null
                    },
                    onPaired = {
                        scannerVisible = false
                        scannerSubmission = null
                        pairingInput = ""
                        pairingError = null
                        if (step == WelcomeStep.Welcome) app.finishWelcome()
                    },
                )
            }
        }

        // Same-account 6-digit verification modal
        activeAccountPair?.let { targetHost ->
            val consent = rememberDiscoveryConsent(app, listOf(targetHost)) { activeAccountPair = null } ?: return@let
            ModalBottomSheet(
                onDismissRequest = {
                    app.externalPairing.close(consent)
                    activeAccountPair = null
                },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = colors.card,
            ) {
                AccountPairingModalContent(
                    consent = consent,
                    app = app,
                    target = targetHost,
                    accountId = (accountStatus as? AccountStatus.SignedIn)?.account?.profile?.id,
                    onPaired = { known ->
                        activeAccountPair = null
                        accountPairError = null
                        app.showToast(YuyuStrings.tf("%@ is added", known.name))
                    },
                    onFailed = { failure ->
                        activeAccountPair = null
                        if (failure != null) {
                            accountPairError = describeAccountPairFailure(targetHost.name, failure)
                        }
                    },
                )
            }
        }
    }
}

/** The invitation to a team that was opened before the app is set up, with the pages that lead to its server. */
@Composable
private fun OpenedInvitation(app: AppModel, activity: AppCompatActivity) {
    var above by remember { mutableStateOf(emptyList<AppRoute>()) }
    fun goBack() {
        if (above.isEmpty()) app.teams.invitation.isOverWelcome = false else above = above.dropLast(1)
    }
    BackHandler(onBack = ::goBack)
    // Nothing gets through to the step underneath.
    Box(modifier = Modifier.fillMaxSize().pointerInput(Unit) {}) {
        SecondaryRouteHost(
            app = app,
            route = above.lastOrNull() ?: AppRoute.JoinTeam,
            activity = activity,
            onBack = ::goBack,
            onNavigate = { above = above + it },
        )
    }
}

internal val WELCOME_BACK_BUTTON_CLEARANCE_DP = 56.dp

internal fun welcomeStageHeightDp(
    step: WelcomeStep,
    topSafeInset: Dp,
    hasAccountComputers: Boolean,
    hasPairedHosts: Boolean,
): Dp {
    if (step == WelcomeStep.Welcome) return 340.dp
    val showBackClearance = !(step == WelcomeStep.PairOrDone && hasPairedHosts)
    val baseArtHeight = when (step) {
        WelcomeStep.Welcome -> 340.dp
        WelcomeStep.Choose -> 150.dp
        WelcomeStep.SignIn -> 168.dp
        WelcomeStep.Computers -> if (hasAccountComputers) 148.dp else 172.dp
        WelcomeStep.Install -> 172.dp
        WelcomeStep.Notifications -> 174.dp
        WelcomeStep.LocalNetwork -> 160.dp
        WelcomeStep.PairOrDone -> if (hasPairedHosts) 190.dp else 172.dp
    }
    return if (showBackClearance) {
        topSafeInset + WELCOME_BACK_BUTTON_CLEARANCE_DP + baseArtHeight
    } else {
        topSafeInset + baseArtHeight
    }
}

@Composable
internal fun WelcomeBackButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val backLabel = YuyuStrings.t("Back")
    Box(
        modifier = modifier
            .size(38.dp)
            .clip(CircleShape)
            .background(colors.card.copy(alpha = 0.86f))
            .border(0.5.dp, colors.line, CircleShape)
            .semantics(mergeDescendants = true) { contentDescription = backLabel }
            .clickable(onClickLabel = backLabel, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = YuyuIcon.Back, size = 18.dp, tint = colors.ink)
    }
}

/** Paper-snow stage backdrop: sky gradient + three snow dot grids + far/near hills. */
@Composable
internal fun OnboardingSnowStage(
    height: Dp,
    showNearHill: Boolean,
    reserveBackButtonClearance: Boolean = false,
    content: @Composable BoxScope.() -> Unit,
) {
    val colors = Palette.colors
    val sky = if (colors.isDark) Color(0xFF1F2A3D) else Color(0xFFE8F0FC)
    val midSky = if (colors.isDark) Color(0xFF1A2230) else Color(0xFFF0F5FD)
    val page = colors.app
    val farHillA = if (colors.isDark) Color(0xFF1B2332) else Color(0xFFF2F6FD)
    val farHillB = if (colors.isDark) Color(0xFF171D28) else Color(0xFFF6F9FE)

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(height)
            .background(
                Brush.verticalGradient(
                    0f to sky,
                    0.7f to midSky,
                    1f to page,
                ),
            ),
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val grids = listOf(
                Triple(61.dp.toPx() to 67.dp.toPx(), 7.dp.toPx() to 12.dp.toPx(), 1.6.dp.toPx() to 0.85f),
                Triple(37.dp.toPx() to 41.dp.toPx(), 23.dp.toPx() to 5.dp.toPx(), 1.2.dp.toPx() to 0.65f),
                Triple(113.dp.toPx() to 97.dp.toPx(), 50.dp.toPx() to 40.dp.toPx(), 2.2.dp.toPx() to 0.78f),
            )
            for ((stepPair, originPair, stylePair) in grids) {
                var y = originPair.second + stepPair.second / 2f
                while (y < h) {
                    var x = originPair.first + stepPair.first / 2f
                    while (x < w) {
                        drawCircle(
                            color = Color.White.copy(alpha = stylePair.second),
                            radius = stylePair.first,
                            center = Offset(x, y),
                        )
                        x += stepPair.first
                    }
                    y += stepPair.second
                }
            }
            drawOval(
                color = farHillA,
                topLeft = Offset(-w * 0.45f, h - 84.dp.toPx()),
                size = Size(w * 1.15f, 160.dp.toPx()),
            )
            drawOval(
                color = farHillB,
                topLeft = Offset(w * 0.25f, h - 98.dp.toPx()),
                size = Size(w * 1.15f, 180.dp.toPx()),
            )
            if (showNearHill) {
                drawOval(
                    color = page,
                    topLeft = Offset(-w * 0.22f, h - 68.dp.toPx()),
                    size = Size(w * 1.44f, 170.dp.toPx()),
                )
            }
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .then(
                    if (reserveBackButtonClearance) {
                        Modifier
                            .topSafeInsetPadding()
                            .padding(top = WELCOME_BACK_BUTTON_CLEARANCE_DP)
                    } else {
                        Modifier
                    },
                ),
            content = content,
        )

        if (!showNearHill) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(42.dp)
                    .background(Brush.verticalGradient(listOf(Color.Transparent, page))),
            )
        }
    }
}

/** Welcome landing illustration: fox mascot + greeting bubble + 6 floating agent tiles. */
@Composable
private fun BoxScope.WelcomeStageArt() {
    val colors = Palette.colors
    FloatingAgentTile("claude-code", -6f, Modifier.align(Alignment.TopStart).padding(start = 26.dp, top = 88.dp))
    FloatingAgentTile("codex", 5f, Modifier.align(Alignment.TopEnd).padding(end = 26.dp, top = 112.dp))
    FloatingAgentTile("opencode", 4f, Modifier.align(Alignment.CenterStart).padding(start = 18.dp, top = 40.dp))
    FloatingAgentTile("copilot", -5f, Modifier.align(Alignment.CenterEnd).padding(end = 20.dp, top = 56.dp))
    FloatingAgentTile("gemini", -3f, Modifier.align(Alignment.BottomStart).padding(start = 34.dp, bottom = 32.dp))
    FloatingAgentTile("pi", 6f, Modifier.align(Alignment.BottomEnd).padding(end = 34.dp, bottom = 32.dp))

    Image(
        painter = painterResource(id = R.drawable.onboarding_fox),
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(bottom = 14.dp)
            .size(196.dp),
    )

    Surface(
        shape = RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp, bottomEnd = 14.dp, bottomStart = 4.dp),
        color = colors.card,
        shadowElevation = 6.dp,
        modifier = Modifier
            .align(Alignment.Center)
            .offset(x = 76.dp, y = (-30).dp)
            .border(
                0.5.dp,
                colors.line,
                RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp, bottomEnd = 14.dp, bottomStart = 4.dp),
            ),
    ) {
        Text(
            text = YuyuStrings.t("Hi, I'm Kettu"),
            style = YuyuType.buttonSmall,
            color = colors.ink,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        )
    }
}

/** Choose-mode stage art: compact fox flanked by laptop and server tiles (`g13-system/choose.html`). */
@Composable
private fun BoxScope.ChooseStageArt() {
    FloatingIconTile(YuyuIcon.Laptop, -6f, Modifier.align(Alignment.BottomStart).padding(start = 38.dp, bottom = 26.dp))
    FloatingIconTile(YuyuIcon.Server, 5f, Modifier.align(Alignment.BottomEnd).padding(end = 38.dp, bottom = 34.dp))
    Image(
        painter = painterResource(id = R.drawable.onboarding_fox),
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(bottom = 8.dp)
            .size(124.dp),
    )
}

/** Sign-in / devices-full stage art: tilted `kettu.sh` browser sheet (`signin.html` & `devices-full.html`). */
@Composable
internal fun BoxScope.SignInStageArt(deviceLimitHit: Boolean) {
    val colors = Palette.colors
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = colors.card,
        shadowElevation = 10.dp,
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(horizontal = 24.dp)
            .padding(bottom = 6.dp)
            .widthIn(max = 216.dp)
            .fillMaxWidth()
            .border(0.5.dp, colors.line, RoundedCornerShape(16.dp)),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier
                    .clip(CircleShape)
                    .background(colors.subtle)
                    .padding(horizontal = 10.dp, vertical = 3.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Lock, size = 10.dp, tint = colors.ink3)
                Text(
                    text = if (deviceLimitHit) YuyuBrand.sitePage("/account", YuyuStrings.isChinese()) else YuyuBrand.HOST,
                    style = YuyuType.tag,
                    color = colors.ink3,
                )
            }
            if (deviceLimitHit) {
                listOf(YuyuIcon.Phone, YuyuIcon.Tablet, YuyuIcon.Laptop).forEachIndexed { idx, icon ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(24.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(colors.subtle),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = icon, size = 13.dp, tint = colors.ink2)
                        }
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(6.dp)
                                .clip(CircleShape)
                                .background(colors.lineStrong),
                        )
                        Box(
                            modifier = Modifier
                                .size(width = 24.dp, height = 12.dp)
                                .clip(CircleShape)
                                .background(if (idx == 0) colors.dangerTint else colors.subtle),
                        )
                    }
                }
            } else {
                YuyuBrandIcon(size = 28.dp, appIcon = YuyuAppIcon.Default, elevated = false)
                Box(
                    modifier = Modifier
                        .width(120.dp)
                        .height(6.dp)
                        .clip(CircleShape)
                        .background(colors.ink.copy(alpha = 0.45f)),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    listOf(YuyuIcon.Github, YuyuIcon.Google, YuyuIcon.Mail).forEach { icon ->
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .background(colors.subtle),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = icon, size = 14.dp, tint = colors.ink2)
                        }
                    }
                }
            }
        }
    }
}

/** Local-network stage art: computer window + phone + Wi-Fi tile (`g13-system/local-net.html`). */
@Composable
private fun BoxScope.LocalNetworkStageArt() {
    val colors = Palette.colors
    Canvas(modifier = Modifier.fillMaxSize()) {
        val dash = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 6.dp.toPx()))
        val cx = size.width / 2f
        val topY = size.height * 0.44f
        val bottomY = size.height * 0.68f
        drawLine(
            color = colors.control,
            start = Offset(cx - 10.dp.toPx(), topY),
            end = Offset(cx - 58.dp.toPx(), bottomY),
            strokeWidth = 1.6.dp.toPx(),
            cap = StrokeCap.Round,
            pathEffect = dash,
        )
        drawLine(
            color = colors.control,
            start = Offset(cx + 10.dp.toPx(), topY),
            end = Offset(cx + 58.dp.toPx(), bottomY),
            strokeWidth = 1.6.dp.toPx(),
            cap = StrokeCap.Round,
            pathEffect = dash,
        )
    }
    Column(
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(bottom = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Box(
            modifier = Modifier
                .size(46.dp)
                .shadow(6.dp, CircleShape)
                .clip(CircleShape)
                .background(colors.card)
                .border(0.5.dp, colors.line, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Wifi, size = 21.dp, tint = colors.ink2)
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(56.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FloatingIconTile(YuyuIcon.Computer, -4f)
            FloatingIconTile(YuyuIcon.Phone, 4f)
        }
    }
}

@Composable
private fun FloatingIconTile(
    icon: YuyuIcon,
    angle: Float,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier = modifier
            .rotate(angle)
            .shadow(8.dp, shape, ambientColor = Color(0x331E325A), spotColor = Color(0x331E325A))
            .size(48.dp)
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.line, shape),
        contentAlignment = Alignment.Center,
    ) {
        YuyuIconView(icon = icon, size = 22.dp, tint = colors.ink)
    }
}

@Composable
private fun FloatingAgentTile(
    agentId: String,
    angle: Float,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier = modifier
            .rotate(angle)
            .shadow(8.dp, shape, ambientColor = Color(0x331E325A), spotColor = Color(0x331E325A))
            .size(46.dp)
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.line, shape),
        contentAlignment = Alignment.Center,
    ) {
        AgentMark(agentId = agentId, size = 24.dp)
    }
}

/** Computers / Install stage art: connected computer icons or tilted `kettu.sh/download` card. */
@Composable
internal fun BoxScope.ComputersStageArt(hasComputers: Boolean) {
    val colors = Palette.colors
    if (hasComputers) {
        Column(
            modifier = Modifier.align(Alignment.Center),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            YuyuBrandIcon(
                size = 46.dp,
                appIcon = YuyuAppIcon.Default,
                elevated = true,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                ComputerStageTile(system = "Linux", dotState = HostLinkVisual.Online)
                ComputerStageTile(system = "macOS", dotState = HostLinkVisual.Connecting)
                ComputerStageTile(system = "Windows", dotState = HostLinkVisual.Offline)
            }
        }
    } else {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = colors.card,
            shadowElevation = 10.dp,
            modifier = Modifier
                .align(Alignment.Center)
                .padding(horizontal = 24.dp)
                .rotate(-3f)
                .widthIn(max = 220.dp)
                .fillMaxWidth()
                .border(0.5.dp, colors.line, RoundedCornerShape(16.dp)),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Lock, size = 10.dp, tint = colors.ink3)
                    Text(text = YuyuBrand.sitePage("/download", YuyuStrings.isChinese()), style = YuyuType.tag, color = colors.ink3)
                }
                Spacer(Modifier.height(10.dp))
                Image(
                    painter = painterResource(id = R.drawable.onboarding_site_fox),
                    contentDescription = null,
                    modifier = Modifier.size(28.dp),
                )
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .width(120.dp)
                        .height(8.dp)
                        .clip(CircleShape)
                        .background(colors.ink.copy(alpha = 0.5f)),
                )
                Spacer(Modifier.height(12.dp))
                Box(
                    modifier = Modifier
                        .width(140.dp)
                        .height(26.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(colors.inkFill),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Download, size = 14.dp, tint = colors.onFill)
                }
            }
        }
    }
}

@Composable
private fun ComputerStageTile(system: String, dotState: HostLinkVisual) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(13.dp)
    Box {
        Box(
            modifier = Modifier
                .size(46.dp)
                .shadow(6.dp, shape)
                .clip(shape)
                .background(colors.card)
                .border(0.5.dp, colors.line, shape),
            contentAlignment = Alignment.Center,
        ) {
            HostSystemIcon(system = system, size = 20.dp, tint = colors.ink2)
        }
        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .offset(x = 3.dp, y = 3.dp)
                .clip(CircleShape)
                .background(colors.card),
        ) {
            ConnectionStatusDot(state = dotState, size = 7.dp)
        }
    }
}

/**
 * Notifications stage art aligned with `g13-system/notify.html` and iOS PR #222 (height 200 dp):
 * compact lock-screen phone frame with Deny (left) and Kettu blue Allow (right) actions.
 */
@Composable
private fun BoxScope.NotificationsStageArt() {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .width(210.dp)
            .height(166.dp)
            .clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
            .background(Color(0xFF16181D))
            .padding(start = 7.dp, end = 7.dp, top = 7.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .clip(RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp))
                .background(
                    Brush.verticalGradient(listOf(Color(0xFFC9D7EE), Color(0xFFE9EEF8))),
                )
                .padding(horizontal = 10.dp, vertical = 9.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .width(52.dp)
                    .height(12.dp)
                    .clip(CircleShape)
                    .background(Color.Black),
            )
            Spacer(Modifier.height(10.dp))
            Box(
                modifier = Modifier
                    .width(78.dp)
                    .height(18.dp)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.85f)),
            )
            Spacer(Modifier.height(10.dp))
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = Color.White.copy(alpha = 0.94f),
                shadowElevation = 6.dp,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(9.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuBrandIcon(
                            size = 20.dp,
                            appIcon = YuyuAppIcon.Default,
                            elevated = false,
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Box(
                                Modifier
                                    .width(86.dp)
                                    .height(5.dp)
                                    .clip(CircleShape)
                                    .background(Color.Black.copy(alpha = 0.72f)),
                            )
                            Box(
                                Modifier
                                    .width(60.dp)
                                    .height(5.dp)
                                    .clip(CircleShape)
                                    .background(Color.Black.copy(alpha = 0.22f)),
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        // Deny first (left)
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(22.dp)
                                .clip(RoundedCornerShape(7.dp))
                                .background(Color.Black.copy(alpha = 0.06f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Close, size = 12.dp, tint = colors.dangerStrong)
                        }
                        // Allow once second (right, Kettu blue tint)
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(22.dp)
                                .clip(RoundedCornerShape(7.dp))
                                .background(colors.control.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = colors.primaryInk)
                        }
                    }
                }
            }
        }
    }
}

/** Pairing stage art: desktop QR window with `Settings › Remote access › Add device`, or paired fox. */
@Composable
internal fun BoxScope.PairStageArt(paired: Boolean) {
    val colors = Palette.colors
    if (paired) {
        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Image(
                painter = painterResource(id = R.drawable.onboarding_fox_looking_up),
                contentDescription = null,
                modifier = Modifier.size(144.dp),
            )
            Box {
                val shape = RoundedCornerShape(18.dp)
                Box(
                    modifier = Modifier
                        .rotate(6f)
                        .shadow(8.dp, shape)
                        .size(64.dp)
                        .clip(shape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, shape),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Computer, size = 28.dp, tint = colors.ink)
                }
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .size(24.dp)
                        .clip(CircleShape)
                        .background(colors.ok)
                        .border(2.dp, colors.card, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Check, size = 13.dp, tint = Color.White)
                }
            }
        }
    } else {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = colors.card,
            shadowElevation = 10.dp,
            modifier = Modifier
                .align(Alignment.Center)
                .padding(horizontal = 24.dp)
                .rotate(-2.5f)
                .widthIn(max = 248.dp)
                .fillMaxWidth()
                .border(0.5.dp, colors.line, RoundedCornerShape(16.dp)),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    repeat(3) {
                        Box(
                            Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(colors.lineStrong),
                        )
                    }
                }
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .size(72.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(12.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Scan, size = 40.dp, tint = colors.ink)
                }
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "${YuyuStrings.t("Settings › Remote access")} › ${YuyuStrings.t("Add device")}",
                    style = YuyuType.tag,
                    color = colors.ink3,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** Step progress indicator dots paired with localized "1 of 4" label. */
@Composable
private fun OnboardingProgressRow(current: Int, total: Int) {
    val colors = Palette.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (i in 1..total) {
                Box(
                    modifier = Modifier
                        .height(6.dp)
                        .width(if (i == current) 16.dp else 6.dp)
                        .clip(CircleShape)
                        .background(if (i == current) colors.ink else colors.lineStrong),
                )
            }
        }
        Text(
            text = YuyuStrings.tf("Onboarding step %lld of %lld", current, total),
            style = YuyuType.facts,
            color = colors.ink3,
        )
    }
}

/** Top-right language selector pill (`System` / `English` / `简体中文`). */
@Composable
private fun WelcomeLanguagePill(
    currentLocale: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    var expanded by remember { mutableStateOf(false) }
    val currentLabel = when (currentLocale) {
        "en" -> "English"
        "zh-CN", "zh-Hans", "zh" -> "简体中文"
        else -> YuyuStrings.t("System")
    }

    Box(modifier = modifier) {
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .background(colors.card.copy(alpha = 0.88f))
                .border(0.5.dp, colors.line, CircleShape)
                .clickable { expanded = true }
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Language, size = 16.dp, tint = colors.ink)
            Text(text = currentLabel, style = YuyuType.buttonSmall, color = colors.ink)
            YuyuIconView(icon = YuyuIcon.ChevronDown, size = 13.dp, tint = colors.ink3)
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            containerColor = colors.raised,
        ) {
            listOf(
                "system" to YuyuStrings.t("System"),
                "en" to "English",
                "zh-CN" to "简体中文",
            ).forEach { (code, label) ->
                DropdownMenuItem(
                    text = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(text = label, style = YuyuType.body, color = colors.ink, modifier = Modifier.weight(1f))
                            if (currentLocale == code) {
                                YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                            }
                        }
                    },
                    onClick = {
                        expanded = false
                        onSelect(code)
                    },
                )
            }
        }
    }
}

/** Landing step matching `g13-system/welcome.html`. */
@Composable
private fun WelcomeStepLandingContent(
    onGetStarted: () -> Unit,
    onDemoClick: (() -> Unit)?,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            Text(
                text = YuyuStrings.t("Welcome to Kettu"),
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 30.sp, lineHeight = 36.sp),
                color = colors.ink,
            )
            Spacer(Modifier.height(10.dp))
            Text(
                text = YuyuStrings.t("Claude Code, Codex and the other agents on your computers, wherever you are."),
                style = YuyuType.body,
                color = colors.ink2,
            )
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            YuyuButton(
                text = YuyuStrings.t("Get started"),
                icon = YuyuIcon.ChevronRight,
                onClick = onGetStarted,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.ShieldCheck, size = 14.dp, tint = colors.ink3)
                Text(
                    text = YuyuStrings.t("Free and open source. Your code stays with you."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            if (onDemoClick != null) {
                Text(
                    text = "Debug: Load demo workspace",
                    style = YuyuType.tag,
                    color = colors.ink3,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable(onClick = onDemoClick)
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }
    }
}

/** Step 1: Choose between Kettu account and Local mode (`g13-system/choose.html`). */
@Composable
private fun WelcomeStepChooseMode(
    selected: OnboardingModeChoice,
    onSelect: (OnboardingModeChoice) -> Unit,
    onContinue: () -> Unit,
    onAddCompanyServer: (() -> Unit)? = null,
) {
    val colors = Palette.colors
    val totalSteps = if (selected == OnboardingModeChoice.Local) 3 else 4

    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OnboardingProgressRow(current = 1, total = totalSteps)
            Text(
                text = YuyuStrings.t("How will you use Kettu?"),
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            Text(
                text = YuyuStrings.t("Your computers work the same either way. You can change this later in Settings."),
                style = YuyuType.body,
                color = colors.ink2,
            )

            // Account option card
            OnboardingModeCard(
                selected = selected == OnboardingModeChoice.Account,
                onClick = { onSelect(OnboardingModeChoice.Account) },
                leading = {
                    YuyuBrandIcon(size = 38.dp, appIcon = YuyuAppIcon.Default, elevated = false)
                },
                title = YuyuStrings.t("With a Kettu account"),
                badgeText = YuyuStrings.t("Free (price)"),
                subtitle = YuyuStrings.t("Reach your computers from any network."),
                points = listOf(
                    YuyuIcon.Globe to YuyuStrings.t("Any network"),
                    YuyuIcon.Bell to YuyuStrings.t("Notifications"),
                    YuyuIcon.Bolt to YuyuStrings.t("One-tap pairing"),
                    YuyuIcon.Lock to YuyuStrings.t("End-to-end encrypted"),
                ),
                footer = {
                    HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        SignInProviderChip(label = "Apple") {
                            HostSystemIcon(system = "macOS", size = 13.dp, tint = colors.ink3)
                        }
                        SignInProviderChip(label = "GitHub") {
                            YuyuIconView(icon = YuyuIcon.Github, size = 13.dp, tint = colors.ink3)
                        }
                        SignInProviderChip(label = "Google") {
                            YuyuIconView(icon = YuyuIcon.Google, size = 13.dp, tint = colors.ink3)
                        }
                        SignInProviderChip(label = YuyuStrings.t("Email code")) {
                            YuyuIconView(icon = YuyuIcon.Mail, size = 13.dp, tint = colors.ink3)
                        }
                    }
                },
            )

            // Local option card
            OnboardingModeCard(
                selected = selected == OnboardingModeChoice.Local,
                onClick = { onSelect(OnboardingModeChoice.Local) },
                leading = {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle),
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Computer, size = 20.dp, tint = colors.ink2)
                    }
                },
                title = YuyuStrings.t("Local"),
                badgeText = null,
                subtitle = YuyuStrings.t("Nothing goes through Kettu's servers."),
                points = listOf(
                    YuyuIcon.Wifi to YuyuStrings.t("Same Wi-Fi or Tailscale"),
                    YuyuIcon.Scan to YuyuStrings.t("Scan to pair"),
                    YuyuIcon.User to YuyuStrings.t("No account"),
                    YuyuIcon.Home to YuyuStrings.t("Stays on your network"),
                ),
                footer = null,
            )
            if (onAddCompanyServer != null) {
                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(role = Role.Button, onClick = onAddCompanyServer)
                            .heightIn(min = 48.dp)
                            .padding(horizontal = 14.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = YuyuInstanceStrings.t("Add company server…"),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Continue"),
                onClick = onContinue,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun OnboardingModeCard(
    selected: Boolean,
    onClick: () -> Unit,
    leading: @Composable () -> Unit,
    title: String,
    badgeText: String?,
    subtitle: String,
    points: List<Pair<YuyuIcon, String>>,
    footer: (@Composable () -> Unit)?,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.card)
            .border(
                width = if (selected) 1.5.dp else 0.5.dp,
                color = if (selected) colors.control else colors.line,
                shape = shape,
            )
            .clickable(onClick = onClick)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            leading()
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = title,
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!badgeText.isNullOrBlank()) {
                        YuyuTag(text = badgeText)
                    }
                }
                Text(
                    text = subtitle,
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            Box(
                modifier = Modifier
                    .size(20.dp)
                    .clip(CircleShape)
                    .background(if (selected) colors.control else Color.Transparent)
                    .border(
                        width = if (selected) 0.dp else 1.5.dp,
                        color = if (selected) Color.Transparent else colors.lineStrong,
                        shape = CircleShape,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                if (selected) {
                    YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = colors.onFill)
                }
            }
        }

        // 2x2 capability highlights
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            points.chunked(2).forEach { rowItems ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    rowItems.forEach { (icon, text) ->
                        Row(
                            modifier = Modifier.weight(1f),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            YuyuIconView(icon = icon, size = 14.dp, tint = colors.ink3)
                            Text(
                                text = text,
                                style = YuyuType.facts,
                                color = colors.ink2,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        footer?.invoke()
    }
}

@Composable
private fun SignInProviderChip(
    label: String,
    icon: @Composable () -> Unit,
) {
    val colors = Palette.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        icon()
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Step 2 (account): Sign in with kettu.sh or device-limit full view (`signin.html` & `devices-full.html`). */
@Composable
private fun WelcomeStepSignIn(
    signingIn: Boolean,
    deviceLimitHit: Boolean,
    signInError: String?,
    onSignIn: () -> Unit,
    onCancelSignIn: () -> Unit,
    onManageDevices: () -> Unit,
    onUseLocalInstead: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            OnboardingProgressRow(current = 2, total = 4)
            Spacer(Modifier.height(12.dp))
            Text(
                text = if (deviceLimitHit) {
                    YuyuStrings.t("All your devices are in use")
                } else {
                    YuyuStrings.t("Sign in to Kettu")
                },
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (deviceLimitHit) {
                    YuyuStrings.t("Your plan's devices are all signed in. Sign one out on kettu.sh, then try again.")
                } else {
                    YuyuStrings.t("Email, GitHub, Google or Apple. It's free, and signing in the first time makes your account.")
                },
                style = YuyuType.body,
                color = colors.ink2,
            )

            if (deviceLimitHit) {
                Spacer(Modifier.height(16.dp))
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    backgroundColor = colors.warningTint,
                    borderColor = colors.warning.copy(alpha = 0.25f),
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        YuyuIconView(icon = YuyuIcon.Info, size = 16.dp, tint = colors.warning)
                        SelectionContainer(modifier = Modifier.weight(1f)) {
                            Text(
                                text = YuyuStrings.t("Signing out a device frees its place. Its computers stay paired, and it can sign in again later."),
                                style = YuyuType.facts,
                                color = colors.ink,
                            )
                        }
                    }
                }
            } else if (!signInError.isNullOrBlank()) {
                Spacer(Modifier.height(14.dp))
                SelectionContainer {
                    Text(text = signInError, style = YuyuType.facts, color = colors.dangerStrong)
                }
            }
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val actions = welcomeSignInActions(signingIn = signingIn, deviceLimitHit = deviceLimitHit)
            if (deviceLimitHit) {
                YuyuButton(
                    text = YuyuStrings.t("Manage devices on kettu.sh"),
                    icon = YuyuIcon.External,
                    onClick = onManageDevices,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuButton(
                        text = actions.primaryLabel,
                        style = YuyuButtonStyle.Subtle,
                        enabled = actions.canSignIn,
                        onClick = onSignIn,
                        modifier = Modifier.weight(1f),
                    )
                    if (actions.showCancel) {
                        YuyuButton(
                            text = actions.cancelLabel,
                            style = YuyuButtonStyle.Subtle,
                            onClick = onCancelSignIn,
                        )
                    }
                }
                YuyuButton(
                    text = YuyuStrings.t("Use Local instead"),
                    style = YuyuButtonStyle.Ghost,
                    onClick = onUseLocalInstead,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuButton(
                        text = actions.primaryLabel,
                        icon = if (actions.showCancel) null else YuyuIcon.External,
                        enabled = actions.canSignIn,
                        onClick = onSignIn,
                        modifier = Modifier.weight(1f),
                    )
                    if (actions.showCancel) {
                        YuyuButton(
                            text = actions.cancelLabel,
                            style = YuyuButtonStyle.Subtle,
                            onClick = onCancelSignIn,
                        )
                    }
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(top = 2.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Lock, size = 13.dp, tint = colors.ink3)
                    Text(
                        text = YuyuStrings.t("Opens kettu.sh in a secure tab, then brings you back."),
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
            }
        }
    }
}

/** Step 3 (account): Account computers discovery and one-tap pairing (`g13-system/computers.html`). */
@Composable
private fun WelcomeStepComputers(
    email: String?,
    computers: List<AccountComputer>?,
    failed: Boolean,
    pairError: String?,
    downloadUrl: String,
    onRetry: () -> Unit,
    onPairComputer: (AccountHost) -> Unit,
    onOpenPairing: () -> Unit,
    onOpenInstall: () -> Unit,
    onContinue: () -> Unit,
    onSkip: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val deviceWord = if (YuyuStrings.isChinese()) "手机" else "phone"
    var copied by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            OnboardingProgressRow(current = 3, total = 4)
            Spacer(Modifier.height(12.dp))
            Text(
                text = if (computers != null && computers.isEmpty()) {
                    YuyuStrings.t("Get Kettu on your computer")
                } else {
                    YuyuStrings.t("Add your computers")
                },
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (computers != null && computers.isEmpty()) {
                    YuyuStrings.t("Your agents run on your Mac, Windows or Linux computer. Install Kettu there and it shows up here.")
                } else if (!email.isNullOrBlank()) {
                    YuyuStrings.tf("These are signed in to %@. Pair the ones you want to reach from this %@.", email, deviceWord)
                } else {
                    YuyuStrings.tf("These are signed in to your account. Pair the ones you want to reach from this %@.", deviceWord)
                },
                style = YuyuType.body,
                color = colors.ink2,
            )
            Spacer(Modifier.height(16.dp))

            when {
                computers == null && !failed -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(72.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                    }
                }
                failed -> {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(
                                text = YuyuStrings.t("Couldn't load your computers."),
                                style = YuyuType.body,
                                color = colors.ink2,
                                modifier = Modifier.weight(1f),
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Try again"),
                                style = YuyuButtonStyle.Subtle,
                                compact = true,
                                onClick = onRetry,
                            )
                        }
                    }
                }
                computers != null && computers.isEmpty() -> {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        NumberedInstallLine(
                            number = 1,
                            text = YuyuStrings.tf("On your computer, open %@", YuyuBrand.sitePage("/download", YuyuStrings.isChinese())),
                            trailing = {
                                YuyuIconView(
                                    icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                                    size = 16.dp,
                                    tint = if (copied) colors.ok else colors.ink3,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .clickable {
                                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                            cm?.setPrimaryClip(downloadClip(downloadUrl))
                                            copied = true
                                        }
                                        .padding(4.dp),
                                )
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        NumberedInstallLine(
                            number = 2,
                            text = if (!email.isNullOrBlank()) {
                                YuyuStrings.tf("Install it and sign in as %@", email)
                            } else {
                                YuyuStrings.t("Install it and sign in to the same account")
                            },
                        )
                        Spacer(Modifier.height(10.dp))
                        NumberedInstallLine(
                            number = 3,
                            text = YuyuStrings.t("It appears here by itself"),
                            trailing = {
                                DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                            },
                        )
                    }
                }
                else -> {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        computers.orEmpty().forEachIndexed { idx, comp ->
                            if (idx > 0) {
                                HorizontalDivider(Modifier.padding(start = 56.dp), 0.5.dp, colors.line)
                            }
                            val state = comp.state
                            val online = state is AccountComputer.State.Connect || state is AccountComputer.State.Added
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = if (state == AccountComputer.State.RemoteOff) Alignment.Top else Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(colors.subtle),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    HostSystemIcon(system = comp.platform ?: comp.client?.os, size = 18.dp, tint = colors.ink)
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = comp.name,
                                        style = YuyuType.rowTitle,
                                        color = if (online) colors.ink else colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val kindText = if (comp.client?.kind == AccountClient.Kind.DAEMON) {
                                        YuyuStrings.t("Kettu daemon")
                                    } else {
                                        YuyuStrings.t("Kettu app")
                                    }
                                    Text(
                                        text = when (state) {
                                            is AccountComputer.State.Connect, is AccountComputer.State.Added ->
                                                "${YuyuStrings.t("Online")} · $kindText"
                                            AccountComputer.State.RemoteOff -> remoteOffNote()
                                            is AccountComputer.State.Offline -> offlineStatus(state)
                                        },
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = if (state == AccountComputer.State.RemoteOff) 4 else 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                if (state is AccountComputer.State.Added) {
                                    YuyuTag(
                                        text = YuyuStrings.t("Paired"),
                                        color = colors.success,
                                        background = colors.successTint,
                                    )
                                } else {
                                    val host = comp.host
                                    YuyuButton(
                                        text = YuyuStrings.t("Pair"),
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        enabled = host != null,
                                        onClick = { host?.let(onPairComputer) },
                                    )
                                }
                            }
                        }

                        HorizontalDivider(Modifier.padding(start = 56.dp), 0.5.dp, colors.line)
                        OnboardingActionRow(
                            icon = YuyuIcon.Scan,
                            title = YuyuStrings.t("Scan a pairing code"),
                            subtitle = YuyuStrings.t("For a computer not on this account"),
                            onClick = onOpenPairing,
                        )
                        HorizontalDivider(Modifier.padding(start = 56.dp), 0.5.dp, colors.line)
                        OnboardingActionRow(
                            icon = YuyuIcon.Download,
                            title = YuyuStrings.t("Get Kettu on another computer"),
                            subtitle = YuyuStrings.t("Mac, Windows or Linux"),
                            onClick = onOpenInstall,
                        )
                    }
                    if (!pairError.isNullOrBlank()) {
                        Spacer(Modifier.height(8.dp))
                        SelectionContainer {
                            Text(
                                text = pairError,
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                        }
                    }
                }
            }
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (computers != null && computers.isEmpty()) {
                YuyuButton(
                    text = YuyuStrings.t("Send the link to my computer"),
                    icon = YuyuIcon.Share,
                    onClick = {
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, downloadUrl)
                        }
                        context.startActivity(Intent.createChooser(intent, YuyuStrings.t("Share")))
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                YuyuButton(
                    text = YuyuStrings.t("Skip for now"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onSkip,
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("Continue"),
                    onClick = onContinue,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/** Dedicated desktop install guidance step (`g13-system/install.html`). */
@Composable
private fun WelcomeStepInstall(
    localMode: Boolean,
    email: String?,
    downloadUrl: String,
    onInstalled: () -> Unit,
    onSkip: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            OnboardingProgressRow(current = 3, total = if (localMode) 3 else 4)
            Spacer(Modifier.height(12.dp))
            Text(
                text = YuyuStrings.t("Get Kettu on your computer"),
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = YuyuStrings.t("Your agents run on your Mac, Windows or Linux computer. Install Kettu there and it shows up here."),
                style = YuyuType.body,
                color = colors.ink2,
            )
            Spacer(Modifier.height(16.dp))
            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                NumberedInstallLine(
                    number = 1,
                    text = YuyuStrings.tf("On your computer, open %@", YuyuBrand.sitePage("/download", YuyuStrings.isChinese())),
                    trailing = {
                        YuyuIconView(
                            icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                            size = 16.dp,
                            tint = if (copied) colors.ok else colors.ink3,
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable {
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                    cm?.setPrimaryClip(downloadClip(downloadUrl))
                                    copied = true
                                }
                                .padding(4.dp),
                        )
                    },
                )
                Spacer(Modifier.height(10.dp))
                if (localMode) {
                    NumberedInstallLine(
                        number = 2,
                        text = YuyuStrings.tf("Install it, then open %@", YuyuStrings.t("Settings › Remote access")),
                    )
                    Spacer(Modifier.height(10.dp))
                    NumberedInstallLine(
                        number = 3,
                        text = YuyuStrings.tf("Choose %@ and scan the code it shows", YuyuStrings.t("Add device")),
                    )
                } else {
                    NumberedInstallLine(
                        number = 2,
                        text = if (!email.isNullOrBlank()) {
                            YuyuStrings.tf("Install it and sign in as %@", email)
                        } else {
                            YuyuStrings.t("Install it and sign in to the same account")
                        },
                    )
                    Spacer(Modifier.height(10.dp))
                    NumberedInstallLine(
                        number = 3,
                        text = YuyuStrings.t("It appears here by itself"),
                        trailing = {
                            DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
                        },
                    )
                }
            }
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Send the link to my computer"),
                icon = YuyuIcon.Share,
                onClick = {
                    val intent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, downloadUrl)
                    }
                    context.startActivity(Intent.createChooser(intent, YuyuStrings.t("Share")))
                },
                modifier = Modifier.fillMaxWidth(),
            )
            YuyuButton(
                text = if (localMode) YuyuStrings.t("I've installed it") else YuyuStrings.t("Skip for now"),
                style = YuyuButtonStyle.Ghost,
                onClick = if (localMode) onInstalled else onSkip,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun OnboardingActionRow(
    icon: YuyuIcon,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = icon, size = 18.dp, tint = colors.ink2)
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = YuyuType.rowTitle,
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = subtitle,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
    }
}

@Composable
private fun NumberedInstallLine(
    number: Int,
    text: String,
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = number.toString(),
                style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                color = colors.ink2,
            )
        }
        Text(
            text = text,
            style = YuyuType.facts,
            color = colors.ink2,
            modifier = Modifier.weight(1f),
        )
        trailing?.invoke()
    }
}

/**
 * Step 4 (account): Notifications permission + 4 Kettu blue toggles + compact GitHub Star prompt,
 * matching `g13-system/notify.html` and iOS PR #222.
 */
@Composable
private fun WelcomeStepNotifications(
    notifyPermissions: Boolean,
    onNotifyPermissionsChange: (Boolean) -> Unit,
    notifyTurnEnded: Boolean,
    onNotifyTurnEndedChange: (Boolean) -> Unit,
    notifyErrors: Boolean,
    onNotifyErrorsChange: (Boolean) -> Unit,
    liveOn: Boolean,
    onLiveChange: (Boolean) -> Unit,
    permissionGranted: Boolean,
    hasPairedHost: Boolean,
    showGitHubStar: Boolean,
    onOpenGitHubStar: () -> Unit,
    onEnableNotifications: () -> Unit,
    onNotNow: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            OnboardingProgressRow(current = 4, total = 4)
            Spacer(Modifier.height(10.dp))
            Text(
                text = YuyuStrings.t("Know when you're needed"),
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            Spacer(Modifier.height(6.dp))
            Text(
                text = YuyuStrings.t("Kettu tells this phone when an agent waits for you, while it's open or keeping its connection."),
                style = YuyuType.body,
                color = colors.ink2,
            )
            Spacer(Modifier.height(14.dp))

            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                NotifySwitchRow(
                    icon = YuyuIcon.Hand,
                    title = YuyuStrings.t("Requests that wait for you"),
                    subtitle = YuyuStrings.t("Allow or deny from the notification"),
                    checked = notifyPermissions,
                    onCheckedChange = onNotifyPermissionsChange,
                )
                HorizontalDivider(Modifier.padding(start = 58.dp), 0.5.dp, colors.lineSubtle)
                NotifySwitchRow(
                    icon = YuyuIcon.CheckCircle,
                    title = YuyuStrings.t("Finished turns"),
                    subtitle = YuyuStrings.t("When you aren't watching the session"),
                    checked = notifyTurnEnded,
                    onCheckedChange = onNotifyTurnEndedChange,
                )
                HorizontalDivider(Modifier.padding(start = 58.dp), 0.5.dp, colors.lineSubtle)
                NotifySwitchRow(
                    icon = YuyuIcon.Alert,
                    title = YuyuStrings.t("Errors"),
                    subtitle = YuyuStrings.t("A turn or a routine failed"),
                    checked = notifyErrors,
                    onCheckedChange = onNotifyErrorsChange,
                )
                HorizontalDivider(Modifier.padding(start = 58.dp), 0.5.dp, colors.lineSubtle)
                NotifySwitchRow(
                    icon = YuyuIcon.Phone,
                    title = YuyuStrings.t("Live updates"),
                    subtitle = YuyuStrings.t("Requests and running turns in the status bar"),
                    checked = liveOn,
                    onCheckedChange = onLiveChange,
                )
            }
            Spacer(Modifier.height(10.dp))
            Text(
                text = YuyuStrings.t("Remote push isn’t on Android yet. Until it is, notifications come from Kettu itself. Change them for each computer in Settings › Notifications."),
                style = YuyuType.facts,
                color = colors.ink3,
            )
            if (showGitHubStar) {
                Spacer(Modifier.height(12.dp))
                OnboardingGitHubStarCard(onStarClick = onOpenGitHubStar)
            }
            Spacer(Modifier.height(8.dp))
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = when {
                    !permissionGranted -> YuyuStrings.t("Turn on notifications")
                    hasPairedHost -> YuyuStrings.t("Done")
                    else -> YuyuStrings.t("Continue")
                },
                icon = if (permissionGranted) null else YuyuIcon.Bell,
                onClick = onEnableNotifications,
                modifier = Modifier.fillMaxWidth(),
            )
            if (!permissionGranted) {
                YuyuButton(
                    text = YuyuStrings.t("Not now"),
                    style = YuyuButtonStyle.Ghost,
                    onClick = onNotNow,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun NotifySwitchRow(
    icon: YuyuIcon,
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .kettuSwitchRow(checked = checked, onCheckedChange = onCheckedChange)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.subtle),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = icon, size = 16.dp, tint = colors.ink2)
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(text = title, style = YuyuType.rowTitle.copy(fontSize = 15.sp), color = colors.ink)
            Text(text = subtitle, style = YuyuType.facts, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        YuyuSwitch(checked = checked, onCheckedChange = onCheckedChange, decorative = true)
    }
}

/** Step 2 (local): Direct Wi-Fi / Tailscale overview (`g13-system/local-net.html`). */
@Composable
private fun WelcomeStepLocalNetwork(
    onContinue: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            OnboardingProgressRow(current = 2, total = 3)
            Spacer(Modifier.height(12.dp))
            Text(
                text = YuyuStrings.t("Find your computer on this network"),
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = YuyuStrings.t("Kettu talks to your computer directly, over this Wi-Fi or a VPN like Tailscale."),
                style = YuyuType.body,
                color = colors.ink2,
            )
            Spacer(Modifier.height(18.dp))
            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OnboardingFactRow(
                        icon = YuyuIcon.Wifi,
                        text = YuyuStrings.t("Keep this phone and your computer on the same Wi-Fi, or both on Tailscale."),
                    )
                    HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                    OnboardingFactRow(
                        icon = YuyuIcon.BellOff,
                        text = YuyuStrings.t("Without an account there are no push notifications; you see what needs you when you open Kettu."),
                    )
                }
            }
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
        ) {
            YuyuButton(
                text = YuyuStrings.t("Continue"),
                onClick = onContinue,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun OnboardingFactRow(
    icon: YuyuIcon,
    text: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 16.dp,
            tint = colors.ink3,
            modifier = Modifier.padding(top = 2.dp),
        )
        Text(
            text = text,
            style = YuyuType.facts,
            color = colors.ink2,
            modifier = Modifier.weight(1f),
        )
    }
}

/** Compact open-source GitHub Star card (`g13-system/notify.html` & `added.html`). */
@Composable
private fun OnboardingGitHubStarCard(
    onStarClick: () -> Unit,
) {
    val colors = Palette.colors
    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(12.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(colors.subtle),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Github, size = 17.dp, tint = colors.ink)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = YuyuStrings.t("Kettu is free and open source"),
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp),
                    color = colors.ink,
                )
                Text(
                    text = YuyuStrings.t("A star on GitHub helps others find it."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            YuyuButton(
                text = YuyuStrings.t("Star"),
                icon = YuyuIcon.Star,
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onStarClick,
            )
        }
    }
}

/**
 * Step 3 (local) / Step 4 fallback: desktop `Settings › Remote access` + `Add device` pairing
 * steps (`scan-steps.html`) and paired confirmation (`added.html`).
 */
@Composable
private fun WelcomeStepPairOrDone(
    localMode: Boolean,
    pairedCount: Int,
    pairedNames: List<String>,
    rawCode: String,
    onRawCodeChange: (String) -> Unit,
    errorText: String?,
    showGitHubStar: Boolean,
    onOpenGitHubStar: () -> Unit,
    onScanQr: () -> Unit,
    onPair: () -> Unit,
    onOpenInstall: () -> Unit,
    onGetStarted: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val stepTotal = if (localMode) 3 else 4
    val stepIndex = stepTotal

    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
        ) {
            if (pairedCount == 0) {
                OnboardingProgressRow(current = stepIndex, total = stepTotal)
                Spacer(Modifier.height(12.dp))
            }
            Text(
                text = when {
                    pairedCount == 1 -> YuyuStrings.tf("%@ is added", pairedNames.first())
                    pairedCount > 1 -> YuyuStrings.t("You're all set")
                    else -> YuyuStrings.t("Scan the code on your computer")
                },
                style = YuyuType.proseGreeting.copy(fontFamily = YuyuSerifFont, fontSize = 28.sp, lineHeight = 34.sp),
                color = colors.ink,
            )
            if (pairedCount > 0) {
                Spacer(Modifier.height(8.dp))
                Text(
                    text = YuyuStrings.tf(
                        "Connected to %@. You can start sessions and answer requests right from this device.",
                        pairedNames.joinToString(if (YuyuStrings.isChinese()) "、" else ", "),
                    ),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            }

            Spacer(Modifier.height(16.dp))

            if (pairedCount > 0) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    pairedNames.forEachIndexed { idx, hostName ->
                        if (idx > 0) HorizontalDivider(Modifier.padding(vertical = 8.dp), 0.5.dp, colors.line)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.CheckCircle, size = 18.dp, tint = colors.ok)
                            Text(text = hostName, style = YuyuType.rowTitle, color = colors.ink)
                        }
                    }
                }
                if (showGitHubStar) {
                    Spacer(Modifier.height(12.dp))
                    OnboardingGitHubStarCard(onStarClick = onOpenGitHubStar)
                }
                Spacer(Modifier.height(10.dp))
                val deviceWord = if (YuyuStrings.isChinese()) "手机" else "phone"
                val joinedNames = pairedNames.joinToString(if (YuyuStrings.isChinese()) "、" else ", ")
                Text(
                    text = YuyuStrings.tf(
                        "One-way connection: this %@ can access %@, not the other way around.",
                        deviceWord,
                        joinedNames,
                    ),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
                Spacer(Modifier.height(12.dp))
                YuyuButton(
                    text = YuyuStrings.t("Scan a pairing code"),
                    icon = YuyuIcon.Scan,
                    style = YuyuButtonStyle.Subtle,
                    onClick = onScanQr,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                // 3-step pairing instructions matching desktop Settings › Remote access › Add device
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    NumberedInstallLine(
                        number = 1,
                        text = YuyuStrings.tf(
                            "In Kettu on your computer, open %@",
                            YuyuStrings.t("Settings › Remote access"),
                        ),
                    )
                    Spacer(Modifier.height(10.dp))
                    NumberedInstallLine(
                        number = 2,
                        text = YuyuStrings.tf(
                            "Choose %@. On a server, run %@",
                            YuyuStrings.t("Add device"),
                            "${YuyuBrand.CLI} pair",
                        ),
                    )
                    Spacer(Modifier.height(10.dp))
                    NumberedInstallLine(
                        number = 3,
                        text = YuyuStrings.t("Scan the code it shows"),
                    )
                }

                Spacer(Modifier.height(14.dp))

                YuyuButton(
                    text = YuyuStrings.t("Scan code"),
                    icon = YuyuIcon.Scan,
                    onClick = onScanQr,
                    modifier = Modifier.fillMaxWidth(),
                )

                Spacer(Modifier.height(14.dp))

                // Alternative: paste a pairing link or 8-character short code
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = YuyuStrings.t("Paste a pairing link"),
                            style = YuyuType.section,
                            color = colors.ink3,
                        )
                        Text(
                            text = YuyuStrings.t("Paste"),
                            style = YuyuType.buttonSmall,
                            color = colors.primaryInk,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable {
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                    val clip = cm?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString()?.trim().orEmpty()
                                    if (clip.isNotEmpty()) {
                                        onRawCodeChange(clip)
                                    }
                                }
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .padding(12.dp),
                    ) {
                        if (rawCode.isEmpty()) {
                            Text(
                                text = "K7M9-P4X2 / ${PairingCode.PAGE}#...",
                                style = YuyuType.code,
                                color = colors.faint,
                            )
                        }
                        BasicTextField(
                            value = rawCode,
                            onValueChange = onRawCodeChange,
                            textStyle = YuyuType.code.copy(color = colors.ink),
                            cursorBrush = SolidColor(colors.control),
                            minLines = 2,
                            maxLines = 4,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    val parsedPreview = remember(rawCode) {
                        val t = rawCode.trim()
                        if (t.isEmpty()) null else PairingCode.parseLink(t) ?: PairingCode.parseFragment(t)
                    }
                    val shortCodePreview = remember(rawCode, parsedPreview) {
                        val t = rawCode.trim()
                        if (parsedPreview != null || t.isEmpty()) null else ShortPairingCode.normalize(t)
                    }
                    val pastedOwnRelayLink = remember(rawCode, parsedPreview, shortCodePreview) {
                        val t = rawCode.trim()
                        parsedPreview == null && shortCodePreview == null && t.isNotEmpty() && OwnRelay.parse(t)?.key != null
                    }
                    if (parsedPreview != null) {
                        Spacer(Modifier.height(8.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.CheckCircle, size = 14.dp, tint = colors.ok)
                            Text(
                                text = describePairingCodeRoute(parsedPreview),
                                style = YuyuType.facts,
                                color = colors.success,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    } else if (shortCodePreview != null) {
                        Spacer(Modifier.height(8.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.CheckCircle, size = 14.dp, tint = colors.ok)
                            Text(
                                text = YuyuStrings.t("8-character pairing code · Ready to connect"),
                                style = YuyuType.facts,
                                color = colors.success,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    } else if (pastedOwnRelayLink) {
                        Spacer(Modifier.height(8.dp))
                        SelectionContainer {
                            Text(
                                text = ownRelayLinkInPairingHint(),
                                style = YuyuType.facts,
                                color = colors.warning,
                            )
                        }
                    }
                    if (!errorText.isNullOrBlank()) {
                        Spacer(Modifier.height(8.dp))
                        SelectionContainer {
                            Text(text = errorText, style = YuyuType.facts, color = colors.dangerStrong)
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    YuyuButton(
                        text = YuyuStrings.t("Pair computer"),
                        icon = YuyuIcon.Link,
                        style = YuyuButtonStyle.Subtle,
                        enabled = rawCode.isNotBlank(),
                        onClick = onPair,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
        }

        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(bottom = 14.dp, top = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (pairedCount > 0) {
                YuyuButton(
                    text = YuyuStrings.t("Start using Kettu"),
                    style = YuyuButtonStyle.Primary,
                    onClick = onGetStarted,
                    modifier = Modifier.fillMaxWidth(),
                )
            } else {
                YuyuButton(
                    text = YuyuStrings.t("No Kettu on your computer yet?"),
                    style = YuyuButtonStyle.Ghost,
                    onClick = onOpenInstall,
                    modifier = Modifier.fillMaxWidth(),
                )
                YuyuButton(
                    text = YuyuStrings.t("Skip for now"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onGetStarted,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}
