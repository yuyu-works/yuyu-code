package com.anzhiyu.yuyucode.kit.remote

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.jsonObj

class ListAnswersTest {

    private fun tag(hexChar: Char): String = hexChar.toString().repeat(64)

    private fun makeWelcome(
        features: List<String> = listOf(RESPONSE_STREAM_FEATURE, LIST_ETAG_FEATURE),
        listEpoch: JsonElement? = JsonPrimitive("11111111-2222-3333-4444-555555555555"),
        deviceId: String? = "dev-1",
        account: String? = "acct-1",
    ): Welcome {
        val map = LinkedHashMap<String, JsonElement>()
        map["type"] = JsonPrimitive("welcome")
        map["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
        map["host"] = jsonObj("name" to "Studio", "platform" to "darwin", "version" to "0.2.0")
        map["features"] = JsonArray(features.map { JsonPrimitive(it) })
        map["terminal"] = JsonPrimitive(true)
        map["addresses"] = JsonArray(emptyList())
        if (deviceId != null) {
            map["device"] = jsonObj("id" to deviceId, "name" to "Phone")
        }
        if (account != null) {
            map["account"] = JsonPrimitive(account)
        }
        if (listEpoch != null) {
            map["listEpoch"] = listEpoch
        }
        return checkNotNull(Welcome.fromJson(JsonObject(map)))
    }

    @Test
    fun `Welcome parses valid listEpoch, rejects invalid ones, and omits listEpoch from toString`() {
        val epoch = "epoch-secret-99887766"
        val valid = makeWelcome(listEpoch = JsonPrimitive(epoch))
        assertEquals(epoch, valid.listEpoch)
        assertFalse(epoch in valid.toString(), "Welcome.toString() must not expose listEpoch")

        assertNull(makeWelcome(listEpoch = JsonPrimitive("")).listEpoch)
        assertNull(makeWelcome(listEpoch = JsonPrimitive("a".repeat(65))).listEpoch)
        assertNull(makeWelcome(listEpoch = JsonPrimitive(12345)).listEpoch)
        assertNull(makeWelcome(listEpoch = JsonNull).listEpoch)
        assertNull(makeWelcome(listEpoch = null).listEpoch)
        assertEquals("a".repeat(64), makeWelcome(listEpoch = JsonPrimitive("a".repeat(64))).listEpoch)
    }

    @Test
    fun `Read toString never leaks etag or condition`() {
        val cache = ListAnswers()
        val etag = tag('a')
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        val first = checkNotNull(cache.begin("bots.list", jsonObj()))
        cache.save(first, etag, jsonObj("bots" to JsonArray(emptyList())))

        val second = checkNotNull(cache.begin("bots.list", jsonObj()))
        assertEquals(etag, second.condition)
        assertFalse(etag in second.toString(), "Read.toString() must not expose etag")
    }

    @Test
    fun `only the seven conditional list methods are enabled and require both feature and epoch`() {
        val cache = ListAnswers()
        assertFalse(cache.enabled)
        assertNull(cache.begin("bots.list", jsonObj()))

        // Missing listEpoch -> disabled
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome(listEpoch = null))
        assertFalse(cache.enabled)
        assertNull(cache.begin("bots.list", jsonObj()))

        // Missing list-etag feature -> disabled
        cache.welcome(
            "host-1",
            "dev-1",
            "local-1",
            "acct-1",
            "acct-1",
            makeWelcome(features = listOf(RESPONSE_STREAM_FEATURE)),
        )
        assertFalse(cache.enabled)
        assertNull(cache.begin("bots.list", jsonObj()))

        // Both present -> enabled for exactly the seven methods
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        assertTrue(cache.enabled)
        val allowed = listOf(
            "bots.list",
            "routines.list",
            "agents.list",
            "agents.options",
            "agentInbox.list",
            "artifacts.list",
            "usage.summary",
        )
        for (method in allowed) {
            val read = cache.begin(method, jsonObj())
            assertNotNull(read, "Expected $method to be conditional")
            assertEquals("", read!!.condition)
        }
        val excluded = listOf(
            "sessions.list",
            "sessions.snapshot",
            "projects.list",
            "tasks.list",
            "settings.get",
            "routines.update",
            "bots.listTargets",
        )
        for (method in excluded) {
            assertNull(cache.begin(method, jsonObj()), "Expected $method to be excluded")
        }
    }

    @Test
    fun `scope changes on host, device, account, epoch, or feature clear cache and invalidate in-flight reads`() {
        val cache = ListAnswers()
        val etag = tag('b')
        val value = jsonObj("routines" to JsonArray(emptyList()))

        fun seed(
            hostId: String = "host-1",
            deviceId: String? = "dev-1",
            localDeviceId: String? = "local-1",
            hostAccount: String? = "acct-1",
            clientAccount: String? = "acct-1",
            welcome: Welcome = makeWelcome(),
        ): ListAnswers.Read {
            cache.welcome(hostId, deviceId, localDeviceId, hostAccount, clientAccount, welcome)
            val r = checkNotNull(cache.begin("routines.list", jsonObj()))
            cache.save(r, etag, value)
            assertEquals(1, cache.cachedEntryCount)
            return checkNotNull(cache.begin("routines.list", jsonObj())).also {
                assertEquals(etag, it.condition)
            }
        }

        // Same welcome preserves cache
        val sameRead = seed()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        assertTrue(cache.current(sameRead))
        assertSame(value, cache.restore(sameRead, etag))

        // Different hostId clears
        val staleHost = seed()
        cache.welcome("host-2", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleHost))
        assertNull(cache.restore(staleHost, etag))

