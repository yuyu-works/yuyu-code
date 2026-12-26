package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopRouteKind
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class RdDesktopTraceTest {
    @Test fun emitsOnlyDurationsAndFixedNamesEvenForHostSuppliedText() {
        var time = 70L
        val lines = mutableListOf<String>()
        val trace = RdDesktopTrace(true, RdDesktopTrace.Network.VPN, { time }) { lines.add(it) }
        val punch = trace.punch()
        time += 30
        punch.offered()
        punch.candidate("candidate:1 1 udp 24 192.0.2.5 61234 typ host", local = true)
        punch.candidate("candidate:2 1 udp 24 foo.invalid 61234 typ srflx", local = true)
        punch.candidate("candidate:3 1 udp 24 ::1 61234 typ secret", local = false)
        time += 70
        punch.answered()
        punch.hostClosed()
        punch.finish(P2pFailureReason.ICE_FAILED)
        time += 200
        trace.step(RdDesktopTrace.Stage.CONTROL)
        time += 200
        trace.finish(RdDesktopTrace.Result.FAILED, HostRpcException(
            "secret", "account secret", "secret", dataLaneAttempts = DataLaneAttempts(
                DataLaneAttempts.Direct.NO_ADDRESS, DataLaneAttempts.P2p.HANDSHAKE_FAILED,
                DataLaneAttempts.Relay.HOST_DISABLED, nodeName = "secret",
            ),
        ))
        trace.finish(RdDesktopTrace.Result.CANCELLED)
        assertEquals(2, lines.size)
        for (line in lines) {
            for (privateValue in listOf("secret", "61234", "192.0.2.5", "foo.invalid", "::1", "candidate:")) {
                assertFalse(line.contains(privateValue))
            }
            assertTrue(line.contains("network=VPN"))
            assertTrue(line.contains("local=2") && line.contains("remote=1"))
        }
        assertTrue(lines.first().contains("local_HOST=1") && lines.first().contains("local_SRFLX=1"))
        assertTrue(lines.first().contains("remote_OTHER=1"))
        assertTrue(lines.first().contains("side=HOST reason=ICE_FAILED"))
        assertTrue(lines.first().contains("offer_ms=30 answer_ms=100"))
        assertTrue(lines.last().contains("CONTROL_ms=300"))
        assertTrue(lines.last().contains("total_ms=500"))
        assertTrue(lines.last().contains("relay=HOST_DISABLED"))
    }

    @Test fun aCancelledPunchDoesNotHideTheWinningPath() {
        val lines = mutableListOf<String>()
        val trace = RdDesktopTrace(false, RdDesktopTrace.Network.CELLULAR, { 0L }) { lines.add(it) }
        trace.punch().finish(cancelled = true)
        trace.route(RemoteDesktopRouteKind.RD_RELAY)
        trace.finish(RdDesktopTrace.Result.PICTURE)
        assertEquals(2, lines.size)
        assertTrue(lines.first().contains("reason=CANCELLED"))
        assertTrue(lines.last().contains("route=RD_RELAY"))
    }
}
