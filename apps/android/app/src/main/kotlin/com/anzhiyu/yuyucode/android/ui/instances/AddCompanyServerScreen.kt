package com.anzhiyu.yuyucode.android.ui.instances

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.PHONE_TOP_BAR_HEIGHT_DP
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.isSystemAnimationEnabled
import com.anzhiyu.yuyucode.android.ui.common.quantizedPingPongPhase
import com.anzhiyu.yuyucode.android.ui.common.remember30FpsTimeMsState
import com.anzhiyu.yuyucode.android.ui.common.rememberTopSafeInsetDp
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.instance.CertificateComparison
import com.anzhiyu.yuyucode.kit.instance.CertificateEvaluation
import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateProbeResult
import com.anzhiyu.yuyucode.kit.instance.CertificateProblem
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustRecord
import com.anzhiyu.yuyucode.kit.instance.CertificateVerifier
import com.anzhiyu.yuyucode.kit.instance.CompanyOriginResult
import com.anzhiyu.yuyucode.kit.instance.DiscoveryError
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.FingerprintFormat
import com.anzhiyu.yuyucode.kit.instance.FingerprintMatchResult
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstanceOrigin
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyBlock
import com.anzhiyu.yuyucode.kit.instance.InstanceRecoveryPolicy
import com.anzhiyu.yuyucode.kit.instance.OriginProblem
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

/** Guard against an accidental tap landing right as a certificate confirmation button appears. */
private const val CONFIRM_SETTLE_MS = 500L

/** Optional pre-populated state for debug/preview rendering without network calls. */
data class AddServerPreviewSeed(
    val address: String,
    val canonicalOrigin: String,
    val evaluation: CertificateEvaluation? = null,
    val discovery: InstanceDiscovery? = null,
    val initialFingerprintInput: String = "",
    val loading: Boolean = false,
    val errorMessage: String? = null,
    val waitingBrowser: Boolean = false,
    val showBrowserHelp: Boolean = false,
    val browserTimedOut: Boolean = false,
    val browserCancelled: Boolean = false,
    val browserFailure: SignInFailure? = null,
)

private enum class InspectPhase {
    Idle,
    ProbingCertificate,
    FetchingDiscovery,
}

private enum class BrowserStepOutcome {
    Waiting,
    Cancelled,
    TimedOut,
    Failed,
}

/**
 * Full-page step-by-step flow for adding a company server:
 * Step 1: Enter server address (reads public server info only; sends nothing about the user's account).
 * Step 2: Full-page review of server identity, TLS certificate fingerprint, internet posture, and team recovery.
 * Step 3: Waiting for company sign-in in the system browser.
 */
