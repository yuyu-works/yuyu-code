package com.anzhiyu.yuyucode.android.ui.instances

import android.content.Context
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppPhase
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.CompanySignIn
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.android.ui.settings.SettingsRowDivider
import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateProbeResult
import com.anzhiyu.yuyucode.kit.instance.CertificateProblem
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustKind
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustRecord
import com.anzhiyu.yuyucode.kit.instance.CertificateVerifier
import com.anzhiyu.yuyucode.kit.instance.CompanyOriginResult
import com.anzhiyu.yuyucode.kit.instance.DiscoveryError
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstanceIdentityMismatchException
import com.anzhiyu.yuyucode.kit.instance.InstanceLimitReachedException
import com.anzhiyu.yuyucode.kit.instance.InstanceOrigin
import com.anzhiyu.yuyucode.kit.instance.InstanceRegistryStore
import com.anzhiyu.yuyucode.kit.instance.OriginProblem
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.instance.ServerSetupText
import java.net.SocketTimeoutException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class AddStep { Address, BadCertificate, Fingerprint, Blocked, Review }

/** Why the flow could not go on, in the words shown to the user. */
private data class AddProblem(
    val text: String,
    val canRetry: Boolean = false,
    /** The server at this address, when it was added before. */
    val known: ServerInstance? = null,
)

/** What the user brought along from IT to the address step, and how that is called at the next one. */
private data class BroughtSetup(val setup: ServerSetupText, val source: String)

/**
 * What the pages of [AddCompanyServerScreen] share. Nothing of the server is kept before the user
 * trusts it, and nothing of the user is sent.
 */
