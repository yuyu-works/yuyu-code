package com.anzhiyu.yuyucode.android.ui.bots

import android.app.Application
import android.content.res.Resources
import android.view.ViewGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.ui.main.BotChatSelectionStore
import com.anzhiyu.yuyucode.android.ui.main.LocalBotChatSelectionEpoch
import com.anzhiyu.yuyucode.android.ui.main.LocalBotChatSelectionStore
import com.anzhiyu.yuyucode.android.ui.main.shouldResetBotChatSelection
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotView
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertFalse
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

    @Test
    fun reselectingSameBotMainEntrySwitchesBackFromAnotherChat() {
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

            val mainRoute = AppRoute.BotChat(host.id, bot.id, "main")
            val otherBotRoute = AppRoute.BotChat(host.id, "bot-other", "main")
            assertTrue(shouldResetBotChatSelection(mainRoute, mainRoute))
            assertFalse(shouldResetBotChatSelection(mainRoute, otherBotRoute))

            val selectionEpoch = mutableIntStateOf(0)

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                BotChatScreen(
                    app = app,
                    host = host,
                    botId = bot.id,
                    chatId = "main",
                    chatSelectionEpoch = selectionEpoch.intValue,
                    onBack = {},
                    onNavigate = {},
                )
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

                // Re-tapping the same Bot's main chat entry bumps chatSelectionEpoch while chatId stays "main".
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
