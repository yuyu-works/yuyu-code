package com.anzhiyu.yuyucode.android.ui.files

import android.app.Application
import android.content.res.Resources
import android.view.ViewGroup
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [FileEditorReloadTest.DialogResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FileEditorReloadTest {
    // Compose reads these window titles even when the test has no manifest.
    @Implements(Resources::class)
    class DialogResources {
        @RealObject lateinit var resources: Resources

        @Implementation
        protected fun getString(id: Int): String = when (id) {
            androidx.compose.material3.R.string.m3c_dialog -> "Dialog"
            androidx.compose.ui.R.string.default_popup_window_title -> "Popup"
            else -> resources.getText(id).toString()
        }
    }

    @Test
    fun recreatingANewFileAfterReloadRetainsTheComputerTextAndVersion() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val channel = FixtureChannel()
            .fail("files.write", "conflict")
            .respondJson("files.read", """{"kind":"text","size":8,"text":"computer","editable":true,"version":"newer"}""")
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 }),
            channel, deviceCache = null, app = app, dispatcher = Dispatchers.Unconfined,
        )
        val visible = mutableStateOf(true)
        val draftId = FileEditorDraftStore.newDraftId()
        try {
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val holder = rememberSaveableStateHolder()
                if (visible.value) holder.SaveableStateProvider("new-file") {
                    FileEditorScreen(
                        app, host, "/p", "work.txt", "", EMPTY_FILE_VERSION, draftId = draftId,
                        onSaved = { _, _, _ -> }, onDismiss = {},
                    )
                }
            }) {
                fun text() = editor().config[SemanticsProperties.EditableText].text
                fun save(value: String) {
                    assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString(value)))
                    settle { text() == value }
                    assertTrue(assertButtonOnScreen("Save").config[SemanticsActions.OnClick].action!!.invoke())
                    settle()
                }
                fun recreate() {
                    visible.value = false
                    settle()
                    visible.value = true
                    settle()
                }
                save("phone")
                val window = requireNotNull(ShadowDialog.getLatestDialog()?.window).decorView as ViewGroup
                val dialog = LargeTextAndNarrowLayoutTest.Scene(window, 411, 891, BroadcastFrameClock())
                val label = dialog.allNodes().single { node ->
                    node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Reload" } == true
                }
                assertTrue(dialog.clickableAncestor(label).config[SemanticsActions.OnClick].action!!.invoke())
                settle { text() == "computer" && hasText("Save") }
                recreate()
                assertEquals("computer", text())
                assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("next")))
                settle { text() == "next" }
                recreate()
                assertEquals("next", text())
                channel.respondJson("files.write", """{"version":"saved","size":5}""")
                save("final")
                settle { hasText("Save") }
                val write = channel.recorded.last { it.method == "files.write" }
                assertEquals(JsonPrimitive("newer"), write.params["version"])
                assertEquals(0L, app.fileEditorDrafts.totalBytes())
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
