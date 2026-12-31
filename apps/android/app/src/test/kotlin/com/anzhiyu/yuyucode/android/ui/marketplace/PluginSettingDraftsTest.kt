package com.anzhiyu.yuyucode.android.ui.marketplace

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.PluginContents
import com.anzhiyu.yuyucode.kit.model.PluginSetting
import com.anzhiyu.yuyucode.kit.model.PluginSource
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PluginSettingDraftsTest {
    private val token = PluginSetting("token", "secret", "Token")
    private val label = PluginSetting("label", "string", "Label", default = JsonPrimitive("default"))
    private val plugin = InstalledYuyuPlugin(
        id = "p1", source = PluginSource.Local("demo"), secretsSet = listOf(token.key),
        contents = PluginContents(name = "demo", settings = listOf(token, label)),
    )
    private val drafts = PluginSettingDrafts()
    private val calls = mutableListOf<Pair<String, JsonObject>>()
    private var beforeReply: () -> Unit = {}
    private val client = HostClient(object : HostChannel {
        override val events: Flow<HostEvent> = emptyFlow()

        override suspend fun request(method: String, params: JsonObject): JsonElement {
            calls += method to params
            beforeReply()
            return Json.parseToJsonElement(
                """{"id":"p1","source":{"kind":"local","path":"demo"},"contents":{"name":"demo"}}""",
            )
        }
    })

    @Test
    fun `a blank secret cannot send a deletion even if save is invoked`() = runTest {
        assertFalse(drafts.canSave(token))
        assertNull(drafts.save(client, plugin, token) { error("Unexpected failure") })
        for (blank in listOf("", "  \t ")) {
            drafts.edits[token.key] = blank
            assertFalse(drafts.canSave(token))
            assertNull(drafts.save(client, plugin, token) { error("Unexpected failure") })
        }
        assertTrue(calls.isEmpty())
    }

    @Test
    fun `only the saved secret is removed and its wire value is trimmed`() = runTest {
        drafts.edits[token.key] = "  replacement  "
        drafts.edits[label.key] = "pending"
        assertTrue(drafts.canSave(token))
        drafts.save(client, plugin, token) { error("Unexpected failure") }
        assertEquals("plugins.setSecret", calls.single().first)
        val expected = Json.parseToJsonElement("""{"pluginId":"p1","key":"token","value":"replacement"}""")
        assertEquals(expected, calls.single().second)
        assertEquals(mapOf("label" to "pending"), drafts.edits)
    }

    @Test
    fun `editing a secret before the reply keeps the newer draft`() = runTest {
        drafts.edits[token.key] = "first"
        beforeReply = { drafts.edits[token.key] = "second" }
        drafts.save(client, plugin, token) { error("Unexpected failure") }
        assertEquals(JsonPrimitive("first"), calls.single().second["value"])
        assertEquals("second", drafts.value(plugin, token))
    }

    @Test
    fun `a refused secret stays editable and is masked in the error`() = runTest {
        drafts.edits[token.key] = "  a.b  "
        beforeReply = { throw HostRpcException("internal", "Rejected a.b and a.b") }
        var reason: String? = null
        assertNull(drafts.save(client, plugin, token) { reason = it })
        assertEquals("Rejected •••• and ••••", reason)
        assertEquals("  a.b  ", drafts.value(plugin, token))
    }

    @Test
    fun `saving empty text sends a string and releases the draft to follow the host`() = runTest {
        drafts.edits[label.key] = ""
        assertTrue(drafts.canSave(label))
        drafts.save(client, plugin, label) { error("Unexpected failure") }
        assertEquals("plugins.setSetting", calls.single().first)
        assertEquals(JsonPrimitive(""), calls.single().second["value"])
        assertTrue(drafts.edits.isEmpty())
        val refreshed = plugin.copy(values = mapOf("label" to JsonPrimitive("updated")))
        assertEquals("updated", drafts.value(refreshed, label))
    }

    @Test
    fun `refresh keeps edits but changing computers or plugins drops them`() = runTest {
        var host by mutableStateOf("one")
        var current by mutableStateOf(plugin)
        lateinit var form: PluginSettingDrafts
        withComposition(content = {
            form = rememberPluginSettingDrafts(host, current)
        }) { pumpFrame ->
            assertEquals("default", form.value(current, label))
            form.edits[token.key] = "pending"
            current = current.copy(values = mapOf("label" to JsonPrimitive("from host")))
            pumpFrame()
            assertEquals("pending", form.value(current, token))
            assertEquals("from host", form.value(current, label))
            form.edits[label.key] = "mine"
            current = current.copy(values = mapOf("label" to JsonPrimitive("changed")))
            pumpFrame()
            assertEquals("mine", form.value(current, label))
            host = "two"
            pumpFrame()
            assertTrue(form.edits.isEmpty())
            form.edits[token.key] = "another"
            current = current.copy(id = "p2")
            pumpFrame()
            assertTrue(form.edits.isEmpty())
        }
    }
}
