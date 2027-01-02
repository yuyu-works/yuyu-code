package com.anzhiyu.yuyucode.android.ui.bots

import android.app.Application
import android.content.res.Resources
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.main.BotChatRouteContent
import com.anzhiyu.yuyucode.android.ui.main.BotChatSelectionStore
import com.anzhiyu.yuyucode.android.ui.main.HandlePendingExternalNav
import com.anzhiyu.yuyucode.android.ui.main.LocalBotChatSelectionEpoch
import com.anzhiyu.yuyucode.android.ui.main.LocalBotChatSelectionStore
import com.anzhiyu.yuyucode.android.ui.main.shouldResetBotChatSelection
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SessionView
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowDialog
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
@Config(
    sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE,
    shadows = [BotChatSelectionRestoreTest.SheetResources::class],
)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BotChatSelectionRestoreTest {
    @Implements(Resources::class)
    class SheetResources {
        @RealObject lateinit var resources: Resources

        @Implementation
        protected fun getString(id: Int): String = when (id) {
            androidx.compose.ui.R.string.close_sheet -> "Close sheet"
            androidx.compose.ui.R.string.default_popup_window_title -> "Popup"
            androidx.compose.material3.R.string.m3c_dialog -> "Dialog"
            androidx.compose.material3.R.string.m3c_bottom_sheet_pane_title -> "Bottom sheet"
            androidx.compose.material3.R.string.m3c_bottom_sheet_collapse_description -> "Collapse"
            androidx.compose.material3.R.string.m3c_bottom_sheet_dismiss_description -> "Dismiss"
            androidx.compose.material3.R.string.m3c_bottom_sheet_expand_description -> "Expand"
            else -> resources.getText(id).toString()
        }
    }

    @Test
    fun switchingChatSurvivesRecreationAndFollowsExternalChatIdChanges() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            val bot = BotView(
                id = "bot-ops",
                name = "Ops",
                handle = "ops",
                agentId = "claude-code",
                defaultChatId = "main",
                chats = listOf(
                    BotChat(id = "main", kind = BotChatKind.MAIN, title = "Morning triage", updatedAt = 300.0),
                    BotChat(id = "chat-2", kind = BotChatKind.USER, title = "Release checklist", updatedAt = 200.0),
                    BotChat(id = "chat-3", kind = BotChatKind.USER, title = "Incident follow-up", updatedAt = 100.0),
                ),
            )
            channel.respond("bots.list", YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))))
            host.scheduleRefresh()

            val visible = mutableStateOf(true)
            val externalChatId = mutableStateOf("main")

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val holder = rememberSaveableStateHolder()
                if (visible.value) {
                    holder.SaveableStateProvider("bot-chat") {
                        BotChatScreen(
                            app = app,
                            host = host,
                            botId = bot.id,
                            chatId = externalChatId.value,
                            onBack = {},
                            onNavigate = {},
                        )
                    }
                }
            }) {
                settle { hasText("Morning triage") }

                val switcherTrigger = clickableAncestor(findTextNode("Morning triage").first)
                assertTrue(switcherTrigger.config[SemanticsActions.OnClick].action!!.invoke())

                fun openSheet(): LargeTextAndNarrowLayoutTest.Scene? {
                    val window = ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window?.decorView as? ViewGroup
                        ?: return null
                    if (window.descendants.count { it is RootForTest } != 1) return null
                    return LargeTextAndNarrowLayoutTest.Scene(window, 411, 891, BroadcastFrameClock())
                }
                settle {
                    val sheet = openSheet() ?: return@settle false
                    sheet.draw()
                    sheet.allNodes().any { node ->
                        node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Release checklist" } == true
                    }
                }

                val sheet = requireNotNull(openSheet())
                val secondChat = sheet.allNodes().single { node ->
                    node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Release checklist" } == true
                }
                assertTrue(sheet.clickableAncestor(secondChat).config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("Release checklist") }

                visible.value = false
                settle()
                visible.value = true
                settle()
                assertTrue(hasText("Release checklist"))
                assertFalse(hasText("Morning triage"))

                externalChatId.value = "chat-3"
                settle { hasText("Incident follow-up") }
                assertTrue(hasText("Incident follow-up"))
                assertFalse(hasText("Release checklist"))
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    /**
     * Runs a Compose scene on [Dispatchers.Main] (not `.immediate`) so `snapshotFlow { listState.layoutInfo }`
     * dispatches follow-bottom scrolls onto the main looper instead of re-entering `measureAndLayout`.
     */
    private fun withMainLooperScene(
        widthDp: Int,
        heightDp: Int,
        content: @Composable () -> Unit,
        verify: LargeTextAndNarrowLayoutTest.Scene.(window: ViewGroup) -> Unit,
    ) {
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        RuntimeEnvironment.setFontScale(1f)
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val frames = BroadcastFrameClock()
        val context = Dispatchers.Main + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            val activity = controller.get()
            activity.setContent(recomposer) {
                CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 1f)) {
                    content()
                }
            }
            val window = activity.window.decorView as ViewGroup
            val scene = LargeTextAndNarrowLayoutTest.Scene(window, widthDp, heightDp, frames)
            scene.settle()
            scene.verify(window)
        } finally {
            controller.close()
            recomposer.cancel()
            job.cancel()
            shadowOf(Looper.getMainLooper()).idle()
            RuntimeEnvironment.setFontScale(1f)
            YuyuStrings.currentLocale = prevLocale
        }
    }

    private fun dragVertical(
        window: ViewGroup,
        scene: LargeTextAndNarrowLayoutTest.Scene,
        x: Float,
        startY: Float,
        endY: Float,
    ) {
        val root = window.descendants.filterIsInstance<RootForTest>().single() as View
        val downTime = SystemClock.uptimeMillis()
        fun send(action: Int, y: Float) {
            val now = SystemClock.uptimeMillis()
            val pointer = MotionEvent.PointerProperties().apply {
                toolType = MotionEvent.TOOL_TYPE_FINGER
                id = 0
            }
            val coords = MotionEvent.PointerCoords().apply {
                this.x = x
                this.y = y
                pressure = 1f
                size = 1f
            }
            val event = MotionEvent.obtain(
                downTime, now, action, 1, arrayOf(pointer), arrayOf(coords),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                root.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
        }
        send(MotionEvent.ACTION_DOWN, startY)
        val steps = 8
        for (step in 1..steps) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16))
            send(MotionEvent.ACTION_MOVE, startY + (endY - startY) * (step.toFloat() / steps))
            scene.draw()
        }
        // Hold briefly before lifting so velocity settles to zero without flinging to index 0.
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(120))
        send(MotionEvent.ACTION_MOVE, endY)
        scene.draw()
        send(MotionEvent.ACTION_UP, endY)
        scene.settle()
    }

    @Test
    fun openExternalSessionResetsBotChatFromOtherChatPreservesMainAndKeepsNonBotUnchanged() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val uncaught = CopyOnWriteArrayList<String>()
        val app = AppModel(RuntimeEnvironment.getApplication())
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            uncaught += "${thread.name}: ${throwable.stackTraceToString()}"
        }
        try {
            app.loadDemoHostIfEmpty(bench = true)
            app.finishWelcome()
            app.setSection(AppSection.Sessions)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            val bot = BotView(
                id = "bot-ops",
                name = "Ops",
                handle = "ops",
                agentId = "claude-code",
                mainSessionId = "s-main",
                defaultChatId = "main",
                chats = listOf(
                    BotChat(
                        id = "main",
                        kind = BotChatKind.MAIN,
                        sessionId = "s-main",
                        title = "Morning triage",
                        updatedAt = 300.0,
                    ),
                    BotChat(
                        id = "chat-2",
                        kind = BotChatKind.USER,
                        sessionId = "s-chat-2",
                        title = "Release checklist",
                        updatedAt = 200.0,
                    ),
                ),
            )
            val summaries = listOf(
                SessionSummary(
                    id = "s-main",
                    agentId = "claude-code",
                    projectPath = "/work/demo",
                    title = "Morning triage",
                    status = SessionStatus.READY,
                    origin = SessionOrigin.BOT_MAIN,
                    bot = BotSessionRef(botId = bot.id, role = BotSessionRef.Role.MAIN, homeHostId = host.id),
                ),
                SessionSummary(
                    id = "s-chat-2",
                    agentId = "claude-code",
                    projectPath = "/work/demo",
                    title = "Release checklist",
                    status = SessionStatus.READY,
                    origin = SessionOrigin.BOT_MAIN,
                    bot = BotSessionRef(botId = bot.id, role = BotSessionRef.Role.MAIN, homeHostId = host.id),
                ),
                SessionSummary(
                    id = "s-plain",
                    agentId = "claude-code",
                    projectPath = "/work/demo",
                    title = "Plain session",
                    status = SessionStatus.READY,
                    origin = SessionOrigin.USER,
                ),
            )
            fun userEntryJson(id: String, text: String) = buildJsonObject {
                put("id", id)
                put("kind", "user")
                put(
                    "content",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("kind", "text")
                                put("text", text)
                            },
                        )
                    },
                )
                put("at", 1_000.0)
            }
            fun snapshotFor(sid: String) = buildJsonObject {
                val isMain = sid == "s-main"
                val view = SessionView(
                    id = sid,
                    agentId = "claude-code",
                    projectPath = "/work/demo",
                    status = SessionStatus.READY,
                    title = if (isMain) "Morning triage" else "Release checklist",
                    origin = SessionOrigin.BOT_MAIN,
                    bot = BotSessionRef(botId = bot.id, role = BotSessionRef.Role.MAIN, homeHostId = host.id),
                )
                val entries = buildJsonArray {
                    if (isMain) {
                        for (i in 1..30) {
                            add(userEntryJson("u-main-$i", "Main entry ${i.toString().padStart(2, '0')}"))
                        }
                    } else {
                        add(userEntryJson("u-chat2-1", "Second chat entry"))
                    }
                }
                put("session", YuyuJson.encodeToJsonElement(view))
                put("entries", entries)
                put("seq", 1)
            }
            channel.respond("bots.list", YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))))
            channel.respond("sessions.list", YuyuJson.encodeToJsonElement(summaries))
            channel.handle("sessions.open") { params -> snapshotFor(params.str("sessionId") ?: "s-main") }
            channel.respondOk("sessions.watch")
            channel.respondOk("sessions.unwatch")
            channel.respond("sessions.context", JsonNull)
            channel.respond("workflows.suggestions", buildJsonArray {})
            channel.respond("browser.tabs", buildJsonArray {})
            host.scheduleRefresh()

            val initialStack = listOf(
                AppRoute.BotPage(host.id, bot.id),
                AppRoute.BotChat(host.id, bot.id, "main"),
            )
            val backStacks = mutableStateMapOf<AppSection, List<AppRoute>>().apply {
                AppSection.entries.forEach { put(it, emptyList()) }
                put(AppSection.Sessions, initialStack)
            }
            app.updateActiveNavigationSnapshot(backStacks.toMap())
            val selectionEpoch = mutableIntStateOf(0)

            withMainLooperScene(411, 891, content = {
                HandlePendingExternalNav(
                    app = app,
                    backStacks = backStacks,
                    onResetBotChatSelection = { selectionEpoch.intValue += 1 },
                )
                val activeRoute = backStacks[AppSection.Sessions].orEmpty().lastOrNull() as AppRoute.BotChat
                CompositionLocalProvider(LocalBotChatSelectionEpoch provides selectionEpoch.intValue) {
                    BotChatRouteContent(
                        app = app,
                        host = host,
                        route = activeRoute,
                        onBack = {},
                        onNavigate = {},
                    )
                }
            }) { window ->
                settle {
                    host.state.value.bots.any { it.id == bot.id } &&
                        host.state.value.sessions.any { it.id == "s-main" } &&
                        hasText("Morning triage") &&
                        hasText("Main entry 30")
                }

                // 1. Switch in-place to chat B ("Release checklist"), then tap main chat notification.
                val switcherTrigger = clickableAncestor(findTextNode("Morning triage").first)
                assertTrue(switcherTrigger.config[SemanticsActions.OnClick].action!!.invoke())

                fun openSheet(): LargeTextAndNarrowLayoutTest.Scene? {
                    val window = ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window?.decorView as? ViewGroup
                        ?: return null
                    if (window.descendants.count { it is RootForTest } != 1) return null
                    return LargeTextAndNarrowLayoutTest.Scene(window, 411, 891, BroadcastFrameClock())
                }
                settle {
                    val sheet = openSheet() ?: return@settle false
                    sheet.draw()
                    sheet.allNodes().any { node ->
                        node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Release checklist" } == true
                    }
                }

                val sheet = requireNotNull(openSheet())
                val secondChat = sheet.allNodes().single { node ->
                    node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Release checklist" } == true
                }
                assertTrue(sheet.clickableAncestor(secondChat).config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("Release checklist") && !hasText("Morning triage") }
                assertEquals(initialStack, backStacks[AppSection.Sessions])

                app.openExternalSession(host.id, "s-main")
                val emittedFromOtherChat = app.pendingExternalNav.value
                assertNotNull(emittedFromOtherChat)
                assertEquals(AppSection.Sessions, emittedFromOtherChat!!.section)
                assertEquals(initialStack, emittedFromOtherChat.stack)
                assertFalse(emittedFromOtherChat.needsBackfill)

                settle {
                    app.pendingExternalNav.value == null &&
                        hasText("Morning triage") &&
                        !hasText("Release checklist") &&
                        hasText("Main entry 30")
                }
                assertEquals(initialStack, backStacks[AppSection.Sessions])

                // 2. Already viewing main chat: scroll up slightly by touch drag (detaching follow-bottom)
                // and type an unsent draft, then tap notification again.
                val scrollNode = requireNotNull(scroller())
                val scrollAtBottom = scrollNode.config[SemanticsProperties.VerticalScrollAxisRange].value()
                val bounds = scrollNode.boundsInRoot
                dragVertical(
                    window = window,
                    scene = this,
                    x = bounds.center.x,
                    startY = bounds.top + bounds.height * 0.30f,
                    endY = bounds.top + bounds.height * 0.65f,
                )

                assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("Unsent draft text")))
                settle {
                    editor().config[SemanticsProperties.EditableText].text == "Unsent draft text" &&
                        host.sessionModel("s-main").state.value.draft == "Unsent draft text"
                }

                val scrollBefore = requireNotNull(scroller()).config[SemanticsProperties.VerticalScrollAxisRange].value()
                assertTrue(
                    "Expected timeline to stay scrolled between top and bottom (was $scrollBefore, bottom=$scrollAtBottom)",
                    scrollBefore > 1f && scrollBefore < scrollAtBottom,
                )
                val editorIdBefore = editor().id
                val openCountBefore = channel.recorded.count { it.method == "sessions.open" }
                val watchCountBefore = channel.recorded.count { it.method == "sessions.watch" }
                val unwatchCountBefore = channel.recorded.count { it.method == "sessions.unwatch" }

                app.openExternalSession(host.id, "s-main")
                assertNotNull(app.pendingExternalNav.value)
                settle { app.pendingExternalNav.value == null }

                // Still on main chat, unsent draft preserved, scroll position preserved, no remount/flash.
                assertTrue(hasText("Morning triage"))
                assertFalse(hasText("Release checklist"))
                assertEquals(editorIdBefore, editor().id)
                assertEquals("Unsent draft text", editor().config[SemanticsProperties.EditableText].text)
                assertEquals("Unsent draft text", host.sessionModel("s-main").state.value.draft)
                val scrollAfter = requireNotNull(scroller()).config[SemanticsProperties.VerticalScrollAxisRange].value()
                assertEquals(scrollBefore, scrollAfter, 0.01f)
                assertEquals(openCountBefore, channel.recorded.count { it.method == "sessions.open" })
                assertEquals(watchCountBefore, channel.recorded.count { it.method == "sessions.watch" })
                assertEquals(unwatchCountBefore, channel.recorded.count { it.method == "sessions.unwatch" })
                assertEquals(initialStack, backStacks[AppSection.Sessions])
                assertEquals("Unexpected uncaught exceptions", emptyList<String>(), uncaught)

                // 3. When stack top is NOT a BotChat (e.g. plain Session), KeepCurrent still emits nothing.
                app.updateActiveNavigationSnapshot(
                    mapOf(AppSection.Sessions to listOf(AppRoute.Session(SessionRef(host.id, "s-plain")))),
                )
                app.openExternalSession(host.id, "s-plain")
                assertNull(app.pendingExternalNav.value)
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun switchingChatAndUnsentDraftSurviveCompactToWideSlotSwapAndStillResetOnReselect() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            val bot = BotView(
                id = "bot-ops",
                name = "Ops",
                handle = "ops",
                agentId = "claude-code",
                defaultChatId = "main",
                chats = listOf(
                    BotChat(id = "main", kind = BotChatKind.MAIN, title = "Morning triage", updatedAt = 300.0),
                    BotChat(id = "chat-2", kind = BotChatKind.USER, title = "Release checklist", updatedAt = 200.0),
                ),
            )
            channel.respond("bots.list", YuyuJson.encodeToJsonElement(BotList(bots = listOf(bot))))
            host.scheduleRefresh()

            val wideLayout = mutableStateOf(false)
            val selectionStore = BotChatSelectionStore()
            val selectionEpoch = mutableIntStateOf(0)

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                CompositionLocalProvider(
                    LocalBotChatSelectionStore provides selectionStore,
                    LocalBotChatSelectionEpoch provides selectionEpoch.intValue,
                ) {
                    // Distinct branches mirror PhoneMainShell vs TabletMainShell slot replacement on unfold.
                    if (wideLayout.value) {
                        Box {
                            BotChatScreen(
                                app = app,
                                host = host,
                                botId = bot.id,
                                chatId = "main",
                                chatSelectionEpoch = selectionEpoch.intValue,
                                onBack = {},
                                onNavigate = {},
                            )
                        }
                    } else {
                        BotChatScreen(
                            app = app,
                            host = host,
                            botId = bot.id,
                            chatId = "main",
                            chatSelectionEpoch = selectionEpoch.intValue,
                            onBack = {},
                            onNavigate = {},
                        )
                    }
                }
            }) {
                settle { hasText("Morning triage") }

                val switcherTrigger = clickableAncestor(findTextNode("Morning triage").first)
                assertTrue(switcherTrigger.config[SemanticsActions.OnClick].action!!.invoke())

                fun openSheet(): LargeTextAndNarrowLayoutTest.Scene? {
                    val window = ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window?.decorView as? ViewGroup
                        ?: return null
                    if (window.descendants.count { it is RootForTest } != 1) return null
                    return LargeTextAndNarrowLayoutTest.Scene(window, 411, 891, BroadcastFrameClock())
                }
                settle {
                    val sheet = openSheet() ?: return@settle false
                    sheet.draw()
                    sheet.allNodes().any { node ->
                        node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Release checklist" } == true
                    }
                }

                val sheet = requireNotNull(openSheet())
                val secondChat = sheet.allNodes().single { node ->
                    node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Release checklist" } == true
                }
                assertTrue(sheet.clickableAncestor(secondChat).config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("Release checklist") }
                assertFalse(hasText("Morning triage"))

                // Enter an unsent draft in the switched chat before unfolding to wide layout.
                assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString("Keep unsent text")))
                settle { host.botComposer(bot.id, "chat-2").state.value.draft == "Keep unsent text" }

                // Switch to the wide slot (replaces composition slot just like unfolding a foldable).
                wideLayout.value = true
                settle { hasText("Release checklist") && hasText("Keep unsent text") }
                assertTrue(hasText("Release checklist"))
                assertFalse(hasText("Morning triage"))
                assertTrue(hasText("Keep unsent text"))

                // Re-tapping the same Bot's main entry still resets back to the main chat.
                selectionStore.reset(host.id, bot.id)
                selectionEpoch.intValue += 1
                settle { hasText("Morning triage") }
                assertTrue(hasText("Morning triage"))
                assertFalse(hasText("Release checklist"))
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }
}
