package com.anzhiyu.yuyucode.android.perf

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.BitmapDrawable
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import coil.Coil
import coil.EventListener
import coil.ImageLoader
import coil.compose.AsyncImage
import coil.decode.DecodeResult
import coil.decode.Decoder
import coil.request.ErrorResult
import coil.request.ImageRequest
import coil.request.Options
import coil.request.SuccessResult
import coil.size.Scale
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.visibleInboxThreads
import com.anzhiyu.yuyucode.android.ui.common.LocalRecompositionProbe
import com.anzhiyu.yuyucode.android.ui.common.MdBlock
import com.anzhiyu.yuyucode.android.ui.common.ReplyGalleryCard
import com.anzhiyu.yuyucode.android.ui.common.ReplyGalleryMedia
import com.anzhiyu.yuyucode.android.ui.composer.ComposerTray
import com.anzhiyu.yuyucode.android.ui.overview.InboxView
import com.anzhiyu.yuyucode.android.ui.requests.DecisionCompareSheet
import com.anzhiyu.yuyucode.android.ui.requests.DecisionOptionRow
import com.anzhiyu.yuyucode.android.ui.requests.DecisionPreviewView
import com.anzhiyu.yuyucode.android.ui.requests.DecisionThreadCard
import com.anzhiyu.yuyucode.android.ui.session.SessionScreen
import com.anzhiyu.yuyucode.android.ui.session.ThreadMediaCacheStore
import com.anzhiyu.yuyucode.android.ui.session.UserMessageBubble
import com.anzhiyu.yuyucode.android.ui.session.createImageThumbnailDataUrl
import com.anzhiyu.yuyucode.android.ui.session.sessionBlobCache
import com.anzhiyu.yuyucode.kit.client.BenchThread
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.agentInboxListResponse
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxListStatus
import com.anzhiyu.yuyucode.kit.model.AgentInboxOption
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxSender
import com.anzhiyu.yuyucode.kit.model.AgentInboxSenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import com.anzhiyu.yuyucode.kit.model.CachedLists
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.DecisionCompareMode
import com.anzhiyu.yuyucode.kit.model.DecisionEntry
import com.anzhiyu.yuyucode.kit.model.DecisionFallbackImage
import com.anzhiyu.yuyucode.kit.model.DecisionOption
import com.anzhiyu.yuyucode.kit.model.DecisionOptionPreview
import com.anzhiyu.yuyucode.kit.model.DecisionStatus
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.Patch
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionSnapshot
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadState
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.UserEntry
import com.anzhiyu.yuyucode.kit.model.applyAgentInboxList
import com.anzhiyu.yuyucode.kit.model.sessionBoardWork
import com.anzhiyu.yuyucode.kit.remote.SESSION_LIST_DELTA_FEATURE
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.nio.file.Files
import java.time.Duration
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.CRC32
import java.util.zip.DeflaterOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AndroidPerfBaselineTest {

    /**
     * Wraps a [JsonArray] so each element read during JSON decoding records the executing thread.
     * Unlike checking `Job.isCompleted` right after `launch`, this remains deterministic even when
     * `withContext(Dispatchers.Default)` completes on a worker before the main thread suspends.
     */
    private fun recordingJsonArray(
        delegate: JsonArray,
        threads: CopyOnWriteArrayList<Thread>,
    ): JsonArray = JsonArray(
        object : AbstractList<JsonElement>() {
            override val size: Int get() = delegate.size
            override fun get(index: Int): JsonElement {
                threads.add(Thread.currentThread())
                return delegate[index]
            }
        },
    )

    private class RecompositionCounters {
        private val counts = ConcurrentHashMap<String, AtomicInteger>()

        val probe: (String) -> Unit = { tag ->
            counts.computeIfAbsent(tag) { AtomicInteger(0) }.incrementAndGet()
        }

        fun get(tag: String): Int = counts[tag]?.get() ?: 0

        fun rowsTotal(): Int =
            get("WorkGroupRow") + get("UserMessageBubble") + get("AgentReplyBlock") + get("TurnFooterRow")

        fun reset() {
            counts.clear()
        }

        fun summary(): String =
            "SessionScreen=${get("SessionScreen")}, rows=${rowsTotal()}" +
                "(WorkGroup=${get("WorkGroupRow")}, User=${get("UserMessageBubble")}, " +
                "Agent=${get("AgentReplyBlock")}, TurnFooter=${get("TurnFooterRow")}), " +
                "ComposerTray=${get("ComposerTray")}, InboxView=${get("InboxView")}, " +
                "BotAvatar=${get("BotAvatarView")}, DecisionPreview=${get("DecisionPreviewView")}"
    }

    private class PerfScene(
        private val window: ViewGroup,
        private val widthPx: Int,
        private val heightPx: Int,
        private val frames: BroadcastFrameClock,
    ) {
        private fun layoutWindow(target: ViewGroup) {
            val wSpec = View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY)
            val hSpec = View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY)
            target.measure(wSpec, hSpec)
            target.layout(0, 0, widthPx, heightPx)
            target.descendants.filterIsInstance<RootForTest>().singleOrNull()?.measureAndLayoutForTest()
        }

        fun latestDialogWindow(): ViewGroup? =
            ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window?.decorView as? ViewGroup

        fun pumpFrame(advanceMs: Long = 16L) {
            val main = shadowOf(Looper.getMainLooper())
            if (advanceMs > 0L) {
                main.idleFor(Duration.ofMillis(advanceMs))
            } else {
                main.idle()
            }
            Snapshot.sendApplyNotifications()
            frames.sendFrame(SystemClock.uptimeMillis() * 1_000_000L)
            main.idle()
            layoutWindow(window)
            latestDialogWindow()?.let(::layoutWindow)
        }

        fun allNodes(target: ViewGroup = window): List<SemanticsNode> {
            val root = target.descendants.filterIsInstance<RootForTest>().singleOrNull()
                ?.semanticsOwner?.unmergedRootSemanticsNode ?: return emptyList()
            val out = mutableListOf<SemanticsNode>()
            fun collect(node: SemanticsNode) {
                out += node
                node.children.forEach(::collect)
            }
            collect(root)
            return out
        }

        fun allTexts(target: ViewGroup = window): List<String> =
            allNodes(target).flatMap { node ->
                node.config.getOrNull(SemanticsProperties.Text)?.map { it.text }.orEmpty()
            }

        fun clickText(text: String, target: ViewGroup = window) {
            val node = allNodes(target).firstOrNull { candidate ->
                candidate.config.getOrNull(SemanticsProperties.Text)?.any { it.text == text } == true
            } ?: error("Expected semantics node with text '$text'; saw=${allTexts(target)}")
            var cur: SemanticsNode? = node
            while (cur != null) {
                val click = cur.config.getOrNull(SemanticsActions.OnClick)
                if (click != null) {
                    assertTrue("Clicking '$text' returned false", click.action?.invoke() == true)
                    return
                }
                cur = cur.parent
            }
            error("No clickable ancestor for text '$text'")
        }

        fun pumpUntil(maxSteps: Int = 60, sleepMs: Long = 10L, predicate: () -> Boolean): Boolean {
            repeat(maxSteps) {
                pumpFrame(16L)
                if (predicate()) {
                    repeat(3) { pumpFrame(16L) }
                    return true
                }
                if (sleepMs > 0L) Thread.sleep(sleepMs)
            }
            return predicate()
        }
    }

    private fun withPerfScene(
        widthDp: Int = 411,
        heightDp: Int = 891,
        density: Float = 1f,
        counters: RecompositionCounters = RecompositionCounters(),
        content: @Composable () -> Unit,
        verify: PerfScene.() -> Unit,
    ) {
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val frames = BroadcastFrameClock()
        val context = Dispatchers.Main.immediate + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            activity.setContent(recomposer) {
                CompositionLocalProvider(
                    LocalDensity provides Density(density = density, fontScale = 1f),
                    LocalRecompositionProbe provides counters.probe,
                ) {
                    content()
                }
            }
            val scene = PerfScene(
                window = activity.window.decorView as ViewGroup,
                widthPx = (widthDp * density).toInt(),
                heightPx = (heightDp * density).toInt(),
                frames = frames,
            )
            scene.verify()
        } finally {
            controller.close()
            recomposer.cancel()
            job.cancel()
            shadowOf(Looper.getMainLooper()).idle()
            YuyuStrings.currentLocale = prevLocale
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    private fun fmtMs(nanos: Long): String = String.format(Locale.US, "%.2f", nanos / 1_000_000.0)

    private fun build300Entries(nowMs: Double): List<JsonObject> {
        val base = BenchThread.entries(nowMs).take(295)
        val tail = listOf(
            buildJsonObject {
                put("kind", "user")
                put("id", "u-tail")
                put("content", buildJsonArray {
                    add(buildJsonObject {
                        put("type", "text")
                        put("text", "Please verify the report formatter and summarize the changes.")
                    })
                })
                put("at", nowMs - 10_000.0)
            },
            buildJsonObject {
                put("kind", "thought")
                put("id", "th-tail")
                put("markdown", "Checking the report formatter and running unit tests.")
                put("streaming", false)
                put("durationMs", 1200)
            },
            buildJsonObject {
                put("kind", "tool")
                put("id", "t-tail-0")
                put("title", "Read src/report/rows.ts")
                put("toolKind", "read")
                put("status", "completed")
                put("content", JsonArray(emptyList()))
                put("locations", JsonArray(emptyList()))
                put("rawInput", JsonNull)
                put("permission", JsonNull)
                put("permissionResult", JsonNull)
            },
            buildJsonObject {
                put("kind", "agent")
                put("id", "m-tail")
                put("markdown", "Updated the report formatter and verified all 42 unit tests pass.")
                put("attachments", JsonArray(emptyList()))
                put("streaming", false)
                put("at", nowMs - 2_000.0)
            },
            buildJsonObject {
                put("kind", "turn_end")
                put("id", "end-tail")
                put("stopReason", "end_turn")
                put("durationMs", 4200)
            },
        )
        return base + tail
    }

    private fun buildSessionSummaryJson(
        id: String,
        title: String,
        status: String,
        updatedAt: Double,
        turnStartedAt: Double? = null,
    ): JsonObject = buildJsonObject {
        put("id", id)
        put("agentId", "claude-code")
        put("projectPath", "/Users/demo/Projects/YuyuApp")
        put("title", title)
        put("status", status)
        put("attention", "none")
        put("permissionCount", 0)
        put("createdAt", updatedAt - 600_000.0)
        put("updatedAt", updatedAt)
        put("origin", "user")
        put("branch", "main")
        put("model", "claude-sonnet-4-6")
        if (turnStartedAt != null) put("turnStartedAt", turnStartedAt)
    }

    private fun buildOpenSessionSnapshot(
        sessionId: String,
        nowMs: Double,
        entries: List<JsonObject>,
        older: Int? = null,
    ): JsonObject = buildJsonObject {
        put("session", buildJsonObject {
            put("id", sessionId)
            put("agentId", "claude-code")
            put("projectPath", "/Users/demo/Projects/YuyuApp")
            put("status", "ready")
            put("title", "Open 300-entry session")
            put("createdAt", nowMs - 900_000.0)
            put("updatedAt", nowMs)
            put("origin", "user")
            put("queue", JsonArray(emptyList()))
            put("queuePaused", false)
        })
        put("entries", JsonArray(entries))
        put("seq", 0)
        if (older != null) put("older", older)
    }

    private fun setupOpenSessionHost(
        app: AppModel,
        openId: String,
        busyIds: List<String>,
        nowMs: Double,
    ): Triple<HostModel, FixtureChannel, List<JsonObject>> {
        app.loadDemoHostIfEmpty(bench = true)
        val host = app.state.value.hosts.single()
        val channel = host.channel as FixtureChannel
        val entries300 = build300Entries(nowMs)
        val snapshotJson = buildOpenSessionSnapshot(openId, nowMs, entries300)
        val allSummaries = buildJsonArray {
            add(buildSessionSummaryJson(openId, "Open 300-entry session", "ready", nowMs))
            busyIds.forEachIndexed { idx, id ->
                add(buildSessionSummaryJson(id, "Busy session $idx", "running", nowMs - idx * 1000.0, nowMs - 30_000.0))
            }
            repeat(20) { idx ->
                add(buildSessionSummaryJson("idle-$idx", "Idle session $idx", "ready", nowMs - (idx + 5) * 60_000.0))
            }
        }
        channel.respond("sessions.list", allSummaries)
        channel.handle("sessions.open") { snapshotJson }
        channel.handle("sessions.snapshot") { snapshotJson }
        channel.respondOk("sessions.watch")
        channel.respondOk("sessions.unwatch")
        channel.respondOk("sessions.show")
        channel.respondOk("sessions.attachEarly")
        host.scheduleRefresh()
        return Triple(host, channel, entries300)
    }

    // =========================================================================
    // 1. Open 300-message session while 3 other sessions send 12 chunks/sec each
    // =========================================================================
    @Test
    fun measureOpenSessionWhileOtherSessionsBusy() {
        val nowMs = 1_764_000_000_000.0
        val openId = "perf-open"
        val busyIds = listOf("perf-busy-1", "perf-busy-2", "perf-busy-3")
        val app = AppModel(RuntimeEnvironment.getApplication())
        val counters = RecompositionCounters()
        try {
            val (host, channel, _) = setupOpenSessionHost(app, openId, busyIds, nowMs)
            val sessionModel = host.sessionModel(openId)
            withPerfScene(counters = counters, content = {
                SessionScreen(
                    app = app,
                    host = host,
                    sessionRef = SessionRef(host.id, openId),
                    onBack = {},
                    onNavigate = {},
                )
            }) {
                assertTrue(
                    "300-entry snapshot did not load in time (size=${sessionModel.state.value.entries.size})",
                    pumpUntil { host.isOnline && sessionModel.state.value.entries.size == 300 },
                )
                val initialSummary = counters.summary()

                // Phase 1A: 3 other sessions emit 12 session.patches chunks each (36 total).
                counters.reset()
                var patchSeq = 1
                val otherPatchesStart = System.nanoTime()
                repeat(12) { tick ->
                    for (busyId in busyIds) {
                        channel.tryEmitEvent(
                            "session.patches",
                            buildJsonObject {
                                put("batch", buildJsonObject {
                                    put("sessionId", busyId)
                                    put("seq", patchSeq++)
                                    put("patches", buildJsonArray {
                                        add(buildJsonObject {
                                            put("op", "entry.appendText")
                                            put("id", "m-stream-$busyId")
                                            put("text", "chunk-$tick-0123456789 ")
                                        })
                                    })
                                })
                            },
                        )
                        pumpFrame(0L)
                    }
                }
                val otherPatchesNs = System.nanoTime() - otherPatchesStart
                val otherPatchesScreen = counters.get("SessionScreen")
                val otherPatchesRows = counters.rowsTotal()
                val otherPatchesComposer = counters.get("ComposerTray")
                val otherPatchesReport = counters.summary()

                // Phase 1B: 3 other sessions emit 12 session.summary updates each (36 total).
                counters.reset()
                var rev = 100L
                val otherSummaryStart = System.nanoTime()
                repeat(12) { tick ->
                    for ((idx, busyId) in busyIds.withIndex()) {
                        channel.tryEmitEvent(
                            "session.summary",
                            buildJsonObject {
                                put("rev", rev++)
                                put(
                                    "summary",
                                    buildSessionSummaryJson(
                                        id = busyId,
                                        title = "Busy session $idx",
                                        status = "running",
                                        updatedAt = nowMs + (tick * 3 + idx + 1) * 80.0,
                                        turnStartedAt = nowMs - 30_000.0,
                                    ),
                                )
                            },
                        )
                        pumpFrame(0L)
                    }
                }
                val otherSummaryNs = System.nanoTime() - otherSummaryStart
                val otherSummaryScreen = counters.get("SessionScreen")
                val otherSummaryRows = counters.rowsTotal()
                val otherSummaryComposer = counters.get("ComposerTray")
                val otherSummaryReport = counters.summary()

                // Phase 1C: 36 streaming text chunks on the OPEN session itself (12 chunks x 3).
                channel.tryEmitEvent(
                    "session.patches",
                    buildJsonObject {
                        put("batch", buildJsonObject {
                            put("sessionId", openId)
                            put("seq", 1)
                            put("patches", buildJsonArray {
                                add(buildJsonObject {
                                    put("op", "entry.add")
                                    put("entry", buildJsonObject {
                                        put("kind", "agent")
                                        put("id", "m-stream-open")
                                        put("markdown", "")
                                        put("attachments", JsonArray(emptyList()))
                                        put("streaming", true)
                                        put("at", nowMs + 5_000.0)
                                    })
                                })
                            })
                        })
                    },
                )
                sessionModel.flushPendingPatches()
                repeat(3) { pumpFrame(16L) }

                counters.reset()
                val openStreamStart = System.nanoTime()
                repeat(36) { idx ->
                    channel.tryEmitEvent(
                        "session.patches",
                        buildJsonObject {
                            put("batch", buildJsonObject {
                                put("sessionId", openId)
                                put("seq", idx + 2)
                                put("patches", buildJsonArray {
                                    add(buildJsonObject {
                                        put("op", "entry.appendText")
                                        put("id", "m-stream-open")
                                        put("text", "word$idx streaming ")
                                    })
                                })
                            })
                        },
                    )
                    sessionModel.flushPendingPatches()
                    pumpFrame(0L)
                }
                val openStreamNs = System.nanoTime() - openStreamStart
                val openStreamComposer = counters.get("ComposerTray")
                val openStreamReport = counters.summary()

                val metrics = buildString {
                    appendLine("PERF_METRIC[1_OPEN_SESSION_BUSY]")
                    appendLine("  initial(300 entries): $initialSummary")
                    appendLine("  other_patches_36: total=${fmtMs(otherPatchesNs)}ms (${fmtMs(otherPatchesNs / 36)}ms/ev) | $otherPatchesReport")
                    appendLine("  other_summary_36: total=${fmtMs(otherSummaryNs)}ms (${fmtMs(otherSummaryNs / 36)}ms/ev) | $otherSummaryReport")
                    appendLine("  open_stream_36:   total=${fmtMs(openStreamNs)}ms (${fmtMs(openStreamNs / 36)}ms/ev) | $openStreamReport")
                }
                assertEquals("Other-session patches must not recompose SessionScreen\n$metrics", 0, otherPatchesScreen)
                assertEquals("Other-session patches must not recompose message rows\n$metrics", 0, otherPatchesRows)
                assertEquals("Other-session patches must not recompose ComposerTray\n$metrics", 0, otherPatchesComposer)
                assertEquals("Other-session summaries must not recompose SessionScreen\n$metrics", 0, otherSummaryScreen)
                assertEquals("Other-session summaries must not recompose message rows\n$metrics", 0, otherSummaryRows)
                assertEquals("Other-session summaries must not recompose ComposerTray\n$metrics", 0, otherSummaryComposer)
                assertEquals("Streaming text chunks on open session must not recompose ComposerTray\n$metrics", 0, openStreamComposer)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 2. Typing 10 characters in open 300-message session (idle & while busy)
    // =========================================================================
    @Test
    fun measureTypingInOpenSessionComposer() {
        val nowMs = 1_764_000_000_000.0
        val openId = "perf-open-type"
        val busyIds = listOf("perf-busy-1", "perf-busy-2", "perf-busy-3")
        val app = AppModel(RuntimeEnvironment.getApplication())
        val counters = RecompositionCounters()
        try {
            val (host, channel, _) = setupOpenSessionHost(app, openId, busyIds, nowMs)
            val sessionModel = host.sessionModel(openId)
            withPerfScene(counters = counters, content = {
                SessionScreen(
                    app = app,
                    host = host,
                    sessionRef = SessionRef(host.id, openId),
                    onBack = {},
                    onNavigate = {},
                )
            }) {
                assertTrue(
                    "300-entry snapshot did not load in time",
                    pumpUntil { host.isOnline && sessionModel.state.value.entries.size == 300 },
                )

                // Phase 2A: Typing 10 chars while idle.
                counters.reset()
                val text = "hello perf"
                val idleStart = System.nanoTime()
                for (i in 1..text.length) {
                    sessionModel.updateDraft(text.substring(0, i))
                    pumpFrame(0L)
                }
                val idleNs = System.nanoTime() - idleStart
                val idleScreen = counters.get("SessionScreen")
                val idleRows = counters.rowsTotal()
                val idleReport = counters.summary()

                // Phase 2B: Typing 10 chars while 3 other sessions emit summary updates each keystroke.
                counters.reset()
                var rev = 500L
                val busyStart = System.nanoTime()
                for (i in 1..text.length) {
                    for ((idx, busyId) in busyIds.withIndex()) {
                        channel.tryEmitEvent(
                            "session.summary",
                            buildJsonObject {
                                put("rev", rev++)
                                put(
                                    "summary",
                                    buildSessionSummaryJson(
                                        id = busyId,
                                        title = "Busy session $idx",
                                        status = "running",
                                        updatedAt = nowMs + (i * 3 + idx) * 100.0,
                                        turnStartedAt = nowMs - 30_000.0,
                                    ),
                                )
                            },
                        )
                    }
                    sessionModel.updateDraft("$text " + "abcdefghij".substring(0, i))
                    pumpFrame(0L)
                }
                val busyNs = System.nanoTime() - busyStart
                val busyScreen = counters.get("SessionScreen")
                val busyRows = counters.rowsTotal()
                val busyComposer = counters.get("ComposerTray")
                val busyReport = counters.summary()

                val metrics = buildString {
                    appendLine("PERF_METRIC[2_TYPING_COMPOSER]")
                    appendLine("  typing_idle_10chars: total=${fmtMs(idleNs)}ms (${fmtMs(idleNs / 10)}ms/char) | $idleReport")
                    appendLine("  typing_busy_10chars: total=${fmtMs(busyNs)}ms (${fmtMs(busyNs / 10)}ms/char) | $busyReport")
                }
                assertEquals("Typing must not recompose SessionScreen\n$metrics", 0, idleScreen)
                assertEquals("Typing must not recompose message rows\n$metrics", 0, idleRows)
                assertEquals("Typing while busy must not recompose SessionScreen\n$metrics", 0, busyScreen)
                assertEquals("Typing while busy must not recompose message rows\n$metrics", 0, busyRows)
                assertTrue("ComposerTray recomposed too many times while typing+busy ($busyComposer)\n$metrics", busyComposer <= 10)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 3. Inbox 200-item refresh (unchanged vs 1-item changed)
    // =========================================================================
    @Test
    fun measureInbox200ItemsRefresh() {
        val nowMs = 1_764_000_000_000.0
        val app = AppModel(RuntimeEnvironment.getApplication())
        val counters = RecompositionCounters()
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            val botsJson = buildJsonObject {
                put("bots", buildJsonArray {
                    repeat(200) { i ->
                        add(buildJsonObject {
                            put("id", "bot-$i")
                            put("name", "Planner $i")
                        })
                    }
                })
            }
            channel.respond("bots.list", botsJson)

            fun makeItems(mutatedFirstTitle: String? = null): List<AgentInboxItem> = List(200) { i ->
                val ts = nowMs - i * 60_000.0
                AgentInboxItem(
                    id = "inbox-$i",
                    sessionId = "sess-inbox-$i",
                    botId = "bot-$i",
                    title = if (i == 0 && mutatedFirstTitle != null) mutatedFirstTitle else "Report #$i ready for review",
                    context = "Completed batch task #$i with 12 passing checks.",
                    unread = i < 20,
                    createdAt = ts,
                    updatedAt = if (i == 0 && mutatedFirstTitle != null) nowMs + 5_000.0 else ts,
                    kind = if (i % 5 == 0) AgentInboxKind.HAND_OFF else AgentInboxKind.REPORT,
                    renderKind = if (i % 5 == 0) AgentInboxRenderKind.QUESTION else AgentInboxRenderKind.REPORT,
                    status = AgentInboxStatus.OPEN,
                    options = if (i % 5 == 0) {
                        listOf(
                            AgentInboxOption("a", "Approve", recommended = true),
                            AgentInboxOption("b", "Revise"),
                        )
                    } else null,
                )
            }

            val initialItems = makeItems()
            val mutedList = listOf(AgentInboxSender(AgentInboxSenderKind.BOT, "bot-199"))
            var currentPayload: JsonObject = buildJsonObject {
                put("items", YuyuJson.encodeToJsonElement(initialItems))
                put("muted", YuyuJson.encodeToJsonElement(mutedList))
            }
            channel.handle("agentInbox.list") { currentPayload }
            host.scheduleRefresh()

            withPerfScene(counters = counters, content = {
                InboxView(app = app, onNavigate = {})
            }) {
                assertTrue(
                    "Inbox 200 items did not load in time (size=${app.agentInbox.state.value.byKey.size})",
                    pumpUntil { host.isOnline && app.agentInbox.state.value.byKey.size == 200 },
                )
                val initialSummary = counters.summary()

                // Measure whether agentInboxListResponse decodes JSON off Main thread.
                val mainThread = Looper.getMainLooper().thread
                val inboxDecodeThreads = CopyOnWriteArrayList<Thread>()
                val decodePayload = buildJsonObject {
                    put("items", recordingJsonArray(YuyuJson.encodeToJsonElement(initialItems) as JsonArray, inboxDecodeThreads))
                    put("muted", YuyuJson.encodeToJsonElement(mutedList))
                }
                channel.handle("agentInbox.list") { decodePayload }
                val decodeCheckStart = System.nanoTime()
                val decodeJob: Job = CoroutineScope(Dispatchers.Main.immediate).launch {
                    host.client.agentInboxListResponse(status = AgentInboxListStatus.ALL, finished = true)
                }
                val inboxDecodeMainBlockNs = System.nanoTime() - decodeCheckStart
                try {
                    if (!decodeJob.isCompleted) {
                        assertTrue("agentInboxListResponse did not finish", pumpUntil { decodeJob.isCompleted })
                    }
                } finally {
                    channel.handle("agentInbox.list") { currentPayload }
                }
                val inboxDecodedOnMain = inboxDecodeThreads.isEmpty() || inboxDecodeThreads.any { it === mainThread }

                // Measure pure applyAgentInboxList reference reuse & timing when unchanged.
                val stateBefore = app.agentInbox.state.value
                val applyUnchangedStart = System.nanoTime()
                val stateAfterUnchanged = applyAgentInboxList(stateBefore, host.id, initialItems, mutedList)
                val applyUnchangedNs = System.nanoTime() - applyUnchangedStart
                val unchangedSameRef = stateBefore === stateAfterUnchanged

                // Measure visibleInboxThreads timing on 200 items.
                val hostStatesMap = mapOf(host.id to host.state.value)
                val threadsStart = System.nanoTime()
                val threadsCount = stateBefore.visibleInboxThreads(hostStatesMap).size
                val threadsNs = System.nanoTime() - threadsStart

                // Case 3A: Refresh 200 items UNCHANGED via AgentInboxStore.load(host).
                counters.reset()
                val refBeforeUnchanged = app.agentInbox.state.value
                val unchangedStart = System.nanoTime()
                val loadUnchangedJob = CoroutineScope(Dispatchers.Main.immediate).launch {
                    app.agentInbox.load(host)
                }
                val loadUnchangedSyncOnMain = loadUnchangedJob.isCompleted
                val loadUnchangedMainBlockNs = System.nanoTime() - unchangedStart
                if (!loadUnchangedJob.isCompleted) {
                    assertTrue("Unchanged inbox load did not finish", pumpUntil { loadUnchangedJob.isCompleted })
                }
                pumpFrame(0L)
                val unchangedNs = System.nanoTime() - unchangedStart
                val unchangedEmittedNewRef = app.agentInbox.state.value !== refBeforeUnchanged
                val unchangedReport = counters.summary()

                // Case 3B: Refresh 200 items with 1 ITEM CHANGED.
                val mutatedItems = makeItems(mutatedFirstTitle = "Report #0 updated title")
                currentPayload = buildJsonObject {
                    put("items", YuyuJson.encodeToJsonElement(mutatedItems))
                    put("muted", YuyuJson.encodeToJsonElement(mutedList))
                }
                counters.reset()
                val oneChangedStart = System.nanoTime()
                val loadOneJob = CoroutineScope(Dispatchers.Main.immediate).launch {
                    app.agentInbox.load(host)
                }
                val loadOneMainBlockNs = System.nanoTime() - oneChangedStart
                if (!loadOneJob.isCompleted) {
                    assertTrue("Mutated inbox load did not finish", pumpUntil { loadOneJob.isCompleted })
                }
                pumpFrame(0L)
                val oneChangedNs = System.nanoTime() - oneChangedStart
                val oneChangedReport = counters.summary()

                val metrics = buildString {
                    appendLine("PERF_METRIC[3_INBOX_200_REFRESH]")
                    appendLine("  initial(200 items, threads=$threadsCount): $initialSummary")
                    appendLine("  agentInboxListResponse(200): decodedOnMain=$inboxDecodedOnMain, decodeReads=${inboxDecodeThreads.size}, mainBlock=${fmtMs(inboxDecodeMainBlockNs)}ms")
                    appendLine("  applyAgentInboxList(unchanged): sameRef=$unchangedSameRef, time=${fmtMs(applyUnchangedNs)}ms")
                    appendLine("  visibleInboxThreads(200): time=${fmtMs(threadsNs)}ms")
                    appendLine("  refresh_unchanged: syncOnMain=$loadUnchangedSyncOnMain, mainBlock=${fmtMs(loadUnchangedMainBlockNs)}ms, newStateRef=$unchangedEmittedNewRef, total=${fmtMs(unchangedNs)}ms | $unchangedReport")
                    appendLine("  refresh_1_changed: mainBlock=${fmtMs(loadOneMainBlockNs)}ms, total=${fmtMs(oneChangedNs)}ms | $oneChangedReport")
                }
                assertTrue("agentInboxListResponse(200) did not observe JSON item decoding\n$metrics", inboxDecodeThreads.isNotEmpty())
                assertFalse("agentInboxListResponse(200) must decode JSON off Main thread\n$metrics", inboxDecodedOnMain)
                assertTrue("applyAgentInboxList must return identical state when unchanged\n$metrics", unchangedSameRef)
                assertFalse("Unchanged inbox refresh must not emit a new state ref\n$metrics", unchangedEmittedNewRef)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 4. Large 3000x4000 image decoding in chat & comparison proposals
    // =========================================================================
    private data class CoilDecodeRecord(
        val label: String,
        val cacheKey: String?,
        val optionsSize: String,
        val decodedW: Int,
        val decodedH: Int,
        val allocBytes: Int,
        val dataSource: String,
        val decodedOnMain: Boolean,
    )

    @Test
    fun measureLargeImageDecodingInChatAndDecisions() {
        val largePng = generateSolidPng(width = 3000, height = 4000)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(largePng, 0, largePng.size, bounds)
        assertEquals(3000, bounds.outWidth)
        assertEquals(4000, bounds.outHeight)
        val largePngB64 = Base64.getEncoder().encodeToString(largePng)
        val largeDataUrl = "data:image/png;base64,$largePngB64"

        val records = CopyOnWriteArrayList<CoilDecodeRecord>()
        var currentLabel = "init"
        val lastDecodeByRequest = ConcurrentHashMap<ImageRequest, Triple<String, Boolean, Pair<Int, Int>>>()
        val mainThread = Looper.getMainLooper().thread

        val listener = object : EventListener {
            override fun decodeEnd(
                request: ImageRequest,
                decoder: Decoder,
                options: Options,
                result: DecodeResult?,
            ) {
                val bmp = (result?.drawable as? BitmapDrawable)?.bitmap
                val w = bmp?.width ?: -1
                val h = bmp?.height ?: -1
                lastDecodeByRequest[request] = Triple(
                    options.size.toString(),
                    Thread.currentThread() === mainThread,
                    w to h,
                )
            }

            override fun onSuccess(request: ImageRequest, result: SuccessResult) {
                val bmp = (result.drawable as? BitmapDrawable)?.bitmap
                val info = lastDecodeByRequest.remove(request)
                records += CoilDecodeRecord(
                    label = currentLabel,
                    cacheKey = result.memoryCacheKey?.key ?: request.memoryCacheKey?.key,
                    optionsSize = info?.first ?: "cache-hit",
                    decodedW = bmp?.width ?: -1,
                    decodedH = bmp?.height ?: -1,
                    allocBytes = bmp?.allocationByteCount ?: -1,
                    dataSource = result.dataSource.name,
                    decodedOnMain = info?.second ?: false,
                )
            }

            override fun onError(request: ImageRequest, result: ErrorResult) {
                records += CoilDecodeRecord(
                    label = "$currentLabel:ERR:${result.throwable.javaClass.simpleName}",
                    cacheKey = request.memoryCacheKey?.key,
                    optionsSize = "error",
                    decodedW = -1,
                    decodedH = -1,
                    allocBytes = -1,
                    dataSource = "ERROR",
                    decodedOnMain = false,
                )
            }
        }

        val appContext = RuntimeEnvironment.getApplication()
        val loader = ImageLoader.Builder(appContext)
            .allowHardware(false)
            .eventListener(listener)
            .build()
        Coil.setImageLoader(loader)
        sessionBlobCache.clear()

        val app = AppModel(appContext)
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            channel.handle("sessions.blob") {
                buildJsonObject {
                    put("mimeType", "image/png")
                    put("bytes", largePngB64)
                }
            }
            host.scheduleRefresh()
            val main = shadowOf(Looper.getMainLooper())
            repeat(60) {
                main.idleFor(Duration.ofMillis(16))
                if (host.isOnline) return@repeat
                Thread.sleep(10)
            }

            fun measureSite(label: String, expectedCount: Int = 1, content: @Composable () -> Unit) {
                currentLabel = label
                val beforeCount = records.size
                withPerfScene(widthDp = 411, heightDp = 891, density = 3f, content = content) {
                    pumpUntil(maxSteps = 80, sleepMs = 15L) {
                        host.isOnline && records.size >= beforeCount + expectedCount
                    }
                }
            }

            // 4A. Chat UserMessageBubble with inline image blob (148x108dp @3x = 444x324px).
            val userWithBlob = UserEntry(
                id = "u-img-1",
                content = listOf(UserContent.Ref(ContentRef.Image(mimeType = "image/png", blob = "blob-chat-1"))),
            )
            measureSite("chat_inline_blob_148x108dp") {
                UserMessageBubble(
                    entry = userWithBlob,
                    botPrompt = null,
                    sessionId = "s-img",
                    host = host,
                    highlightQuery = "",
                    onOpenFile = {},
                    onOpenImage = { _, _ -> },
                    onCopied = {},
                )
            }

            // 4B. Chat ReplyGalleryCard (single image, 411dp width @3x).
            val galleryBlock = MdBlock.ReplyGallery(
                title = "Screenshot",
                items = listOf(ReplyCard.GalleryItem(path = "/tmp/shot.png", caption = "Full shot", detail = "")),
                note = null,
                done = true,
            )
            val galleryMedia = ReplyGalleryMedia(
                cacheScopeKey = "test-gallery",
                isOnline = true,
                peekCached = { largePng },
                loadImage = { largePng },
                onDecodeFailed = { _, _ -> },
                onOpenImage = { _, _ -> },
            )
            measureSite("chat_reply_gallery_card") {
                ReplyGalleryCard(block = galleryBlock, media = galleryMedia, onLinkClick = null)
            }

            // 4C. DecisionOptionRow compact tile (34x26dp @3x = 102x78px) with blob-dec-shared.
            val sharedOpt = DecisionOption(
                id = "opt-a",
                label = "Option A",
                summary = "Compact layout",
                preview = DecisionOptionPreview.Image(blobId = "blob-dec-shared"),
            )
            measureSite("decision_option_row_34x26dp") {
                DecisionOptionRow(
                    option = sharedOpt,
                    letter = "A",
                    selected = true,
                    sessionId = "s-dec",
                    host = host,
                    onClick = {},
                )
            }

            // 4D. DecisionPreviewView at compare-stage size (411x260dp @3x = 1233x780px) reusing SAME blob-dec-shared!
            measureSite("decision_compare_260dp_after_34x26dp") {
                Box(Modifier.fillMaxWidth().height(260.dp)) {
                    DecisionPreviewView(
                        option = sharedOpt,
                        letter = "A",
                        sessionId = "s-dec",
                        host = host,
                        modifier = Modifier.fillMaxWidth().height(260.dp),
                    )
                }
            }

            // 4E. DecisionThreadCard (114x74dp @3x = 342x222px) with fresh blob-dec-thread.
            val threadDecision = DecisionEntry(
                id = "dec-1",
                title = "Pick a layout",
                compare = DecisionCompareMode.SWIPE,
                status = DecisionStatus.WAITING,
                options = listOf(
                    DecisionOption(
                        id = "opt-1",
                        label = "Card layout",
                        preview = DecisionOptionPreview.Image(blobId = "blob-dec-thread"),
                    ),
                ),
            )
            measureSite("decision_thread_card_114x74dp") {
                DecisionThreadCard(
                    entry = threadDecision,
                    sessionId = "s-dec",
                    agentId = "claude-code",
                    agentName = "Claude",
                    host = host,
                    selectedOptionId = "opt-1",
                    onSelectOption = {},
                    onOpenCompare = {},
                )
            }

            // 4F. Inbox option preview (fillMaxWidth x 160dp @3x = 1233x480px) with fresh blob-dec-inbox.
            val inboxOpt = DecisionOption(
                id = "opt-inbox",
                label = "Inbox option",
                preview = DecisionOptionPreview.Image(blobId = "blob-dec-inbox"),
            )
            measureSite("inbox_decision_preview_160dp") {
                DecisionPreviewView(
                    option = inboxOpt,
                    letter = null,
                    sessionId = "s-dec",
                    host = host,
                    modifier = Modifier.fillMaxWidth().height(160.dp),
                )
            }

            // 4G. DecisionPreviewView with inline Base64 fallback (measures UI-thread Base64.decode during composition!).
            val fallbackOpt = DecisionOption(id = "opt-b64", label = "Inline fallback")
            val fallbackImg = DecisionFallbackImage(
                optionId = "opt-b64",
                image = ContentRef.Image(mimeType = "image/png", data = largePngB64),
            )
            var inlineBase64ComposeNs = 0L
            measureSite("decision_inline_base64_114x74dp") {
                val t0 = System.nanoTime()
                DecisionPreviewView(
                    option = fallbackOpt,
                    letter = "B",
                    sessionId = "s-dec",
                    host = host,
                    fallbackImage = fallbackImg,
                    modifier = Modifier.size(width = 114.dp, height = 74.dp),
                )
                if (inlineBase64ComposeNs == 0L) inlineBase64ComposeNs = System.nanoTime() - t0
            }

            // 4H. Fullscreen ImageViewer request pattern (MarkdownAndRichViews.kt:3383, 411x891dp @3x).
            measureSite("fullscreen_viewer_411x891dp") {
                val ctx = LocalContext.current
                val req = remember(ctx, largePng) {
                    ImageRequest.Builder(ctx)
                        .data(largePng)
                        .scale(Scale.FIT)
                        .crossfade(false)
                        .build()
                }
                AsyncImage(
                    model = req,
                    contentDescription = "viewer",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(width = 411.dp, height = 891.dp),
                )
            }

            // 4I. Upload thumbnail generator & direct unsampled BitmapFactory.decodeByteArray (FilesScreen / SiteIconBadge).
            val thumbUrl = createImageThumbnailDataUrl(largePng, "image/png")
            val thumbBytes = thumbUrl?.substringAfter(",")?.let { Base64.getDecoder().decode(it) }
            val thumbBounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            if (thumbBytes != null) BitmapFactory.decodeByteArray(thumbBytes, 0, thumbBytes.size, thumbBounds)

            val fullBmp: Bitmap? = BitmapFactory.decodeByteArray(largePng, 0, largePng.size)
            val fullBmpInfo = "${fullBmp?.width}x${fullBmp?.height} (${String.format(Locale.US, "%.2f", (fullBmp?.allocationByteCount ?: 0) / (1024.0 * 1024.0))} MB)"
            fullBmp?.recycle()

            val compareAfterCompact = records.firstOrNull { it.label == "decision_compare_260dp_after_34x26dp" }
            val compactRec = records.firstOrNull { it.label == "decision_option_row_34x26dp" }

                val metrics = buildString {
                    appendLine("PERF_METRIC[4_LARGE_IMAGE_3000x4000_AT_3X]")
                    appendLine("  source_png: 3000x4000, encoded=${largePng.size / 1024}KB, unsampled_BitmapFactory=$fullBmpInfo")
                    appendLine("  createImageThumbnailDataUrl: ${thumbBounds.outWidth}x${thumbBounds.outHeight}")
                    appendLine("  decision_inline_base64_compose_time: ${fmtMs(inlineBase64ComposeNs)}ms (largeDataUrl=${largeDataUrl.length} chars)")
                    for (r in records) {
                        val mb = String.format(Locale.US, "%.2f", r.allocBytes / (1024.0 * 1024.0))
                        appendLine("  ${r.label}: decoded=${r.decodedW}x${r.decodedH} (${mb} MB), optionsSize=${r.optionsSize}, source=${r.dataSource}, key=${r.cacheKey}, mainThread=${r.decodedOnMain}")
                    }
                }

                // DecisionPreviewView must scope memoryCacheKey by display size so 34x26dp never collides with 260dp compare stage!
                assertTrue(
                    "DecisionPreviewView must not collide memoryCacheKey across 34x26dp and 260dp stages\n$metrics",
                    compareAfterCompact != null && compactRec != null &&
                        compareAfterCompact.cacheKey != compactRec.cacheKey &&
                        compareAfterCompact.decodedW > compactRec.decodedW * 2,
                )
                assertTrue(
                    "All decoded bitmaps must stay downsampled well below full 3000x4000\n$metrics",
                    records.isNotEmpty() && records.all { it.decodedW in 1..1500 && it.decodedH in 1..1500 && !it.decodedOnMain },
                )

                // DecisionPreviewView must not recompose when unrelated sessions emit session.summary updates.
                val previewCounters = RecompositionCounters()
                withPerfScene(widthDp = 411, heightDp = 891, density = 1f, counters = previewCounters, content = {
                    DecisionPreviewView(
                        option = sharedOpt,
                        letter = "A",
                        sessionId = "s-dec",
                        host = host,
                        modifier = Modifier.size(width = 114.dp, height = 74.dp),
                    )
                }) {
                    repeat(4) { pumpFrame(16L) }
                    previewCounters.reset()
                    repeat(10) { i ->
                        channel.tryEmitEvent(
                            "session.summary",
                            buildJsonObject {
                                put("rev", 900L + i)
                                put("summary", buildSessionSummaryJson("unrelated-$i", "Busy $i", "running", 1_764_000_000_000.0 + i * 100.0))
                            },
                        )
                        pumpFrame(0L)
                    }
                    assertEquals(
                        "DecisionPreviewView must not recompose on unrelated session summaries",
                        0,
                        previewCounters.get("DecisionPreviewView"),
                    )
                }
        } finally {
            Coil.reset()
            sessionBlobCache.clear()
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 5. Disk saves, large JSON parsing, and SHA-256 digests on Main thread
    // =========================================================================
    @Test
    fun measureUiThreadDiskJsonDigestWork() {
        assertTrue("Expected test to execute on Robolectric main thread", Looper.getMainLooper().isCurrentThread)
        val nowMs = 1_764_000_000_000.0
        val tempDir: File = Files.createTempDirectory("yuyu-perf-baseline").toFile()
        val deviceCache = DeviceCache(File(tempDir, "cache"), delayMillis = 2_000L)
        val draftStore = DraftStore(File(tempDir, "drafts"), delayMillis = 1_000L)
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            // 5A. DeviceCache.save(CachedLists 1000 sessions) & save(ThreadState 300 entries) & DraftStore.save
            val summaries1000 = List(1_000) { i ->
                SessionSummary(
                    id = "sess-$i",
                    agentId = "claude-code",
                    projectPath = "/work/repo-${i % 20}",
                    title = "Session title number $i with realistic length",
                    status = if (i < 3) SessionStatus.RUNNING else SessionStatus.READY,
                    origin = SessionOrigin.USER,
                    createdAt = nowMs - i * 60_000.0,
                    updatedAt = nowMs - i * 1_000.0,
                )
            }
            val cachedLists1000 = CachedLists(savedAt = nowMs.toLong(), sessions = summaries1000)
            val saveListsStart = System.nanoTime()
            deviceCache.save(cachedLists1000, "host-perf")
            val saveListsMainNs = System.nanoTime() - saveListsStart
            val listsWrittenSyncOnMain = File(tempDir, "cache").walkTopDown().any { it.isFile && it.name == "lists.json" }

            val entries300 = build300Entries(nowMs)
            val snapshot300 = SessionSnapshot(
                session = buildOpenSessionSnapshot("sess-300", nowMs, entries300)["session"] as JsonObject,
                entries = entries300,
                seq = 0,
                older = 100,
            )
            val thread300 = ThreadState.fromSnapshot(snapshot300)
            val saveThreadStart = System.nanoTime()
            deviceCache.save(thread300, "host-perf")
            val saveThreadMainNs = System.nanoTime() - saveThreadStart
            val threadWrittenSyncOnMain = File(tempDir, "cache").walkTopDown().any { it.isFile && it.extension == "json" }

            val draftStart = System.nanoTime()
            repeat(50) { i ->
                draftStore.save("host-perf", "sess-300", SessionDraft(text = "typing draft text $i"))
            }
            val draft50MainNs = System.nanoTime() - draftStart

            // 5B. HostClient.sessionsDelta(1000) JSON decoding thread check
            val mainThread = Looper.getMainLooper().thread
            val deltaDecodeThreads = CopyOnWriteArrayList<Thread>()
            val deltaJson = buildJsonObject {
                put("revision", 42)
                put("full", true)
                put("changed", recordingJsonArray(YuyuJson.encodeToJsonElement(summaries1000) as JsonArray, deltaDecodeThreads))
                put("removed", JsonArray(emptyList()))
            }
            val deltaChannel = FixtureChannel(features = setOf(SESSION_LIST_DELTA_FEATURE))
                .respond("sessions.list", deltaJson)
            val deltaClient = HostClient(deltaChannel)
            val deltaStart = System.nanoTime()
            val deltaJob = CoroutineScope(Dispatchers.Main.immediate).launch {
                deltaClient.sessionsDelta()
            }
            val sessionsDeltaMainNs = System.nanoTime() - deltaStart
            val main = shadowOf(Looper.getMainLooper())
            if (!deltaJob.isCompleted) {
                repeat(80) {
                    main.idleFor(Duration.ofMillis(16))
                    if (deltaJob.isCompleted) return@repeat
                    Thread.sleep(10)
                }
            }
            assertTrue("sessionsDelta(1000) did not finish", deltaJob.isCompleted)
            val sessionsDeltaDecodedOnMain = deltaDecodeThreads.isEmpty() || deltaDecodeThreads.any { it === mainThread }

            // 5C. SessionModel.loadOlderPage(100 entries) JSON decoding thread check
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val hostChannel = host.channel as FixtureChannel
            val olderPageDecodeThreads = CopyOnWriteArrayList<Thread>()
            val page100Entries = BenchThread.entries(nowMs - 3_600_000.0).take(100).mapIndexed { idx, obj ->
                JsonObject(
                    obj.mapValues { (_, v) ->
                        if (v is JsonArray && v.isNotEmpty()) recordingJsonArray(v, olderPageDecodeThreads) else v
                    } + ("id" to JsonPrimitive("older-$idx")),
                )
            }
            val openSnapWithOlder = buildOpenSessionSnapshot("sess-older", nowMs, entries300, older = 100)
            hostChannel.respond("sessions.list", YuyuJson.encodeToJsonElement(summaries1000.take(300)))
            hostChannel.handle("sessions.open") { openSnapWithOlder }
            hostChannel.handle("sessions.snapshot") { openSnapWithOlder }
            hostChannel.handle("sessions.page") {
                buildJsonObject {
                    put("entries", JsonArray(page100Entries))
                    put("older", JsonNull)
                }
            }
            host.scheduleRefresh()
            repeat(60) {
                main.idleFor(Duration.ofMillis(16))
                if (host.isOnline) return@repeat
                Thread.sleep(10)
            }
            val olderSession = host.sessionModel("sess-older")
            olderSession.open()
            repeat(60) {
                main.idleFor(Duration.ofMillis(16))
                if (olderSession.state.value.entries.size == 300) return@repeat
                Thread.sleep(10)
            }
            assertEquals(300, olderSession.state.value.entries.size)
            val loadOlderStart = System.nanoTime()
            val loadOlderJob = olderSession.loadOlderPage()!!
            val loadOlderMainNs = System.nanoTime() - loadOlderStart
            if (!loadOlderJob.isCompleted) {
                repeat(60) {
                    main.idleFor(Duration.ofMillis(16))
                    if (loadOlderJob.isCompleted) return@repeat
                    Thread.sleep(10)
                }
            }
            assertTrue("loadOlderPage(100) did not finish", loadOlderJob.isCompleted)
            val loadOlderDecodedOnMain = olderPageDecodeThreads.isEmpty() || olderPageDecodeThreads.any { it === mainThread }

            // 5D. ThreadState.apply 50 EntryAppendText chunks on a 300-entry thread (re-decoding JSON each chunk)
            val streamThread = ThreadState.fromSnapshot(snapshot300)
            streamThread.apply(
                listOf(
                    Patch.EntryAdd(
                        buildJsonObject {
                            put("kind", "agent")
                            put("id", "m-perf-stream")
                            put("markdown", "Initial paragraph. ".repeat(120))
                            put("attachments", JsonArray(emptyList()))
                            put("streaming", true)
                            put("at", nowMs)
                        },
                    ),
                ),
            )
            val appendStart = System.nanoTime()
            repeat(50) { i ->
                streamThread.apply(listOf(Patch.EntryAppendText("m-perf-stream", "chunk-$i streaming text ")))
            }
            val append50Ns = System.nanoTime() - appendStart

            // 5E. HostModel.observeHostEvents with 300 sessions: 36 session.summary events on Main thread
            val hostEventStart = System.nanoTime()
            repeat(36) { i ->
                hostChannel.tryEmitEvent(
                    "session.summary",
                    buildJsonObject {
                        put("rev", 1000L + i)
                        put(
                            "summary",
                            buildSessionSummaryJson(
                                id = "sess-${i % 3}",
                                title = "Busy ${i % 3}",
                                status = "running",
                                updatedAt = nowMs + i * 100.0,
                                turnStartedAt = nowMs - 30_000.0,
                            ),
                        )
                    },
                )
                main.idle()
            }
            val hostEvents36Ns = System.nanoTime() - hostEventStart

            // 5F. SHA-256 digests on Main thread: repeated DeviceCache.save (calls hashId) & ThreadMediaCacheStore.buildInlineKey(512KB)
            val hashStart = System.nanoTime()
            repeat(100) { deviceCache.save(cachedLists1000, "host-perf") }
            val hash100Ns = System.nanoTime() - hashStart

            val mediaStore = ThreadMediaCacheStore(File(tempDir, "media"))
            val inlinePayload512k = "A".repeat(512 * 1024)
            val mediaKeyStart = System.nanoTime()
            mediaStore.buildInlineKey("audio", "audio/mpeg", inlinePayload512k, "clip.mp3")
            val mediaKeyNs = System.nanoTime() - mediaKeyStart

            olderSession.close()

            val metrics = buildString {
                appendLine("PERF_METRIC[5_UI_THREAD_DISK_JSON_DIGEST]")
                appendLine("  DeviceCache.save(lists 1000): mainBlock=${fmtMs(saveListsMainNs)}ms, syncDiskWrite=$listsWrittenSyncOnMain")
                appendLine("  DeviceCache.save(thread 300): mainBlock=${fmtMs(saveThreadMainNs)}ms, syncDiskWrite=$threadWrittenSyncOnMain")
                appendLine("  DraftStore.save x50:          mainBlock=${fmtMs(draft50MainNs)}ms (${fmtMs(draft50MainNs / 50)}ms/op)")
                appendLine("  HostClient.sessionsDelta(1000): decodedOnMain=$sessionsDeltaDecodedOnMain, decodeReads=${deltaDecodeThreads.size}, mainBlock=${fmtMs(sessionsDeltaMainNs)}ms")
                appendLine("  SessionModel.loadOlderPage(100): decodedOnMain=$loadOlderDecodedOnMain, decodeReads=${olderPageDecodeThreads.size}, mainBlock=${fmtMs(loadOlderMainNs)}ms, entriesAfter=${olderSession.state.value.entries.size}")
                appendLine("  ThreadState.apply(50 appendText on 300-entry): total=${fmtMs(append50Ns)}ms (${fmtMs(append50Ns / 50)}ms/chunk)")
                appendLine("  HostModel 36 session.summary (300 sessions): total=${fmtMs(hostEvents36Ns)}ms (${fmtMs(hostEvents36Ns / 36)}ms/ev)")
                appendLine("  DeviceCache.save(lists) x100 (incl hashId): total=${fmtMs(hash100Ns)}ms")
                appendLine("  ThreadMediaCacheStore.buildInlineKey(512KB): total=${fmtMs(mediaKeyNs)}ms")
            }

            assertFalse("DeviceCache.save(lists) must not write to disk on main thread\n$metrics", listsWrittenSyncOnMain)
            assertFalse("DeviceCache.save(thread) must not write to disk on main thread\n$metrics", threadWrittenSyncOnMain)
            assertTrue("HostClient.sessionsDelta(1000) did not observe JSON decoding\n$metrics", deltaDecodeThreads.isNotEmpty())
            assertFalse("HostClient.sessionsDelta(1000) must decode JSON off main thread\n$metrics", sessionsDeltaDecodedOnMain)
            assertTrue("SessionModel.loadOlderPage(100) did not observe older page decoding\n$metrics", olderPageDecodeThreads.isNotEmpty())
            assertFalse("SessionModel.loadOlderPage(100) must decode older page off main thread\n$metrics", loadOlderDecodedOnMain)
            assertEquals("loadOlderPage(100) must prepend all 100 entries\n$metrics", 400, olderSession.state.value.entries.size)
        } finally {
            deviceCache.stopWriting()
            draftStore.stopWriting()
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
            tempDir.deleteRecursively()
        }
    }

    // =========================================================================
    // 6A. ComposerTray slice preserves blocking pending requests:
    //     "Reply instead -> Back to card" banner appears & PromptSuggestion yields
    // =========================================================================
    @Test
    fun composerTrayShowsBackToCardAndHidesSuggestionWhenRequestPending() {
        val nowMs = 1_764_000_000_000.0
        val pendingSessionId = "perf-pending-req"
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            val pendingEntries = listOf(
                buildJsonObject {
                    put("kind", "user")
                    put("id", "u-req-1")
                    put("content", buildJsonArray {
                        add(buildJsonObject {
                            put("type", "text")
                            put("text", "Run the deploy script")
                        })
                    })
                    put("at", nowMs - 20_000.0)
                },
                buildJsonObject {
                    put("kind", "tool")
                    put("id", "t-req-1")
                    put("title", "Run deploy.sh")
                    put("toolKind", "execute")
                    put("status", "pending")
                    put("content", JsonArray(emptyList()))
                    put("locations", JsonArray(emptyList()))
                    put("permission", buildJsonObject {
                        put("requestId", "perm-req-1")
                        put("options", buildJsonArray {
                            add(buildJsonObject {
                                put("id", "allow-once")
                                put("name", "Allow once")
                                put("kind", "allow_once")
                            })
                        })
                    })
                },
            )
            val pendingSnapshot = buildJsonObject {
                put("session", buildJsonObject {
                    put("id", pendingSessionId)
                    put("agentId", "claude-code")
                    put("projectPath", "/Users/demo/Projects/YuyuApp")
                    put("status", "ready")
                    put("title", "Pending approval session")
                    put("createdAt", nowMs - 120_000.0)
                    put("updatedAt", nowMs)
                    put("origin", "user")
                    put("queue", JsonArray(emptyList()))
                    put("queuePaused", false)
                    put("suggestion", "Suggested next prompt")
                })
                put("entries", JsonArray(pendingEntries))
                put("seq", 0)
            }

            channel.respond(
                "sessions.list",
                buildJsonArray {
                    add(buildSessionSummaryJson(pendingSessionId, "Pending approval session", "ready", nowMs))
                },
            )
            channel.handle("sessions.open") { pendingSnapshot }
            channel.handle("sessions.snapshot") { pendingSnapshot }
            channel.respondOk("sessions.watch")
            channel.respondOk("sessions.unwatch")
            channel.respondOk("sessions.show")
            channel.respondOk("sessions.attachEarly")
            host.scheduleRefresh()

            // First verify PromptSuggestion yields while a blocking request is pending and replyInsteadMode=false.
            val pendingModel = host.sessionModel(pendingSessionId)
            pendingModel.open()
            var suggestionShownWhenBlocked = false
            var suggestionTexts: List<String> = emptyList()
            withPerfScene(content = {
                ComposerTray(
                    board = sessionBoardWork(pendingSessionId, emptyList(), emptyList(), online = true),
                    openBoard = {},
                    sessionModel = pendingModel,
                    host = host,
                    onNavigate = {},
                    onOpenSideChat = {},
                )
            }) {
                assertTrue(
                    "Pending permission request and suggestion did not load in time",
                    pumpUntil {
                        host.isOnline &&
                            pendingModel.state.value.pendingRequests.size == 1 &&
                            pendingModel.state.value.activeSuggestion == "Suggested next prompt"
                    },
                )
                suggestionTexts = allTexts()
                suggestionShownWhenBlocked = suggestionTexts.any { it.contains("Suggested next prompt") }
            }
            pendingModel.close()

            // Next open SessionScreen, tap "Reply instead", and confirm the return-to-card strip is visible.
            var textsAfterReplyInstead: List<String> = emptyList()
            withPerfScene(content = {
                SessionScreen(
                    app = app,
                    host = host,
                    sessionRef = SessionRef(host.id, pendingSessionId),
                    onBack = {},
                    onNavigate = {},
                )
            }) {
                assertTrue(
                    "Pending permission request did not load in SessionScreen",
                    pumpUntil { host.isOnline && pendingModel.state.value.pendingRequests.size == 1 },
                )
                assertTrue(
                    "Expected RequestDock to show 'Reply instead'; texts=${allTexts()}",
                    allTexts().contains("Reply instead"),
                )
                clickText("Reply instead")
                assertTrue(
                    "Reply instead mode did not engage",
                    pumpUntil { pendingModel.state.value.replyInsteadMode },
                )
                repeat(10) { pumpFrame(32L) }
                textsAfterReplyInstead = allTexts()
            }

            assertTrue(
                "ComposerTray must show 'Replying instead of answering request' banner (suggestionShown=$suggestionShownWhenBlocked); saw=$textsAfterReplyInstead",
                textsAfterReplyInstead.contains("Replying instead of answering request"),
            )
            assertTrue(
                "ComposerTray must show 'Back to card' action; saw=$textsAfterReplyInstead",
                textsAfterReplyInstead.contains("Back to card"),
            )
            assertFalse(
                "PromptSuggestion must stay hidden while a blocking pending request is unanswered; saw=$suggestionTexts",
                suggestionShownWhenBlocked,
            )
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 6B. ComposerTray slice preserves hasTurns when olderCursor != null and
    //     the latest page contains no User entries, while streaming stays 0 recompositions
    // =========================================================================
    @Test
    fun composerTrayPreservesHasTurnsWithOlderCursorWithoutUserEntries() {
        val nowMs = 1_764_000_000_000.0
        val longTailSessionId = "perf-long-tail"
        val app = AppModel(RuntimeEnvironment.getApplication())
        val counters = RecompositionCounters()
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            // Latest page contains ONLY non-User entries, with olderCursor = 40.
            val tailOnlyEntries = listOf(
                buildJsonObject {
                    put("kind", "thought")
                    put("id", "th-tail-only")
                    put("markdown", "Continuing multi-step tool run.")
                    put("streaming", false)
                },
                buildJsonObject {
                    put("kind", "tool")
                    put("id", "t-tail-only")
                    put("title", "Inspect build output")
                    put("toolKind", "read")
                    put("status", "completed")
                    put("content", JsonArray(emptyList()))
                    put("locations", JsonArray(emptyList()))
                },
                buildJsonObject {
                    put("kind", "agent")
                    put("id", "m-tail-only")
                    put("markdown", "Still working on the final step.")
                    put("attachments", JsonArray(emptyList()))
                    put("streaming", true)
                    put("at", nowMs - 1_000.0)
                },
            )
            val longTailSnapshot = buildOpenSessionSnapshot(
                sessionId = longTailSessionId,
                nowMs = nowMs,
                entries = tailOnlyEntries,
                older = 40,
            )

            channel.respond(
                "sessions.list",
                buildJsonArray {
                    add(buildSessionSummaryJson(longTailSessionId, "Long tail session", "ready", nowMs))
                },
            )
            channel.respond(
                "agentProviders.listAll",
                buildJsonObject {
                    put(
                        "claude-code",
                        buildJsonObject {
                            put("bindings", JsonArray(emptyList()))
                            put("officialDisabled", true)
                        },
                    )
                },
            )
            channel.handle("sessions.open") { longTailSnapshot }
            channel.handle("sessions.snapshot") { longTailSnapshot }
            channel.respondOk("sessions.watch")
            channel.respondOk("sessions.unwatch")
            channel.respondOk("sessions.show")
            channel.respondOk("sessions.attachEarly")
            host.scheduleRefresh()

            val longTailModel = host.sessionModel(longTailSessionId)
            longTailModel.open()
            withPerfScene(counters = counters, content = {
                ComposerTray(
                    board = sessionBoardWork(longTailSessionId, emptyList(), emptyList(), online = true),
                    openBoard = {},
                    sessionModel = longTailModel,
                    host = host,
                    onNavigate = {},
                    onOpenSideChat = {},
                )
            }) {
                assertTrue(
                    "Long tail session and agentProviders did not load in time",
                    pumpUntil {
                        host.isOnline &&
                            host.state.value.isOfficialDisabled("claude-code") &&
                            longTailModel.state.value.olderCursor == 40 &&
                            longTailModel.state.value.entries.size == 3
                    },
                )
                val tailTexts = allTexts()
                assertFalse(
                    "Long session with olderCursor != null must not be treated as empty ('No sources'); saw=$tailTexts",
                    tailTexts.contains("No sources"),
                )

                counters.reset()
                repeat(12) { idx ->
                    channel.tryEmitEvent(
                        "session.patches",
                        buildJsonObject {
                            put("batch", buildJsonObject {
                                put("sessionId", longTailSessionId)
                                put("seq", idx + 1)
                                put("patches", buildJsonArray {
                                    add(buildJsonObject {
                                        put("op", "entry.appendText")
                                        put("id", "m-tail-only")
                                        put("text", "stream-$idx ")
                                    })
                                })
                            })
                        },
                    )
                    longTailModel.flushPendingPatches()
                    pumpFrame(0L)
                }
                assertEquals(
                    "Streaming agent text on long tail session must still cause 0 ComposerTray recompositions",
                    0,
                    counters.get("ComposerTray"),
                )
            }
            longTailModel.close()
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 7. DecisionCompareSheet Swipe drag 20 steps: 0 extra decodes, no blank flash,
    //    and DecisionPreviewView resize uses placeholderMemoryCacheKey
    // =========================================================================
    @Test
    fun decisionCompareSwipeDoesNotRedecodeOrFlashBlank() {
        val largePng = generateSolidPng(width = 3000, height = 4000)
        val largePngB64 = Base64.getEncoder().encodeToString(largePng)

        val decodeStarts = AtomicInteger(0)
        val leftDecodeStarts = AtomicInteger(0)
        val leftRequestStarts = AtomicInteger(0)
        val leftBlankStarts = AtomicInteger(0)
        val completedKeys = CopyOnWriteArrayList<String>()
        val observedPlaceholders = CopyOnWriteArrayList<Pair<String?, String?>>()
        var trackingDrag = false
        lateinit var loader: ImageLoader

        val listener = object : EventListener {
            override fun onStart(request: ImageRequest) {
                val key = request.memoryCacheKey?.key
                val placeholder = request.placeholderMemoryCacheKey?.key
                observedPlaceholders += key to placeholder
                if (key != null && key.contains("blob-swipe-left")) {
                    leftRequestStarts.incrementAndGet()
                    if (trackingDrag) {
                        val hitCache = request.memoryCacheKey?.let { loader.memoryCache?.get(it) } != null
                        val hitPlaceholder = request.placeholderMemoryCacheKey?.let { loader.memoryCache?.get(it) } != null
                        if (!hitCache && !hitPlaceholder) {
                            leftBlankStarts.incrementAndGet()
                        }
                    }
                }
            }

            override fun decodeStart(request: ImageRequest, decoder: Decoder, options: Options) {
                decodeStarts.incrementAndGet()
                if (request.memoryCacheKey?.key?.contains("blob-swipe-left") == true) {
                    leftDecodeStarts.incrementAndGet()
                }
            }

            override fun onSuccess(request: ImageRequest, result: SuccessResult) {
                val key = result.memoryCacheKey?.key ?: request.memoryCacheKey?.key
                if (key != null) completedKeys += key
            }
        }

        val appContext = RuntimeEnvironment.getApplication()
        loader = ImageLoader.Builder(appContext)
            .allowHardware(false)
            .eventListener(listener)
            .build()
        Coil.setImageLoader(loader)
        sessionBlobCache.clear()

        val app = AppModel(appContext)
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            channel.handle("sessions.blob") {
                buildJsonObject {
                    put("mimeType", "image/png")
                    put("bytes", largePngB64)
                }
            }
            host.scheduleRefresh()
            val main = shadowOf(Looper.getMainLooper())
            repeat(60) {
                main.idleFor(Duration.ofMillis(16))
                if (host.isOnline) return@repeat
                Thread.sleep(10)
            }

            val optLeft = DecisionOption(
                id = "opt-left",
                label = "Option Left",
                preview = DecisionOptionPreview.Image(blobId = "blob-swipe-left"),
            )
            val optRight = DecisionOption(
                id = "opt-right",
                label = "Option Right",
                preview = DecisionOptionPreview.Image(blobId = "blob-swipe-right"),
            )
            val compareEntry = DecisionEntry(
                id = "dec-swipe",
                title = "Compare mockups",
                compare = DecisionCompareMode.SWIPE,
                status = DecisionStatus.WAITING,
                options = listOf(optLeft, optRight),
            )

            // 7A. Drag swipe divider across 20 steps: 0 extra decodes and left preview never clears.
            // Use density=1f matching @Config qualifiers="w411dp-h891dp-mdpi" so Dialog window fits all stage + option rows.
            var decodesBeforeDrag = 0
            var decodesAfterDrag = 0
            var leftDecodesBeforeDrag = 0
            var leftDecodesAfterDrag = 0
            var leftStartsBeforeDrag = 0
            var leftStartsAfterDrag = 0
            var blankStartsDuringDrag = 0
            var minLeftStageWidth = Float.MAX_VALUE
            var stageWidth = 0f

            withPerfScene(widthDp = 411, heightDp = 891, density = 1f, content = {
                DecisionCompareSheet(
                    entry = compareEntry,
                    sessionId = "s-swipe",
                    host = host,
                    selectedOptionId = "opt-right",
                    onSelectOption = {},
                    onPick = {},
                    onDismiss = {},
                )
            }) {
                val settled = pumpUntil(maxSteps = 100, sleepMs = 15L) {
                    val dlg = latestDialogWindow() ?: return@pumpUntil false
                    val nodes = allNodes(dlg)
                    val hasLeftStage = nodes.any {
                        it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Option Left") == true &&
                            it.boundsInRoot.height > 200f
                    }
                    val hasRightStage = nodes.any {
                        it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Option Right") == true &&
                            it.boundsInRoot.height > 200f
                    }
                    hasLeftStage && hasRightStage &&
                        completedKeys.any { it.contains("blob-swipe-left") && it.endsWith("x260") } &&
                        completedKeys.any { it.contains("blob-swipe-right") && it.endsWith("x260") } &&
                        completedKeys.count { it.contains("blob-swipe-left") } >= 2 &&
                        completedKeys.count { it.contains("blob-swipe-right") } >= 2
                }
                assertTrue(
                    "DecisionCompareSheet dialog and initial stage images did not settle " +
                        "(dlg=${latestDialogWindow() != null}, completed=$completedKeys)",
                    settled,
                )

                val dialogWindow = requireNotNull(latestDialogWindow())
                val root = dialogWindow.descendants.filterIsInstance<RootForTest>().single() as View
                val rightStageNode = allNodes(dialogWindow)
                    .filter { it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Option Right") == true }
                    .maxBy { it.boundsInRoot.height }
                val stageBounds = rightStageNode.boundsInRoot
                stageWidth = stageBounds.width
                assertTrue("Expected full swipe stage width > 300px; got $stageBounds", stageBounds.width > 300f)

                decodesBeforeDrag = decodeStarts.get()
                leftDecodesBeforeDrag = leftDecodeStarts.get()
                leftStartsBeforeDrag = leftRequestStarts.get()
                trackingDrag = true

                val downTime = SystemClock.uptimeMillis()
                fun dispatchTouch(action: Int, x: Float, y: Float): Boolean {
                    val now = SystemClock.uptimeMillis()
                    val props = arrayOf(
                        MotionEvent.PointerProperties().apply {
                            id = 0
                            toolType = MotionEvent.TOOL_TYPE_FINGER
                        },
                    )
                    val coords = arrayOf(
                        MotionEvent.PointerCoords().apply {
                            this.x = x
                            this.y = y
                            pressure = 1f
                            size = 1f
                        },
                    )
                    val ev = MotionEvent.obtain(
                        downTime,
                        now,
                        action,
                        1,
                        props,
                        coords,
                        0,
                        0,
                        1f,
                        1f,
                        0,
                        0,
                        InputDevice.SOURCE_TOUCHSCREEN,
                        0,
                    )
                    return try {
                        root.dispatchTouchEvent(ev)
                    } finally {
                        ev.recycle()
                    }
                }

                val dragY = stageBounds.center.y
                dispatchTouch(MotionEvent.ACTION_DOWN, stageBounds.left + stageBounds.width * 0.50f, dragY)
                pumpFrame(16L)
                // Prime past touch slop, then sweep 20 distinct positions across the stage.
                dispatchTouch(MotionEvent.ACTION_MOVE, stageBounds.left + stageBounds.width * 0.12f, dragY)
                pumpFrame(16L)
                var lastX = stageBounds.left + stageBounds.width * 0.12f
                for (step in 0 until 20) {
                    val ratio = 0.15f + (0.70f * step / 19f)
                    lastX = stageBounds.left + stageBounds.width * ratio
                    assertTrue(
                        "Swipe drag step $step was not consumed by compare stage",
                        dispatchTouch(MotionEvent.ACTION_MOVE, lastX, dragY),
                    )
                    pumpFrame(16L)
                    val leftStageNode = allNodes(dialogWindow)
                        .filter { it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains("Option Left") == true }
                        .maxByOrNull { it.boundsInRoot.height }
                    val w = leftStageNode?.boundsInRoot?.width ?: 0f
                    if (w < minLeftStageWidth) minLeftStageWidth = w
                }
                dispatchTouch(MotionEvent.ACTION_UP, lastX, dragY)
                repeat(10) {
                    pumpFrame(16L)
                    Thread.sleep(15L)
                }
                trackingDrag = false
                decodesAfterDrag = decodeStarts.get()
                leftDecodesAfterDrag = leftDecodeStarts.get()
                leftStartsAfterDrag = leftRequestStarts.get()
                blankStartsDuringDrag = leftBlankStarts.get()
            }

            // 7B. When DecisionPreviewView container genuinely resizes, placeholderMemoryCacheKey must hold previous key.
            val resizeOpt = DecisionOption(
                id = "opt-resize",
                label = "Resize Option",
                preview = DecisionOptionPreview.Image(blobId = "blob-swipe-resize"),
            )
            val widthState = mutableStateOf(114.dp)
            val heightState = mutableStateOf(74.dp)
            var resizeInitialKey = ""
            var resizePlaceholderKey: String? = null
            withPerfScene(widthDp = 411, heightDp = 891, density = 3f, content = {
                Box(Modifier.size(width = widthState.value, height = heightState.value)) {
                    DecisionPreviewView(
                        option = resizeOpt,
                        letter = "A",
                        sessionId = "s-swipe",
                        host = host,
                        modifier = Modifier.size(width = widthState.value, height = heightState.value),
                    )
                }
            }) {
                assertTrue(
                    "Initial resize preview did not load at 342x222",
                    pumpUntil(maxSteps = 80, sleepMs = 15L) {
                        completedKeys.any { it.contains("blob-swipe-resize") && it.endsWith(":342x222") }
                    },
                )
                resizeInitialKey = completedKeys.first { it.contains("blob-swipe-resize") && it.endsWith(":342x222") }

                widthState.value = 300.dp
                heightState.value = 200.dp
                assertTrue(
                    "Resized preview did not load at 900x600",
                    pumpUntil(maxSteps = 80, sleepMs = 15L) {
                        completedKeys.any { it.contains("blob-swipe-resize") && it.endsWith(":900x600") }
                    },
                )
                resizePlaceholderKey = observedPlaceholders.lastOrNull { (key, _) ->
                    key != null && key.contains("blob-swipe-resize") && key.endsWith(":900x600")
                }?.second
            }

            val swipeReport = "decodes=$decodesBeforeDrag->$decodesAfterDrag, " +
                "leftDecodes=$leftDecodesBeforeDrag->$leftDecodesAfterDrag, " +
                "leftStarts=$leftStartsBeforeDrag->$leftStartsAfterDrag, " +
                "leftBlankStarts=$blankStartsDuringDrag, " +
                "minLeftStageWidth=$minLeftStageWidth, stageWidth=$stageWidth, " +
                "resizePlaceholder=$resizePlaceholderKey (expected=$resizeInitialKey)"
            assertEquals(
                "Dragging swipe divider 20 steps must not trigger extra Coil decodes ($swipeReport)",
                decodesBeforeDrag,
                decodesAfterDrag,
            )
            assertEquals(
                "Dragging swipe divider 20 steps must not re-decode left option ($swipeReport)",
                leftDecodesBeforeDrag,
                leftDecodesAfterDrag,
            )
            assertEquals(
                "Dragging swipe divider 20 steps must not restart left image request ($swipeReport)",
                leftStartsBeforeDrag,
                leftStartsAfterDrag,
            )
            assertEquals(
                "Left image must never flash blank during 20 swipe steps ($swipeReport)",
                0,
                blankStartsDuringDrag,
            )
            assertTrue(
                "Left image must remain laid out at full stage size across all 20 drag steps ($swipeReport)",
                minLeftStageWidth >= stageWidth - 2f,
            )
            assertEquals(
                "Resized DecisionPreviewView must set placeholderMemoryCacheKey to previously loaded sized key ($swipeReport)",
                resizeInitialKey,
                resizePlaceholderKey,
            )
        } finally {
            Coil.reset()
            sessionBlobCache.clear()
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    // =========================================================================
    // 8. SubagentCard for a session_started entry whose target session has
    //    parentId == null (another project / top-level / detached) must still
    //    show its title and "Needs your answer" status, and stay live on updates
    // =========================================================================
    @Test
    fun subagentCardShowsStartedTopLevelSessionTitleAndWaitingStatus() {
        val nowMs = 1_764_000_000_000.0
        val currentSessionId = "perf-caller-session"
        val startedSessionId = "perf-started-top-level"
        val unrelatedSessionId = "perf-unrelated-busy"
        val app = AppModel(RuntimeEnvironment.getApplication())
        val counters = RecompositionCounters()
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            val callerEntries = listOf(
                buildJsonObject {
                    put("kind", "user")
                    put("id", "u-caller-1")
                    put("content", buildJsonArray {
                        add(buildJsonObject {
                            put("type", "text")
                            put("text", "Start a separate billing hotfix session.")
                        })
                    })
                    put("at", nowMs - 20_000.0)
                },
                buildJsonObject {
                    put("kind", "session_started")
                    put("id", "sa-started-1")
                    put("sessionId", startedSessionId)
                },
            )
            val callerSnapshot = buildOpenSessionSnapshot(
                sessionId = currentSessionId,
                nowMs = nowMs,
                entries = callerEntries,
            )

            // Target session has NO parentId (opened in another project / top-level) and waits for permission.
            val startedSummaryWaiting = buildJsonObject {
                put("id", startedSessionId)
                put("agentId", "claude-code")
                put("projectPath", "/Users/demo/Projects/BillingService")
                put("title", "Deploy billing hotfix")
                put("status", "awaiting_permission")
                put("attention", "permission")
                put("permissionCount", 1)
                put("createdAt", nowMs - 15_000.0)
                put("updatedAt", nowMs - 1_000.0)
                put("origin", "user")
                put("branch", "fix/billing")
                put("model", "claude-sonnet-4-6")
            }

            channel.respond(
                "sessions.list",
                buildJsonArray {
                    add(buildSessionSummaryJson(currentSessionId, "Caller session", "ready", nowMs))
                    add(startedSummaryWaiting)
                    add(buildSessionSummaryJson(unrelatedSessionId, "Unrelated busy", "running", nowMs - 500.0, nowMs - 30_000.0))
                },
            )
            channel.handle("sessions.open") { callerSnapshot }
            channel.handle("sessions.snapshot") { callerSnapshot }
            channel.respondOk("sessions.watch")
            channel.respondOk("sessions.unwatch")
            channel.respondOk("sessions.show")
            channel.respondOk("sessions.attachEarly")
            host.scheduleRefresh()

            val callerModel = host.sessionModel(currentSessionId)
            withPerfScene(counters = counters, content = {
                SessionScreen(
                    app = app,
                    host = host,
                    sessionRef = SessionRef(host.id, currentSessionId),
                    onBack = {},
                    onNavigate = {},
                )
            }) {
                assertTrue(
                    "Caller session and started top-level summary did not load in time",
                    pumpUntil {
                        host.isOnline &&
                            callerModel.state.value.entries.size == 2 &&
                            host.state.value.session(startedSessionId)?.permissionCount == 1
                    },
                )
                val initialTexts = allTexts()
                assertTrue(
                    "SubagentCard must show the started top-level session's title 'Deploy billing hotfix'; saw=$initialTexts",
                    initialTexts.contains("Deploy billing hotfix"),
                )
                assertTrue(
                    "SubagentCard must show 'Needs your answer' when started top-level session waits; saw=$initialTexts",
                    initialTexts.contains("Needs your answer"),
                )

                // Unrelated session summary updates must still cause 0 SessionScreen recompositions.
                counters.reset()
                repeat(10) { i ->
                    channel.tryEmitEvent(
                        "session.summary",
                        buildJsonObject {
                            put("rev", 2000L + i)
                            put(
                                "summary",
                                buildSessionSummaryJson(
                                    id = unrelatedSessionId,
                                    title = "Unrelated busy",
                                    status = "running",
                                    updatedAt = nowMs + (i + 1) * 100.0,
                                    turnStartedAt = nowMs - 30_000.0,
                                ),
                            )
                        },
                    )
                    pumpFrame(0L)
                }
                assertEquals(
                    "Unrelated session updates must not recompose SessionScreen",
                    0,
                    counters.get("SessionScreen"),
                )
                assertEquals(
                    "Unrelated session updates must not recompose SubagentCard",
                    0,
                    counters.get("SubagentCard"),
                )

                // Updating the started top-level session itself must reflect immediately on the card.
                channel.tryEmitEvent(
                    "session.summary",
                    buildJsonObject {
                        put("rev", 2050L)
                        put(
                            "summary",
                            buildSessionSummaryJson(
                                id = startedSessionId,
                                title = "Deploy billing hotfix",
                                status = "running",
                                updatedAt = nowMs + 5_000.0,
                                turnStartedAt = nowMs,
                            ),
                        )
                    },
                )
                assertTrue(
                    "SubagentCard must immediately update to 'Working…' when started session resumes; saw=${allTexts()}",
                    pumpUntil { allTexts().contains("Working…") },
                )
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    /** Generates a genuine uncompressed-RGB-source PNG of [width]x[height] without allocating a full Bitmap. */
    private fun generateSolidPng(width: Int, height: Int): ByteArray {
        val out = ByteArrayOutputStream(64 * 1024)
        // PNG file signature
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))

        fun writeChunk(type: String, data: ByteArray) {
            val typeBytes = type.toByteArray(Charsets.US_ASCII)
            val dos = DataOutputStream(out)
            dos.writeInt(data.size)
            dos.write(typeBytes)
            dos.write(data)
            val crc = CRC32()
            crc.update(typeBytes)
            crc.update(data)
            dos.writeInt(crc.value.toInt())
        }

        // IHDR: width, height, bitDepth=8, colorType=2 (RGB), compression=0, filter=0, interlace=0
        val ihdr = ByteArrayOutputStream(13).apply {
            DataOutputStream(this).apply {
                writeInt(width)
                writeInt(height)
                writeByte(8)
                writeByte(2)
                writeByte(0)
                writeByte(0)
                writeByte(0)
            }
        }.toByteArray()
        writeChunk("IHDR", ihdr)

        // IDAT: stream scanlines directly into DeflaterOutputStream (reuses a single 9 KB row buffer)
        val compressed = ByteArrayOutputStream(32 * 1024)
        val row = ByteArray(1 + width * 3)
        row[0] = 0 // Filter type None
        for (x in 0 until width) {
            val off = 1 + x * 3
            row[off] = ((x * 255) / width).toByte()
            row[off + 1] = 0x64
            row[off + 2] = 0xC8.toByte()
        }
        DeflaterOutputStream(compressed).use { deflater ->
            repeat(height) {
                deflater.write(row)
            }
        }
        writeChunk("IDAT", compressed.toByteArray())
        writeChunk("IEND", ByteArray(0))
        return out.toByteArray()
    }
}
