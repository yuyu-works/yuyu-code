package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** A Bot's chats while older states of it come late over a slow connection (#1152). */
class BotChatsOrderTest {

    @Test
    fun copiesOnlyTheCurrentChatsOwnAgentId() {
        val summary = SessionSummary(side.sessionId!!, "codex", "/project", status = SessionStatus.READY, acpSessionId = "agent-session")
        assertEquals("agent-session", side.copyableSessionId(summary))
        assertEquals(side.sessionId, side.copyableSessionId(summary.copy(acpSessionId = " ")))
        assertEquals(side.sessionId, side.copyableSessionId(null))
        assertEquals(main.sessionId, main.copyableSessionId(summary))
        assertEquals(null, blank.copyableSessionId(summary))
    }

    private val main = chat("main", 1_000.0).copy(kind = BotChatKind.MAIN)
    private val side = chat("side", 2_000.0)
    private val blank = chat("blank", 5_000.0).copy(sessionId = null, title = "")

    private fun chat(id: String, at: Double) =
        BotChat(id = id, sessionId = "sess-$id", title = "Chat $id", createdAt = at, updatedAt = at)

    /** The Bot as its own computer had it at [at]. */
    private fun botAt(at: Double, vararg chats: BotChat, activeCount: Int = 0) = BotView(
        id = "bot-busy",
        name = "Busy",
        mainSessionId = main.sessionId,
        defaultChatId = main.id,
        chats = chats.toList(),
        updatedAt = at,
        activeCount = activeCount,
    )

    private fun cacheWith(vararg chats: BotChat) = HostCache().also { it.list(botAt(3_000.0, *chats)) }

    private fun HostCache.list(bot: BotView, askedAt: Long = botChatsTaken) =
        loadBots(BotList(bots = listOf(bot)), askedAt)

    private fun HostCache.push(bot: BotView) = apply(HostEventMessage.BotChanged(bot))

    private val HostCache.bot get() = bots.getValue("bot-busy")
    private val HostCache.openIds get() = bot.chats.orEmpty().filterNot { it.archived }.map { it.id }

    private fun HostCache.shownFor(chatId: String) = bot.shownChat(chatId)?.id

    @Test
    fun manualUnreadCanBeClearedWhileAnApprovalHasPriority() {
        fun summary(attention: String, extra: String = "") = ModelJson.decodeFromString<SessionSummary>(
            """{"id":"s","agentId":"a","projectPath":"/p","status":"ready","attention":"$attention"$extra}""",
        )
        val marked = summary("permission", ""","manualUnread":true""")
        assertEquals(SessionAttention.PERMISSION, marked.attention)
        assertEquals(true, marked.hasUnreadMark)
        assertEquals(false, summary("permission").hasUnreadMark)
        assertEquals(true, summary("unread").hasUnreadMark)
        assertEquals(true, summary("unread", ""","manualUnread":false""").hasUnreadMark)
    }

    @Test
    fun `read actions never target the default session after a chat changes`() {
        val bot = botAt(3_000.0, main, side.copy(archived = true), blank)
        assertEquals(side.sessionId, bot.chat(side.id)?.readTarget(side.sessionId))
        assertEquals(null, bot.chat(side.id)?.readTarget(main.sessionId))
        assertEquals(null, bot.chat(blank.id)?.readTarget(null))
        assertEquals(null, bot.chat("removed")?.readTarget(side.sessionId))
    }

    @Test
    fun `a new chat stays while a hundred states from before it come in`() {
        val cache = cacheWith(main, side)
        cache.applyBotAnswer(botAt(5_000.0, main, side, blank))
        for (i in 1..100) {
            // The last twenty were made in the millisecond the chat was.
            cache.push(botAt(minOf(3_000.0 + i * 25, 5_000.0), main, side, activeCount = i))
            assertEquals("blank", cache.shownFor("blank"))
            assertEquals(listOf("main", "side", "blank"), cache.openIds)
            // Everything but the chats follows each of them.
            assertEquals(i, cache.bot.activeCount)
        }
    }

    @Test
    fun `a new chat stays when a list asked for before it comes`() {
        for (echoed in listOf(false, true)) {
            val cache = cacheWith(main, side)
            val askedAt = cache.botChatsTaken
            val made = botAt(5_000.0, main, side, blank)
            cache.applyBotAnswer(made)
            if (echoed) cache.push(made)
            cache.list(botAt(3_000.0, main, side, activeCount = 7), askedAt)
            assertEquals("blank", cache.shownFor("blank"))
            assertEquals(7, cache.bot.activeCount)
        }
    }

    @Test
    fun `a new chat stays when a list asked for after it overtakes the states from before it`() {
        val cache = cacheWith(main, side)
        val made = botAt(5_000.0, main, side, blank)
        cache.applyBotAnswer(made)
        cache.list(botAt(5_200.0, main, side, blank))
        for (at in listOf(3_100.0, 4_000.0, 5_000.0)) cache.push(botAt(at, main, side))
        assertEquals("blank", cache.shownFor("blank"))
        // The same once it was deleted elsewhere, up to the state of that.
        cache.list(botAt(6_000.0, main, side))
        cache.push(made)
        assertEquals(listOf("main", "side"), cache.openIds)
        cache.push(botAt(6_000.0, main, side))
        cache.push(botAt(1_500.0, main))
        assertEquals(listOf("main"), cache.openIds)
    }

