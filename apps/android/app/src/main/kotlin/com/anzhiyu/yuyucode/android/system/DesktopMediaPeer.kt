package com.anzhiyu.yuyucode.android.system

import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaEvents
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaFactory
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMediaPeer
import com.anzhiyu.yuyucode.kit.remote.P2PValidation

// Signaling and destruction run on the media coroutine. Callbacks only enqueue.
internal class DesktopMediaPeer private constructor(
    private val events: RemoteDesktopMediaEvents,
    servers: Array<String>,
    ssrc: Long,
) : RemoteDesktopMediaPeer {
    private var handle = createPeer(servers, ssrc).also { check(it != 0L) }

    private external fun createPeer(servers: Array<String>, ssrc: Long): Long
    private external fun describe(peer: Long, text: String, candidate: Boolean): Boolean
    private external fun transmit(peer: Long, data: ByteArray): Boolean
    private external fun destroy(peer: Long)

    @Suppress("unused")
    private fun receive(kind: Int, text: String?, data: ByteArray?) {
        when (kind) {
            1 -> events.offer(checkNotNull(text))
            2 -> events.candidate(checkNotNull(text))
            3 -> events.open()
            4 -> events.packet(checkNotNull(data))
            else -> events.failed()
        }
    }

    override fun answer(sdp: String) { check(describe(handle, sdp, false)) }
    override fun candidate(value: String) { check(describe(handle, value, true)) }
    override fun send(packet: ByteArray) { check(transmit(handle, packet)) }
    override fun close() {
        val peer = handle
        handle = 0
        if (peer != 0L) destroy(peer)
    }

    companion object {
        fun factory(app: AppModel) = RemoteDesktopMediaFactory { events, ssrc ->
            val servers = if (app.currentInstancePolicy().allowPublicStun)
                P2PValidation.selectStunServers(app.regions.stunServers()) else emptyList()
            System.loadLibrary("yuyu_rd_media")
            DesktopMediaPeer(events, servers.toTypedArray(), ssrc)
        }
    }
}
