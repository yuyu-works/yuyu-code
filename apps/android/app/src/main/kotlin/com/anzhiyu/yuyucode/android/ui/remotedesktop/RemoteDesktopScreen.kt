package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.YuyuServiceText
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.util.Log
import com.anzhiyu.yuyucode.kit.remote.RdDesktopTrace
import com.anzhiyu.yuyucode.kit.remote.RelayPreference
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SplineBasedFloatDecayAnimationSpec
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale

import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.edit
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.system.DesktopMediaPeer
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.android.app.YuyuNodes
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.HostUpdateTracker
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.DarkYuyuColors
import com.anzhiyu.yuyucode.android.theme.LocalYuyuColors
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuProtectedSurface
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberScreenRotation
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.voice.VoiceInput
import com.anzhiyu.yuyucode.android.voice.LocalDesktopPlayback
import com.anzhiyu.yuyucode.android.voice.VoicePreview
import com.anzhiyu.yuyucode.android.voice.VoiceRecordingBar
import com.anzhiyu.yuyucode.android.voice.rememberVoiceInput
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlin.math.max
import kotlin.math.roundToInt

internal val HudGlassBg = Color(0xD614161B)

/** Darker than [HudGlassBg], for text over whatever the computer shows. */
private val CardBackground = Color(0xF514161B)
internal val HudGlassBorder = Color(0x2BFFFFFF)
internal val HudInk = Color(0xFFF5F7FA)
internal val HudInkMuted = Color(0xB8E2E7F0)
private val SkyBannerBorder = Color(0x8038BDF8)
private val AmberBannerBg = Color(0xEB2F210B)
private val AmberBannerBorder = Color(0x80F59E0B)
private val AmberBannerAccent = Color(0xFFFBBF24)

/** How long a line at the top of the screen says what has changed about the session. */
private const val HINT_MS = 4_000L
private const val CHROME_ANIMATION_MS = 200

/** How long the computer may still say where the pointer was before the finger went up. */
private const val CURSOR_ECHO_MS = 400L

/**
 * Full-screen native Remote Desktop viewer backed by binary Data Lane (`rd/control` + `rd/video`),
 * WebRTC ICE/DataChannel P2P NAT traversal, dedicated video relay fallback,
 * hardware `MediaCodec` H.264 decoding with JPEG fallback and a local cursor overlay.
 *
 * Four buttons and the mouse keys stay on screen, placed by [remoteDesktopLayout]. Everything else
 * is in the Controls panel.
 */
