package com.anzhiyu.yuyucode.android.ui.live

import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.main.RegisterTabletWorkbenchHeader
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.android.ui.remotedesktop.rememberRelayConsent
import com.anzhiyu.yuyucode.android.ui.settings.applySecureScreen
import com.anzhiyu.yuyucode.android.ui.settings.hideFromRecents
import com.anzhiyu.yuyucode.android.ui.settings.readSecureScreenEnabled
import com.anzhiyu.yuyucode.kit.client.handBackComputer
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.stopComputer
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ComputerUse
import com.anzhiyu.yuyucode.kit.model.setComputerUseEnabled
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

// ============================================================================
// Dedicated Computer-Use Live Stream Page (D4 / `g6-live` & iOS ComputerLiveView)
// ============================================================================

/**
 * Dedicated session Computer-use live surface:
 * - Active state: app header with [LiveStatusPill], framed app window on [SurfaceDiagonalTray]
 *   with [SurfaceOuterHalo], live action + elapsed capsule, privacy note, tap-guard bubble,
 *   and bottom [SurfaceOperatorCard] with separated `Stop using` and `Take over` / `Hand back`.
 * - Idle state: `<Agent> isn't using the computer`, optional `Last used` row, and D2 owner-editable
 *   `Computer use on <Host>` toggle using Kettu blue [YuyuSwitch].
 */