        // Different deviceId clears
        val staleDevice = seed()
        cache.welcome("host-1", "dev-2", "local-1", "acct-1", "acct-1", makeWelcome(deviceId = "dev-2"))
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleDevice))

        // Different localDeviceId clears
        val staleLocalDevice = seed()
        cache.welcome("host-1", "dev-1", "local-2", "acct-1", "acct-1", makeWelcome())
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleLocalDevice))

        // Different hostAccount clears
        val staleHostAcct = seed()
        cache.welcome("host-1", "dev-1", "local-1", "acct-2", "acct-1", makeWelcome(account = "acct-2"))
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleHostAcct))

        // Different clientAccount clears
        val staleClientAcct = seed()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-2", makeWelcome())
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleClientAcct))

        // Different listEpoch clears and blocks stale save
        val staleEpoch = seed()
        cache.welcome(
            "host-1",
            "dev-1",
            "local-1",
            "acct-1",
            "acct-1",
            makeWelcome(listEpoch = JsonPrimitive("epoch-2")),
        )
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleEpoch))
        cache.save(staleEpoch, etag, value)
        assertEquals(0, cache.cachedEntryCount)

        // Missing list-etag disables and clears
        val staleFeature = seed()
        cache.welcome(
            "host-1",
            "dev-1",
            "local-1",
            "acct-1",
            "acct-1",
            makeWelcome(features = listOf(RESPONSE_STREAM_FEATURE)),
        )
        assertFalse(cache.enabled)
        assertEquals(0, cache.cachedEntryCount)
        assertFalse(cache.current(staleFeature))
    }

    @Test
    fun `canonical params share key regardless of key order while distinguishing different params`() {
        val cache = ListAnswers()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())

        val paramsA = buildJsonObject {
            put("scope", "computer")
            put("from", 100.0)
            put("nested", buildJsonObject {
                put("z", 1)
                put("a", 2)
            })
        }
        val paramsB = buildJsonObject {
            put("nested", buildJsonObject {
                put("a", 2)
                put("z", 1)
            })
            put("from", 100.0)
            put("scope", "computer")
        }
        val paramsOther = buildJsonObject {
            put("scope", "computer")
            put("from", 200.0)
        }
        val tagA = tag('c')
        val valueA = jsonObj("days" to JsonArray(emptyList()))

        val r1 = checkNotNull(cache.begin("usage.summary", paramsA))
        cache.save(r1, tagA, valueA)

        // Reordered keys match the exact same cache entry
        val r2 = checkNotNull(cache.begin("usage.summary", paramsB))
        assertEquals(tagA, r2.condition)
        assertSame(valueA, cache.restore(r2, tagA))

        // Different param values or JsonNull vs {} are isolated
        assertEquals("", checkNotNull(cache.begin("usage.summary", paramsOther)).condition)
        assertEquals("", checkNotNull(cache.begin("usage.summary", JsonNull)).condition)
        assertEquals("", checkNotNull(cache.begin("artifacts.list", jsonObj("deleted" to true))).condition)
    }

    @Test
    fun `restore requires all three tags to match and rejects invalid etags`() {
        val cache = ListAnswers()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        val value = jsonObj("items" to JsonArray(emptyList()))

        // Invalid etags are never saved
        val r0 = checkNotNull(cache.begin("agentInbox.list", jsonObj()))
        for (bad in listOf(null, "", "A".repeat(64), "a".repeat(63), "a".repeat(65), "g".repeat(64))) {
            cache.save(r0, bad, value)
            assertEquals(0, cache.cachedEntryCount)
        }

        // Valid etag saved
        val tag1 = tag('1')
        val tag2 = tag('2')
        cache.save(r0, tag1, value)
        assertEquals(1, cache.cachedEntryCount)

        // First read with empty condition cannot restore even if reply sends tag1
        assertNull(cache.restore(r0, tag1))

        val r1 = checkNotNull(cache.begin("agentInbox.list", jsonObj()))
        assertEquals(tag1, r1.condition)
        // Wrong reply tag -> null
        assertNull(cache.restore(r1, tag2))
        assertNull(cache.restore(r1, null))
        assertNull(cache.restore(r1, ""))
        // Matching all three -> returns same immutable JsonElement instance
        assertSame(value, cache.restore(r1, tag1))

        // If a newer save updates entry to tag2, r1 (which sent tag1) cannot restore with tag1 or tag2
        val r2 = checkNotNull(cache.begin("agentInbox.list", jsonObj()))
        cache.save(r2, tag2, jsonObj("items" to JsonArray(listOf(JsonPrimitive("new")))))
        assertNull(cache.restore(r1, tag1))
        assertNull(cache.restore(r1, tag2))
    }

    @Test
    fun `evicts least recently used entries over 4 MiB and drops oversized entries`() {
        val cache = ListAnswers()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())

        val size1600k = 1_600_000
        val payloadA = jsonObj("p" to "a")
        val payloadB = jsonObj("p" to "b")
        val payloadC = jsonObj("p" to "c")
        val tagA = tag('a')
        val tagB = tag('b')
        val tagC = tag('c')

        val rA = checkNotNull(cache.begin("usage.summary", jsonObj("page" to 1)))
        cache.save(rA, tagA, payloadA, rawBytesSize = size1600k)
        val rB = checkNotNull(cache.begin("usage.summary", jsonObj("page" to 2)))
        cache.save(rB, tagB, payloadB, rawBytesSize = size1600k)
        assertEquals(2, cache.cachedEntryCount)

        // Touch A so B becomes least recently used
        val touchA = checkNotNull(cache.begin("usage.summary", jsonObj("page" to 1)))
        assertEquals(tagA, touchA.condition)
        assertSame(payloadA, cache.restore(touchA, tagA))

        // Adding C (~1.6 MiB) pushes total past 4 MiB -> evicts B, keeps A and C
        val rC = checkNotNull(cache.begin("usage.summary", jsonObj("page" to 3)))
        cache.save(rC, tagC, payloadC, rawBytesSize = size1600k)
        assertEquals(2, cache.cachedEntryCount)
        assertTrue(cache.cachedBytes <= ListAnswers.LIMIT_BYTES)
        assertEquals(tagA, checkNotNull(cache.begin("usage.summary", jsonObj("page" to 1))).condition)
        assertEquals("", checkNotNull(cache.begin("usage.summary", jsonObj("page" to 2))).condition)
        assertEquals(tagC, checkNotNull(cache.begin("usage.summary", jsonObj("page" to 3))).condition)

        // Oversized update (> 4 MiB) for existing key A removes stale A without evicting C
        val rBigA = checkNotNull(cache.begin("usage.summary", jsonObj("page" to 1)))
        cache.save(rBigA, tag('d'), payloadA, rawBytesSize = ListAnswers.LIMIT_BYTES + 1)
        assertEquals("", checkNotNull(cache.begin("usage.summary", jsonObj("page" to 1))).condition)
        assertEquals(tagC, checkNotNull(cache.begin("usage.summary", jsonObj("page" to 3))).condition)
    }

    @Test
    fun `trimMemory frees entries without invalidating in-flight generation while clear invalidates`() {
        val cache = ListAnswers()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        val tag1 = tag('1')
        val value = jsonObj("ok" to true)

        val r0 = checkNotNull(cache.begin("bots.list", jsonObj()))
        cache.save(r0, tag1, value)
        val inFlight = checkNotNull(cache.begin("bots.list", jsonObj()))

        cache.trimMemory()
        assertEquals(0, cache.cachedEntryCount)
        assertEquals(0, cache.cachedBytes)
        // Same generation -> caller can retry unconditionally once
        assertTrue(cache.current(inFlight))
        assertNull(cache.restore(inFlight, tag1))

        cache.clear()
        // New generation -> cannot retry across account/security clear
        assertFalse(cache.current(inFlight))
    }

    @Test
    fun `out-of-order older read does not overwrite newer saved cache entry`() {
        val cache = ListAnswers()
        cache.welcome("host-1", "dev-1", "local-1", "acct-1", "acct-1", makeWelcome())
        val older = checkNotNull(cache.begin("routines.list", jsonObj()))
        val newer = checkNotNull(cache.begin("routines.list", jsonObj()))

        val newVal = jsonObj("version" to "new")
        val oldVal = jsonObj("version" to "old")
        cache.save(newer, tag('2'), newVal)
        cache.save(older, tag('1'), oldVal)

        val check = checkNotNull(cache.begin("routines.list", jsonObj()))
        assertEquals(tag('2'), check.condition)
        assertSame(newVal, cache.restore(check, tag('2')))
    }

    @Test
    fun `jsonUtf8ByteSize matches exact serialized UTF-8 byte count`() {
        val sample = buildJsonObject {
            put("ascii", "hello world")
            put("cjk", "定时任务与作品清单")
            put("emoji", "🚀✨")
            put("escapes", "line1\n\"quoted\"\\slash\t\u0007")
            put("nums", JsonArray(listOf(JsonPrimitive(0), JsonPrimitive(1234567890L), JsonPrimitive(true), JsonNull)))
            put("emptyObj", JsonObject(emptyMap()))
            put("emptyArr", JsonArray(emptyList()))
        }
        val expected = YuyuJson.encodeToString(JsonElement.serializer(), sample).toByteArray(Charsets.UTF_8).size.toLong()
        assertEquals(expected, ListAnswers.jsonUtf8ByteSize(sample))
    }
}