@Composable
fun RemoteDesktopScreen(
    app: AppModel,
    host: HostModel,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val hostUi by host.state.collectAsState()
    val scope = rememberCoroutineScope()
    val haptics = rememberYuyuHaptics()
    val context = LocalContext.current
    val view = LocalView.current
    val configuration = LocalConfiguration.current

    val isTablet = configuration.smallestScreenWidthDp >= 600
    val isMacHost = remember(hostUi.platform, hostUi.hostDetails?.system) {
        val sys = (hostUi.hostDetails?.system ?: hostUi.platform).orEmpty().lowercase()
        sys.contains("mac") || sys.contains("darwin")
    }

    // Phones may turn while a computer is open, and the system bars hide.
    val rotate = rememberScreenRotation()
    ImmersiveSystemBarsEffect(context)

    val prefs = remember(context, isTablet) { RemoteDesktopPrefs(context, isTablet) }
    var touchMode by remember(host.id) { mutableStateOf(prefs.touchMode) }
    var pointerSpeed by remember(host.id) { mutableFloatStateOf(prefs.pointerSpeed) }
    var mouseKeysShown by remember(host.id, touchMode) { mutableStateOf(prefs.mouseKeysShown(touchMode)) }
    var showsLatency by remember(host.id) { mutableStateOf(prefs.showsLatency) }
    var panelOpen by remember(host.id) { mutableStateOf(false) }
    var keyboardOpen by remember(host.id) { mutableStateOf(false) }

    val account by app.account.status.collectAsState()
    val owner = DesktopOwner(account.accountOrNull?.profile?.id, host.desktopPairing, host.id)
    val place = remember(host.id) {
        RemoteDesktopReturn(owner, currentAccount = { app.account.status.value.accountOrNull?.profile?.id })
    }
    var viewport by place.viewport
    var mouseOnPicture by remember(host.id) { mutableStateOf(false) }
    var isLocalDragging by remember(host.id) { mutableStateOf(false) }
    var lastTouchEndMs by remember(host.id) { mutableLongStateOf(0L) }
    var stickyModifiers by remember(host.id) { mutableStateOf(StickyModifierState()) }

    var soundSelected by remember(host.id) { mutableStateOf<Boolean?>(null) }
    val sound = rememberDesktopSound(host.id, prefs, { app.showToast(it) }) { soundSelected = it }
    val confirmNode = rememberRelayConsent(host.id)
    val controller = remember(place) {
        val server = app.state.value.activeInstance.key
        RemoteDesktopSessionController(
            host = host,
            scope = scope,
            place = place,
            qualityChoice = if (host.channel is FixtureChannel) null else prefs.qualityChoice(server, owner) {
                app.state.value.activeInstance.key == server &&
                    app.account.status.value.accountOrNull?.profile?.id == owner.account &&
                    app.hostById(host.id) === host && !host.isDeviceForgotten &&
                    !host.currentKnownHost.belongsToOtherAccount(owner.account)
            },
            pausedByLifecycle = true,
            onRemoteCursorUpdate = { cursor ->
                // What the computer says while a finger moves the pointer, and just after, is where it was.
                val echo = SystemClock.uptimeMillis() - lastTouchEndMs < CURSOR_ECHO_MS
                if (!mouseOnPicture && !isLocalDragging && !echo) {
                    place.cursor(cursor, touchMode == RemoteDesktopTouchMode.TRACKPAD)
                }
            },
            onToast = { message -> app.showToast(message) },
            confirmRdRelay = confirmNode,
            sound = sound,
            muteChoice = DesktopMuteChoice({ prefs.muteRemote(host.id) }, { prefs.setMuteRemote(host.id, it) }),
            media = DesktopMediaPeer.factory(app),
            mediaCostChanges = app.desktopCostChanges,
            metered = {
                runCatching {
                    context.getSystemService(ConnectivityManager::class.java)?.let {
                        desktopVideoLimited(it.isActiveNetworkMetered, it.restrictBackgroundStatus)
                    } ?: true
                }.getOrDefault(true)
            },
            newTrace = { automatic ->
                RdDesktopTrace(automatic, desktopNetwork(context), SystemClock::elapsedRealtime) { line ->
                    Log.i("RemoteDesktop", line)
                }
            },
            phoneClipboard = AndroidPhoneClipboard(context.applicationContext, view::hasWindowFocus),
        )
    }
    if (owner != place.owner) SideEffect {
        panelOpen = false
        controller.checkOwner(owner)
    }
    WatchDesktopSound(sound, app.lock, controller)
    SideEffect { controller.clipboardAccess.macHost = isMacHost }
    controller.clipboardAccess.WatchFocus(view)
    val session by controller.uiState.collectAsState()
    val zoomed by remember(place) { derivedStateOf { viewport.zoom > ZOOMED } }

    val localTouchLocked = controller.clipboardAccess.viewOnly
    val canControl = session.canControl && !localTouchLocked
    val settings by app.state.collectAsState()
    val serverKey = settings.activeInstance.key
    val accountId = account.accountOrNull?.profile?.id
    val accountOwner = app.account.profileIdentities.collectAsState().value
    val signingIn = account is AccountStatus.SigningIn
    val connection = host.remote?.computerLiveConnection?.collectAsState()?.value
    val paired = host.remote == null || host in settings.hosts
    val shortcuts = remember(
        host, prefs, serverKey, isMacHost, accountOwner, accountId, signingIn, paired,
        host.voiceConnection, connection, session.viewerId, canControl, session.allowsShortcuts,
    ) {
        DesktopShortcutList(host, prefs, serverKey, isMacHost, account, scope) {
            val status = app.account.status.value
            app.account.profileIdentities.value === accountOwner && status.accountOrNull?.profile?.id == accountId &&
                (status is AccountStatus.SigningIn) == signingIn && app.state.value.activeInstance.key == serverKey &&
                (host.remote == null || (paired && app.hostById(host.id) === host && connection != null &&
                    host.remote.computerLiveConnection.value == connection))
        }
    }
    val editingShortcuts = shortcuts.editing
    val otherController = session.activeController?.deviceName?.takeIf { it.isNotBlank() }

    val latestCanControl = rememberUpdatedState(canControl)
    val latestIsMac = rememberUpdatedState(isMacHost)
    val input = controller.screenInput
    // It slows down like the lists of this device. That goes by dp, so it takes no density.
    val scroll = remember(controller) { RemoteDesktopScroll(SplineBasedFloatDecayAnimationSpec(Density(1f))) }

    DisposableEffect(controller) {
        input.onReset = {
            scroll.stop()
            stickyModifiers = StickyModifierState()
        }
        onDispose {
            input.onReset = {}
            controller.closeAndRelease()
        }
    }

    // Not in a key(): when one changes, Compose 1.8 forgets what the rest of this function remembers
    // (b/383769314), and the content below would go on with the old canControl.
    val playback = LocalDesktopPlayback.current
    DisposableEffect(playback, sound) {
        val remove = playback?.register(sound::setSpeaking, sound::awaitQuiet)
        onDispose { remove?.invoke() }
    }
    val (voice, preview) = rememberDesktopVoice(app, host.channel is FixtureChannel, session.viewerId, canControl) {
        keyboardOpen = false
    }
    var voicePreview by preview
    val voiceShown = canControl && (voice.active || voicePreview != null)

    val screenFocus = remember { FocusRequester() }
    LaunchedEffect(keyboardOpen, voiceShown, editingShortcuts) {
        // Keys of an external keyboard arrive only while something on this screen has the focus.
        if (!keyboardOpen && !voiceShown && !editingShortcuts) runCatching { screenFocus.requestFocus() }
    }

    fun closeSessionAndExit() {
        controller.closeAndRelease()
        onBack()
    }

    BackHandler {
        when {
            editingShortcuts -> shortcuts.close()
            panelOpen -> panelOpen = false
            keyboardOpen -> keyboardOpen = false
            voiceShown -> {
                voice.cancel()
                voicePreview = null
            }
            else -> closeSessionAndExit()
        }
    }

    fun sendKey(key: RemoteKey, withArmed: Boolean = true) {
        scroll.stop()
        val armed = if (withArmed) stickyModifiers.activeModifiers() else emptyList()
        input.send(key.withArmed(armed).press())
        if (withArmed) stickyModifiers = stickyModifiers.consumeOneShot()
    }

    fun sendShortcut(item: RemoteShortcut) {
        scroll.stop()
        if (controller.sendShortcut(input, item, isMacHost, localTouchLocked)) haptics.segmentTick()
    }

    fun sayWhyNoControl() {
        app.showToast(
            when {
                session.phase is RemoteDesktopSessionUiState.Phase.Closed ||
                    session.phase is RemoteDesktopSessionUiState.Phase.Failed ||
                    session.phase is RemoteDesktopSessionUiState.Phase.Restricted -> connectionSummary(session)
                session.phase !is RemoteDesktopSessionUiState.Phase.Live || session.reconnecting ->
                    YuyuStrings.t("Wait until the computer is connected.")
                !session.hasCurrentPicture || session.checkingPermission ->
                    YuyuStrings.t("Waiting for video stream…")
                localTouchLocked -> YuyuStrings.t("View only is on. Turn it off in Controls.")
                otherController != null ->
                    YuyuStrings.tf("%@ is controlling. Take over in Controls.", otherController)
                else -> YuyuStrings.t("You are only viewing. Take control in Controls.")
            },
        )
    }

    fun onToolbarTap(control: RemoteDesktopControl) {
        if (control == RemoteDesktopControl.CONTROLS) {
            panelOpen = !panelOpen
            return
        }
        if (!canControl) {
            sayWhyNoControl()
            return
        }
        panelOpen = false
        when (control) {
            RemoteDesktopControl.ALL_WINDOWS ->
                sendKey(shortcutKey(RemoteDesktopShortcut.ALL_WINDOWS, isMacHost), withArmed = false)
            RemoteDesktopControl.DESKTOP ->
                sendKey(shortcutKey(RemoteDesktopShortcut.DESKTOP, isMacHost), withArmed = false)
            else -> {
                voice.cancel()
                voicePreview = null
                controller.openKeyboard { keyboardOpen = true }
            }
        }
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .clipToBounds()
            .onPreviewKeyEvent { event ->
                // Text dictated for the computer is still being edited here.
                if (!canControl || voiceShown || editingShortcuts) return@onPreviewKeyEvent false
                controller.externalKeyEvent(event.nativeKeyEvent, isMacHost, { stickyModifiers }) {
                    scroll.stop()
                    stickyModifiers = it
                }
            }
            .focusRequester(screenFocus)
            .focusable()
            // Any touch stops a page that goes on by itself. The picture hears of its own ones first, and
            // takes none for a tap that did.
            .pointerInput(scroll) {
                awaitPointerEventScope {
                    while (true) {
                        val touches = awaitPointerEvent(PointerEventPass.Final).changes
                        if (touches.any { it.changedToDownIgnoreConsumed() }) scroll.stop()
                    }
                }
            },
        // Everything here is placed from the left edge, whichever way the language reads.
        contentAlignment = AbsoluteAlignment.TopLeft,
    ) {
        val density = LocalDensity.current
        val containerW = with(density) { maxWidth.toPx() }
        val containerH = with(density) { maxHeight.toPx() }
        val centeredRect = remember(containerW, containerH, session.videoWidth, session.videoHeight) {
            computeLetterboxRect(containerW, containerH, session.videoWidth, session.videoHeight)
        }

        val cutout = WindowInsets.displayCutout
        val direction = LocalLayoutDirection.current
        val insetTop = with(density) { cutout.getTop(this).toDp().value }
        val insetBottom = rememberClosedBottomSafeClearanceDp().value
        val landscape = maxWidth > maxHeight
        var shortcutsShown by remember(prefs, landscape) { mutableStateOf(prefs.shortcutsShown(landscape)) }
        if ((shortcutsShown || editingShortcuts) && canControl && session.allowsShortcuts) {
            LaunchedEffect(shortcuts) { shortcuts.watch() }
        }
        val stripAvailable = session.showShortcutStrip(
            localTouchLocked, keyboardOpen || imeVisible, voiceShown, panelOpen,
        )
        val delayText = when {
            session.reconnecting -> desktopReconnectTitle(YuyuStrings.isChinese())
            showsLatency && session.phase is RemoteDesktopSessionUiState.Phase.Live ->
                (session.overlayLatencyMs ?: session.displayRttMs)?.let { value ->
                    val key = if (session.poorNetwork) "Poor network, %@ ms" else "%@ ms"
                    YuyuStrings.tf(key, maxOf(1, value.roundToInt()).toString())
                }
            else -> null
        }
        val fontScale = density.fontScale.coerceAtMost(RemoteDesktopMetrics.MAX_FONT_SCALE)
        val latencyHeight = if (delayText != null && landscape && !isTablet && shortcutsShown && stripAvailable) {
            val sideStyle = sideLatencyStyle()
            val measurer = rememberTextMeasurer()
            remember(delayText, sideStyle, density, measurer) {
                val chromeDensity = Density(density.density, fontScale)
                with(chromeDensity) {
                    val width = RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH.dp.roundToPx() - 2 * 3.dp.roundToPx()
                    val measured = measurer.measure(
                        delayText, style = sideStyle, constraints = Constraints(maxWidth = width),
                        density = chromeDensity,
                    )
                    measured.size.height.toDp().value + 8f
                }
            }
        } else 0f
        val placement = RemoteDesktopLayoutInput(
            width = maxWidth.value,
            height = maxHeight.value,
            picture = with(density) {
                Rect(
                    offset = Offset(centeredRect.left.toDp().value, centeredRect.top.toDp().value),
                    size = Size(centeredRect.width.toDp().value, centeredRect.height.toDp().value),
                )
            },
            insetLeft = with(density) { cutout.getLeft(this, direction).toDp().value },
            insetTop = insetTop,
            insetRight = with(density) { cutout.getRight(this, direction).toDp().value },
            insetBottom = insetBottom,
            tablet = isTablet,
            showShortcuts = shortcutsShown,
            showMouseKeys = mouseKeysShown,
            fontScale = fontScale,
            latencyHeight = latencyHeight,
        )
        val layout = remember(placement, stripAvailable) { remoteDesktopLayout(placement, stripAvailable) }
        val fittedRect = with(density) {
            VideoCanvasRect(
                left = layout.picture.left.dp.toPx(),
                top = layout.picture.top.dp.toPx(),
                width = layout.picture.width.dp.toPx(),
                height = layout.picture.height.dp.toPx(),
            )
        }
        // These change far less often than what they come from, which does with every motion.
        val toolbarOnPicture by remember(place, layout) {
            derivedStateOf { layout.toolbarCovers(viewport.drawn(layout.picture)) }
        }
        val stripVisible by remember(place, layout) {
            derivedStateOf { layout.showsShortcuts(viewport.drawn(layout.picture)) }
        }
        val floatingKeys by remember(place, layout) {
            derivedStateOf { layout.floating(viewport.drawn(layout.picture)) }
        }
        // What the toolbar takes from the right, or else from the bottom.
        val besideToolbar = if (layout.sideways) maxWidth.value - layout.toolbar.left else 0f
        val aboveToolbar = if (layout.sideways) 0f else maxHeight.value - layout.toolbar.top

        // The keyboard and the row above it push the picture up as far as the pointer needs.
        val imeBottom = with(density) { WindowInsets.ime.getBottom(this).toDp().value }
        val keyboardBottom = max(imeBottom, insetBottom)
        val covered = if (keyboardOpen) keyboardBottom + RemoteDesktopMetrics.KEY_ROW_HEIGHT else imeBottom
        val keyboard = with(density) {
            rememberDesktopKeyboardShift(
                input.mousePointing, viewport, fittedRect.bounds, Size(containerW, containerH),
                insetTop.dp.toPx(), containerH - covered.dp.toPx(), 28.dp.toPx(),
            )
        }
        SideEffect {
            if (session.hasCurrentPicture && fittedRect.width > 0 && fittedRect.height > 0)
                place.layout(keyboard, layout.viewportArea, touchMode == RemoteDesktopTouchMode.TRACKPAD)
        }
        val shift = keyboard.shift
        val videoRect = fittedRect.copy(top = fittedRect.top - shift)
        val latestVideoRect = rememberUpdatedState(videoRect)
        val mouse = rememberDesktopMouse(
            input, scroll,
            area = layout.mouseArea(
                placement, !keyboardOpen, covered, layout.picture.translate(0f, -shift / density.density),
                session.activeDisplay, isMacHost,
            ),
            enabled = canControl && !panelOpen && !voiceShown,
            wake = if (session.canWake(localTouchLocked) && !panelOpen && !voiceShown) {
                { move -> if (!app.lock.locked.value) controller.wakeDisplay(localTouchLocked, move) }
            } else null,
            viewerId = session.viewerId,
            display = session.activeDisplayIndex,
            canControl = { controller.acceptsPointer && !localTouchLocked && !panelOpen && !app.lock.locked.value },
            viewport = { viewport },
            show = {
                viewport = it
                lastTouchEndMs = SystemClock.uptimeMillis()
            },
            sticky = { stickyModifiers },
            consume = { stickyModifiers = stickyModifiers.consumeOneShot() },
        )
        SideEffect { mouseOnPicture = mouse.overPicture }
        val showKeys = mouseKeysVisible(mouseKeysShown, mouse.connected)

        if (owner == place.owner && session.phase != accountChanged) RemoteDesktopPicture(
            session = session,
            controller = controller,
            hostName = hostUi.name,
            videoRect = videoRect,
            viewport = remember(place) { { place.viewport.value } },
            showsPointer = drawsPointer(
                hasPicture = session.hasCurrentPicture && session.phase is RemoteDesktopSessionUiState.Phase.Live,
                mode = touchMode,
                canControl = canControl,
                mouseKeysShown = showKeys,
                mouseOver = mouse.overPicture,
                hostShowsPointer = session.cursorVisible,
                pointerInPicture = session.cursorIncluded,
            ),
        )

        // Keep the surface mounted for the first fresh picture, including the lock screen.
        if (session.coverPicture) {
            Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
                if (!session.showPictureCard) session.lockPictureHint?.let {
                    Text(it, style = YuyuType.rowTitle, color = HudInk)
                }
            }
        }

        // The black bars take gestures too, which makes the whole screen a trackpad in pointer mode.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .desktopMouse(mouse)
                .pointerInput(controller) {
                    detectRemoteDesktopGestures(
                        coroutineScope = scope,
                        input = input,
                        scroll = scroll,
                        getTouchMode = { touchMode },
                        getCanControl = { latestCanControl.value },
                        getPointerSpeed = { pointerSpeed },
                        getViewport = { viewport },
                        setViewport = { viewport = it },
                        getVideoRect = { latestVideoRect.value },
                        getDisplay = { controller.uiState.value.activeDisplay },
                        isMac = { latestIsMac.value },
                        getActiveModifiers = { stickyModifiers.activeModifiers() },
                        onConsumeOneShotModifiers = { used ->
                            stickyModifiers = stickyModifiers.consumeOneShot(used)
                        },
                        onSetLocalDragging = { dragging ->
                            if (isLocalDragging && !dragging) lastTouchEndMs = SystemClock.uptimeMillis()
                            isLocalDragging = dragging
                        },
                        onHapticTick = { haptics.segmentTick() },
                        onReadOnlyTouchAttempt = {
                            if (localTouchLocked) {
                                app.showToast(YuyuStrings.t("View only is on. Turn it off in Controls."))
                            }
                        },
                    )
                },
        )

        RemoteDesktopChrome {
            // The toolbar's backing goes below the mouse keys, which are on it on a tablet.
            ChromeVisibility(!keyboardOpen) {
                if (toolbarOnPicture) RemoteDesktopToolbarBacking(layout)
            }

            // 2. Mouse keys, out of the way of whatever else opens at the bottom.
            ChromeVisibility(
                canControl && showKeys && !panelOpen && !keyboardOpen && !voiceShown,
            ) {
                RemoteDesktopMouseKeys(
                    layout = layout,
                    floating = floatingKeys,
                    onDown = { button, time ->
                        haptics.segmentTick()
                        input.keyDown(button, stickyModifiers.activeModifiers(), time)
                        stickyModifiers = stickyModifiers.consumeOneShot()
                    },
                    onUp = input::keyUp,
                    onScroll = { units ->
                        input.send(RemoteDesktopInputEvent.Wheel(deltaX = 0.0, deltaY = units.toDouble()))
                    },
                    onScrollStart = { haptics.segmentTick() },
                )
            }

            // 3. What has changed about the session, and what the computer reports.
            val toastShown by remember(app) {
                app.state.map { it.toast != null }.distinctUntilChanged()
            }.collectAsState(initial = false)
            var labelHeight by remember { mutableStateOf(48.dp) }
            if (!panelOpen && delayText != null) {
                val reconnectReason = if (session.reconnecting) {
                    val end = hostUi.updateRestartSession?.let {
                        it.startedAtMs + HostUpdateTracker.DEFAULT_RESTART_TIMEOUT_MS
                    }
                    var expiry by remember(end) { mutableLongStateOf(0L) }
                    if (end != null) LaunchedEffect(end) {
                        delay(end - System.currentTimeMillis())
                        expiry = end
                    }
                    hostUi.desktopWait(YuyuStrings.isChinese(), maxOf(expiry, System.currentTimeMillis()))
                } else null
                val shifted = layout.picture.translate(0f, -shift / density.density)
                DesktopLatencyLabel(
                    text = delayText,
                    poor = session.poorNetwork && !session.reconnecting,
                    shortcutsShown = shortcutsShown,
                    desktop = layout,
                    mouseKeysShown = canControl && showKeys && !keyboardOpen && !voiceShown,
                    drawn = { if (session.hasRenderedVideo) viewport.drawn(shifted) else Rect.Zero },
                    onOpen = { panelOpen = true },
                    detail = reconnectReason,
                    onHeightChanged = { labelHeight = it.dp },
                )
            }
            val banners = bannerBounds(placement, layout, panelOpen)
            Banners(
                hostName = hostUi.name,
                session = session,
                hintsShown = !toastShown,
                hints = listOfNotNull(
                    videoRouteLabel(session.rdNodeName).takeIf {
                        session.phase is RemoteDesktopSessionUiState.Phase.Live &&
                            session.routeKind == RemoteDesktopRouteKind.RD_RELAY
                    },
                    when {
                        !session.isActiveSession || session.mode != RemoteDesktopMode.VIEW -> null
                        otherController != null ->
                            YuyuStrings.tf("Viewing read-only · %@ is controlling", otherController)
                        else -> YuyuStrings.t("Viewing read-only")
                    },
                ),
                onDismissNotice = { controller.dismissNotice() },
                onCancelImage = controller::cancelImage,
                modifier = Modifier
                    .align(AbsoluteAlignment.TopLeft)
                    .absoluteOffset(x = banners.left.dp)
                    .width(banners.width.dp)
                    .padding(top = if (delayText == null || panelOpen) 0.dp else maxOf(48.dp, labelHeight)),
            )

            val region by app.regionSnapshot.collectAsState()
            val nodes = if ((panelOpen || session.previousNode != null) &&
                account is AccountStatus.SignedIn && !settings.localMode && settings.relayEnabled &&
                !settings.officialNodesOnly && controller.allowsNodes()
            ) {
                region.rdRegionIds.mapNotNull { id ->
                    region.regions.singleOrNull { it.id == id && it.isSponsor }
                        ?.takeIf { app.regions.desktopNode(id) != null }
                }
            } else emptyList()

            // 4. Connecting / P2P / Paused / Restricted / Error / Closed overlays, beside the toolbar.
            // The panel would cover part of them, and its first line says the same.
            ChromeVisibility(!panelOpen) {
                PhaseOverlay(
                    app = app,
                    session = session,
                    hostUi = hostUi,
                    onClose = ::closeSessionAndExit,
                    onReconnect = { controller.reconnect(bypassBackoff = true) },
                    onWake = if (session.offersWake(localTouchLocked)) {
                        { controller.wakeDisplay(localTouchLocked) }
                    } else null,
                    switchFailure = {
                        session.previousNode?.let { previous ->
                            Text(YuyuStrings.t("Couldn’t switch nodes."), style = YuyuType.facts, color = HudInk)
                            val node = nodes.singleOrNull { it.id == previous.id }
                            if (node != null && previous.sameRoute(app.regions.desktopNode(node.id))) {
                                val name = node.localizedName(RelayDisplay.activeRegionLanguageTag())
                                YuyuButton(
                                    text = YuyuStrings.tf("Return to %@", name),
                                    onClick = { controller.selectNode(app.regions, previous) {} },
                                )
                            }
                        }
                    },
                    modifier = Modifier
                        .fillMaxSize()
                        .absolutePadding(right = besideToolbar.dp, bottom = aboveToolbar.dp),
                )
            }

            if (voiceShown) {
                VoiceCard(
                    voice = voice,
                    preview = voicePreview,
                    onCancelPreview = { voicePreview = null },
                    onSend = { text ->
                        voicePreview = null
                        input.send(RemoteDesktopInputEvent.Text(text))
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .absolutePadding(
                            right = besideToolbar.dp,
                            bottom = max(imeBottom, if (layout.sideways) insetBottom else aboveToolbar).dp,
                        ),
                )
            }

            // 5. The panel, which a tap anywhere beside it closes.
            if (panelOpen) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .pointerInput(Unit) { detectTapGestures { panelOpen = false } },
                )
            }
            RemoteDesktopControlsPanel(
                open = panelOpen,
                layout = layout,
                fromSide = layout.sideways || isTablet,
                state = RemoteDesktopPanelState(
                    session = session,
                    controlRoute = RelayDisplay.formatHostDetailCurrentRoute(hostUi, region, app.regions.main),
                    nodes = if (session.phase is RemoteDesktopSessionUiState.Phase.Live &&
                        session.hasCurrentPicture
                    ) nodes else emptyList(),
                    roundTrips = region.roundTrips,
                    currentNodeId = controller.currentNodeId,
                    preference = settings.preferredRelay,
                    canControl = canControl,
                    viewOnly = localTouchLocked || (session.isActiveSession && session.mode == RemoteDesktopMode.VIEW),
                    touchMode = touchMode,
                    pointerSpeed = pointerSpeed,
                    mouseKeysShown = mouseKeysShown,
                    showsLatency = showsLatency,
                    shortcutsShown = shortcutsShown,
                    sound = soundSelected,
                    muteRemote = session.muteRemote,
                    zoomed = zoomed,
                ),
                actions = RemoteDesktopPanelActions(
                    onDisconnect = ::closeSessionAndExit,
                    onRotate = rotate?.let {
                        {
                            panelOpen = false
                            it()
                        }
                    },
                    onTogglePrivacy = controller::togglePrivacy,
                    onToggleViewOnly = { controller.onToggleViewOnly(::sayWhyNoControl, haptics::toggle) },
                    onTakeOver = {
                        controller.clipboardAccess.setLocalViewOnly(false)
                        if (otherController != null) controller.takeOver() else controller.requestControl()
                    },
                    onSound = sound::toggle,
                    onMuteRemote = controller::toggleMuteRemote,
                    onVoice = {
                        panelOpen = false
                        voice.startOrAsk(context)
                    },
                    onFitScreen = place::fit,
                    onSelectNode = { id ->
                        panelOpen = false
                        val regions = app.regions
                        val target = (id ?: nodes.firstOrNull()?.id)?.let(regions::desktopNode)
                        val original = settings.preferredRelay
                        if (target != null) {
                            controller.selectNode(regions, target) {
                                if (app.regions === regions && app.state.value.preferredRelay == original) {
                                    app.setPreferredRelay(id?.let { RelayPreference.Official(it) } ?: RelayPreference.Automatic)
                                }
                            }
                        } else app.showToast(YuyuStrings.t("Couldn’t switch nodes."))
                    },
                    onSelectDisplay = { index ->
                        panelOpen = false
                        controller.selectDisplay(index)
                    },
                    onTouchMode = { mode ->
                        if (mode != touchMode) haptics.segmentTick()
                        touchMode = mode
                        prefs.touchMode = mode
                    },
                    onPointerSpeed = { speed ->
                        pointerSpeed = speed
                        prefs.pointerSpeed = speed
                    },
                    onMouseKeysShown = { shown ->
                        haptics.toggle(shown)
                        mouseKeysShown = shown
                        prefs.setMouseKeysShown(touchMode, shown)
                    },
                    onShowsLatency = { shown ->
                        haptics.toggle(shown)
                        showsLatency = shown
                        prefs.showsLatency = shown
                    },
                    onShortcutsShown = { shown ->
                        haptics.toggle(shown)
                        shortcutsShown = shown
                        prefs.setShortcutsShown(landscape, shown)
                    },
                    onQuality = { controller.setQuality(it) },
                    onLocalCursor = { enabled ->
                        haptics.toggle(enabled)
                        controller.setLocalCursor(enabled)
                    },
                ),
                onClose = { panelOpen = false },
            )

            // 6. The toolbar stays in every phase, since the way out is in its panel.
            ChromeVisibility(!keyboardOpen) {
                RemoteDesktopToolbar(
                    layout = layout,
                    canControl = canControl,
                    controlsOpen = panelOpen,
                    modifiersArmed = stickyModifiers.activeModifiers().isNotEmpty(),
                    onTap = ::onToolbarTap,
                )
            }
            if (stripVisible && layout.shortcuts != null) {
                RemoteDesktopShortcutStrip(
                    bounds = layout.shortcuts,
                    sideways = layout.sideways,
                    items = shortcuts.items,
                    mac = isMacHost,
                    onSend = ::sendShortcut,
                    onEdit = shortcuts::open,
                )
            }
            if (editingShortcuts) {
                RemoteDesktopShortcutSheet(
                    mac = isMacHost,
                    shortcuts = shortcuts,
                    onSend = ::sendShortcut,
                    onClose = shortcuts::close,
                )
            }
            if (keyboardOpen) {
                RemoteDesktopKeyboard(
                    access = controller.clipboardAccess,
                    bottom = keyboardBottom,
                    width = maxWidth.value,
                    height = maxHeight.value,
                    insetLeft = placement.insetLeft,
                    insetRight = placement.insetRight,
                    mac = isMacHost,
                    modifiers = stickyModifiers,
                    beforeModifier = { input.beforeModifier { stickyModifiers } },
                    onModifiersChange = { stickyModifiers = it },
                    onKey = { code, held -> sendKey(RemoteKey(code, held)) },
                    onText = { text ->
                        scroll.stop()
                        val typed = typedInput(text, stickyModifiers.activeModifiers())
                        typed.forEach(input::send)
                        // Words go over without an armed modifier, which waits for a key.
                        if (typed.singleOrNull() is RemoteDesktopInputEvent.Key) {
                            stickyModifiers = stickyModifiers.consumeOneShot()
                        }
                    },
                    onFocusChanged = controller::onKeyboardFocusChanged,
                    onHide = { keyboardOpen = false },
                )
            }
        }
    }
}