@Composable
fun ComputerLiveScreen(
    app: AppModel,
    host: HostModel,
    sessionRef: SessionRef,
    onBack: () -> Unit,
    embedded: Boolean = false,
) {
    val colors = Palette.colors
    val scope = rememberCoroutineScope()

    val hostUi by host.state.collectAsState()
    val session = remember(host.id, sessionRef.sessionId) { host.sessionModel(sessionRef.sessionId) }
    DisposableEffect(session) { onDispose(session.retainScreen()) }
    val sessionUi by session.state.collectAsState()
    val summary = remember(hostUi.sessions, sessionRef.sessionId) {
        hostUi.sessions.firstOrNull { it.id == sessionRef.sessionId }
    }
    val agentName = remember(summary?.agentId, sessionUi.summary?.agentId, hostUi.agents) {
        hostUi.agentName(summary?.agentId ?: sessionUi.summary?.agentId)
    }

    val liveComputer: ComputerUse? = sessionUi.thread?.session?.computer
    var lastUsedApp by remember(host.id, sessionRef.sessionId) { mutableStateOf<String?>(null) }
    var activeSinceMs by remember(host.id, sessionRef.sessionId) { mutableLongStateOf(0L) }
    var elapsedSec by remember(host.id, sessionRef.sessionId) { mutableLongStateOf(0L) }

    var computerUseEnabled by remember(host.id) { mutableStateOf<Boolean?>(null) }
    var togglingSetting by remember { mutableStateOf(false) }
    var busy by remember(session) { mutableStateOf(false) }

    LaunchedEffect(liveComputer?.app) {
        val currentApp = liveComputer?.app
        if (!currentApp.isNullOrBlank()) {
            lastUsedApp = currentApp
            if (activeSinceMs == 0L) activeSinceMs = System.currentTimeMillis()
        } else {
            activeSinceMs = 0L
        }
    }

    LaunchedEffect(activeSinceMs) {
        if (activeSinceMs <= 0L) {
            elapsedSec = 0L
            return@LaunchedEffect
        }
        while (isActive) {
            elapsedSec = ((System.currentTimeMillis() - activeSinceMs) / 1000L).coerceAtLeast(0L)
            delay(1000)
        }
    }

    LaunchedEffect(host.id) {
        runCatching { host.client.hostSettings() }
            .onSuccess { settings ->
                computerUseEnabled = settings.computerUse?.enabled
            }
    }

    val isUsing = liveComputer != null
    val consent = rememberRelayConsent(host.id)
    val stream = remember(session, consent) { ComputerWindowStream(host, sessionRef.sessionId, scope, consent) }
    val locked by app.lock.locked.collectAsState()
    val obscured by app.lock.obscured.collectAsState()
    val generation = host.remote?.computerLiveConnection?.collectAsState()?.value
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val activity = LocalActivity.current as? ComponentActivity
    DisposableEffect(activity, isUsing) {
        val restore = if (isUsing && activity != null) hideFromRecents(activity) else null
        onDispose {
            restore?.invoke()
            if (isUsing && activity != null && Build.VERSION.SDK_INT < 33) {
                applySecureScreen(activity, readSecureScreenEnabled(activity))
            }
        }
    }
    DisposableEffect(stream, lifecycle, isUsing, locked, obscured, hostUi.linkVisual, generation) {
        fun resume() {
            if (isUsing && !app.lock.locked.value && !app.lock.obscured.value) {
                if (activity != null && Build.VERSION.SDK_INT < 33) applySecureScreen(activity, true)
                stream.start()
            }
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> resume()
                Lifecycle.Event.ON_PAUSE -> stream.stop()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            stream.stop()
        }
    }

    RegisterTabletWorkbenchHeader(
        enabled = embedded,
        subtitle = hostUi.name.takeIf { it.isNotBlank() },
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(if (isUsing) colors.app else colors.desk)
            .navigationBarsPadding()
            .imePadding(),
    ) {
        if (!embedded) {
            SecondaryTopBar(
                title = YuyuStrings.t("Computer"),
                subtitle = hostUi.name,
                onBack = onBack,
            )
        }

        if (!isUsing) {
            // Idle state: Not in use + Last used + D2 owner-editable Computer use switch
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Spacer(Modifier.height(48.dp))
                Box(
                    modifier = Modifier
                        .size(60.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .background(colors.card)
                        .border(0.5.dp, colors.line, RoundedCornerShape(18.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.Cursor, size = 28.dp, tint = colors.ink2)
                }
                Spacer(Modifier.height(14.dp))
                Text(
                    text = YuyuStrings.tf("%@ isn’t using the computer", agentName),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = YuyuStrings.tf(
                        "When an agent in this session uses an app on %@, that one window shows here live, and you can take over.",
                        hostUi.name,
                    ),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 12.dp),
                )

                Spacer(Modifier.height(28.dp))

                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                    if (lastUsedApp != null) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Clock, size = 18.dp, tint = colors.ink3)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = YuyuStrings.tf("Last used %@", lastUsedApp!!),
                                    style = YuyuType.rowTitle,
                                    color = colors.ink,
                                )
                                Text(
                                    text = YuyuStrings.t("Stopped using the computer"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle, modifier = Modifier.padding(start = 42.dp))
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Cursor, size = 18.dp, tint = colors.iconInk)
                        Text(
                            text = YuyuStrings.tf("Computer use on %@", hostUi.name),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (computerUseEnabled != null) {
                            YuyuSwitch(
                                checked = computerUseEnabled == true,
                                enabled = !togglingSetting,
                                label = YuyuStrings.tf("Computer use on %@", hostUi.name),
                                onCheckedChange = { next ->
                                    togglingSetting = true
                                    scope.launch {
                                        try {
                                            if (next && !app.lock.mayChooseFullAccess()) return@launch
                                            val updated = host.client.setComputerUseEnabled(next)
                                            computerUseEnabled = updated.computerUse?.enabled ?: next
                                        } catch (e: HostRpcException) {
                                            app.showToast(e.message ?: YuyuStrings.t("Couldn't change Computer use"))
                                        } catch (e: Throwable) {
                                            app.showToast(e.message ?: YuyuStrings.t("Couldn't change Computer use"))
                                        } finally {
                                            togglingSetting = false
                                        }
                                    }
                                },
                            )
                        } else {
                            Text(
                                text = YuyuStrings.t("Off"),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                }

                Spacer(Modifier.height(10.dp))
                Text(
                    text = YuyuStrings.t(
                        "Only one session uses the computer at a time. Its owner can change Computer use from here; system permissions stay on the computer itself.",
                    ),
                    style = YuyuType.tag,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 8.dp),
                )
            }
        } else {
            ActiveComputerWindow(
                computer = requireNotNull(liveComputer), agentName = agentName, elapsedSec = elapsedSec,
                window = stream.state, busy = busy || !host.isOnline,
                onRefresh = { if (stream.state.failed) stream.reconnect() else stream.refresh() },
                onDisplayed = { stream.displayed(it) },
                onTakeOver = { stream.takeOver(it) },
                onClick = { picture, u, v -> stream.click(picture, u, v) },
                onType = stream::type,
                onRelease = { handBack ->
                    busy = true
                    val releaseFailed = stream.beginRelease()
                    scope.launch {
                        try {
                            if (handBack) host.client.handBackComputer(sessionRef.sessionId)
                            else host.client.stopComputer(sessionRef.sessionId)
                        } catch (_: Exception) {
                            releaseFailed()
                            app.showToast(
                                if (handBack) YuyuStrings.t("Couldn't hand back")
                                else YuyuStrings.t("Couldn't stop computer use"),
                            )
                        } finally {
                            busy = false
                        }
                    }
                },
            )
        }
    }
}

