package com.anzhiyu.yuyucode.android.ui.hosts

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.tabular
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.BoundedFileRead
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSectionHeader
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.readPickedUriBounded
import com.anzhiyu.yuyucode.kit.client.deleteSshCredential
import com.anzhiyu.yuyucode.kit.client.deleteSshServers
import com.anzhiyu.yuyucode.kit.client.exportSshAudit
import com.anzhiyu.yuyucode.kit.client.listSshForwards
import com.anzhiyu.yuyucode.kit.client.listSshLeases
import com.anzhiyu.yuyucode.kit.client.probeSshServers
import com.anzhiyu.yuyucode.kit.client.querySshAudit
import com.anzhiyu.yuyucode.kit.client.revokeSshLease
import com.anzhiyu.yuyucode.kit.client.setSshVaultEnabled
import com.anzhiyu.yuyucode.kit.client.sshVaultDetails
import com.anzhiyu.yuyucode.kit.client.stopSshForward
import com.anzhiyu.yuyucode.kit.client.trustSshHostKeys
import com.anzhiyu.yuyucode.kit.client.upsertSshCredential
import com.anzhiyu.yuyucode.kit.client.upsertSshServer
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.SshAccessLease
import com.anzhiyu.yuyucode.kit.model.SshAccessLevel
import com.anzhiyu.yuyucode.kit.model.SshAgentProvider
import com.anzhiyu.yuyucode.kit.model.SshAuditAction
import com.anzhiyu.yuyucode.kit.model.SshAuditQuery
import com.anzhiyu.yuyucode.kit.model.SshAuditRecord
import com.anzhiyu.yuyucode.kit.model.SshAuthType
import com.anzhiyu.yuyucode.kit.model.SshCredentialMeta
import com.anzhiyu.yuyucode.kit.model.SshCredentialUpsertInput
import com.anzhiyu.yuyucode.kit.model.SshPortForward
import com.anzhiyu.yuyucode.kit.model.SshProbeResult
import com.anzhiyu.yuyucode.kit.model.SshProbeStatus
import com.anzhiyu.yuyucode.kit.model.SshServerTier
import com.anzhiyu.yuyucode.kit.model.SshServerUpsertInput
import com.anzhiyu.yuyucode.kit.model.SshTrustHostKeyEntry
import com.anzhiyu.yuyucode.kit.model.SshVaultFullSnapshot
import com.anzhiyu.yuyucode.android.ui.requests.namedSshServerLabel
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.kit.model.SshVaultServer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Maximum size accepted when loading a local SSH private key file (matches desktop 64 KiB cap). */
internal const val SSH_KEY_FILE_MAX_BYTES: Int = 64 * 1024

private sealed class SshSubView {
    data object Root : SshSubView()
    data class ServerDetail(val serverId: String) : SshSubView()
    data object Credentials : SshSubView()
    data object AuditLog : SshSubView()
}

