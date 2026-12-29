package com.anzhiyu.yuyucode.android.ui.artifacts

import android.app.Application
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.PERSONAL_AGENT_V1_FEATURE
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ArtifactShareRetryTest {
    @Test
    fun pageKeepsTheShareButtonAfterAStatusTimeout() = checkShareButton(visible = true)

    @Test
    fun explicitRefusalStillBlocksSharing() = checkShareButton(visible = false, error = "forbidden")

    @Test
    fun unknownTypesCannotRetrySharing() = checkShareButton(visible = false, extra = ""","type":"future"""")

    @Test
    fun deletedPagesCannotRetrySharing() = checkShareButton(visible = false, extra = ""","deletedAt":1""")

    @Test
    fun readOnlyPagesCannotRetrySharing() = checkShareButton(visible = false, proxy = true)

    private fun checkShareButton(
        visible: Boolean, error: String = "timeout", extra: String = "", proxy: Boolean = false,
    ) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val channel = FixtureChannel(features = if (proxy) setOf(PERSONAL_AGENT_V1_FEATURE) else emptySet())
            .respondJson("artifacts.list", """[{"id":"art","title":"Page","project":"/p"$extra}]""")
            .respondJson("host.info", """{"sharing":true}""")
            .fail("artifacts.read", "offline")
            .fail("sharing.status", error)
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
            channel, deviceCache = null, app = app, dispatcher = Dispatchers.Unconfined,
        )
        try {
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                ArtifactViewerScreen(
                    app, host, "art", sourceHostId = if (proxy) "source" else null, onBack = {}, onNavigate = {},
                )
            }) {
                assertEquals(if (proxy) 0 else 1, channel.recorded.count { it.method == "sharing.status" })
                assertEquals(visible, allNodes().any {
                    it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Share") == true
                })
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
