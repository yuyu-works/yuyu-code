package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.BotScreens
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.botChats
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Paginated Bot chat windows, cursor validation, lenient decoding, and HostCache retention (#2493). */
class BotChatPagesTest {

    private fun chat(prefix: String, i: Int, title: String = ""): BotChat = BotChat(
        id = "$prefix$i",
        kind = BotChatKind.USER,
        sessionId = "s$prefix$i",
        title = title,
        archived = prefix == "a",
        createdAt = i.toDouble(),
        updatedAt = i.toDouble(),
    )

    private fun window(
        openRange: IntRange = 2..51,
        archivedRange: IntRange = 2..21,
        openTotal: Int = 51,
        archivedTotal: Int = 21,
        openBefore: BotChatPage.Cursor? = BotChatPage.Cursor(at = 2.0, id = "o2"),
        archivedBefore: BotChatPage.Cursor? = BotChatPage.Cursor(at = 2.0, id = "a2"),
        removed: List<String> = emptyList(),
        createdAt: Double = 0.0,
        updatedAt: Double = 0.0,
    ): BotView {
        val rows = openRange.map { chat("o", it) } + archivedRange.map { chat("a", it) }
        val bot = BotView(
            id = "b",
            name = "Bot",
            handle = "bot",
            defaultChatId = "o${openRange.last}",
            chats = rows,
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = openTotal, before = openBefore),
                archived = BotChatPage.Mark(total = archivedTotal, before = archivedBefore),
                removed = removed,
            ),
            createdAt = createdAt,
            updatedAt = updatedAt,
        )
        return YuyuJson.decodeFromString(YuyuJson.encodeToString(bot))
    }

    @Test
    fun `loads both lists and keeps loaded pages across fresh host events`() = runTest {
        val channel = FixtureChannel().handle("bots.chats") { params ->
            assertEquals("b", params.str("botId"))
            assertEquals(50, params.int("limit"))
            assertEquals(2.0, params.obj("before")?.double("at"))
            val archived = requireNotNull(params.bool("archived"))
            val prefix = if (archived) "a" else "o"
            assertEquals("${prefix}2", params.obj("before")?.str("id"))
            buildJsonObject {
                put(
                    "chats",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("id", "${prefix}1")
                                put("sessionId", "s${prefix}1")
                                put("title", "Needle")
                                put("updatedAt", 1.0)
                                put("archived", archived)
                            },
                        )
                    },
                )
                put("before", JsonNull)
            }
        }
        val cache = HostCache()
        val bot = window()
        cache.apply(HostEventMessage.BotChanged(bot))
        assertEquals(51, bot.openChatCount)
        assertEquals(21, bot.archivedChatCount)

        val client = HostClient(channel)
        for (archived in listOf(false, true)) {
            val before = requireNotNull(bot.chatCursor(archived))
            val askedAt = cache.botChatsTaken
            val result = client.botChats(bot.id, archived = archived, before = before)
            val applied = cache.appendBotChats(result, bot.id, archived = archived, before = before, askedAt = askedAt)
            assertTrue(applied)
            assertNull(cache.bots["b"]?.chatCursor(archived))
        }
        val full = requireNotNull(cache.bots["b"])
        assertEquals(72, full.allChats.size)
        assertEquals(setOf("a1", "o1"), full.allChats.filter { it.title == "Needle" }.map { it.id }.toSet())
        cache.apply(HostEventMessage.BotChanged(bot))
        assertEquals(full, cache.bots["b"])
    }

    @Test
    fun `old hosts and retained rows need no request`() {
        var bot = window().copy(chatPage = null)
        val legacy = YuyuJson.decodeFromString<BotView>(YuyuJson.encodeToString(bot))
        assertNull(legacy.chatPage)
        assertEquals(50, legacy.openChatCount)
        assertEquals(20, legacy.archivedChatCount)
        assertNull(legacy.chatCursor(archived = false))
        assertNull(legacy.chatCursor(archived = true))

        bot = window()
        bot = bot.copy(chats = bot.chats.orEmpty() + chat("o", 1))
        assertNull(bot.chatCursor(archived = false))
        assertNotNull(bot.chatCursor(archived = true))

        // Empty before.id and missing chats both produce a null cursor.
        val emptyCursor = bot.copy(
            chatPage = bot.chatPage!!.copy(
                archived = BotChatPage.Mark(total = 21, before = BotChatPage.Cursor(at = 2.0, id = "")),
            ),
        )
        assertNull(emptyCursor.chatCursor(archived = true))
        assertNull(window().copy(chats = null).chatCursor(archived = false))
    }

    @Test
    fun `rejects changed windows and non advancing pages`() {
        var bot = window()
        val cache = HostCache()
        cache.apply(HostEventMessage.BotChanged(bot))
        val askedAt = cache.botChatsTaken
        val cursor = requireNotNull(bot.chatCursor(archived = false))
        val page = BotChatsResult(chats = listOf(chat("o", 1)), before = null)

        val invalidPages = listOf(
            // Next cursor does not match last chat's cursor (reuses old cursor)
            BotChatsResult(chats = page.chats, before = cursor),
            // Chat cursor is newer than requested before cursor
            BotChatsResult(chats = listOf(chat("o", 9)), before = null),
            // Wrong archived flag
            BotChatsResult(chats = listOf(chat("a", 1)), before = null),
            // Empty page
            BotChatsResult(chats = emptyList(), before = null),
        )
        for (invalid in invalidPages) {
            assertFalse(cache.appendBotChats(invalid, "b", archived = false, before = cursor, askedAt = askedAt))
            assertEquals(bot, cache.bots["b"])
        }

        bot = bot.copy(
            chatPage = bot.chatPage!!.copy(
                removed = listOf("o1"),
                open = BotChatPage.Mark(total = 50, before = null),
            ),
        )
        cache.apply(HostEventMessage.BotChanged(bot))
        assertFalse(cache.appendBotChats(page, "b", archived = false, before = cursor, askedAt = askedAt))
        assertNull(cache.bots["b"]?.chat("o1"))
    }

    @Test
    fun `rejects every individual appendChats guard`() {
        // Base window: 50 open (o2..o51) of 52 total, cursor at (2.0, "o2").
        val base = window(openTotal = 52)
        val cursor = requireNotNull(base.chatCursor(archived = false))
        val o1 = chat("o", 1)
        val o0 = chat("o", 0)

        // 1. Mismatched before cursor
        assertNull(base.appendChats(BotChatsResult(listOf(o1, o0), null), false, BotChatPage.Cursor(3.0, "o3")))
        // 2. Empty chats
        assertNull(base.appendChats(BotChatsResult(emptyList(), null), false, cursor))
        // 3. Over limit (> 50 chats)
        val tooMany = (1..51).map { i ->
            BotChat(id = "x$i", kind = BotChatKind.USER, archived = false, updatedAt = 1.0 - i * 0.001)
        }
        val hugeTotal = window(openTotal = 200)
        assertNull(hugeTotal.appendChats(BotChatsResult(tooMany, tooMany.last().pageCursor), false, cursor))
        // 4. Empty chat id
        val blankId = BotChat(id = "", kind = BotChatKind.USER, archived = false, updatedAt = 1.0)
        assertNull(base.appendChats(BotChatsResult(listOf(blankId, o0), null), false, cursor))
        // 5. Wrong archived flag (use non-null matching next cursor so only archived-flag guard rejects)
        val a1 = chat("a", 1)
        val a0 = chat("a", 0)
        assertNull(base.appendChats(BotChatsResult(listOf(a1, a0), a0.pageCursor), false, cursor))
        val twoArchLeft = window(archivedTotal = 22)
        val archCursor = requireNotNull(twoArchLeft.chatCursor(archived = true))
        assertNull(twoArchLeft.appendChats(BotChatsResult(listOf(o1), o1.pageCursor), true, archCursor))
        // 6. Not strictly older than before: equal cursor, same time with larger id, and newer time (fresh ids)
        val equalCursorChat = BotChat(id = "o2", kind = BotChatKind.USER, archived = false, updatedAt = 2.0)
        val largerIdSameTime = BotChat(id = "p2", kind = BotChatKind.USER, archived = false, updatedAt = 2.0)
        val newerChat = BotChat(id = "p0", kind = BotChatKind.USER, archived = false, updatedAt = 3.0)
        assertNull(base.appendChats(BotChatsResult(listOf(equalCursorChat, o0), o0.pageCursor), false, cursor))
        assertNull(base.appendChats(BotChatsResult(listOf(largerIdSameTime, o0), null), false, cursor))
        assertNull(base.appendChats(BotChatsResult(listOf(newerChat, o0), null), false, cursor))
        // 7. Non-null next cursor does not equal last chat's cursor
        assertNull(base.appendChats(BotChatsResult(listOf(o1), BotChatPage.Cursor(1.0, "wrong")), false, cursor))
        // 8. Merged count exceeds total (openTotal = 51, returning 2 new chats -> 52 > 51)
        val oneLeft = window(openTotal = 51)
        assertNull(oneLeft.appendChats(BotChatsResult(listOf(o1, o0), o0.pageCursor), false, cursor))
        // 9. Null next cursor when count < total (openTotal = 52, returning only 1 new chat -> 51 < 52)
        assertNull(base.appendChats(BotChatsResult(listOf(o1), null), false, cursor))
        // 10. Non-null next cursor matching last chat succeeds when count < total, and clears when count == total
        val partial = base.appendChats(BotChatsResult(listOf(o1), o1.pageCursor), false, cursor)
        assertNotNull(partial)
        assertEquals(o1.pageCursor, partial!!.chatCursor(archived = false))
        val done = base.appendChats(BotChatsResult(listOf(o1, o0), o0.pageCursor), false, cursor)
        assertNotNull(done)
        assertNull(done!!.chatCursor(archived = false))
        // 11. Unknown botId or reconnected cache (loaded == null) rejects append
        val cache = HostCache()
        assertFalse(cache.appendBotChats(BotChatsResult(listOf(o1), null), "missing", false, cursor, 0L))
        cache.apply(HostEventMessage.BotChanged(oneLeft))
        val at = cache.botChatsTaken
        cache.reconnected()
        assertFalse(cache.appendBotChats(BotChatsResult(listOf(o1), null), "b", false, cursor, at))
    }

    @Test
    fun `merges overlap and honors removals and new incarnations`() {
        var bot = window(openTotal = 52)
        bot = bot.copy(chats = bot.chats.orEmpty() + chat("o", 1))
        val cache = HostCache()
        cache.apply(HostEventMessage.BotChanged(bot))
        val old = chat("o", 0)
        val cursor = requireNotNull(bot.chatCursor(archived = false))
        val page = BotChatsResult(chats = listOf(chat("o", 1), old, old), before = null)
        val at = cache.botChatsTaken
        assertTrue(cache.appendBotChats(page, "b", archived = false, before = cursor, askedAt = at))
        assertEquals(72, cache.bots["b"]?.allChats?.size)

        // Removed chat disappears on subsequent update.
        val removedUpdate = bot.copy(
            chatPage = bot.chatPage!!.copy(
                removed = listOf("o0"),
                open = bot.chatPage!!.open.copy(total = 51),
            ),
        )
        cache.apply(HostEventMessage.BotChanged(removedUpdate))
        assertNull(cache.bots["b"]?.chat("o0"))

        // Re-populate then replace with a new Bot incarnation (different createdAt).
        val cache2 = HostCache()
        cache2.apply(HostEventMessage.BotChanged(bot))
        assertTrue(cache2.appendBotChats(page, "b", archived = false, before = cursor, askedAt = cache2.botChatsTaken))
        val reborn = window(createdAt = 900.0)
        cache2.apply(HostEventMessage.BotChanged(reborn))
        assertEquals(reborn, cache2.bots["b"])
        assertNull(cache2.bots["b"]?.chat("o0"))
    }

    @Test
    fun `a page does not acknowledge an answer or resurrect an older list`() {
        val original = window()
        val cache = HostCache()
        cache.apply(HostEventMessage.BotChanged(original))
        val asked = cache.botChatsTaken
        val renamedChats = original.chats!!.toMutableList().apply {
            this[0] = this[0].copy(title = "Changed")
        }
        val renamed = original.copy(chats = renamedChats, updatedAt = 80.0)
        cache.applyBotAnswer(renamed)

        val page = BotChatsResult(chats = listOf(chat("o", 1)), before = null)
        val cursor = requireNotNull(original.chatCursor(archived = false))
        assertFalse(cache.appendBotChats(page, "b", archived = false, before = cursor, askedAt = asked))
        val current = cache.botChatsTaken
        assertTrue(cache.appendBotChats(page, "b", archived = false, before = cursor, askedAt = current))

        cache.applyBotSnapshot(original, askedAt = asked)
        cache.apply(HostEventMessage.BotChanged(original))
        assertEquals("Changed", cache.bots["b"]?.chats?.first()?.title)
        assertNotNull(cache.bots["b"]?.chat("o1"))

        cache.reconnected()
        cache.apply(HostEventMessage.BotChanged(original))
        assertEquals(original, cache.bots["b"])
    }

    @Test
    fun `same time uses descending ids and a disjoint window restarts`() {
        var bot = window(openTotal = 103)
        val cache = HostCache()
        cache.apply(HostEventMessage.BotChanged(bot))
        val older = chat("o", 1).copy(updatedAt = 2.0)
        val end = BotChatPage.Cursor(at = 2.0, id = "o1")
        val before = requireNotNull(bot.chatCursor(archived = false))
        val asked = cache.botChatsTaken
        assertTrue(
            cache.appendBotChats(
                BotChatsResult(chats = listOf(older), before = end),
                "b",
                archived = false,
                before = before,
                askedAt = asked,
            ),
        )
        cache.apply(HostEventMessage.BotChanged(bot))
        assertEquals(end, cache.bots["b"]?.chatCursor(archived = false))

        val fresh = BotChatPage.Cursor(at = 54.0, id = "o54")
        bot = bot.copy(
            chats = (54..103).map { chat("o", it) } + (2..21).map { chat("a", it) },
            chatPage = bot.chatPage!!.copy(open = BotChatPage.Mark(total = 103, before = fresh)),
            defaultChatId = "o103",
        )
        cache.apply(HostEventMessage.BotChanged(bot))
        assertEquals(fresh, cache.bots["b"]?.chatCursor(archived = false))
    }

    @Test
    fun `malformed chatPage decodes bot leniently and valid chatPage survives offline cache round trip`() {
        val baseJson = YuyuJson.encodeToString(window().copy(chatPage = null))
        val baseObj = YuyuJson.parseToJsonElement(baseJson) as JsonObject
        val malformedPayloads = listOf(
            "\"bad\"",
            "123",
            "[]",
            "{}",
            """{"open":{"total":-1,"before":null},"archived":{"total":0,"before":null},"removed":[]}""",
            """{"open":{"total":"50","before":null},"archived":{"total":0,"before":null},"removed":[]}""",
            """{"open":{"total":1.5,"before":null},"archived":{"total":0,"before":null},"removed":[]}""",
            """{"open":{"total":50,"before":{"at":"bad","id":"o2"}},"archived":{"total":0,"before":null},"removed":[]}""",
            """{"open":{"total":50,"before":{"at":2,"id":99}},"archived":{"total":0,"before":null},"removed":[]}""",
            """{"open":{"total":50,"before":"o2"},"archived":{"total":0,"before":null},"removed":[]}""",
            """{"open":{"total":50,"before":null},"archived":{"total":0,"before":null},"removed":[123]}""",
            """{"open":{"total":50,"before":null},"archived":{"total":0,"before":null}}""",
            "null",
        )
        for (rawPage in malformedPayloads) {
            val mutated = JsonObject(
                baseObj + ("chatPage" to YuyuJson.parseToJsonElement(rawPage)),
            )
            val decoded = YuyuJson.decodeFromString<BotView>(mutated.toString())
            assertEquals("b", decoded.id)
            assertNull(decoded.chatPage, "Expected null chatPage for malformed payload: $rawPage")
            assertEquals(50, decoded.openChatCount)
            assertEquals(20, decoded.archivedChatCount)
            assertNull(decoded.chatCursor(archived = false))
            assertNull(decoded.chatCursor(archived = true))
        }

        // Valid chatPage survives HostCache -> CachedLists -> JSON -> HostCache offline round-trip.
        val cache = HostCache()
        val bot = window(removed = listOf("gone-1"))
        cache.loadBots(BotList(bots = listOf(bot)))
        val wire = YuyuJson.encodeToString(cache.cached())
        val restored = HostCache()
        restored.loadCached(YuyuJson.decodeFromString(wire))
        val cachedBot = requireNotNull(restored.bots["b"])
        assertEquals(bot.chatPage, cachedBot.chatPage)
        assertEquals(51, cachedBot.openChatCount)
        assertEquals(21, cachedBot.archivedChatCount)
        assertEquals(BotChatPage.Cursor(at = 2.0, id = "o2"), cachedBot.chatCursor(archived = false))
    }

    @Test
    fun `rename archive restore and delete on older chats update counts and retain loaded pages`() {
        val initial = window(openTotal = 52, archivedTotal = 22)
        val cache = HostCache()
        cache.loadBots(BotList(bots = listOf(initial)))

        // Load both older open chats (o1, o0) and both older archived chats (a1, a0).
        val openCursor = requireNotNull(cache.bots["b"]?.chatCursor(archived = false))
        assertTrue(
            cache.appendBotChats(
                BotChatsResult(chats = listOf(chat("o", 1), chat("o", 0)), before = null),
                "b",
                archived = false,
                before = openCursor,
                askedAt = cache.botChatsTaken,
            ),
        )
        val archCursor = requireNotNull(cache.bots["b"]?.chatCursor(archived = true))
        assertTrue(
            cache.appendBotChats(
                BotChatsResult(chats = listOf(chat("a", 1), chat("a", 0)), before = null),
                "b",
                archived = true,
                before = archCursor,
                askedAt = cache.botChatsTaken,
            ),
        )
        assertEquals(52, cache.bots["b"]?.openChatCount)
        assertEquals(22, cache.bots["b"]?.archivedChatCount)

        // 1. Rename older open chat o1 (host bumps updatedAt so o1 enters the newest 50 window).
        val renamedO1 = chat("o", 1, title = "Renamed older").copy(updatedAt = 100.0)
        val afterRename = initial.copy(
            chats = (3..51).map { chat("o", it) } + renamedO1 + (2..21).map { chat("a", it) },
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = 52, before = BotChatPage.Cursor(at = 3.0, id = "o3")),
                archived = BotChatPage.Mark(total = 22, before = BotChatPage.Cursor(at = 2.0, id = "a2")),
                removed = emptyList(),
            ),
            updatedAt = 100.0,
        )
        cache.applyBotAnswer(afterRename)
        assertEquals("Renamed older", cache.bots["b"]?.chat("o1")?.title)
        assertEquals(52, cache.bots["b"]?.openChatCount)
        assertNotNull(cache.bots["b"]?.chat("o0"))
        assertNotNull(cache.bots["b"]?.chat("a0"))

        // 2. Archive older open chat o1 (moves from open to archived; open=51, archived=23).
        val archivedO1 = renamedO1.copy(archived = true, updatedAt = 110.0)
        val afterArchive = initial.copy(
            chats = (2..51).map { chat("o", it) } + (3..21).map { chat("a", it) } + archivedO1,
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = 51, before = BotChatPage.Cursor(at = 2.0, id = "o2")),
                archived = BotChatPage.Mark(total = 23, before = BotChatPage.Cursor(at = 3.0, id = "a3")),
                removed = emptyList(),
            ),
            updatedAt = 110.0,
        )
        cache.applyBotAnswer(afterArchive)
        assertEquals(51, cache.bots["b"]?.openChatCount)
        assertEquals(23, cache.bots["b"]?.archivedChatCount)
        assertEquals(true, cache.bots["b"]?.chat("o1")?.archived)
        assertNotNull(cache.bots["b"]?.chat("o0"))
        assertNotNull(cache.bots["b"]?.chat("a1"))
        assertNotNull(cache.bots["b"]?.chat("a0"))

        // 3. Restore older archived chat a1 (moves from archived to open; open=52, archived=22).
        val restoredA1 = chat("a", 1).copy(archived = false, updatedAt = 120.0)
        val afterRestore = initial.copy(
            chats = (3..51).map { chat("o", it) } + restoredA1 + (3..21).map { chat("a", it) } + archivedO1,
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = 52, before = BotChatPage.Cursor(at = 3.0, id = "o3")),
                archived = BotChatPage.Mark(total = 22, before = BotChatPage.Cursor(at = 3.0, id = "a3")),
                removed = emptyList(),
            ),
            updatedAt = 120.0,
        )
        cache.applyBotAnswer(afterRestore)
        assertEquals(52, cache.bots["b"]?.openChatCount)
        assertEquals(22, cache.bots["b"]?.archivedChatCount)
        assertEquals(false, cache.bots["b"]?.chat("a1")?.archived)
        assertNotNull(cache.bots["b"]?.chat("o0"))
        assertNotNull(cache.bots["b"]?.chat("a0"))

        // 4. Delete older open chat o0 (host lists o0 in removed; open=51, archived=22).
        val afterDelete = afterRestore.copy(
            chatPage = afterRestore.chatPage!!.copy(
                open = BotChatPage.Mark(total = 51, before = BotChatPage.Cursor(at = 3.0, id = "o3")),
                removed = listOf("o0"),
            ),
            updatedAt = 130.0,
        )
        cache.applyBotAnswer(afterDelete)
        assertEquals(51, cache.bots["b"]?.openChatCount)
        assertNull(cache.bots["b"]?.chat("o0"))
        assertNotNull(cache.bots["b"]?.chat("o2"))
        assertNotNull(cache.bots["b"]?.chat("a0"))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `botScreens settle bounds hung showBot, recovers after 60s timeout, and returns immediately on reply`() = runTest {
        val sent = mutableListOf<Pair<String?, String?>>()
        var hangOnCall: Int? = null
        var hungCancelled = false
        val channel = FixtureChannel().handle("bots.show") { params ->
            val callIndex = sent.size + 1
            sent += params.str("botId") to params.str("chatSessionId")
            if (callIndex == hangOnCall) {
                try {
                    CompletableDeferred<Unit>().await()
                } finally {
                    hungCancelled = true
                }
            }
            JsonNull
        }
        val botScope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(testScheduler))
        val screens = BotScreens(HostClient(channel), botScope)
        val screenA = UUID.randomUUID()
        val screenB = UUID.randomUUID()
        try {
            screens.reconnected()

            // 1. Normal reply: settle() returns without waiting extra time.
            val t0 = currentTime
            screens.appear(screenA, "b1", "s1")
            screens.settle()
            assertEquals(t0, currentTime)
            assertEquals(listOf("b1" to "s1"), sent)

            // 2. Hung showBot: settle() returns at the 3s limit without cancelling the in-flight RPC.
            hangOnCall = 2
            val t1 = currentTime
            screens.appear(screenA, "b2", "s2")
            screens.settle()
            assertEquals(t1 + BotScreens.DEFAULT_SETTLE_LIMIT_MS, currentTime)
            assertFalse(hungCancelled)
            assertEquals(listOf("b1" to "s1", "b2" to "s2"), sent)

            // After 60s the hung showBot times out and resets synced to Unknown so resumed() retries it.
            advanceTimeBy(BotScreens.SHOW_TIMEOUT_MS - BotScreens.DEFAULT_SETTLE_LIMIT_MS)
            runCurrent()
            assertTrue(hungCancelled)
            val t2 = currentTime
            screens.resumed()
            screens.settle()
            assertEquals(t2, currentTime)
            assertEquals(listOf("b1" to "s1", "b2" to "s2", "b2" to "s2"), sent)

            // 3. A queued page switch behind a hung showBot unblocks once the 60s timeout fires.
            hungCancelled = false
            hangOnCall = 4
            val t3 = currentTime
            screens.appear(screenB, "b3", "s3")
            screens.appear(screenB, "b4", "s4")
            screens.settle()
            assertEquals(t3 + BotScreens.DEFAULT_SETTLE_LIMIT_MS, currentTime)
            assertEquals(4, sent.size)
            advanceTimeBy(BotScreens.SHOW_TIMEOUT_MS - BotScreens.DEFAULT_SETTLE_LIMIT_MS)
            runCurrent()
            assertTrue(hungCancelled)
            assertEquals(listOf("b1" to "s1", "b2" to "s2", "b2" to "s2", "b3" to "s3", "b4" to "s4"), sent)
        } finally {
            botScope.cancel()
        }
    }
}
