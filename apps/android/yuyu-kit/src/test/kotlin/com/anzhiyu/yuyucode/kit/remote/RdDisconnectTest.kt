package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.*
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class RdDisconnectTest {
    @Test fun onlyAsksTheOldHostAboutAnAmbiguousEnd() = runBlocking {
        for (code in listOf(null, 1000, 4404, 1006, 4403)) {
            for (answers in listOf(false, true)) {
                for (modern in listOf(false, true)) {
                    var asked = false
                    val end = desktopStreamEnd(null, code, hasLine = code == null, readsReplaces = modern) {
                        asked = true
                        answers
                    }
                    val shouldAsk = !modern && (code == null || code == 1000 || code == 4404)
                    assertEquals(shouldAsk, asked)
                    assertEquals(code != 4403 && !(shouldAsk && answers), end.transportDropped)
                }
            }
        }
    }

    @Test fun explicitEndsNeverRequireAProbe() = runBlocking {
        for (reason in listOf("host_disconnected", "kicked_by_owner", "disabled", "plugin_stopped", "new_reason")) {
            val end = desktopStreamEnd(HostRpcException("unavailable", "Closed: $reason"), 1000, true, false) {
                error("The host already answered")
            }
            assertFalse(end.transportDropped)
            assertEquals(if (reason == "new_reason") "unknown" else reason, end.reason)
        }
        for (reason in listOf("rd_owner_disconnected", "removed", "permission_denied")) {
            val end = desktopStreamEnd(HostRpcException("forbidden", "", reason), null, false, true) {
                error("A denial is final")
            }
            assertFalse(end.transportDropped)
        }
    }

    @Test fun permissionLossAndUnpairingOutrankATransportDrop() = runBlocking {
        for (denial in listOf(
            HostRpcException("permission_denied", ""),
            HostRpcException("unauthorized", ""),
            HostRpcException("unavailable", "", reason = "removed"),
            HostRpcException("unavailable", "", reason = "permission_lost"),
            HostRpcException("unavailable", "", reason = "other_account"),
        )) {
            val end = desktopStreamEnd(denial, null, false, true) { error("Must not probe") }
            assertFalse(end.transportDropped)
        }
    }

    @Test fun onlyAmbiguousDialFailuresCanHideASessionCut() {
        fun restriction(result: DataLaneAttempts.Relay) = ClientDataLane.officialRelayRestrictedError(
            attempts = DataLaneAttempts(DataLaneAttempts.Direct.TIMED_OUT, DataLaneAttempts.P2p.UNSUPPORTED, result),
        )
        assertTrue(restriction(DataLaneAttempts.Relay.NODE_FAILED).mayHaveLostSession())
        for (result in listOf(DataLaneAttempts.Relay.BUSY, DataLaneAttempts.Relay.ACCOUNT_LIMIT,
            DataLaneAttempts.Relay.HOST_DISABLED, DataLaneAttempts.Relay.FORBIDDEN, DataLaneAttempts.Relay.DECLINED)) {
            assertFalse(restriction(result).mayHaveLostSession())
        }
        assertFalse(HostRpcException("unavailable", "", reason = "permission_lost").mayHaveLostSession())
    }

    @Test fun onlyAnAutomaticReturnToACapableHostNamesThePreviousViewer() {
        val request = RemoteDesktopBinaryOpenParams(takeOver = true, replaces = "rd_previous")
        val modern = RemoteDesktopBinarySession.buildControlMeta("rd_now", request.forHost(true))
        assertEquals("rd_previous", modern["replaces"].toString().trim('"'))
        assertFalse("takeOver" in modern)
        val old = RemoteDesktopBinarySession.buildControlMeta("rd_now", request.forHost(false))
        assertFalse("replaces" in old)
        assertTrue("takeOver" in old)
        val manual = RemoteDesktopBinarySession.buildControlMeta("rd_now", request.copy(replaces = null))
        assertFalse("replaces" in manual)
    }
}
