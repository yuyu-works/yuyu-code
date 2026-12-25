package com.anzhiyu.yuyucode.android.ui.remotedesktop

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.RelayDisplay
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostStatus
import com.anzhiyu.yuyucode.kit.remote.RelayRoutingMode

/** The computer page says how Remote Desktop connects only when the computer allows remote control. */
class RemoteDesktopPathTextTest {

    private val route = RelayDisplay.HostDetailRouteStatus(
        activeLabel = "Direct",
        primaryLabel = null,
        activeRank = null,
        isFallback = false,
        fallbackReason = null,
        effectiveMode = RelayRoutingMode.AUTO,
        rdAllowed = true,
        rdStatusText = "Direct",
        normalPreviewText = "",
        rdPreviewText = "",
    )

    private fun status(enabled: Boolean) = RemoteDesktopHostStatus.fromJson(
        buildJsonObject {
            put("supported", true)
            put("installed", true)
            put("enabled", enabled)
        },
    )

    @Test
    fun `the path shows only while remote control is allowed`() {
        assertEquals("Direct", remoteDesktopPathText(route, status(enabled = true)))
        assertNull(remoteDesktopPathText(route, status(enabled = false)))
        assertNull(remoteDesktopPathText(route, null))
    }
}
