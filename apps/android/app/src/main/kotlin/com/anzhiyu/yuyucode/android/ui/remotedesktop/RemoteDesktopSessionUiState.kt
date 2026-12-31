package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.graphics.Bitmap
import androidx.compose.runtime.Immutable
import com.anzhiyu.yuyucode.kit.remote.RdNodeRef
import com.anzhiyu.yuyucode.kit.model.REMOTE_DESKTOP_CLICKS_CAPABILITY
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopAgentOperator
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopCodec
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopControllerInfo
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMode
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPrivacy
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopQuality
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopSessionStats
import com.anzhiyu.yuyucode.kit.model.remoteDesktopNoticeEndsWithPicture
import com.anzhiyu.yuyucode.kit.remote.DataLaneAttempts
import com.anzhiyu.yuyucode.kit.remote.P2pFailureReason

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
    val quality: RemoteDesktopQuality = RemoteDesktopQuality.AUTO,
    val activeCodec: RemoteDesktopCodec = RemoteDesktopCodec.H264,
    val usingJpegFallback: Boolean = false,
    val videoWidth: Int = 1920,
    val videoHeight: Int = 1080,
    val reconnecting: Boolean = false,
    val hasRenderedVideo: Boolean = false,
    val fallbackBitmap: Bitmap? = null,
    val activeController: RemoteDesktopControllerInfo? = null,
    val agentOperator: RemoteDesktopAgentOperator? = null,
    val wakeRequested: Boolean = false,
    val noticeCode: String? = null,
    val noticeMessage: String? = null,
    val cursorShape: String = "arrow",
    val cursorVisible: Boolean = true,
    val cursorIncluded: Boolean = true,
    val localCursorPreferred: Boolean = true,
    val routeKind: RemoteDesktopRouteKind? = null,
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
    val sharesClipboard: Boolean = false,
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

    /** With a picture on screen, which ends a notice whose own end may never come. */
    fun withPicture(jpeg: Bitmap? = null): RemoteDesktopSessionUiState {
        val ends = remoteDesktopNoticeEndsWithPicture(noticeCode)
        if (hasRenderedVideo && fallbackBitmap === jpeg && !ends) return this
        return copy(
            hasRenderedVideo = true,
            wakeRequested = false,
            fallbackBitmap = jpeg,
            noticeCode = noticeCode.takeUnless { ends },
            noticeMessage = noticeMessage.takeUnless { ends },
        )
    }

    /** With what the computer says now, or without what it says is over. */
    fun withNotice(code: String, effect: RemoteDesktopNoticeEffect, hostName: String): RemoteDesktopSessionUiState =
        when (effect) {
            RemoteDesktopNoticeEffect.SHOW, RemoteDesktopNoticeEffect.SHOW_BRIEFLY ->
                copy(noticeCode = code, noticeMessage = localizedNoticeMessage(code, hostName))
            RemoteDesktopNoticeEffect.CLEAR -> copy(noticeCode = null, noticeMessage = null, wakeRequested = false)
            RemoteDesktopNoticeEffect.KEEP -> this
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

    /** Whether a picture from this connection (and selected display) is on screen. */
    val hasCurrentPicture: Boolean
        get() = hasRenderedVideo && !reconnecting

    private val controlsSession: Boolean
        get() = viewerId != null && phase is Phase.Live && mode == RemoteDesktopMode.CONTROL

    /** A retained image or a host notice never grants ordinary input. */
    val canControl: Boolean
        get() = controlsSession && hasCurrentPicture

    fun canWake(localTouchLocked: Boolean): Boolean =
        controlsSession && !localTouchLocked && !hasCurrentPicture && noticeCode == "display_asleep" && !wakeRequested

    val takesClicks: Boolean
        get() = REMOTE_DESKTOP_CLICKS_CAPABILITY in capabilities

    /** The one that is in the picture, or null when the computer has not told of it. */
    val activeDisplay: RemoteDesktopDisplay?
        get() = displays.firstOrNull { it.index == activeDisplayIndex }
}
