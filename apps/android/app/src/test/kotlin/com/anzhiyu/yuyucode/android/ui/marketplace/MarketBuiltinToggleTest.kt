package com.anzhiyu.yuyucode.android.ui.marketplace

import android.app.Application
import android.content.ContextWrapper
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.util.TypedValue
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.theme.LocalYuyuAppIcon
import com.anzhiyu.yuyucode.android.theme.previewDrawableRes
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
    // Only the decorative app icon is missing from the manifest-free test environment.
    @Suppress("DEPRECATION")
    private class TileResources(base: Resources, private val icon: Int) :
        Resources(base.assets, base.displayMetrics, base.configuration) {
        override fun getValue(id: Int, outValue: TypedValue, resolveRefs: Boolean) {
            if (id != icon) return super.getValue(id, outValue, resolveRefs)
            outValue.type = TypedValue.TYPE_STRING
            outValue.resourceId = id
            outValue.string = "res/drawable/icon.png"
        }

        override fun getDrawable(id: Int, theme: Resources.Theme?): Drawable =
            if (id == icon) BitmapDrawable(this, Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888))
            else super.getDrawable(id, theme)
    }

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
                val base = LocalContext.current
                val icon = LocalYuyuAppIcon.current.previewDrawableRes()
                val context = remember(base, icon) {
                    object : ContextWrapper(base) {
                        private val tileResources = TileResources(base.resources, icon)
                        override fun getResources(): Resources = tileResources
                    }
                }
                CompositionLocalProvider(LocalContext provides context) {
                    MarketBuiltinScreen(app, host, onBack = {}, onNavigate = {})
                }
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
