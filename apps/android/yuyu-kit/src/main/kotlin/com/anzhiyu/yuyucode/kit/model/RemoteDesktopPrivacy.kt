package com.anzhiyu.yuyucode.kit.model

/** The last report belongs to this desktop, but a request belongs to just one control channel. */
data class RemoteDesktopPrivacy(
    val visible: Boolean = false,
    val removable: Boolean = false,
    private val connected: Boolean = false,
    private val state: State = State.OFF,
    private val pending: Boolean? = null,
) {
    enum class State { OFF, ON, FAILED }

    val selected: Boolean get() = pending ?: (state == State.ON)
    val enabled: Boolean get() = connected && pending == null && (state != State.ON || removable)
    val removalRestricted: Boolean get() = connected && pending == null && state == State.ON && !removable
    val warns: Boolean get() = connected && state == State.FAILED

    fun ready(capabilities: List<String>): RemoteDesktopPrivacy =
        if ("privacy.screen" in capabilities) copy(visible = true, connected = true, pending = null) else end()

    fun changed(state: State, removable: Boolean): RemoteDesktopPrivacy =
        if (visible) copy(state = state, removable = removable, pending = null) else this

    /** Null means there is no request to send. */
    fun press(): RemoteDesktopPrivacy? = if (enabled) copy(pending = state != State.ON) else null

    fun timeout() = copy(pending = null)
    fun reconnecting() = copy(connected = false, pending = null)
    fun end() = RemoteDesktopPrivacy()
}