@Stable
private class AddServerFlow(
    private val app: AppModel,
    private val scope: CoroutineScope,
    addressState: MutableState<String>,
) {
    var address by addressState
        private set
    var fingerprint by mutableStateOf("")
        private set

    /** Where the fingerprint came from, unless the user entered it next to the server's. */
    var fingerprintSource by mutableStateOf<String?>(null)
        private set
    var origin by mutableStateOf<String?>(null)
        private set
    var certificate by mutableStateOf<CertificateInfo?>(null)
        private set
    var discovery by mutableStateOf<InstanceDiscovery?>(null)
        private set
    var problem by mutableStateOf<AddProblem?>(null)
        private set
    var isConnecting by mutableStateOf(false)
        private set

    private var job: Job? = null
    private var brought: BroughtSetup? = null

    /** The server the fingerprint in the field was entered for. */
    private var fingerprintOrigin: String? = null

    val host: String get() = origin?.let(InstanceOrigin::hostAuthority).orEmpty()

    val wasCheckedByFingerprint: Boolean get() = certificate?.systemTrusted == false

    /** The server as it would be saved, to see what it means before it is. */
    val candidate: ServerInstance?
        get() {
            val origin = origin ?: return null
            return app.companyServer(origin, discovery ?: return null, trust() ?: return null)
        }

    /** What keeps this app from using the server, if anything does. */
    val block: ServerCondition?
        get() = candidate?.let { serverCondition(it, app.instanceManager.evaluatePolicy(it)) }
            ?.takeIf { it != ServerCondition.SignedOut }

    val step: AddStep
        get() {
            val seen = certificate ?: return AddStep.Address
            return when {
                !evaluate(seen).isTechnicallyValid -> AddStep.BadCertificate
                discovery == null -> AddStep.Fingerprint
                block != null -> AddStep.Blocked
                else -> AddStep.Review
            }
        }

    val isFingerprintConfirmed: Boolean get() = certificate?.let { evaluate(it).canConfirmTrust(fingerprint) } == true

    fun editAddress(text: String) {
        stop()
        address = text
        problem = null
    }

    fun editFingerprint(text: String, source: String? = null) {
        fingerprint = text
        fingerprintSource = source
    }

    /** Takes over what [text] from IT says, and returns false when it says nothing this app can read. */
    fun takeSetup(text: String, source: String): Boolean {
        val setup = ServerSetupText.parse(text) ?: return false
        brought = BroughtSetup(setup, source)
        setup.origin?.let(::editAddress)
        return true
    }

    /** Takes over the fingerprint in [text], next to the one the server sent. */
    fun takeFingerprint(text: String, source: String): Boolean {
        val hex = ServerSetupText.parse(text)?.fingerprintSha256 ?: return false
        editFingerprint(hex, source)
        return true
    }

    /** Asks the server at the address who it is. What was wrong the last time stays to be read meanwhile. */
    fun connect() {
        if (isConnecting) return
        val parsed = when (val result = InstanceOrigin.normalizeCompanyInput(address)) {
            is CompanyOriginResult.Invalid -> {
                problem = AddProblem(describe(result.problem))
                return
            }
            is CompanyOriginResult.Valid -> result
        }
        address = parsed.origin
        refusal(parsed.origin)?.let {
            problem = it
            return
        }
        origin = parsed.origin
        work { lookUp(parsed.origin) }
    }

    private fun refusal(origin: String): AddProblem? {
        val registry = app.instanceManager.registry
        val known = registry.findByOrigin(origin)?.takeIf { it.isSelfHosted }
        val locked = app.state.value.managedPolicy?.lockedInstanceOrigin
        return when {
            !app.instanceManager.isOriginAllowedByManagedPolicy(origin) -> AddProblem(
                if (locked == null) {
                    t("This device is managed by your company and can only use its company server.")
                } else {
                    tf("This device can only use %@", InstanceOrigin.hostAuthority(locked) ?: locked)
                },
            )
            known != null -> AddProblem(tf("You’ve already added %@.", known.name), known = known)
            registry.currentState.instances.count { it.isSelfHosted } >= InstanceRegistryStore.MAX_COMPANY_SERVERS ->
                AddProblem(t("You can add up to 31 company servers. Remove one you don’t use, then try again."))
            else -> null
        }
    }

    /** Goes on from a matching fingerprint. */
    fun confirmFingerprint() {
        val origin = origin ?: return
        val seen = certificate ?: return
        if (!isConnecting && isFingerprintConfirmed) work { readServer(origin, seen) }
    }

    /** Reads the server's settings again, once IT may have changed them. */
    fun readAgain() {
        val origin = origin ?: return
        val seen = certificate ?: return
        if (!isConnecting) work { readServer(origin, seen) }
    }

    fun trustAndSignIn(context: Context) {
        val origin = origin ?: return
        val found = discovery ?: return
        val trust = trust() ?: return
        runCatching { app.saveCompanyServer(origin, found, trust) }
            .onSuccess {
                problem = null
                app.startCompanySignIn(context, it.key)
            }
            .onFailure {
                problem = AddProblem(
                    when (it) {
                        is InstanceLimitReachedException ->
                            t("You can add up to 31 company servers. Remove one you don’t use, then try again.")
                        is InstanceIdentityMismatchException -> tf("%@ is now a different server", host)
                        else -> t("Something went wrong on this device. Try again.")
                    },
                )
            }
    }

    /** One step back, with everything entered still there. Returns false at the first one. */
    fun goBack(): Boolean {
        stop()
        val from = step
        problem = null
        discovery = null
        val wasPastCertificate = from == AddStep.Review || from == AddStep.Blocked
        if (!wasPastCertificate || !wasCheckedByFingerprint) certificate = null
        return from != AddStep.Address
    }

    fun backToAddress() {
        while (step != AddStep.Address) goBack()
    }

    fun stop() {
        job?.cancel()
        isConnecting = false
    }

    private fun work(block: suspend () -> Unit) {
        job?.cancel()
        isConnecting = true
        job = scope.launch {
            block()
            isConnecting = false
        }
    }

    private suspend fun lookUp(origin: String) {
        if (!app.isDeviceOnline()) {
            problem = AddProblem(t("This device is offline. Connect, then try again."), canRetry = true)
            return
        }
        when (val probe = app.probeServerCertificate(origin)) {
            is CertificateProbeResult.Failed -> {
                certificate = null
                problem = unreachable(probe.cause)
            }
            is CertificateProbeResult.Observed -> {
                val evaluation = evaluate(probe.certificate)
                if (evaluation.isTechnicallyValid && !evaluation.requiresFingerprintConfirmation) {
                    readServer(origin, probe.certificate)
                } else {
                    showCertificate(origin, probe.certificate)
                }
            }
        }
    }

    private fun showCertificate(origin: String, seen: CertificateInfo) {
        problem = null
        discovery = null
        certificate = seen
        if (fingerprintOrigin == origin && fingerprint.isNotEmpty()) return
        fingerprintOrigin = origin
        val own = brought?.takeIf { it.setup.origin == null || it.setup.origin == origin }
        val hex = own?.setup?.fingerprintSha256
        editFingerprint(hex.orEmpty(), source = own?.source.takeIf { hex != null })
    }

    private suspend fun readServer(origin: String, seen: CertificateInfo) {
        val host = InstanceOrigin.hostAuthority(origin) ?: seen.host
        when (val result = app.fetchServerDiscovery(origin, trust(origin, seen))) {
            is InstanceDiscoveryResult.Success -> {
                problem = null
                certificate = seen
                discovery = result.discovery
            }
            is InstanceDiscoveryResult.CertificateChanged -> showCertificate(origin, result.current)
            InstanceDiscoveryResult.RedirectRejected -> refuseAddress(
                t("This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address."),
            )
            is InstanceDiscoveryResult.HttpError -> if (result.statusCode in 500..599) {
                problem = AddProblem(failingPage(host).text, canRetry = true)
            } else {
                refuseAddress(t("This isn’t a Yuyu Code company server. Check the address or ask IT."))
            }
            is InstanceDiscoveryResult.InvalidDocument -> refuseAddress(describe(result.error))
            is InstanceDiscoveryResult.NetworkError -> problem = unreachable(result.cause)
        }
    }

    /** The address itself is wrong, so this is where the user goes on. */
    private fun refuseAddress(text: String) {
        certificate = null
        discovery = null
        problem = AddProblem(text)
    }

    private fun unreachable(cause: Throwable?): AddProblem {
        val timedOut = generateSequence(cause) { it.cause }.take(12).any { it is SocketTimeoutException }
        return AddProblem(
            tf(
                if (timedOut) {
                    "%@ didn’t answer. Check that you’re on your company’s network or VPN."
                } else {
                    "Can’t reach %@. Check that you’re on your company’s network or VPN, and that the address is right."
                },
                host,
            ),
            canRetry = true,
        )
    }

    private fun evaluate(seen: CertificateInfo) =
        CertificateVerifier.evaluate(seen, previousTrust = null, nowMs = System.currentTimeMillis())

    private fun trust(): CertificateTrustRecord? {
        return trust(origin ?: return null, certificate ?: return null)
    }

    private fun trust(origin: String, seen: CertificateInfo) = CertificateTrustRecord.fromObserved(
        observed = seen,
        hostAuthority = InstanceOrigin.hostAuthority(origin) ?: seen.host,
        confirmedAtMs = System.currentTimeMillis(),
    )

    private fun describe(problem: OriginProblem): String = when (problem) {
        OriginProblem.EMPTY, OriginProblem.MALFORMED ->
            t("That’s not an address. Start with https://, like https://yuyu.example.com")
        OriginProblem.HTTPS_REQUIRED -> t("Company server addresses start with https://.")
        OriginProblem.CREDENTIALS_FORBIDDEN, OriginProblem.PATH_OR_QUERY_FORBIDDEN ->
            t("Enter only the server address without a path, like https://yuyu.example.com")
        OriginProblem.OFFICIAL_DOMAIN ->
            t("That’s the official service address, so you don’t need to add it as a company server.")
    }

    private fun describe(error: DiscoveryError): String = when (error) {
        DiscoveryError.INVALID_RESPONSE, DiscoveryError.UNSUPPORTED_RECOVERY, DiscoveryError.INVALID_POLICY ->
            t("This isn’t a Yuyu Code company server. Check the address or ask IT.")
        DiscoveryError.UNSUPPORTED_SCHEMA -> t("This server uses a newer format. Update Yuyu Code, then try again.")
        DiscoveryError.ORIGIN_MISMATCH -> t(
            "The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address.",
        )
        DiscoveryError.MISSING_OIDC_PROVIDER ->
            t("This company server has no company sign-in set up yet. Ask IT to check it.")
    }

    private fun t(key: String) = YuyuInstanceStrings.t(key)

    private fun tf(key: String, vararg args: Any?) = YuyuInstanceStrings.tf(key, *args)
}

