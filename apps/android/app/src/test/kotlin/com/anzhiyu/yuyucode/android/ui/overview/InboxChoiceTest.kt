package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import androidx.compose.ui.semantics.SemanticsActions
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentInboxItem
import com.anzhiyu.yuyucode.kit.model.AgentInboxKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxOption
import com.anzhiyu.yuyucode.kit.model.AgentInboxRenderKind
import com.anzhiyu.yuyucode.kit.model.AgentInboxStatus
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InboxChoiceTest {
    private val report = AgentInboxItem(
        id = "report", sessionId = "s", botId = "bot", title = "Progress", unread = true, createdAt = 2.0,
        kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.REPORT,
    )
    private val choice = report.copy(
        id = "choice", title = "Choose a plan", createdAt = 1.0,
        kind = AgentInboxKind.DEFAULT_CHOSEN, renderKind = AgentInboxRenderKind.PICK,
        options = listOf(AgentInboxOption("a", "Plan A", recommended = true), AgentInboxOption("b", "Plan B")),
    )
    private val optionHandOff = choice.copy(
        id = "ask", title = "Need help", kind = AgentInboxKind.HAND_OFF, renderKind = AgentInboxRenderKind.QUESTION,
    )

    private fun tap(items: List<AgentInboxItem>, detail: AgentInboxItem?, muted: Boolean = false) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel
            channel.respondJson("bots.list", """{"bots":[{"id":"bot","name":"Planner"}]}""")
            channel.respond("agentInbox.list", buildJsonObject {
                put("items", YuyuJson.encodeToJsonElement(items))
                if (muted) put("muted", YuyuJson.encodeToJsonElement(listOf(report.effectiveSender)))
            })
            channel.handle("agentInbox.markRead") { params ->
                val item = items.single { it.id == params.getValue("id").jsonPrimitive.content }
                buildJsonObject { put("item", YuyuJson.encodeToJsonElement(item.copy(unread = false))) }
            }
            host.scheduleRefresh()
            val routes = mutableListOf<AppRoute>()
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                InboxView(app, onNavigate = { routes.add(it) })
            }) {
                settle { hasText("Planner") }
                fun click(label: String) {
                    val button = clickableAncestor(findTextNode(label).first)
                    assertTrue(button.config[SemanticsActions.OnClick].action!!.invoke())
                    settle()
                }
                click("Planner")
                if (detail == null) {
                    assertEquals(listOf(AppRoute.BotPage(host.id, "bot")), routes)
                } else {
                    assertTrue(routes.isEmpty())
                    assertTrue(hasText(detail.title))
                    if (!detail.options.isNullOrEmpty()) {
                        click("Plan B")
                        assertEquals("b", app.agentInbox.draft(host.id, detail.id).selectedOptionId)
                    }
                }
                val reads = channel.recorded.filter { it.method == "agentInbox.markRead" }
                assertEquals(listOf((detail ?: report).id), reads.map { it.params.getValue("id").jsonPrimitive.content })
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test fun plainReportOpensBot() = tap(listOf(report), null)
    @Test fun newerReportKeepsChoiceReachable() = tap(listOf(report, choice), choice)
    @Test fun latestChoiceReadsOnlyItself() = tap(listOf(choice, report.copy(createdAt = 0.0)), choice)
    @Test fun mutedSenderStillOpensChoice() = tap(listOf(report, choice), choice, muted = true)
    @Test fun answeredChoiceOpensBot() = tap(listOf(report, choice.copy(status = AgentInboxStatus.DONE)), null)
    @Test fun emptyOptionsOpenBot() = tap(listOf(report.copy(options = emptyList())), null)

    @Test fun mutedHandOffWithOptionsOpensReportDetail() =
        tap(listOf(report, optionHandOff), report, muted = true)

    @Test fun mutedHandOffWithOptionsYieldsToEarlierChoice() =
        tap(listOf(report, optionHandOff, choice.copy(createdAt = 0.0)), choice, muted = true)

    @Test fun waitingHandOffWithOptionsBeatsNewerChoice() =
        tap(listOf(choice.copy(createdAt = 2.0), optionHandOff), optionHandOff)

    @Test fun deferredHandOffWithOptionsOpensReportDetail() =
        tap(listOf(report, optionHandOff.copy(laterAt = System.currentTimeMillis() + 3_600_000.0)), report)

    @Test fun dueHandOffWithOptionsOpensHandOff() =
        tap(listOf(report, optionHandOff.copy(laterAt = System.currentTimeMillis().toDouble())), optionHandOff)

    @Test
    fun handOffTakesPriority() {
        val question = report.copy(
            id = "ask", title = "Need help", kind = AgentInboxKind.HAND_OFF,
            renderKind = AgentInboxRenderKind.QUESTION, createdAt = 0.0,
        )
        tap(listOf(choice, question), question)
    }

    @Test
    fun failureWithOptionsOpensChoice() {
        val failed = choice.copy(kind = AgentInboxKind.FAILED, renderKind = AgentInboxRenderKind.DECISION)
        tap(listOf(report, failed), failed)
    }

    @Test
    fun reportWithOptionsOpensChoice() {
        val decision = choice.copy(kind = AgentInboxKind.REPORT, renderKind = AgentInboxRenderKind.DECISION)
        tap(listOf(report, decision), decision)
    }
}
