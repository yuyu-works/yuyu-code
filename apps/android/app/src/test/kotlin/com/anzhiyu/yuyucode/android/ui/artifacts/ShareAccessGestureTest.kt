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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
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
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
    fun pressAndDragAcrossAutomaticPublication() {
        val channel = FixtureChannel().respondJson("host.info", """{"sharing":true}""")
            .respondJson("sharing.refresh", """{"kettu":{"account":{"email":"a@example.invalid"},"offered":true},"published":[]}""")
            .respondJson("sharing.setAccess", """{"failed":"network","unchanged":true}""")
        val input = ShareSession.Input(11, 11, true, 1, true, false)
        val session = ShareSession("art", HostClient(channel))
        runBlocking { session.open(input) }
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        try {
            val activity = controller.get()
            val draft = requireNotNull(session.status)
            val current = mutableStateOf(session.snapshot(input))
            var rendered: ShareSession.ButtonId? = null
            activity.setContent {
                val snapshot = current.value
                rendered = snapshot.id
                val data = SharePageData(
                    "Demo", "Computer", ArtifactKind.WEB, session.page, session.status, 11, null, null,
                    session.doing, snapshot.failed, SharingTarget.KETTU, snapshot.plan, buttonKey = snapshot.id,
                )
                ShareAccessControl(data, snapshot.plan.selected!!) { action ->
                    if (action is SharePage.Action.Access && data.page == null) session.select(action.level)
                    else runBlocking { session.perform(action, snapshot) { input } }
                }
            }
            val window = activity.window.decorView as ViewGroup
            val main = shadowOf(Looper.getMainLooper())
            fun draw() {
                main.idleFor(Duration.ofMillis(64))
                fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
                window.measure(exact(360), exact(640))
                window.layout(0, 0, 360, 640)
            }
            draw()
            val root = window.descendants.filterIsInstance<RootForTest>().single() as View
            fun cells(node: SemanticsNode): List<SemanticsNode> =
                if (node.config.getOrNull(SemanticsProperties.Role) == Role.Tab) listOf(node)
                else node.children.flatMap(::cells)
            val centers = cells((root as RootForTest).semanticsOwner.unmergedRootSemanticsNode)
                .map { it.boundsInRoot.center }
            assertEquals(3, centers.size)
            var down = 0L
            fun touch(type: Int, cell: Int = 1) {
                val now = SystemClock.uptimeMillis()
                if (type == MotionEvent.ACTION_DOWN) down = now
                val point = centers[cell]
                val finger = MotionEvent.PointerProperties().apply { toolType = MotionEvent.TOOL_TYPE_FINGER; id = 0 }
                val position = MotionEvent.PointerCoords().apply { x = point.x; y = point.y; pressure = 1f; size = 1f }
                val event = MotionEvent.obtain(down, now, type, 1, arrayOf(finger), arrayOf(position),
                    0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
                try { root.dispatchTouchEvent(event) } finally { event.recycle() }
                main.idleFor(Duration.ofMillis(100))
            }
            fun show(published: Boolean) {
                val page = PublishedArtifact("art", "https://example.invalid", 11, 1.0, access = ShareAccess.PRIVATE)
                session.receive(if (published) draft.copy(published = listOf(page)) else draft)
                current.value = session.snapshot(input)
                Snapshot.sendApplyNotifications()
                draw()
                assertEquals(current.value.id, rendered)
            }
            fun writes() = channel.recorded.count { it.method == "sharing.setAccess" }
            for (drag in listOf(false, true)) {
                fun start() {
                    touch(MotionEvent.ACTION_DOWN, if (drag) 0 else 1)
                    if (drag) touch(MotionEvent.ACTION_MOVE)
                }
                show(false)
                channel.clearRecorded()
                start()
                show(true)
                touch(MotionEvent.ACTION_UP)
                assertEquals("Draft gesture, drag=$drag", 0, writes())
                start()
                touch(MotionEvent.ACTION_CANCEL)
                assertEquals("Cancelled gesture, drag=$drag", 0, writes())
                start()
                touch(MotionEvent.ACTION_UP)
                assertEquals("Fresh gesture, drag=$drag", 1, writes())
            }
        } finally {
            controller.close()
        }
    }
}
