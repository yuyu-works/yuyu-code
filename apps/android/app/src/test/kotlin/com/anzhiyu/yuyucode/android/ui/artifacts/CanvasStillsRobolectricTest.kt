package com.anzhiyu.yuyucode.android.ui.artifacts

import android.app.Application
import android.graphics.Bitmap
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.CanvasDocument
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CanvasStillsRobolectricTest {

    private fun syntheticCanvas(count: Int): CanvasDocument = CanvasDocument(
        canvases = listOf(CanvasDocument.Sheet("s1", "Sheet 1")),
        pages = (0 until count).map { i ->
            CanvasDocument.Page(
                id = "p$i",
                canvas = "s1",
                name = "Screen ${i + 1}",
                file = "p$i.html",
                x = i * 430.0,
                y = 0.0,
                width = 390.0,
                height = 844.0,
            )
        },
        notes = emptyList(),
    )

    private fun LargeTextAndNarrowLayoutTest.Scene.waitUntil(
        message: String,
        maxFrames: Int = 80,
        condition: () -> Boolean,
    ) {
        repeat(maxFrames) {
            draw()
            if (condition()) return
        }
        error("Condition not met: $message; texts=${textNodes().values.map { it.layoutInput.text.text }}")
    }

    private fun LargeTextAndNarrowLayoutTest.Scene.hasTag(tag: String): Boolean =
        allNodes().any { it.config.getOrNull(SemanticsProperties.TestTag) == tag }

    private fun LargeTextAndNarrowLayoutTest.Scene.clickTag(tag: String) {
        val node = allNodes().first { it.config.getOrNull(SemanticsProperties.TestTag) == tag }
        assertTrue("Expected clickable $tag", clickableAncestor(node).config[SemanticsActions.OnClick].action!!.invoke())
    }

    private fun withHost(block: (HostModel) -> Unit) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 7 }),
            FixtureChannel(),
            deviceCache = null,
            app = app,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            block(host)
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun stillsRemainAfterEnteringAndExitingFocusModeWithoutRecapturing() = withHost { host ->
        val doc = syntheticCanvas(7)
        val layout = doc.layout("s1") { true }
        val fetchCounts = ConcurrentHashMap<String, AtomicInteger>()
        val activeRenderers = mutableSetOf<Int>()
        var maxConcurrentLive = 0

        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, locale = "en", content = {
            InteractiveCanvasArtifactView(
                sandboxHostId = host.id,
                artifactId = "art-7",
                document = doc,
                layout = layout,
                initialFrameId = null,
                version = 1,
                activeSheetId = "s1",
                runtimeScript = "",
                threads = emptyList(),
                activeSessions = emptyList(),
                host = host,
                fetchFile = { _, path ->
                    fetchCounts.computeIfAbsent(path) { AtomicInteger(0) }.incrementAndGet()
                    "<html><body>$path</body></html>".toByteArray(Charsets.UTF_8)
                },
                onRuntimeMessage = { _, _ -> },
                onExternalLink = {},
                onSelectSheet = {},
                onCurrentPageChanged = {},
                onLongPressPin = {},
                onTapPin = {},
                onOpenSession = {},
                contentSignature = "v1",
                isHostOnline = true,
                previewRenderer = { spec, mod ->
                    Box(mod)
                    DisposableEffect(spec.pageIndex) {
                        activeRenderers.add(spec.pageIndex)
                        if (activeRenderers.size > maxConcurrentLive) maxConcurrentLive = activeRenderers.size
                        onDispose { activeRenderers.remove(spec.pageIndex) }
                    }
                    LaunchedEffect(spec.pageIndex, spec.version, spec.pageFile, spec.retryNonce) {
                        val loaded = runCatching { spec.fetchFile(spec.version, spec.pageFile) }.getOrNull()
                        if (loaded == null) {
                            spec.onFetchFailed()
                        } else {
                            spec.onPainted()
                            if (spec.needsStill) {
                                val bmp = Bitmap.createBitmap(
                                    spec.targetStillSize.widthPx,
                                    spec.targetStillSize.heightPx,
                                    Bitmap.Config.ARGB_8888,
                                )
                                spec.onStillCaptured(bmp)
                            }
                        }
                    }
                },
            )
        }) {
            waitUntil("all 7 stills captured") {
                (0 until 7).all { hasTag("canvas-still-$it") }
            }
            assertTrue("max concurrent live renderers ($maxConcurrentLive) must be <= 3", maxConcurrentLive <= CANVAS_MAX_LIVE_FRAMES)
            for (i in 0 until 7) {
                assertEquals("page $i fetched once", 1, fetchCounts["p$i.html"]?.get())
            }

            // Enter single-page focus mode via the Focus button.
            val (focusText, _) = findTextNode("Focus")
            assertTrue(clickableAncestor(focusText).config[SemanticsActions.OnClick].action!!.invoke())
            waitUntil("focus overlay opened") { hasText("Canvas") && hasTag("canvas-focused-web") }
            assertEquals("canvas preview WebViews step down while focused", 0, activeRenderers.size)

            // Exit focus mode back to the canvas stage.
            val (backText, _) = findTextNode("Canvas")
            assertTrue(clickableAncestor(backText).config[SemanticsActions.OnClick].action!!.invoke())
            waitUntil("focus overlay closed") { !hasText("Canvas") }

            // Every still remains visible and non-selected frames 1..6 were never re-fetched.
            for (i in 0 until 7) {
                assertTrue("still $i should remain after focus exit", hasTag("canvas-still-$i"))
            }
            for (i in 1 until 7) {
                assertEquals("non-selected page $i should not re-run", 1, fetchCounts["p$i.html"]?.get())
            }
        }
    }

    @Test
    fun failedFetchShowsRetryPromptAndRecoversAfterTapAndReconnectAutoRetriesOnce() = withHost { host ->
        val doc = syntheticCanvas(2)
        val layout = doc.layout("s1") { true }
        val p0Attempts = AtomicInteger(0)
        val p1Attempts = AtomicInteger(0)
        val p0ShouldFail = mutableStateOf(true)
        val hostOnline = mutableStateOf(false)

        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, locale = "zh-CN", content = {
            InteractiveCanvasArtifactView(
                sandboxHostId = host.id,
                artifactId = "art-retry",
                document = doc,
                layout = layout,
                initialFrameId = null,
                version = 1,
                activeSheetId = "s1",
                runtimeScript = "",
                threads = emptyList(),
                activeSessions = emptyList(),
                host = host,
                fetchFile = { _, path ->
                    if (path == "p0.html") {
                        p0Attempts.incrementAndGet()
                        if (p0ShouldFail.value) throw IOException("offline")
                    } else {
                        p1Attempts.incrementAndGet()
                        throw IOException("still offline")
                    }
                    "<html><body>ok</body></html>".toByteArray(Charsets.UTF_8)
                },
                onRuntimeMessage = { _, _ -> },
                onExternalLink = {},
                onSelectSheet = {},
                onCurrentPageChanged = {},
                onLongPressPin = {},
                onTapPin = {},
                onOpenSession = {},
                contentSignature = "v1",
                isHostOnline = hostOnline.value,
                previewRenderer = { spec, mod ->
                    Box(mod)
                    LaunchedEffect(spec.pageIndex, spec.version, spec.pageFile, spec.retryNonce) {
                        val loaded = runCatching { spec.fetchFile(spec.version, spec.pageFile) }.getOrNull()
                        if (loaded == null) {
                            spec.onFetchFailed()
                        } else {
                            spec.onPainted()
                            if (spec.needsStill) {
                                val bmp = Bitmap.createBitmap(
                                    spec.targetStillSize.widthPx,
                                    spec.targetStillSize.heightPx,
                                    Bitmap.Config.ARGB_8888,
                                )
                                spec.onStillCaptured(bmp)
                            }
                        }
                    }
                },
            )
        }) {
            waitUntil("retry text shown for failed frames") {
                hasText("没取到，点一下重试") && p0Attempts.get() == 1 && p1Attempts.get() == 1
            }

            // Reconnect auto-retries each failed frame once (still failing -> stays on prompt without looping).
            hostOnline.value = true
            waitUntil("single reconnect auto-retry ran") {
                p0Attempts.get() == 2 && p1Attempts.get() == 2 && hasText("没取到，点一下重试")
            }

            // A second disconnect/reconnect does not auto-retry again.
            hostOnline.value = false
            settle()
            hostOnline.value = true
            settle()
            assertEquals(2, p0Attempts.get())
            assertEquals(2, p1Attempts.get())

            // Allow p0 to succeed and tap frame 0 to retry manually -> still renders.
            p0ShouldFail.value = false
            clickTag("canvas-frame-0")
            waitUntil("frame 0 recovered with still after tap") {
                hasTag("canvas-still-0") && p0Attempts.get() == 3
            }
            assertFalse(hasTag("canvas-still-1"))
        }
    }

    @Test
    fun lowMemoryResumesCaptureAfterCooldownAndInterruptedFrameRetries() = withHost { host ->
        val doc = syntheticCanvas(4)
        val layout = doc.layout("s1") { true }
        val allowOthers = mutableStateOf(false)
        val lowMemSignal = mutableIntStateOf(0)
        val activeBackground = mutableSetOf<Int>()

        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, locale = "en", content = {
            InteractiveCanvasArtifactView(
                sandboxHostId = host.id,
                artifactId = "art-lowmem",
                document = doc,
                layout = layout,
                initialFrameId = null,
                version = 1,
                activeSheetId = "s1",
                runtimeScript = "",
                threads = emptyList(),
                activeSessions = emptyList(),
                host = host,
                fetchFile = { _, path -> "<html><body>$path</body></html>".toByteArray(Charsets.UTF_8) },
                onRuntimeMessage = { _, _ -> },
                onExternalLink = {},
                onSelectSheet = {},
                onCurrentPageChanged = {},
                onLongPressPin = {},
                onTapPin = {},
                onOpenSession = {},
                contentSignature = "v1",
                isHostOnline = true,
                lowMemorySignal = lowMemSignal.intValue,
                lowMemoryPauseMs = 250L,
                previewRenderer = { spec, mod ->
                    Box(mod)
                    DisposableEffect(spec.pageIndex) {
                        if (spec.pageIndex != 0) activeBackground.add(spec.pageIndex)
                        onDispose { activeBackground.remove(spec.pageIndex) }
                    }
                    LaunchedEffect(spec.pageIndex, spec.version, spec.pageFile, spec.retryNonce, allowOthers.value) {
                        if (spec.pageIndex != 0 && !allowOthers.value) return@LaunchedEffect
                        val loaded = runCatching { spec.fetchFile(spec.version, spec.pageFile) }.getOrNull()
                        if (loaded == null) {
                            spec.onFetchFailed()
                        } else {
                            spec.onPainted()
                            if (spec.needsStill) {
                                val bmp = Bitmap.createBitmap(
                                    spec.targetStillSize.widthPx,
                                    spec.targetStillSize.heightPx,
                                    Bitmap.Config.ARGB_8888,
                                )
                                spec.onStillCaptured(bmp)
                            }
                        }
                    }
                },
            )
        }) {
            waitUntil("selected frame 0 captured while background frame is in-flight") {
                hasTag("canvas-still-0") && activeBackground.isNotEmpty()
            }
            val interruptedPage = activeBackground.first()

            // Trigger low-memory while background capture is in-flight (hard pause interrupts it).
            lowMemSignal.intValue = 1
            waitUntil("in-flight background capture released during low-memory pause") {
                activeBackground.isEmpty() && !hasTag("canvas-still-$interruptedPage")
            }

            // Allow background captures to finish once the low-memory pause expires.
            allowOthers.value = true
            waitUntil("all 4 stills complete after low-memory pause recovers", maxFrames = 120) {
                (0 until 4).all { hasTag("canvas-still-$it") }
            }
        }
    }

    @Test
    fun focusModeBlankPageDoesNotFreezeCanvasAndVersionShrinkClampsSelection() = withHost { host ->
        val docWithBlank = CanvasDocument(
            canvases = listOf(CanvasDocument.Sheet("s1", "Sheet 1")),
            pages = listOf(
                CanvasDocument.Page(id = "p0", canvas = "s1", name = "Screen 1", file = "p0.html", x = 0.0, y = 0.0, width = 390.0, height = 844.0),
                CanvasDocument.Page(id = "p1", canvas = "s1", name = "Draft", file = "missing.html", x = 430.0, y = 0.0, width = 390.0, height = 844.0),
                CanvasDocument.Page(id = "p2", canvas = "s1", name = "Screen 3", file = "p2.html", x = 860.0, y = 0.0, width = 390.0, height = 844.0),
            ),
            notes = emptyList(),
        )
        val docShrunk = syntheticCanvas(2)
        val activeDoc = mutableStateOf(docWithBlank)
        val activeVersion = mutableIntStateOf(2)
        val activeSig = mutableStateOf("v2")

        LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, locale = "en", content = {
            val doc = activeDoc.value
            val layout = doc.layout("s1") { it != "missing.html" }
            InteractiveCanvasArtifactView(
                sandboxHostId = host.id,
                artifactId = "art-edge",
                document = doc,
                layout = layout,
                initialFrameId = null,
                version = activeVersion.intValue,
                activeSheetId = "s1",
                runtimeScript = "",
                threads = emptyList(),
                activeSessions = emptyList(),
                host = host,
                fetchFile = { _, path -> "<html><body>$path</body></html>".toByteArray(Charsets.UTF_8) },
                onRuntimeMessage = { _, _ -> },
                onExternalLink = {},
                onSelectSheet = {},
                onCurrentPageChanged = {},
                onLongPressPin = {},
                onTapPin = {},
                onOpenSession = {},
                contentSignature = activeSig.value,
                isHostOnline = true,
                previewRenderer = { spec, mod ->
                    Box(mod)
                    LaunchedEffect(spec.pageIndex, spec.version, spec.pageFile, spec.retryNonce) {
                        spec.onPainted()
                        if (spec.needsStill) {
                            spec.onStillCaptured(
                                Bitmap.createBitmap(
                                    spec.targetStillSize.widthPx,
                                    spec.targetStillSize.heightPx,
                                    Bitmap.Config.ARGB_8888,
                                ),
                            )
                        }
                    }
                },
            )
        }) {
            waitUntil("non-blank pages captured") { hasTag("canvas-still-0") && hasTag("canvas-still-2") }

            // Enter focus on page 0 and step next onto blank page 1 -> overlay stays mounted with blank placeholder.
            val (focusText, _) = findTextNode("Focus")
            assertTrue(clickableAncestor(focusText).config[SemanticsActions.OnClick].action!!.invoke())
            waitUntil("focus opened on page 0") { hasText("1/3") && hasTag("canvas-focused-web") }

            clickTag("canvas-focus-next")
            waitUntil("stepping onto blank page keeps focus overlay alive") {
                hasText("2/3") && hasTag("canvas-focused-blank") && hasText("Canvas")
            }

            // Close focus from blank page -> canvas resumes cleanly, select page 3, then shrink to 2-page v1.
            val (backText, _) = findTextNode("Canvas")
            assertTrue(clickableAncestor(backText).config[SemanticsActions.OnClick].action!!.invoke())
            waitUntil("focus closed") { !hasText("Canvas") }

            clickTag("canvas-frame-2")
            waitUntil("page 3 selected") { hasText("3/3") }

            activeDoc.value = docShrunk
            activeVersion.intValue = 1
            activeSig.value = "v1"
            waitUntil("selection clamped to 2/2 and v1 stills captured") {
                hasText("2/2") && hasTag("canvas-still-0") && hasTag("canvas-still-1")
            }
        }
    }
}