@Composable
internal fun ColumnScope.ActiveComputerWindow(
    computer: ComputerUse,
    agentName: String,
    elapsedSec: Long,
    window: WindowState,
    busy: Boolean,
    onRefresh: () -> Unit,
    onDisplayed: (WindowPicture) -> Unit,
    onTakeOver: (WindowPicture) -> Unit,
    onClick: (WindowPicture, Double, Double) -> Unit,
    onType: (WindowPicture, String) -> Boolean,
    onRelease: (handBack: Boolean) -> Unit,
) {
    val colors = Palette.colors
    val activeApp = computer.app?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("an app")
    val picture = window.picture
    val held = window.hasControl || computer.heldByYou
    val canTakeOver = picture != null && window.canTakeOver
    val pausedWithoutControl = held && !window.hasControl
    val control = if (held) SurfaceControlState.YOU else SurfaceControlState.AGENT
    val actionLabel = when (computer.action) {
        "read" -> YuyuStrings.t("Reading window")
        "act" -> YuyuStrings.t("Working in app")
        else -> YuyuStrings.t("Using app")
    }
    var showTapGuard by remember { mutableStateOf(false) }
    LaunchedEffect(showTapGuard, held) {
        if (showTapGuard && !held) delay(2200)
        showTapGuard = false
    }

    // App context header row
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.card)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            modifier = Modifier
                .size(28.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(colors.primaryBg),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(icon = YuyuIcon.Computer, size = 16.dp, tint = colors.primaryInk)
        }
        Text(
            text = activeApp,
            style = YuyuType.rowTitle.copy(fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (picture != null) {
            Text(window.route?.windowLabel.orEmpty(), style = YuyuType.tag, color = colors.ink3)
            LiveStatusPill()
            YuyuIconView(
                YuyuIcon.Refresh, size = 18.dp, tint = colors.control,
                contentDescription = YuyuStrings.t("Refresh window"),
                modifier = Modifier.clickable(enabled = !window.pending && !busy, onClick = onRefresh).padding(8.dp),
            )
        }
    }
    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)

    // Window stage on diagonal tray with outer halo
    SurfaceDiagonalTray(
        modifier = Modifier
            .weight(1f)
            .fillMaxWidth(),
    ) {
        if (picture == null) {
            WindowNotice(window, busy, onRefresh, Modifier.align(Alignment.Center))
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 18.dp, vertical = 18.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                SurfaceOuterHalo(
                    control = control,
                    cornerRadius = 8.dp,
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .aspectRatio(picture.image.width.toFloat() / picture.image.height),
                ) {
                    Image(
                        bitmap = picture.image,
                        contentDescription = activeApp,
                        contentScale = ContentScale.FillBounds,
                        modifier = Modifier.fillMaxSize()
                            .pointerInput(picture, window.canClick, busy) {
                                detectTapGestures { point ->
                                    if (!window.hasControl) {
                                        showTapGuard = true
                                    } else if (window.canClick && !busy) {
                                        onClick(picture, point.x.toDouble() / size.width, point.y.toDouble() / size.height)
                                    }
                                }
                            },
                    )
                    LaunchedEffect(picture) {
                        withFrameNanos { }
                        onDisplayed(picture)
                    }
                }
                Spacer(Modifier.height(14.dp))

                // Current action + elapsed capsule
                Row(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(colors.card)
                        .border(0.5.dp, colors.line, CircleShape)
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    if (control == SurfaceControlState.AGENT) {
                        TurnDots(size = 12.dp, color = colors.paneAgent, animated = true)
                    } else {
                        YuyuIconView(icon = YuyuIcon.Hand, size = 13.dp, tint = colors.paneYou)
                    }
                    Text(
                        text = if (control == SurfaceControlState.YOU) YuyuStrings.t("Paused for you") else actionLabel,
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                    if (elapsedSec > 0L) {
                        val mins = elapsedSec / 60L
                        val secs = elapsedSec % 60L
                        val fmt = if (mins > 0L) "${mins}m ${secs.toString().padStart(2, '0')}s" else "${secs}s"
                        Text(text = "· $fmt", style = YuyuType.tag, color = colors.ink3)
                    }
                }

                Spacer(Modifier.height(10.dp))

                // Privacy note
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(horizontal = 12.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Eye, size = 14.dp, tint = colors.ink3)
                    Text(
                        text = YuyuStrings.tf(
                            "Only the window %@ uses shows here. Your other windows stay out of it.",
                            agentName,
                        ),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                }
            }
        }
        SurfaceTapGuardBubble(
            visible = showTapGuard,
            message = YuyuStrings.t("Take over to click and type in it yourself"),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 12.dp),
        )
    }

    if (picture != null && window.reason != null) {
        Text(
            text = "${window.message} (${window.reason})", style = YuyuType.facts, color = colors.ink2,
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 4.dp),
        )
    }
    if (window.hasControl && picture != null) {
        WindowInput(picture, window.canType && !busy, onType)
    }
    SurfaceOperatorCard(
        control = control,
        title = when {
            window.hasControl -> YuyuStrings.tf("You're using %@", activeApp)
            held -> YuyuStrings.t("Paused for you")
            else -> YuyuStrings.tf("%@ is using %@", agentName, activeApp)
        },
        subtitle = when {
            pausedWithoutControl -> YuyuStrings.tf(
                "%@ is waiting. Hand back to let the agent continue, or take over again.",
                agentName,
            )
            held -> YuyuStrings.t("Tap Hand back when you're done")
            window.pending -> YuyuStrings.t("Waiting for control…")
            picture == null -> YuyuStrings.t("Takeover requires a current window image")
            !window.canTakeOver && window.reason != null -> YuyuStrings.t("Viewing only")
            else -> YuyuStrings.t("Take over to click and type in it yourself")
        },
        stopLabel = YuyuStrings.t("Stop using"),
        busy = busy,
        canTakeOver = canTakeOver,
        showTakeOverWhilePaused = pausedWithoutControl,
        onStop = { onRelease(false) },
        onTakeOver = { picture?.let(onTakeOver) },
        onHandBack = { onRelease(true) },
    )
}