/**
 * Adds a company server one page at a time: its address, its fingerprint when this device does not
 * know its certificate, what using it means, and the sign-in in the browser. The user's own computers
 * stay in use until that sign-in has worked.
 */
@Composable
fun AddCompanyServerScreen(app: AppModel, onBack: () -> Unit, initialOrigin: String? = null) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val signIn by app.companySignIn.collectAsState()
    val scope = rememberCoroutineScope()
    val filledInOrigin = ui.managedPolicy?.lockedInstanceOrigin
    val address = rememberSaveable(filledInOrigin) { mutableStateOf(filledInOrigin ?: initialOrigin.orEmpty()) }
    val flow = remember(app, address) { AddServerFlow(app, scope, address) }
    var isScanning by rememberSaveable { mutableStateOf(false) }
    var checkingKey by rememberSaveable { mutableStateOf<String?>(null) }

    // A sign-in to a server that is not in use belongs here, also one the app was reopened with.
    val ownSignIn = signIn?.takeIf {
        it.instanceKey != ui.activeInstance.key || ui.phase == AppPhase.Welcome
    }
    val signingInTo = ownSignIn?.let { own -> ui.instances.firstOrNull { it.key == own.instanceKey } }
    val openedForKey = remember { ownSignIn?.instanceKey }
    LaunchedEffect(ownSignIn == null) {
        val isOver = openedForKey != null && ownSignIn == null && openedForKey != app.state.value.activeInstance.key
        if (isOver && flow.step == AddStep.Address) onBack()
    }

    fun goBack() {
        when {
            isScanning -> isScanning = false
            checkingKey != null -> checkingKey = null
            signingInTo != null -> app.cancelCompanySignIn()
            !flow.goBack() -> onBack()
        }
    }

    BackHandler(
        enabled = isScanning || checkingKey != null || signingInTo != null || flow.step != AddStep.Address,
        onBack = ::goBack,
    )

    YuyuProtectedSurface {
        val keyToCheck = checkingKey
        when {
            isScanning -> ServerSetupScanner(
                app = app,
                onRead = { text, source ->
                    val isRead = if (flow.step == AddStep.Fingerprint) {
                        flow.takeFingerprint(text, source)
                    } else {
                        flow.takeSetup(text, source)
                    }
                    if (isRead) isScanning = false
                    isRead
                },
                onClose = { isScanning = false },
            )
            keyToCheck != null -> VerifyServerCertificateScreen(
                app = app,
                instanceKey = keyToCheck,
                onBack = { checkingKey = null },
            )
            ownSignIn != null && signingInTo != null -> SignInStep(
                app = app,
                server = signingInTo,
                signIn = ownSignIn,
                onBack = ::goBack,
                onCheckCertificate = { checkingKey = it },
                onLeave = onBack,
            )
            else -> when (flow.step) {
                AddStep.Address -> AddressStep(
                    app = app,
                    flow = flow,
                    isFilledIn = filledInOrigin != null,
                    onBack = ::goBack,
                    onScan = { isScanning = true },
                )
                AddStep.BadCertificate, AddStep.Blocked -> StoppedStep(app, flow, onBack = ::goBack, onClose = onBack)
                AddStep.Fingerprint -> FingerprintStep(flow, onBack = ::goBack, onClose = onBack, onScan = { isScanning = true })
                AddStep.Review -> ReviewStep(app, flow, onBack = ::goBack, onClose = onBack)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AddressStep(
    app: AppModel,
    flow: AddServerFlow,
    isFilledIn: Boolean,
    onBack: () -> Unit,
    onScan: () -> Unit,
) {
    val t = YuyuInstanceStrings::t
    val colors = Palette.colors
    val context = LocalContext.current
    val focusRequester = remember { FocusRequester() }
    val problem = flow.problem
    val known = problem?.known

    LaunchedEffect(Unit) {
        if (!isFilledIn && flow.address.isEmpty()) runCatching { focusRequester.requestFocus() }
    }

    fun goOn() {
        when {
            known == null -> flow.connect()
            app.state.value.phase == AppPhase.Welcome -> app.startCompanySignIn(context, known.key)
            known.key == app.state.value.activeInstance.key -> onBack()
            else -> app.switchInstance(known.key)
        }
    }

    ServerReviewScaffold(
        title = t("Add company server"),
        subtitle = t("Not connected"),
        onBack = onBack,
        notes = listOf(t("This only reads what the server shows everyone. Your account isn’t sent.")),
        secondaryLabel = t("Cancel"),
        onSecondary = { if (flow.isConnecting) flow.stop() else onBack() },
        primaryLabel = when {
            flow.isConnecting -> t("Connecting…")
            known != null -> YuyuInstanceStrings.tf("Open %@", known.name)
            problem?.canRetry == true -> t("Try again")
            else -> t("Next")
        },
        primaryEnabled = flow.address.isNotBlank(),
        isBusy = flow.isConnecting,
        onPrimary = ::goOn,
    ) { _, _ ->
        SettingsGroupSection(header = t("Server")) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(text = t("Address"), style = YuyuType.rowTitle, color = colors.ink)
                ServerTextInputField(
                    value = flow.address,
                    onValueChange = flow::editAddress,
                    label = t("Address"),
                    placeholder = "https://yuyu.example.com",
                    enabled = !isFilledIn,
                    focusRequester = focusRequester,
                    borderOverride = colors.danger.takeIf { problem != null && known == null },
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                        keyboardType = KeyboardType.Uri,
                        imeAction = ImeAction.Next,
                    ),
                    keyboardActions = KeyboardActions(onNext = { if (flow.address.isNotBlank()) goOn() }),
                )
                Text(
                    text = problem?.text
                        ?: if (isFilledIn) t("Your company filled this in for you.") else t("The address from your company’s IT."),
                    style = YuyuType.facts,
                    color = if (problem != null && known == null) colors.danger else colors.ink3,
                    modifier = Modifier.semantics { if (problem != null) liveRegion = LiveRegionMode.Polite },
                )
                if (!isFilledIn) {
                    ServerHelpDisclosure(title = t("Have setup text or a QR code?")) {
                        SetupTextBox(onTake = flow::takeSetup, onScan = onScan)
                    }
                }
            }
        }
        if (flow.isConnecting) ConnectingCard(flow.host)
    }
}

