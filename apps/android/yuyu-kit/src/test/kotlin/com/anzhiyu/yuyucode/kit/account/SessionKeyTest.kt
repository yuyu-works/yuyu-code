package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.util.Base64
import java.util.UUID

class SessionKeyTest {
    private fun hex(text: String) = text.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    /** `session-proof.json` is the company server's own file. */
    @Test
    fun `signs byte for byte as the server checks it`() {
        val file = YuyuJson.parseToJsonElement(
            checkNotNull(javaClass.getResource("/session-proof.json")).readText(),
        ).jsonObject
        val key = checkNotNull(SessionKey.fromStore(Base64.getEncoder().encodeToString(hex(file.str("seed")!!))))
        assertEquals(file.str("bind_pk"), key.boundKey)
        assertEquals(file.str("bind_pk_sha256"), key.fingerprint)
        val vectors = file.getValue("vectors").jsonArray
        assertEquals(listOf("exchange", "refresh"), vectors.map { it.str("name") })
        for (vector in vectors) {
            val body = vector.str("body")!!.toByteArray()
            assertEquals(vector.str("body_sha256"), CryptoPrimitives.sha256(body).joinToString("") { "%02x".format(it) })
            val proof = key.proof(
                instanceId = UUID.fromString(file.str("instance_id")),
                path = vector.str("path")!!,
                body = body,
                time = vector.jsonObject.getValue("time").jsonPrimitive.long,
                nonce = hex(vector.str("nonce")!!),
            )
            assertEquals(vector.str("header"), proof)
        }
    }

    @Test
    fun `is stored whole or not at all, and never shows itself`() {
        val key = SessionKey.generate()
        assertEquals(key.boundKey, SessionKey.fromStore(key.forStore())?.boundKey)
        assertNull(SessionKey.fromStore(key.forStore().dropLast(4)))
        assertNull(SessionKey.fromStore("not base64"))
        assertFalse(key.forStore() in key.toString())
    }
}
