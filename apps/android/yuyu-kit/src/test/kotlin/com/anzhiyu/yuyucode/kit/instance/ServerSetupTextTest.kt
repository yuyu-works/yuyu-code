package com.anzhiyu.yuyucode.kit.instance

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/** What IT hands out decides which server and which certificate the user goes on to trust. */
class ServerSetupTextTest {
    private val origin = "https://yuyu.corp.example"
    private val hex = "b1d40e976c2f83a51c7a08f25db3e6c14a9072ee3f18c5d7b06a29e481fd570c"
    private val pairs = hex.uppercase().chunked(2).joinToString(":")

    @Test
    fun `reads the address and the fingerprint in every form IT may use`() {
        for (text in listOf(
            """{"origin":"$origin/","fingerprint":"$hex"}""",
            """{"url":"$origin","certificateSha256":"$pairs"}""",
            "yuyu://server?origin=https%3A%2F%2Fyuyu.corp.example&fingerprint=$hex",
            "yuyu://server/add?url=$origin&sha256=$hex",
            "Server: $origin\nSHA256 Fingerprint=$pairs",
            "Add $origin, then compare ${hex.chunked(4).joinToString(" ")}.",
        )) {
            assertEquals(ServerSetupText(origin, hex), ServerSetupText.parse(text), text)
        }
        assertEquals(ServerSetupText(origin, null), ServerSetupText.parse("The address is $origin."))
        assertEquals(ServerSetupText(null, hex), ServerSetupText.parse(pairs))
    }

    @Test
    fun `takes nothing from a text with a broken part or two answers`() {
        for (text in listOf(
            "",
            "hello",
            "{",
            """{"origin":"http://yuyu.corp.example","fingerprint":"$hex"}""",
            """{"origin":"$origin","fingerprint":"ab12"}""",
            """{"origin":"https://code.anzhiyu.com","fingerprint":"$hex"}""",
            "yuyu://server?origin=$origin/team&fingerprint=$hex",
            "$hex or ${"0f".repeat(32)}",
            hex + " ".repeat(8192) + "x",
        )) {
            assertNull(ServerSetupText.parse(text), text.take(80))
        }
    }

    @Test
    fun `text from this app's own certificate page gives no fingerprint`() {
        val seen = CertificateInfo(
            host = "yuyu.corp.example",
            port = 443,
            fingerprintSha256 = hex,
            spkiPinSha256 = "spki",
            subject = "CN=yuyu.corp.example",
            issuer = "CN=yuyu.corp.example",
            notBeforeMs = 0L,
            notAfterMs = 1L,
            systemTrusted = false,
            hostnameMatches = true,
        )
        assertNull(ServerSetupText.parse(seen.copyText())?.fingerprintSha256)
        assertNull(ServerSetupText.parse("Is this right?\n${seen.copyText()}\n$origin")?.fingerprintSha256)
    }
}