/** Where the text IT sent goes as a whole. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SetupTextBox(onTake: (text: String, source: String) -> Boolean, onScan: () -> Unit) {
    val t = YuyuInstanceStrings::t
    val clipboard = LocalClipboardManager.current
    var text by rememberSaveable { mutableStateOf("") }
    var isReadable by rememberSaveable { mutableStateOf(true) }
    val isAtRest = rememberIsAtRest(text)

    fun take(entered: String) {
        text = entered
        isReadable = entered.isBlank() || onTake(entered, t("From the setup text you pasted"))
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ServerTextInputField(
            value = text,
            onValueChange = ::take,
            label = t("Setup text"),
            placeholder = t("Paste the setup text from IT"),
            singleLine = false,
        )
        if (!isReadable && isAtRest) {
            Text(
                text = t("Yuyu Code can’t read this setup text. Paste all of it, exactly as IT sent it."),
                style = YuyuType.facts,
                color = Palette.colors.danger,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuButton(
                text = t("Paste"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = { clipboard.getText()?.text?.let { take(it.trim()) } },
            )
            YuyuButton(
                text = t("Scan QR code"),
                icon = YuyuIcon.Scan,
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onScan,
            )
        }
    }
}

@Composable
private fun ConnectingCard(host: String) {
    var isSlow by remember(host) { mutableStateOf(false) }
    LaunchedEffect(host) {
        delay(SLOW_AFTER_MS)
        isSlow = true
    }
    ServerLoadingCard(
        YuyuInstanceStrings.tf(if (isSlow) "%@ hasn’t answered yet…" else "Connecting to %@…", host),
    )
}

@Composable
private fun FingerprintStep(flow: AddServerFlow, onBack: () -> Unit, onClose: () -> Unit, onScan: () -> Unit) {
    val t = YuyuInstanceStrings::t
    val certificate = flow.certificate ?: return
    val focusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        if (flow.fingerprint.isEmpty()) runCatching { focusRequester.requestFocus() }
    }
    ServerReviewScaffold(
        title = t("Add company server"),
        subtitle = t("Not connected"),
        onBack = onBack,
        problem = flow.problem?.text,
        notes = listOf(t("Nothing about your account is sent until you confirm.")),
        secondaryLabel = t("Cancel"),
        onSecondary = onClose,
        primaryLabel = when {
            flow.isConnecting -> t("Connecting…")
            flow.problem?.canRetry == true -> t("Try again")
            else -> t("Next")
        },
        primaryEnabled = flow.isFingerprintConfirmed,
        isBusy = flow.isConnecting,
        onPrimary = flow::confirmFingerprint,
    ) { _, groupsPerLine ->
        SettingsGroupSection(header = t("Server")) { AddressRow(flow) }
        FingerprintCheckSection(certificate = certificate, host = flow.host, groupsPerLine = groupsPerLine) {
            ItFingerprintField(
                title = t("Fingerprint from IT"),
                value = flow.fingerprint,
                onValueChange = { flow.editFingerprint(it) },
                expectedHex = certificate.fingerprintSha256,
                enabled = !flow.isConnecting,
                onScan = onScan,
                onSubmit = flow::confirmFingerprint,
                focusRequester = focusRequester,
                source = flow.fingerprintSource,
            )
            ServerHelpDisclosure(
                title = t("Don’t have a fingerprint?"),
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 6.dp),
            ) {
                Text(
                    text = t("Ask your company’s IT. Yuyu Code won’t trust a server you haven’t checked."),
                    style = YuyuType.facts,
                    color = Palette.colors.ink3,
                    modifier = Modifier.padding(bottom = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun AddressRow(flow: AddServerFlow) {
    FactDetailRow(
        label = YuyuInstanceStrings.t("Address"),
        monoTag = flow.host,
        action = {
            YuyuButton(
                text = YuyuInstanceStrings.t("Change"),
                style = YuyuButtonStyle.Ghost,
                compact = true,
                onClick = flow::backToAddress,
            )
        },
    )
}

@Composable
private fun ReviewStep(app: AppModel, flow: AddServerFlow, onBack: () -> Unit, onClose: () -> Unit) {
    val t = YuyuInstanceStrings::t
    val server = flow.candidate ?: return
    val certificate = flow.certificate ?: return
    val context = LocalContext.current
    val policy = remember(server.discovery) { app.instanceManager.evaluatePolicy(server) }
    // The button takes the place of the one before it, so a double tap must not trust anything.
    val shownAtMs = remember { SystemClock.uptimeMillis() }

    ServerReviewScaffold(
        title = t("Add company server"),
        subtitle = t("Not signed in"),
        onBack = onBack,
        problem = flow.problem?.text,
        notes = listOfNotNull(
            t("Nothing about your account is sent until you confirm."),
            browserWarning().takeIf { flow.wasCheckedByFingerprint },
        ),
        secondaryLabel = t("Cancel"),
        onSecondary = onClose,
        primaryLabel = t("Trust and sign in"),
        onPrimary = { if (SystemClock.uptimeMillis() - shownAtMs >= SETTLE_MS) flow.trustAndSignIn(context) },
        wideTwoColumn = true,
    ) { useTwoColumns, _ ->
        val identity: @Composable () -> Unit = {
            SettingsGroupSection(header = t("Server")) {
                AddressRow(flow)
                SettingsRowDivider(startIndent = 14.dp)
                FactDetailRow(
                    label = t("Company"),
                    value = server.name,
                    note = t("The server chose this name. Go by the address above."),
                )
                SettingsRowDivider(startIndent = 14.dp)
                FactDetailRow(
                    label = t("Sign-in"),
                    value = t("Company account, in your browser"),
                    monoTag = server.discovery?.oidcIssuerHost,
                    note = t("Separate from your Yuyu Code account."),
                )
            }
            CheckedCertificateSection(
                status = if (flow.wasCheckedByFingerprint) t("Checked") else t("Trusted by this device"),
                summary = if (flow.wasCheckedByFingerprint) {
                    YuyuInstanceStrings.tf("Issued to %@, valid until %@.", flow.host, serverDate(certificate.notAfterMs))
                } else {
                    YuyuInstanceStrings.tf(
                        "Issued by %@, valid until %@.",
                        certificate.issuerDisplayName,
                        serverDate(certificate.notAfterMs),
                    )
                },
                certificate = certificate,
                discovery = server.discovery,
            )
        }
        val consequences: @Composable () -> Unit = {
            EgressDisclosureSection(policy)
            server.discovery?.let { RecoveryDisclosureSection(it.recovery) }
        }
        if (useTwoColumns) {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Column(Modifier.weight(1.1f), verticalArrangement = Arrangement.spacedBy(16.dp)) { identity() }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(16.dp)) { consequences() }
            }
        } else {
            identity()
            consequences()
        }
    }
}

/** A certificate nobody can vouch for, or a server this app cannot use as it is. */
@Composable
private fun StoppedStep(app: AppModel, flow: AddServerFlow, onBack: () -> Unit, onClose: () -> Unit) {
    val clipboard = LocalClipboardManager.current
    val ui by app.state.collectAsState()
    val certificate = flow.certificate ?: return
    val block = flow.block
    val page = if (block == null) {
        badCertificatePage(certificate, serverName = flow.host, host = flow.host).let {
            if (CertificateProblem.HOSTNAME_MISMATCH in certificateProblems(certificate)) {
                it.copy(primary = ServerAction.ChangeAddress, secondary = ServerAction.CopyDetails)
            } else {
                it
            }
        }
    } else {
        val stopped = serverPage(block, flow.candidate ?: return, ui.instancePolicy)
        val helps = stopped.primary == ServerAction.CheckForUpdates || stopped.primary == ServerAction.CheckAgain
        stopped.copy(
            primary = if (helps) stopped.primary else ServerAction.ChangeAddress,
            secondary = ServerAction.CancelSignIn,
        )
    }
    SettingsLazyPage(title = YuyuInstanceStrings.t("Add company server"), subtitle = flow.host, onBack = onBack) {
        item(key = "stopped") {
            ServerPageView(
                page = page,
                updateState = app.updater.state.collectAsState().value,
                onUpdateCheck = { app.updater.checkForUpdates(manual = true) },
                busyLabel = YuyuInstanceStrings.t("Connecting…").takeIf { flow.isConnecting },
            ) { action ->
                when (action) {
                    ServerAction.ChangeAddress -> flow.backToAddress()
                    ServerAction.TryAgain -> flow.connect()
                    ServerAction.CheckAgain -> flow.readAgain()
                    ServerAction.CopyDetails -> {
                        clipboard.setText(AnnotatedString(certificate.copyText()))
                        app.showToast(YuyuStrings.t("Copied"))
                    }
                    else -> onClose()
                }
            }
        }
    }
}