    @Test
    fun `the blank chat a computer gives again stays`() {
        val cache = cacheWith(main, side)
        // Made on another device, so its own state still waits behind the older ones.
        val answer = botAt(3_500.0, main, side, blank.copy(createdAt = 3_500.0, updatedAt = 3_500.0))
        cache.applyBotAnswer(answer)
        cache.push(botAt(3_100.0, main, side))
        cache.push(botAt(3_500.0, main, side))
        assertEquals("blank", cache.shownFor("blank"))
        // A second click brings the same chat with the same times.
        cache.applyBotAnswer(answer)
        cache.push(botAt(3_200.0, main, side))
        assertEquals("blank", cache.shownFor("blank"))
        cache.push(answer)
        cache.push(answer.copy(activeCount = 3))
        assertEquals("blank", cache.shownFor("blank"))
    }

    @Test
    fun `no change to the chats is undone by older states or an older list`() {
        val archived = side.copy(archived = true)
        val sent = blank.copy(sessionId = "sess-blank", title = "Hello", updatedAt = 6_000.0)
        val renamed = side.copy(title = "Renamed", updatedAt = 6_000.0)
        // Each with the state before it and the answer to it.
        val changes = mapOf(
            "first message" to Pair(botAt(3_000.0, main, side, blank), botAt(6_000.0, main, side, sent)),
            "archive" to Pair(botAt(3_000.0, main, side), botAt(6_000.0, main, archived.copy(updatedAt = 6_000.0))),
            "restore" to Pair(botAt(3_000.0, main, archived), botAt(6_000.0, main, side.copy(updatedAt = 6_000.0))),
            "rename" to Pair(botAt(3_000.0, main, side), botAt(6_000.0, main, renamed)),
            "rename archived" to Pair(
                botAt(3_000.0, main, archived),
                botAt(6_000.0, main, renamed.copy(archived = true)),
            ),
            "delete" to Pair(botAt(3_000.0, main, side), botAt(6_000.0, main)),
            "set default" to Pair(
                botAt(3_000.0, main, side),
                botAt(6_000.0, main, side).copy(defaultChatId = side.id, mainSessionId = side.sessionId),
            ),
        )
        for ((change, states) in changes) {
            val (before, after) = states
            val cache = HostCache()
            cache.list(before)
            val askedAt = cache.botChatsTaken
            cache.applyBotAnswer(after)
            for (at in listOf(3_000.0, 6_000.0, 4_000.0)) {
                cache.push(before.copy(updatedAt = at))
                assertEquals(after.copy(updatedAt = at), cache.bot, change)
            }
            cache.list(before.copy(updatedAt = 5_000.0), askedAt)
            assertEquals(after.copy(updatedAt = 5_000.0), cache.bot, change)
        }
    }

    @Test
    fun `the newer of two answers in the wrong order stays`() {
        val cache = cacheWith(main, side)
        val renamed = main.copy(title = "Renamed", updatedAt = 6_000.0)
        cache.applyBotAnswer(botAt(6_100.0, renamed))
        cache.applyBotAnswer(botAt(6_000.0, renamed, side))
        assertEquals(listOf(renamed), cache.bot.chats)
    }

    @Test
    fun `a newer state without the new chat is followed`() {
        val cache = cacheWith(main, side)
        cache.applyBotAnswer(botAt(5_000.0, main, side, blank))
        cache.push(botAt(4_000.0, main, side))
        assertEquals("blank", cache.shownFor("blank"))
        // Archived on another device, then deleted.
        cache.push(botAt(6_000.0, main, side, blank.copy(archived = true, updatedAt = 6_000.0)))
        assertEquals(listOf("main", "side"), cache.openIds)
        cache.push(botAt(7_000.0, main, side))
        assertEquals("main", cache.shownFor("blank"))
    }

    @Test
    fun `every state is taken as it comes once that of the change is here`() {
        val cache = cacheWith(main, side)
        val made = botAt(5_000.0, main, side, blank)
        cache.applyBotAnswer(made)
        cache.push(botAt(4_000.0, main, side))
        cache.push(made)
        // Deleted elsewhere within the same millisecond.
        cache.push(botAt(5_000.0, main, side))
        assertEquals(listOf("main", "side"), cache.openIds)
        // The clock of the computer was set back.
        cache.push(botAt(1_500.0, main))
        assertEquals(listOf("main"), cache.openIds)
    }

    @Test
    fun `an answer that comes after the state of its change holds nothing back`() {
        val cache = cacheWith(main, side)
        val made = botAt(5_000.0, main, side, blank)
        cache.push(made)
        cache.applyBotAnswer(made.copy(activeCount = 1))
        // The clock of the computer was set back.
        cache.push(botAt(1_500.0, main))
        assertEquals(listOf("main"), cache.openIds)
    }

    @Test
    fun `a computer that restarted with its clock set back is followed`() {
        val cache = cacheWith(main, side)
        val made = blank.copy(createdAt = 9_000.0, updatedAt = 9_000.0)
        cache.applyBotAnswer(botAt(9_000.0, main, side, made))
        // The connection ended before the state of the change came.
        cache.reconnected()
        val later = chat("later", 2_500.0)
        cache.list(botAt(2_500.0, main, side, made, later))
        assertEquals(listOf("main", "side", "blank", "later"), cache.openIds)
        cache.push(botAt(2_600.0, main, made, later))
        assertEquals(listOf("main", "blank", "later"), cache.openIds)
    }

    @Test
    fun `a Bot that was removed starts over`() {
        val cache = cacheWith(main, side)
        cache.applyBotAnswer(botAt(5_000.0, main, side, blank))
        cache.apply(HostEventMessage.BotRemoved("bot-busy"))
        cache.push(botAt(4_000.0, main))
        assertEquals(listOf("main"), cache.openIds)
    }
}