/** The computer's screen, over the whole of this one when zoomed, and its pointer on top. */
@Composable
internal fun RemoteDesktopPicture(
    session: RemoteDesktopSessionUiState,
    controller: RemoteDesktopSessionController,
    hostName: String,
    videoRect: VideoCanvasRect,
    /** Read here and not by the screen, since it changes with every motion of the pointer. */
    viewport: () -> TrackpadViewportState,
    showsPointer: Boolean,
) {
    val density = LocalDensity.current
    val camera by remember(viewport) {
        derivedStateOf { viewport().let { Triple(it.zoom, it.panX, it.panY) } }
    }
    val (zoom, panX, panY) = camera
    val translateX = (0.5f - panX) * videoRect.width * zoom
    val translateY = (0.5f - panY) * videoRect.height * zoom
    Box(
        modifier = Modifier
            .absoluteOffset { IntOffset(videoRect.left.roundToInt(), videoRect.top.roundToInt()) }
            .size(with(density) { videoRect.width.toDp() }, with(density) { videoRect.height.toDp() }),
    ) {
        // Video needs the surface before its first picture can take the last still away from above it.
        if (session.activeCodec == RemoteDesktopCodec.H264) {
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
                    view.scaleX = zoom
                    view.scaleY = zoom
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
                contentDescription = hostName,
                contentScale = ContentScale.FillBounds,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = zoom
                        scaleY = zoom
                        translationX = translateX
                        translationY = translateY
                    },
            )
        }
    }
    if (showsPointer) {
        RemoteDesktopCursorOverlay(
            viewport = viewport,
            videoRect = videoRect,
            shape = session.cursorShape,
            picture = session.cursorPicture,
        )
    }
}

