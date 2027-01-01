package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.graphics.Bitmap
import androidx.compose.runtime.Immutable
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.remote.RdNodeRef
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_CLICKS_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_LITERAL_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAgentOperator
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopBinaryConstants
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPrivacy
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSessionStats
import com.anzhiyu.yuyucode.kit.model.remoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.remoteDesktopNoticeEndsWithPicture
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason

/** Display availability, locking and the screen saver can change independently of the banner. */
internal data class RemoteDesktopHostWait(
    val display: String? = null,
    val locked: Boolean = false,
    val screenSaver: Boolean = false,
    val showsLockScreen: Boolean = false,
) {
    val active: Boolean get() = display != null || locked || screenSaver

    fun after(code: String, afterSeq: Long?): RemoteDesktopHostWait = when (code) {
        "display_asleep", "no_active_display", "capture_failed" -> copy(display = code)
        "display_ready", "permission_lost" -> copy(display = null)
        // Hosts with a capture boundary repeat display_asleep if the lock screen is still asleep.
        "screen_locked" -> copy(
            locked = true, showsLockScreen = afterSeq != null,
            display = display.takeUnless { it == "capture_failed" || (it == "display_asleep" && afterSeq != null) },
        )
        "screen_unlocked" -> copy(
            locked = false, showsLockScreen = false, display = display.takeUnless { it == "display_asleep" },
        )
        "screen_saver_view_only", "screen_saver_protected", "screen_saver_active" -> copy(screenSaver = true)
        "screen_saver_cleared" -> copy(screenSaver = false)
        else -> this
    }
}

internal enum class DisplayWake {
    IDLE, REQUESTED, TIMED_OUT, REQUESTED_AGAIN;
    val pending: Boolean get() = this == REQUESTED || this == REQUESTED_AGAIN
    val showRetry: Boolean get() = this == TIMED_OUT || this == REQUESTED_AGAIN
}

/**
 * UI snapshot of a live or connecting Remote Desktop session, covering binary Data Lane streams,
 * WebRTC P2P negotiation/reconnection, route diagnostics, local cursor state,
 * and rolling + host-reported stream diagnostics.
 */