@Composable
fun AddCompanyServerScreen(
    app: AppModel,
    activity: AppCompatActivity,
    initialOrigin: String? = null,
    previewSeed: AddServerPreviewSeed? = null,
    onBack: () -> Unit,
    onCompleted: () -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    val scope = rememberCoroutineScope()

    var addressInput by remember { mutableStateOf(previewSeed?.address ?: initialOrigin.orEmpty()) }
    var canonicalOrigin by remember { mutableStateOf(previewSeed?.canonicalOrigin) }
    var phase by remember {
        mutableStateOf(if (previewSeed?.loading == true) InspectPhase.ProbingCertificate else InspectPhase.Idle)
    }
    var slowConnecting by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf(previewSeed?.errorMessage) }
    var alreadyAddedServer by remember { mutableStateOf<ServerInstance?>(null) }
    var certEvaluation by remember { mutableStateOf(previewSeed?.evaluation) }
    var itFingerprintInput by remember { mutableStateOf(previewSeed?.initialFingerprintInput.orEmpty()) }
    var discovery by remember { mutableStateOf(previewSeed?.discovery) }
    var waitingBrowser by remember { mutableStateOf(previewSeed?.waitingBrowser == true) }
    var browserOutcome by remember {
        mutableStateOf(
            when {
                previewSeed?.browserTimedOut == true -> BrowserStepOutcome.TimedOut
                previewSeed?.browserCancelled == true -> BrowserStepOutcome.Cancelled
                previewSeed?.browserFailure != null -> BrowserStepOutcome.Failed
                else -> BrowserStepOutcome.Waiting
            },
        )
    }
    var browserFailure by remember { mutableStateOf(previewSeed?.browserFailure) }
    var showBrowserHelp by remember { mutableStateOf(previewSeed?.showBrowserHelp == true) }
    var browserHelpExpanded by remember { mutableStateOf(previewSeed?.showBrowserHelp == true) }
    var confirmReadyAtMs by remember { mutableLongStateOf(SystemClock.uptimeMillis()) }
    val addressFocusRequester = remember { FocusRequester() }
    val fingerprintFocusRequester = remember { FocusRequester() }

    val previewPolicy: EffectiveInstancePolicy? = remember(discovery, canonicalOrigin) {
        val disc = discovery ?: return@remember null
        val origin = canonicalOrigin ?: return@remember null
        val candidate = ServerInstance(
            key = ServerInstance.deriveCompanyKey(origin, disc.instanceId),
            instanceId = disc.instanceId,
            origin = origin,
            mode = disc.mode,
            name = disc.name,
            discovery = disc,
        )
        app.instanceManager.evaluatePolicy(candidate)
    }

    LaunchedEffect(phase) {
        if (phase != InspectPhase.Idle) {
            slowConnecting = false
            delay(10_000L)
            slowConnecting = true
        } else {
            slowConnecting = false
        }
    }

    LaunchedEffect(waitingBrowser, browserOutcome) {
        if (waitingBrowser && browserOutcome == BrowserStepOutcome.Waiting && previewSeed == null) {
            showBrowserHelp = false
            delay(60_000L)
            showBrowserHelp = true
            delay(540_000L)
            if (waitingBrowser && browserOutcome == BrowserStepOutcome.Waiting) {
                app.cancelPendingOAuth()
                scope.launch { app.account.cancelSignIn() }
                browserOutcome = BrowserStepOutcome.TimedOut
            }
        }
    }

    LaunchedEffect(certEvaluation, discovery, itFingerprintInput) {
        if (certEvaluation?.canConfirmTrust(itFingerprintInput) == true) {
            confirmReadyAtMs = SystemClock.uptimeMillis()
        }
    }

    LaunchedEffect(certEvaluation, waitingBrowser) {
        if (previewSeed != null) return@LaunchedEffect
        if (certEvaluation == null && !waitingBrowser) {
            runCatching { addressFocusRequester.requestFocus() }
        } else if (certEvaluation?.requiresFingerprintConfirmation == true && !waitingBrowser) {
            runCatching { fingerprintFocusRequester.requestFocus() }
        }
    }

    fun resetToAddressStep() {
        certEvaluation = null
        discovery = null
        itFingerprintInput = ""
        errorMessage = null
        alreadyAddedServer = null
        waitingBrowser = false
        browserOutcome = BrowserStepOutcome.Waiting
        browserFailure = null
        phase = InspectPhase.Idle
    }

    suspend fun loadDiscoveryWithEvaluation(
        origin: String,
        evaluation: CertificateEvaluation,
        commitEvaluationOnSuccess: Boolean = false,
    ) {
        val hostAuthority = InstanceOrigin.hostAuthority(origin) ?: evaluation.certificate.host
        val trust = CertificateTrustRecord.fromObserved(
            observed = evaluation.certificate,
            hostAuthority = hostAuthority,
            confirmedAtMs = System.currentTimeMillis(),
        )
        phase = InspectPhase.FetchingDiscovery
        when (val result = app.fetchServerDiscovery(origin, trust)) {
            is InstanceDiscoveryResult.Success -> {
                if (commitEvaluationOnSuccess) {
                    certEvaluation = evaluation
                }
                discovery = result.discovery
                errorMessage = null
                confirmReadyAtMs = SystemClock.uptimeMillis()
            }
            is InstanceDiscoveryResult.CertificateChanged -> {
                certEvaluation = CertificateVerifier.evaluate(
                    observed = result.current,
                    previousTrust = result.previous,
                    nowMs = System.currentTimeMillis(),
                )
                discovery = null
                errorMessage = null
            }
            InstanceDiscoveryResult.RedirectRejected -> {
                errorMessage = YuyuInstanceStrings.t(
                    "This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address.",
                )
            }
            is InstanceDiscoveryResult.HttpError -> {
                errorMessage = if (result.statusCode in 500..599) {
                    YuyuInstanceStrings.tf(
                        "Something went wrong on %@. It’s not on your side. Try again in a bit, and tell IT if it keeps happening.",
                        hostAuthority,
                    )
                } else {
                    YuyuInstanceStrings.t(
                        "This isn’t a Yuyu Code company server. Check the address or ask IT.",
                    )
                }
            }
            is InstanceDiscoveryResult.InvalidDocument -> {
                errorMessage = describeDiscoveryError(result.error)
            }
            is InstanceDiscoveryResult.NetworkError -> {
                errorMessage = YuyuInstanceStrings.t(
                    "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
                )
            }
        }
        phase = InspectPhase.Idle
    }

    fun inspectAddress() {
        val parsed = InstanceOrigin.normalizeCompanyInput(addressInput)
        when (parsed) {
            is CompanyOriginResult.Invalid -> {
                errorMessage = describeOriginProblem(parsed.problem)
                alreadyAddedServer = null
                certEvaluation = null
                discovery = null
                return
            }
            is CompanyOriginResult.Valid -> {
                if (!app.instanceManager.isOriginAllowedByManagedPolicy(parsed.origin)) {
                    val locked = app.instanceManager.activeManagedPolicy()?.lockedInstanceOrigin
                    errorMessage = if (!locked.isNullOrBlank()) {
                        YuyuInstanceStrings.tf("This device can only connect to %@.", locked)
                    } else {
                        YuyuInstanceStrings.t(
                            "This device is managed by your company and can only use allowed company servers.",
                        )
                    }
                    alreadyAddedServer = null
                    certEvaluation = null
                    discovery = null
                    return
                }
                val existing = app.instanceManager.registry.findByOrigin(parsed.origin)
                if (existing != null && !existing.isOfficial) {
                    alreadyAddedServer = existing
                    canonicalOrigin = parsed.origin
                    addressInput = parsed.origin
                    errorMessage = YuyuInstanceStrings.tf("You’ve already added %@.", existing.name)
                    certEvaluation = null
                    discovery = null
                    return
                }
                alreadyAddedServer = null
                canonicalOrigin = parsed.origin
                addressInput = parsed.origin
                certEvaluation = null
                discovery = null
                itFingerprintInput = ""
                // Keep any previous error visible while retrying so the user sees what failed.
                phase = InspectPhase.ProbingCertificate
                scope.launch {
                    when (val probe = app.probeServerCertificate(parsed.origin)) {
                        is CertificateProbeResult.Observed -> {
                            val eval = CertificateVerifier.evaluate(
                                observed = probe.certificate,
                                previousTrust = null,
                                nowMs = System.currentTimeMillis(),
                            )
                            if (eval.isTechnicallyValid && !eval.requiresFingerprintConfirmation) {
                                // Stay on Step 1 until discovery confirms this is a company server.
                                loadDiscoveryWithEvaluation(
                                    origin = parsed.origin,
                                    evaluation = eval,
                                    commitEvaluationOnSuccess = true,
                                )
                            } else {
                                certEvaluation = eval
                                errorMessage = null
                                phase = InspectPhase.Idle
                            }
                        }
                        is CertificateProbeResult.Failed -> {
                            phase = InspectPhase.Idle
                            errorMessage = YuyuInstanceStrings.tf(
                                "Can’t reach %@. Check that you’re on your company’s network or VPN, and that the address is right.",
                                parsed.host,
                            ) + " " + YuyuInstanceStrings.t(
                                "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
                            )
                        }
                    }
                }
            }
        }
    }

    fun launchBrowserSignIn(
        origin: String,
        confirmedDiscovery: InstanceDiscovery,
        activeEval: CertificateEvaluation,
    ) {
        val hostAuthority = InstanceOrigin.hostAuthority(origin) ?: activeEval.certificate.host
        val trust = CertificateTrustRecord.fromObserved(
            observed = activeEval.certificate,
            hostAuthority = hostAuthority,
            confirmedAtMs = System.currentTimeMillis(),
        )
        waitingBrowser = true
        browserOutcome = BrowserStepOutcome.Waiting
        browserFailure = null
        errorMessage = null
        scope.launch {
            val savedResult = runCatching {
                app.saveCompanyServer(
                    origin = origin,
                    discovery = confirmedDiscovery,
                    trust = trust,
                    select = true,
                )
            }
            savedResult.onFailure {
                waitingBrowser = false
                errorMessage = YuyuInstanceStrings.tf(
                    "%@ is now a different server",
                    hostAuthority,
                )
                return@launch
            }
            val status = app.signInWithBrowser(activity)
            if (!waitingBrowser) return@launch
            when (status) {
                is AccountStatus.SignedIn -> {
                    waitingBrowser = false
                    onCompleted()
                }
                is AccountStatus.SignedOut -> {
                    val failure = status.failure
                    if (failure != null) {
                        browserFailure = failure
                        browserOutcome = BrowserStepOutcome.Failed
                    } else {
                        browserFailure = null
                        browserOutcome = BrowserStepOutcome.Cancelled
                    }
                }
                AccountStatus.SigningIn -> Unit
            }
        }
    }

    val eval = certEvaluation
    val hostLabel = canonicalOrigin?.let { InstanceOrigin.hostAuthority(it) }
        ?: addressInput.trim().removePrefix("https://").removePrefix("http://").substringBefore("/")
    val isStep1Address = eval == null && !waitingBrowser
    val isHardCertFailure = eval != null && !eval.isTechnicallyValid
    val isPolicyBlocked = previewPolicy != null && !previewPolicy.canOperate
    val canConfirmCert = eval?.canConfirmTrust(itFingerprintInput) == true
    val needDiscoveryFetch = eval != null && discovery == null && eval.isTechnicallyValid
    val readyToTrustAndSignIn = eval != null &&
        discovery != null &&
        canConfirmCert &&
        previewPolicy?.canOperate == true &&
        phase == InspectPhase.Idle &&
        !waitingBrowser

    val headerSubtitle = when {
        waitingBrowser -> YuyuInstanceStrings.t("Not signed in")
        phase != InspectPhase.Idle -> YuyuInstanceStrings.t("Connecting…")
        isStep1Address -> YuyuInstanceStrings.t("Not connected")
        isHardCertFailure -> YuyuInstanceStrings.t("Certificate")
        isPolicyBlocked -> YuyuInstanceStrings.t("Update Yuyu Code first").takeIf {
            previewPolicy?.upgradeRequired != null
        } ?: YuyuInstanceStrings.t("Company settings need an update")
        else -> YuyuInstanceStrings.t("Not signed in")
    }

    // System back steps backwards one screen at a time without discarding entered text.
    BackHandler(enabled = waitingBrowser) {
        app.cancelPendingOAuth()
        scope.launch { app.account.cancelSignIn() }
        waitingBrowser = false
        browserOutcome = BrowserStepOutcome.Waiting
        browserFailure = null
    }
    BackHandler(enabled = !waitingBrowser && !isStep1Address) {
        resetToAddressStep()
    }

    YuyuProtectedSurface {
        if (waitingBrowser) {
            // Step 3: Waiting for sign-in in browser (or displaying sign-in outcome)
            val loginHost = discovery?.oidcIssuerHost
            val serverName = discovery?.name ?: hostLabel
            val canSwitchBackPersonal = previewPolicy?.allowPersonalOfficialInstance ?: true
            val isDisabledFailure = browserOutcome == BrowserStepOutcome.Failed && browserFailure == SignInFailure.DISABLED
            val step3PrimaryLabel = when {
                isDisabledFailure -> if (canSwitchBackPersonal) {
                    YuyuInstanceStrings.t("Back to my computers")
                } else {
                    YuyuInstanceStrings.t("Done")
                }
                browserOutcome == BrowserStepOutcome.Waiting -> YuyuInstanceStrings.t("Open browser again")
                else -> YuyuInstanceStrings.t("Try again")
            }
            val step3PrimaryStyle = if (browserOutcome == BrowserStepOutcome.Waiting) {
                YuyuButtonStyle.Subtle
            } else {
                YuyuButtonStyle.Primary
            }
            CertificateReviewScaffold(
                title = YuyuInstanceStrings.t("Add company server"),
                subtitle = headerSubtitle,
                onBack = {
                    app.cancelPendingOAuth()
                    scope.launch { app.account.cancelSignIn() }
                    waitingBrowser = false
                    browserOutcome = BrowserStepOutcome.Waiting
                    browserFailure = null
                },
                dockNote = null,
                secondaryLabel = YuyuInstanceStrings.t("Cancel"),
                onSecondary = {
                    app.cancelPendingOAuth()
                    scope.launch { app.account.cancelSignIn() }
                    waitingBrowser = false
                    browserOutcome = BrowserStepOutcome.Waiting
                    browserFailure = null
                },
                primaryLabel = step3PrimaryLabel,
                primaryStyle = step3PrimaryStyle,
                primaryEnabled = true,
                primaryBusy = false,
                animationsOn = animationsOn,
                onPrimary = {
                    if (isDisabledFailure) {
                        if (canSwitchBackPersonal) {
                            app.switchInstance(ServerInstance.OFFICIAL_KEY)
                        }
                        waitingBrowser = false
                        onCompleted()
                        return@CertificateReviewScaffold
                    }
                    val origin = canonicalOrigin ?: return@CertificateReviewScaffold
                    val disc = discovery ?: return@CertificateReviewScaffold
                    val activeEval = certEvaluation ?: return@CertificateReviewScaffold
                    launchBrowserSignIn(origin, disc, activeEval)
                },
            ) { _, _ ->
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    cornerRadius = 16.dp,
                    padding = PaddingValues(20.dp),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        when (browserOutcome) {
                            BrowserStepOutcome.Waiting -> {
                                DotMatrix(size = 18.dp, color = colors.control, animated = animationsOn)
                                Text(
                                    text = YuyuInstanceStrings.t("Sign in to your company account in your browser"),
                                    style = YuyuType.navTitle,
                                    color = colors.ink,
                                    modifier = Modifier.semantics { heading() },
                                )
                                Text(
                                    text = if (!loginHost.isNullOrBlank()) {
                                        YuyuInstanceStrings.tf(
                                            "Your browser opened %@. You’ll come back here when you’re done.",
                                            loginHost,
                                        )
                                    } else {
                                        YuyuInstanceStrings.t(
                                            "Your browser opened your company’s sign-in page. You’ll come back here when you’re done.",
                                        )
                                    },
                                    style = YuyuType.body,
                                    color = colors.ink2,
                                )
                                Text(
                                    text = YuyuInstanceStrings.tf(
                                        "Signing in switches you to %@. Your own computers keep running, and you can switch back any time.",
                                        serverName,
                                    ),
                                    style = YuyuType.facts.copy(lineHeight = 19.sp),
                                    color = colors.ink3,
                                )
                            }
                            BrowserStepOutcome.Cancelled -> {
                                YuyuIconView(icon = YuyuIcon.Alert, size = 22.dp, tint = colors.att)
                                Text(
                                    text = YuyuInstanceStrings.t("Sign-in cancelled"),
                                    style = YuyuType.navTitle,
                                    color = colors.ink,
                                    modifier = Modifier.semantics { heading() },
                                )
                                Text(
                                    text = YuyuInstanceStrings.t(
                                        "You cancelled sign-in in your browser. Choose Try again whenever you’re ready.",
                                    ),
                                    style = YuyuType.body,
                                    color = colors.ink2,
                                )
                            }
                            BrowserStepOutcome.TimedOut -> {
                                YuyuIconView(icon = YuyuIcon.Alert, size = 22.dp, tint = colors.att)
                                Text(
                                    text = YuyuInstanceStrings.t("Sign-in didn’t finish"),
                                    style = YuyuType.navTitle,
                                    color = colors.ink,
                                    modifier = Modifier.semantics { heading() },
                                )
                                Text(
                                    text = YuyuInstanceStrings.t(
                                        "Your browser didn’t come back within 10 minutes.",
                                    ),
                                    style = YuyuType.body,
                                    color = colors.ink2,
                                )
                            }
                            BrowserStepOutcome.Failed -> {
                                val failure = browserFailure ?: SignInFailure.SERVICE
                                val (titleText, bodyText) = describeCompanySignInTitleAndBody(failure, serverName)
                                YuyuIconView(icon = YuyuIcon.XCircle, size = 22.dp, tint = colors.danger)
                                Text(
                                    text = titleText,
                                    style = YuyuType.navTitle,
                                    color = colors.danger,
                                    modifier = Modifier.semantics { heading() },
                                )
                                Text(
                                    text = bodyText,
                                    style = YuyuType.body,
                                    color = colors.ink2,
                                )
                                if (failure == SignInFailure.LOCAL && !canonicalOrigin.isNullOrBlank()) {
                                    YuyuButton(
                                        text = YuyuInstanceStrings.t("Copy sign-in address"),
                                        icon = YuyuIcon.Copy,
                                        style = YuyuButtonStyle.Subtle,
                                        compact = true,
                                        onClick = {
                                            clipboard.setText(AnnotatedString(canonicalOrigin!!))
                                            app.showToast(YuyuStrings.t("Copied"))
                                        },
                                    )
                                }
                            }
                        }

                        if (browserOutcome == BrowserStepOutcome.Waiting && showBrowserHelp) {
                            Spacer(Modifier.height(4.dp))
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(colors.subtle)
                                    .clickable { browserHelpExpanded = !browserHelpExpanded }
                                    .padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = YuyuInstanceStrings.t("Seeing an error in your browser?"),
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.ink,
                                    )
                                    YuyuIconView(
                                        icon = if (browserHelpExpanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                                        size = 15.dp,
                                        tint = colors.ink3,
                                    )
                                }
                                AnimatedVisibility(
                                    visible = browserHelpExpanded,
                                    enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
                                    exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
                                ) {
                                    Text(
                                        text = YuyuInstanceStrings.t(
                                            "Usually your company account isn’t set up for Yuyu Code yet, or it’s turned off. Ask IT, then try again.",
                                        ),
                                        style = YuyuType.facts.copy(lineHeight = 19.sp),
                                        color = colors.ink2,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            return@YuyuProtectedSurface
        }

        val dockPrimaryLabel = when {
            alreadyAddedServer != null -> YuyuInstanceStrings.tf("Open %@", alreadyAddedServer!!.name)
            isHardCertFailure -> if (CertificateProblem.HOSTNAME_MISMATCH in eval!!.problems) {
                YuyuInstanceStrings.t("Change address")
            } else {
                YuyuInstanceStrings.t("Try again")
            }
            isStep1Address && phase != InspectPhase.Idle -> YuyuInstanceStrings.t("Connecting…")
            isStep1Address && errorMessage != null -> YuyuInstanceStrings.t("Try again")
            isStep1Address -> YuyuInstanceStrings.t("Next")
            needDiscoveryFetch -> YuyuInstanceStrings.t("Verify & continue")
            else -> YuyuInstanceStrings.t("Trust and sign in")
        }
        val dockPrimaryEnabled = when {
            alreadyAddedServer != null -> true
            isHardCertFailure -> phase == InspectPhase.Idle
            isStep1Address -> addressInput.isNotBlank() && phase == InspectPhase.Idle
            needDiscoveryFetch -> canConfirmCert && phase == InspectPhase.Idle
            else -> readyToTrustAndSignIn
        }
        val dockNote = when {
            isStep1Address -> YuyuInstanceStrings.t(
                "This only reads what the server shows everyone. Your account isn’t sent.",
            )
            else -> YuyuInstanceStrings.t("Nothing about your account is sent until you confirm.")
        }

        CertificateReviewScaffold(
            title = YuyuInstanceStrings.t("Add company server"),
            subtitle = headerSubtitle,
            onBack = {
                if (!isStep1Address) {
                    resetToAddressStep()
                } else {
                    onBack()
                }
            },
            dockNote = dockNote,
            secondaryLabel = YuyuInstanceStrings.t("Cancel"),
            onSecondary = onBack,
            primaryLabel = dockPrimaryLabel,
            primaryEnabled = dockPrimaryEnabled,
            primaryBusy = phase != InspectPhase.Idle,
            animationsOn = animationsOn,
            wideTwoColumn = !isStep1Address && !isHardCertFailure && discovery != null,
            onPrimary = {
                alreadyAddedServer?.let { existing ->
                    app.switchInstance(existing.key)
                    onCompleted()
                    return@CertificateReviewScaffold
                }
                if (isHardCertFailure) {
                    if (CertificateProblem.HOSTNAME_MISMATCH in eval!!.problems) {
                        resetToAddressStep()
                    } else {
                        inspectAddress()
                    }
                    return@CertificateReviewScaffold
                }
                if (isStep1Address) {
                    inspectAddress()
                    return@CertificateReviewScaffold
                }
                if (SystemClock.uptimeMillis() - confirmReadyAtMs < CONFIRM_SETTLE_MS) return@CertificateReviewScaffold
                val origin = canonicalOrigin ?: return@CertificateReviewScaffold
                val activeEval = certEvaluation ?: return@CertificateReviewScaffold
                if (!activeEval.canConfirmTrust(itFingerprintInput)) return@CertificateReviewScaffold
                if (discovery == null) {
                    scope.launch { loadDiscoveryWithEvaluation(origin, activeEval) }
                    return@CertificateReviewScaffold
                }
                launchBrowserSignIn(origin, discovery!!, activeEval)
            },
        ) { useTwoColumns, groupsPerLine ->
            if (isStep1Address) {
                // Step 1: Enter server address
                SettingsGroupSection(
                    header = YuyuInstanceStrings.t("Server"),
                    footer = YuyuInstanceStrings.t("The address from your company’s IT."),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuInstanceStrings.t("Address"),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink2,
                        )
                        ServerTextInputField(
                            value = addressInput,
                            onValueChange = { next ->
                                addressInput = next
                                errorMessage = null
                                alreadyAddedServer = null
                            },
                            placeholder = YuyuInstanceStrings.t("https://yuyu.example.com"),
                            enabled = phase == InspectPhase.Idle,
                            mono = true,
                            singleLine = true,
                            focusRequester = addressFocusRequester,
                            borderOverride = if (errorMessage != null && alreadyAddedServer == null) colors.danger else null,
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.None,
                                autoCorrectEnabled = false,
                                keyboardType = KeyboardType.Uri,
                                imeAction = ImeAction.Go,
                            ),
                            keyboardActions = KeyboardActions(onGo = { inspectAddress() }),
                        )
                        AnimatedVisibility(
                            visible = !errorMessage.isNullOrBlank(),
                            enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
                            exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
                        ) {
                            errorMessage?.let { msg ->
                                Text(
                                    text = msg,
                                    style = YuyuType.facts.copy(lineHeight = 19.sp),
                                    color = if (alreadyAddedServer != null) colors.ink2 else colors.danger,
                                    modifier = Modifier
                                        .padding(top = 2.dp)
                                        .semantics { liveRegion = LiveRegionMode.Polite },
                                )
                            }
                        }
                    }
                }

                // Skeleton card during probe (zero layout jump)
                AnimatedVisibility(
                    visible = phase != InspectPhase.Idle,
                    enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
                    exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
                ) {
                    CertificateLoadingSkeletonCard(
                        statusText = if (slowConnecting && hostLabel.isNotBlank()) {
                            YuyuInstanceStrings.tf("%@ hasn’t answered yet…", hostLabel)
                        } else if (hostLabel.isNotBlank()) {
                            YuyuInstanceStrings.tf("Connecting to %@…", hostLabel)
                        } else {
                            YuyuInstanceStrings.t("Connecting…")
                        },
                        animationsOn = animationsOn,
                    )
                }
            } else if (isHardCertFailure) {
                // Full-page hard certificate problem (hostname mismatch / expired / not yet valid)
                val problemEval = eval!!
                HardCertificateProblemView(
                    evaluation = problemEval,
                    serverName = hostLabel.ifBlank { problemEval.certificate.host },
                    onCopyDetails = {
                        clipboard.setText(AnnotatedString(formatCertificateCopyDetails(problemEval.certificate)))
                        app.showToast(YuyuStrings.t("Copied"))
                    },
                )
            } else {
                // Step 2: Review server and certificate
                val activeEval = eval!!
                val leftColumn: @Composable () -> Unit = {
                    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        // Server card: read-only Address + Change link, Company, Sign-in method
                        SettingsGroupSection(header = YuyuInstanceStrings.t("Server")) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = YuyuInstanceStrings.t("Address"),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                    Text(
                                        text = YuyuInstanceStrings.t("Change"),
                                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                        color = colors.control,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .clickable(enabled = phase == InspectPhase.Idle) { resetToAddressStep() }
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                                Text(
                                    text = canonicalOrigin ?: addressInput,
                                    style = YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 13.5.sp),
                                    color = colors.ink,
                                )
                            }
                            discovery?.let { disc ->
                                SettingsRowDivider(startIndent = 14.dp)
                                FactDetailRow(
                                    label = YuyuInstanceStrings.t("Company"),
                                    note = null,
                                    value = disc.name,
                                    monoTag = null,
                                )
                                disc.oidcIssuerHost?.let { issuerHost ->
                                    SettingsRowDivider(startIndent = 14.dp)
                                    FactDetailRow(
                                        label = YuyuInstanceStrings.t("Sign-in"),
                                        note = YuyuInstanceStrings.t("Separate from your Yuyu Code account."),
                                        value = YuyuInstanceStrings.t("Company account, in your browser"),
                                        monoTag = issuerHost,
                                    )
                                }
                            }
                        }

                        if (!errorMessage.isNullOrBlank()) {
                            ServerAlertBanner(
                                title = YuyuInstanceStrings.t("Sign-in didn’t finish"),
                                body = errorMessage!!,
                                actionLabel = null,
                                danger = true,
                                onAction = {},
                            )
                        }

                        if (phase == InspectPhase.FetchingDiscovery) {
                            CertificateLoadingSkeletonCard(
                                statusText = YuyuInstanceStrings.tf("Connecting to %@…", hostLabel),
                                animationsOn = animationsOn,
                            )
                        }

                        CertificateVerificationSection(
                            evaluation = activeEval,
                            discovery = discovery,
                            userFingerprint = itFingerprintInput,
                            onUserFingerprintChange = { itFingerprintInput = it },
                            enabled = phase == InspectPhase.Idle,
                            groupsPerLine = groupsPerLine,
                            focusRequester = fingerprintFocusRequester,
                            onSubmitFingerprint = {
                                if (SystemClock.uptimeMillis() - confirmReadyAtMs < CONFIRM_SETTLE_MS) return@CertificateVerificationSection
                                val origin = canonicalOrigin ?: return@CertificateVerificationSection
                                if (!activeEval.canConfirmTrust(itFingerprintInput) || phase != InspectPhase.Idle) {
                                    return@CertificateVerificationSection
                                }
                                if (discovery == null) {
                                    scope.launch { loadDiscoveryWithEvaluation(origin, activeEval) }
                                } else if (previewPolicy?.canOperate == true) {
                                    launchBrowserSignIn(origin, discovery!!, activeEval)
                                }
                            },
                        )

                        // Policy blocks (e.g., minimum client version / unsupported required feature)
                        val blocks = previewPolicy?.blocks.orEmpty()
                        if (blocks.isNotEmpty()) {
                            val serverDisplayName = discovery?.name ?: hostLabel
                            ServerAlertBanner(
                                title = if (previewPolicy?.upgradeRequired != null) {
                                    YuyuInstanceStrings.t("Update Yuyu Code first")
                                } else {
                                    YuyuInstanceStrings.tf("%@’s settings need an update", serverDisplayName)
                                },
                                body = blocks.joinToString("\n") { describePolicyBlock(it, serverDisplayName) },
                                actionLabel = null,
                                danger = true,
                                onAction = {},
                            )
                        }
                    }
                }

                val rightColumn: (@Composable () -> Unit)? = if (discovery != null && previewPolicy != null) {
                    {
                        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            EgressDisclosureSection(policy = previewPolicy)
                            RecoveryDisclosureSection(recovery = discovery!!.recovery)
                        }
                    }
                } else {
                    null
                }

                if (useTwoColumns && rightColumn != null) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Box(modifier = Modifier.weight(1.25f)) { leftColumn() }
                        Box(modifier = Modifier.weight(0.9f)) { rightColumn() }
                    }
                } else {
                    leftColumn()
                    rightColumn?.invoke()
                }
            }
        }
    }
}