internal fun desktopVideoLimited(metered: Boolean, restrictBackgroundStatus: Int): Boolean =
    metered || restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED

private fun desktopNetwork(context: Context): RdDesktopTrace.Network = runCatching {
    val manager = context.getSystemService(ConnectivityManager::class.java) ?: return@runCatching RdDesktopTrace.Network.UNKNOWN
    val network = manager.activeNetwork ?: return@runCatching RdDesktopTrace.Network.UNKNOWN
    val caps = manager.getNetworkCapabilities(network) ?: return@runCatching RdDesktopTrace.Network.UNKNOWN
    when {
        caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> RdDesktopTrace.Network.VPN
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> RdDesktopTrace.Network.WIFI
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> RdDesktopTrace.Network.CELLULAR
        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> RdDesktopTrace.Network.ETHERNET
        else -> RdDesktopTrace.Network.OTHER
    }
}.getOrDefault(RdDesktopTrace.Network.UNKNOWN)

/** How this device last used Remote Desktop. It is remembered here and nowhere else. */
internal class RemoteDesktopPrefs(private val prefs: SharedPreferences, private val tablet: Boolean) {
    constructor(context: Context, tablet: Boolean) :
        this(context.applicationContext.getSharedPreferences("remote-desktop", Context.MODE_PRIVATE), tablet)

