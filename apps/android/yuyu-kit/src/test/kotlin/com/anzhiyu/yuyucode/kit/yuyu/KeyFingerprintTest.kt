package com.anzhiyu.yuyucode.kit.yuyu

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class KeyFingerprintTest {
    /** The desktop's and iOS's tests check this key against this same text. */
    @Test
    fun `a key reads the same as on the desktop and iOS`() {
        assertEquals("630d cd29 66c4 3366", KeyFingerprint.of(ByteArray(32) { it.toByte() }))
    }
}
