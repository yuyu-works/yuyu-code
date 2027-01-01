package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionFailure
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class CardHomeDirectOnlyTest {
    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun `home unreachable card adds Wi-Fi hint only for direct-only hosts and leaves other cases unchanged`() {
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
        val phoneGrouped = cardHomeOfflineCopy(directOnly, grouped = true, isTablet = false)
        assertEquals("连不上这台电脑", phoneGrouped.headline)
        assertEquals("它没开中继，手机要和它在同一个 Wi-Fi。", phoneGrouped.detail)

        val tabletUngrouped = cardHomeOfflineCopy(directOnly, grouped = false, isTablet = true)
        assertEquals("Mac Studio · 连不上这台电脑", tabletUngrouped.headline)
        assertEquals("它没开中继，这台设备要和它在同一个 Wi-Fi。", tabletUngrouped.detail)

        YuyuStrings.currentLocale = "en"
        val enPhone = cardHomeOfflineCopy(directOnly, grouped = true, isTablet = false)
        assertEquals("Can’t connect to this computer", enPhone.headline)
        assertEquals("Its relay is off, so your phone needs to be on the same Wi-Fi.", enPhone.detail)

        // Official relay on, missing fields, connecting, and removed all stay single-line
        assertNull(cardHomeOfflineCopy(directOnly.copy(usesKettuRelay = true, hasUsableRelay = true), grouped = true, isTablet = false).detail)
        assertNull(cardHomeOfflineCopy(directOnly.copy(hasUsableRelay = null), grouped = true, isTablet = false).detail)
        assertNull(cardHomeOfflineCopy(directOnly.copy(linkVisual = HostLinkVisual.Connecting), grouped = true, isTablet = false).detail)
        assertNull(cardHomeOfflineCopy(directOnly.copy(closingReason = ClosingReason.REMOVED), grouped = true, isTablet = false).detail)
    }
}