    /** A tablet is large enough to point at things with a finger, so it starts out that way. */
    var touchMode: RemoteDesktopTouchMode
        get() = when (prefs.getString("mode", null)) {
            "touch" -> RemoteDesktopTouchMode.DIRECT
            "pointer" -> RemoteDesktopTouchMode.TRACKPAD
            else -> if (tablet) RemoteDesktopTouchMode.DIRECT else RemoteDesktopTouchMode.TRACKPAD
        }
        set(value) {
            val name = if (value == RemoteDesktopTouchMode.DIRECT) "touch" else "pointer"
            prefs.edit { putString("mode", name) }
        }

    fun sound(hostId: String): Boolean = prefs.getBoolean("sound-$hostId", false)

    fun setSound(hostId: String, enabled: Boolean) = prefs.edit { putBoolean("sound-$hostId", enabled) }

    fun shortcutsShown(landscape: Boolean): Boolean = prefs.getBoolean("shortcut-strip-$landscape", true)

    fun setShortcutsShown(landscape: Boolean, shown: Boolean) =
        prefs.edit { putBoolean("shortcut-strip-$landscape", shown) }

    fun shortcuts(owner: String): String? = prefs.getString("shortcuts-$owner", null)

    fun setShortcuts(owner: String, json: String) = prefs.edit { putString("shortcuts-$owner", json) }

