package com.anzhiyu.yuyucode.android.ui.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.android.system.AppLockFailure
import com.anzhiyu.yuyucode.android.system.openDeviceSecuritySettings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.kit.client.fsRoots
import com.anzhiyu.yuyucode.kit.model.TerminalInfo
import com.anzhiyu.yuyucode.kit.model.TerminalStart

/** No session, device watch or permission request is needed for the computer's terminals. */
@Composable
internal fun HostTerminalScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
    onRemoteAccess: () -> Unit,
) {
    val state by host.state.collectAsState()
    val appLocked by app.lock.locked.collectAsState()
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var locked by remember(app) { mutableStateOf(app.lock.isTerminalLocked()) }
    var failure by remember(app) { mutableStateOf<AppLockFailure?>(null) }
    DisposableEffect(owner, app) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) locked = app.lock.isTerminalLocked()
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
        }
    }

    val epoch = state.onlineEpoch
    var retry by remember(host, epoch) { mutableStateOf(0) }
    if (epoch != null && state.terminalAllowed && !locked && !appLocked) {
        key(host, epoch, retry) {
            val page = remember { ComputerTerminals(app, host, epoch) { retry++ } }
            DisposableEffect(page) { onDispose { app.lock.onLeaveTerminal() } }
            LaunchedEffect(page) { page.load() }
            LaunchedEffect(state.projects) { page.refreshFolder() }
            SurfacesPanelContent(app, host, sessionRef = null, onBack = onBack, computer = page)
        }
        return
    }

    Column(Modifier.fillMaxSize().background(Palette.colors.app)) {
        SecondaryTopBar(title = t("Terminal"), subtitle = state.name, onBack = onBack)
        when {
            epoch == null -> TerminalMessage(t("Computer offline"))
            !state.terminalAllowed -> TerminalMessage(
                tf("Terminals are off on %@", state.name),
                t("A terminal runs as you on the computer, so its owner turns it on there, in Remote access."),
                tf("Remote access on %@", state.name),
                onRemoteAccess,
            )
            else -> TerminalMessage(
                t("Terminal is locked"),
                failure?.message ?: t("Verify your identity to view and type in your computer's terminal."),
                t("Unlock terminal"),
                {
                    context.findHostActivity()?.let { activity ->
                        app.lock.unlockTerminal(activity, t("Unlock terminal"), onFailure = { failure = it }) {
                            locked = false
                            failure = null
                        }
                    }
                },
                onSetup = if (failure?.needsDeviceSetup == true) {
                    { openDeviceSecuritySettings(context) }
                } else null,
            )
        }
    }
}

internal class ComputerTerminals(
    private val app: AppModel,
    private val host: HostModel,
    private val epoch: Long,
    val retry: () -> Unit,
) {
    private var home by mutableStateOf<String?>(null)
    private var loaded by mutableStateOf(false)
    private var failed by mutableStateOf(false)
    private var snapshot = host.state.value.projects
    private var elsewhere by mutableStateOf(emptySet<String>())
    var folder by mutableStateOf<String?>(null)
        private set
    var listed by mutableStateOf(false)
    var creating by mutableStateOf(false)
    var triedFirst = false

    fun available(): Boolean = host.state.value.let {
        it.onlineEpoch == epoch && it.terminalAllowed && app.hostById(host.id) === host &&
            !app.lock.locked.value && !app.lock.isTerminalLocked()
    }

    suspend fun load() {
        home = runCatchingActive { host.client.fsRoots().home }.getOrNull()
        // An empty cached project list cannot distinguish an unsynced host from a projectless one.
        snapshot = host.state.value.projects
        val projects = runCatchingActive { host.client.projects() }.getOrNull()
        if (projects == null) {
            failed = true
            return
        }
        folder = TerminalStart.folder(home, projects)
        loaded = true
        refreshFolder()
    }

    fun refreshFolder() {
        val current = host.state.value.projects
        if (loaded && current != snapshot) {
            snapshot = current
            folder = TerminalStart.folder(home, current, keeping = folder)
        }
    }

    fun created(info: TerminalInfo) {
        if (TerminalStart.startedElsewhere(home, info.projectPath)) elsewhere = elsewhere + info.id
    }

    fun subtitle(name: String, info: TerminalInfo?): String {
        val path = info?.projectPath ?: folder ?: return name
        val root = home?.takeIf { it.isNotBlank() }
        val shown = if (root != null && (path == root || path.startsWith("$root/") || path.startsWith("$root\\"))) {
            "~" + path.removePrefix(root)
        } else path
        return "$name · ${visibleRequestSingleLine(shown)}"
    }

    @Composable
    fun FolderNotice(info: TerminalInfo) {
        if (info.id in elsewhere) {
            Text(
                tf("The home folder is not a project, so this terminal started in %@.", visibleRequestSingleLine(info.projectPath)),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                style = YuyuType.facts,
                color = Palette.colors.ink2,
            )
        }
    }

    @Composable
    fun Empty(name: String, create: () -> Unit) {
        when {
            !listed || failed -> TerminalMessage(t("Couldn't open terminal"), action = t("Retry"), onAction = retry)
            !loaded || creating -> TerminalMessage(t("Loading…"))
            folder == null -> TerminalMessage(
                t("No terminal is open."),
                tf("A terminal opens in a project’s folder, and %@ has no project to use.", name),
            )
            else -> TerminalMessage(t("No terminal is open."), action = t("New terminal"), onAction = create)
        }
    }
}

@Composable
private fun TerminalMessage(
    title: String,
    detail: String? = null,
    action: String? = null,
    onAction: (() -> Unit)? = null,
    onSetup: (() -> Unit)? = null,
) {
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) {
        Text(title, style = YuyuType.navTitle, color = Palette.colors.ink, textAlign = TextAlign.Center)
        if (detail != null) Text(detail, style = YuyuType.facts, color = Palette.colors.ink2, textAlign = TextAlign.Center)
        if (onSetup != null) YuyuButton(text = t("Open security settings"), onClick = onSetup)
        if (action != null && onAction != null) YuyuButton(text = action, onClick = onAction)
    }
}
