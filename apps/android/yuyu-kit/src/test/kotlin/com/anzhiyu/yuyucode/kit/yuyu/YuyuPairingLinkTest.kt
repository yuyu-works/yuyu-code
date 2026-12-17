package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.remote.PairingCode
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class YuyuPairingLinkTest {

    @Test
    fun `the app's pairing link stands for the pairing page with the same code`() {
        val code = "eyJob3N0IjoiYWJjIn0.a%2Fb"
        assertEquals("https://${YuyuBrand.HOST}/pair#$code", YuyuPairingLink.page("yuyu", "pairing", code))
        assertEquals("${PairingCode.PAGE}#$code", YuyuPairingLink.page("yuyu", "pairing", code))
    }

    @Test
    fun `a link without a code stands for the page alone, which opens the scanner`() {
        assertEquals(PairingCode.PAGE, YuyuPairingLink.page("yuyu", "pairing", null))
        assertEquals(PairingCode.PAGE, YuyuPairingLink.page("yuyu", "pairing", ""))
    }

    @Test
    fun `the app's other links are not pairing`() {
        // yuyu://pair is the shortcut to the scanner, which ExternalNavigationPlan takes.
        assertNull(YuyuPairingLink.page("yuyu", "pair", "c"))
        assertNull(YuyuPairingLink.page("yuyu", "session", "c"))
        assertNull(YuyuPairingLink.page("yuyu", null, "c"))
        // The host must match exactly, as on iOS.
        assertNull(YuyuPairingLink.page("yuyu", "Pairing", "c"))
        assertNull(YuyuPairingLink.page("yuyu", "pairing.example", "c"))
    }

    @Test
    fun `only the app's own scheme starts pairing`() {
        // App content can hold kettu:// links, which the app follows itself.
        assertNull(YuyuPairingLink.page("kettu", "pairing", "c"))
        assertNull(YuyuPairingLink.page("https", "pairing", "c"))
        assertNull(YuyuPairingLink.page(null, "pairing", "c"))
        assertEquals("${PairingCode.PAGE}#c", YuyuPairingLink.page("YUYU", "pairing", "c"))
    }
}
