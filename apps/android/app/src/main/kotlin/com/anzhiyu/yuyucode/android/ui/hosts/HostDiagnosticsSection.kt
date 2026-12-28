package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.kit.client.clearVerboseRecords
import com.anzhiyu.yuyucode.kit.client.restartNormally
import com.anzhiyu.yuyucode.kit.client.startDiagnosticsRecording
import com.anzhiyu.yuyucode.kit.client.stopDiagnosticsRecording
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.model.HostDebugStatus
import com.anzhiyu.yuyucode.kit.model.HostDetails
import com.anzhiyu.yuyucode.kit.model.HostDiagnosticsStatus
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.ReportRecording
import kotlin.math.floor

/**
 * Diagnostics and read-only Debug mode sections shown inside a host's Settings page.
 *
 * Exposes reproduction recording with live 1-second timer, 24-hour Detailed records toggle with
 * hours remaining and delete action, copyable host logs path, and read-only Debug mode status with
 * open debugging ports and normal restart on desktop hosts. Enabling debug mode stays strictly
 * local to the host computer and is never offered remotely.
 */
@Composable
internal fun HostDiagnosticsSection(
    app: AppModel,
    host: HostModel,
    details: HostDetails?,
    settings: HostSettings,
    diagnostics: HostDiagnosticsStatus?,
    onSettingsUpdated: (HostSettings) -> Unit,
    onDiagnosticsUpdated: (HostDiagnosticsStatus) -> Unit,
    onError: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    isOnline: Boolean = host.isOnline,
    isCurrentHost: () -> Boolean = { true },
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val hostUi by host.state.collectAsState()

    val supported = details?.diagnostics == true || diagnostics != null
    if (!supported) return

    var recordingBusy by remember(host.id) { mutableStateOf(false) }
    var verboseOverlay by remember(host.id) { mutableStateOf(OptimisticOverlayState<Double?>(null)) }
    val verboseMutex = remember(host.id) { Mutex() }
    var clearingVerbose by remember(host.id) { mutableStateOf(false) }
    var restarting by remember(host.id) { mutableStateOf(false) }
    var confirmClearVerbose by remember(host.id) { mutableStateOf(false) }
    var confirmRestartNormal by remember(host.id) { mutableStateOf(false) }
    var copiedKey by remember(host.id) { mutableStateOf<String?>(null) }

    // 1-second clock tick while recording, 60-second tick otherwise for verbose countdown
    var nowMs by remember(host.id) { mutableLongStateOf(System.currentTimeMillis()) }
    val isRecording = diagnostics?.recording != null
    LaunchedEffect(host.id, isRecording) {
        while (isActive) {
            nowMs = System.currentTimeMillis()
            delay(if (isRecording) 1_000L else 60_000L)
        }
    }

    fun copyValue(key: String, text: String) {
        clipboard.setText(AnnotatedString(text))
        copiedKey = key
        app.showToast(YuyuStrings.t("Copied"))
        scope.launch {
            delay(1_500L)
            if (copiedKey == key) copiedKey = null
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // 1. Diagnostics card
        Column {
            YuyuSectionHeader(title = YuyuStrings.t("Diagnostics"))
            Spacer(Modifier.height(4.dp))
            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                var needsDivider = false

                // Record steps to reproduce
                if (diagnostics != null && diagnostics.canRecord) {
                    needsDivider = true
                    RecordStepsBlock(
                        recording = diagnostics.recording,
                        nowMs = hostUi.hostNow(nowMs),
                        busy = recordingBusy,
                        online = isOnline,
                        onStart = {
                            if (recordingBusy || !isOnline) return@RecordStepsBlock
                            val targetHost = host
                            recordingBusy = true
                            scope.launch {
                                runCatching {
                                    val updated = targetHost.client.startDiagnosticsRecording()
                                    if (!isCurrentHost()) return@runCatching
                                    onDiagnosticsUpdated(updated)
                                    targetHost.applyDiagnosticsStatus(updated)
                                }.onFailure {
                                    if (isCurrentHost()) {
                                        onError(it.message ?: YuyuStrings.t("Could not start recording"))
                                    }
                                }
                                if (isCurrentHost()) recordingBusy = false
                            }
                        },
                        onStopAndReport = {
                            if (recordingBusy || !isOnline) return@RecordStepsBlock
                            val targetHost = host
                            recordingBusy = true
                            scope.launch {
                                runCatching {
                                    val result = targetHost.client.stopDiagnosticsRecording()
                                    if (!isCurrentHost()) return@runCatching
                                    val updatedStatus = diagnostics.copy(recording = null)
                                    onDiagnosticsUpdated(updatedStatus)
                                    targetHost.applyDiagnosticsStatus(updatedStatus)
                                    val span = result.span
                                    if (span != null) {
                                        onNavigate(
                                            AppRoute.HostManage(
                                                hostId = targetHost.id,
                                                page = HostManagePage.ReportProblem,
                                                recordedFrom = span.from,
                                                recordedTo = span.to,
                                            ),
                                        )
                                    }
                                }.onFailure {
                                    if (isCurrentHost()) {
                                        onError(it.message ?: YuyuStrings.t("Could not stop recording"))
                                    }
                                }
                                if (isCurrentHost()) recordingBusy = false
                            }
                        },
                    )
                }

                // Detailed records (24h verbose toggle + hours remaining + Delete records)
                if (needsDivider) {
                    Spacer(Modifier.height(12.dp))
                    HostCardDivider(startIndent = 0.dp)
                    Spacer(Modifier.height(12.dp))
                }
                needsDivider = true
                val rawDiagSettings = settings.diagnostics ?: HostSettings.Diagnostics()
                val effectiveVerboseUntil = verboseOverlay.effectiveOver(rawDiagSettings.verboseUntil)
                val diagSettings = rawDiagSettings.copy(verboseUntil = effectiveVerboseUntil)
                val verboseOn = diagSettings.isVerboseActive(hostUi.hostNow(nowMs))
                val hoursLeft = diagSettings.verboseHoursLeft(hostUi.hostNow(nowMs))
                val canClearVerbose = diagnostics?.canClearVerbose == true

                val onToggleVerbose: (Boolean) -> Unit = { enable ->
                    if (isOnline) {
                        val targetHost = host
                        val until = if (enable) {
                            floor(hostUi.hostNow()) + HostSettings.Diagnostics.VERBOSE_DURATION_MS
                        } else {
                            null
                        }
                        val (nextOverlay, token) = verboseOverlay.begin("verboseUntil") { until }
                        verboseOverlay = nextOverlay
                        scope.launch {
                            verboseMutex.withLock {
                                runCatching {
                                    val updated = targetHost.client.updateHostSettings(HostSettingsPatch().verboseUntil(until))
                                    if (!isCurrentHost()) return@runCatching
                                    verboseOverlay = verboseOverlay.commit(
                                        key = "verboseUntil",
                                        token = token,
                                        updatedServerValue = updated.diagnostics?.verboseUntil,
                                    )
                                    onSettingsUpdated(updated)
                                }.onFailure { err ->
                                    if (!isCurrentHost()) return@onFailure
                                    verboseOverlay = verboseOverlay.rollback("verboseUntil", token)
                                    onError(err.message ?: YuyuStrings.t("Could not save setting"))
                                }
                            }
                        }
                    }
                }

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .kettuSwitchRow(
                                checked = verboseOn,
                                enabled = isOnline,
                                onCheckedChange = onToggleVerbose,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = YuyuStrings.t("Detailed records"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                            Text(
                                text = YuyuStrings.t(
                                    "Also records the full messages with agents: prompts, code and tool output, with any keys an agent read. Turns off after 24 hours.",
                                ),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        YuyuSwitch(
                            checked = verboseOn,
                            enabled = isOnline,
                            onCheckedChange = onToggleVerbose,
                            decorative = true,
                        )
                    }

                    if (verboseOn && hoursLeft != null) {
                        Text(
                            text = YuyuStrings.tf("%lld hours left", hoursLeft),
                            style = YuyuType.facts,
                            color = colors.ink2,
                        )
                    } else if (!verboseOn && canClearVerbose) {
                        YuyuButton(
                            text = if (clearingVerbose) YuyuStrings.t("Deleting…") else YuyuStrings.t("Delete records"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            enabled = isOnline && !clearingVerbose && !verboseOverlay.hasPending,
                            onClick = { confirmClearVerbose = true },
                        )
                    }
                }

                // Logs path (copyable)
                val logsPath = details?.logsPath?.takeIf { it.isNotBlank() }
                if (logsPath != null) {
                    Spacer(Modifier.height(12.dp))
                    HostCardDivider(startIndent = 0.dp)
                    Spacer(Modifier.height(12.dp))
                    CopyableDiagnosticsRow(
                        label = YuyuStrings.t("Logs"),
                        value = logsPath,
                        copied = copiedKey == "logs",
                        onCopy = { copyValue("logs", logsPath) },
                    )
                }

                // Report a problem shortcut
                Spacer(Modifier.height(12.dp))
                HostCardDivider(startIndent = 0.dp)
                Spacer(Modifier.height(4.dp))
                HostNavRow(
                    title = YuyuStrings.t("Report a problem"),
                    icon = YuyuIcon.Bug,
                    enabled = isOnline,
                    onClick = { onNavigate(AppRoute.HostManage(host.id, HostManagePage.ReportProblem)) },
                )
            }
        }

        // 2. Debug mode card (strictly read-only + Restart normally on desktop hosts when on)
        if (diagnostics != null) {
            Column {
                YuyuSectionHeader(title = YuyuStrings.t("Debug mode"))
                Spacer(Modifier.height(4.dp))
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    if (!diagnostics.debug.on) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = YuyuStrings.t("Debug mode"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                            YuyuTag(
                                text = YuyuStrings.t("Off"),
                                color = colors.ink3,
                                background = colors.subtle,
                            )
                        }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = YuyuStrings.t("Debug mode"),
                                        style = YuyuType.rowTitle,
                                        color = colors.ink,
                                    )
                                    Text(
                                        text = YuyuStrings.t(
                                            "On until Kettu restarts. The ports are also listed in debug-ports.json in the logs folder.",
                                        ),
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                                YuyuTag(
                                    text = YuyuStrings.t("On"),
                                    color = colors.warning,
                                    background = colors.warningTint,
                                )
                            }

                            if (diagnostics.canRestartNormally) {
                                YuyuButton(
                                    text = if (restarting) YuyuStrings.t("Restarting…") else YuyuStrings.t("Restart normally"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    enabled = !restarting && isOnline,
                                    onClick = { confirmRestartNormal = true },
                                )
                            }

                            if (diagnostics.showsDebugPorts) {
                                if (diagnostics.showsCDP) {
                                    HostCardDivider(startIndent = 0.dp)
                                    val cdpNote = when (diagnostics.debug.cdp) {
                                        HostDebugStatus.CDP.Pipe -> YuyuStrings.t("Over a pipe")
                                        HostDebugStatus.CDP.Failed -> YuyuStrings.t("Not open; the port may be taken")
                                        is HostDebugStatus.CDP.Port, null -> null
                                    }
                                    DebugPortRow(
                                        name = YuyuStrings.t("DevTools Protocol"),
                                        value = diagnostics.debug.cdpAddress,
                                        note = cdpNote,
                                        isWarning = diagnostics.debug.cdp == HostDebugStatus.CDP.Failed,
                                        copied = copiedKey == "cdp",
                                        onCopy = { value -> copyValue("cdp", value) },
                                    )
                                }
                                diagnostics.debug.inspectors.forEach { inspector ->
                                    HostCardDivider(startIndent = 0.dp)
                                    val key = "inspector:${inspector.name}"
                                    DebugPortRow(
                                        name = inspector.name,
                                        value = inspector.url,
                                        note = null,
                                        isWarning = false,
                                        copied = copiedKey == key,
                                        onCopy = { value -> copyValue(key, value) },
                                    )
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(6.dp))
                Column(
                    modifier = Modifier.padding(horizontal = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    if (!diagnostics.debug.on) {
                        Text(
                            text = YuyuStrings.tf(
                                "Opens debugging ports on %@ for one run, so a developer can look into Kettu while it works.",
                                hostUi.name,
                            ),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                        Text(
                            text = YuyuStrings.tf("Debug mode can only be turned on from %@.", hostUi.name),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    } else if (!diagnostics.canRestartNormally) {
                        Text(
                            text = YuyuStrings.tf("Restart Kettu on %@ to turn debug mode off.", hostUi.name),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            }
        }
    }

    if (confirmClearVerbose) {
        AlertDialog(
            onDismissRequest = { confirmClearVerbose = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete records"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.t("Delete saved detailed diagnostic records from this computer?"),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmClearVerbose = false
                        if (!isOnline) return@TextButton
                        val targetHost = host
                        clearingVerbose = true
                        scope.launch {
                            runCatching {
                                targetHost.client.clearVerboseRecords()
                                if (isCurrentHost()) {
                                    app.showToast(YuyuStrings.t("Detailed records deleted"))
                                }
                            }.onFailure {
                                if (isCurrentHost()) {
                                    onError(it.message ?: YuyuStrings.t("Could not delete records"))
                                }
                            }
                            if (isCurrentHost()) clearingVerbose = false
                        }
                    },
                ) { Text(YuyuStrings.t("Delete"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearVerbose = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }

    if (confirmRestartNormal) {
        AlertDialog(
            onDismissRequest = { confirmRestartNormal = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Restart normally"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.tf("Restart Kettu on %@ without debug mode?", hostUi.name),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRestartNormal = false
                        if (!isOnline) return@TextButton
                        val targetHost = host
                        val targetName = hostUi.name
                        restarting = true
                        scope.launch {
                            runCatching {
                                targetHost.client.restartNormally()
                                if (isCurrentHost()) {
                                    app.showToast(YuyuStrings.tf("Restarting %@ normally…", targetName))
                                }
                            }.onFailure {
                                if (isCurrentHost()) {
                                    onError(it.message ?: YuyuStrings.t("Could not restart"))
                                }
                            }
                            if (isCurrentHost()) restarting = false
                        }
                    },
                ) { Text(YuyuStrings.t("Restart normally"), color = colors.control) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRestartNormal = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
        )
    }
}

/**
 * Live recording and debug mode banners shown on the Host dashboard while either state is active.
 */
@Composable
internal fun HostDiagnosticsBanners(
    host: HostModel,
    diagnostics: HostDiagnosticsStatus?,
    onError: (String) -> Unit,
    onNavigate: (AppRoute) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (diagnostics == null || (diagnostics.recording == null && !diagnostics.debug.on)) return
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val hostUi by host.state.collectAsState()
    var stopping by remember(host.id) { mutableStateOf(false) }

    var nowMs by remember(host.id) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(host.id, diagnostics.recording != null) {
        if (diagnostics.recording == null) return@LaunchedEffect
        while (isActive) {
            nowMs = System.currentTimeMillis()
            delay(1_000L)
        }
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        diagnostics.recording?.let { recording ->
            YuyuCard(
                modifier = Modifier.fillMaxWidth(),
                borderColor = colors.dangerBorder,
                backgroundColor = colors.dangerTint,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Record, size = 16.dp, tint = colors.dangerStrong)
                    Text(
                        text = YuyuStrings.t("Recording steps to reproduce"),
                        style = YuyuType.rowTitle,
                        color = colors.ink,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = recording.elapsedText(hostUi.hostNow(nowMs)),
                        style = YuyuType.code.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.dangerStrong,
                    )
                }
                if (diagnostics.canRecord) {
                    Spacer(Modifier.height(8.dp))
                    YuyuButton(
                        text = if (stopping) YuyuStrings.t("Stopping…") else YuyuStrings.t("Stop and report"),
                        style = YuyuButtonStyle.Danger,
                        compact = true,
                        enabled = !stopping && host.isOnline,
                        onClick = {
                            if (stopping) return@YuyuButton
                            stopping = true
                            scope.launch {
                                runCatching {
                                    val result = host.client.stopDiagnosticsRecording()
                                    host.applyDiagnosticsStatus(diagnostics.copy(recording = null))
                                    val span = result.span
                                    if (span != null) {
                                        onNavigate(
                                            AppRoute.HostManage(
                                                hostId = host.id,
                                                page = HostManagePage.ReportProblem,
                                                recordedFrom = span.from,
                                                recordedTo = span.to,
                                            ),
                                        )
                                    }
                                }.onFailure { onError(it.message ?: YuyuStrings.t("Could not stop recording")) }
                                stopping = false
                            }
                        },
                    )
                }
            }
        }

        if (diagnostics.debug.on) {
            HostBanner(
                title = YuyuStrings.tf("%@ is running in debug mode.", hostUi.name),
                text = if (diagnostics.canRestartNormally) {
                    YuyuStrings.t("View open debugging ports or restart normally.")
                } else {
                    YuyuStrings.t("View open debugging ports.")
                },
                icon = YuyuIcon.Bug,
                tone = "warn",
                actionLabel = YuyuStrings.t("Details"),
                onAction = { onNavigate(AppRoute.HostSettings(host.id)) },
            )
        }
    }
}

@Composable
private fun RecordStepsBlock(
    recording: ReportRecording?,
    nowMs: Double,
    busy: Boolean,
    online: Boolean,
    onStart: () -> Unit,
    onStopAndReport: () -> Unit,
) {
    val colors = Palette.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = YuyuStrings.t("Record steps to reproduce"),
                style = YuyuType.rowTitle,
                color = colors.ink,
            )
            Text(
                text = YuyuStrings.t(
                    "Turns on detailed records while you repeat the problem, for up to 30 minutes, then opens a report of just that time.",
                ),
                style = YuyuType.facts,
                color = colors.ink3,
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (recording != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(colors.dangerStrong),
                    )
                    Text(
                        text = recording.elapsedText(nowMs),
                        style = YuyuType.code.copy(fontSize = 13.sp),
                        color = colors.ink2,
                    )
                }
                Spacer(Modifier.weight(1f))
                if (busy) {
                    DotMatrix(size = 14.dp, color = colors.dangerStrong, animated = true)
                }
                YuyuButton(
                    text = YuyuStrings.t("Stop and report"),
                    style = YuyuButtonStyle.Danger,
                    compact = true,
                    enabled = !busy && online,
                    onClick = onStopAndReport,
                )
            } else {
                if (busy) {
                    DotMatrix(size = 14.dp, color = colors.ink2, animated = true)
                }
                YuyuButton(
                    text = YuyuStrings.t("Start recording"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    enabled = !busy && online,
                    onClick = onStart,
                )
            }
        }
    }
}

@Composable
private fun CopyableDiagnosticsRow(
    label: String,
    value: String,
    copied: Boolean,
    onCopy: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(text = label, style = YuyuType.rowTitle, color = colors.ink)
            SelectionContainer {
                Text(
                    text = value,
                    style = YuyuType.code.copy(fontSize = 12.5.sp),
                    color = colors.ink2,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(colors.subtle)
                .clickable(onClick = onCopy),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(
                icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                size = 15.dp,
                tint = if (copied) colors.success else colors.ink2,
            )
        }
    }
}

@Composable
private fun DebugPortRow(
    name: String,
    value: String?,
    note: String?,
    isWarning: Boolean,
    copied: Boolean,
    onCopy: (String) -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(text = name, style = YuyuType.rowTitle, color = colors.ink)
            if (value != null) {
                SelectionContainer {
                    Text(
                        text = value,
                        style = YuyuType.code.copy(fontSize = 12.5.sp),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            } else {
                Text(
                    text = note ?: YuyuStrings.t("Waiting for the port…"),
                    style = YuyuType.facts,
                    color = if (isWarning) colors.warning else colors.ink3,
                )
            }
        }
        if (value != null) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.subtle)
                    .clickable { onCopy(value) },
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = if (copied) YuyuIcon.Check else YuyuIcon.Copy,
                    size = 15.dp,
                    tint = if (copied) colors.success else colors.ink2,
                )
            }
        }
    }
}
