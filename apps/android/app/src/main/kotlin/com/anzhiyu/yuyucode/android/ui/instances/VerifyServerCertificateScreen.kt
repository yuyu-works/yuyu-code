package com.anzhiyu.yuyucode.android.ui.instances

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.ui.settings.SettingsGroupSection
import com.anzhiyu.yuyucode.android.ui.settings.SettingsLazyPage
import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateProbeResult
import com.anzhiyu.yuyucode.kit.instance.CertificateTrustRecord
import com.anzhiyu.yuyucode.kit.instance.CertificateVerifier
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.instance.ServerSetupText
import kotlinx.coroutines.launch

/**
 * Looks again at the certificate of a saved server. One that is unchanged changes nothing here
 * either: no connection is dropped and nobody is signed out. A new one counts only once its
 * fingerprint matches the one the user has from IT.
 */
@Composable
fun VerifyServerCertificateScreen(app: AppModel, instanceKey: String, onBack: () -> Unit) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val server = ui.instances.firstOrNull { it.key == instanceKey }
    val trusted = server?.certificateTrust
    if (server == null || trusted == null) {
        LaunchedEffect(Unit) { onBack() }
        return
    }

    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    var seen by remember(instanceKey) { mutableStateOf<CertificateInfo?>(null) }
    var failure by remember(instanceKey) { mutableStateOf<ServerCondition?>(null) }
    var isChecking by remember(instanceKey) { mutableStateOf(true) }
    var isScanning by rememberSaveable { mutableStateOf(false) }

    suspend fun check() {
        isChecking = true
        when (val probe = app.probeServerCertificate(server.origin)) {
            is CertificateProbeResult.Observed -> {
                seen = probe.certificate
                failure = null
                if (trusted.matchesObserved(probe.certificate)) app.onCertificateFoundUnchanged(instanceKey)
            }
            is CertificateProbeResult.Failed ->
                failure = if (app.isDeviceOnline()) ServerCondition.Unreachable else ServerCondition.DeviceOffline
        }
        isChecking = false
    }

    LaunchedEffect(instanceKey) { check() }
    BackHandler(enabled = isScanning) { isScanning = false }

    val certificate = seen
    val problem = failure
    val page = when {
        problem != null -> serverPage(problem, server, ui.instancePolicy)
        certificate != null && certificateProblems(certificate).isNotEmpty() ->
            badCertificatePage(certificate, server.name, server.hostLabel)
        else -> null
    }
    YuyuProtectedSurface {
        when {
            page != null -> SettingsLazyPage(
                title = YuyuInstanceStrings.t("Check certificate"),
                subtitle = server.name,
                onBack = onBack,
            ) {
                item(key = "problem") {
                    ServerPageView(
                        page = page.copy(
                            note = null,
                            secondary = page.secondary.takeIf { it == ServerAction.CopyDetails },
                        ),
                        updateState = app.updater.state.collectAsState().value,
                        onUpdateCheck = {},
                        busyLabel = YuyuInstanceStrings.t("Connecting…").takeIf { isChecking },
                    ) { action ->
                        when (action) {
                            ServerAction.TryAgain -> scope.launch { check() }
                            ServerAction.CopyDetails -> certificate?.let {
                                clipboard.setText(AnnotatedString(it.copyText()))
                                app.showToast(YuyuStrings.t("Copied"))
                            }
                            else -> Unit
                        }
                    }
                }
            }
            certificate != null && !trusted.matchesObserved(certificate) -> ChangedCertificateStep(
                app = app,
                server = server,
                trusted = trusted,
                seen = certificate,
                isScanning = isScanning,
                onScanningChange = { isScanning = it },
                onBack = onBack,
            )
            else -> ServerReviewScaffold(
                title = YuyuInstanceStrings.t("Check certificate"),
                subtitle = server.name,
                onBack = onBack,
                primaryLabel = YuyuInstanceStrings.t(if (certificate == null) "Connecting…" else "Done"),
                isBusy = certificate == null,
                onPrimary = onBack,
            ) { _, _ ->
                if (certificate == null) {
                    ServerLoadingCard(YuyuInstanceStrings.tf("Connecting to %@…", server.hostLabel))
                } else {
                    SettingsGroupSection(header = YuyuInstanceStrings.t("Server")) {
                        FactDetailRow(label = YuyuInstanceStrings.t("Address"), monoTag = server.hostLabel)
                    }
                    CheckedCertificateSection(
                        status = YuyuInstanceStrings.t("Certificate unchanged"),
                        summary = YuyuInstanceStrings.tf(
                            "Checked on %@. Valid until %@.",
                            serverDate(trusted.confirmedAtMs),
                            serverDate(certificate.notAfterMs),
                        ),
                        certificate = certificate,
                        discovery = server.discovery,
                    )
                }
            }
        }
    }
}

@Composable
private fun ChangedCertificateStep(
    app: AppModel,
    server: ServerInstance,
    trusted: CertificateTrustRecord,
    seen: CertificateInfo,
    isScanning: Boolean,
    onScanningChange: (Boolean) -> Unit,
    onBack: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    val focusRequester = remember { FocusRequester() }
    var fingerprint by rememberSaveable { mutableStateOf("") }
    var source by rememberSaveable { mutableStateOf<String?>(null) }
    val evaluation = remember(seen) { CertificateVerifier.evaluate(seen, trusted, System.currentTimeMillis()) }
    val isConfirmed = evaluation.canConfirmTrust(fingerprint)

    fun trust() {
        if (!isConfirmed) return
        app.confirmUpdatedCertificate(
            server.key,
            CertificateTrustRecord.fromObserved(
                observed = seen,
                hostAuthority = server.hostLabel,
                confirmedAtMs = System.currentTimeMillis(),
            ),
        )
        onBack()
    }

    if (isScanning) {
        ServerSetupScanner(
            app = app,
            onRead = { text, readFrom ->
                val hex = ServerSetupText.parse(text)?.fingerprintSha256
                if (hex != null) {
                    fingerprint = hex
                    source = readFrom
                    onScanningChange(false)
                }
                hex != null
            },
            onClose = { onScanningChange(false) },
        )
        return
    }
    ServerReviewScaffold(
        title = YuyuInstanceStrings.t("Check certificate"),
        subtitle = server.name,
        onBack = onBack,
        notes = listOf(YuyuInstanceStrings.t("Nothing about your account is sent until you confirm.")),
        secondaryLabel = YuyuInstanceStrings.t("Cancel"),
        onSecondary = onBack,
        primaryLabel = YuyuInstanceStrings.t("Trust new certificate"),
        primaryEnabled = isConfirmed,
        onPrimary = ::trust,
    ) { _, groupsPerLine ->
        ChangedCertificateCard(
            serverName = server.name,
            previous = trusted,
            current = seen,
            groupsPerLine = groupsPerLine,
            onCopyDetails = {
                clipboard.setText(AnnotatedString(seen.copyText()))
                app.showToast(YuyuStrings.t("Copied"))
            },
        )
        SettingsGroupSection {
            ItFingerprintField(
                title = YuyuInstanceStrings.t("New fingerprint from IT"),
                value = fingerprint,
                onValueChange = {
                    fingerprint = it
                    source = null
                },
                expectedHex = seen.fingerprintSha256,
                enabled = true,
                onScan = { onScanningChange(true) },
                onSubmit = ::trust,
                focusRequester = focusRequester,
                source = source,
            )
        }
    }
}
