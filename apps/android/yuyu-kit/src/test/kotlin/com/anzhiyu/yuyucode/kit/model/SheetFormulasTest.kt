package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SheetFormulasTest {
    /** The cells of a sheet with [cells] as its JSON. */
    private fun sheet(cells: String): Map<String, SheetCell> =
        Workbook.parse("""{"sheets":[{"name":"S","cells":$cells}]}""").sheets.single().cells

    /** What [formula] shows beside 10, 4, "note", TRUE and a blank in A1 to A5. */
    private fun shown(formula: String): String {
        val cells = sheet("""{"A1":10,"A2":4,"A3":"note","A4":true,"C1":${JsonPrimitive(formula)}}""")
        return cells.getValue("C1").displayText()
    }

    private fun assertShows(vararg expected: Pair<String, String>) =
        expected.forEach { (formula, result) -> assertEquals(result, shown(formula), formula) }

    @Test
    fun `works out subtotals and the total that rests on them`() {
        val cells = sheet("""{"B2":3,"C2":19.9,"D2":{"f":"=B2*C2"},"B3":2,"C3":1200,"D3":{"f":"B3*C3"},"D4":"=SUM(D2:D3)"}""")
        assertEquals(listOf("59.7", "2400", "2459.7"), listOf("D2", "D3", "D4").map { cells.getValue(it).displayText() })
        assertTrue(cells.getValue("D4").isNumeric())
        assertEquals("=SUM(D2:D3)", cells.getValue("D4").formula)
    }

    @Test
    fun `follows precedence, signs and parentheses`() = assertShows(
        "=1+2*3" to "7", "=(1+2)*3" to "9", "=10-4-3" to "3", "=100/10/5" to "2", "=-A1+ +A2" to "-6", "=2*-3" to "-6",
        "= \$A\$1 / a2 " to "2.5", "=0.1+0.2" to "0.3", "=1.5E3" to "1500", "=A4+1" to "2", "=A5+1" to "1",
        "=A5" to "0", "=A3" to "note", "=100000000000*100000000000" to "10000000000000000000000",
    )

    @Test
    fun `functions count only numbers`() = assertShows(
        "=SUM(A1:A5)" to "14", "=sum(A1, A2*2, 1)" to "19", "=AVERAGE(A1:A5)" to "7", "=MIN(A5:A1)" to "4",
        "=MAX(A1:A5,20)" to "20", "=COUNT(A1:A5)" to "2", "=MIN(B1:B9)" to "0", "=SUM(B1:B9)" to "0",
        "=SUM(A1:A1048576)" to "14", "=(MAX(A1:A2)-MIN(A1:A2))/2" to "3",
    )

    @Test
    fun `shows a dash for what it cannot work out`() {
        for (formula in listOf(
            "=A1/0", "=A1/B1", "=AVERAGE(B1:B9)", "=A3+1", "=VLOOKUP(A1,A1:B2,2)", "=IF(A1>1,1,2)", "=Other!A1", "=TAX*2",
            "=2^3", "=A1&A2", "=A1:A2", "=A1:A2+1", "=SUM(", "=SUM()", "=(1+2", "=1+", "=1 2", "=", "=小计", "=C1", "=C1+1",
            "=SUM(C1:C3)", "=1E999",
        )) {
            assertEquals("—", shown(formula), formula)
        }
    }

    @Test
    fun `a circle stops only what rests on it`() {
        val cells = sheet("""{"A1":"=B1+1","B1":"=C1","C1":"=A1*2","D1":"=SUM(A1:C1)","E1":"=F1*2","F1":3}""")
        assertEquals(listOf("—", "—", "—", "—", "6"), listOf("A1", "B1", "C1", "D1", "E1").map { cells.getValue(it).displayText() })
    }

    @Test
    fun `keeps the results a workbook came with`() {
        val cells = sheet(
            """{"A1":{"v":7,"f":"=1+1"},"A2":"=A1*2","A3":{"v":"#DIV/0!","f":"=1/0"},"A4":"=SUM(A1:A3)","A5":{"v":"","f":"=X"}}""",
        )
        assertEquals(listOf("7", "14", "#DIV/0!", "—", ""), (1..5).map { cells.getValue("A$it").displayText() })
    }

    @Test
    fun `neither deep nor huge workbooks hold it up`() {
        // Each row rests on the next, read from the first, which would overflow a recursive reader.
        val rows = 20_000
        val chain = sheet((1 until rows).joinToString(",", "{", ",\"A$rows\":1}") { """"A$it":"=A${it + 1}+1"""" })
        assertEquals("$rows", chain.getValue("A1").displayText())

        assertEquals("—", shown("=" + "(".repeat(8_000)))
        assertEquals("1", shown("=" + "-".repeat(8_000) + "1"))

        // Every formula reads every row: the reads run out, and the rest show a dash.
        val wide = sheet((1..rows).joinToString(",", "{", "}") { """"A$it":1,"B$it":"=SUM(A1:A$rows)"""" })
        assertEquals("$rows", wide.getValue("B1").displayText())
        assertEquals("—", wide.getValue("B$rows").displayText())
    }
}
