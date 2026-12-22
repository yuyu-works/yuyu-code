package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.YuyuNodes
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.LocalYuyuColors
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.AllowLandscapeEffect
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopKeyAction
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import kotlinx.coroutines.CompletableDeferred
import java.util.Locale
import kotlin.math.roundToInt

private val HudGlassBg = Color(0xD614161B)
private val HudGlassBorder = Color(0x2BFFFFFF)
private val HudInk = Color(0xFFF5F7FA)
private val HudInkMuted = Color(0xB8E2E7F0)
private val SkyBannerBg = Color(0xEB0B263B)
private val SkyBannerBorder = Color(0x8038BDF8)
private val SkyBannerAccent = Color(0xFF38BDF8)
private val AmberBannerBg = Color(0xEB2F210B)
private val AmberBannerBorder = Color(0x80F59E0B)
private val AmberBannerAccent = Color(0xFFFBBF24)
private val BadgePillBg = Color(0x26FFFFFF)

/**
 * Full-screen native Remote Desktop viewer backed by binary Data Lane (`rd/control` + `rd/video`),
 * WebRTC ICE/DataChannel P2P NAT traversal, dedicated video relay fallback,
 * hardware `MediaCodec` H.264 decoding with JPEG fallback, local cursor overlay, and compact
 * real-time stream Diagnostics HUD.
 */
