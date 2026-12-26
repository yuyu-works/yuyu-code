package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ExtensionChangeEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class ExtensionChangeTest {
    @Test fun decodesExtensionInstall() {
        val entry = ThreadEntry.fromJson(Json.parseToJsonElement("""
            {"id":"e1","kind":"extension_change","action":"install","expiresAt":12345,
             "install":{"kind":"plugin","name":"lint","title":"Lint","sourceKind":"github",
                "sourceLabel":"github.com/example/lint","trust":"external","risk":"high",
                "runtimeTier":3,"version":"1.2.3"},
             "items":[],"outcome":null}
        """).jsonObject)
        val request = assertInstanceOf(ThreadRequest.ExtensionChange::class.java, entry.toPendingRequest())
        assertEquals("github.com/example/lint", request.entry.install?.sourceLabel)
        assertEquals("1.2.3", request.entry.install?.version)
        assertEquals(3, request.entry.install?.runtimeTier)
    }

    @Test fun switchOutcomes() {
        fun decode(extra: String) = ThreadEntry.fromJson(Json.parseToJsonElement("""
            {"id":"e2","kind":"extension_change","action":"switch","install":null,"expiresAt":12345,
             "items":[{"kind":"plugin","id":"p","title":"Lint","field":"enabled","from":false,"to":true},
                      {"kind":"theme","id":"t","title":"Nord","field":"theme","from":"Light","to":"Nord"}]
             $extra}
        """).jsonObject)

        val request = decode(""","outcome":null""").toPendingRequest() as ThreadRequest.ExtensionChange
        assertEquals(listOf("true", "Nord"), request.entry.items.map { it.to.content })
        val accepted = decode(""","outcome":null,"device":{"id":"d","name":"Phone"}""")
        assertInstanceOf(ThreadEntry.ExtensionChange::class.java, accepted)
        assertNull(accepted.toPendingRequest())
        for (kind in listOf("done", "declined", "expired", "ended", "failed")) {
            val settled = decode(""","outcome":{"kind":"$kind","undone":${kind == "done"},"message":"Error"}""")
                as ThreadEntry.ExtensionChange
            assertNull(settled.toPendingRequest())
            assertEquals(kind, settled.entry.outcome?.kind)
            assertEquals(kind == "done", settled.entry.outcome?.undone)
        }
        assertInstanceOf(ThreadEntry.Unsupported::class.java, decode(""))
    }

    @Test fun answersExtensionChange() = runTest {
        val channel = FixtureChannel().respondOk("market.answerExtensionChange")
        val client = HostClient(channel)
        for (decision in ExtensionChangeEntry.Decision.entries) {
            client.answerExtensionChange("s", "e1", decision)
            assertEquals("market.answerExtensionChange", channel.lastRequest?.method)
            val shownPart = if (decision == ExtensionChangeEntry.Decision.CONFIRM) ""","shown":["allowedTools"]""" else ""
            val expected = """{"sessionId":"s","entryId":"e1","decision":"${decision.rawValue}"$shownPart,"locale":"en"}"""
            assertEquals(Json.parseToJsonElement(expected), channel.lastRequest?.params)
        }
    }
}