/**
 * Full-page certificate verification screen for an already-added company server.
 * Shows a calm "Certificate unchanged" confirmation when the server presents the same leaf,
 * or highlights differing 4-character groups and requires pasting IT's new fingerprint on change.
 */
@Composable
fun VerifyServerCertificateScreen(
    app: AppModel,
    instanceKey: String,
    previewObserved: CertificateInfo? = null,
    previewPrevious: CertificateTrustRecord? = null,
    previewServerName: String? = null,
    previewFingerprintInput: String = "",
    onBack: () -> Unit,
    onConfirmed: () -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    val scope = rememberCoroutineScope()

    val instance = remember(ui.instances, instanceKey) {
        ui.instances.firstOrNull { it.key == instanceKey }
    }
    val pendingChange = ui.pendingCertificateChange?.takeIf { it.instanceKey == instanceKey }
    val serverDisplayName = previewServerName ?: instance?.name ?: pendingChange?.serverName ?: YuyuInstanceStrings.t("Company server")

    var loading by remember { mutableStateOf(false) }
    var probeError by remember { mutableStateOf<String?>(null) }
    var observed by remember { mutableStateOf(previewObserved ?: pendingChange?.current) }
    var itFingerprintInput by remember { mutableStateOf(previewFingerprintInput) }
    var readyAtMs by remember { mutableLongStateOf(SystemClock.uptimeMillis()) }
    val fingerprintFocusRequester = remember { FocusRequester() }

    fun probeNow() {
        val target = instance ?: return
        loading = true
        scope.launch {
            when (val res = app.probeServerCertificate(target.origin)) {
                is CertificateProbeResult.Observed -> {
                    observed = res.certificate
                    probeError = null
                }
                is CertificateProbeResult.Failed -> {
                    probeError = YuyuInstanceStrings.t(
                        "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
                    )
                }
            }
            loading = false
        }
    }

    LaunchedEffect(instanceKey, observed) {
        if (observed == null && instance != null) {
            probeNow()
        }
    }

    val previousTrust = previewPrevious ?: pendingChange?.previous ?: instance?.certificateTrust
    val evaluation = remember(observed, previousTrust) {
        val cert = observed ?: return@remember null
        CertificateVerifier.evaluate(
            observed = cert,
            previousTrust = previousTrust,
            nowMs = System.currentTimeMillis(),
        )
    }

    val isUnchanged = evaluation != null &&
        evaluation.isTechnicallyValid &&
        evaluation.comparison == CertificateComparison.MatchesPrevious

    LaunchedEffect(evaluation, itFingerprintInput) {
        if (evaluation?.canConfirmTrust(itFingerprintInput) == true) {
            readyAtMs = SystemClock.uptimeMillis()
        }
    }

    LaunchedEffect(evaluation?.isChangedFromPrevious) {
        if (previewObserved == null && evaluation?.isChangedFromPrevious == true) {
            runCatching { fingerprintFocusRequester.requestFocus() }
        }
    }

    val canConfirm = when {
        loading -> false
        probeError != null && evaluation == null -> true
        isUnchanged -> true
        else -> evaluation?.canConfirmTrust(itFingerprintInput) == true && (instance != null || previewObserved != null)
    }

    val screenTitle = when {
        evaluation?.isChangedFromPrevious == true -> YuyuInstanceStrings.tf("%@’s certificate changed", serverDisplayName)
        else -> YuyuInstanceStrings.t("Check certificate")
    }
    val screenSubtitle = when {
        evaluation?.isChangedFromPrevious == true -> instance?.hostLabel ?: observed?.host.orEmpty()
        else -> serverDisplayName
    }
    val primaryLabel = when {
        loading -> YuyuInstanceStrings.t("Connecting…")
        probeError != null && evaluation == null -> YuyuInstanceStrings.t("Try again")
        isUnchanged -> YuyuInstanceStrings.t("Done")
        else -> YuyuInstanceStrings.t("Trust new certificate")
    }

    fun confirmNow() {
        if (probeError != null && evaluation == null) {
            probeNow()
            return
        }
        if (isUnchanged) {
            onConfirmed()
            return
        }
        if (SystemClock.uptimeMillis() - readyAtMs < CONFIRM_SETTLE_MS) return
        val target = instance ?: return
        val eval = evaluation ?: return
        if (!eval.canConfirmTrust(itFingerprintInput)) return
        val trust = CertificateTrustRecord.fromObserved(
            observed = eval.certificate,
            hostAuthority = InstanceOrigin.hostAuthority(target.origin) ?: eval.certificate.host,
            confirmedAtMs = System.currentTimeMillis(),
        )
        app.confirmUpdatedCertificate(target.key, trust)
        onConfirmed()
    }

    YuyuProtectedSurface {
        CertificateReviewScaffold(
            title = screenTitle,
            subtitle = screenSubtitle,
            onBack = onBack,
            dockNote = if (isUnchanged || probeError != null) {
                null
            } else {
                YuyuInstanceStrings.t("Nothing about your account is sent until you confirm.")
            },
            secondaryLabel = if (isUnchanged) YuyuInstanceStrings.t("Check again") else YuyuInstanceStrings.t("Not now"),
            onSecondary = if (isUnchanged) ::probeNow else onBack,
            primaryLabel = primaryLabel,
            primaryEnabled = canConfirm,
            primaryBusy = loading,
            animationsOn = animationsOn,
            onPrimary = ::confirmNow,
        ) { _, groupsPerLine ->
            if (loading && probeError == null && evaluation == null) {
                CertificateLoadingSkeletonCard(
                    statusText = YuyuInstanceStrings.tf("Connecting to %@…", instance?.hostLabel ?: serverDisplayName),
                    animationsOn = animationsOn,
                )
            }

            probeError?.let { err ->
                ServerAlertBanner(
                    title = YuyuInstanceStrings.tf("Can’t connect to %@", serverDisplayName),
                    body = err,
                    actionLabel = null,
                    danger = true,
                    onAction = {},
                )
            }

            evaluation?.let { eval ->
                if (!eval.isTechnicallyValid) {
                    HardCertificateProblemView(
                        evaluation = eval,
                        serverName = serverDisplayName,
                        onCopyDetails = {
                            clipboard.setText(AnnotatedString(formatCertificateCopyDetails(eval.certificate)))
                            app.showToast(YuyuStrings.t("Copied"))
                        },
                    )
                } else if (isUnchanged) {
                    val dateFormat = remember(YuyuStrings.isChinese()) {
                        DateFormat.getDateInstance(DateFormat.MEDIUM, YuyuStrings.activeLocale())
                    }
                    val checkedDate = remember(previousTrust?.confirmedAtMs, dateFormat) {
                        val ts = previousTrust?.confirmedAtMs?.takeIf { it > 0L } ?: System.currentTimeMillis()
                        dateFormat.format(Date(ts))
                    }
                    val fromDate = remember(eval.certificate.notBeforeMs, dateFormat) {
                        dateFormat.format(Date(eval.certificate.notBeforeMs))
                    }
                    val toDate = remember(eval.certificate.notAfterMs, dateFormat) {
                        dateFormat.format(Date(eval.certificate.notAfterMs))
                    }
                    SettingsGroupSection(
                        header = YuyuInstanceStrings.t("Certificate"),
                        headerTrailing = {
                            YuyuTag(
                                text = YuyuInstanceStrings.t("Certificate unchanged"),
                                color = colors.success,
                                background = colors.successTint,
                            )
                        },
                    ) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.ShieldCheck, size = 20.dp, tint = colors.success)
                                Text(
                                    text = YuyuInstanceStrings.t("Certificate unchanged"),
                                    style = YuyuType.navTitle,
                                    color = colors.ink,
                                    modifier = Modifier.semantics { heading() },
                                )
                            }
                            Text(
                                text = YuyuInstanceStrings.tf("Checked on %@. Valid until %@.", checkedDate, toDate),
                                style = YuyuType.body,
                                color = colors.ink2,
                            )
                        }
                        SettingsRowDivider(startIndent = 14.dp)
                        CertificateDetailsDisclosure(
                            cert = eval.certificate,
                            discovery = instance?.discovery,
                            fromDate = fromDate,
                            toDate = toDate,
                            animationsOn = animationsOn,
                        )
                    }
                } else {
                    CertificateChangedComparisonCard(
                        serverName = serverDisplayName,
                        previous = previousTrust,
                        current = eval.certificate,
                        userFingerprint = itFingerprintInput,
                        onUserFingerprintChange = { itFingerprintInput = it },
                        enabled = !loading,
                        groupsPerLine = groupsPerLine,
                        focusRequester = fingerprintFocusRequester,
                        onSubmitFingerprint = ::confirmNow,
                        onCopyDetails = {
                            clipboard.setText(AnnotatedString(formatCertificateCopyDetails(eval.certificate)))
                            app.showToast(YuyuStrings.t("Copied"))
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun CertificateReviewScaffold(
    title: String,
    subtitle: String,
    onBack: () -> Unit,
    dockNote: String?,
    secondaryLabel: String,
    onSecondary: () -> Unit,
    primaryLabel: String,
    primaryStyle: YuyuButtonStyle = YuyuButtonStyle.Primary,
    primaryEnabled: Boolean,
    primaryBusy: Boolean,
    animationsOn: Boolean,
    wideTwoColumn: Boolean = false,
    onPrimary: () -> Unit,
    content: @Composable (useTwoColumns: Boolean, groupsPerLine: Int) -> Unit,
) {
    val colors = Palette.colors
    val hazeState = rememberYuyuHazeState()
    val scrollState = rememberScrollState()
    val statusTop = rememberTopSafeInsetDp()
    val scrolled = scrollState.value > 6

    CompositionLocalProvider(LocalYuyuHazeState provides hazeState) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.desk)
                .imePadding()
                .semantics { paneTitle = title },
        ) {
            val useTwoColumns = wideTwoColumn && maxWidth >= 760.dp
            // Use 8 groups per row only when the fingerprint column itself is wide enough to avoid wrapping/clipping.
            val groupsPerLine = if (useTwoColumns) {
                if (maxWidth >= 900.dp) 8 else 4
            } else {
                if (maxWidth >= 560.dp) 8 else 4
            }
            val maxContentWidth = if (useTwoColumns) 960.dp else 680.dp

            Column(modifier = Modifier.fillMaxSize()) {
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .yuyuHazeSource(hazeState)
                            .verticalScroll(scrollState),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .widthIn(max = maxContentWidth)
                                .padding(
                                    start = 16.dp,
                                    end = 16.dp,
                                    top = statusTop + PHONE_TOP_BAR_HEIGHT_DP.dp + 12.dp,
                                    bottom = 24.dp,
                                ),
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            content(useTwoColumns, groupsPerLine)
                        }
                    }
                    SettingsTopBar(
                        title = title,
                        subtitle = subtitle.takeIf { it.isNotBlank() },
                        onBack = onBack,
                        scrolled = scrolled,
                        overlaid = true,
                        surfaceColor = colors.desk,
                        modifier = Modifier.align(Alignment.TopCenter),
                    )
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.card)
                        .border(width = 0.5.dp, color = colors.line)
                        .navigationBarsPadding(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .widthIn(max = maxContentWidth)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (!dockNote.isNullOrBlank()) {
                            Text(
                                text = dockNote,
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuButton(
                                text = secondaryLabel,
                                style = YuyuButtonStyle.Subtle,
                                onClick = onSecondary,
                                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                                maxLines = 2,
                            )
                            YuyuButton(
                                text = primaryLabel,
                                style = primaryStyle,
                                enabled = primaryEnabled,
                                loading = primaryBusy && animationsOn,
                                onClick = onPrimary,
                                modifier = Modifier.weight(1.55f).heightIn(min = 48.dp),
                                maxLines = 2,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CertificateLoadingSkeletonCard(
    statusText: String,
    animationsOn: Boolean,
) {
    val colors = Palette.colors
    val timeMs by remember30FpsTimeMsState(active = animationsOn)
    val pulse = if (animationsOn) {
        quantizedPingPongPhase(elapsedMs = timeMs, halfPeriodMs = 750L)
    } else {
        0.35f
    }
    val barColor = colors.subtle.copy(alpha = 0.55f + 0.35f * pulse)
    YuyuCard(
        modifier = Modifier
            .fillMaxWidth()
            .semantics { liveRegion = LiveRegionMode.Polite },
        cornerRadius = 15.dp,
        padding = PaddingValues(16.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                DotMatrix(size = 15.dp, color = colors.control, animated = animationsOn)
                Text(
                    text = statusText,
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(64.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(barColor),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(0.72f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(barColor),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(0.48f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(barColor),
            )
        }
    }
}

/** Hard certificate defect (hostname mismatch, expired, or not yet valid) — no skip option. */
@Composable
private fun HardCertificateProblemView(
    evaluation: CertificateEvaluation,
    serverName: String,
    onCopyDetails: () -> Unit,
) {
    val colors = Palette.colors
    val cert = evaluation.certificate
    val dateFormat = remember(YuyuStrings.isChinese()) {
        DateFormat.getDateInstance(DateFormat.MEDIUM, YuyuStrings.activeLocale())
    }
    val expiryDate = remember(cert.notAfterMs, dateFormat) { dateFormat.format(Date(cert.notAfterMs)) }

    val (headline, body) = when {
        CertificateProblem.HOSTNAME_MISMATCH in evaluation.problems ->
            YuyuInstanceStrings.t("This certificate isn’t for this address") to
                YuyuInstanceStrings.tf(
                    "It’s issued to %@, but you’re connecting to %@. This may be the wrong server, so Yuyu Code stopped and sent nothing.",
                    cert.subjectDisplayName,
                    cert.host,
                )
        CertificateProblem.EXPIRED in evaluation.problems ->
            YuyuInstanceStrings.tf("%@’s certificate has expired", serverName) to
                YuyuInstanceStrings.tf(
                    "It expired on %@. Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing.",
                    expiryDate,
                )
        else ->
            YuyuInstanceStrings.tf("%@’s certificate isn’t valid yet", serverName) to
                YuyuInstanceStrings.t(
                    "This device’s clock may be wrong. Check the date and time, then try again.",
                )
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(colors.dangerTint)
            .border(1.dp, colors.dangerBorder, RoundedCornerShape(16.dp))
            .padding(16.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.XCircle, size = 20.dp, tint = colors.danger)
            Text(
                text = headline,
                style = YuyuType.navTitle,
                color = colors.danger,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
        }
        Text(
            text = body,
            style = YuyuType.body.copy(lineHeight = 21.sp),
            color = colors.ink,
        )
        YuyuButton(
            text = YuyuInstanceStrings.t("Copy details"),
            icon = YuyuIcon.Copy,
            style = YuyuButtonStyle.Subtle,
            compact = true,
            onClick = onCopyDetails,
        )
    }
}

/** Certificate changed comparison card with aligned diff-highlighted 4-char groups. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CertificateChangedComparisonCard(
    serverName: String,
    previous: CertificateTrustRecord?,
    current: CertificateInfo,
    userFingerprint: String,
    onUserFingerprintChange: (String) -> Unit,
    enabled: Boolean,
    groupsPerLine: Int,
    focusRequester: FocusRequester? = null,
    onSubmitFingerprint: () -> Unit = {},
    onCopyDetails: () -> Unit,
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val matchResult = remember(userFingerprint, current.fingerprintSha256) {
        FingerprintFormat.compareUserInput(userFingerprint, current.fingerprintSha256)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(colors.dangerTint)
            .border(1.dp, colors.dangerBorder, RoundedCornerShape(16.dp))
            .padding(16.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(icon = YuyuIcon.Alert, size = 20.dp, tint = colors.danger)
            Text(
                text = YuyuInstanceStrings.tf("%@’s certificate changed", serverName),
                style = YuyuType.navTitle,
                color = colors.danger,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
        }
        Text(
            text = YuyuInstanceStrings.t(
                "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
            ),
            style = YuyuType.body.copy(lineHeight = 20.sp),
            color = colors.ink,
        )
        Text(
            text = YuyuInstanceStrings.t("Get the new fingerprint from IT. You can go on only if it matches."),
            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium, lineHeight = 19.sp),
            color = colors.ink2,
        )

        if (previous != null) {
            FingerprintGroupsBox(
                label = YuyuInstanceStrings.t("Fingerprint you trusted"),
                hex = previous.fingerprintSha256,
                compareAgainstHex = null,
                groupsPerLine = groupsPerLine,
                labelColor = colors.ink2,
            )
        }
        FingerprintGroupsBox(
            label = YuyuInstanceStrings.t("Fingerprint received now"),
            hex = current.fingerprintSha256,
            compareAgainstHex = previous?.fingerprintSha256,
            groupsPerLine = groupsPerLine,
            labelColor = colors.danger,
        )
        YuyuButton(
            text = YuyuInstanceStrings.t("Copy details"),
            icon = YuyuIcon.Copy,
            style = YuyuButtonStyle.Subtle,
            compact = true,
            onClick = onCopyDetails,
        )
    }

    SettingsGroupSection(header = YuyuInstanceStrings.t("New fingerprint from IT")) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuInstanceStrings.t("Get it in person, by phone or in a ticket, not from this page."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    modifier = Modifier.weight(1f, fill = false),
                )
                FingerprintMatchBadge(matchResult)
            }
            ServerTextInputField(
                value = userFingerprint,
                onValueChange = onUserFingerprintChange,
                placeholder = YuyuInstanceStrings.t("Paste the fingerprint from IT"),
                enabled = enabled,
                mono = true,
                singleLine = false,
                focusRequester = focusRequester,
                borderOverride = when (matchResult) {
                    FingerprintMatchResult.MATCH -> colors.success
                    FingerprintMatchResult.MISMATCH -> colors.danger
                    else -> null
                },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    imeAction = ImeAction.Done,
                ),
                keyboardActions = KeyboardActions(onDone = { onSubmitFingerprint() }),
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuButton(
                    text = YuyuInstanceStrings.t("Paste"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = enabled,
                    onClick = {
                        clipboard.getText()?.text?.let { pasted ->
                            onUserFingerprintChange(FingerprintFormat.formatGrouped(pasted.trim()))
                        }
                    },
                )
                if (userFingerprint.isNotEmpty()) {
                    YuyuButton(
                        text = YuyuInstanceStrings.t("Clear"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = enabled,
                        onClick = { onUserFingerprintChange("") },
                    )
                }
            }
            if (matchResult == FingerprintMatchResult.MISMATCH) {
                Text(
                    text = YuyuInstanceStrings.t(
                        "Don’t go on. This may not be your company’s server. Check with IT.",
                    ),
                    style = YuyuType.facts,
                    color = colors.danger,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CertificateVerificationSection(
    evaluation: CertificateEvaluation,
    discovery: InstanceDiscovery?,
    userFingerprint: String,
    onUserFingerprintChange: (String) -> Unit,
    enabled: Boolean,
    groupsPerLine: Int,
    focusRequester: FocusRequester? = null,
    onSubmitFingerprint: () -> Unit = {},
) {
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val animationsOn = remember(context) { isSystemAnimationEnabled(context) }
    val cert = evaluation.certificate
    val matchResult = remember(userFingerprint, cert.fingerprintSha256) {
        FingerprintFormat.compareUserInput(userFingerprint, cert.fingerprintSha256)
    }
    val dateFormat = remember(YuyuStrings.isChinese()) {
        DateFormat.getDateInstance(DateFormat.MEDIUM, YuyuStrings.activeLocale())
    }
    val fromDate = remember(cert.notBeforeMs, dateFormat) { dateFormat.format(Date(cert.notBeforeMs)) }
    val toDate = remember(cert.notAfterMs, dateFormat) { dateFormat.format(Date(cert.notAfterMs)) }

    if (cert.systemTrusted && !evaluation.requiresFingerprintConfirmation) {
        // System-trusted certificate (compact, calm card; no IT paste required)
        SettingsGroupSection(
            header = YuyuInstanceStrings.t("Certificate"),
            headerTrailing = {
                YuyuTag(
                    text = YuyuInstanceStrings.t("Trusted by this device"),
                    color = colors.success,
                    background = colors.successTint,
                )
            },
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuInstanceStrings.tf("Issued by %@, valid until %@.", cert.issuerDisplayName, toDate),
                    style = YuyuType.body,
                    color = colors.ink,
                )
                Text(
                    text = YuyuInstanceStrings.tf("Issued to %@, valid until %@.", cert.subjectDisplayName, toDate),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            SettingsRowDivider(startIndent = 14.dp)
            CertificateDetailsDisclosure(
                cert = cert,
                discovery = discovery,
                fromDate = fromDate,
                toDate = toDate,
                animationsOn = animationsOn,
            )
        }
        return
    }

    // Self-signed certificate review card
    SettingsGroupSection(
        header = YuyuInstanceStrings.t("Check the certificate"),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = YuyuInstanceStrings.t(
                    "This server uses your company’s own certificate, which this device doesn’t know yet. Check it once to be sure it’s really your company’s server.",
                ),
                style = YuyuType.facts.copy(lineHeight = 19.sp),
                color = colors.ink2,
            )
            FingerprintGroupsBox(
                label = YuyuInstanceStrings.t("Fingerprint from the server"),
                hex = cert.fingerprintSha256,
                compareAgainstHex = null,
                groupsPerLine = groupsPerLine,
                labelColor = colors.ink,
            )
        }

        SettingsRowDivider(startIndent = 14.dp)

        // IT fingerprint comparison box
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.ShieldCheck, size = 18.dp, tint = colors.ink2)
                    Text(
                        text = YuyuInstanceStrings.t("Fingerprint from IT"),
                        style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                }
                FingerprintMatchBadge(matchResult)
            }
            Text(
                text = YuyuInstanceStrings.t("Get it in person, by phone or in a ticket, not from this page."),
                style = YuyuType.facts,
                color = colors.ink3,
            )
            ServerTextInputField(
                value = userFingerprint,
                onValueChange = onUserFingerprintChange,
                placeholder = YuyuInstanceStrings.t("Paste the fingerprint from IT"),
                enabled = enabled,
                mono = true,
                singleLine = false,
                focusRequester = focusRequester,
                borderOverride = when (matchResult) {
                    FingerprintMatchResult.MATCH -> colors.success
                    FingerprintMatchResult.MISMATCH -> colors.danger
                    else -> null
                },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    imeAction = ImeAction.Done,
                ),
                keyboardActions = KeyboardActions(onDone = { onSubmitFingerprint() }),
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuButton(
                    text = YuyuInstanceStrings.t("Paste"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = enabled,
                    onClick = {
                        clipboard.getText()?.text?.let { pasted ->
                            onUserFingerprintChange(FingerprintFormat.formatGrouped(pasted.trim()))
                        }
                    },
                )
                if (userFingerprint.isNotEmpty()) {
                    YuyuButton(
                        text = YuyuInstanceStrings.t("Clear"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        enabled = enabled,
                        onClick = { onUserFingerprintChange("") },
                    )
                }
            }
            if (matchResult == FingerprintMatchResult.MISMATCH) {
                Text(
                    text = YuyuInstanceStrings.t(
                        "Don’t go on. This may not be your company’s server. Check with IT.",
                    ),
                    style = YuyuType.facts,
                    color = colors.danger,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }

            // Collapsible "No fingerprint?" help
            var noFpOpen by remember { mutableStateOf(false) }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .clickable { noFpOpen = !noFpOpen }
                    .padding(vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = YuyuInstanceStrings.t("No fingerprint?"),
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = colors.control,
                    )
                    YuyuIconView(
                        icon = if (noFpOpen) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                        size = 14.dp,
                        tint = colors.control,
                    )
                }
                AnimatedVisibility(
                    visible = noFpOpen,
                    enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
                    exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
                ) {
                    Text(
                        text = YuyuInstanceStrings.t(
                            "Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked.",
                        ),
                        style = YuyuType.facts.copy(lineHeight = 18.sp),
                        color = colors.ink3,
                    )
                }
            }
        }

        SettingsRowDivider(startIndent = 14.dp)

        // Domain & validity row
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = YuyuInstanceStrings.t("Domain & validity"),
                    style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                    color = colors.ink,
                )
                YuyuTag(
                    text = YuyuInstanceStrings.t("OK"),
                    color = colors.success,
                    background = colors.successTint,
                )
            }
            Text(
                text = YuyuInstanceStrings.tf("Issued to %@, valid until %@.", cert.subjectDisplayName, toDate),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }

        SettingsRowDivider(startIndent = 14.dp)

        CertificateDetailsDisclosure(
            cert = cert,
            discovery = discovery,
            fromDate = fromDate,
            toDate = toDate,
            animationsOn = animationsOn,
        )
    }
}

@Composable
private fun FingerprintMatchBadge(matchResult: FingerprintMatchResult) {
    val colors = Palette.colors
    when (matchResult) {
        FingerprintMatchResult.MATCH -> YuyuTag(
            text = YuyuInstanceStrings.t("They match"),
            color = colors.success,
            background = colors.successTint,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        FingerprintMatchResult.MISMATCH -> YuyuTag(
            text = YuyuInstanceStrings.t("They don’t match"),
            color = colors.danger,
            background = colors.dangerTint,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        FingerprintMatchResult.INVALID_FORMAT -> YuyuTag(
            text = YuyuInstanceStrings.t("Invalid format"),
            color = colors.att,
            background = colors.attTint,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        FingerprintMatchResult.EMPTY -> Unit
    }
}

/** Renders 4-char hex groups (4 per line on phone, 8 per line on tablet) with optional diff highlighting. */
@Composable
private fun FingerprintGroupsBox(
    label: String,
    hex: String,
    compareAgainstHex: String?,
    groupsPerLine: Int,
    labelColor: Color,
) {
    val colors = Palette.colors
    val groups = remember(hex) {
        (FingerprintFormat.normalizeInput(hex) ?: hex).chunked(4)
    }
    val baselineGroups = remember(compareAgainstHex) {
        compareAgainstHex?.let { (FingerprintFormat.normalizeInput(it) ?: it).chunked(4) }
    }
    val speechText = remember(label, groups) {
        "$label, ${groups.joinToString(", ")}"
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.subtle)
            .border(0.5.dp, colors.line, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .semantics { contentDescription = speechText },
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
            color = labelColor,
        )
        SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                val rows = groups.chunked(groupsPerLine)
                rows.forEachIndexed { rowIndex, rowGroups ->
                    val lineText = buildAnnotatedString {
                        rowGroups.forEachIndexed { colIndex, grp ->
                            if (colIndex > 0) append(" ")
                            val globalIdx = rowIndex * groupsPerLine + colIndex
                            val differs = baselineGroups != null && baselineGroups.getOrNull(globalIdx) != grp
                            if (differs) {
                                withStyle(
                                    SpanStyle(
                                        color = colors.danger,
                                        fontWeight = FontWeight.Bold,
                                        background = colors.dangerTint,
                                    ),
                                ) {
                                    append(grp)
                                }
                            } else {
                                withStyle(SpanStyle(color = colors.ink)) {
                                    append(grp)
                                }
                            }
                        }
                    }
                    Text(
                        text = lineText,
                        style = YuyuType.mono.copy(
                            fontFamily = YuyuMonoFont,
                            fontSize = 13.sp,
                            lineHeight = 20.sp,
                            fontWeight = FontWeight.Medium,
                        ),
                    )
                }
            }
        }
    }
}

@Composable
private fun CertificateDetailsDisclosure(
    cert: CertificateInfo,
    discovery: InstanceDiscovery?,
    fromDate: String,
    toDate: String,
    animationsOn: Boolean,
) {
    val colors = Palette.colors
    var expanded by remember(cert.fingerprintSha256) { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { expanded = !expanded }
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = if (expanded) YuyuInstanceStrings.t("Hide details") else YuyuInstanceStrings.t("Details"),
                style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                color = colors.ink2,
            )
            YuyuIconView(
                icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                size = 15.dp,
                tint = colors.ink3,
            )
        }
        AnimatedVisibility(
            visible = expanded,
            enter = if (animationsOn) fadeIn() + expandVertically() else EnterTransition.None,
            exit = if (animationsOn) fadeOut() + shrinkVertically() else ExitTransition.None,
        ) {
            SelectionContainer {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                        .padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    discovery?.let { disc ->
                        DetailMonoLine(YuyuInstanceStrings.t("Server ID"), disc.instanceId)
                        disc.oidcProvider?.issuer?.let { issuer ->
                            DetailMonoLine(YuyuInstanceStrings.t("Sign-in service"), issuer)
                        }
                        DetailMonoLine(YuyuInstanceStrings.t("Minimum version"), disc.minimumClientVersion)
                    }
                    DetailMonoLine(YuyuInstanceStrings.t("Issuer"), cert.issuer)
                    DetailMonoLine(
                        YuyuInstanceStrings.t("Valid"),
                        YuyuInstanceStrings.tf("%@ to %@", fromDate, toDate),
                    )
                    DetailMonoLine(YuyuInstanceStrings.t("Full fingerprint (SHA-256)"), cert.fingerprintSha256)
                }
            }
        }
    }
}

@Composable
private fun DetailMonoLine(label: String, value: String) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(
            text = label,
            style = YuyuType.tag,
            color = colors.ink3,
        )
        Text(
            text = value,
            style = YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 11.5.sp, lineHeight = 16.sp),
            color = colors.ink2,
        )
    }
}