@Composable
fun RemoteDesktopScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val colors = Palette.colors
    val hostUi by host.state.collectAsState()
    val scope = rememberCoroutineScope()
    val haptics = rememberYuyuHaptics()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val configuration = LocalConfiguration.current

    val isTablet = configuration.smallestScreenWidthDp >= 600
    val isMacHost = remember(hostUi.platform, hostUi.hostDetails?.system) {
        val sys = (hostUi.hostDetails?.system ?: hostUi.platform).orEmpty().lowercase()
        sys.contains("mac") || sys.contains("darwin")
    }

    // Unlock landscape orientation on phones during active viewing and hide system bars immersively.
    AllowLandscapeEffect()
    ImmersiveSystemBarsEffect(context)

    var touchMode by remember(host.id) {
        mutableStateOf(if (isTablet) RemoteDesktopTouchMode.DIRECT else RemoteDesktopTouchMode.TRACKPAD)
    }
    var localTouchLocked by remember(host.id) { mutableStateOf(false) }
    var toolbarExpanded by remember(host.id) { mutableStateOf(true) }
    var showDisplayMenu by remember { mutableStateOf(false) }
    var showDiagnosticsHud by remember(host.id) { mutableStateOf(false) }

    var viewport by remember(host.id) { mutableStateOf(TrackpadViewportState()) }
    var isLocalDragging by remember(host.id) { mutableStateOf(false) }
    var stickyModifiers by remember(host.id) { mutableStateOf(StickyModifierState()) }

    val latestTouchMode = rememberUpdatedState(touchMode)
    val latestViewport = rememberUpdatedState(viewport)
    val latestIsLocalDragging = rememberUpdatedState(isLocalDragging)

    val confirmNode = rememberRelayConsent(host.id)
    val controller = remember(host.id) {
        RemoteDesktopSessionController(
            host = host,
            scope = scope,
            onRemoteCursorUpdate = { cursor ->
                if (!latestIsLocalDragging.value) {
                    viewport = latestViewport.value.withRemoteCursor(
                        x = cursor.x.toFloat(),
                        y = cursor.y.toFloat(),
                        edgeFollow = latestTouchMode.value == RemoteDesktopTouchMode.TRACKPAD,
                    )
                }
            },
            onToast = { message -> app.showToast(message) },
            confirmRdRelay = confirmNode,
        )
    }
    val session by controller.uiState.collectAsState()

    val canControl = session.viewerId != null &&
        session.phase is RemoteDesktopSessionUiState.Phase.Live &&
        session.mode == RemoteDesktopMode.CONTROL &&
        !localTouchLocked

    val latestCanControl = rememberUpdatedState(canControl)
    val latestStickyModifiers = rememberUpdatedState(stickyModifiers)
    val latestDesktopSize = rememberUpdatedState(session.videoWidth to session.videoHeight)

    LaunchedEffect(controller) {
        controller.start()
    }

    DisposableEffect(controller) {
        onDispose {
            controller.closeAndRelease()
        }
    }

    DisposableEffect(lifecycleOwner, controller) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> controller.setLifecyclePaused(true)
                Lifecycle.Event.ON_START -> controller.setLifecyclePaused(false)
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    fun closeSessionAndExit() {
        controller.closeAndRelease()
        onBack()
    }

    BackHandler { closeSessionAndExit() }

    fun handleSendKey(code: String, extraModifiers: List<RemoteDesktopModifier>) {
        val combined = LinkedHashSet<RemoteDesktopModifier>().apply {
            addAll(stickyModifiers.activeModifiers())
            addAll(extraModifiers)
        }.toList()
        controller.sendInput(
            RemoteDesktopInputEvent.Key(
                code = code,
                action = RemoteDesktopKeyAction.PRESS,
                modifiers = combined,
            ),
        )
        stickyModifiers = stickyModifiers.consumeOneShot()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        // 1. Full-screen video surface + gesture layer + local cursor overlay.
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .clipToBounds(),
        ) {
            val density = LocalDensity.current
            val containerW = with(density) { maxWidth.toPx() }
            val containerH = with(density) { maxHeight.toPx() }
            val videoRect = remember(containerW, containerH, session.videoWidth, session.videoHeight) {
                computeLetterboxRect(containerW, containerH, session.videoWidth, session.videoHeight)
            }
            val latestVideoRect = rememberUpdatedState(videoRect)

            val translateX = (0.5f - viewport.panX) * videoRect.width * viewport.zoom
            val translateY = (0.5f - viewport.panY) * videoRect.height * viewport.zoom

            val surfaceWidthDp = with(density) { videoRect.width.toDp() }
            val surfaceHeightDp = with(density) { videoRect.height.toDp() }

            Box(
                modifier = Modifier
                    .align(Alignment.Center)
                    .size(surfaceWidthDp, surfaceHeightDp)
                    .clipToBounds(),
            ) {
                if (session.activeCodec == RemoteDesktopCodec.H264 && session.fallbackBitmap == null) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            SurfaceView(ctx).apply {
                                holder.addCallback(
                                    object : SurfaceHolder.Callback {
                                        override fun surfaceCreated(holder: SurfaceHolder) {
                                            controller.attachSurface(holder.surface, width, height)
                                        }

                                        override fun surfaceChanged(
                                            holder: SurfaceHolder,
                                            format: Int,
                                            width: Int,
                                            height: Int,
                                        ) {
                                            controller.attachSurface(holder.surface, width, height)
                                        }

                                        override fun surfaceDestroyed(holder: SurfaceHolder) {
                                            controller.detachSurfaceBlocking()
                                        }
                                    },
                                )
                            }
                        },
                        update = { view ->
                            view.scaleX = viewport.zoom
                            view.scaleY = viewport.zoom
                            view.translationX = translateX
                            view.translationY = translateY
                        },
                    )
                }

                // Software JPEG fallback layer (when codec == jpeg or hardware decoder fell back).
                val bmp = session.fallbackBitmap
                if (bmp != null) {
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = hostUi.name,
                        contentScale = ContentScale.FillBounds,
                        modifier = Modifier
                            .fillMaxSize()
                            .graphicsLayer {
                                scaleX = viewport.zoom
                                scaleY = viewport.zoom
                                translationX = translateX
                                translationY = translateY
                            },
                    )
                }
            }

            // Full-canvas touch gesture capture surface.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(host.id) {
                        detectRemoteDesktopGestures(
                            coroutineScope = scope,
                            getTouchMode = { latestTouchMode.value },
                            getCanControl = { latestCanControl.value },
                            getViewport = { latestViewport.value },
                            setViewport = { viewport = it },
                            getVideoRect = { latestVideoRect.value },
                            getDesktopSize = { latestDesktopSize.value },
                            getActiveModifiers = { latestStickyModifiers.value.activeModifiers() },
                            onConsumeOneShotModifiers = {
                                stickyModifiers = stickyModifiers.consumeOneShot()
                            },
                            onSendInput = { controller.sendInput(it) },
                            onSetLocalDragging = { isLocalDragging = it },
                            onHapticTick = { haptics.segmentTick() },
                            onReadOnlyTouchAttempt = {
                                if (localTouchLocked) {
                                    app.showToast(YuyuStrings.t("Touch input is locked (read-only)"))
                                }
                            },
                        )
                    },
            )

            // Crisp local cursor overlay whenever in Trackpad mode OR host stripped cursor (`cursorIncluded == false`).
            if (session.shouldRenderLocalCursor(touchMode)) {
                RemoteDesktopCursorOverlay(
                    viewport = viewport,
                    videoRect = videoRect,
                    shape = session.cursorShape,
                    visible = session.cursorVisible,
                )
            }
        }

        // 2. Top compact HUD pills + expandable Diagnostics HUD + banners.
        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .topSafeInsetPadding()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // Back button pill.
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(HudGlassBg)
                        .border(0.75.dp, HudGlassBorder, CircleShape)
                        .clickable(onClick = ::closeSessionAndExit),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(
                        icon = YuyuIcon.Back,
                        size = 16.dp,
                        tint = HudInk,
                        contentDescription = YuyuStrings.t("Back"),
                    )
                }

                // Tappable host status + transport badge + live RTT/FPS pill (toggles Diagnostics HUD).
                val shortBadge = shortRouteBadge(session.routeKind)
                val metricsSummary = formatMetricsSummary(session)
                val statusDotColor = when (session.phase) {
                    is RemoteDesktopSessionUiState.Phase.Live -> colors.online
                    is RemoteDesktopSessionUiState.Phase.Connecting,
                    is RemoteDesktopSessionUiState.Phase.ConnectingP2p,
                    is RemoteDesktopSessionUiState.Phase.ReconnectingP2p,
                    is RemoteDesktopSessionUiState.Phase.Paused,
                    is RemoteDesktopSessionUiState.Phase.Restricted,
                    -> colors.warning
                    is RemoteDesktopSessionUiState.Phase.Closed,
                    is RemoteDesktopSessionUiState.Phase.Failed,
                    -> colors.dangerStrong
                }

                Row(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .clip(CircleShape)
                        .background(HudGlassBg)
                        .border(
                            0.75.dp,
                            if (showDiagnosticsHud) SkyBannerBorder else HudGlassBorder,
                            CircleShape,
                        )
                        .clickable {
                            haptics.segmentTick()
                            showDiagnosticsHud = !showDiagnosticsHud
                        }
                        .padding(horizontal = 11.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(statusDotColor),
                    )
                    Text(
                        text = hostUi.name,
                        style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = HudInk,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (shortBadge != null) {
                        Text(
                            text = shortBadge,
                            style = YuyuType.tag.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold),
                            color = SkyBannerAccent,
                            maxLines = 1,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(BadgePillBg)
                                .padding(horizontal = 5.dp, vertical = 1.dp),
                        )
                    }
                    if (metricsSummary != null) {
                        Text(
                            text = metricsSummary,
                            style = YuyuType.tag.copy(fontSize = 11.sp),
                            color = HudInkMuted,
                            maxLines = 1,
                        )
                    }
                    YuyuIconView(
                        icon = YuyuIcon.Activity,
                        size = 13.dp,
                        tint = if (showDiagnosticsHud) SkyBannerAccent else HudInkMuted,
                    )
                }

                Spacer(Modifier.weight(1f))

                // Multi-display switcher pill (shown when host has > 1 display).
                if (session.displays.size > 1) {
                    Box {
                        val activeNumber = (session.displays.indexOfFirst { it.index == session.activeDisplayIndex }
                            .takeIf { it >= 0 } ?: 0) + 1
                        Row(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(HudGlassBg)
                                .border(0.75.dp, HudGlassBorder, CircleShape)
                                .clickable { showDisplayMenu = true }
                                .padding(horizontal = 10.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Computer, size = 14.dp, tint = HudInk)
                            Text(
                                text = YuyuStrings.tf("Display %lld/%lld", activeNumber, session.displays.size),
                                style = YuyuType.buttonSmall,
                                color = HudInk,
                                maxLines = 1,
                            )
                        }
                        DropdownMenu(
                            expanded = showDisplayMenu,
                            onDismissRequest = { showDisplayMenu = false },
                            containerColor = Color(0xFF1A1D24),
                        ) {
                            session.displays.forEachIndexed { idx, display ->
                                val isSelected = display.index == session.activeDisplayIndex
                                val label = display.name.ifBlank {
                                    YuyuStrings.tf("Display %lld", idx + 1)
                                }
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text(
                                                text = label,
                                                style = YuyuType.rowTitle.copy(fontSize = 14.sp),
                                                color = if (isSelected) SkyBannerAccent else HudInk,
                                            )
                                            if (display.width > 0 && display.height > 0) {
                                                Text(
                                                    text = "${display.width} × ${display.height}",
                                                    style = YuyuType.facts,
                                                    color = HudInkMuted,
                                                )
                                            }
                                        }
                                    },
                                    trailingIcon = if (isSelected) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = SkyBannerAccent) }
                                    } else {
                                        null
                                    },
                                    onClick = {
                                        showDisplayMenu = false
                                        controller.selectDisplay(display.index)
                                        viewport = viewport.resetZoom()
                                    },
                                )
                            }
                        }
                    }
                }

                // Touch mode switcher chip (Trackpad / Direct).
                Row(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(HudGlassBg)
                        .border(0.75.dp, HudGlassBorder, CircleShape)
                        .clickable {
                            haptics.segmentTick()
                            touchMode = if (touchMode == RemoteDesktopTouchMode.TRACKPAD) {
                                RemoteDesktopTouchMode.DIRECT
                            } else {
                                RemoteDesktopTouchMode.TRACKPAD
                            }
                        }
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    YuyuIconView(
                        icon = if (touchMode == RemoteDesktopTouchMode.TRACKPAD) YuyuIcon.Cursor else YuyuIcon.Hand,
                        size = 14.dp,
                        tint = HudInk,
                    )
                    Text(
                        text = if (touchMode == RemoteDesktopTouchMode.TRACKPAD) {
                            YuyuStrings.t("Trackpad")
                        } else {
                            YuyuStrings.t("Direct (touch)")
                        },
                        style = YuyuType.buttonSmall,
                        color = HudInk,
                        maxLines = 1,
                    )
                }
            }

            if (session.phase is RemoteDesktopSessionUiState.Phase.Live &&
                session.routeKind == RemoteDesktopRouteKind.RD_RELAY
            ) {
                VideoRoutePill(session.rdNodeName)
            }

            // Expandable Compact Diagnostics HUD card.
            AnimatedVisibility(
                visible = showDiagnosticsHud,
                enter = expandVertically() + fadeIn(),
                exit = shrinkVertically() + fadeOut(),
            ) {
                val snapshot by app.regionSnapshot.collectAsState()
                DiagnosticsHudCard(
                    session = session,
                    controlRoute = RelayDisplay.formatHostDetailCurrentRoute(hostUi, snapshot, app.regions.main),
                    onToggleLocalCursor = { enabled ->
                        haptics.toggle(enabled)
                        controller.setLocalCursor(enabled)
                    },
                    onDismiss = { showDiagnosticsHud = false },
                )
            }

            // Computer Use active agent operator banner.
            val agentOp = session.agentOperator
            AnimatedVisibility(
                visible = session.isActiveSession && agentOp != null,
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                if (agentOp != null) {
                    val agentLabel = agentOp.agentName.ifBlank { "Agent" }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(AmberBannerBg)
                            .border(0.75.dp, AmberBannerBorder, RoundedCornerShape(14.dp))
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.Bot, size = 16.dp, tint = AmberBannerAccent)
                        Text(
                            text = YuyuStrings.tf(
                                "%@ is using Computer Use on this computer. Taking control will pause the agent.",
                                agentLabel,
                            ),
                            style = YuyuType.facts,
                            color = HudInk,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }

            // Sky-blue Read-Only & Single-Controller Takeover Banner.
            AnimatedVisibility(
                visible = session.isActiveSession && session.mode == RemoteDesktopMode.VIEW,
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                val controllerName = session.activeController?.deviceName?.takeIf { it.isNotBlank() }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(SkyBannerBg)
                        .border(0.75.dp, SkyBannerBorder, RoundedCornerShape(14.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Eye, size = 16.dp, tint = SkyBannerAccent)
                    Text(
                        text = if (controllerName != null) {
                            YuyuStrings.tf("Viewing read-only · %@ is controlling", controllerName)
                        } else {
                            YuyuStrings.t("Viewing read-only")
                        },
                        style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                        color = HudInk,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(9.dp))
                            .background(SkyBannerAccent)
                            .clickable(enabled = !session.takingOver) {
                                localTouchLocked = false
                                if (controllerName != null) controller.takeOver() else controller.requestControl()
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = if (controllerName != null) {
                                YuyuStrings.t("Take Over")
                            } else {
                                YuyuStrings.t("Control (remote desktop)")
                            },
                            style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = Color(0xFF061522),
                            maxLines = 1,
                        )
                    }
                }
            }

            // Amber notice banner (e.g., uipi_blocked, permission_lost, encoder_fallback).
            AnimatedVisibility(
                visible = !session.noticeMessage.isNullOrBlank() && session.isActiveSession,
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(AmberBannerBg)
                        .border(0.75.dp, AmberBannerBorder, RoundedCornerShape(14.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Alert, size = 16.dp, tint = AmberBannerAccent)
                    Text(
                        text = session.noticeMessage.orEmpty(),
                        style = YuyuType.facts,
                        color = HudInk,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Box(
                        modifier = Modifier
                            .size(26.dp)
                            .clip(CircleShape)
                            .clickable { controller.dismissNotice() },
                        contentAlignment = Alignment.Center,
                    ) {
                        YuyuIconView(icon = YuyuIcon.Close, size = 13.dp, tint = HudInkMuted)
                    }
                }
            }
        }

        // 3. Connecting / P2P / Paused / Restricted / Error / Closed overlays.
        when (val phase = session.phase) {
            is RemoteDesktopSessionUiState.Phase.Connecting -> {
                ConnectingOverlayCard(
                    text = YuyuStrings.tf("Connecting to %@…", hostUi.name),
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            is RemoteDesktopSessionUiState.Phase.ConnectingP2p -> {
                ConnectingOverlayCard(
                    text = YuyuStrings.tf("Establishing direct P2P connection to %@…", hostUi.name),
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            is RemoteDesktopSessionUiState.Phase.ReconnectingP2p -> {
                ConnectingOverlayCard(
                    text = YuyuStrings.t("Direct P2P connection dropped. Reconnecting P2P…"),
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            is RemoteDesktopSessionUiState.Phase.Live -> {
                if (!session.hasRenderedVideo) {
                    ConnectingOverlayCard(
                        text = YuyuStrings.t("Waiting for video stream…"),
                        modifier = Modifier.align(Alignment.Center),
                    )
                }
            }

            is RemoteDesktopSessionUiState.Phase.Paused -> {
                Column(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .clip(RoundedCornerShape(18.dp))
                        .background(HudGlassBg)
                        .border(0.75.dp, HudGlassBorder, RoundedCornerShape(18.dp))
                        .padding(horizontal = 24.dp, vertical = 20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Pause, size = 24.dp, tint = HudInk)
                    Text(
                        text = YuyuStrings.t("Stream paused"),
                        style = YuyuType.rowTitle,
                        color = HudInk,
                    )
                }
            }

            is RemoteDesktopSessionUiState.Phase.Restricted -> {
                val account by app.account.status.collectAsState()
                val settings by app.state.collectAsState()
                OfficialRelayRestrictedCard(
                    phase = phase,
                    localBlock = when {
                        account !is AccountStatus.SignedIn -> LocalRelayBlock.SIGNED_OUT
                        settings.officialNodesOnly -> LocalRelayBlock.OFFICIAL_ONLY
                        settings.localMode || !settings.relayEnabled -> LocalRelayBlock.DISABLED
                        else -> null
                    },
                    onClose = ::closeSessionAndExit,
                    onRetry = { controller.reconnect(bypassBackoff = true) },
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            is RemoteDesktopSessionUiState.Phase.Closed -> {
                SessionEndedCard(
                    isClosed = true,
                    headline = YuyuStrings.t("Remote desktop disconnected"),
                    detail = localizedClosedReason(phase.reason, hostUi.name),
                    onClose = ::closeSessionAndExit,
                    onReconnect = { controller.reconnect(bypassBackoff = true) },
                    modifier = Modifier.align(Alignment.Center),
                )
            }

            is RemoteDesktopSessionUiState.Phase.Failed -> {
                SessionEndedCard(
                    isClosed = false,
                    headline = YuyuStrings.t("Couldn't connect to remote desktop"),
                    detail = phase.message,
                    onClose = ::closeSessionAndExit,
                    onReconnect = { controller.reconnect(bypassBackoff = true) },
                    modifier = Modifier.align(Alignment.Center),
                )
            }
        }

        // 4. Collapsible Floating Dark Glass Toolbar.
        if (session.phase is RemoteDesktopSessionUiState.Phase.Live && session.viewerId != null) {
            RemoteDesktopFloatingToolbar(
                app = app,
                viewerId = session.viewerId,
                isSample = host.channel is FixtureChannel,
                expanded = toolbarExpanded,
                onExpandedChange = { toolbarExpanded = it },
                isMacHost = isMacHost,
                canControl = canControl,
                touchLocked = localTouchLocked,
                onToggleTouchLock = {
                    val nextLocked = !localTouchLocked
                    haptics.toggle(nextLocked)
                    localTouchLocked = nextLocked
                },
                quality = session.quality,
                onSelectQuality = { nextQuality -> controller.setQuality(nextQuality) },
                zoom = viewport.zoom,
                onResetZoom = { viewport = viewport.resetZoom() },
                stickyModifiers = stickyModifiers,
                onStickyModifiersChange = { stickyModifiers = it },
                onSendKey = ::handleSendKey,
                onSendText = { text -> controller.sendInput(RemoteDesktopInputEvent.Text(text)) },
                onDisconnect = ::closeSessionAndExit,
                modifier = Modifier.align(Alignment.BottomCenter),
            )
        }
    }
}

@Composable
internal fun rememberRelayConsent(key: Any): suspend (String) -> Boolean {
    val context = LocalContext.current.applicationContext
    var relayPrompt by remember(key) { mutableStateOf<RelayPrompt?>(null) }
    relayPrompt?.let { prompt ->
        RelayConsentDialog(prompt.name) { prompt.answer.complete(it) }
    }
    return remember(key, context) {
        val confirm: suspend (String) -> Boolean = { name ->
            val prefs = context.getSharedPreferences("remote-desktop", Context.MODE_PRIVATE)
            if (prefs.getBoolean("sponsored-video-notice-v1", false)) {
                true
            } else {
                val request = RelayPrompt(name)
                relayPrompt = request
                try {
                    val accepted = request.answer.await()
                    if (accepted) prefs.edit().putBoolean("sponsored-video-notice-v1", true).apply()
                    accepted
                } finally {
                    if (relayPrompt === request) relayPrompt = null
                }
            }
        }
        confirm
    }
}

private class RelayPrompt(val name: String) {
    val answer = CompletableDeferred<Boolean>()
}

@Composable
private fun RelayConsentDialog(name: String, onAnswer: (Boolean) -> Unit) {
    YuyuProtectedSurface {
        val colors = Palette.colors
        AlertDialog(
            onDismissRequest = { onAnswer(false) },
            title = { Text(YuyuStrings.tf("Relay video via %@?", name), style = YuyuType.navTitle) },
            text = {
                Text(
                    text = YuyuStrings.t(
                        "If direct and P2P connections fail, two signed-in devices can send end-to-end encrypted video through a sponsored node marked for Remote Desktop. The node sees connection addresses, timing and traffic volume. It cannot see the video. Turn on “Official nodes only” to disable this.",
                    ),
                    style = YuyuType.body,
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                )
            },
            confirmButton = {
                TextButton(onClick = { onAnswer(true) }) {
                    Text(YuyuStrings.t("Continue"), color = colors.control)
                }
            },
            dismissButton = {
                TextButton(onClick = { onAnswer(false) }) {
                    Text(YuyuStrings.t("Not now"), color = colors.ink2)
                }
            },
        )
    }
}

@Composable
private fun VideoRoutePill(name: String?) {
    Text(
        text = YuyuStrings.tf("Video via %@", name ?: YuyuNodes.sponsoredNode()),
        style = YuyuType.buttonSmall,
        color = SkyBannerAccent,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .background(HudGlassBg)
            .border(0.75.dp, SkyBannerBorder, RoundedCornerShape(12.dp))
            .padding(horizontal = 11.dp, vertical = 6.dp),
    )
}

@Composable
private fun ConnectingOverlayCard(
    text: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .widthIn(max = 310.dp)
            .padding(horizontal = 24.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(HudGlassBg)
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(18.dp))
            .padding(horizontal = 24.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        DotMatrix(size = 24.dp, color = SkyBannerAccent, animated = true)
        Text(
            text = text,
            style = YuyuType.rowTitle,
            color = HudInk,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun OfficialRelayRestrictedCard(
    phase: RemoteDesktopSessionUiState.Phase.Restricted,
    localBlock: LocalRelayBlock?,
    onClose: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .widthIn(max = 360.dp)
            .padding(horizontal = 20.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(HudGlassBg)
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(20.dp))
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = YuyuIcon.Shield,
            size = 28.dp,
            tint = AmberBannerAccent,
        )
        Text(
            text = relayRestrictionHeadline(phase),
            style = YuyuType.navTitle,
            color = HudInk,
            textAlign = TextAlign.Center,
        )
        Text(
            text = routeDiagnosisText(phase, localBlock),
            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
            color = AmberBannerAccent,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(AmberBannerAccent.copy(alpha = 0.14f))
                .padding(horizontal = 10.dp, vertical = 8.dp),
        )
        val guidance = relayRestrictionGuidance(phase)
        if (guidance != null) {
            Text(
                text = guidance,
                style = YuyuType.facts,
                color = HudInkMuted,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 2.dp),
            )
        } else {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 2.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Text(
                    text = YuyuStrings.t("How to connect:"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = HudInk,
                )
                GuidanceBullet(YuyuStrings.t("Connect on the same LAN or over a VPN for direct access."))
                if (YuyuBrand.PRO_RELAY) {
                    GuidanceBullet(YuyuStrings.t("Enable Official Relay (Pro) on this computer for cross-network Remote Desktop fallback."))
                }
                GuidanceBullet(YuyuStrings.t("Deploy a self-hosted kettu-relay for cross-network Remote Desktop streaming."))
            }
        }
        Spacer(Modifier.height(4.dp))
        // The card has a dark background even when the app is in light mode.
        CompositionLocalProvider(LocalYuyuColors provides DarkYuyuColors) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                YuyuButton(
                    text = YuyuStrings.t("Close"),
                    style = YuyuButtonStyle.Subtle,
                    compact = true,
                    onClick = onClose,
                )
                YuyuButton(
                    text = YuyuStrings.t("Retry"),
                    icon = YuyuIcon.Refresh,
                    compact = true,
                    onClick = onRetry,
                )
            }
        }
    }
}

@Composable
private fun GuidanceBullet(text: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = "•",
            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
            color = HudInkMuted,
        )
        Text(
            text = text,
            style = YuyuType.facts,
            color = HudInkMuted,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun SessionEndedCard(
    isClosed: Boolean,
    headline: String,
    detail: String,
    onClose: () -> Unit,
    onReconnect: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .widthIn(max = 360.dp)
            .padding(horizontal = 24.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(HudGlassBg)
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(20.dp))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = if (isClosed) YuyuIcon.Power else YuyuIcon.AlertCircle,
            size = 28.dp,
            tint = if (isClosed) AmberBannerAccent else colors.dangerStrong,
        )
        Text(
            text = headline,
            style = YuyuType.navTitle,
            color = HudInk,
            textAlign = TextAlign.Center,
        )
        if (detail.isNotBlank()) {
            Text(
                text = detail,
                style = YuyuType.facts,
                color = HudInkMuted,
                textAlign = TextAlign.Center,
            )
        }
        Spacer(Modifier.height(4.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            YuyuButton(
                text = YuyuStrings.t("Close"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                onClick = onClose,
            )
            YuyuButton(
                text = YuyuStrings.t("Reconnect"),
                icon = YuyuIcon.Refresh,
                compact = true,
                onClick = onReconnect,
            )
        }
    }
}

@Composable
private fun DiagnosticsHudCard(
    session: RemoteDesktopSessionUiState,
    controlRoute: String,
    onToggleLocalCursor: (Boolean) -> Unit,
    onDismiss: () -> Unit,
) {
    Column(
        modifier = Modifier
            .widthIn(max = 380.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(HudGlassBg)
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(16.dp))
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Activity, size = 14.dp, tint = SkyBannerAccent)
                Text(
                    text = YuyuStrings.t("Stream diagnostics"),
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = HudInk,
                )
            }
            Box(
                modifier = Modifier
                    .size(24.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 13.dp, tint = HudInkMuted)
            }
        }

        if (session.routeKind == RemoteDesktopRouteKind.RD_RELAY) {
            Text(
                text = YuyuStrings.tf("Session connection · %@", controlRoute),
                style = YuyuType.facts,
                color = HudInkMuted,
            )
        }

        // Two-column compact metrics grid.
        DiagnosticsRow(
            leftLabel = YuyuStrings.t("Transport"),
            leftValue = routeDisplayName(session.routeKind),
            rightLabel = YuyuStrings.t("E2E RTT"),
            rightValue = formatMs(session.displayRttMs),
        )
        DiagnosticsRow(
            leftLabel = YuyuStrings.t("Encode"),
            leftValue = formatEncodeCell(session),
            rightLabel = YuyuStrings.t("Decode"),
            rightValue = formatMs(session.displayDecodeMs),
        )
        DiagnosticsRow(
            leftLabel = YuyuStrings.t("Frame rate"),
            leftValue = formatFps(session.displayFps),
            rightLabel = YuyuStrings.t("Bitrate"),
            rightValue = formatBitrate(session.displayBitrateBps),
        )
        DiagnosticsRow(
            leftLabel = YuyuStrings.t("Est. bandwidth"),
            leftValue = formatBitrate(session.displayEstimatedBandwidthBps),
            rightLabel = YuyuStrings.t("Resolution"),
            rightValue = formatResolution(session),
        )
        DiagnosticsRow(
            leftLabel = YuyuStrings.t("IDR / min"),
            leftValue = "${session.displayIdrPerMin}",
            rightLabel = YuyuStrings.t("Dropped frames"),
            rightValue = "${session.displayDroppedFrames}",
        )

        if (session.isBinaryDataLane) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = YuyuStrings.t("Local cursor"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = HudInk,
                )
                Switch(
                    checked = session.localCursorPreferred,
                    onCheckedChange = onToggleLocalCursor,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = Color.White,
                        checkedTrackColor = SkyBannerAccent,
                        uncheckedThumbColor = HudInkMuted,
                        uncheckedTrackColor = Color(0x33FFFFFF),
                    ),
                )
            }
        }
    }
}

