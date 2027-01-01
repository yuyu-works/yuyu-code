package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.HostUpdateTracker
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionFailure
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayGroup
import com.anzhiyu.yuyucode.kit.remote.RelayProblem
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class DirectOnlyReachabilityTest {
    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    private val lan = listOf(DirectAddress("192.168.1.20", 47821))

    @Test
    fun `direct-only unreachable returns true only when relays are off and no other reason applies`() {
        val base = HostUiState(
            id = "h1",
            name = "Mac Studio",
            linkVisual = HostLinkVisual.Failed,
            usesKettuRelay = false,
            officialRelayActive = false,
            directAddresses = lan,
            hasUsableRelay = false,
            failureReason = ConnectionFailure.DIRECT_UNREACHABLE,
        )

        // All relays off + direct addresses only + unreachable
        assertTrue(base.isDirectOnlyUnreachable())
        assertTrue(base.copy(failureReason = null).isDirectOnlyUnreachable())
        assertTrue(base.copy(linkVisual = HostLinkVisual.Offline, failureReason = null).isDirectOnlyUnreachable())

        // Official relay on (including when phone is signed out or turned off relay)
        assertFalse(base.copy(usesKettuRelay = true, hasUsableRelay = true).isDirectOnlyUnreachable())
        assertFalse(
            base.copy(
                usesKettuRelay = true,
                officialRelayActive = false,
                hasUsableRelay = true,
                failureReason = null,
                missedProblem = RelayProblem.SIGNED_OUT,
            ).isDirectOnlyUnreachable(),
        )
        assertFalse(
            base.copy(
                usesKettuRelay = true,
                officialRelayActive = false,
                hasUsableRelay = true,
                failureReason = ConnectionFailure.RELAY_DISABLED,
            ).isDirectOnlyUnreachable(),
        )

        // Self-hosted relay on
        val own = OwnRelayEndpoint(url = "https://own.example.com:7443")
        assertFalse(
            base.copy(ownRelay = own.url, ownRelays = listOf(own), hasUsableRelay = true).isDirectOnlyUnreachable(),
        )

        // Missing/incomplete relay or direct address fields -> treat as unknown, never "relay off"
        assertFalse(base.copy(hasUsableRelay = null).isDirectOnlyUnreachable())
        assertFalse(base.copy(directAddresses = emptyList()).isDirectOnlyUnreachable())
        assertFalse(
            base.copy(directAddresses = emptyList(), failureReason = ConnectionFailure.NO_ROUTES).isDirectOnlyUnreachable(),
        )

        // Connecting / Reconnecting / Online / Restarting for update
        assertFalse(base.copy(linkVisual = HostLinkVisual.Connecting).isDirectOnlyUnreachable())
        assertFalse(base.copy(linkVisual = HostLinkVisual.Reconnecting).isDirectOnlyUnreachable())
        assertFalse(base.copy(linkVisual = HostLinkVisual.Online).isDirectOnlyUnreachable())
        assertFalse(
            base.copy(
                updateTracker = HostUpdateTracker(
                    restartSession = HostUpdateTracker.RestartSession(
                        fromVersion = "0.2.20",
                        targetVersion = "0.2.21",
                        startedAtMs = 1_000L,
                    ),
                ),
            ).isDirectOnlyUnreachable(nowMs = 2_000L),
        )

        // Specific closing or failure reasons already have their own message
        assertFalse(base.copy(closingReason = ClosingReason.REMOVED).isDirectOnlyUnreachable())
        assertFalse(base.copy(closingReason = ClosingReason.REJECTED).isDirectOnlyUnreachable())
        assertFalse(base.copy(closingReason = ClosingReason.OTHER_ACCOUNT).isDirectOnlyUnreachable())
        assertFalse(base.copy(closingReason = ClosingReason.UPDATE_HOST).isDirectOnlyUnreachable())
        assertFalse(base.copy(closingReason = ClosingReason.UPDATE_CLIENT).isDirectOnlyUnreachable())
        assertFalse(base.copy(failureReason = ConnectionFailure.HANDSHAKE_REFUSED).isDirectOnlyUnreachable())
        assertFalse(base.copy(reach = HostReach.Missed(RelayProblem.HOST_OFFLINE)).isDirectOnlyUnreachable())
    }

    @Test
    fun `resolveHasUsableRelay and HostModel classify all-off, official, own, and missing fields`() {
        val relayId = Relay.hostId(ByteArray(32) { 0x11 })
        val own = OwnRelayEndpoint(url = "https://own.example.com:7443")

        assertEquals(false, resolveHasUsableRelay(null, usesOfficialRelay = false, ownRelays = emptyList(), directAddresses = lan))
        assertEquals(true, resolveHasUsableRelay(HostRelay(relayId, listOf(Relay.MAIN)), usesOfficialRelay = true, ownRelays = emptyList(), directAddresses = lan))
        assertEquals(true, resolveHasUsableRelay(HostRelay(relayId, emptyList(), own = own), usesOfficialRelay = false, ownRelays = listOf(own), directAddresses = lan))
        assertNull(resolveHasUsableRelay(null, usesOfficialRelay = false, ownRelays = emptyList(), directAddresses = emptyList()))
        assertNull(resolveHasUsableRelay(HostRelay(relayId, emptyList()), usesOfficialRelay = false, ownRelays = emptyList(), directAddresses = lan))
        assertEquals(
            false,
            resolveHasUsableRelay(
                HostRelay(relayId, emptyList(), groups = emptyList()),
                usesOfficialRelay = false,
                ownRelays = emptyList(),
                directAddresses = lan,
            ),
        )
        assertEquals(
            true,
            resolveHasUsableRelay(
                HostRelay(relayId, emptyList(), groups = listOf(RelayGroup.OFFICIAL)),
                usesOfficialRelay = false,
                ownRelays = emptyList(),
                directAddresses = lan,
            ),
        )

        val directModel = HostModel(
            knownHost = KnownHost(name = "LanBox", publicKey = ByteArray(32) { 1 }, addresses = lan, relay = null),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertEquals(false, directModel.state.value.hasUsableRelay)
        } finally {
            directModel.stop()
        }

        val incompleteModel = HostModel(
            knownHost = KnownHost(name = "EmptyBox", publicKey = ByteArray(32) { 2 }, addresses = emptyList(), relay = null),
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertNull(incompleteModel.state.value.hasUsableRelay)
        } finally {
            incompleteModel.stop()
        }
    }

    @Test
    fun `phone and tablet copy match exact wording in English and Chinese and clear when relay returns`() {
        val state = HostUiState(
            id = "h1",
            name = "Mac Studio",
            linkVisual = HostLinkVisual.Failed,
            usesKettuRelay = false,
            officialRelayActive = false,
            directAddresses = lan,
            hasUsableRelay = false,
            failureReason = ConnectionFailure.DIRECT_UNREACHABLE,
        )

        YuyuStrings.currentLocale = "en"
        assertEquals(
            "Its relay is off, so your phone needs to be on the same Wi-Fi.",
            directOnlyHomeHint(state, isTablet = false),
        )
        assertEquals(
            "Its relay is off, so this device needs to be on the same Wi-Fi.",
            directOnlyHomeHint(state, isTablet = true),
        )
        assertEquals(
            "Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
            directOnlyHostPageHint(state, isTablet = false),
        )
        assertEquals(
            "Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.",
            directOnlyHostPageHint(state, isTablet = true),
        )

        YuyuStrings.currentLocale = "zh-Hans"
        assertEquals(
            "它没开中继，手机要和它在同一个 Wi-Fi。",
            directOnlyHomeHint(state, isTablet = false),
        )
        assertEquals(
            "它没开中继，这台设备要和它在同一个 Wi-Fi。",
            directOnlyHomeHint(state, isTablet = true),
        )
        assertEquals(
            "它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。",
            directOnlyHostPageHint(state, isTablet = false),
        )
        assertEquals(
            "它没开中继，这台设备要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。",
            directOnlyHostPageHint(state, isTablet = true),
        )

        // Clears once reconnected or relay turns back on
        assertNull(directOnlyHomeHint(state.copy(linkVisual = HostLinkVisual.Online), isTablet = false))
        assertNull(directOnlyHostPageHint(state.copy(usesKettuRelay = true, hasUsableRelay = true), isTablet = false))
    }
}