@Composable
private fun EgressDisclosureSection(policy: EffectiveInstancePolicy) {
    val colors = Palette.colors
    SettingsGroupSection(
        header = YuyuInstanceStrings.t("Internet use"),
        headerTrailing = {
            YuyuTag(
                text = if (policy.isPrivateInstance) YuyuInstanceStrings.t("Off") else YuyuInstanceStrings.t("On"),
                color = colors.ink2,
                background = colors.subtle,
            )
        },
        contentPadding = PaddingValues(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (policy.isPrivateInstance) {
                PolicyBulletRow(
                    icon = YuyuIcon.Globe,
                    iconTint = colors.ink2,
                    title = YuyuInstanceStrings.t("No official service, public relays, marketplace or public updates"),
                    detail = YuyuInstanceStrings.t("Everything goes through your company’s network"),
                )
            }
            if (policy.allowedModelHosts.isNotEmpty()) {
                PolicyBulletRow(
                    icon = YuyuIcon.Cpu,
                    iconTint = colors.primaryInk,
                    title = YuyuInstanceStrings.t("Models"),
                    detail = policy.allowedModelHosts.joinToString(", "),
                )
            }
            if (policy.allowedCodeHosts.isNotEmpty()) {
                PolicyBulletRow(
                    icon = YuyuIcon.Branch,
                    iconTint = colors.primaryInk,
                    title = YuyuInstanceStrings.t("Code"),
                    detail = policy.allowedCodeHosts.joinToString(", "),
                )
            }
        }
    }
}

