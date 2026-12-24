package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import java.util.Base64

/** Ids as the team service writes them (36 characters) and as signed records hold them (16 bytes). */
internal object TeamIds {
    private val CANONICAL = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

    /** Ids end up in addresses and file names, so nothing but the one way to write them passes. */
    fun isCanonical(text: String): Boolean = CANONICAL.matches(text)

    fun bytes(text: String): ByteArray {
        require(isCanonical(text)) { "Not an id of the team service" }
        return TeamSuite.hexDecode(hex(text))
    }

    fun text(bytes: ByteArray): String {
        require(bytes.size == 16) { "Not an id of the team service" }
        return textOfHex(TeamSuite.hexEncode(bytes))
    }

    /** The keys of a checked record's maps are these 32 characters. */
    fun hex(text: String): String = text.replace("-", "")

    fun textOfHex(hex: String): String =
        "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
}

/** Bytes as the team service writes them: base64 with its padding, the one way it can be written. */
internal object TeamBytes {
    fun decode(text: String): ByteArray? {
        val bytes = try {
            Base64.getDecoder().decode(text)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return bytes.takeIf { Base64.getEncoder().encodeToString(it) == text }
    }

    fun encode(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)
}