/** Waits for the browser, or says how the sign-in there ended. */
@Composable
private fun SignInStep(
    app: AppModel,
    server: ServerInstance,
    signIn: CompanySignIn,
    onBack: () -> Unit,
    onCheckCertificate: (instanceKey: String) -> Unit,
    onLeave: () -> Unit,
) {
    val ui by app.state.collectAsState()
    SettingsLazyPage(title = YuyuInstanceStrings.t("Add company server"), subtitle = server.name, onBack = onBack) {
        item(key = "sign_in") {
            ServerActionPage(
                app = app,
                server = server,
                page = signInPage(signIn, server, ui.instancePolicy, isInUse = false),
                onNavigate = { if (it is AppRoute.VerifyServerCertificate) onCheckCertificate(it.instanceKey) },
                onLeave = onLeave,
                below = { BrowserHelp(server, signIn) },
            )
        }
    }
}

/** Shows up once the browser takes so long that something may be wrong there. */
@Composable
internal fun BrowserHelp(server: ServerInstance, signIn: CompanySignIn) {
    val waiting = signIn.phase as? CompanySignIn.Phase.Waiting ?: return
    var isLong by remember(signIn.instanceKey, waiting) { mutableStateOf(false) }
    LaunchedEffect(signIn.instanceKey, waiting) {
        delay(BROWSER_HELP_AFTER_MS)
        isLong = true
    }
    if (!isLong) return
    val wasCheckedByFingerprint = server.certificateTrust?.trustKind == CertificateTrustKind.PINNED_SELF_SIGNED
    ServerHelpDisclosure(
        title = YuyuInstanceStrings.t("Seeing an error in your browser?"),
        modifier = Modifier.padding(top = 12.dp),
    ) {
        Column(
            modifier = Modifier.padding(bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOfNotNull(
                browserWarning().takeIf { wasCheckedByFingerprint },
                YuyuInstanceStrings.t(
                    "Usually your company account isn’t set up for Yuyu Code yet, or it’s turned off. Ask IT, then try again.",
                ),
            ).forEach { Text(text = it, style = YuyuType.facts, color = Palette.colors.ink3) }
        }
    }
}

/** This app knows the server by its fingerprint, which the browser does not. */
private fun browserWarning(): String = YuyuInstanceStrings.t(
    "If your browser says the site isn’t private, this device doesn’t have your company’s certificate yet. Don’t continue there. Ask IT to install it, then try again.",
)

private const val SLOW_AFTER_MS = 10_000L
private const val BROWSER_HELP_AFTER_MS = 60_000L
private const val SETTLE_MS = 500L
