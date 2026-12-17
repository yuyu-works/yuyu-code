package com.anzhiyu.yuyucode.android.app

import kotlinx.serialization.encodeToString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.CommandSource
import com.anzhiyu.yuyucode.kit.model.PluginSource
import com.anzhiyu.yuyucode.kit.model.UsageSource

class SerializedNameCompatibilityTest {
    private inline fun <reified T> assertLegacyJson(expected: String, value: T) {
        assertEquals(expected, YuyuJson.encodeToString<T>(value))
        assertEquals(value, YuyuJson.decodeFromString<T>(expected))
    }

    @Test
    fun `host messages use protocol tags independent of Kotlin class names`() {
        assertLegacyJson<PluginSource>(
            """{"kind":"kettu","id":"sh.kettu.remote-desktop"}""",
            PluginSource.Yuyu("sh.kettu.remote-desktop"),
        )
        assertLegacyJson<CommandSource>("""{"kind":"kettu"}""", CommandSource.Yuyu)
        assertLegacyJson<UsageSource>("\"kettu\"", UsageSource.Yuyu)
    }

    @Test
    fun `saved navigation routes retain their original polymorphic discriminator`() {
        assertLegacyJson<AppRoute>(
            """{"type":"sh.kettu.android.app.AppRoute.Session","ref":{"hostId":"h","sessionId":"s"}}""",
            AppRoute.Session(SessionRef("h", "s")),
        )
        assertLegacyJson<AppRoute>("""{"type":"sh.kettu.android.app.AppRoute.Search"}""", AppRoute.Search)
    }
}
