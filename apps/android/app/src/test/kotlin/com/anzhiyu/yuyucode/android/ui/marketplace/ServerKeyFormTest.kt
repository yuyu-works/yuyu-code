package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import com.anzhiyu.yuyucode.kit.model.McpSpec
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ServerKeyFormTest {
    private fun server(
        url: String,
        input: String = "Authorization",
        description: String = "",
        prefix: String = "",
        secret: Boolean = true,
        required: Boolean = false,
    ) = MarketServer(
        id = "service", name = "service", title = "Service", source = "manual",
        spec = McpSpec(Json.parseToJsonElement(
            """{"type":"http","url":"$url","headers":[{"input":true,"secret":$secret,"required":$required,
                "name":"$input","description":"$description","prefix":"$prefix"}]}""",
        )),
    )

    private val opened = server("https://old.example")
    private val original = MarketSettings(mcp = listOf(opened), mcpKeyTargetVersions = mapOf("service" to "old"))
    private val moved = server("https://user@new.example:8443/path?query=private")
    private val latest = MarketSettings(mcp = listOf(moved), mcpKeyTargetVersions = mapOf("service" to "new"))

    private fun withHeaders(vararg names: String): MarketServer {
        val headers = names.joinToString { """{"input":true,"secret":true,"name":"$it"}""" }
        return opened.copy(spec = McpSpec(Json.parseToJsonElement(
            """{"type":"http","url":"https://old.example","headers":[$headers]}""",
        )))
    }

    private suspend fun assertNeedsReopen(replacement: MarketSettings, before: MarketServer = opened) {
        val form = ServerKeyForm(before, "old")
        form.drafts["Authorization"] = "sample"
        var sends = 0
        var refreshed: MarketSettings? = null
        suspend fun save() = form.save(
            send = { _, _ ->
                sends++
                emptyMap()
            },
            refresh = { replacement },
            onTargetChanged = { refreshed = it },
        )
        val result = save()
        assertEquals(0, sends)
        assertNull(result)
        assertTrue(refreshed === replacement)
        assertNotNull(form.review)
        assertNull(form.review?.nextVersion)
        form.confirm()
        assertFalse(form.canSave)
        assertTrue(form.drafts["Authorization"] == "sample")
        assertNull(save())
        assertEquals(0, sends)
    }

    @Test
    fun `a secret flag change blocks the first save at the same version and address`() = runTest {
        val changed = server("https://old.example", secret = false)
        assertNeedsReopen(original.copy(mcp = listOf(changed)))
        assertNeedsReopen(original, before = changed)
        assertTrue(ServerKeyForm(changed, "old").drafts.isEmpty())
    }

    @Test
    fun `required and prefix changes each block the first save`() = runTest {
        assertNeedsReopen(original.copy(mcp = listOf(server("https://old.example", required = true))))
        assertNeedsReopen(original.copy(mcp = listOf(server("https://old.example", prefix = "Prefix "))))
    }

    @Test
    fun `reordering the same fields requires reopening`() = runTest {
        assertNeedsReopen(
            original.copy(mcp = listOf(withHeaders("X-Key", "Authorization"))),
            before = withHeaders("Authorization", "X-Key"),
        )
    }

    @Test
    fun `a removed server blocks the first save`() = runTest {
        assertNeedsReopen(MarketSettings())
    }

    @Test
    fun `a header cannot become an environment variable with the same name`() = runTest {
        val local = opened.copy(spec = McpSpec(Json.parseToJsonElement(
            """{"type":"stdio","command":"example","env":[{"input":true,"secret":true,"name":"Authorization"}]}""",
        )))
        assertNeedsReopen(original.copy(mcp = listOf(local)), before = withHeaders("Authorization"))
    }

    @Test
    fun `a description change alone allows a single write after refreshing`() = runTest {
        val form = ServerKeyForm(opened, "old")
        form.drafts["Authorization"] = "sample"
        val steps = mutableListOf<String>()
        form.save(
            send = { _, version ->
                steps += "write"
                assertEquals("old", version)
                emptyMap()
            },
            refresh = {
                steps += "read"
                original.copy(mcp = listOf(server("https://old.example", description = "Updated help")))
            },
        )
        assertEquals(listOf("read", "write"), steps)
    }

    @Test
    fun `a failed refresh keeps the draft for a separate retry`() = runTest {
        val form = ServerKeyForm(opened, "old")
        form.drafts["Authorization"] = "sample"
        var reads = 0
        var sends = 0
        suspend fun save() = form.save(
            send = { values, _ ->
                sends++
                assertTrue(values["Authorization"] == "sample")
                emptyMap()
            },
            refresh = {
                reads++
                if (reads == 1) error("Offline")
                original
            },
        )
        assertNull(save())
        assertEquals(0, sends)
        assertNotNull(form.error)
        assertTrue(form.canSave)
        assertNotNull(save())
        assertEquals(2, reads)
        assertEquals(1, sends)
        assertNull(form.error)
    }

    @Test
    fun `a computer without target versions accepts unchanged fields`() = runTest {
        val form = ServerKeyForm(opened, null)
        form.drafts["Authorization"] = "sample"
        val sent = mutableListOf<String?>()
        form.save(
            send = { _, version ->
                sent += version
                emptyMap()
            },
            refresh = { MarketSettings(mcp = listOf(opened)) },
        )
        assertEquals(listOf<String?>(null), sent)
    }

    @Test
    fun `switching computers during refresh cancels the write even for matching settings`() = runTest {
        val form = ServerKeyForm(opened, "old")
        form.drafts["Authorization"] = "sample"
        val response = CompletableDeferred<MarketSettings>()
        var computer = "first"
        var sends = 0
        val saving = async(start = CoroutineStart.UNDISPATCHED) {
            form.save(
                send = { _, _ ->
                    sends++
                    emptyMap()
                },
                refresh = { response.await() },
                isCurrent = { computer == "first" },
            )
        }
        assertTrue(form.busy)
        computer = "second"
        response.complete(original)
        assertNull(saving.await())
        assertEquals(0, sends)
        assertFalse(form.busy)
    }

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
            refresh = { if (sends.isEmpty()) original else latest },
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
    fun `a version or address change requires review even with updated help text`() = runTest {
        val updated = server("https://new.example", description = "Updated help")
        for (replacement in listOf(
            original.copy(mcp = listOf(moved)),
            latest.copy(mcp = listOf(opened)),
            latest.copy(mcp = listOf(updated)),
        )) {
            val form = ServerKeyForm(opened, "old")
            form.drafts["Authorization"] = "sample"
            val sent = mutableListOf<String?>()
            suspend fun save() = form.save(
                send = { values, version ->
                    sent += version
                    assertTrue(values["Authorization"] == "sample")
                    mapOf("service" to listOf("Authorization"))
                },
                refresh = { replacement },
            )
            assertNull(save())
            assertFalse(form.canSave)
            form.confirm()
            assertTrue(sent.isEmpty())
            assertEquals(listOf("Authorization"), save()?.get("service"))
            assertEquals(listOf(replacement.mcpKeyTargetVersions["service"]), sent)
        }
    }

    @Test
    fun `missing targets and changed inputs cannot inherit the draft`() = runTest {
        for (replacement in listOf(
            latest.copy(mcp = listOf(moved.copy(id = "other"))),
            latest.copy(mcp = listOf(server("https://new.example", "Another"))),
            latest.copy(mcp = listOf(server("https://new.example", prefix = "Basic "))),
            latest.copy(mcpKeyTargetVersions = emptyMap()),
        )) assertNeedsReopen(replacement)
    }

    @Test
    fun `saving another key omits a field typed and then erased`() = runTest {
        val server = withHeaders("Authorization", "X-Key")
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
            refresh = { original.copy(mcp = listOf(server)) },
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
