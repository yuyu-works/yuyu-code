package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.expandWaitingRequestEntries
import com.anzhiyu.yuyucode.android.ui.files.FileEditorReloadTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest.Scene
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.OpenRequests
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [FileEditorReloadTest.DialogResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class OverviewAnswerMenuTest {
    private fun Scene.press(text: String) {
        val label = allNodes().single { node ->
            node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == text } == true
        }
        assertTrue(clickableAncestor(label).config[SemanticsActions.OnClick].action!!.invoke())
    }

    private fun scene(window: ViewGroup) = Scene(window, 411, 891, BroadcastFrameClock())

    @Test fun selectionMenuToDialogUsesOnlyEachSelectedRequestsOwnOption() {
        val fixture = OverviewAnswerBatchTest()
        val machines = fixture.computers
        try {
            val entries = expandWaitingRequestEntries(
                machines.values.map { it.entry.needItem }, emptyMap(),
                RequestStore.Snapshot(asksByKey = machines.values.associate {
                    it.host.id + "/same" to OpenRequests(entries = listOf(YuyuJson.parseToJsonElement(it.raw).jsonObject))
                }),
            )
            val filter = mutableStateOf<String?>(machines.keys.first().id)
            val page = mutableStateOf<OverviewAnswerBatch?>(null)
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val batch = page.value
                if (batch == null) {
                    OverviewSelectionMenu(
                        entries, filter.value, canEdit = false, onEdit = { error("Wrong menu action") },
                        onBatch = { page.value = it }, current = { row -> entries.single { it.id == row.id } },
                        connection = { machines.getValue(it).link }, answerer = { machines.getValue(it).answerer },
                    )
                } else {
                    OverviewAnswerPage(batch, submit = { runBlocking { batch.confirm { true } } }) { page.value = null }
                }
            }) {
                assertFalse(hasText("Select"))
                filter.value = null
                settle { hasText("Select") }
                press("Select")
                settle()
                val popup = WindowInspector.getGlobalWindowViews().filterIsInstance<ViewGroup>()
                    .filter { root -> root.descendants.count { it is RootForTest } == 1 }
                    .map(::scene).single { it.hasText("Answer together…") }
                popup.press("Answer together…")
                settle { hasText("Allow once") }
                val checks = allNodes().filter { it.config.getOrNull(SemanticsProperties.ToggleableState) != null }
                assertEquals(2, checks.size)
                for (check in checks) assertTrue(check.config[SemanticsActions.OnClick].action!!.invoke())
                settle()
                press("Allow once")
                settle()
                assertTrue(machines.values.all { it.writes().isEmpty() })
                val dialog = scene(requireNotNull(ShadowDialog.getLatestDialog()?.window).decorView as ViewGroup)
                assertTrue(dialog.hasText("Allow 2 safe requests once?"))
                dialog.press("Allow once")
                settle()
                for (machine in machines.values) {
                    val expected = if (machine.key.toInt() == 3) emptyList() else listOf(fixture.expected("yes", machine.key))
                    assertEquals(expected, machine.writes())
                }
            }
        } finally {
            fixture.close()
        }
    }
}
