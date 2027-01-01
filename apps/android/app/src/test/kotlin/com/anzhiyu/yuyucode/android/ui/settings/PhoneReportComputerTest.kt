package com.anzhiyu.yuyucode.android.ui.settings

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class PhoneReportComputerTest {
    /** A computer's ID and a part of its state that changes while the page is open. */
    private fun chosen(vararg online: Pair<String, Int>, picked: String? = null, filter: String? = null) =
        reportComputer(online.toList(), picked, filter) { it.first }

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