/**
 * Managed SSH Servers & host-key fingerprint verification screen (`g11-computers`).
 * Supports vault toggle, server CRUD, active leases & revocation, port forwards, shared credentials,
 * audit log & JSONL export, and explicit host-key fingerprint verification with replace confirmation.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SshServersScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    var subView by remember(host.id) { mutableStateOf<SshSubView>(SshSubView.Root) }
    var snapshot by remember(host.id) { mutableStateOf<SshVaultFullSnapshot?>(null) }
    var leases by remember(host.id) { mutableStateOf<List<SshAccessLease>>(emptyList()) }
    var forwards by remember(host.id) { mutableStateOf<List<SshPortForward>>(emptyList()) }
    var probes by remember(host.id) { mutableStateOf<Map<String, SshProbeResult>>(emptyMap()) }
    var loading by remember(host.id) { mutableStateOf(true) }
    var probing by remember(host.id) { mutableStateOf(false) }
    var busy by remember(host.id) { mutableStateOf(false) }
    var error by remember(host.id) { mutableStateOf<String?>(null) }
    var tierFilter by remember(host.id) { mutableStateOf("all") }

    var editingServer by remember { mutableStateOf<SshVaultServer?>(null) }
    var showAddServer by remember { mutableStateOf(false) }
    var verifyTarget by remember { mutableStateOf<SshProbeResult?>(null) }
    var confirmRevokeAll by remember { mutableStateOf(false) }

    suspend fun reload() {
        loading = snapshot == null
        error = null
        runCatchingActive {
            snapshot = host.client.sshVaultDetails()
            leases = runCatchingActive { host.client.listSshLeases() }.getOrDefault(emptyList())
            forwards = runCatchingActive { host.client.listSshForwards() }.getOrDefault(emptyList())
        }.onFailure { err ->
            error = err.message ?: YuyuStrings.t("SSH Servers are not supported by this computer.")
        }
        loading = false
    }

    fun probeServers(ids: List<String>, openVerifyIfSingle: Boolean = false) {
        if (ids.isEmpty() || probing) return
        probing = true
        error = null
        scope.launch {
            runCatching { host.client.probeSshServers(ids) }
                .onSuccess { results ->
                    val next = probes.toMutableMap()
                    results.forEach { next[it.serverId] = it }
                    probes = next
                    if (openVerifyIfSingle && results.size == 1) {
                        verifyTarget = results.first()
                    }
                }
                .onFailure { error = it.message }
            probing = false
        }
    }

    LaunchedEffect(host.id, hostUi.linkVisual) {
        if (host.isOnline) reload() else loading = false
    }

    LaunchedEffect(host.id) {
        host.channel.events.collect { raw ->
            val obj = raw.payload as? JsonObject ?: return@collect
            val ev = HostAdminEvent.fromJson(obj)
            if (ev is HostAdminEvent.SshVaultChanged) {
                snapshot = ev.snapshot
            }
        }
    }

    // Handle sub-views with system Back
    when (val current = subView) {
        is SshSubView.ServerDetail -> {
            BackHandler { subView = SshSubView.Root }
            val srv = snapshot?.activeServers?.firstOrNull { it.id == current.serverId }
            SshServerDetailScreen(
                app = app,
                host = host,
                server = srv,
                allServers = snapshot?.activeServers.orEmpty(),
                credentials = snapshot?.activeCredentials.orEmpty(),
                probe = probes[current.serverId],
                leases = leases.filter { current.serverId in it.serverIds },
                probing = probing,
                onProbe = { probeServers(listOf(current.serverId), openVerifyIfSingle = true) },
                onVerifyProbe = { verifyTarget = it },
                onEdit = { if (srv != null) editingServer = srv },
                onDeleted = {
                    subView = SshSubView.Root
                    scope.launch { reload() }
                },
                onRevokeLease = { leaseId ->
                    scope.launch {
                        runCatching {
                            host.client.revokeSshLease(leaseId)
                            reload()
                        }.onFailure { error = it.message }
                    }
                },
                onBack = { subView = SshSubView.Root },
            )
        }

        SshSubView.Credentials -> {
            BackHandler { subView = SshSubView.Root }
            SshCredentialsSubPage(
                app = app,
                host = host,
                credentials = snapshot?.activeCredentials.orEmpty(),
                onChanged = { scope.launch { reload() } },
                onBack = { subView = SshSubView.Root },
            )
        }

        SshSubView.AuditLog -> {
            BackHandler { subView = SshSubView.Root }
            SshAuditLogSubPage(
                app = app,
                host = host,
                onBack = { subView = SshSubView.Root },
            )
        }

        SshSubView.Root -> {
            val snap = snapshot
            val activeServers = snap?.activeServers.orEmpty()
            val filteredServers = remember(activeServers, tierFilter) {
                when (tierFilter) {
                    "standard" -> activeServers.filter { it.tier == SshServerTier.STANDARD }
                    "production" -> activeServers.filter { it.tier == SshServerTier.PRODUCTION }
                    else -> activeServers
                }
            }
            val mismatchedProbes = remember(probes) {
                probes.values.filter { it.status == SshProbeStatus.MISMATCH }
            }
            val leasedServerIds = remember(leases) {
                leases.flatMap { it.serverIds }.toSet()
            }

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .background(colors.desk)
                    .navigationBarsPadding(),
            ) {
                HostPageTopBar(
                    title = YuyuStrings.t("SSH servers"),
                    subtitle = hostUi.name,
                    subtitlePlatform = hostUi.platform,
                    onBack = onBack,
                    trailing = {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (probing) {
                                Box(modifier = Modifier.size(38.dp), contentAlignment = Alignment.Center) {
                                    DotMatrix(size = 14.dp, color = colors.ink3)
                                }
                            } else if (activeServers.isNotEmpty()) {
                                HostTopBarIconButton(
                                    icon = YuyuIcon.ShieldCheck,
                                    enabled = host.isOnline,
                                    onClick = { probeServers(activeServers.map { it.id }) },
                                    contentDescription = YuyuStrings.t("Verify host keys"),
                                )
                            }
                            HostTopBarIconButton(
                                icon = YuyuIcon.Plus,
                                enabled = host.isOnline,
                                onClick = { showAddServer = true },
                                contentDescription = YuyuStrings.t("Add server"),
                            )
                        }
                    },
                )

                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    if (!error.isNullOrBlank()) {
                        item { HostBanner(text = error!!, tone = "danger") }
                    }

                    // Prominent host-key mismatch alert
                    if (mismatchedProbes.isNotEmpty()) {
                        item(key = "ssh_mismatch_alert") {
                            val firstMismatch = mismatchedProbes.first()
                            HostBanner(
                                title = YuyuStrings.t("Host key mismatch detected"),
                                text = YuyuStrings.tf(
                                    "%@ returned a different SSH host key than pinned. Verify the fingerprint before trusting.",
                                    firstMismatch.alias.ifBlank { firstMismatch.host },
                                ),
                                icon = YuyuIcon.Alert,
                                tone = "danger",
                                actionLabel = YuyuStrings.t("Verify"),
                                onAction = { verifyTarget = firstMismatch },
                            )
                        }
                    }

                    if (loading && snap == null) {
                        item { HostLoadingCard(YuyuStrings.t("Loading SSH servers…")) }
                    } else if (snap != null) {
                        // Vault master toggle
                        item(key = "ssh_vault_toggle") {
                            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                HostSwitchRow(
                                    title = YuyuStrings.t("Managed SSH"),
                                    subtitle = YuyuStrings.t("Let agents request time-limited SSH leases with explicit approval"),
                                    checked = snap.enabled,
                                    enabled = !busy,
                                    onCheckedChange = { on ->
                                        busy = true
                                        scope.launch {
                                            runCatching {
                                                snapshot = host.client.setSshVaultEnabled(on)
                                            }.onFailure { error = it.message }
                                            busy = false
                                        }
                                    },
                                )
                                if (snap.plainTextSecrets) {
                                    Spacer(Modifier.height(8.dp))
                                    HostBanner(
                                        text = YuyuStrings.t("System keychain unavailable on this host; SSH secrets are stored locally without OS encryption."),
                                        tone = "warn",
                                    )
                                }
                            }
                        }

                        // Active Leases
                        if (leases.isNotEmpty()) {
                            item(key = "ssh_leases") {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    YuyuSectionHeader(
                                        title = YuyuStrings.t("Active leases"),
                                        count = leases.size,
                                        modifier = Modifier.weight(1f),
                                    )
                                    YuyuButton(
                                        text = YuyuStrings.t("Revoke all"),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        onClick = { confirmRevokeAll = true },
                                    )
                                }
                                Spacer(Modifier.height(4.dp))
                                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                    leases.forEachIndexed { idx, lease ->
                                        if (idx > 0) HostCardDivider()
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 14.dp, vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                                Text(
                                                    text = lease.serverAliases.joinToString(", ").ifBlank { lease.groupLabel ?: lease.id },
                                                    style = YuyuType.rowTitle,
                                                    color = colors.ink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                val meta = buildList {
                                                    if (lease.agentName.isNotBlank()) add(lease.agentName)
                                                    add(if (lease.level == SshAccessLevel.EXEC) YuyuStrings.t("Read & exec") else YuyuStrings.t("Read-only"))
                                                }.joinToString(" · ")
                                                Text(text = meta, style = YuyuType.facts, color = colors.ink3)
                                            }
                                            YuyuButton(
                                                text = YuyuStrings.t("Revoke"),
                                                style = YuyuButtonStyle.Danger,
                                                compact = true,
                                                onClick = {
                                                    scope.launch {
                                                        runCatching {
                                                            host.client.revokeSshLease(lease.id)
                                                            reload()
                                                        }.onFailure { error = it.message }
                                                    }
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        // Active Port Forwards
                        if (forwards.isNotEmpty()) {
                            item(key = "ssh_forwards") {
                                YuyuSectionHeader(title = YuyuStrings.t("Active port forwards"), count = forwards.size)
                                Spacer(Modifier.height(4.dp))
                                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                    forwards.forEachIndexed { idx, fwd ->
                                        if (idx > 0) HostCardDivider()
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 14.dp, vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                                Text(text = fwd.serverAlias.ifBlank { fwd.serverId }, style = YuyuType.rowTitle, color = colors.ink)
                                                Text(
                                                    text = "${fwd.remoteHost}:${fwd.remotePort} → ${fwd.localHost}:${fwd.localPort}",
                                                    style = YuyuType.code,
                                                    color = colors.ink3,
                                                )
                                            }
                                            YuyuButton(
                                                text = YuyuStrings.t("Stop"),
                                                style = YuyuButtonStyle.Danger,
                                                compact = true,
                                                onClick = {
                                                    scope.launch {
                                                        runCatching {
                                                            host.client.stopSshForward(id = fwd.id)
                                                            reload()
                                                        }.onFailure { error = it.message }
                                                    }
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        // Servers list + Tier filter
                        item(key = "ssh_servers_list") {
                            YuyuSectionHeader(title = YuyuStrings.t("Servers"), count = activeServers.size)
                            Spacer(Modifier.height(6.dp))
                            if (activeServers.isNotEmpty()) {
                                YuyuSegmentedControl(
                                    options = listOf(
                                        "all" to YuyuStrings.t("All"),
                                        "standard" to YuyuStrings.t("Standard"),
                                        "production" to YuyuStrings.t("Production"),
                                    ),
                                    selected = tierFilter,
                                    onSelect = { tierFilter = it },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Spacer(Modifier.height(8.dp))
                            }
                            if (filteredServers.isEmpty()) {
                                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                                    Column(
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(
                                            text = YuyuStrings.t("No SSH servers configured."),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                        YuyuButton(
                                            text = YuyuStrings.t("Add a server"),
                                            icon = YuyuIcon.Plus,
                                            onClick = { showAddServer = true },
                                        )
                                    }
                                }
                            } else {
                                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                    filteredServers.forEachIndexed { idx, srv ->
                                        if (idx > 0) HostCardDivider()
                                        val probe = probes[srv.id]
                                        val isLeased = srv.id in leasedServerIds
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { subView = SshSubView.ServerDetail(srv.id) }
                                                .padding(horizontal = 14.dp, vertical = 12.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(34.dp)
                                                    .clip(RoundedCornerShape(10.dp))
                                                    .background(colors.subtle),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                YuyuIconView(icon = YuyuIcon.Server, size = 18.dp, tint = colors.ink2)
                                            }
                                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                ) {
                                                    Text(
                                                        text = visibleRequestSingleLine(srv.name?.takeIf { it.isNotBlank() } ?: srv.alias.ifBlank { srv.host }),
                                                        style = YuyuType.rowTitle,
                                                        color = colors.ink,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                        modifier = Modifier.weight(1f, fill = false),
                                                    )
                                                    if (srv.tier == SshServerTier.PRODUCTION) {
                                                        YuyuTag(
                                                            text = YuyuStrings.t("Prod"),
                                                            color = colors.dangerStrong,
                                                            background = colors.dangerTint,
                                                        )
                                                    }
                                                    if (isLeased) {
                                                        YuyuTag(
                                                            text = YuyuStrings.t("Leased"),
                                                            color = colors.success,
                                                            background = colors.successTint,
                                                        )
                                                    }
                                                }
                                                Text(
                                                    text = visibleRequestSingleLine(srv.endpoint),
                                                    style = YuyuType.code.copy(fontSize = 12.5.sp),
                                                    color = colors.ink3,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                            HostKeyBadge(server = srv, probe = probe)
                                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 16.dp, tint = colors.faint)
                                        }
                                    }
                                }
                            }
                        }

                        // Credentials & Audit log links
                        item(key = "ssh_vault_links") {
                            YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                                HostNavRow(
                                    title = YuyuStrings.t("Credentials"),
                                    icon = YuyuIcon.Key,
                                    value = snap.activeCredentials.size.toString(),
                                    onClick = { subView = SshSubView.Credentials },
                                )
                                HostCardDivider()
                                HostNavRow(
                                    title = YuyuStrings.t("Audit log"),
                                    icon = YuyuIcon.History,
                                    onClick = { subView = SshSubView.AuditLog },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    // Add / Edit server bottom sheet
    if (showAddServer || editingServer != null) {
        SshServerEditorSheet(
            existing = editingServer,
            allServers = snapshot?.activeServers.orEmpty(),
            credentials = snapshot?.activeCredentials.orEmpty(),
            onSave = { input ->
                host.client.upsertSshServer(input)
                showAddServer = false
                editingServer = null
                app.showToast(YuyuStrings.t("Server saved"))
                scope.launch { reload() }
            },
            onDismiss = {
                showAddServer = false
                editingServer = null
            },
        )
    }

    // Host-key fingerprint verification sheet
    verifyTarget?.let { probe ->
        SshHostKeyVerifySheet(
            probe = probe,
            onTrust = { entry ->
                snapshot = host.client.trustSshHostKeys(listOf(entry))
                probes = probes + (entry.serverId to probe.copy(
                    status = SshProbeStatus.VERIFIED,
                    expectedAlgorithm = entry.algorithm,
                    expectedFingerprint = entry.fingerprint,
                ))
                verifyTarget = null
                app.showToast(YuyuStrings.t("Host key pinned"))
            },
            onDismiss = { verifyTarget = null },
        )
    }

    if (confirmRevokeAll) {
        AlertDialog(
            onDismissRequest = { confirmRevokeAll = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Revoke all SSH leases?"), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("All active SSH sessions granted to agents on this computer will be terminated immediately."), style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRevokeAll = false
                        scope.launch {
                            runCatching {
                                host.client.revokeSshLease(all = true)
                                app.showToast(YuyuStrings.t("All leases revoked"))
                                reload()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Revoke all"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRevokeAll = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

internal fun SshVaultServer.displayLabel(): String =
    name?.takeIf { it.isNotBlank() }?.let { namedSshServerLabel(it, endpoint) }
        ?: visibleRequestSingleLine(alias.ifBlank { host })

@Composable
private fun HostKeyBadge(server: SshVaultServer, probe: SshProbeResult?) {
    val colors = Palette.colors
    when {
        probe?.status == SshProbeStatus.MISMATCH -> YuyuTag(
            text = YuyuStrings.t("Mismatch"),
            color = colors.dangerStrong,
            background = colors.dangerTint,
        )
        probe?.status == SshProbeStatus.NEW_FINGERPRINT -> YuyuTag(
            text = YuyuStrings.t("Verify"),
            color = colors.warning,
            background = colors.warningTint,
        )
        server.hostKey != null || probe?.status == SshProbeStatus.VERIFIED -> YuyuTag(
            text = probe?.latencyMs?.let { "$it ms" } ?: YuyuStrings.t("Verified"),
            color = colors.success,
            background = colors.successTint,
        )
        else -> YuyuTag(
            text = YuyuStrings.t("Unpinned"),
            color = colors.ink3,
            background = colors.subtle,
        )
    }
}

/** Detail page for a single managed SSH server including pinned host key & verification trigger. */
@Composable
fun SshServerDetailScreen(
    app: AppModel,
    host: HostModel,
    server: SshVaultServer?,
    allServers: List<SshVaultServer>,
    credentials: List<SshCredentialMeta>,
    probe: SshProbeResult?,
    leases: List<SshAccessLease>,
    probing: Boolean,
    onProbe: () -> Unit,
    onVerifyProbe: (SshProbeResult) -> Unit,
    onEdit: () -> Unit,
    onDeleted: () -> Unit,
    onRevokeLease: (String) -> Unit,
    onBack: () -> Unit,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var confirmDelete by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = server?.displayLabel() ?: YuyuStrings.t("Server"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = if (server != null) {
                {
                    HostTopBarIconButton(
                        icon = YuyuIcon.Edit,
                        onClick = onEdit,
                        contentDescription = YuyuStrings.t("Edit"),
                    )
                }
            } else null,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }
            if (server == null) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(text = YuyuStrings.t("This server was removed."), style = YuyuType.body, color = colors.ink3)
                    }
                }
            } else {
                // Connection metadata
                item(key = "srv_meta") {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        val credName = credentials.firstOrNull { it.id == server.credentialId }?.name
                        val jump = allServers.firstOrNull { it.id == server.jumpServerId }
                        HostFactLine(YuyuStrings.t("Endpoint"), visibleRequestSingleLine(server.endpoint), mono = true)
                        HostFactLine(
                            YuyuStrings.t("Tier"),
                            if (server.tier == SshServerTier.PRODUCTION) YuyuStrings.t("Production") else YuyuStrings.t("Standard"),
                        )
                        HostFactLine(YuyuStrings.t("Credential"), credName ?: YuyuStrings.t("None (value)"))
                        if (jump != null) JumpHostFact(jump)
                        if (server.groups.isNotEmpty()) {
                            HostFactLine(YuyuStrings.t("Groups"), server.groups.joinToString(", "))
                        }
                        if (server.note.isNotBlank()) {
                            HostFactLine(YuyuStrings.t("Note"), server.note)
                        }
                    }
                }

                // Pinned host key fingerprint card
                item(key = "srv_host_key") {
                    YuyuSectionHeader(title = YuyuStrings.t("Host key fingerprint"))
                    Spacer(Modifier.height(4.dp))
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        if (server.hostKey != null) {
                            val hk = server.hostKey!!
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(text = hk.algorithm, style = YuyuType.rowTitle, color = colors.ink)
                                YuyuTag(text = YuyuStrings.t("Pinned"), color = colors.success, background = colors.successTint)
                            }
                            Spacer(Modifier.height(6.dp))
                            SelectionContainer {
                                Text(
                                    text = hk.fingerprint,
                                    style = YuyuType.code.copy(fontSize = 12.sp),
                                    color = colors.ink2,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(colors.codeBlock)
                                        .padding(10.dp),
                                )
                            }
                        } else {
                            Text(
                                text = YuyuStrings.t("No host key pinned yet. Probe this server to inspect and pin its SHA256 fingerprint."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            YuyuButton(
                                text = if (probing) YuyuStrings.t("Probing…") else YuyuStrings.t("Verify host key"),
                                icon = if (probing) null else YuyuIcon.ShieldCheck,
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                enabled = !probing,
                                onClick = onProbe,
                            )
                            if (probing) DotMatrix(size = 14.dp, color = colors.ink3)
                            if (probe != null && (probe.status == SshProbeStatus.NEW_FINGERPRINT || probe.status == SshProbeStatus.MISMATCH)) {
                                YuyuButton(
                                    text = YuyuStrings.t("Review fingerprint"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = { onVerifyProbe(probe) },
                                )
                            }
                        }
                    }
                }

                // Active leases for this server
                if (leases.isNotEmpty()) {
                    item(key = "srv_leases") {
                        YuyuSectionHeader(title = YuyuStrings.t("Active leases"), count = leases.size)
                        Spacer(Modifier.height(4.dp))
                        YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                            leases.forEachIndexed { idx, lease ->
                                if (idx > 0) HostCardDivider()
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(text = lease.agentName.ifBlank { lease.sessionId }, style = YuyuType.rowTitle, color = colors.ink)
                                        Text(
                                            text = if (lease.level == SshAccessLevel.EXEC) YuyuStrings.t("Read & exec") else YuyuStrings.t("Read-only"),
                                            style = YuyuType.facts,
                                            color = colors.ink3,
                                        )
                                    }
                                    YuyuButton(
                                        text = YuyuStrings.t("Revoke"),
                                        style = YuyuButtonStyle.Danger,
                                        compact = true,
                                        onClick = { onRevokeLease(lease.id) },
                                    )
                                }
                            }
                        }
                    }
                }

                // Delete server
                item(key = "srv_delete") {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), borderColor = colors.dangerBorder) {
                        YuyuButton(
                            text = YuyuStrings.t("Delete server"),
                            icon = YuyuIcon.Trash,
                            style = YuyuButtonStyle.Danger,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = { confirmDelete = true },
                        )
                    }
                }
            }
        }
    }

    if (confirmDelete && server != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Delete %@?", server.displayLabel()), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("This removes the server and its pinned host key from this computer."), style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        scope.launch {
                            runCatching {
                                host.client.deleteSshServers(listOf(server.id))
                                app.showToast(YuyuStrings.t("Server deleted"))
                                onDeleted()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Delete"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

/**
 * Host-key fingerprint verification sheet comparing expected (pinned) vs received server fingerprint.
 * Requires explicit confirmation toggle before replacing a mismatched pinned host key.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SshHostKeyVerifySheet(
    probe: SshProbeResult,
    onTrust: suspend (SshTrustHostKeyEntry) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var acknowledgeReplace by remember(probe.serverId, probe.fingerprint) { mutableStateOf(false) }
    val submitGuard = remember(probe.serverId, probe.fingerprint) { SshSheetSubmitGuard() }
    var saving by remember(probe.serverId, probe.fingerprint) { mutableStateOf(false) }
    var trustError by remember(probe.serverId, probe.fingerprint) { mutableStateOf<String?>(null) }
    val isMismatch = probe.status == SshProbeStatus.MISMATCH
    val canTrust = !probe.algorithm.isNullOrBlank() &&
        !probe.fingerprint.isNullOrBlank() &&
        (!isMismatch || acknowledgeReplace)

    ModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = when (probe.status) {
                    SshProbeStatus.VERIFIED -> YuyuStrings.t("Host key verified")
                    SshProbeStatus.NEW_FINGERPRINT -> YuyuStrings.t("Verify new host key")
                    SshProbeStatus.MISMATCH -> YuyuStrings.t("Host key mismatch")
                    SshProbeStatus.ERROR -> YuyuStrings.t("Probe failed")
                },
                style = YuyuType.navTitle,
                color = if (isMismatch) colors.dangerStrong else colors.ink,
            )

            Text(
                text = "${probe.alias.ifBlank { probe.host }} (${probe.username}@${probe.host}:${probe.port})",
                style = YuyuType.code.copy(fontSize = 12.5.sp),
                color = colors.ink2,
            )

            if (isMismatch) {
                HostBanner(
                    title = YuyuStrings.t("Possible man-in-the-middle or rebuilt server"),
                    text = YuyuStrings.t("The remote server presented a different host key than previously pinned. Only replace the pinned key if you intentionally reinstalled or re-keyed this server."),
                    icon = YuyuIcon.Alert,
                    tone = "danger",
                )
            }

            if (probe.status == SshProbeStatus.ERROR) {
                HostBanner(
                    text = probe.error ?: YuyuStrings.t("Could not connect to server to inspect host key."),
                    tone = "danger",
                )
            }

            if (!probe.expectedFingerprint.isNullOrBlank()) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Text(text = YuyuStrings.t("Expected (pinned)"), style = YuyuType.section, color = colors.ink3)
                    Spacer(Modifier.height(4.dp))
                    Text(text = probe.expectedAlgorithm.orEmpty(), style = YuyuType.facts, color = colors.ink2)
                    SelectionContainer {
                        Text(
                            text = probe.expectedFingerprint!!,
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = colors.ink,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 4.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.codeBlock)
                                .padding(10.dp),
                        )
                    }
                }
            }

            if (!probe.fingerprint.isNullOrBlank()) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(text = YuyuStrings.t("Received from server"), style = YuyuType.section, color = colors.ink3)
                        probe.latencyMs?.let { ms ->
                            YuyuTag(text = "$ms ms", color = colors.ink2, background = colors.subtle)
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(text = probe.algorithm.orEmpty(), style = YuyuType.facts, color = colors.ink2)
                    SelectionContainer {
                        Text(
                            text = probe.fingerprint!!,
                            style = YuyuType.code.copy(fontSize = 12.sp),
                            color = if (isMismatch) colors.dangerStrong else colors.ink,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 4.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.codeBlock)
                                .padding(10.dp),
                        )
                    }
                }
            }

            if (isMismatch) {
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    HostSwitchRow(
                        title = YuyuStrings.t("Replace pinned host key"),
                        subtitle = YuyuStrings.t("I verified this fingerprint out-of-band and want to overwrite the saved key"),
                        checked = acknowledgeReplace,
                        onCheckedChange = { acknowledgeReplace = it },
                    )
                }
            }

            if (!trustError.isNullOrBlank()) {
                HostBanner(text = trustError!!, tone = "danger")
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Close"),
                    style = YuyuButtonStyle.Subtle,
                    enabled = !saving,
                    modifier = Modifier.weight(1f),
                    onClick = onDismiss,
                )
                if (probe.status == SshProbeStatus.NEW_FINGERPRINT || probe.status == SshProbeStatus.MISMATCH) {
                    YuyuButton(
                        text = when {
                            saving -> YuyuStrings.t("Saving…")
                            isMismatch -> YuyuStrings.t("Replace & trust")
                            else -> YuyuStrings.t("Trust & pin")
                        },
                        style = if (isMismatch) YuyuButtonStyle.Danger else YuyuButtonStyle.Primary,
                        enabled = canTrust && !saving,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            if (saving) return@YuyuButton
                            scope.launch {
                                submitGuard.submit(
                                    fallbackError = YuyuStrings.t("Save failed"),
                                    onStateChanged = { busy, err ->
                                        saving = busy
                                        trustError = err
                                    },
                                ) {
                                    onTrust(
                                        SshTrustHostKeyEntry(
                                            serverId = probe.serverId,
                                            algorithm = probe.algorithm!!,
                                            fingerprint = probe.fingerprint!!,
                                        ),
                                    )
                                }
                            }
                        },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SshServerEditorSheet(
    existing: SshVaultServer?,
    allServers: List<SshVaultServer>,
    credentials: List<SshCredentialMeta>,
    onSave: suspend (SshServerUpsertInput) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    var alias by remember(existing) { mutableStateOf(existing?.alias.orEmpty()) }
    var hostAddr by remember(existing) { mutableStateOf(existing?.host.orEmpty()) }
    var port by remember(existing) { mutableStateOf((existing?.port ?: 22).toString()) }
    var username by remember(existing) { mutableStateOf(existing?.username.orEmpty()) }
    var groups by remember(existing) { mutableStateOf(existing?.groups?.joinToString(", ").orEmpty()) }
    var note by remember(existing) { mutableStateOf(existing?.note.orEmpty()) }
    var tier by remember(existing) { mutableStateOf(existing?.tier ?: SshServerTier.STANDARD) }
    var credentialId by remember(existing) { mutableStateOf(existing?.credentialId) }
    var jumpServerId by remember(existing) { mutableStateOf(existing?.jumpServerId) }
    val submitGuard = remember(existing) { SshSheetSubmitGuard() }
    var saving by remember(existing) { mutableStateOf(false) }
    var saveError by remember(existing) { mutableStateOf<String?>(null) }

    val valid = isSshServerFormValid(alias = alias, hostAddr = hostAddr, port = port, username = username)

    ModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.desk,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 22.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = if (existing == null) YuyuStrings.t("Add SSH server") else YuyuStrings.t("Edit SSH server"),
                style = YuyuType.navTitle,
                color = colors.ink,
            )
            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    HostTextField(value = alias, onValueChange = { alias = it }, placeholder = YuyuStrings.t("Alias (e.g. prod-api-1)"))
                    HostTextField(value = hostAddr, onValueChange = { hostAddr = it }, placeholder = YuyuStrings.t("Host or IP"), mono = true)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        HostTextField(
                            value = username,
                            onValueChange = { username = it },
                            placeholder = YuyuStrings.t("Username"),
                            mono = true,
                            modifier = Modifier.weight(1.4f),
                        )
                        HostTextField(
                            value = port,
                            onValueChange = { port = it.filter(Char::isDigit).take(5) },
                            placeholder = "22",
                            mono = true,
                            modifier = Modifier.weight(0.6f),
                        )
                    }
                    YuyuSegmentedControl(
                        options = listOf(
                            SshServerTier.STANDARD to YuyuStrings.t("Standard"),
                            SshServerTier.PRODUCTION to YuyuStrings.t("Production"),
                        ),
                        selected = tier,
                        onSelect = { tier = it },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    HostTextField(value = groups, onValueChange = { groups = it }, placeholder = YuyuStrings.t("Groups (comma separated)"))
                    HostTextField(value = note, onValueChange = { note = it }, placeholder = YuyuStrings.t("Note (optional)"))
                }
            }

            if (credentials.isNotEmpty()) {
                Text(text = YuyuStrings.t("Credential"), style = YuyuType.section, color = colors.ink3)
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val options: List<Pair<String?, String>> = listOf(null to YuyuStrings.t("None (value)")) +
                        credentials.map { it.id to it.name }
                    options.forEach { (id, label) ->
                        val picked = credentialId == id
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(9.dp))
                                .background(if (picked) colors.primaryBg else colors.card)
                                .border(0.5.dp, if (picked) colors.control else colors.line, RoundedCornerShape(9.dp))
                                .clickable { credentialId = id }
                                .padding(horizontal = 11.dp, vertical = 7.dp),
                        ) {
                            Text(text = label, style = YuyuType.buttonSmall, color = if (picked) colors.primaryInk else colors.ink2)
                        }
                    }
                }
            }

            val jumpCandidates = allServers.filter { it.id != existing?.id }
            if (jumpCandidates.isNotEmpty()) {
                Text(text = YuyuStrings.t("Jump host (optional)"), style = YuyuType.section, color = colors.ink3)
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val options: List<Pair<String?, String>> = listOf(null to YuyuStrings.t("Direct")) +
                        jumpCandidates.map { it.id to it.displayLabel() }
                    options.forEach { (id, label) ->
                        val picked = jumpServerId == id
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(9.dp))
                                .background(if (picked) colors.primaryBg else colors.card)
                                .border(0.5.dp, if (picked) colors.control else colors.line, RoundedCornerShape(9.dp))
                                .clickable { jumpServerId = id }
                                .padding(horizontal = 11.dp, vertical = 7.dp),
                        ) {
                            Text(text = label, style = YuyuType.buttonSmall, color = if (picked) colors.primaryInk else colors.ink2)
                        }
                    }
                }
            }

            if (!saveError.isNullOrBlank()) {
                HostBanner(text = saveError!!, tone = "danger")
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    enabled = !saving,
                    modifier = Modifier.weight(1f),
                    onClick = onDismiss,
                )
                YuyuButton(
                    text = if (saving) YuyuStrings.t("Saving…") else YuyuStrings.t("Save"),
                    enabled = valid && !saving,
                    modifier = Modifier.weight(1f),
                    onClick = {
                        if (saving) return@YuyuButton
                        val input = SshServerUpsertInput(
                            id = existing?.id,
                            alias = alias.trim(),
                            host = hostAddr.trim(),
                            port = port.toIntOrNull() ?: 22,
                            username = username.trim(),
                            groups = groups.split(',').map { it.trim() }.filter { it.isNotEmpty() },
                            tier = tier,
                            note = note.trim(),
                            jumpServerId = jumpServerId,
                            credentialId = credentialId,
                        )
                        scope.launch {
                            submitGuard.submit(
                                fallbackError = YuyuStrings.t("Save failed"),
                                onStateChanged = { busy, err ->
                                    saving = busy
                                    saveError = err
                                },
                            ) {
                                onSave(input)
                            }
                        }
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SshCredentialsSubPage(
    app: AppModel,
    host: HostModel,
    credentials: List<SshCredentialMeta>,
    onChanged: () -> Unit,
    onBack: () -> Unit,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var showEditor by remember { mutableStateOf(false) }
    var editingCred by remember { mutableStateOf<SshCredentialMeta?>(null) }
    var confirmDelete by remember { mutableStateOf<SshCredentialMeta?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("SSH credentials"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Plus,
                    onClick = {
                        editingCred = null
                        showEditor = true
                    },
                    contentDescription = YuyuStrings.t("Add credential"),
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }
            if (credentials.isEmpty()) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = YuyuStrings.t("No shared SSH credentials yet."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                }
            } else {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        credentials.forEachIndexed { idx, cred ->
                            if (idx > 0) HostCardDivider()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        editingCred = cred
                                        showEditor = true
                                    }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.Key, size = 18.dp, tint = colors.ink2)
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(text = cred.name.ifBlank { cred.id }, style = YuyuType.rowTitle, color = colors.ink)
                                    val detail = buildList {
                                        add(authTypeLabel(cred.authType))
                                        cred.keyAlgorithm?.let { add(it) }
                                        cred.keyFilePath?.let { add(it) }
                                        cred.keyFingerprint?.let { add(it.take(22)) }
                                    }.joinToString(" · ")
                                    Text(
                                        text = detail,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                YuyuButton(
                                    text = YuyuStrings.t("Delete"),
                                    style = YuyuButtonStyle.Ghost,
                                    compact = true,
                                    onClick = { confirmDelete = cred },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showEditor) {
        var name by remember(editingCred) { mutableStateOf(editingCred?.name.orEmpty()) }
        var authType by remember(editingCred) { mutableStateOf(editingCred?.authType ?: SshAuthType.MANAGED_KEY) }
        var privateKey by remember(editingCred) { mutableStateOf("") }
        var passphrase by remember(editingCred) { mutableStateOf("") }
        var password by remember(editingCred) { mutableStateOf("") }
        var keyFilePath by remember(editingCred) { mutableStateOf(editingCred?.keyFilePath.orEmpty()) }
        var agentProvider by remember(editingCred) { mutableStateOf(editingCred?.agentProvider ?: SshAgentProvider.SYSTEM) }
        var socketPath by remember(editingCred) { mutableStateOf(editingCred?.agentSocketPath.orEmpty()) }
        val submitGuard = remember(editingCred) { SshSheetSubmitGuard() }
        var saving by remember(editingCred) { mutableStateOf(false) }
        var sheetError by remember(editingCred) { mutableStateOf<String?>(null) }

        val canSave = isSshCredentialFormValid(
            existing = editingCred,
            name = name,
            authType = authType,
            privateKey = privateKey,
            password = password,
            keyFilePath = keyFilePath,
            agentProvider = agentProvider,
            socketPath = socketPath,
        )

        val keyFilePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) {
                scope.launch {
                    val readResult = withContext(Dispatchers.IO) {
                        readPickedUriBounded(
                            context = context,
                            uri = uri,
                            maxBytes = SSH_KEY_FILE_MAX_BYTES,
                            fallbackName = "id_key",
                        )
                    }
                    when (readResult) {
                        is BoundedFileRead.Ok -> {
                            val text = readResult.bytes.toString(Charsets.UTF_8)
                            if (text.isNotBlank()) {
                                privateKey = text
                                sheetError = null
                            }
                        }
                        is BoundedFileRead.TooLarge -> {
                            sheetError = YuyuStrings.t("File is too large")
                        }
                        is BoundedFileRead.Unreadable -> {
                            sheetError = YuyuStrings.t("Failed to read selected file")
                        }
                    }
                }
            }
        }

        ModalBottomSheet(
            onDismissRequest = { if (!saving) showEditor = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = colors.desk,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 22.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = if (editingCred == null) YuyuStrings.t("Add credential") else YuyuStrings.t("Update credential"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
                YuyuCard(modifier = Modifier.fillMaxWidth()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        HostTextField(value = name, onValueChange = { name = it }, placeholder = YuyuStrings.t("Credential name"))
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            SshAuthType.entries.forEach { t ->
                                val picked = authType == t
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(if (picked) colors.primaryBg else colors.subtle)
                                        .border(0.5.dp, if (picked) colors.control else colors.line, RoundedCornerShape(8.dp))
                                        .clickable { authType = t }
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                ) {
                                    Text(text = authTypeLabel(t), style = YuyuType.buttonSmall, color = if (picked) colors.primaryInk else colors.ink2)
                                }
                            }
                        }

                        when (authType) {
                            SshAuthType.MANAGED_KEY -> {
                                HostTextField(
                                    value = privateKey,
                                    onValueChange = { privateKey = it },
                                    placeholder = YuyuStrings.t("Paste private key (PEM / OpenSSH)"),
                                    mono = true,
                                    secret = true,
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Load key file…"),
                                    style = YuyuButtonStyle.Subtle,
                                    compact = true,
                                    onClick = { keyFilePicker.launch(arrayOf("*/*")) },
                                )
                                HostTextField(
                                    value = passphrase,
                                    onValueChange = { passphrase = it },
                                    placeholder = YuyuStrings.t("Passphrase (optional)"),
                                    secret = true,
                                )
                            }
                            SshAuthType.MANAGED_PASSWORD -> {
                                HostTextField(
                                    value = password,
                                    onValueChange = { password = it },
                                    placeholder = YuyuStrings.t("SSH password"),
                                    secret = true,
                                )
                            }
                            SshAuthType.KEY_FILE -> {
                                HostTextField(
                                    value = keyFilePath,
                                    onValueChange = { keyFilePath = it },
                                    placeholder = "~/.ssh/id_ed25519",
                                    mono = true,
                                )
                                HostTextField(
                                    value = passphrase,
                                    onValueChange = { passphrase = it },
                                    placeholder = YuyuStrings.t("Passphrase (optional)"),
                                    secret = true,
                                )
                            }
                            SshAuthType.SSH_AGENT -> {
                                YuyuSegmentedControl(
                                    options = listOf(
                                        SshAgentProvider.SYSTEM to YuyuStrings.t("System"),
                                        SshAgentProvider.ONE_PASSWORD to "1Password",
                                        SshAgentProvider.CUSTOM to YuyuStrings.t("Custom"),
                                    ),
                                    selected = agentProvider,
                                    onSelect = { agentProvider = it },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                if (agentProvider == SshAgentProvider.CUSTOM) {
                                    HostTextField(
                                        value = socketPath,
                                        onValueChange = { socketPath = it },
                                        placeholder = YuyuStrings.t("Agent socket path"),
                                        mono = true,
                                    )
                                }
                            }
                        }
                    }
                }
                if (!sheetError.isNullOrBlank()) {
                    HostBanner(text = sheetError!!, tone = "danger")
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    YuyuButton(
                        text = YuyuStrings.t("Cancel"),
                        style = YuyuButtonStyle.Subtle,
                        enabled = !saving,
                        modifier = Modifier.weight(1f),
                        onClick = { showEditor = false },
                    )
                    YuyuButton(
                        text = if (saving) YuyuStrings.t("Saving…") else YuyuStrings.t("Save"),
                        enabled = canSave && !saving,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            if (saving) return@YuyuButton
                            val input = SshCredentialUpsertInput(
                                id = editingCred?.id,
                                name = name.trim(),
                                authType = authType,
                                privateKey = privateKey.trim().ifEmpty { null },
                                passphrase = passphrase.trim().ifEmpty { null },
                                password = password.ifEmpty { null },
                                keyFilePath = keyFilePath.trim().ifEmpty { null },
                                agentProvider = if (authType == SshAuthType.SSH_AGENT) agentProvider else null,
                                agentSocketPath = socketPath.trim().ifEmpty { null },
                            )
                            scope.launch {
                                submitGuard.submit(
                                    fallbackError = YuyuStrings.t("Save failed"),
                                    onStateChanged = { busy, err ->
                                        saving = busy
                                        sheetError = err
                                    },
                                ) {
                                    host.client.upsertSshCredential(input)
                                    showEditor = false
                                    app.showToast(YuyuStrings.t("Credential saved"))
                                    onChanged()
                                }
                            }
                        },
                    )
                }
            }
        }
    }

    confirmDelete?.let { cred ->
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            containerColor = colors.card,
            title = { Text(YuyuStrings.tf("Delete %@?", cred.name), style = YuyuType.navTitle, color = colors.ink) },
            text = { Text(YuyuStrings.t("Servers referencing this credential will need another credential assigned."), style = YuyuType.body, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = null
                        scope.launch {
                            runCatching {
                                host.client.deleteSshCredential(cred.id)
                                app.showToast(YuyuStrings.t("Credential deleted"))
                                onChanged()
                            }.onFailure { error = it.message }
                        }
                    },
                ) { Text(YuyuStrings.t("Delete"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = null }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

@Composable
private fun SshAuditLogSubPage(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val hostUi by host.state.collectAsState()
    val colors = Palette.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current

    var records by remember(host.id) { mutableStateOf<List<SshAuditRecord>>(emptyList()) }
    var search by remember { mutableStateOf("") }
    var actionFilter by remember { mutableStateOf<SshAuditAction?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    suspend fun reload() {
        loading = true
        error = null
        runCatching {
            records = host.client.querySshAudit(
                SshAuditQuery(
                    action = actionFilter,
                    query = search.trim().ifEmpty { null },
                    limit = 200,
                ),
            )
        }.onFailure { error = it.message }
        loading = false
    }

    LaunchedEffect(host.id, actionFilter) { reload() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        HostPageTopBar(
            title = YuyuStrings.t("SSH audit log"),
            subtitle = hostUi.name,
            subtitlePlatform = hostUi.platform,
            onBack = onBack,
            trailing = {
                HostTopBarIconButton(
                    icon = YuyuIcon.Share,
                    onClick = {
                        scope.launch {
                            runCatching {
                                val jsonl = host.client.exportSshAudit()
                                val intent = Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"
                                    putExtra(Intent.EXTRA_SUBJECT, "Yuyu Code SSH Audit (${hostUi.name})")
                                    putExtra(Intent.EXTRA_TEXT, jsonl)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                context.startActivity(Intent.createChooser(intent, YuyuStrings.t("Export audit log")))
                            }.onFailure { error = it.message }
                        }
                    },
                    contentDescription = YuyuStrings.t("Export"),
                )
            },
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "audit_controls") {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        HostTextField(
                            value = search,
                            onValueChange = { search = it },
                            placeholder = YuyuStrings.t("Search command, server, or path…"),
                            modifier = Modifier.weight(1f),
                        )
                        YuyuButton(
                            text = YuyuStrings.t("Filter"),
                            style = YuyuButtonStyle.Subtle,
                            compact = true,
                            onClick = { scope.launch { reload() } },
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        val chips: List<Pair<SshAuditAction?, String>> = listOf(null to YuyuStrings.t("All")) +
                            SshAuditAction.entries.map { it to auditActionLabel(it) }
                        chips.forEach { (act, label) ->
                            val picked = actionFilter == act
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (picked) colors.primaryBg else colors.card)
                                    .border(0.5.dp, if (picked) colors.control else colors.line, RoundedCornerShape(999.dp))
                                    .clickable { actionFilter = act }
                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                            ) {
                                Text(text = label, style = YuyuType.tag, color = if (picked) colors.primaryInk else colors.ink2)
                            }
                        }
                    }
                }
            }

            if (!error.isNullOrBlank()) {
                item { HostBanner(text = error!!, tone = "danger") }
            }

            if (loading) {
                item { HostLoadingCard(YuyuStrings.t("Loading audit log…")) }
            } else if (records.isEmpty()) {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth()) {
                        Text(text = YuyuStrings.t("No SSH activity recorded."), style = YuyuType.facts, color = colors.ink3)
                    }
                }
            } else {
                item {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        val langVersion = LocalLanguageVersion.current
                        val fmt = remember(langVersion) {
                            val pattern = if (YuyuStrings.isChinese()) "M月d日 HH:mm" else "MMM d HH:mm"
                            SimpleDateFormat(pattern, YuyuStrings.activeLocale())
                        }
                        records.forEachIndexed { idx, rec ->
                            if (idx > 0) HostCardDivider()
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                        YuyuTag(
                                            text = auditActionLabel(rec.action),
                                            color = if (rec.ok) colors.info else colors.dangerStrong,
                                            background = if (rec.ok) colors.infoTint else colors.dangerTint,
                                        )
                                        Text(
                                            text = rec.servers.joinToString(", "),
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    Text(
                                        text = fmt.format(Date(rec.timestamp.toLong())),
                                        style = YuyuType.tag.tabular,
                                        color = colors.ink3,
                                    )
                                }
                                val detail = rec.command ?: rec.path ?: rec.summary
                                if (detail.isNotBlank()) {
                                    Text(
                                        text = detail,
                                        style = YuyuType.code.copy(fontSize = 12.sp),
                                        color = colors.ink2,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun JumpHostFact(server: SshVaultServer) {
    val colors = Palette.colors
    val title = server.name?.takeIf { it.isNotBlank() } ?: server.alias
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(YuyuStrings.t("Jump host"), style = YuyuType.facts, color = colors.ink3)
        if (title.isNotBlank()) {
            Text(visibleRequestSingleLine(title), style = YuyuType.facts, color = colors.ink)
        }
        Text(visibleRequestSingleLine(server.endpoint), style = YuyuType.code.copy(fontSize = 13.sp), color = colors.ink)
    }
}

@Composable
private fun HostFactLine(label: String, value: String, mono: Boolean = false) {
    val colors = Palette.colors
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = label, style = YuyuType.facts, color = colors.ink3)
        Text(
            text = value,
            style = if (mono) YuyuType.code.copy(fontSize = 13.sp) else YuyuType.facts,
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private fun authTypeLabel(type: SshAuthType): String = when (type) {
    SshAuthType.MANAGED_KEY -> YuyuStrings.t("Private key")
    SshAuthType.MANAGED_PASSWORD -> YuyuStrings.t("Password")
    SshAuthType.KEY_FILE -> YuyuStrings.t("Key file")
    SshAuthType.SSH_AGENT -> YuyuStrings.t("SSH agent")
}

private fun auditActionLabel(action: SshAuditAction): String = when (action) {
    SshAuditAction.GRANT -> YuyuStrings.t("Grant")
    SshAuditAction.REVOKE -> YuyuStrings.t("Revoke")
    SshAuditAction.READ_FILE -> YuyuStrings.t("Read file")
    SshAuditAction.EXEC -> YuyuStrings.t("Exec")
    SshAuditAction.LIST_PORTS -> YuyuStrings.t("Ports")
    SshAuditAction.PORT_FORWARD -> YuyuStrings.t("Forward")
    SshAuditAction.BLOCKED -> YuyuStrings.t("Blocked")
}