@Composable
private fun WindowNotice(window: WindowState, busy: Boolean, onRefresh: () -> Unit, modifier: Modifier) {
    val colors = Palette.colors
    YuyuCard(modifier = modifier.padding(18.dp).fillMaxWidth().verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (window.reason == null) {
                TurnDots(size = 14.dp, color = colors.paneAgent, animated = true)
            } else {
                YuyuIconView(YuyuIcon.Computer, size = 18.dp, tint = colors.ink2)
            }
            Text(
                if (window.failed) YuyuStrings.t("Window unavailable") else window.message,
                style = YuyuType.rowTitle, color = colors.ink,
            )
        }
        if (window.failed) {
            Spacer(Modifier.height(8.dp))
            Text(window.message, style = YuyuType.body, color = colors.ink2)
        }
        if (window.reason != "relay_restricted" && window.diagnosis != null) {
            Spacer(Modifier.height(8.dp))
            Text(window.diagnosis, style = YuyuType.facts, color = colors.ink3)
        }
        window.reason?.let {
            Spacer(Modifier.height(6.dp))
            Text(it, style = YuyuType.tag, color = colors.ink3)
        }
        if (window.reason == "relay_restricted" && window.diagnosis != null) {
            var expanded by remember(window.diagnosis) { mutableStateOf(false) }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded }
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(YuyuStrings.t("Stream diagnostics"), style = YuyuType.buttonSmall, color = colors.control)
                YuyuIconView(
                    icon = if (expanded) YuyuIcon.ChevronDown else YuyuIcon.ChevronRight,
                    size = 13.dp, tint = colors.control,
                )
            }
            if (expanded) Text(window.diagnosis, style = YuyuType.facts, color = colors.ink3)
        }
        if (window.failed && window.retryable && !busy) {
            Spacer(Modifier.height(12.dp))
            YuyuButton(
                text = YuyuStrings.t("Retry"), icon = YuyuIcon.Refresh, style = YuyuButtonStyle.Subtle,
                onClick = onRefresh, compact = true,
            )
        }
    }
}

@Composable
private fun WindowInput(picture: WindowPicture, enabled: Boolean, onType: (WindowPicture, String) -> Boolean) {
    val colors = Palette.colors
    // Never save a draft into instance state or reuse it for another window.
    var draft by remember(picture.frame.epoch) { mutableStateOf(TextFieldValue()) }
    val tooLarge = draft.text.toByteArray().size > 4096
    if (tooLarge) {
        Text(
            YuyuStrings.t("Send up to 4,096 bytes at a time."), style = YuyuType.facts, color = colors.danger,
            modifier = Modifier.padding(horizontal = 16.dp),
        )
    }
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicTextField(
            value = draft, onValueChange = { draft = it }, maxLines = 3,
            textStyle = YuyuType.body.copy(color = colors.ink), cursorBrush = SolidColor(colors.control),
            modifier = Modifier.weight(1f).background(colors.card, RoundedCornerShape(14.dp)).padding(12.dp),
            decorationBox = { field ->
                Box {
                    if (draft.text.isEmpty()) Text(YuyuStrings.t("Type in this window"), color = colors.ink3, style = YuyuType.body)
                    field()
                }
            },
        )
        YuyuButton(
            text = YuyuStrings.t("Send"), icon = YuyuIcon.Send, compact = true,
            enabled = enabled && draft.composition == null && draft.text.isNotEmpty() && !tooLarge,
            onClick = { if (draft.composition == null && onType(picture, draft.text)) draft = TextFieldValue() },
        )
    }
}
