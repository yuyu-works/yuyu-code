package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.kit.model.BotChatOrder
import com.anzhiyu.yuyucode.kit.model.HomeListItem
import com.anzhiyu.yuyucode.kit.model.HomeListKind
import com.anzhiyu.yuyucode.kit.model.HomeListStack
import com.anzhiyu.yuyucode.kit.model.HomeListState
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.botWorkGroupKey
import com.anzhiyu.yuyucode.kit.model.computeHomeRowStepAvailability
import com.anzhiyu.yuyucode.kit.model.homeListPlan
import com.anzhiyu.yuyucode.kit.model.moveBotChat
import com.anzhiyu.yuyucode.kit.model.orderBotChats
import com.anzhiyu.yuyucode.kit.model.orderHomeCards
import com.anzhiyu.yuyucode.kit.model.reorderHome
import com.anzhiyu.yuyucode.kit.model.stepHomeRowOrder
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File
import kotlin.random.Random

/**
 * Runs the three shared home fixtures from the app unit test suite so CI/and-unit runs over
 * `com.anzhiyu.yuyucode.android.ui.home.*` exercise every fixture case against `yuyu-kit`.
 */
class CardHomeFixturesTest {
    private fun kitFixture(name: String): String {
        val candidates = listOf(
            File("../yuyu-kit/src/test/resources/$name"),
            File("yuyu-kit/src/test/resources/$name"),
            File("apps/android/yuyu-kit/src/test/resources/$name"),
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Shared fixture $name not found from ${File(".").absolutePath}")
        return file.readText()
    }

    @Serializable
    private data class PlanRow(val id: String, val state: String, val running: Int)

    @Serializable
    private data class PlanStack(
        val more: Int,
        val running: Int,
        val waiting: Int,
        val fresh: Int,
        val marks: List<String>,
        val names: List<String>,
    ) {
        fun expected() = HomeListStack(more, running, waiting, fresh, marks, names)
    }

    @Serializable
    private data class PlanExpected(
        val opensByItself: Boolean? = null,
        val full: List<String>,
        val fullStack: PlanStack?,
        val canShorten: Boolean,
        val short: List<String>?,
        val shortStack: PlanStack?,
    )

    @Serializable
    private data class PlanCase(
        val name: String,
        val kind: String,
        val max: Int,
        val short: Int,
        val items: List<PlanRow>,
        val total: Int? = null,
        val want: PlanExpected,
    )

    @Serializable
    private data class ReorderInput(
        val shown: List<String>,
        val follows: Map<String, String> = emptyMap(),
        val saved: List<String>? = null,
        val moved: String,
        val prev: String? = null,
        val next: String? = null,
    )

    @Serializable
    private data class ReorderCase(
        val name: String,
        val input: ReorderInput,
        val want: List<String>?,
    )

    @Serializable
    private data class ChatEntry(
        val id: String,
        val createdAt: Double,
        val at: Double,
    )

    @Serializable
    private data class BotOrderCase(
        val name: String,
        val chats: List<ChatEntry>,
        val main: String? = null,
        val order: BotChatOrder? = null,
        val want: List<String>,
    )

    @Serializable
    private data class BotMoveCase(
        val name: String,
        val listed: List<ChatEntry>,
        val id: String,
        val target: String,
        val before: BotChatOrder? = null,
        val want: BotChatOrder? = null,
    )

    @Serializable
    private data class BotOrderFixture(
        val order: List<BotOrderCase>,
        val move: List<BotMoveCase>,
    )

    @TestFactory
    fun homeListCases(): List<DynamicTest> {
        val cases = Json.decodeFromString<List<PlanCase>>(kitFixture("home-list-cases.json"))
        assertEquals(32, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest("list/${case.kind}: ${case.name}") {
                val plan = homeListPlan(
                    kind = HomeListKind.valueOf(case.kind.uppercase()),
                    items = case.items.map { HomeListItem(it.id, HomeListState.valueOf(it.state.uppercase()), it.running) },
                    max = case.max,
                    short = case.short,
                    total = case.total ?: case.items.size,
                )
                assertEquals(case.want.opensByItself, plan.opensByItself)
                assertEquals(case.want.full, plan.full)
                assertEquals(case.want.fullStack?.expected(), plan.fullStack)
                assertEquals(case.want.canShorten, plan.canShorten)
                assertEquals(case.want.short, plan.short)
                assertEquals(case.want.shortStack?.expected(), plan.shortStack)
            }
        }
    }

    @TestFactory
    fun homeReorderCases(): List<DynamicTest> {
        val cases = Json.decodeFromString<List<ReorderCase>>(kitFixture("home-reorder-cases.json"))
        assertEquals(14, cases.size)
        return cases.map { case ->
            DynamicTest.dynamicTest("reorder: ${case.name}") {
                assertEquals(
                    case.want,
                    reorderHome(
                        shown = case.input.shown,
                        moved = case.input.moved,
                        prev = case.input.prev,
                        next = case.input.next,
                        follows = case.input.follows,
                        saved = case.input.saved,
                    ),
                )
            }
        }
    }

    @TestFactory
    fun botChatOrderCases(): List<DynamicTest> {
        val fixture = Json.decodeFromString<BotOrderFixture>(kitFixture("bot-chat-order-cases.json"))
        assertEquals(8, fixture.order.size)
        assertEquals(5, fixture.move.size)
        val orderTests = fixture.order.map { case ->
            DynamicTest.dynamicTest("bot-order: ${case.name}") {
                val actual = orderBotChats(
                    chats = case.chats,
                    mainId = case.main,
                    order = case.order,
                    idOf = { it.id },
                    createdAtOf = { it.createdAt },
                    activityAtOf = { it.at },
                ).map { it.id }
                assertEquals(case.want, actual)
            }
        }
        val moveTests = fixture.move.map { case ->
            DynamicTest.dynamicTest("bot-move: ${case.name}") {
                val actual = moveBotChat(
                    listed = case.listed,
                    id = case.id,
                    target = case.target,
                    before = case.before,
                    idOf = { it.id },
                    createdAtOf = { it.createdAt },
                )
                assertEquals(case.want, actual)
            }
        }
        return orderTests + moveTests
    }

    @Test
    fun manualOrderAndBotWorkKeyStayConsistent() {
        val rows = listOf(
            HomeListItem("r1", HomeListState.READ),
            HomeListItem("w1", HomeListState.WAIT),
            HomeListItem("run1", HomeListState.RUN),
        )
        assertEquals(listOf("r1", "w1", "run1"), orderHomeCards(rows, null, emptyMap(), SessionSort.CUSTOM).map { it.id })
        assertEquals(listOf("r1", "w1", "run1"), orderHomeCards(rows, "r1", emptyMap(), null, manualOrder = true).map { it.id })
        assertEquals("bot-work:b1:/repo", botWorkGroupKey("b1", "/repo"))
    }

    @Test
    fun stepAvailabilityMatchesStepHomeRowOrderRandomly() {
        val rng = Random(20270102)
        repeat(200) { trial ->
            val count = rng.nextInt(1, 14)
            val visible = ArrayList<String>(count * 2)
            val follows = LinkedHashMap<String, String>()
            for (s in 0 until count) {
                val sid = "s$s"
                visible.add(sid)
                repeat(rng.nextInt(0, 4)) { w ->
                    val wid = "w${s}_$w"
                    visible.add(wid)
                    follows[wid] = sid
                }
            }
            val avail = computeHomeRowStepAvailability(visible, follows)
            for (id in visible) {
                assertEquals(stepHomeRowOrder(visible, follows, id, -1) != null, avail.canMoveUp(id), "trial=$trial up=$id")
                assertEquals(stepHomeRowOrder(visible, follows, id, 1) != null, avail.canMoveDown(id), "trial=$trial down=$id")
            }
        }
    }
}