@Composable
private fun RecoveryDisclosureSection(recovery: InstanceRecoveryPolicy) {
    val colors = Palette.colors
    val eachTeamDecides = recovery == InstanceRecoveryPolicy.COMPANY_OPTIONAL
    SettingsGroupSection(
        header = YuyuInstanceStrings.t("Who can recover team content"),
        headerTrailing = {
            YuyuTag(
                text = if (eachTeamDecides) {
                    YuyuInstanceStrings.t("Each team decides")
                } else {
                    YuyuInstanceStrings.t("Members only")
                },
                color = if (eachTeamDecides) colors.att else colors.success,
                background = if (eachTeamDecides) colors.attTint else colors.successTint,
            )
        },
        contentPadding = PaddingValues(14.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (eachTeamDecides) {
                PolicyBulletRow(
                    icon = YuyuIcon.Alert,
                    iconTint = colors.att,
                    title = YuyuInstanceStrings.t("Teams can choose to let your company recover content"),
                    detail = YuyuInstanceStrings.t(
                        "It takes two people to approve, goes to one chosen device, and is always on record. Before you join a team, you’ll see what it chose.",
                    ),
                )
            } else {
                PolicyBulletRow(
                    icon = YuyuIcon.CheckCircle,
                    iconTint = colors.success,
                    title = YuyuInstanceStrings.t("Only members’ devices can open team content"),
                    detail = YuyuInstanceStrings.t("Not your company, not the server’s admins."),
                )
            }
            PolicyBulletRow(
                icon = YuyuIcon.CheckCircle,
                iconTint = colors.success,
                title = YuyuInstanceStrings.t("Your own content isn’t included"),
                detail = YuyuInstanceStrings.t("Your skills, prompts, memory and sessions never go up."),
            )
        }
    }
}

