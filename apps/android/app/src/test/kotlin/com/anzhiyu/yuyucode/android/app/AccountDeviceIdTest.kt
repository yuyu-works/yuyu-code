package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

class AccountDeviceIdTest {
    @Test
    fun `reuses a random id only within the same installation`(@TempDir first: File, @TempDir second: File) {
        val id = loadAccountDeviceId(first)
        assertEquals(4, UUID.fromString(id).version())
        assertEquals(id, loadAccountDeviceId(first))
        assertNotEquals(id, loadAccountDeviceId(second))

        first.listFiles()!!.single().writeText("broken")
        val replacement = loadAccountDeviceId(first)
        assertNotEquals(id, replacement)
        assertEquals(replacement, loadAccountDeviceId(first))
    }
}
