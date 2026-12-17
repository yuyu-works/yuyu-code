package com.anzhiyu.yuyucode.kit.core

import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.CanvasDocument
import com.anzhiyu.yuyucode.kit.remote.Base64Url

/** 验证 RemoteChannel 流式 `$bytes` 对象与 Base64 字符串的统一解码，以及 canvas.json 完整解析。 */
class BytesDecodingTest {

    @Test
    fun `解码 RemoteChannel 流式回填的 Base64Url 对象并解析 canvas json`() {
        val canvasJson = """
            {
              "canvases": [{"id": "main", "name": "设计方案"}],
              "pages": [
                {"id": "p1", "canvas": "main", "name": "首页", "file": "01-home.html", "x": 0, "y": 0, "width": 390, "height": 844}
              ],
              "notes": [
                {"id": "n1", "canvas": "main", "kind": "sticky", "x": 420, "y": 0, "width": 220, "text": "备注", "color": "yellow"}
              ]
            }
        """.trimIndent()
        val rawBytes = canvasJson.toByteArray(Charsets.UTF_8)
        val rpcResult = JsonObject(
            mapOf(
                "bytes" to JsonObject(
                    mapOf(
                        "\$bytes" to JsonPrimitive(Base64Url.encode(rawBytes)),
                        "size" to JsonPrimitive(rawBytes.size),
                    ),
                ),
            ),
        )

        val decoded = rpcResult.bytes("bytes")
        assertNotNull(decoded)
        val doc = CanvasDocument.parse(String(decoded!!, Charsets.UTF_8))
        assertEquals(1, doc.canvases.size)
        assertEquals(1, doc.pages.size)
        assertEquals("01-home.html", doc.pages.first().file)
        assertEquals(1, doc.notes.size)
    }

    @Test
    fun `兼容标准 Base64 字符串与 Node Buffer JSON`() {
        val sample = "hello-kettu-binary-🎉".toByteArray(Charsets.UTF_8)
        val std = JsonObject(mapOf("bytes" to JsonPrimitive(Base64.getEncoder().encodeToString(sample))))
        assertEquals("hello-kettu-binary-🎉", String(std.bytes("bytes")!!, Charsets.UTF_8))

        val nodeBuf = JsonObject(
            mapOf(
                "bytes" to JsonObject(
                    mapOf(
                        "type" to JsonPrimitive("Buffer"),
                        "data" to JsonArray(sample.map { JsonPrimitive(it.toInt() and 0xff) }),
                    ),
                ),
            ),
        )
        assertEquals("hello-kettu-binary-🎉", String(nodeBuf.bytes("bytes")!!, Charsets.UTF_8))
    }
}