@Composable
private fun PolicyBulletRow(
    icon: YuyuIcon,
    iconTint: Color,
    title: String,
    detail: String,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 18.dp,
            tint = iconTint,
            modifier = Modifier.padding(top = 2.dp),
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = YuyuType.rowTitle.copy(fontSize = 14.5.sp, fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            Text(
                text = detail,
                style = YuyuType.facts.copy(lineHeight = 18.sp),
                color = colors.ink3,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FactDetailRow(
    label: String,
    note: String?,
    value: String?,
    monoTag: String?,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier.fillMaxWidth().padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = label,
                style = YuyuType.rowTitle.copy(fontWeight = FontWeight.Medium),
                color = colors.ink,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (!value.isNullOrBlank()) {
                    Text(
                        text = value,
                        style = YuyuType.body.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink,
                    )
                }
                if (!monoTag.isNullOrBlank()) {
                    Text(
                        text = monoTag,
                        style = YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 12.5.sp),
                        color = colors.ink2,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(colors.subtle)
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    )
                }
            }
        }
        if (!note.isNullOrBlank()) {
            Text(
                text = note,
                style = YuyuType.facts.copy(lineHeight = 18.sp),
                color = colors.ink3,
            )
        }
    }
}

@Composable
private fun ServerTextInputField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    enabled: Boolean,
    mono: Boolean,
    singleLine: Boolean,
    focusRequester: FocusRequester? = null,
    borderOverride: Color? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(12.dp)
    val textStyle = (if (mono) YuyuType.mono.copy(fontFamily = YuyuMonoFont, fontSize = 13.5.sp) else YuyuType.body)
        .copy(color = colors.ink)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = if (singleLine) 46.dp else 72.dp)
            .clip(shape)
            .background(colors.subtle)
            .border(
                width = if (borderOverride != null) 1.25.dp else 0.75.dp,
                color = borderOverride ?: colors.lineStrong,
                shape = shape,
            )
            .padding(horizontal = 12.dp, vertical = 11.dp),
        contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
    ) {
        if (value.isEmpty()) {
            Text(
                text = placeholder,
                style = textStyle.copy(color = colors.faint),
            )
        }
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            singleLine = singleLine,
            textStyle = textStyle,
            cursorBrush = SolidColor(colors.control),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            modifier = Modifier
                .fillMaxWidth()
                .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier),
        )
    }
}

