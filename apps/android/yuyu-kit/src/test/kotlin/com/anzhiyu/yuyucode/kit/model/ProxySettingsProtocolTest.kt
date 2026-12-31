package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class ProxySettingsProtocolTest {

    @Test
    fun `Proxy decodes and encodes off, custom with applyToBrowser, non-boolean flags, and unknown modes`() {
        val off = ModelJson.decodeFromJsonElement<HostSettings.Proxy>(
            YuyuJson.parseToJsonElement("""{"mode":"off"}"""),
        )
        assertEquals(HostSettings.Proxy.Off, off)
        val encodedOff = ModelJson.encodeToJsonElement<HostSettings.Proxy>(off) as JsonObject
        assertEquals(setOf("mode"), encodedOff.keys)
        assertEquals(JsonPrimitive("off"), encodedOff["mode"])

        val withBrowser = ModelJson.decodeFromJsonElement<HostSettings.Proxy>(
            YuyuJson.parseToJsonElement(
                """{"mode":"custom","url":"http://proxy:8080","noProxy":"localhost","applyToBrowser":true}""",
            ),
        )
        assertEquals(
            HostSettings.Proxy.Custom(url = "http://proxy:8080", noProxy = "localhost", applyToBrowser = true),
            withBrowser,
        )
        val encodedWithBrowser = ModelJson.encodeToJsonElement<HostSettings.Proxy>(withBrowser) as JsonObject
        assertEquals(JsonPrimitive(true), encodedWithBrowser["applyToBrowser"])

        val withoutBrowser = ModelJson.decodeFromJsonElement<HostSettings.Proxy>(
            YuyuJson.parseToJsonElement(
                """{"mode":"custom","url":"http://proxy:8080","noProxy":"localhost"}""",
            ),
        )
        assertEquals(
            HostSettings.Proxy.Custom(url = "http://proxy:8080", noProxy = "localhost", applyToBrowser = false),
            withoutBrowser,
        )
        val encodedWithoutBrowser = ModelJson.encodeToJsonElement<HostSettings.Proxy>(withoutBrowser) as JsonObject
        assertFalse(encodedWithoutBrowser.containsKey("applyToBrowser"))

        for (rawFlag in listOf("\"true\"", "1", "null", "{}")) {
            val decoded = ModelJson.decodeFromJsonElement<HostSettings.Proxy>(
                YuyuJson.parseToJsonElement(
                    """{"mode":"custom","url":"http://proxy:8080","noProxy":"","applyToBrowser":$rawFlag}""",
                ),
            ) as HostSettings.Proxy.Custom
            assertFalse(decoded.applyToBrowser, "Non-boolean applyToBrowser=$rawFlag should decode as false")
        }

        val unknown = ModelJson.decodeFromJsonElement<HostSettings.Proxy>(
            YuyuJson.parseToJsonElement("""{"mode":"future"}"""),
        )
        assertEquals(HostSettings.Proxy.Environment, unknown)
    }

    @Test
    fun `HostSettingsPatch proxy writes off and conditional applyToBrowser`() {
        val offPatch = HostSettingsPatch().proxy(HostSettings.Proxy.Off).json["proxy"] as JsonObject
        assertEquals(setOf("mode"), offPatch.keys)
        assertEquals(JsonPrimitive("off"), offPatch["mode"])

        val plainCustom = HostSettingsPatch()
            .proxy(HostSettings.Proxy.Custom(url = "http://proxy:8080", noProxy = "localhost"))
            .json["proxy"] as JsonObject
        assertEquals(JsonPrimitive("custom"), plainCustom["mode"])
        assertEquals(JsonPrimitive("http://proxy:8080"), plainCustom["url"])
        assertEquals(JsonPrimitive("localhost"), plainCustom["noProxy"])
        assertNull(plainCustom["applyToBrowser"])

        val browserCustom = HostSettingsPatch()
            .proxy(HostSettings.Proxy.Custom(url = "http://proxy:8080", noProxy = "localhost", applyToBrowser = true))
            .json["proxy"] as JsonObject
        assertTrue((browserCustom["applyToBrowser"] as JsonPrimitive).content == "true")
        assertFalse((browserCustom["applyToBrowser"] as JsonPrimitive).isString)
    }
}