    fun muteRemote(hostId: String): Boolean = prefs.getBoolean("mute-remote-$hostId", false)

    fun setMuteRemote(hostId: String, enabled: Boolean) = prefs.edit { putBoolean("mute-remote-$hostId", enabled) }

    fun qualityChoice(server: String, owner: DesktopOwner, current: () -> Boolean) =
        DesktopQualityChoice(prefs, server, owner, current)

    var showsLatency: Boolean
        get() = prefs.getBoolean("latency", true)
        set(value) = prefs.edit { putBoolean("latency", value) }

    var pointerSpeed: Float
        get() = prefs.getFloat("pointer-speed", 1f).takeIf { it in PointerSpeeds } ?: 1f
        set(value) = prefs.edit { putFloat("pointer-speed", value) }

    /** Touch mode has no pointer for the keys to act at unless one asks for them, so there they start out hidden. */
    fun mouseKeysShown(mode: RemoteDesktopTouchMode): Boolean =
        prefs.getBoolean(mouseKeys(mode), mode == RemoteDesktopTouchMode.TRACKPAD)

    fun setMouseKeysShown(mode: RemoteDesktopTouchMode, shown: Boolean) =
        prefs.edit { putBoolean(mouseKeys(mode), shown) }

    private fun mouseKeys(mode: RemoteDesktopTouchMode): String =
        if (mode == RemoteDesktopTouchMode.DIRECT) "touch-mouse-keys" else "mouse-keys"
}

/** The pairing token identifies a live page only. The computer ID survives an app restart. */
internal class DesktopQualityChoice(
    private val prefs: SharedPreferences,
    server: String,
    owner: DesktopOwner,
    private val isCurrent: () -> Boolean,
) {
    val current get() = isCurrent()
    // Keep local pairings outside the account namespace, even if an account ID is "signed-out".
    private val key = when {
        server.isBlank() || owner.host.isBlank() -> null
        owner.account == null -> "quality-signed-out:$server:${owner.host}"
        owner.account.isBlank() -> null
        else -> "quality:$server:${owner.account}:${owner.host}"
    }

    fun read(): RemoteDesktopQuality? {
        if (key == null || !current) return null
        val raw = runCatching { prefs.getString(key, null) }.getOrNull() ?: return null
        return RemoteDesktopQuality.entries.firstOrNull { it.rawValue == raw }
    }

    fun save(value: RemoteDesktopQuality) {
        if (key == null || !current) return
        runCatching { prefs.edit { putString(key, value.rawValue) } }
    }
}

/**
 * What lies over the picture is dark in either theme. Its text grows with the system's up to a
 * point, past which it would push the buttons off the screen.
 */
@Composable
private fun RemoteDesktopChrome(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    CompositionLocalProvider(
        LocalYuyuColors provides DarkYuyuColors,
        LocalDensity provides Density(
            density.density,
            density.fontScale.coerceAtMost(RemoteDesktopMetrics.MAX_FONT_SCALE),
        ),
    ) {
        YuyuProtectedSurface(content)
    }
}

@Composable
private fun ChromeVisibility(visible: Boolean, content: @Composable () -> Unit) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(CHROME_ANIMATION_MS)),
        exit = fadeOut(tween(CHROME_ANIMATION_MS)),
    ) {
        Box(Modifier.fillMaxSize(), contentAlignment = AbsoluteAlignment.TopLeft) { content() }
    }
}

@Composable
internal fun rememberDesktopVoice(
    app: AppModel?,
    sample: Boolean,
    viewerId: String?,
    canControl: Boolean,
    closeKeyboard: () -> Unit,
): Pair<VoiceInput, MutableState<String?>> {
    val preview = remember(viewerId, canControl) { mutableStateOf<String?>(null) }
    val voice = rememberVoiceInput(app, isSample = sample) { text, _ ->
        if (canControl && text.isNotBlank()) preview.value = text
    }
    LaunchedEffect(viewerId, canControl) {
        voice.cancel()
        if (!canControl) closeKeyboard()
    }
    return remember(voice, preview) { voice to preview }
}

@Composable
private fun VoiceCard(
    voice: VoiceInput,
    preview: String?,
    onCancelPreview: () -> Unit,
    onSend: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .padding(8.dp)
            .widthIn(max = 480.dp)
            .fillMaxWidth()
            .background(DarkYuyuColors.composerCard, RoundedCornerShape(18.dp))
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(18.dp)),
    ) {
        if (voice.active || preview == null) {
            VoiceRecordingBar(voice, canSend = false, remote = true)
        } else {
            VoicePreview(text = preview, onCancel = onCancelPreview, onSend = onSend)
        }
    }
}

/**
 * [hints] show for a moment each, since the Controls panel says the same, and make way for a toast,
 * which comes up in their place. An agent at work and a notice from the computer stay, as nothing
 * else says so.
 */