@Composable
private fun DiagnosticsRow(
    leftLabel: String,
    leftValue: String,
    rightLabel: String,
    rightValue: String,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        DiagnosticsCell(label = leftLabel, value = leftValue, modifier = Modifier.weight(1f))
        DiagnosticsCell(label = rightLabel, value = rightValue, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun DiagnosticsCell(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(
            text = label,
            style = YuyuType.tag.copy(fontSize = 10.sp),
            color = HudInkMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            text = value,
            style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
            color = HudInk,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ImmersiveSystemBarsEffect(context: Context) {
    val activity = remember(context) { context.findActivity() }
    DisposableEffect(activity) {
        val window = activity?.window
        if (window != null) {
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        }
        onDispose {
            if (window != null) {
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

private fun formatMetricsSummary(session: RemoteDesktopSessionUiState): String? {
    val parts = ArrayList<String>(3)
    val rtt = session.displayRttMs
    val decode = session.displayDecodeMs
    if (rtt != null) {
        parts.add("${maxOf(1, rtt.roundToInt())} ms")
    } else if (decode != null) {
        parts.add("${maxOf(1, decode.roundToInt())} ms")
    }
    val fps = session.displayFps
    if (fps != null && fps > 0.0) {
        parts.add("${fps.roundToInt()} fps")
    } else if (
        session.phase is RemoteDesktopSessionUiState.Phase.Connecting ||
        session.phase is RemoteDesktopSessionUiState.Phase.ConnectingP2p ||
        session.phase is RemoteDesktopSessionUiState.Phase.ReconnectingP2p
    ) {
        parts.add(YuyuStrings.t("Connecting…"))
    }
    if (session.usingJpegFallback) {
        parts.add("JPEG")
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

private fun shortRouteBadge(route: RemoteDesktopRouteKind?): String? = when (route) {
    RemoteDesktopRouteKind.LAN_DIRECT -> YuyuStrings.t("LAN")
    RemoteDesktopRouteKind.DIRECT -> YuyuStrings.t("Direct")
    RemoteDesktopRouteKind.P2P -> "P2P"
    RemoteDesktopRouteKind.OWN_RELAY -> YuyuStrings.t("Own Relay")
    RemoteDesktopRouteKind.OFFICIAL_RELAY -> YuyuStrings.t("Official")
    RemoteDesktopRouteKind.SSH -> "SSH"
    RemoteDesktopRouteKind.LOCAL -> YuyuStrings.t("Local")
    RemoteDesktopRouteKind.RELAY -> YuyuStrings.t("Relay")
    RemoteDesktopRouteKind.RD_RELAY -> null // The separate video pill includes the verified name.
    null -> null
}

private fun routeDisplayName(route: RemoteDesktopRouteKind?): String = when (route) {
    RemoteDesktopRouteKind.LAN_DIRECT -> YuyuStrings.t("LAN Direct")
    RemoteDesktopRouteKind.DIRECT -> YuyuStrings.t("Direct")
    RemoteDesktopRouteKind.P2P -> YuyuStrings.t("P2P Direct")
    RemoteDesktopRouteKind.OWN_RELAY -> YuyuStrings.t("Self-Hosted Relay")
    RemoteDesktopRouteKind.OFFICIAL_RELAY -> YuyuStrings.t("Official Relay")
    RemoteDesktopRouteKind.SSH -> "SSH"
    RemoteDesktopRouteKind.LOCAL -> YuyuStrings.t("Local")
    RemoteDesktopRouteKind.RELAY -> YuyuStrings.t("Relay")
    RemoteDesktopRouteKind.RD_RELAY -> YuyuNodes.sponsoredNode()
    null -> "—"
}

private fun formatMs(value: Double?): String {
    if (value == null || !value.isFinite() || value < 0.0) return "—"
    return "${maxOf(0, value.roundToInt())} ms"
}

private fun formatFps(value: Double?): String {
    if (value == null || !value.isFinite() || value <= 0.0) return "—"
    return "${value.roundToInt()} fps"
}

private fun formatBitrate(bps: Double?): String {
    if (bps == null || !bps.isFinite() || bps <= 0.0) return "—"
    return if (bps >= 1_000_000.0) {
        String.format(Locale.US, "%.1f Mbps", bps / 1_000_000.0)
    } else {
        String.format(Locale.US, "%.0f Kbps", bps / 1_000.0)
    }
}

private fun formatEncodeCell(session: RemoteDesktopSessionUiState): String {
    val hwLabel = if (session.displayHardwareEncoded) YuyuStrings.t("HW") else YuyuStrings.t("SW")
    val ms = session.displayEncodeMs
    return if (ms != null) "$hwLabel · ${maxOf(0, ms.roundToInt())} ms" else hwLabel
}

private fun formatResolution(session: RemoteDesktopSessionUiState): String {
    val stats = session.sessionStats
    if (stats != null && stats.width > 0 && stats.height > 0) {
        return "${stats.width}×${stats.height}"
    }
    if (session.videoWidth > 0 && session.videoHeight > 0) {
        return "${session.videoWidth}×${session.videoHeight}"
    }
    return "—"
}

internal enum class LocalRelayBlock { SIGNED_OUT, OFFICIAL_ONLY, DISABLED }

internal fun relayRestrictionHeadline(phase: RemoteDesktopSessionUiState.Phase.Restricted): String {
    val attempts = phase.attempts
    return when (attempts?.relay) {
        DataLaneAttempts.Relay.APPROVAL_TIMEOUT -> YuyuStrings.t("Relay node approval timed out")
        DataLaneAttempts.Relay.BUSY -> YuyuStrings.tf(
            "Video bandwidth on %@ is full. Try again later.",
            attempts.nodeName ?: YuyuNodes.sponsoredNode(),
        )
        DataLaneAttempts.Relay.ACCOUNT_LIMIT -> when (val limit = attempts.maxStreams?.takeIf { it > 0 }) {
            null -> YuyuStrings.t("This account has reached its Remote Desktop limit. Close one stream and try again.")
            1 -> YuyuStrings.t("This account is already viewing one remote desktop. Close it and try again.")
            else -> YuyuStrings.tf("This account is already viewing %lld remote desktops. Close one and try again.", limit)
        }
        else -> if (phase.hostDisabled) {
            YuyuStrings.t("Turn on Remote Desktop in Settings › Remote access on the computer.")
        } else {
            YuyuStrings.t("Couldn't connect to remote desktop")
        }
    }
}

internal fun relayRestrictionGuidance(phase: RemoteDesktopSessionUiState.Phase.Restricted): String? =
    when (phase.attempts?.relay) {
        DataLaneAttempts.Relay.APPROVAL_TIMEOUT ->
            YuyuStrings.t("Tap Retry to reconnect. If a relay node is needed, you’ll be asked again.")
        else -> null
    }

internal fun routeDiagnosisText(
    phase: RemoteDesktopSessionUiState.Phase.Restricted,
    localBlock: LocalRelayBlock? = null,
    includeRelay: Boolean = true,
): String {
    val attempts = phase.attempts
    val reason = phase.p2pReason
    if (attempts == null) {
        // The data lane can open even when the host rejects rd/control or rd/video.
        if (phase.openedRoute != null && reason == null) {
            return YuyuStrings.tf(
                "The %@ data connection opened, but the host blocked Remote Desktop. Other route results are unavailable.",
                routeDisplayName(phase.openedRoute),
            )
        }
        return p2pDiagnosisText(reason)
    }
    val direct = when (attempts.direct) {
        DataLaneAttempts.Direct.NO_ADDRESS -> YuyuStrings.t("Direct skipped. The host provided no addresses.")
        DataLaneAttempts.Direct.FILTERED -> YuyuStrings.t("Direct skipped. Only LAN addresses were available on cellular.")
        DataLaneAttempts.Direct.TIMED_OUT -> YuyuStrings.t("The direct connection timed out.")
        DataLaneAttempts.Direct.UNREACHABLE -> YuyuStrings.t("Direct failed. No host address was reachable.")
        DataLaneAttempts.Direct.HANDSHAKE_FAILED -> YuyuStrings.t("Direct connected, but the secure handshake failed.")
    }
    val peer = when (attempts.p2p) {
        DataLaneAttempts.P2p.NO_CONTROL -> YuyuStrings.t("P2P skipped. The control connection was offline.")
        DataLaneAttempts.P2p.UNSUPPORTED -> YuyuStrings.t("P2P skipped. One device does not support it.")
        DataLaneAttempts.P2p.HANDSHAKE_FAILED -> YuyuStrings.t("P2P opened, but the secure handshake failed.")
        DataLaneAttempts.P2p.NEGOTIATION_FAILED -> p2pDiagnosisText(reason ?: P2pFailureReason.ICE_FAILED)
    }
    if (!includeRelay) return "$direct\n$peer"
    val node = attempts.nodeName ?: YuyuNodes.sponsoredNode()
    val relay = when (attempts.relay) {
        DataLaneAttempts.Relay.NO_ROUTE -> when (localBlock) {
            LocalRelayBlock.SIGNED_OUT ->
                YuyuStrings.t("Relay skipped. Sign in to Yuyu Code on this device. Free accounts are supported.")
            LocalRelayBlock.OFFICIAL_ONLY -> YuyuStrings.t("Relay skipped. “Official nodes only” is on.")
            LocalRelayBlock.DISABLED -> YuyuStrings.t("Relay skipped. Cloud relays are off on this device.")
            null -> YuyuStrings.t("Relay skipped. No supported relay was available.")
        }
        DataLaneAttempts.Relay.FAILED -> YuyuStrings.t("Could not connect through a supported relay.")
        DataLaneAttempts.Relay.DECLINED -> YuyuStrings.t("Relay skipped. You chose not to use a sponsored node.")
        DataLaneAttempts.Relay.APPROVAL_TIMEOUT ->
            YuyuStrings.t("Relay node approval timed out (not approved within 2 minutes).")
        DataLaneAttempts.Relay.BUSY, DataLaneAttempts.Relay.ACCOUNT_LIMIT ->
            YuyuStrings.tf("Tried to relay video via %@.", node)
        DataLaneAttempts.Relay.HOST_SIGNED_OUT ->
            YuyuStrings.t("Relay skipped. Sign in to the same Yuyu Code account on the computer. Free accounts are supported.")
        DataLaneAttempts.Relay.HOST_DISABLED ->
            YuyuStrings.t("Relay skipped. Check the relay settings on the computer.")
        DataLaneAttempts.Relay.FORBIDDEN ->
            YuyuStrings.t("Relay access denied. Check that both devices use the same Yuyu Code account.")
        DataLaneAttempts.Relay.UNSUPPORTED ->
            YuyuStrings.t("Relay skipped. Update Yuyu Code on the computer to relay video.")
        DataLaneAttempts.Relay.NODE_FAILED -> YuyuStrings.tf("Could not connect to %@ for video.", node)
    }
    return listOf(direct, peer, relay).joinToString("\n")
}

private fun p2pDiagnosisText(reason: P2pFailureReason?): String = when (reason) {
    P2pFailureReason.SYMMETRIC_NAT -> YuyuStrings.t(
        "Symmetric NAT detected on this network (external port mappings vary across STUN servers), preventing direct P2P hole-punching.",
    )
    P2pFailureReason.UDP_BLOCKED -> YuyuStrings.t(
        "P2P received no STUN responses. This network may block UDP.",
    )
    P2pFailureReason.NO_STUN -> YuyuServiceText.p2pAcrossNetworks(YuyuStrings.isChinese())
    P2pFailureReason.TIMEOUT -> YuyuStrings.t(
        "Direct P2P connection timed out before both sides could reach each other.",
    )
    P2pFailureReason.ICE_FAILED -> YuyuStrings.t(
        "Could not establish a direct P2P path between this device and the host.",
    )
    P2pFailureReason.RATE_LIMITED -> YuyuStrings.t(
        "Too many P2P attempts in a short period. Wait a moment and try again.",
    )
    P2pFailureReason.UNSUPPORTED -> YuyuStrings.t(
        "Direct P2P is unavailable on this host or client. Update Kettu on both sides or use another direct path.",
    )
    P2pFailureReason.CLOSED -> YuyuStrings.t("P2P closed before the connection was ready.")
    null -> YuyuStrings.t("The host blocked this route without reporting direct, P2P or relay attempts.")
}

/** Structured remote desktop failure reasons resolved dynamically on language changes. */
internal sealed interface RemoteDesktopFailure {
    data object StartFailed : RemoteDesktopFailure
    data object FirstFrameTimeout : RemoteDesktopFailure
    data class HostDisabled(val hostName: String) : RemoteDesktopFailure
    data class Raw(val message: String) : RemoteDesktopFailure

    fun localizedMessage(): String = when (this) {
        StartFailed -> YuyuStrings.t("Couldn't start remote desktop")
        FirstFrameTimeout -> YuyuStrings.t("No new picture arrived. Try again.")
        is HostDisabled -> YuyuStrings.tf(
            "Turn on Remote Desktop in Settings › Remote access on %@. Remote devices cannot enable it.",
            hostName,
        )
        is Raw -> message.ifBlank { YuyuStrings.t("Couldn't start remote desktop") }
    }
}

internal fun localizedNoticeMessage(code: String, rawMessage: String): String = when (code) {
    "uipi_blocked" -> YuyuStrings.t(
        "Windows blocked input to an elevated administrator window. Interact with it on the computer directly.",
    )
    "permission_lost" -> YuyuStrings.t(
        "Screen Recording or Accessibility permission was revoked on the computer.",
    )
    "encoder_fallback" -> YuyuStrings.t(
        "Hardware video encoder is unavailable; switched to compatibility encoding.",
    )
    "display_asleep" -> localizedWithChineseFallback(
        "Host display is asleep and could not be woken.",
        "电脑显示器处于休眠状态，无法唤醒。",
    )
    "no_active_display" -> localizedWithChineseFallback(
        "No active display is available on the host computer.",
        "电脑上没有可用的活动显示器。",
    )
    else -> rawMessage.ifBlank { code }
}

private fun localizedWithChineseFallback(key: String, zhFallback: String): String {
    val translated = YuyuStrings.t(key)
    return if (YuyuStrings.isChinese() && translated == key) zhFallback else translated
}

private fun localizedClosedReason(reason: String, hostName: String): String = when (reason) {
    "kicked_by_owner" -> YuyuStrings.tf("Disconnected from the computer on %@.", hostName)
    "disabled" -> YuyuStrings.tf("Remote Desktop was turned off on %@.", hostName)
    "plugin_stopped" -> YuyuStrings.tf("The Remote Desktop service stopped on %@.", hostName)
    else -> YuyuStrings.tf("Connection to %@ ended.", hostName)
}
