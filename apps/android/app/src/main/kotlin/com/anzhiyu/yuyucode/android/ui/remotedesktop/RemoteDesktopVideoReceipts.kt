package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopReceiveAckScheduler
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopVideoPacket
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopViewerToHostControl.VideoAck
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

/** Reliable frames use receive credit. Either transport can report decoder time. */
internal class RemoteDesktopVideoReceipts(private val state: MutableStateFlow<RemoteDesktopSessionUiState>) {
    private val scheduler = RemoteDesktopReceiveAckScheduler()

    fun reset() = scheduler.reset()

    fun received(
        session: RemoteDesktopBinarySessionHandle,
        packet: RemoteDesktopVideoPacket,
        recvAtUs: Long,
        depth: Int,
    ) {
        send(session, scheduler.onPacketReceived(packet.seq.toInt(), recvAtUs, packet.wireByteCount, depth))
    }

    fun processed(session: RemoteDesktopBinarySessionHandle, seq: Int, decodeMs: Double?, depth: Int) {
        send(session, scheduler.onDecoderQueueDrained(depth))
        if (decodeMs == null || !decodeMs.isFinite() || decodeMs < 0.0) return
        state.update { cur ->
            val smoothed = cur.decodeMs?.let { it * 0.75 + decodeMs * 0.25 } ?: decodeMs
            cur.copy(decodeMs = smoothed)
        }
        session.send(VideoAck(seq = seq, decodeMs = decodeMs))
    }

    private fun send(session: RemoteDesktopBinarySessionHandle, receipts: List<RemoteDesktopReceiveAckScheduler.Ack>) {
        for (ack in receipts) session.send(VideoAck(seq = ack.seq, recvAtUs = ack.recvAtUs, bytes = ack.bytes))
    }
}
