package com.anzhiyu.yuyucode.android.ui.files

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
class FileViewerRetryTest {

    @Test
    fun failedFileReadShowsRetryDisablesWhileOfflineAndDisplaysContentOnRetrySuccess() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val channel = FixtureChannel()
            .fail("files.read", "timeout", "Read timed out")
            .respond("git.status", JsonNull)
            .respond("git.changes", buildJsonArray {})
            .respond("git.fileDiff", JsonNull)
        var app: AppModel? = null
        var host: HostModel? = null
        try {
            val createdApp = AppModel(RuntimeEnvironment.getApplication())
            app = createdApp
            createdApp.setRelayEnabled(false)
            val createdHost = HostModel(
                knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 0x51 }),
                channel = channel,
                deviceCache = null,
                dispatcher = Dispatchers.Unconfined,
            )
            host = createdHost

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                FileViewerScreen(
                    app = createdApp,
                    host = createdHost,
                    projectPath = "/work",
                    filePath = "notes.txt",
                    onBack = {},
                    onNavigate = {},
                )
            }) {
                // 1. Initial read failure shows the error and an enabled Try again button while online.
                settle { hasText("Read timed out") && hasText("Try again") }
                val onlineRetry = clickableAncestor(findTextNode("Try again").first)
                assertNull(onlineRetry.config.getOrNull(SemanticsProperties.Disabled))
                assertEquals(1, channel.recorded.count { it.method == "files.read" })

                // 2. When the host goes offline, Try again becomes disabled.
                createdHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
                settle {
                    clickableAncestor(findTextNode("Try again").first)
                        .config.getOrNull(SemanticsProperties.Disabled) != null
                }
                assertNotNull(
                    clickableAncestor(findTextNode("Try again").first)
                        .config.getOrNull(SemanticsProperties.Disabled),
                )

                // 3. Coming back online re-enables Try again; clicking reloads and shows the file content.
                channel.respondJson(
                    "files.read",
                    """{"kind":"text","size":12,"text":"Hello world!","editable":true,"version":"v1"}""",
                )
                createdHost.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
                settle {
                    clickableAncestor(findTextNode("Try again").first)
                        .config.getOrNull(SemanticsProperties.Disabled) == null
                }
                assertTrue(
                    clickableAncestor(findTextNode("Try again").first)
                        .config[SemanticsActions.OnClick].action!!.invoke(),
                )
                settle { hasText("Hello world!") }
                assertFalse(hasText("Read timed out"))
                assertFalse(hasText("Try again"))
                assertEquals(2, channel.recorded.count { it.method == "files.read" })
            }
        } finally {
            host?.stop()
            app?.let { createdApp ->
                createdApp.state.value.hosts.forEach { it.stop() }
                runCatching {
                    val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                    (scopeField.get(createdApp) as CoroutineScope).cancel()
                }
            }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
