package com.anzhiyu.yuyucode.android.ui.settings

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class PhoneReportComputerTest {
    /** A computer's ID and a part of its state that changes while the page is open. */
    private fun chosen(vararg online: Pair<String, Int>, picked: String? = null, filter: String? = null) =
        reportComputer(online.toList(), picked, filter) { it.first }

    private fun logs(vararg online: String, picked: String?, attach: Boolean = true) =
        reportLogComputer(online.toList(), picked, attach) { it }

    @Test
    fun `turning on logs keeps the computer shown at the time`() {
        val picked = chosen("a" to 1, "b" to 1, filter = "b")?.first
        assertEquals("b", logs("a", "b", picked = picked))
    }

    @Test
    fun `an offline pick never switches the upload to another online computer`() {
        assertNull(logs("a", picked = "b"))
        assertNull(logs("a", picked = null))
    }

    @Test
    fun `there is no upload target when every computer is offline`() {
        assertNull(logs(picked = "b"))
    }

    @Test
    fun `turning off logs ignores even an online pick`() {
        assertNull(logs("a", "b", picked = "b", attach = false))
    }

    @Test
    fun `a new pick survives the previous computer coming back`() {
        assertNull(logs("a", picked = "b"))
        assertEquals("a", logs("a", picked = "a"))
        assertEquals("a", logs("b", "a", picked = "a"))
    }

    @Test
    fun `the picked computer stays through status updates and comes back after it was offline`() {
        assertEquals("b" to 1, chosen("a" to 1, "b" to 1, picked = "b"))
        assertEquals("b" to 2, chosen("a" to 2, "b" to 2, picked = "b"))
        assertEquals("a" to 3, chosen("a" to 3, "c" to 3, picked = "b"))
        assertEquals("b" to 4, chosen("a" to 4, "b" to 4, "c" to 4, picked = "b"))
    }

    @Test
    fun `before a pick it is the computer the app shows alone and then the first online`() {
        assertEquals("b" to 1, chosen("a" to 1, "b" to 1, filter = "b"))
        assertEquals("a" to 1, chosen("a" to 1, "b" to 1, picked = "a", filter = "b"))
        assertEquals("a" to 1, chosen("a" to 1, "b" to 1, filter = "gone"))
        assertEquals("a" to 1, chosen("a" to 1, "b" to 1))
        assertNull(chosen(picked = "a", filter = "b"))
    }
}
