package com.anzhiyu.yuyucode.android.ui.requests

import android.app.Application
import android.content.res.Configuration
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.theme.AppearanceMode
import com.anzhiyu.yuyucode.android.theme.ThemePreviewColors
import com.anzhiyu.yuyucode.android.ui.bots.BotDirectoryCard
import com.anzhiyu.yuyucode.android.ui.bots.ScopedBotItem
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_OPEN_MS
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.hosts.HostLoadOverviewCard
import com.anzhiyu.yuyucode.android.ui.instances.ServerReviewScaffold
import com.anzhiyu.yuyucode.android.ui.main.RouteHostGate
import com.anzhiyu.yuyucode.android.ui.main.SecondaryTopBar
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketTopBar
import com.anzhiyu.yuyucode.android.ui.overview.InboxList
import com.anzhiyu.yuyucode.android.ui.overview.InboxRow
import com.anzhiyu.yuyucode.android.ui.overview.OverviewProjectGroup
import com.anzhiyu.yuyucode.android.ui.overview.OverviewProjectHeader
import com.anzhiyu.yuyucode.android.ui.overview.OverviewWorkItem
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineClock
import com.anzhiyu.yuyucode.android.ui.routines.RoutinePageContent
import com.anzhiyu.yuyucode.android.ui.routines.RoutinePageState
import com.anzhiyu.yuyucode.android.ui.session.SessionTitleSubtitle
import com.anzhiyu.yuyucode.android.ui.session.SessionTopBar
import com.anzhiyu.yuyucode.android.ui.settings.AppearancePreviewCard
import com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.DecisionEntry
import com.anzhiyu.yuyucode.kit.model.DecisionOption
import com.anzhiyu.yuyucode.kit.model.HostLoad
import com.anzhiyu.yuyucode.kit.model.OverviewBucket
import com.anzhiyu.yuyucode.kit.model.OverviewKind
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LargeTextAndNarrowLayoutTest {

    internal class Scene(
        private val window: ViewGroup,
        private val widthPx: Int,
        private val heightPx: Int,
        private val frames: BroadcastFrameClock,
        private val onFlush: () -> Unit = {},
    ) {
        fun draw() {
            onFlush()
            val main = shadowOf(Looper.getMainLooper())
            main.idleFor(Duration.ofMillis(64))
            Snapshot.sendApplyNotifications()
            frames.sendFrame(SystemClock.uptimeMillis() * 1_000_000)
            main.idle()
            onFlush()
            main.idle()
            fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
            window.measure(exact(widthPx), exact(heightPx))
            window.layout(0, 0, widthPx, heightPx)
            // The decor can keep its size while a subcomposition or a scroll still needs placement.
            window.descendants.filterIsInstance<RootForTest>().single().measureAndLayoutForTest()
        }

        fun textNodes(): Map<SemanticsNode, TextLayoutResult> {
            val root = window.descendants.filterIsInstance<RootForTest>().single().semanticsOwner.unmergedRootSemanticsNode
            val result = linkedMapOf<SemanticsNode, TextLayoutResult>()
            fun collect(node: SemanticsNode) {
                val layouts = mutableListOf<TextLayoutResult>()
                node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(layouts)
                layouts.singleOrNull()?.let { result[node] = it }
                node.children.forEach(::collect)
            }
            collect(root)
            return result
        }

        fun allNodes(): List<SemanticsNode> {
            val root = window.descendants.filterIsInstance<RootForTest>().single().semanticsOwner.unmergedRootSemanticsNode
            val result = mutableListOf<SemanticsNode>()
            fun collect(node: SemanticsNode) {
                result += node
                node.children.forEach(::collect)
            }
            collect(root)
            return result
        }

        // Layout changes can enqueue more work, including a new frame after the first measure.
        fun settle(ready: () -> Boolean = { true }) {
            var previous: List<Pair<Int, Rect>>? = null
            repeat(32) { frame ->
                draw()
                val bounds = allNodes().map { it.id to it.boundsInRoot }
                if (frame >= 4 && bounds == previous && ready()) return
                previous = bounds
            }
            error("Dock did not settle: ${textNodes().values.map { it.layoutInput.text.text }}")
        }

        fun hasText(text: String) = textNodes().values.any { it.layoutInput.text.text == text }

        fun editor() = allNodes().single { it.config.getOrNull(SemanticsActions.SetText) != null }

        fun scroller() = allNodes().firstOrNull {
            val range = it.config.getOrNull(SemanticsProperties.VerticalScrollAxisRange)
            range != null && range.maxValue() > 0f && it.config.getOrNull(SemanticsActions.ScrollBy) != null
        }

        fun scrollToEnd() {
            val node = scroller() ?: return
            val range = node.config[SemanticsProperties.VerticalScrollAxisRange]
            if (range.value() < range.maxValue()) {
                assertTrue(node.config[SemanticsActions.ScrollBy].action!!.invoke(0f, 10_000f))
            }
            settle {
                range.value() >= range.maxValue() && !hasText(YuyuStrings.t("Scroll down"))
            }
        }

        fun findTextNode(expected: String): Pair<SemanticsNode, TextLayoutResult> =
            textNodes().entries.firstOrNull { it.value.layoutInput.text.text == expected }
                ?.let { it.key to it.value }
                ?: error("Text '$expected' not found among ${textNodes().values.map { it.layoutInput.text.text }}")

        fun clickableAncestor(node: SemanticsNode): SemanticsNode {
            var cur: SemanticsNode? = node
            while (cur != null) {
                if (cur.config.getOrNull(SemanticsActions.OnClick) != null) return cur
                cur = cur.parent
            }
            error("No clickable ancestor found for node ${node.boundsInRoot}")
        }

        fun assertButtonOnScreen(label: String): SemanticsNode {
            val (textNode, layout) = findTextNode(label)
            val buttonNode = clickableAncestor(textNode)
            val box = buttonNode.boundsInRoot
            val textBox = textNode.boundsInRoot
            val details = "'$label' button=$box size=${buttonNode.size} text=$textBox layoutSize=${layout.size} root=${widthPx}x${heightPx}"
            assertNull("$details should be enabled", buttonNode.config.getOrNull(SemanticsProperties.Disabled))
            assertTrue("$details button has zero area", box.width > 0f && box.height > 0f)
            assertTrue("$details button clipped vertically", box.height >= buttonNode.size.height - 1f)
            assertTrue("$details button clipped horizontally", box.width >= buttonNode.size.width - 1f)
            assertTrue("$details left out of bounds", box.left >= -1f)
            assertTrue("$details top out of bounds", box.top >= -1f)
            assertTrue("$details right out of bounds", box.right <= widthPx + 1f)
            assertTrue("$details bottom out of bounds", box.bottom <= heightPx + 1f)
            assertTrue("$details text clipped vertically", textBox.height >= layout.size.height - 1f)
            assertTrue(
                "$details last line clipped vertically",
                layout.getLineBottom(layout.lineCount - 1) <= textBox.height + 1f,
            )
            for (line in 0 until layout.lineCount) {
                assertFalse("$details line $line ellipsized", layout.isLineEllipsized(line))
            }
            return buttonNode
        }

        fun assertTextUnclipped(text: String): Pair<SemanticsNode, TextLayoutResult> {
            val (node, layout) = findTextNode(text)
            val box = node.boundsInRoot
            val details = "'$text' box=$box size=${node.size} layoutSize=${layout.size} root=${widthPx}x${heightPx}"
            assertTrue("$details has zero area", box.width > 0f && box.height > 0f)
            assertTrue("$details top out of bounds", box.top >= -1f)
            assertTrue("$details bottom out of bounds", box.bottom <= heightPx + 1f)
            assertTrue("$details clipped by ancestor", box.height >= node.size.height - 1f)
            assertTrue("$details clipped vertically", box.height >= layout.size.height - 1f)
            assertTrue(
                "$details last line clipped",
                layout.getLineBottom(layout.lineCount - 1) <= box.height + 1f,
            )
            return node to layout
        }

        fun assertWholeLine(label: String) {
            val (node, layout) = assertTextUnclipped(label)
            // A wrap-content Text can report the whole column as its paragraph width.
            // Check the visible characters and their actual edges inside the clipped node.
            val width = node.boundsInRoot.width
            assertEquals(label, 1, layout.lineCount)
            assertFalse(label, layout.isLineEllipsized(0))
            assertEquals(label, 0, layout.getLineStart(0))
            assertEquals(label, label.length, layout.getLineEnd(0, visibleEnd = true))
            assertTrue(label, width >= node.size.width - 1f && width >= layout.size.width - 1f)
            assertTrue(label, layout.getLineLeft(0) >= -1f && layout.getLineRight(0) <= width + 1f)
        }
    }

    internal fun withScene(
        widthDp: Int,
        heightDp: Int,
        fontScale: Float,
        locale: String = "en",
        windowFocused: Boolean = false,
        content: @Composable () -> Unit,
        verify: Scene.() -> Unit,
    ) {
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = locale
        RuntimeEnvironment.setFontScale(fontScale)
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val frames = BroadcastFrameClock()
        val context = Dispatchers.Main.immediate + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            activity.setContent(recomposer) {
                CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = fontScale)) {
                    content()
                }
            }
            if (windowFocused) controller.windowFocusChanged(true)
            val scene = Scene(activity.window.decorView as ViewGroup, widthDp, heightDp, frames)
            scene.settle()
            scene.verify()
        } finally {
            controller.close()
            recomposer.cancel()
            job.cancel()
            RuntimeEnvironment.setFontScale(1f)
            YuyuStrings.currentLocale = prevLocale
        }
    }

    @Test
    fun runNowDoesNotCoverRoutineDetailsAtLargeText() = withComputer { app, host ->
        val page = RoutinePageState(app, host, "daily", CoroutineScope(Dispatchers.Main.immediate))
        page.accept(Routine(
            id = "daily", name = "Daily project check", prompt = "Check the reports", agentId = "claude-code",
            trigger = RoutineTrigger(schedule = Schedule.Every(60, 0.0)), nextRunAt = 3_600_000.0,
        ))
        val clock = RoutineClock(0L, java.time.ZoneOffset.UTC, zh = false, use24 = true)
        for (width in listOf(320, 412)) {
            withScene(width, 568, 2f, content = {
                RoutinePageContent(page, host.state.value, clock, online = true, back = {}, navigate = {})
            }) {
                val button = assertButtonOnScreen("Run now")
                assertTrue(requireNotNull(scroller()).boundsInRoot.bottom <= button.boundsInRoot.top)
            }
        }
    }

    @Test
    fun lastInboxRequestStaysAboveTheBottomBarAtLargeText() {
        var opened = -1
        withScene(320, 640, 2f, content = {
            InboxList(wide = false) {
                items(8) { index ->
                    InboxRow(
                        title = "Ask $index", subtitle = "Permission", preview = "pnpm test", time = "1m",
                        selected = false, onClick = { opened = index }, mark = {},
                    )
                }
            }
        }) {
            assertNotNull(scroller())
            scrollToEnd()
            val last = assertButtonOnScreen("Ask 7")
            assertTrue("The last row needs room for the bottom bar", last.boundsInRoot.bottom <= 640f - 80f)
            assertTrue(last.config[SemanticsActions.OnClick].action!!.invoke())
            assertEquals(7, opened)
        }
    }

    @Test
    fun overviewKeepsProjectAndReviewCountsReadableAtLargeText() = withComputer { _, host ->
        val items = List(20) { index ->
            OverviewWorkItem(
                "item$index", host, host.state.value, "/work", OverviewKind.SESSION,
                if (index < 18) OverviewBucket.WAITING else OverviewBucket.RUNNING,
                "Task $index", "", 1.0,
            )
        }
        val group = OverviewProjectGroup("project", "Work", items)
        withScene(320, 820, 2f, content = {
            Box(Modifier.padding(horizontal = 14.dp)) {
                OverviewProjectHeader(group, folded = false, onToggle = {})
            }
        }) {
            val waiting = YuyuStrings.tf("%lld waiting (Overview)", 18L)
            val running = YuyuStrings.tf("%lld running (Overview)", 2L)
            for (label in listOf("Work", waiting, running)) assertWholeLine(label)
        }
    }

    @Test
    fun hostOverviewKeepsCpuAndMemoryPercentagesReadableAtLargeText() {
        val load = HostLoad(0.0, HostLoad.Cpu(25.0, 4.0), HostLoad.Memory(2.0, 4.0))
        withScene(320, 820, 2f, content = {
            HostLoadOverviewCard(load, onClick = {})
        }) {
            for (label in listOf("25%", "50%")) assertWholeLine(label)
        }
    }

    private fun withComputer(test: (AppModel, HostModel) -> Unit) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 4 }),
            FixtureChannel(), deviceCache = null, app = app, dispatcher = Dispatchers.Unconfined,
        )
        try {
            test(app, host)
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun selectedSystemAppearanceKeepsTheWholeLabelAtLargeText() {
        withScene(320, 640, 2f, locale = "zh-CN", content = {
            Row(Modifier.size(260.dp, 300.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AppearanceMode.entries.forEach { mode ->
                    AppearancePreviewCard(
                        mode, ThemePreviewColors.kettu(false), ThemePreviewColors.kettu(true),
                        selected = mode == AppearanceMode.System, onClick = {}, modifier = Modifier.weight(1f),
                    )
                }
            }
        }) {
            val (_, layout) = assertTextUnclipped(YuyuStrings.t("System"))
            assertFalse(layout.hasVisualOverflow)
            assertTrue(layout.lineCount <= 2)
        }
    }

    @Test
    fun personalBotNameFitsBesideItsControlsAtLargeText() {
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 2 }),
            FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val bot = BotView(id = "bot", name = "My assistant", handle = "helper")
            val item = ScopedBotItem(
                host, host.state.value.copy(supportsPersonalAgent = true), bot, emptyList(),
                isPersonalAgent = true,
            )
            withScene(320, 700, 2f, content = {
                Box(Modifier.size(288.dp, 600.dp)) {
                    BotDirectoryCard(item, true, {}, {}, {}, {}, {})
                }
            }) {
                val (name, layout) = assertTextUnclipped(bot.name)
                assertTrue(name.boundsInRoot.width >= layout.size.width - 1f)
                val last = layout.lineCount - 1
                assertFalse(layout.isLineEllipsized(last))
                assertEquals(bot.name.length, layout.getLineEnd(last, visibleEnd = true))
                assertTrue(layout.getLineRight(last) <= name.boundsInRoot.width + 1f)
                assertTrue(hasText("@helper"))
            }
        } finally {
            host.stop()
        }
    }

    private fun sampleDecisionRequest(): ThreadRequest.Decision = ThreadRequest.Decision(
        entry = DecisionEntry(
            id = "dec-1",
            title = "Choose Android bottom dock visual weight",
            options = listOf(
                DecisionOption(
                    id = "opt-a",
                    label = "Frosted Liquid Glass",
                    summary = "Matches iOS 26 navigation bar with subtle top rim sheen and live blur.",
                    then = "Apply across Home, Usage, Artifacts, and Routines.",
                    recommended = true,
                ),
                DecisionOption(
                    id = "opt-b",
                    label = "Solid High-Contrast Dock",
                    summary = "Opaque raised pill with stronger border separation for low-end displays.",
                ),
            ),
        ),
    )

    private fun samplePermissionRequests(): List<ThreadRequest.Permission> {
        val options = listOf(
            PendingPermission.Option(id = "allow_once", name = "Allow once", kind = PermissionKind.ALLOW_ONCE, preferred = true),
            PendingPermission.Option(id = "allow_always", name = "Always allow", kind = PermissionKind.ALLOW_ALWAYS),
            PendingPermission.Option(id = "reject_once", name = "Deny", kind = PermissionKind.REJECT_ONCE, note = true),
        )
        fun perm(id: String, cmd: String, reason: String) = ThreadRequest.Permission(
            tool = ToolEntry(
                id = id,
                title = cmd,
                toolKind = ToolEntry.Kind.EXECUTE,
                rawInput = cmd,
                description = reason,
            ),
            permission = PendingPermission(
                requestId = "req-$id",
                options = options,
                reason = reason,
            ),
        )
        return listOf(
            perm("t1", "pnpm vitest run src/main/relay", "Re-run the two reconnect tests in the relay directory."),
            perm("t2", "./gradlew :yuyu-kit:test --tests *Suite1", "Verify protocol test suite shard #1."),
        )
    }

    private fun settledPause(requests: List<ThreadRequest>): AnswerPause {
        var nowMs = 1_000L
        val pause = AnswerPause(now = { nowMs })
        val first = requests.first()
        pause.show(
            item = AnswerableItem(
                id = first.answerKey,
                mayFollowAnswer = first !is ThreadRequest.BotWorkRequest && first !is ThreadRequest.Decision,
            ),
            waiting = requests.map { it.answerKey },
        )
        nowMs += ANSWER_PAUSE_OPEN_MS + 100L
        return pause
    }

    @Test
    fun decisionDockButtonsStayOnScreenStackedAndClickableAtLargestTextSize() {
        val request = sampleDecisionRequest()
        val pause = settledPause(listOf(request))
        val answers = mutableListOf<Pair<String, Map<String, Any?>>>()

        withScene(
            widthDp = 411,
            heightDp = 891,
            fontScale = 2.0f,
            locale = "en",
            content = {
                Box(modifier = Modifier.fillMaxSize()) {
                    RequestDock(
                        requests = listOf(request),
                        pause = pause,
                        activeIndex = 0,
                        onSelectIndex = {},
                        replyInstead = false,
                        onToggleReplyInstead = {},
                        onAnswer = { _, decision, payload -> answers += decision to payload },
                        onOpenDecisionCompare = {},
                        modifier = Modifier.align(Alignment.BottomCenter),
                    )
                }
            },
        ) {
            scrollToEnd()
            val pickButton = assertButtonOnScreen(YuyuStrings.tf("Pick %@ and go", "A"))
            val noneButton = assertButtonOnScreen(YuyuStrings.t("None of these"))
            val reviseButton = assertButtonOnScreen(YuyuStrings.t("Ask for another version"))

            assertTrue(
                "Secondary buttons should stack vertically at 2.0x text size: none=${noneButton.boundsInRoot} revise=${reviseButton.boundsInRoot}",
                reviseButton.boundsInRoot.bottom <= noneButton.boundsInRoot.top + 1f,
            )
            assertTrue(
                "Stacked buttons should each span the card width",
                noneButton.boundsInRoot.width >= 320f && reviseButton.boundsInRoot.width >= 320f,
            )

            assertTrue(pickButton.config[SemanticsActions.OnClick].action!!.invoke())
            assertTrue(noneButton.config[SemanticsActions.OnClick].action!!.invoke())
            assertEquals(listOf("pick" to mapOf<String, Any?>("optionId" to "opt-a"), "none" to emptyMap()), answers)
        }
    }

    @Test
    @Config(sdk = [35], qualifiers = "w320dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
    fun decisionDockButtonsStayOnScreenAndClickableOnNarrowPhone() {
        val request = sampleDecisionRequest()
        val pause = settledPause(listOf(request))
        val answers = mutableListOf<Pair<String, Map<String, Any?>>>()

        withScene(
            widthDp = 320,
            heightDp = 640,
            fontScale = 1.0f,
            locale = "en",
            content = {
                Box(modifier = Modifier.fillMaxSize()) {
                    RequestDock(
                        requests = listOf(request),
                        pause = pause,
                        activeIndex = 0,
                        onSelectIndex = {},
                        replyInstead = false,
                        onToggleReplyInstead = {},
                        onAnswer = { _, decision, payload -> answers += decision to payload },
                        onOpenDecisionCompare = {},
                        modifier = Modifier.align(Alignment.BottomCenter),
                    )
                }
            },
        ) {
            scrollToEnd()
            assertButtonOnScreen(YuyuStrings.tf("Pick %@ and go", "A"))
            val noneButton = assertButtonOnScreen(YuyuStrings.t("None of these"))
            val reviseButton = assertButtonOnScreen(YuyuStrings.t("Ask for another version"))
            assertTrue(
                "Long secondary buttons should stack at 320dp: none=${noneButton.boundsInRoot} revise=${reviseButton.boundsInRoot}",
                reviseButton.boundsInRoot.bottom <= noneButton.boundsInRoot.top + 1f,
            )

            assertTrue(noneButton.config[SemanticsActions.OnClick].action!!.invoke())
            assertEquals(listOf("none" to emptyMap<String, Any?>()), answers)
        }
    }

    private fun withDock(
        requests: List<ThreadRequest>,
        fontScale: Float = 2f,
        errorText: String? = null,
        onAnswer: (String, Map<String, Any?>) -> Unit = { _, _ -> error("Unexpected answer") },
        verify: Scene.(setKeyboardHeight: (Int) -> Unit) -> Unit,
    ) {
        val pause = settledPause(requests)
        val keyboard = mutableIntStateOf(0)
        withScene(
            widthDp = 411,
            heightDp = 891,
            fontScale = fontScale,
            content = {
                Box(modifier = Modifier.fillMaxSize()) {
                    RequestDock(
                        requests = requests,
                        pause = pause,
                        activeIndex = 0,
                        onSelectIndex = {},
                        replyInstead = false,
                        onToggleReplyInstead = {},
                        onAnswer = { _, decision, payload -> onAnswer(decision, payload) },
                        failure = { errorText },
                        keyboardInsets = WindowInsets(bottom = keyboard.intValue),
                        modifier = Modifier.align(Alignment.BottomCenter),
                    )
                }
            },
        ) {
            verify(this) { keyboard.intValue = it }
        }
    }

    @Test
    fun pinnedDecisionActionsDoNotDoubleAsScrollButtons() {
        val sample = sampleDecisionRequest().entry
        val request = ThreadRequest.Decision(
            sample.copy(options = (1..8).map { n ->
                DecisionOption(id = "v$n", label = "Version $n", summary = "Consider the changes in version $n.")
            }),
        )
        val answers = mutableListOf<String>()
        withDock(listOf(request), onAnswer = { action, _ -> answers += action }) {
            val hint = YuyuStrings.t("Scroll down")
            val pick = YuyuStrings.tf("Pick %@ and go", "A")
            assertButtonOnScreen(hint)
            assertTrue(assertButtonOnScreen(pick).config[SemanticsActions.OnClick].action!!.invoke())
            settle()
            // yuyu: Only a collapsed preview requires opening before answering.
            assertEquals(listOf("pick"), answers)
            val range = requireNotNull(scroller()).config[SemanticsProperties.VerticalScrollAxisRange]
            val before = range.value()
            assertTrue(assertButtonOnScreen(hint).config[SemanticsActions.OnClick].action!!.invoke())
            settle { range.value() > before }
            scrollToEnd()
            assertFalse(hasText(hint))
            assertEquals(listOf("pick"), answers)
        }
    }

    @Test
    fun longEditsScrollWithTheirActionsOnTabletLandscapeAndUnfoldedScreens() {
        val request = ThreadRequest.Permission(
            tool = ToolEntry(
                id = "edits", title = "Edit files", toolKind = ToolEntry.Kind.EDIT,
                content = (1..3).map { file ->
                    ToolContent.Diff(path = "file$file.txt", newText = (1..9).joinToString("\n"))
                },
            ),
            permission = samplePermissionRequests().first().permission.copy(reason = null),
        )
        for ((width, height) in listOf(800 to 1280, 892 to 412, 720 to 675)) {
            val pause = settledPause(listOf(request))
            withScene(width, height, 1.5f, content = {
                val config = Configuration(LocalConfiguration.current).apply {
                    screenWidthDp = width
                    screenHeightDp = height
                    smallestScreenWidthDp = minOf(width, height)
                }
                CompositionLocalProvider(LocalConfiguration provides config) {
                    RequestDock(
                        listOf(request), pause, activeIndex = 0, onSelectIndex = {},
                        replyInstead = false, onToggleReplyInstead = {}, onAnswer = { _, _, _ -> },
                    )
                }
            }) {
                val action = YuyuStrings.t("Reject with note…")
                assertFalse(hasText(YuyuStrings.t("Scroll down")))
                assertTrue(findTextNode(action).first.boundsInRoot.height == 0f)
                scrollToEnd()
                assertButtonOnScreen(action)
            }
        }
    }

    @Test
    fun reviewingPermissionFilesResetsForChangedContentEvenAtTheSameHeight() {
        val permission = samplePermissionRequests().first().permission.copy(reason = null)
        fun files(version: String) = ThreadRequest.Permission(
            tool = ToolEntry(
                id = "edits",
                title = "Edit files",
                toolKind = ToolEntry.Kind.EDIT,
                content = (1..3).map { index ->
                    ToolContent.Diff(path = "file$index.txt", newText = "one\ntwo\nthree\nfour\n$version")
                },
            ),
            permission = permission,
        )
        val request = mutableStateOf(files("five"))
        val pause = settledPause(listOf(request.value))
        val hint = YuyuStrings.t("Scroll down")
        withScene(
            widthDp = 411, heightDp = 891, fontScale = 2f,
            content = {
                RequestDock(
                    requests = listOf(request.value),
                    pause = pause,
                    activeIndex = 0,
                    onSelectIndex = {},
                    replyInstead = false,
                    onToggleReplyInstead = {},
                    onAnswer = { _, _, _ -> error("Scrolling must not answer") },
                )
            },
        ) {
            assertButtonOnScreen(hint)
            assertButtonOnScreen(YuyuStrings.t("Allow once"))
            assertTrue(assertButtonOnScreen(hint).config[SemanticsActions.OnClick].action!!.invoke())
            settle()
            scrollToEnd()
            assertFalse(hasText(hint))
            request.value = files("last")
            settle { hasText(hint) }
            assertButtonOnScreen(hint)
            assertEquals(0f, requireNotNull(scroller()).config[SemanticsProperties.VerticalScrollAxisRange].value(), 0f)
        }
    }

    @Test
    fun longHostFailuresLeaveRoomToRetry() {
        val answers = mutableListOf<String>()
        val message = "Computer offline. ".repeat(120)
        withDock(
            samplePermissionRequests().take(1), fontScale = 1.5f, errorText = message,
            onAnswer = { action, _ -> answers += action },
        ) {
            assertTrue(hasText(message))
            assertButtonOnScreen(YuyuStrings.t("Allow once"))
            assertTrue(assertButtonOnScreen(YuyuStrings.t("Deny")).config[SemanticsActions.OnClick].action!!.invoke())
            settle()
            assertEquals(listOf("reject_once"), answers)
        }
    }

    @Test
    fun permissionButtonsStayOnScreenAndDenyAnswersOnce() {
        val answers = mutableListOf<Pair<String, Map<String, Any?>>>()
        withDock(samplePermissionRequests(), onAnswer = { action, data -> answers += action to data }) {
            assertButtonOnScreen(YuyuStrings.t("Allow once"))
            assertButtonOnScreen(YuyuStrings.t("Always allow"))
            assertButtonOnScreen(YuyuStrings.t("Reject with note…"))
            val denyButton = assertButtonOnScreen(YuyuStrings.t("Deny"))
            assertTrue(denyButton.config[SemanticsActions.OnClick].action!!.invoke())
            settle()
            assertEquals(listOf("reject_once" to mapOf<String, Any?>("optionId" to "reject_once")), answers)
        }
    }

    private fun Scene.verifyEditorAcrossKeyboard(setKeyboardHeight: (Int) -> Unit) {
        val field = editor()
        assertTrue(field.config[SemanticsActions.OnClick].action!!.invoke())
        fun focused() = editor().config.getOrNull(SemanticsProperties.Focused) == true
        settle { focused() }

        fun keyboard(height: Int, text: String) {
            setKeyboardHeight(height)
            settle()
            assertEquals("The same editor must keep the input connection", field.id, editor().id)
            assertTrue("Focus lost at keyboard height $height", focused())
            assertEquals(text, editor().config[SemanticsProperties.EditableText].text)
        }

        keyboard(300, "")
        assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("Draft")))
        settle { editor().config[SemanticsProperties.EditableText].text == "Draft" }
        keyboard(0, "Draft")
        keyboard(300, "Draft")
        assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("Draft continued")))
        settle { editor().config[SemanticsProperties.EditableText].text == "Draft continued" }
        keyboard(0, "Draft continued")
    }

    @Test
    fun rejectingWithANoteKeepsTheEditorAcrossKeyboardChanges() {
        withDock(samplePermissionRequests()) { keyboard ->
            val reject = assertButtonOnScreen(YuyuStrings.t("Reject with note…"))
            assertTrue(reject.config[SemanticsActions.OnClick].action!!.invoke())
            settle { hasText(YuyuStrings.t("Back")) }
            assertButtonOnScreen(YuyuStrings.t("Back"))
            verifyEditorAcrossKeyboard(keyboard)
            assertButtonOnScreen(YuyuStrings.t("Send feedback"))
        }
    }

    @Test
    fun lastPlanFeedbackReturnsAfterRefusalAndCanBeSentFromTheDrawer() {
        val permission = samplePermissionRequests().first()
        val plan = PendingPermission.Plan(markdown = "Review the tests")
        verifyNoteRetry(
            ThreadRequest.PlanApproval(permission.tool, permission.permission.copy(plan = plan), plan),
            fromSession = true,
            failure = HostRpcException("invalid_params", "Try again"),
        )
    }

    @Test
    fun lastDrawerRejectionSurvivesADisconnectAndClearsOnlyAfterRetry() {
        verifyNoteRetry(
            samplePermissionRequests().first(),
            fromSession = false,
            failure = java.io.IOException("offline"),
        )
    }

    private fun verifyNoteRetry(request: ThreadRequest, fromSession: Boolean, failure: Throwable) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val reply = CompletableDeferred<Unit>()
        val channel = FixtureChannel().handle("permissions.respond") {
            reply.await()
            JsonNull
        }
        val host = HostModel(
            KnownHost(name = "Studio", publicKey = ByteArray(32) { 3 }),
            channel, deviceCache = null, app = app, dispatcher = Dispatchers.Unconfined,
        )
        val sessionId = "chat"
        val note = RequestNote(app.agentInbox, host.id, sessionId, request.answerKey)
        val session = mutableStateOf(fromSession)
        val pause = settledPause(listOf(request))
        try {
            withScene(411, 891, 1f, content = {
                val answers = host.answers.state.collectAsState().value[sessionId]
                // Sending the last answer removes the entire card, including its editor.
                if (answers?.hides(request) != true) {
                    if (session.value) {
                        RequestDock(
                            requests = listOf(request), pause = pause, activeIndex = 0,
                            onSelectIndex = {}, replyInstead = false, onToggleReplyInstead = {},
                            host = host, sessionId = sessionId,
                            onAnswer = { req, decision, payload ->
                                host.sessionModel(sessionId).answerRequest(req, decision, payload)
                            },
                        )
                    } else {
                        RequestInteractiveContent(
                            request = request, compact = false, host = host, sessionId = sessionId,
                            onOpenSession = null,
                            onAnswer = { decision, payload ->
                                host.answers.answerWithFallback(
                                    trackingSessionId = sessionId, targetSessionId = sessionId,
                                    request = request, decision = decision, payload = payload,
                                )
                            },
                        )
                    }
                }
            }) {
                fun click(label: String) {
                    assertTrue(assertButtonOnScreen(label).config[SemanticsActions.OnClick].action!!.invoke())
                }
                click(if (request is ThreadRequest.PlanApproval) "Keep planning…" else "Reject with note…")
                settle { hasText("Send feedback") }
                val text = "  Check again  "
                assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString(text)))
                settle { editor().config[SemanticsProperties.EditableText].text == text }
                click("Send feedback")
                settle { host.answers.of(sessionId).hides(request) && !hasText("Send feedback") }
                val sent = channel.recorded.single { it.method == "permissions.respond" }
                assertEquals(text.trim(), sent.params["note"]!!.jsonPrimitive.content)

                reply.completeExceptionally(failure)
                settle { host.answers.of(sessionId).failure(request) != null }
                assertEquals(text, editor().config[SemanticsProperties.EditableText].text)
                session.value = false
                settle()
                assertEquals(text, editor().config[SemanticsProperties.EditableText].text)
                val retry = CompletableDeferred<Unit>()
                channel.handle("permissions.respond") {
                    retry.await()
                    JsonNull
                }
                click("Send feedback")
                settle { host.answers.of(sessionId).hides(request) && !hasText("Send feedback") }
                assertEquals(text, note.text)
                retry.complete(Unit)
                settle()
                assertEquals("", note.text)
                assertFalse(note.noteMode)
            }
        } finally {
            host.stop()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun decisionNoteKeepsTheEditorAcrossKeyboardChanges() {
        withDock(listOf(sampleDecisionRequest()), fontScale = 1f) { keyboard ->
            verifyEditorAcrossKeyboard(keyboard)
        }
    }

    @Test
    fun decisionRevisionPromptAndTextSurviveKeyboardChanges() {
        withDock(listOf(sampleDecisionRequest())) { keyboard ->
            scrollToEnd()
            val revise = assertButtonOnScreen(YuyuStrings.t("Ask for another version"))
            assertTrue(revise.config[SemanticsActions.OnClick].action!!.invoke())
            val prompt = YuyuStrings.t("Describe what to change for another version…")
            settle { hasText(prompt) }
            keyboard(300)
            settle()
            assertTrue(hasText(prompt))
            assertTrue(editor().config[SemanticsProperties.Focused])
            keyboard(0)
            settle()
            assertTrue(hasText(prompt))
            verifyEditorAcrossKeyboard(keyboard)
        }
    }

    @Test
    fun topBarSubtitlesGrowToFitAndUnreadBadgeDoesNotCoverBackArrowAtLargestTextSize() {
        withScene(
            widthDp = 411,
            heightDp = 891,
            fontScale = 2.0f,
            locale = "en",
            content = {
                Column(modifier = Modifier.fillMaxWidth()) {
                    SessionTopBar(
                        title = "Refactor Android protocol layer",
                        subtitle = SessionTitleSubtitle.GitContext(
                            branch = "feat/native-kotlin",
                            pr = null,
                            openOn = 0,
                        ),
                        isSubSession = false,
                        otherWaitingCount = 16,
                        onBack = {},
                        onTitleClick = {},
                        onPanelsClick = {},
                    )
                    SecondaryTopBar(
                        title = YuyuStrings.t("Changes"),
                        subtitle = "YuyuApp",
                        onBack = {},
                    )
                    SettingsTopBar(
                        title = YuyuStrings.t("Bots"),
                        subtitle = "4 Bots · 2 active",
                        onBack = {},
                    )
                }
            },
        ) {
            assertTextUnclipped("feat/native-kotlin")
            assertTextUnclipped("YuyuApp")
            assertTextUnclipped("4 Bots · 2 active")

            val (badgeNode, _) = findTextNode("16")
            val backLabel = YuyuStrings.tf("Back, %lld waiting elsewhere", 16)
            val backNode = allNodes().firstOrNull {
                it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(backLabel) == true
            }
            assertNotNull("Back button with waiting count should exist", backNode)
            assertTrue(
                "Unread count badge should sit beside the 42dp back circle instead of overlapping the back arrow: " +
                    "back=${backNode!!.boundsInRoot} badge=${badgeNode.boundsInRoot}",
                badgeNode.boundsInRoot.left >= backNode.boundsInRoot.left + 42f,
            )
        }
    }

    @Test
    @Config(sdk = [35], qualifiers = "w320dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
    fun reviewPageKeepsTheWholeInvitationExpiryAtLargeTextSizes() {
        val expiry = "This invitation expires in 59 minutes"
        withScene(
            widthDp = 320, heightDp = 640, fontScale = 2f, locale = "en",
            content = {
                ServerReviewScaffold(
                    title = "Review", subtitle = expiry, onBack = {}, primaryLabel = "Join", onPrimary = {},
                ) { _, _ -> }
            },
        ) {
            val (_, layout) = assertTextUnclipped(expiry)
            assertFalse(layout.hasVisualOverflow)
            assertTrue(layout.lineCount > 1)
            assertButtonOnScreen("Join")
        }
    }

    @Test
    @Config(sdk = [35], qualifiers = "w320dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
    fun marketTopBarTitleStaysVisibleOnNarrowPhone() {
        withScene(
            widthDp = 320,
            heightDp = 640,
            fontScale = 1.0f,
            locale = "en",
            content = {
                MarketTopBar(
                    title = YuyuStrings.t("Marketplace"),
                    onBack = {},
                    alignTitleStart = true,
                    hostSwitcher = { Box(Modifier.size(width = 145.dp, height = 32.dp)) },
                    trailing = {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Box(Modifier.size(38.dp))
                            Box(Modifier.size(38.dp))
                        }
                    },
                )
            },
        ) {
            val expectedTitle = YuyuStrings.t("Marketplace")
            val (_, layout) = assertTextUnclipped(expectedTitle)
            assertFalse("Marketplace title should not be ellipsized at 320dp", layout.isLineEllipsized(0))
            assertEquals(expectedTitle.length, layout.getLineEnd(0, visibleEnd = true))
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun routeHostGateSwitchesFromMissingFallbackOnceHostLoads() {
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        val app = RuntimeEnvironment.getApplication()
        val host = KnownHost(name = "Studio", publicKey = ByteArray(32) { 7 })
        val model = AppModel(app)
        model.knownHostStore.save(host)
        assertNull(model.hostById(host.id))

        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val frames = BroadcastFrameClock()
        val context = dispatcher + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            activity.setContent(recomposer) {
                RouteHostGate(app = model, hostId = host.id, onBack = {}) { resolved ->
                    Text("session-ready:${resolved.id}")
                }
            }
            val scene = Scene(activity.window.decorView as ViewGroup, 411, 891, frames) {
                dispatcher.scheduler.runCurrent()
            }
            val main = shadowOf(Looper.getMainLooper())
            main.idle()
            fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
            val window = activity.window.decorView as ViewGroup
            window.measure(exact(411), exact(891))
            window.layout(0, 0, 411, 891)

            val initialTexts = scene.textNodes().values.map { it.layoutInput.text.text }
            assertTrue(
                "Expected MissingHostFallback before hosts load, got $initialTexts",
                YuyuStrings.t("Computer is no longer paired") in initialTexts,
            )

            dispatcher.scheduler.runCurrent()
            assertNotNull(model.hostById(host.id))
            scene.draw()

            val loadedTexts = scene.textNodes().values.map { it.layoutInput.text.text }
            assertTrue(
                "Expected RouteHostGate to render session once host loads, got $loadedTexts",
                "session-ready:${host.id}" in loadedTexts,
            )
            assertFalse(YuyuStrings.t("Computer is no longer paired") in loadedTexts)
        } finally {
            model.state.value.hosts.forEach { it.stop() }
            controller.close()
            recomposer.cancel()
            job.cancel()
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
            YuyuStrings.currentLocale = prevLocale
        }
    }
}
