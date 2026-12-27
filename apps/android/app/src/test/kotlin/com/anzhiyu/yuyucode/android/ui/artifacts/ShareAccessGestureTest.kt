package com.anzhiyu.yuyucode.android.ui.artifacts

import android.app.Application
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.ShareSession
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.PublishedArtifact
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ShareAccessGestureTest {
    @Test
    fun confirmationBlocksOldItemsBeforeComposeDispatchesAnotherCallback() {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        try {
            lateinit var scope: CoroutineScope
            controller.get().setContent { scope = rememberCoroutineScope() }
            val main = shadowOf(Looper.getMainLooper())
            main.idle()
            val input = ShareSession.Input(11, 11, true, 1, true, false)
            for ((action, method) in listOf(
                SharePage.Action.Unpublish to "sharing.unpublish",
                SharePage.Action.Access(ShareAccess.PUBLIC) to "sharing.setAccess",
            )) {
                val answer = CompletableDeferred<JsonObject>()
                val channel = FixtureChannel().respondJson("host.info", """{"sharing":true}""")
                    .respondJson("sharing.refresh", """{"kettu":{"account":{"email":"a@example.invalid"},"offered":true},
                        "published":[{"id":"art","version":11,"url":"https://example.invalid",
                        "publishedAt":0,"access":"code","code":"abcd"}]}""")
                    .handle(method) { answer.await() }
                val session = ShareSession("art", HostClient(channel))
                runBlocking { session.open(input) }
                val held = session.snapshot(input)
                assertEquals("abcd", session.item(held, input)?.code)
                val job = session.submit(scope, action, held, true) { input }
                try {
                    assertNull(session.item(held, input))
                    val during = session.item(session.snapshot(input), input)
                    assertEquals("https://example.invalid", during?.url)
                    assertNull(during?.code)
                    assertEquals(false, during?.canSend)
                    assertEquals(1, channel.recorded.count { it.method == method })
                } finally {
                    job.cancel()
                    main.idle()
                }
            }
        } finally {
            controller.close()
        }
    }

    @Test
    fun fixedXExitAfterHorizontalDragKeepsPrivateAccess() = withControl {
        touch(MotionEvent.ACTION_DOWN, privateCell, 800)
        for (step in 1..14) {
            touch(MotionEvent.ACTION_MOVE, privateCell + (code - privateCell) * (step / 14f), 16)
        }
        // The original 126 px row was left by moving up 110 then 220 px at the same x.
        val outside = code.copy(y = code.y - height * 220 / 126)
        touch(MotionEvent.ACTION_MOVE, code.copy(y = code.y - height * 110 / 126), 16)
        touch(MotionEvent.ACTION_MOVE, outside, 450)
        assertIdle()
        touch(MotionEvent.ACTION_UP, outside)
        assertIdle()
    }

    @Test
    fun releaseOutsideWithoutAnotherMoveCannotChangeAccess() = withControl {
        for (outside in listOf(code.copy(y = code.y + height), code.copy(x = 1f))) {
            touch(MotionEvent.ACTION_DOWN, privateCell)
            touch(MotionEvent.ACTION_MOVE, code)
            touch(MotionEvent.ACTION_UP, outside)
            assertIdle()
        }
    }

    @Test
    fun liftingAPressOutsideWithoutMovingDoesNotClickCode() = withControl {
        touch(MotionEvent.ACTION_DOWN, code)
        touch(MotionEvent.ACTION_UP, code.copy(y = code.y - height))
        assertIdle()
    }

    @Test
    fun crossingPublicOnlyCommitsTheActualReleaseCell() = withControl {
        touch(MotionEvent.ACTION_DOWN, privateCell)
        touch(MotionEvent.ACTION_MOVE, code)
        touch(MotionEvent.ACTION_MOVE, publicCell)
        assertIdle()
        touch(MotionEvent.ACTION_UP, code)
        assertEquals(listOf(ShareAccess.CODE), requests)
        assertEquals(1, writes())
    }

    @Test
    fun publicNeedsAnInsideReleaseAndConfirmation() = withControl {
        touch(MotionEvent.ACTION_DOWN, privateCell)
        touch(MotionEvent.ACTION_MOVE, publicCell)
        touch(MotionEvent.ACTION_UP, publicCell.copy(y = publicCell.y - height))
        assertIdle()
        touch(MotionEvent.ACTION_DOWN, privateCell)
        touch(MotionEvent.ACTION_MOVE, code)
        assertIdle()
        touch(MotionEvent.ACTION_UP, publicCell)
        assertEquals(listOf(ShareAccess.PUBLIC), requests)
        assertEquals(0, writes())
    }

    @Test
    fun verticalScrollDoesNotSelectAccess() = withControl {
        touch(MotionEvent.ACTION_DOWN, code)
        val above = code.copy(y = code.y - height)
        touch(MotionEvent.ACTION_MOVE, above)
        val end = above.copy(y = above.y - height)
        touch(MotionEvent.ACTION_MOVE, end)
        assertTrue(scroll.value > 0)
        touch(MotionEvent.ACTION_MOVE, end.copy(x = publicCell.x))
        touch(MotionEvent.ACTION_UP, end.copy(x = publicCell.x))
        assertIdle()
    }

    @Test
    fun draftDragOnlySelectsInsideOnRelease() = withControl(published = false) {
        touch(MotionEvent.ACTION_DOWN, privateCell)
        touch(MotionEvent.ACTION_MOVE, code)
        touch(MotionEvent.ACTION_UP, code.copy(y = code.y - height))
        assertIdle()
        touch(MotionEvent.ACTION_DOWN, privateCell)
        touch(MotionEvent.ACTION_MOVE, code)
        assertIdle()
        touch(MotionEvent.ACTION_UP, code)
        assertEquals(listOf(ShareAccess.CODE), requests)
        assertEquals(0, writes())
    }

    @Test
    fun accessibleCodeActionSubmitsOnce() = withControl {
        assertTrue(cells[1].config[SemanticsActions.OnClick].action!!.invoke())
        assertEquals(listOf(ShareAccess.CODE), requests)
        assertEquals(1, writes())
    }

    @Test
    fun pressAndDragAcrossAutomaticPublication() = withControl(published = false) {
        for (drag in listOf(false, true)) {
            fun start() {
                touch(MotionEvent.ACTION_DOWN, if (drag) privateCell else code)
                if (drag) touch(MotionEvent.ACTION_MOVE, code)
            }
            show(false)
            start()
            show(true)
            touch(MotionEvent.ACTION_UP, code)
            assertIdle()
            start()
            touch(MotionEvent.ACTION_CANCEL, code)
            assertIdle()
            start()
            assertIdle()
            touch(MotionEvent.ACTION_UP, code)
            assertEquals("Fresh gesture, drag=$drag", listOf(ShareAccess.CODE), requests)
            assertEquals(1, writes())
            requests.clear()
            channel.clearRecorded()
        }
    }

    private class Touch(
        private val root: View,
        val scroll: ScrollState,
        val requests: MutableList<ShareAccess>,
        val channel: FixtureChannel,
        val show: (Boolean) -> Unit,
        val advance: (Long) -> Unit,
    ) {
        private fun tabs(node: SemanticsNode): List<SemanticsNode> =
            if (node.config.getOrNull(SemanticsProperties.Role) == Role.Tab) listOf(node)
            else node.children.flatMap(::tabs)

        val cells = tabs((root as RootForTest).semanticsOwner.unmergedRootSemanticsNode)
            .also { assertEquals(3, it.size) }
        val privateCell = cells[0].boundsInRoot.center
        val code = cells[1].boundsInRoot.center
        val publicCell = cells[2].boundsInRoot.center
        val height = cells[1].boundsInRoot.height
        private var down = 0L

        fun writes() = channel.recorded.count { it.method == "sharing.setAccess" }

        fun assertIdle() {
            assertEquals(emptyList<ShareAccess>(), requests)
            assertEquals(0, writes())
        }

        fun touch(type: Int, point: Offset, delay: Long = 100) {
            val now = SystemClock.uptimeMillis()
            if (type == MotionEvent.ACTION_DOWN) down = now
            val finger = MotionEvent.PointerProperties().apply { toolType = MotionEvent.TOOL_TYPE_FINGER; id = 0 }
            val position = MotionEvent.PointerCoords().apply { x = point.x; y = point.y; pressure = 1f; size = 1f }
            val event = MotionEvent.obtain(down, now, type, 1, arrayOf(finger), arrayOf(position),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
            try { root.dispatchTouchEvent(event) } finally { event.recycle() }
            advance(delay)
        }
    }

    private fun withControl(published: Boolean = true, test: Touch.() -> Unit) {
        val channel = FixtureChannel().respondJson("host.info", """{"sharing":true}""")
            .respondJson("sharing.refresh", """{"kettu":{"account":{"email":"a@example.invalid"},"offered":true},"published":[]}""")
            .respondJson("sharing.setAccess", """{"failed":"network","unchanged":true}""")
        val input = ShareSession.Input(11, 11, true, 1, true, false)
        val session = ShareSession("art", HostClient(channel))
        runBlocking { session.open(input) }
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        // Give each activity its own frames, including the one that replaces a held draft.
        val frames = BroadcastFrameClock()
        val context = Dispatchers.Main.immediate + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            val draft = requireNotNull(session.status)
            val page = PublishedArtifact("art", "https://example.invalid", 11, 1.0, access = ShareAccess.PRIVATE)
            val live = draft.copy(published = listOf(page))
            if (published) session.receive(live)
            val current = mutableStateOf(session.snapshot(input))
            val scroll = ScrollState(0)
            val requests = mutableListOf<ShareAccess>()
            var rendered: ShareSession.ButtonId? = null
            activity.setContent(recomposer) {
                val snapshot = current.value
                rendered = snapshot.id
                val data = SharePageData(
                    "Demo", "Computer", ArtifactKind.WEB, session.page, session.status, 11, null, null,
                    session.doing, snapshot.failed, SharingTarget.KETTU, snapshot.plan, buttonKey = snapshot.id,
                )
                Column(Modifier.verticalScroll(scroll).padding(horizontal = 16.dp)) {
                    Spacer(Modifier.height(160.dp))
                    ShareAccessControl(data, snapshot.plan.selected!!) { action ->
                        requests += (action as SharePage.Action.Access).level
                        if (data.page == null) session.select(action.level)
                        else runBlocking { session.perform(action, snapshot) { input } }
                    }
                    Spacer(Modifier.height(640.dp))
                }
            }
            val window = activity.window.decorView as ViewGroup
            val main = shadowOf(Looper.getMainLooper())
            fun advance(millis: Long) {
                main.idleFor(Duration.ofMillis(millis))
                Snapshot.sendApplyNotifications()
                frames.sendFrame(SystemClock.uptimeMillis() * 1_000_000)
                main.idle()
            }
            fun draw() {
                advance(64)
                fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
                window.measure(exact(360), exact(640))
                window.layout(0, 0, 360, 640)
            }
            fun show(published: Boolean) {
                session.receive(if (published) live else draft)
                current.value = session.snapshot(input)
                draw()
                assertEquals(current.value.id, rendered)
            }
            draw()
            val root = window.descendants.filterIsInstance<RootForTest>().single() as View
            Touch(root, scroll, requests, channel, ::show, ::advance).test()
        } finally {
            controller.close()
            recomposer.cancel()
            job.cancel()
        }
    }
}
