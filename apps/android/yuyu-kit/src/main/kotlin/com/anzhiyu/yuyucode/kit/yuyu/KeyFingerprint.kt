package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives

/**
 * How a computer's key is written for people to compare, the same on the desktop and both phones:
 * the first 8 bytes of its SHA-256 as 4 groups of hex, `967e be35 961d 9404`.
 */
object KeyFingerprint {
    fun of(publicKey: ByteArray): String =
        CryptoPrimitives.sha256(publicKey).take(8).joinToString("") { "%02x".format(it) }
            .chunked(4).joinToString(" ")
}
