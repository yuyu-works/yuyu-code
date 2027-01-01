package com.anzhiyu.yuyucode.android.ui.tasks

import android.app.Application
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.task
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.robolectric.shadows.ShadowDialog
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Buttons of a round that is over, tapped on the task's page. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TaskStepMovedTest {
    private val moved = "This step has changed"

    /** The one step hands in its work for review again and again; only the round differs. */
    private fun task(round: Int, withDocument: Boolean = false): String {
        val doc = if (withDocument) ""","document":{"artifactId":"art-1","version":1,"title":"Plan doc"}""" else ""
        return """{"id":"t-1","projectPath":"/work","title":"Ship it","workflowId":"wf",
        "workflowName":"Flow","status":"running","needsYou":true,"createdAt":1,"updatedAt":$round,"from":null,
        "steps":[{"id":"plan","name":"Plan","state":"needs_you","rounds":$round}],
        "text":"Ship it","workflowHash":"h","workflow":{"name":"Flow","steps":[{"id":"plan","name":"Plan"}]},
        "rounds":[{"id":"r$round","stepId":"plan","n":$round,"state":"reviewing","note":"Draft $round"$doc}],
        "needs":[{"kind":"review","stepId":"plan","roundId":"r$round"}]}"""
    }

    private fun LargeTextAndNarrowLayoutTest.Scene.hasWords(words: String): Boolean =
        textNodes().values.any { words in it.layoutInput.text.text }

    private fun LargeTextAndNarrowLayoutTest.Scene.shows(round: Int): Boolean = hasWords("Draft $round")

    private fun LargeTextAndNarrowLayoutTest.Scene.approve() = clickableAncestor(findTextNode("Approve").first)

    private fun LargeTextAndNarrowLayoutTest.Scene.click() =
        assertTrue(approve().config[SemanticsActions.OnClick].action!!.invoke())

    private fun FixtureChannel.reviews() = recorded.filter { it.method == "tasks.review" }
        .map { it.params.getValue("roundId").jsonPrimitive.content }

    private fun onFirstRound(check: LargeTextAndNarrowLayoutTest.Scene.(AppModel, FixtureChannel) -> Unit) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = (host.channel as FixtureChannel).respondJson("tasks.get", task(1))
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                TaskScreen(app, host, TaskRef(host.id, "t-1"), onBack = {}, onNavigate = {})
            }) {
                settle { shows(1) && approve().config.getOrNull(SemanticsProperties.Disabled) == null }
                check(app, channel)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun anOldApproveSaysTheStepChangedAndNeverReachesTheNextRound() = onFirstRound { app, channel ->
        channel.respondJson("tasks.get", task(2))
        click()
        settle { shows(2) }
        assertEquals(moved, app.state.value.toast?.message)
        assertEquals(emptyList<String>(), channel.reviews())
    }

    @Test
    fun aComputerThatTurnsTheAnswerDownForAnOldRoundIsPutInTheSameWords() = onFirstRound { app, channel ->
        channel.handle("tasks.review") {
            channel.respondJson("tasks.get", task(2))
            throw HostRpcException("conflict", "This step waits for no review")
        }
        click()
        settle { shows(2) }
        assertEquals(moved, app.state.value.toast?.message)
        assertEquals(listOf("r1"), channel.reviews())
    }

    @Test
    fun aTapThatLandsAsTheRoundChangesIsNotDroppedInSilence() = onFirstRound { app, channel ->
        channel.respondJson("tasks.get", task(2))
        assertTrue(
            channel.tryEmitEvent("task.changed", buildJsonObject { put("task", YuyuJson.parseToJsonElement(task(2))) }),
        )
        repeat(4) { if (!shows(2)) draw() }
        assertTrue(shows(2))
        val button = approve()
        val at = button.boundsInRoot.center
        val now = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(now, now, action, at.x, at.y, 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            (button.root as View).dispatchTouchEvent(event)
            event.recycle()
        }
        draw()
        assertEquals(moved, app.state.value.toast?.message)
        assertEquals(emptyList<String>(), channel.reviews())
    }

    private fun onDocumentReview(check: LargeTextAndNarrowLayoutTest.Scene.(AppModel, FixtureChannel) -> Unit) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = (host.channel as FixtureChannel)
                .respondJson("tasks.get", task(1, withDocument = true))
                .respondJson("artifacts.read", """{"title":"Plan doc","version":1,"html":"# Plan body"}""")
                .respondJson("artifacts.comments", "[]")
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                TaskDocumentScreen(app, host, TaskRef(host.id, "t-1"), roundId = "r1", onBack = {}, onNavigate = {})
            }) {
                settle { hasText("Plan doc") && approve().config.getOrNull(SemanticsProperties.Disabled) == null }
                check(app, channel)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun aRefusalWhileTheStepStillWaitsKeepsTheComputersWords() = runBlocking {
        val shown = HostClient(FixtureChannel().respondJson("tasks.get", task(1))).task("t-1")
        val refused = HostRpcException("conflict", "The worktree changed")
        assertFalse(taskStepMoved(refused, shown.needs.single()) { shown })
        assertFalse(taskStepMoved(HostRpcException("not_found", "Task not found"), shown.needs.single()) { null })
    }

    @Test
    fun approvingADeletedTaskEntersGoneWithoutMovedToastOrDialog() = onFirstRound { app, channel ->
        channel.fail("tasks.get", "not_found", "Task not found")
        click()
        settle { hasText("This workflow is gone") }
        assertNull(app.state.value.toast)
        assertTrue(ShadowDialog.getLatestDialog()?.isShowing != true)
    }

    @Test
    fun documentReviewForADeletedTaskClearsReviewButtonsAndShowsReason() = onDocumentReview { app, channel ->
        channel.fail("tasks.get", "not_found", "Task not found")
        click()
        settle { !hasText("Approve") && hasText("Task not found") }
        assertFalse(hasText("Send back"))
        assertEquals("Task not found", app.state.value.toast?.message)
    }

    @Test
    fun documentReviewKeepsContentAndButtonsOnDisconnect() = onDocumentReview { app, channel ->
        channel.fail("tasks.get", "host_restarted", "Connection lost")
        click()
        settle { app.state.value.toast?.message == "Connection lost" }
        assertTrue(hasText("Plan doc"))
        assertTrue(hasText("Approve"))
        assertTrue(hasText("Send back"))
    }
}