@Composable
private fun Banners(
    hostName: String,
    session: RemoteDesktopSessionUiState,
    hintsShown: Boolean,
    hints: List<String>,
    onDismissNotice: () -> Unit,
    onCancelImage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .topSafeInsetPadding()
            .padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        session.imageProgress?.let { percent ->
            Text(
                text = YuyuStrings.tf("Transferring image · %lld%%", percent),
                style = YuyuType.buttonSmall,
                color = HudInk,
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .background(HudGlassBg)
                    .border(0.75.dp, SkyBannerBorder, RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button, onClickLabel = YuyuStrings.t("Cancel"), onClick = onCancelImage)
                    .padding(horizontal = 12.dp, vertical = 7.dp),
            )
        }
        for (hint in hints) {
            key(hint) {
                var shown by remember { mutableStateOf(true) }
                LaunchedEffect(Unit) {
                    delay(HINT_MS)
                    shown = false
                }
                AnimatedVisibility(shown && hintsShown, enter = fadeIn(), exit = fadeOut()) {
                    Text(
                        text = hint,
                        style = YuyuType.buttonSmall,
                        color = HudInk,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .background(HudGlassBg)
                            .border(0.75.dp, SkyBannerBorder, RoundedCornerShape(12.dp))
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                    )
                }
            }
        }

        // Computer Use active agent operator banner.
        val agent = session.agentOperator?.takeIf { session.isActiveSession }
        if (agent != null) {
            AmberBanner(
                icon = YuyuIcon.Bot,
                text = YuyuStrings.tf(
                    "%@ is using Computer Use on this computer. Taking control will pause the agent.",
                    agent.agentName.ifBlank { "Agent" },
                ),
            )
        }

        if (session.privacy.warns) {
            AmberBanner(
                icon = YuyuIcon.Alert,
                text = YuyuStrings.tf("Couldn’t cover %@’s screen. People nearby can still see it.", hostName),
            )
        }

        NoticeBanner(session, onDismissNotice)
    }
}

/** The computer's notice. A missing permission's is short here, so it opens what the card says. */
@Composable
internal fun NoticeBanner(session: RemoteDesktopSessionUiState, onDismiss: () -> Unit) {
    val notice = session.bannerMessage ?: return
    val opens = session.noticeCode == "permission_lost"
    var open by remember(opens) { mutableStateOf(false) }
    AmberBanner(
        icon = YuyuIcon.Alert,
        text = notice,
        onClick = if (opens) ({ open = true }) else null,
        onDismiss = onDismiss.takeUnless { session.noticeCode == "screen_locked" && session.coverPicture },
    )
    if (open) AlertDialog(
        onDismissRequest = { open = false },
        text = {
            Text(
                text = RemoteDesktopFailure.PermissionsMissing.localizedMessage(),
                style = YuyuType.body,
                modifier = Modifier.verticalScroll(rememberScrollState()),
            )
        },
        confirmButton = {
            TextButton(onClick = { open = false }) { Text(YuyuStrings.t("OK"), color = Palette.colors.control) }
        },
    )
}

@Composable
private fun AmberBanner(
    icon: YuyuIcon,
    text: String,
    onClick: (() -> Unit)? = null,
    onDismiss: (() -> Unit)? = null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(AmberBannerBg)
            .border(0.75.dp, AmberBannerBorder, RoundedCornerShape(14.dp))
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        YuyuIconView(icon = icon, size = 16.dp, tint = AmberBannerAccent)
        Text(
            text = text,
            style = YuyuType.facts,
            color = HudInk,
            // Enough for the longest notice in English at the largest text size.
            maxLines = 6,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(vertical = 9.dp),
        )
        if (onDismiss != null) {
            Box(
                modifier = Modifier
                    .size(RemoteDesktopMetrics.MIN_TARGET.dp)
                    .clickable(role = Role.Button, onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(
                    icon = YuyuIcon.Close,
                    size = 16.dp,
                    tint = HudInkMuted,
                    contentDescription = YuyuStrings.t("Dismiss"),
                )
            }
        } else {
            Spacer(Modifier.width(3.dp))
        }
    }
}

@Composable
private fun PhaseOverlay(
    app: AppModel,
    onWake: (() -> Unit)?,
    session: RemoteDesktopSessionUiState,
    hostUi: HostUiState,
    onClose: () -> Unit,
    onReconnect: () -> Unit,
    switchFailure: @Composable () -> Unit,
    modifier: Modifier = Modifier,
) {
    val hostName = hostUi.name
    Box(modifier, contentAlignment = Alignment.Center) {
        when (val phase = session.phase) {
            is RemoteDesktopSessionUiState.Phase.Connecting ->
                ConnectingOverlayCard(text = YuyuStrings.tf("Connecting to %@…", hostName))

            is RemoteDesktopSessionUiState.Phase.ConnectingP2p ->
                ConnectingOverlayCard(
                    text = YuyuStrings.tf("Establishing direct P2P connection to %@…", hostName),
                )

            is RemoteDesktopSessionUiState.Phase.Reconnecting -> Unit

            is RemoteDesktopSessionUiState.Phase.Live ->
                if (session.showPictureCard) {
                    val reason = session.pictureNotice
                    ConnectingOverlayCard(
                        text = reason?.let { localizedNoticeMessage(it, hostName, canWake = onWake != null) }
                            ?: session.lockPictureHint
                            ?: YuyuStrings.t("Waiting for video stream…"),
                        showProgress = reason == null,
                    ) {
                        DesktopPictureActions(session, onWake, onReconnect)
                    }
                }

            is RemoteDesktopSessionUiState.Phase.Paused -> {
                Column(
                    modifier = Modifier
                        .clip(RoundedCornerShape(18.dp))
                        .background(CardBackground)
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
                    onClose = onClose,
                    onRetry = onReconnect,
                    switchFailure = switchFailure,
                )
            }

            is RemoteDesktopSessionUiState.Phase.Closed ->
                SessionEndedCard(
                    isClosed = true,
                    headline = YuyuStrings.t("Remote desktop disconnected"),
                    detail = localizedClosedReason(phase.reason, hostUi),
                    onClose = onClose,
                    onReconnect = onReconnect.takeUnless { phase == accountChanged },
                    switchFailure = switchFailure,
                )

            is RemoteDesktopSessionUiState.Phase.Failed ->
                SessionEndedCard(
                    isClosed = false,
                    headline = YuyuStrings.t("Couldn't connect to remote desktop"),
                    detail = phase.message,
                    onClose = onClose,
                    onReconnect = onReconnect,
                    switchFailure = switchFailure,
                )
        }
    }
}

@Composable
internal fun DesktopPictureActions(
    session: RemoteDesktopSessionUiState,
    onWake: (() -> Unit)?,
    onReconnect: () -> Unit,
) {
    if (onWake == null && !session.showPictureRetry) return
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (onWake != null) {
            YuyuButton(
                text = YuyuStrings.t("Wake"),
                icon = YuyuIcon.Sun,
                enabled = !session.wake.pending,
                onClick = onWake,
            )
        }
        if (session.showPictureRetry) {
            YuyuButton(
                text = YuyuStrings.t("Retry"),
                style = YuyuButtonStyle.Subtle,
                icon = YuyuIcon.Refresh,
                onClick = onReconnect,
            )
        }
    }
}