private fun formatCertificateCopyDetails(cert: CertificateInfo): String = buildString {
    appendLine("Host: ${cert.host}")
    appendLine("Subject: ${cert.subject}")
    appendLine("Issuer: ${cert.issuer}")
    appendLine("SHA-256: ${cert.fingerprintSha256}")
    append("Valid: ${Date(cert.notBeforeMs)} - ${Date(cert.notAfterMs)}")
}

internal fun describeOriginProblem(problem: OriginProblem): String = when (problem) {
    OriginProblem.EMPTY, OriginProblem.MALFORMED ->
        YuyuInstanceStrings.t("That’s not an address. Start with https://, like https://yuyu.example.com")
    OriginProblem.HTTPS_REQUIRED ->
        YuyuInstanceStrings.t("Company server addresses start with https://.")
    OriginProblem.CREDENTIALS_FORBIDDEN, OriginProblem.PATH_OR_QUERY_FORBIDDEN ->
        YuyuInstanceStrings.t("Enter only the server address without a username, password, or path.")
    OriginProblem.OFFICIAL_DOMAIN ->
        YuyuInstanceStrings.t("Use the official service for Yuyu Code’s own address.")
}

internal fun describeDiscoveryError(error: DiscoveryError): String = when (error) {
    DiscoveryError.INVALID_RESPONSE, DiscoveryError.UNSUPPORTED_RECOVERY, DiscoveryError.INVALID_POLICY ->
        YuyuInstanceStrings.t("This isn’t a Yuyu Code company server. Check the address or ask IT.")
    DiscoveryError.UNSUPPORTED_SCHEMA ->
        YuyuInstanceStrings.t("This server uses a newer format. Update Yuyu Code, then try again.")
    DiscoveryError.ORIGIN_MISMATCH ->
        YuyuInstanceStrings.t(
            "The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address.",
        )
    DiscoveryError.MISSING_OIDC_PROVIDER ->
        YuyuInstanceStrings.t("This company server has no company sign-in set up yet. Ask IT to check it.")
}