@Immutable
internal data class RemoteDesktopSessionUiState(
    val phase: Phase = Phase.Connecting,
    val viewerId: String? = null,
    val mode: RemoteDesktopMode = RemoteDesktopMode.CONTROL,
    val displays: List<RemoteDesktopDisplay> = emptyList(),
    val activeDisplayIndex: Int = 0,
    /** Null lets the computer choose its configured default on every open. */
    val quality: RemoteDesktopQuality? = null,
    val activeCodec: RemoteDesktopCodec = RemoteDesktopCodec.H264,
    val usingJpegFallback: Boolean = false,
    val videoWidth: Int = 1920,
    val videoHeight: Int = 1080,
    val reconnecting: Boolean = false,
    val hasRenderedVideo: Boolean = false,
    /** MediaCodec confirmed presentation on the currently attached Surface. */
    val hasSurfaceFrame: Boolean = false,
    /** The surface the video was drawn on is gone, and nothing has been drawn since. */
    val surfaceLost: Boolean = false,
    val fallbackBitmap: Bitmap? = null,
    val activeController: RemoteDesktopControllerInfo? = null,
    val agentOperator: RemoteDesktopAgentOperator? = null,
    val hostWait: RemoteDesktopHostWait = RemoteDesktopHostWait(),
    val wake: DisplayWake = DisplayWake.IDLE,
    /** A missing permission was reported, and no picture captured since then has been drawn. */
    val permissionLost: Boolean = false,
    val noticeCode: String? = null,
    val noticeMessage: String? = null,
    val cursorShape: String = "arrow",
    val cursorImageId: String? = null,
    val cursorPicture: RemoteDesktopCursorPicture? = null,
    val cursorVisible: Boolean = true,
    val cursorIncluded: Boolean = false,
    val localCursorPreferred: Boolean = true,
    val routeKind: RemoteDesktopRouteKind? = null,
    val mediaActive: Boolean = false,
    val rdNodeName: String? = null,
    val previousNode: RdNodeRef? = null,
    val isBinaryDataLane: Boolean = false,
    val hardwareEncoded: Boolean = false,
    val poorNetwork: Boolean = false,
    val e2eRttMs: Double? = null,
    val overlayLatencyMs: Double? = null,
    val decodeMs: Double? = null,
    val localFps: Double? = null,
    val localBitrateBps: Double? = null,
    val localIdrPerMin: Int = 0,
    val localDroppedFrames: Int = 0,
    val sessionStats: RemoteDesktopSessionStats? = null,
    val takingOver: Boolean = false,
    /** What the computer said it takes for this connection, beyond what every version does. */
    val capabilities: List<String> = emptyList(),
    val privacy: RemoteDesktopPrivacy = RemoteDesktopPrivacy(),
    val muteRemote: Boolean? = null,
    val sharesClipboard: Boolean = false,
    val imageProgress: Int? = null,
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object ConnectingP2p : Phase
        data object Reconnecting : Phase
        data object Live : Phase
        data object Paused : Phase
        data class Restricted(
            val openedRoute: RemoteDesktopRouteKind? = null,
            val attempts: DataLaneAttempts? = null,
            val hostDisabled: Boolean = false,
            val p2pReason: P2pFailureReason? = null,
            val retryAfterMs: Int? = null,
            val message: String = "",
        ) : Phase
        data class Closed(val reason: String) : Phase
        data class Failed(val failure: RemoteDesktopFailure) : Phase {
            constructor(message: String) : this(RemoteDesktopFailure.Raw(message))

            val message: String
                get() = failure.localizedMessage()
        }

        fun isActiveOrConnecting(): Boolean = when (this) {
            is Connecting,
            is ConnectingP2p,
            is Reconnecting,
            is Live,
            is Paused,
            -> true
            is Restricted,
            is Closed,
            is Failed,
            -> false
        }
    }

    /** The next viewer gets fresh host state. Keep the cover until a new picture is rendered. */
    fun withoutViewer(): RemoteDesktopSessionUiState = copy(
        viewerId = null,
        displays = emptyList(),
        hostWait = RemoteDesktopHostWait(),
        wake = DisplayWake.IDLE,
        permissionLost = false,
        noticeCode = null,
        noticeMessage = null,
        cursorImageId = null,
        cursorPicture = null,
        muteRemote = null,
    )

    /** With a picture on screen, which ends a notice whose own end may never come. */
    fun withPicture(
        jpeg: Bitmap? = null,
        included: Boolean = cursorIncluded,
        fresh: Boolean = true,
    ): RemoteDesktopSessionUiState {
        val surfaceFrame = jpeg == null
        val ends = remoteDesktopNoticeEndsWithPicture(noticeCode) || noticeCode == "no_active_display"
        if (hasRenderedVideo && fallbackBitmap === jpeg && cursorIncluded == included &&
            hasSurfaceFrame == surfaceFrame && !ends && !surfaceLost && hostWait.display == null &&
            !(permissionLost && fresh)
        ) return this
        return copy(
            hasRenderedVideo = true,
            hasSurfaceFrame = surfaceFrame,
            surfaceLost = false,
            cursorIncluded = included,
            hostWait = if (hostWait.display == null) hostWait else hostWait.copy(display = null),
            wake = DisplayWake.IDLE,
            permissionLost = permissionLost && !fresh,
            fallbackBitmap = jpeg,
            noticeCode = noticeCode.takeUnless { ends },
            noticeMessage = noticeMessage.takeUnless { ends },
        )
    }

    /** Video goes with its surface. A still does not need one. */
    fun withoutSurface(): RemoteDesktopSessionUiState =
        if (hasRenderedVideo && fallbackBitmap == null) copy(surfaceLost = true) else this

    fun noticeEffect(code: String, message: String): RemoteDesktopNoticeEffect =
        if (code == "display_waiting" && hostWait.active) RemoteDesktopNoticeEffect.KEEP
        else remoteDesktopNoticeEffect(shown = noticeCode, code = code, message = message, hasPicture = hasCurrentPicture)

    /** With what the computer says now, or without what it says is over. */
    fun withNotice(
        code: String,
        effect: RemoteDesktopNoticeEffect,
        hostName: String,
        afterSeq: Long? = null,
    ): RemoteDesktopSessionUiState {
        val wait = hostWait.after(code, afterSeq)
        val next = if (wait == hostWait && code != "display_ready" && code != "permission_lost") this else copy(
            hostWait = wait,
            permissionLost = permissionLost || code == "permission_lost",
            wake = if (code == "screen_locked" || wait.display == "display_asleep") wake else DisplayWake.IDLE,
        )
        return when (effect) {
            RemoteDesktopNoticeEffect.SHOW, RemoteDesktopNoticeEffect.SHOW_BRIEFLY ->
                next.copy(
                    noticeCode = code,
                    noticeMessage = localizedNoticeMessage(code, hostName, showsLockScreen = afterSeq != null),
                    hasRenderedVideo = next.hasRenderedVideo && code != "screen_locked" && code != "capture_failed",
                    fallbackBitmap = next.fallbackBitmap.takeUnless { code == "screen_locked" },
                )
            RemoteDesktopNoticeEffect.CLEAR -> next.copy(noticeCode = null, noticeMessage = null)
            RemoteDesktopNoticeEffect.KEEP -> next
        }
    }

    val displayRttMs: Double?
        get() = e2eRttMs ?: sessionStats?.rttMs?.takeIf { it.isFinite() && it > 0.0 }

    val displayFps: Double?
        get() = sessionStats?.fps?.takeIf { it.isFinite() && it > 0.0 }
            ?: localFps?.takeIf { it.isFinite() && it > 0.0 }

    val displayBitrateBps: Double?
        get() = sessionStats?.bitrateBps?.takeIf { it.isFinite() && it > 0.0 }
            ?: localBitrateBps?.takeIf { it.isFinite() && it > 0.0 }

    val displayEstimatedBandwidthBps: Double?
        get() = sessionStats?.estimatedBandwidthBps?.takeIf { it.isFinite() && it > 0.0 }

    val displayDecodeMs: Double?
        get() = decodeMs ?: sessionStats?.decodeMs?.takeIf { it.isFinite() && it > 0.0 }

    val displayEncodeMs: Double?
        get() = sessionStats?.timing?.encodeMs?.takeIf { it.isFinite() && it > 0.0 }

    val displayHardwareEncoded: Boolean
        get() = sessionStats?.hardware ?: hardwareEncoded

    val displayIdrPerMin: Int
        get() = sessionStats?.keyframesLastMinute?.takeIf { it > 0 } ?: localIdrPerMin

    val displayDroppedFrames: Int
        get() = sessionStats?.droppedFrames ?: localDroppedFrames

    val isActiveSession: Boolean
        get() = viewerId != null && (phase is Phase.Live || phase is Phase.Paused)

    val coverPicture: Boolean get() = !hasRenderedVideo || surfaceLost

    /** Whether a picture from this connection (and selected display) is on screen. */
    val hasCurrentPicture: Boolean
        get() = hasRenderedVideo && !surfaceLost && !reconnecting

    /** Manual recovery stays available while the host has suspended automatic recovery. */
    val waitingForPicture: Boolean
        get() = phase is Phase.Live && !hasCurrentPicture

    val pictureNotice: String?
        get() = if (waitingForPicture && permissionLost) "permission_lost" else hostWait.display

    val bannerMessage: String?
        get() = noticeMessage?.takeIf {
            it.isNotBlank() && isActiveSession && noticeCode != pictureNotice && noticeCode != hostWait.display
        }?.let {
            // The banner is over the picture. Where to turn the permission on is for the card to say.
            if (noticeCode == "permission_lost") YuyuStrings.t("Screen recording or control permission was revoked") else it
        }

    val lockPictureHint: String?
        get() = if (coverPicture && waitingForLockPicture && !permissionLost && hostWait.showsLockScreen) {
            YuyuStrings.t("Waiting for the lock screen…")
        } else null

    val showPictureCard: Boolean
        get() = waitingForPicture && (noticeCode != "screen_locked" || pictureNotice != null)

    val showPictureRetry: Boolean
        get() = showPictureCard && (pictureNotice != "display_asleep" || wake.showRetry)

    val waitingForLockPicture: Boolean
        get() = waitingForPicture && hostWait.locked && hostWait.display == null && activeDisplayIndex >= 0

    /** The old picture stays in view, but only a newer one shows that the computer still captures. */
    val checkingPermission: Boolean
        get() = phase is Phase.Live && hasCurrentPicture && permissionLost

    /** Whether controller timers or transitions may ask the host for a keyframe. */
    val canRequestPicture: Boolean
        get() = phase is Phase.Live && (hasCurrentPicture || waitingForLockPicture || !hostWait.active)

    /** Whether an active live session may forward an explicit decoder keyframe request. */
    val canRecoverVideo: Boolean
        get() = phase is Phase.Live && viewerId != null

    val needsFirstFrame: Boolean
        get() = waitingForPicture && !(permissionLost && noticeCode == "permission_lost") && if (activeDisplayIndex < 0) {
            // The host can report a lock even while the selected display is absent.
            displays.isNotEmpty() && hostWait.display == null
        } else !hostWait.active

    /** Whether the wait for a picture ends with a reason. A locked computer may never send one. */
    val pictureHasDeadline: Boolean
        get() = needsFirstFrame || (checkingPermission && !hostWait.active)

    private val controlsSession: Boolean
        get() = viewerId != null && phase is Phase.Live && mode == RemoteDesktopMode.CONTROL

    /** A retained image or a host notice never grants ordinary input. */
    val canControl: Boolean
        get() = controlsSession && hasCurrentPicture && !permissionLost

    // Control and the sleep notice can both precede the live video phase.
    fun canWake(localTouchLocked: Boolean): Boolean = offersWake(localTouchLocked) && !wake.pending

    /** Wake keeps its place while one just sent is given time, and only takes no tap. */
    fun offersWake(localTouchLocked: Boolean): Boolean =
        viewerId != null && mode == RemoteDesktopMode.CONTROL && !localTouchLocked &&
            (activeController == null || activeController.viewerId == viewerId) &&
            hostWait.display == "display_asleep" && !permissionLost

    val hasOtherDisplay: Boolean get() = displays.any { it.index != activeDisplayIndex }
    val singleOtherDisplay: RemoteDesktopDisplay? get() = displays.singleOrNull { it.index != activeDisplayIndex }

    /** The connection takes it as soon as it is live, while [reconnecting] lasts until its first picture. */
    val canSelectQuality: Boolean get() = viewerId != null && phase is Phase.Live

    val canSelectDisplay: Boolean
        get() = viewerId != null && phase !is Phase.Paused && hasOtherDisplay &&
            displays.all { it.index in 0..RemoteDesktopBinaryConstants.MAX_DISPLAY_INDEX }

    val takesClicks: Boolean
        get() = REMOTE_DESKTOP_CLICKS_CAPABILITY in capabilities

    val supportsLiteralInput: Boolean
        get() = REMOTE_DESKTOP_LITERAL_CAPABILITY in capabilities

    // Configuration can precede the ready message. Once selected, keep rejecting other screens
    // even after the first frame, since control and video travel independently.
    fun acceptsFrame(index: Int): Boolean =
        (displays.isNotEmpty() || hostWait.display != "no_active_display") &&
            (viewerId == null || (index >= 0 && index == activeDisplayIndex))

    /** The one that is in the picture, or null when the computer has not told of it. */
    val activeDisplay: RemoteDesktopDisplay?
        get() = displays.firstOrNull { it.index == activeDisplayIndex }
}
