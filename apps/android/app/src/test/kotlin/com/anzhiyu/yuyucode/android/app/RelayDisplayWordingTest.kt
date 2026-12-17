package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.home.compactHeaderConnection
import com.anzhiyu.yuyucode.android.ui.main.pickerConnection
import com.anzhiyu.yuyucode.android.ui.main.shouldShowInlineAddComputerAction
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.ListedRegion
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService

class RelayDisplayWordingTest {

    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun `direct connections render Local network across RelayDisplay, picker, and Home header`() {
        YuyuStrings.currentLocale = "en"
        val directHost = HostUiState(
            id = "h1",
            name = "MacBook Pro",
            linkVisual = HostLinkVisual.Online,
            reach = HostReach.Direct(DirectAddress("192.168.1.20", 47821)),
            usesKettuRelay = false,
        )

        assertEquals("Local network", RelayDisplay.formatHostRoutePill(directHost)?.label)
        assertEquals("Local network", RelayDisplay.formatHostListConnectionLine(directHost))
        assertEquals("Local network", RelayDisplay.formatHostDetailCurrentRoute(directHost))
        assertEquals("Local network", RelayDisplay.formatHostReachShort(directHost))
        assertEquals("Local network", RelayDisplay.formatHostReachLabel(directHost))
        assertEquals("Local network / VPN", RelayDisplay.formatHostAvailablePaths(directHost))
        assertEquals(
            "Local network",
            RelayDisplay.formatConnectionHostRoute(directHost, officialRelayOn = true, signedIn = true).detail,
        )
        assertEquals("Local network", directHost.pickerConnection())
        assertEquals("Local network", directHost.compactHeaderConnection())
    }

    @Test
    fun `official relay renders Official relay with localized region and never duplicates generic label`() {
        YuyuStrings.currentLocale = "en"
        val tokyoOrigin = "https://jp-tyo.relay.kettu.sh"
        val snapshot = RelayRegionService.Snapshot(
            regions = listOf(
                ListedRegion(
                    id = "jp-tyo",
                    name = "Tokyo",
                    names = mapOf("en" to "Tokyo", "zh-CN" to "东京"),
                    origin = tokyoOrigin,
                ),
            ),
        )
        val relayedHost = HostUiState(
            id = "h2",
            name = "Mac Studio",
            linkVisual = HostLinkVisual.Online,
            reach = HostReach.Relay(origin = tokyoOrigin, region = "jp-tyo"),
            usesKettuRelay = true,
        )

        assertEquals("Official relay · Tokyo", relayedHost.pickerConnection(snapshot, Relay.MAIN))
        assertEquals("Official relay · Tokyo", relayedHost.compactHeaderConnection(snapshot, Relay.MAIN))
        assertEquals("Official relay · Tokyo", RelayDisplay.formatHostReachLabel(relayedHost, snapshot, Relay.MAIN))

        val unknownRegionHost = relayedHost.copy(
            reach = HostReach.Relay(origin = "https://198.51.100.10:24443", region = "node-abc12345"),
        )
        assertEquals("Official relay", unknownRegionHost.pickerConnection(RelayRegionService.Snapshot(), Relay.MAIN))
        assertEquals("Official relay", unknownRegionHost.compactHeaderConnection(RelayRegionService.Snapshot(), Relay.MAIN))
    }

    @Test
    fun `outdated computer shows Update Kettu to connect and inline Add a computer shows for 0 or 1 host`() {
        YuyuStrings.currentLocale = "en"
        val outdatedHost = HostUiState(
            id = "h3",
            name = "Old Mac",
            linkVisual = HostLinkVisual.Failed,
            closingReason = ClosingReason.UPDATE_HOST,
        )
        assertEquals("Update Yuyu Code to connect", outdatedHost.pickerConnection())

        assertTrue(shouldShowInlineAddComputerAction(0))
        assertTrue(shouldShowInlineAddComputerAction(1))
        assertFalse(shouldShowInlineAddComputerAction(2))
    }
}