internal fun describeCompanySignInTitleAndBody(failure: SignInFailure, serverName: String): Pair<String, String> = when (failure) {
    SignInFailure.UPGRADE_REQUIRED -> YuyuInstanceStrings.t("Update Yuyu Code first") to
        YuyuInstanceStrings.t("Update Yuyu Code, then try again.")
    SignInFailure.CERTIFICATE_CHANGED -> YuyuInstanceStrings.tf("%@’s certificate changed", serverName) to
        YuyuInstanceStrings.t(
            "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
        )
    SignInFailure.POLICY_BLOCKED -> YuyuInstanceStrings.tf("%@’s settings need an update", serverName) to
        YuyuInstanceStrings.t(
            "To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it.",
        )
    SignInFailure.DISABLED -> YuyuInstanceStrings.tf("Your %@ account is turned off", serverName) to
        YuyuInstanceStrings.t(
            "Ask your company’s IT. Your own computers and sessions aren’t affected.",
        )
    SignInFailure.NOT_ALLOWED -> YuyuInstanceStrings.t("Your company account isn’t set up for Yuyu Code") to
        YuyuInstanceStrings.t("Ask IT to give your account access, then try again.")
    SignInFailure.NETWORK -> YuyuInstanceStrings.tf("Can’t connect to %@", serverName) to
        YuyuInstanceStrings.t(
            "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
        )
    SignInFailure.SERVICE, SignInFailure.DEVICE_LIMIT, SignInFailure.LOCAL ->
        YuyuInstanceStrings.t("Sign-in didn’t finish") to
            YuyuInstanceStrings.tf(
                "%@ didn’t accept this sign-in. Try again, and ask IT if it keeps happening.",
                serverName,
            )
}

internal fun describeCompanySignInFailure(failure: SignInFailure, serverName: String): String {
    val (title, body) = describeCompanySignInTitleAndBody(failure, serverName)
    return "$title\n$body"
}
