package com.anzhiyu.yuyucode.kit.model

/**
 * Pure state machine for the "Mute remote" switch while listening to Remote Desktop audio.
 *
 * Visibility requires host capability (`audio.listen` + `audio.mute`), active audio playback,
 * active control, not reconnecting, and no `unsupported` response during this connection.
 * The lit state follows only host-confirmed `requested`, never optimistic UI or `state`.
 */
class RemoteDesktopMuteThere(remembered: Boolean = false) {
    enum class Notice {
        LOCAL,
        UNSUPPORTED,
        DENIED,
    }

    /** Side effects produced by a state transition. */
    data class Effect(
        val send: Boolean? = null,
        val notice: Notice? = null,
        val save: Boolean? = null,
    ) {
        companion object {
            val NONE = Effect()
        }
    }

    private var viewerId: String? = null
    private var capable: Boolean = false
    private var listening: Boolean = false
    private var controlling: Boolean = false
    private var reconnecting: Boolean = false
    private var remembered: Boolean = remembered
    private var requested: Boolean = false
    private var pendingTarget: Boolean? = null
    private var autoSent: Boolean = false
    private var unsupportedInSession: Boolean = false
    private var unsupportedNotifiedInSession: Boolean = false
    private var lastState: RemoteDesktopMuteState? = null

    val visible: Boolean
        get() = capable && listening && controlling && !reconnecting && !unsupportedInSession

    val selected: Boolean
        get() = visible && requested

    /** Null when hidden, otherwise whether the toggle is lit. */
    val panelState: Boolean?
        get() = if (visible) selected else null

    val savedPreference: Boolean
        get() = remembered

    val pending: Boolean
        get() = pendingTarget != null

    fun update(
        viewerId: String? = this.viewerId,
        capabilities: List<String>? = null,
        listening: Boolean = this.listening,
        controlling: Boolean = this.controlling,
        reconnecting: Boolean = this.reconnecting,
        autoApply: Boolean = true,
    ): Effect {
        if (viewerId == null) {
            clearConnectionState()
        } else if (viewerId != this.viewerId) {
            clearConnectionState()
            this.viewerId = viewerId
            this.capable = capabilities != null && supportsMute(capabilities)
        } else if (capabilities != null) {
            val nextCapable = supportsMute(capabilities)
            if (!nextCapable) {
                requested = false
                pendingTarget = null
                autoSent = false
            }
            this.capable = nextCapable
        }

        if (this.listening && !listening) {
            requested = false
            pendingTarget = null
            autoSent = false
            lastState = null
        }
        if (this.controlling && !controlling) {
            requested = false
            pendingTarget = null
            autoSent = false
        }
        if (!this.reconnecting && reconnecting) {
            requested = false
            pendingTarget = null
            autoSent = false
        }

        this.listening = listening
        this.controlling = controlling
        this.reconnecting = reconnecting

        return if (autoApply) maybeAutoApply() else Effect.NONE
    }

    fun ready(viewerId: String, capabilities: List<String>): Effect =
        update(viewerId = viewerId, capabilities = capabilities)

    fun reset(): Effect = update(viewerId = null)

    fun setListening(listening: Boolean): Effect = update(listening = listening)

    fun setControlling(controlling: Boolean): Effect = update(controlling = controlling)

    fun setReconnecting(reconnecting: Boolean): Effect = update(reconnecting = reconnecting)

    fun toggle(): Effect {
        if (!visible || pendingTarget != null) return Effect.NONE
        val next = !requested
        pendingTarget = next
        if (next) autoSent = true
        val save = if (!next && remembered) {
            remembered = false
            false
        } else {
            null
        }
        return Effect(send = next, save = save)
    }

    fun onStatus(status: RemoteDesktopHostToViewerControl.AudioMuteState): Effect {
        if (!capable || !listening) return Effect.NONE

        val affected = requested || pendingTarget == true || (visible && remembered)

        if (status.denied) {
            requested = status.requested
            pendingTarget = null
            autoSent = true
            lastState = status.state
            val notice = if (status.state == RemoteDesktopMuteState.UNSUPPORTED) {
                markUnsupported(notify = affected)
            } else {
                Notice.DENIED
            }
            return Effect(notice = notice)
        }

        if (status.state == RemoteDesktopMuteState.UNSUPPORTED) {
            requested = false
            pendingTarget = null
            lastState = RemoteDesktopMuteState.UNSUPPORTED
            return Effect(notice = markUnsupported(notify = affected))
        }

        if (status.state == RemoteDesktopMuteState.LOCAL) {
            val shouldNotify = lastState != RemoteDesktopMuteState.LOCAL && affected
            requested = status.requested
            pendingTarget = null
            autoSent = true
            lastState = RemoteDesktopMuteState.LOCAL
            val save = if (affected && remembered) {
                remembered = false
                false
            } else {
                null
            }
            return Effect(
                notice = if (shouldNotify) Notice.LOCAL else null,
                save = save,
            )
        }

        val confirmedOn = pendingTarget == true && status.requested
        requested = status.requested
        lastState = status.state
        if (pendingTarget == status.requested) {
            pendingTarget = null
        }
        val save = if (confirmedOn && !remembered) {
            remembered = true
            true
        } else {
            null
        }
        return Effect(save = save)
    }

    private fun maybeAutoApply(): Effect {
        if (!visible) return Effect.NONE
        if (!remembered || requested || pendingTarget != null || autoSent) return Effect.NONE
        autoSent = true
        pendingTarget = true
        return Effect(send = true)
    }

    private fun markUnsupported(notify: Boolean): Notice? {
        unsupportedInSession = true
        if (!notify || unsupportedNotifiedInSession) return null
        unsupportedNotifiedInSession = true
        return Notice.UNSUPPORTED
    }

    private fun clearConnectionState() {
        viewerId = null
        capable = false
        requested = false
        pendingTarget = null
        autoSent = false
        unsupportedInSession = false
        unsupportedNotifiedInSession = false
        lastState = null
    }

    companion object {
        fun supportsMute(capabilities: List<String>): Boolean =
            REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY in capabilities &&
                REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY in capabilities
    }
}
