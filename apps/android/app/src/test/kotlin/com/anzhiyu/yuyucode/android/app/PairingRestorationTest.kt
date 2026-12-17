package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.encodeToString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class PairingRestorationTest {
    @Test
    fun `a back stack from an older build cannot replay an external pairing code`() {
        val scan = """{"type":"sh.kettu.android.app.AppRoute.Pairing"}"""
        val saved = """{"type":"sh.kettu.android.app.AppRoute.Pairing","initialLink":"K7M9-P4X2"}"""
        val restored = YuyuJson.decodeFromString<AppRoute>(saved)

        assertEquals(scan, YuyuJson.encodeToString<AppRoute>(restored))
    }
}
