package com.anzhiyu.yuyucode.android.ui.files

import android.app.Application
import androidx.compose.runtime.Composable
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.FileContent
import com.anzhiyu.yuyucode.kit.model.FileList
import com.anzhiyu.yuyucode.kit.model.MediaFile
import com.anzhiyu.yuyucode.kit.model.MediaKind
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.encodeToJsonElement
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
class FilesOfflineRetryTest {
    private fun withHostScene(
        channel: FixtureChannel,
        content: @Composable (AppModel, HostModel) -> Unit,
        verify: LargeTextAndNarrowLayoutTest.Scene.(HostModel) -> Unit,
    ) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        var app: AppModel? = null
        var host: HostModel? = null
        try {
            val createdApp = AppModel(RuntimeEnvironment.getApplication())
            app = createdApp
            createdApp.setRelayEnabled(false)
            val createdHost = HostModel(
                knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 0x61 }),
                channel = channel,
                deviceCache = null,
                dispatcher = Dispatchers.Unconfined,
            )
            host = createdHost
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                content(createdApp, createdHost)
            }) {
                verify(createdHost)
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

    private fun LargeTextAndNarrowLayoutTest.Scene.assertTryAgainFollowsConnection(host: HostModel) {
        fun retryButton() = clickableAncestor(findTextNode("Try again").first)

        assertNull(retryButton().config.getOrNull(SemanticsProperties.Disabled))

        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
        settle { retryButton().config.getOrNull(SemanticsProperties.Disabled) != null }
        assertNotNull(retryButton().config.getOrNull(SemanticsProperties.Disabled))

        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        settle { retryButton().config.getOrNull(SemanticsProperties.Disabled) == null }
        assertNull(retryButton().config.getOrNull(SemanticsProperties.Disabled))
    }

    @Test
    fun directoryLoadRetryDisablesOfflineAndReenablesOnline() {
        val channel = FixtureChannel()
            .fail("files.list", "timeout", "List timed out")
        withHostScene(
            channel = channel,
            content = { app, host ->
                FilesPanelScreen(app = app, host = host, projectPath = "/work", onBack = {}, onNavigate = {})
            },
        ) { host ->
            settle { hasText("List timed out") && hasText("Try again") }
            assertTryAgainFollowsConnection(host)
        }
    }

    @Test
    fun contentSearchRetryDisablesOfflineAndReenablesOnline() {
        val channel = FixtureChannel()
            .respond("files.list", YuyuJson.encodeToJsonElement(FileList(paths = listOf("notes.txt"))))
            .respond("git.status", JsonNull)
            .respond("git.changes", buildJsonArray {})
            .fail("files.search", "timeout", "Search timed out")
        withHostScene(
            channel = channel,
            content = { app, host ->
                FilesPanelScreen(app = app, host = host, projectPath = "/work", onBack = {}, onNavigate = {})
            },
        ) { host ->
            settle { hasText("notes.txt") }
            assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("?needle")))
            settle { hasText("Search timed out") && hasText("Try again") }
            assertTryAgainFollowsConnection(host)
        }
    }

    @Test
    fun mediaPreviewRetryDisablesOfflineAndReenablesOnline() {
        val channel = FixtureChannel()
            .respond(
                "files.read",
                YuyuJson.encodeToJsonElement<FileContent>(
                    FileContent.Media(
                        path = "clip.mp4",
                        media = MediaFile(name = "clip.mp4", kind = MediaKind.VIDEO, mimeType = "video/mp4", size = 1024),
                    ),
                ),
            )
            .fail("file.read", "timeout", "Media timed out")
            .respond("git.status", JsonNull)
            .respond("git.changes", buildJsonArray {})
            .respond("git.fileDiff", JsonNull)
        withHostScene(
            channel = channel,
            content = { app, host ->
                FileViewerScreen(
                    app = app,
                    host = host,
                    projectPath = "/work",
                    filePath = "clip.mp4",
                    onBack = {},
                    onNavigate = {},
                )
            },
        ) { host ->
            settle { hasText("clip.mp4") && hasText("Try again") }
            assertTryAgainFollowsConnection(host)
        }
    }

    @Test
    fun mediaPreviewDownloadDisablesOfflineWithReasonAndReenablesOnline() {
        val channel = FixtureChannel()
            .respond(
                "files.read",
                YuyuJson.encodeToJsonElement<FileContent>(
                    FileContent.Media(
                        path = "clip.mp4",
                        media = MediaFile(name = "clip.mp4", kind = MediaKind.VIDEO, mimeType = "video/mp4", size = 1024),
                    ),
                ),
            )
            .fail("file.read", "timeout", "Media timed out")
            .respond("git.status", JsonNull)
            .respond("git.changes", buildJsonArray {})
            .respond("git.fileDiff", JsonNull)
        withHostScene(
            channel = channel,
            content = { app, host ->
                FileViewerScreen(
                    app = app,
                    host = host,
                    projectPath = "/work",
                    filePath = "clip.mp4",
                    onBack = {},
                    onNavigate = {},
                )
            },
        ) { host ->
            settle { hasText("clip.mp4") && hasText("Download / Open") }
            fun downloadButton() = clickableAncestor(findTextNode("Download / Open").first)

            assertNull(downloadButton().config.getOrNull(SemanticsProperties.Disabled))
            assertFalse(hasText("Computer is offline"))

            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
            settle { downloadButton().config.getOrNull(SemanticsProperties.Disabled) != null }
            assertNotNull(downloadButton().config.getOrNull(SemanticsProperties.Disabled))
            assertTrue(hasText("Computer is offline"))

            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            settle { downloadButton().config.getOrNull(SemanticsProperties.Disabled) == null }
            assertNull(downloadButton().config.getOrNull(SemanticsProperties.Disabled))
            assertFalse(hasText("Computer is offline"))
        }
    }

    @Test
    fun mediaPreviewShowsFileChangedMessageWhenFileChangesMidDownload() {
        for ((name, kind, mime) in listOf(
            Triple("clip.mp4", MediaKind.VIDEO, "video/mp4"),
            Triple("note.m4a", MediaKind.AUDIO, "audio/mp4"),
        )) {
            val channel = FixtureChannel()
                .respond(
                    "files.read",
                    YuyuJson.encodeToJsonElement<FileContent>(
                        FileContent.Media(
                            path = name,
                            media = MediaFile(name = name, kind = kind, mimeType = mime, size = 1024),
                        ),
                    ),
                )
                .fail("file.read", "conflict", "changed")
                .respond("git.status", JsonNull)
                .respond("git.changes", buildJsonArray {})
                .respond("git.fileDiff", JsonNull)
            withHostScene(
                channel = channel,
                content = { app, host ->
                    FileViewerScreen(
                        app = app,
                        host = host,
                        projectPath = "/work",
                        filePath = name,
                        onBack = {},
                        onNavigate = {},
                    )
                },
            ) {
                settle { hasText(name) && hasText("The file changed during download. Try again.") }
                assertTrue(hasText("The file changed during download. Try again."))
                assertFalse(hasText("Download failed"))
            }
        }
    }
}
