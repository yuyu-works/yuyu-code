package com.anzhiyu.yuyucode.kit.teams

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class TypedDigitsTest {
    private val code = listOf("48213", "07956", "63140")

    private fun after(before: String, input: String) = TypedDigits.after(before, input) { group, typed -> code[group] == typed }

    private fun type(digits: String, from: String = "") = digits.fold(from) { typed, digit -> after(typed, typed + digit) }

    @Test
    fun `digits fill one group after the other`() {
        assertEquals("48213079", type("48213079"))
        assertEquals(listOf("48213", "079", ""), TypedDigits.groups("48213079"))
        assertEquals(code.joinToString(""), type(code.joinToString("")))
        assertEquals(code.joinToString(""), type("1", from = code.joinToString("")), "There is no fourth group")
    }

    @Test
    fun `nothing goes on after a group that is not right, and the next digit begins it anew`() {
        val wrong = type("4821307596")
        assertEquals("4821307596", wrong)
        assertEquals("482130", after(wrong, wrong + "0"))
        assertEquals("482130759", after(wrong, wrong.dropLast(1)), "One digit is taken back")
        assertEquals("4821", after("48213", "4821"), "And the group before it is open again")
    }

    @Test
    fun `only one group or all of them can be pasted`() {
        assertEquals("48213", after("", "48213"))
        assertEquals("4821307956", after("4821307", "4821307" + "07956"), "It takes the place of what was begun")
        assertEquals("4821307956", after("4821307596", "4821307596" + "07956"))
        assertEquals(code.joinToString(""), after("", "48213 07956\n63140"))
        assertEquals(code.joinToString(""), after("482", "482" + "48213 07956 63140"))
        assertEquals("4821307596", after("", "48213 07596 63140"), "Up to the first that is not right")
        assertEquals("482", after("482", "4821307"), "Neither one group nor all")
        assertEquals("", after("", "code 48213"))
        assertEquals("4", after("4", "4a"))
    }
}
