package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ReadingPreferencesTest {
    @Test
    fun `old installs keep the interface size independent of optional reading preferences`() {
        val stored = mapOf("textSizeStep" to 5)
        assertEquals(ReadingPreferences(), ReadingPreferences.read(stored::get))
        assertEquals(null, ReadingPreferences.read(stored::get).kmb)
        assertEquals(false, ReadingPreferences.read { if (it == "tokenUnit") "locale" else null }.kmb)
    }

    @Test
    fun `restores independent choices and ignores malformed or future keys without clearing siblings`() {
        val stored = mutableMapOf<String, Any>(
            "replyTextSize" to 0,
            "codeTextSize" to 6,
            "terminal.textSize" to 18,
            "tokenUnit" to "kmb",
        )
        assertEquals(ReadingPreferences(0, 6, 18, true), ReadingPreferences.read(stored::get))
        stored["codeTextSize"] = "6"
        stored["terminal.textSize"] = 15
        stored["tokenUnit"] = "unknown"
        assertEquals(ReadingPreferences(reply = 0), ReadingPreferences.read(stored::get))
        stored["replyTextSize"] = 7
        stored["codeTextSize"] = -1
        assertEquals(ReadingPreferences(), ReadingPreferences.read(stored::get))
    }
}