@Composable
internal fun rememberRelayConsent(key: Any): suspend (String) -> Boolean {
    var relayPrompt by remember(key) { mutableStateOf<RelayPrompt?>(null) }
    relayPrompt?.let { prompt ->
        RelayConsentDialog(prompt.name) { prompt.answer.complete(it) }
    }
    return remember(key) {
        val confirm: suspend (String) -> Boolean = { name ->
            val request = RelayPrompt(name)
            relayPrompt = request
            try {
                request.answer.await()
            } finally {
                if (relayPrompt === request) relayPrompt = null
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
                        "When neither a direct nor a P2P connection gets through, this sponsored node forwards your end-to-end encrypted video. Once allowed, every connection prepares this route as well. It sees connection addresses, times and traffic volume, but cannot see your screen.",
                    ) + "\n\n" + YuyuStrings.t(
                        "To stop using sponsored nodes, turn on “Official nodes only” in Settings › Connection.",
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
internal fun ConnectingOverlayCard(
    text: String,
    modifier: Modifier = Modifier,
    showProgress: Boolean = true,
    actions: @Composable () -> Unit = {},
) {
    Column(
        modifier = modifier
            .widthIn(max = 340.dp)
            .padding(horizontal = 16.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(CardBackground)
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(18.dp))
            .padding(horizontal = 16.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (showProgress) DotMatrix(size = 24.dp, color = HudInk, animated = true)
        Text(
            text = text,
            style = YuyuType.rowTitle,
            color = HudInk,
            textAlign = TextAlign.Center,
            // A long reason scrolls by itself, so the buttons under it stay in view.
            modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
        )
        actions()
    }
}

@Composable
private fun OfficialRelayRestrictedCard(
    phase: RemoteDesktopSessionUiState.Phase.Restricted,
    localBlock: LocalRelayBlock?,
    onClose: () -> Unit,
    onRetry: () -> Unit,
    switchFailure: @Composable () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .widthIn(max = 360.dp)
            .padding(horizontal = 20.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(CardBackground)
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
        switchFailure()
        CardButtons(onClose = onClose, action = YuyuStrings.t("Retry"), onAction = onRetry)
    }
}

@Composable
private fun CardButtons(onClose: () -> Unit, action: String, onAction: (() -> Unit)?) {
    val target = Modifier.sizeIn(
        minWidth = RemoteDesktopMetrics.MIN_TARGET.dp,
        minHeight = RemoteDesktopMetrics.MIN_TARGET.dp,
    )
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        YuyuButton(
            text = YuyuStrings.t("Close"),
            style = YuyuButtonStyle.Subtle,
            modifier = target,
            onClick = onClose,
        )
        if (onAction != null) YuyuButton(text = action, icon = YuyuIcon.Refresh, modifier = target, onClick = onAction)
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
internal fun SessionEndedCard(
    isClosed: Boolean,
    headline: String,
    detail: String,
    onClose: () -> Unit,
    onReconnect: (() -> Unit)?,
    switchFailure: @Composable () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    Column(
        modifier = modifier
            .widthIn(max = 360.dp)
            .padding(horizontal = 24.dp)
            .clip(RoundedCornerShape(20.dp))
            .background(CardBackground)
            .border(0.75.dp, HudGlassBorder, RoundedCornerShape(20.dp))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // A long reason scrolls by itself, so the buttons under it stay in view.
        Column(
            modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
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
            switchFailure()
        }
        CardButtons(onClose = onClose, action = YuyuStrings.t("Reconnect"), onAction = onReconnect)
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

internal fun routeDisplayName(route: RemoteDesktopRouteKind?): String = when (route) {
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
    data object PermissionsMissing : RemoteDesktopFailure
    data object FirstFrameTimeout : RemoteDesktopFailure
    data class HostDisabled(val hostName: String) : RemoteDesktopFailure
    data class Raw(val message: String) : RemoteDesktopFailure

    fun localizedMessage(): String = when (this) {
        StartFailed -> YuyuStrings.t("Couldn't start remote desktop")
        PermissionsMissing -> YuyuStrings.t(
            "That computer hasn’t allowed Screen Recording or Accessibility. In its System Settings, allow Yuyu Code under Screen & System Audio Recording and Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then retry.",
        )
        FirstFrameTimeout -> YuyuStrings.t("No new picture arrived. Try again.")
        is HostDisabled -> YuyuStrings.tf(
            "Turn on Remote Desktop in Settings › Remote access on %@. Remote devices cannot enable it.",
            hostName,
        )
        is Raw -> message.ifBlank { YuyuStrings.t("Couldn't start remote desktop") }
    }
}

internal fun localizedNoticeMessage(
    code: String,
    hostName: String,
    canWake: Boolean = false,
    showsLockScreen: Boolean = false,
): String = when (code) {
    "screen_saver_view_only" -> YuyuStrings.tf(
        "The screen saver on %@ is on. This phone only watches, so Kettu leaves it on. The picture appears by itself when it ends.",
        hostName,
    )
    "screen_saver_protected" -> YuyuStrings.tf(
        "The screen saver on %@ is on and asks for a sign-in there, so Kettu can’t close it. The picture appears by itself once someone signs in.",
        hostName,
    )
    "screen_saver_active" -> YuyuStrings.tf(
        "The screen saver on %@ is on and Kettu couldn’t close it. The picture appears by itself when it ends.",
        hostName,
    )
    "screen_locked" -> if (showsLockScreen) YuyuStrings.tf("%@ is locked", hostName)
        else YuyuStrings.tf("%@ is locked. Unlock it at the computer itself.", hostName)
    "uipi_blocked" -> YuyuStrings.t(
        "Windows blocked input to an elevated administrator window. Interact with it on the computer directly.",
    )
    "permission_lost" -> RemoteDesktopFailure.PermissionsMissing.localizedMessage()
    "encoder_fallback" -> YuyuStrings.t(
        "Hardware video encoder is unavailable; switched to compatibility encoding.",
    )
    "display_asleep" -> if (canWake) YuyuStrings.t("The display is asleep. Tap Wake to continue.")
        else YuyuStrings.t("The display is asleep. The picture returns when it wakes.")
    "no_active_display" -> YuyuStrings.t(
        "No display is on at that computer. Connect one or open the lid, and the picture will appear.",
    )
    "capture_failed" -> YuyuStrings.t("That computer can’t capture its screen right now. Retrying automatically.")
    "display_waiting" -> YuyuStrings.t("Waiting for this display's picture…")
    else -> YuyuStrings.t(
        "The computer sent a notice this version of the app doesn't know yet. Update the app to see it.",
    )
}

internal fun desktopReconnectTitle(zh: Boolean) = if (zh) "正在重新连接" else "Reconnecting…"

internal fun localizedClosedReason(reason: String, host: HostUiState): String = when (reason) {
    "rd_owner_disconnected" -> HostMessage(reason).text ?: YuyuStrings.tf("Disconnected from the computer on %@.", host.name)
    "kicked_by_owner" -> YuyuStrings.tf("Disconnected from the computer on %@.", host.name)
    "disabled" -> YuyuStrings.tf("Remote Desktop was turned off on %@.", host.name)
    "plugin_stopped" -> YuyuStrings.tf("The Remote Desktop service stopped on %@.", host.name)
    else -> host.takeIf { reason == "host_disconnected" && it.closingReason?.reconnects == false }
        ?.closingNotice() ?: YuyuStrings.tf("Connection to %@ ended.", host.name)
}
