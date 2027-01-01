package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionFailure
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class HostDashboardDirectOnlyTest {
    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun `computer page offline banner shows long Wi-Fi and firewall hint only for direct-only unreachable hosts`() {
        val directOnly = HostUiState(
            id = "h1",
            name = "Mac Studio",
            linkVisual = HostLinkVisual.Failed,
            usesKettuRelay = false,
            officialRelayActive = false,
            directAddresses = listOf(DirectAddress("192.168.1.20", 47821)),
            hasUsableRelay = false,
            failureReason = ConnectionFailure.DIRECT_UNREACHABLE,
        )

        YuyuStrings.currentLocale = "zh-Hans"
        val zhPhone = hostDashboardOfflineBannerText(directOnly, isTablet = false)
        assertTrue(
            zhPhone.startsWith(
                "它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。\n",
            ),
        )
        val zhTablet = hostDashboardOfflineBannerText(directOnly, isTablet = true)
        assertTrue(
            zhTablet.startsWith(
                "它没开中继，这台设备要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。\n",
            ),
        )

        YuyuStrings.currentLocale = "en"
        val enPhone = hostDashboardOfflineBannerText(directOnly, isTablet = false)
        assertTrue(
            enPhone.startsWith(
                "Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.\n",
            ),
        )
        val enTablet = hostDashboardOfflineBannerText(directOnly, isTablet = true)
        assertTrue(
            enTablet.startsWith(
                "Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.\n",
            ),
        )

        // Removed host keeps its own closing notice unchanged
        val removed = hostDashboardOfflineBannerText(
            directOnly.copy(closingReason = ClosingReason.REMOVED),
            isTablet = false,
        )
        assertTrue(removed.startsWith("Removed on this computer\n"))
        assertFalse(removed.contains("firewall"))

        // Missing relay state falls back to existing displayNotice unchanged
        val unknown = hostDashboardOfflineBannerText(
            directOnly.copy(hasUsableRelay = null),
            isTablet = false,
        )
        assertEquals(
            "Can't reach this computer on your local network\nYou can still read saved sessions. Management actions wait until Mac Studio is back.",
            unknown,
        )
    }
}
