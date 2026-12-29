package com.anzhiyu.yuyucode.android.ui.marketplace

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MarketBuiltinToggleTest {
    @Test
    fun switchingOneSkillPreservesChangesOnTheComputer() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val writes = mutableListOf<List<String>>()
        val channel = FixtureChannel()
            .respondJson("settings.get", """{"marketplace":{"disabledBuiltinSkills":["previous"]}}""")
            .respondJson("mcp.status", """{"servers":[]}""")
            .respondJson("market.builtinSkills", """{"skills":[{"name":"second"}]}""")
            .handle("settings.update") { params ->
                val patch = params.getValue("patch").jsonObject
                val disabled = patch.getValue("marketplace").jsonObject.getValue("disabledBuiltinSkills").jsonArray
                writes.add(disabled.map { it.jsonPrimitive.content })
                patch
            }
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
            channel, deviceCache = null, app = app, dispatcher = Dispatchers.Unconfined,
        )
        try {
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                MarketBuiltinScreen(app, host, onBack = {}, onNavigate = {})
            }) {
                fun toggle() {
                    val row = allNodes().single { it.config.getOrNull(SemanticsProperties.ToggleableState) != null }
                    assertTrue(row.config[SemanticsActions.OnClick].action!!.invoke())
                    settle()
                }
                channel.respondJson("settings.get", """{"marketplace":{"disabledBuiltinSkills":["first"]}}""")
                toggle()
                assertEquals(listOf("first", "second"), writes.single())

                channel.respondJson("settings.get", """{"marketplace":{"disabledBuiltinSkills":["second","third"]}}""")
                toggle()
                assertEquals(listOf("third"), writes.last())
                channel.fail("settings.get", "offline")
                toggle()
                assertEquals(2, writes.size)
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
