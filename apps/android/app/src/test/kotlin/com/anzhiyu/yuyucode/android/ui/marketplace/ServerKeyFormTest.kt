package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ServerKeyFormTest {
    private fun server(
        url: String,
        input: String = "Authorization",
        description: String = "",
        prefix: String = "",
    ) = MarketServer(
        id = "service", name = "service", title = "Service", source = "manual",
        spec = McpSpec(Json.parseToJsonElement(
            """{"type":"http","url":"$url","headers":[{"input":true,"secret":true,"name":"$input","description":"$description","prefix":"$prefix"}]}""",
        )),
    )

    private val opened = server("https://old.example")
    private val moved = server("https://user@new.example:8443/path?query=private")
    private val latest = MarketSettings(mcp = listOf(moved), mcpKeyTargetVersions = mapOf("service" to "new"))

    @Test
    fun `a refused draft survives refresh and needs a review then a separate save`() = runTest {
        val form = ServerKeyForm(opened, "old")
        form.drafts["Authorization"] = "sample"
        val sends = mutableListOf<String?>()
        suspend fun save() = form.save(
            send = { values, version ->
                sends += version
                assertTrue(values["Authorization"] == "sample")
                if (version == "old") throw HostRpcException("invalid_params", "changed")
                mapOf("service" to listOf("Authorization"))
            },
            refresh = { latest },
        )

        assertNull(save())
        assertTrue(form.drafts["Authorization"] == "sample")
        assertEquals("https://new.example:8443", form.review?.origin)
        assertFalse(form.canSave)
        assertNull(save())
        form.confirm()
        assertTrue(form.canSave)
        assertEquals(listOf("old"), sends)
        assertEquals(listOf("Authorization"), save()?.get("service"))
        assertEquals(listOf("old", "new"), sends)
    }

    @Test
    fun `changing help text preserves the binding but changing address still requires review`() = runTest {
        val form = ServerKeyForm(opened, "old")
        form.drafts["Authorization"] = "sample"
        val updated = server("https://new.example", description = "Updated help")
        val sent = mutableListOf<String?>()
        suspend fun save() = form.save(
            send = { values, version ->
                sent += version
                assertTrue(values["Authorization"] == "sample")
                if (version == "old") throw HostRpcException("invalid_params", "changed")
                mapOf("service" to listOf("Authorization"))
            },
            refresh = { latest.copy(mcp = listOf(updated)) },
        )
        assertNull(save())
        assertEquals("new", form.review?.nextVersion)
        assertFalse(form.canSave)
        form.confirm()
        assertEquals(listOf("old"), sent)
        assertEquals(listOf("Authorization"), save()?.get("service"))
        assertEquals(listOf("old", "new"), sent)
    }

    @Test
    fun `missing targets and changed inputs cannot inherit the draft`() = runTest {
        for (replacement in listOf(
            latest.copy(mcp = listOf(moved.copy(id = "other"))),
            latest.copy(mcp = listOf(server("https://new.example", "Another"))),
            latest.copy(mcp = listOf(server("https://new.example", prefix = "Basic "))),
            latest.copy(mcpKeyTargetVersions = emptyMap()),
        )) {
            val form = ServerKeyForm(opened, "old")
            form.drafts["Authorization"] = "sample"
            form.save(
                send = { _, _ -> throw HostRpcException("invalid_params", "changed") },
                refresh = { replacement },
            )
            form.confirm()
            assertFalse(form.canSave)
            assertTrue(form.drafts["Authorization"] == "sample")
        }
    }

    @Test
    fun `saving another key omits a field typed and then erased`() = runTest {
        val server = opened.copy(spec = McpSpec(Json.parseToJsonElement(
            """{"type":"http","url":"https://old.example","headers":[
                {"input":true,"secret":true,"name":"Authorization"},
                {"input":true,"secret":true,"name":"X-Key"}]}""",
        )))
        val form = ServerKeyForm(server, "old")
        form.drafts["Authorization"] = "temporary"
        form.drafts["Authorization"] = ""
        form.drafts["X-Key"] = "  replacement  "
        assertTrue(form.canSave)
        val sent = mutableListOf<Map<String, String?>>()
        form.save(
            send = { values, _ ->
                sent.add(values)
                emptyMap()
            },
            refresh = { error("Unexpected refresh") },
        )
        assertEquals(listOf(mapOf("X-Key" to "replacement")), sent)
    }

    @Test
    fun `empty and whitespace drafts disable save and send nothing`() = runTest {
        val form = ServerKeyForm(opened, "old")
        var sends = 0
        for (blank in listOf("", "  \t ")) {
            form.drafts["Authorization"] = blank
            assertFalse(form.canSave)
            assertNull(form.save(
                send = { _, _ ->
                    sends++
                    emptyMap()
                },
                refresh = { error("Unexpected refresh") },
            ))
        }
        assertEquals(0, sends)
    }
}
