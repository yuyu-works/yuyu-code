package com.anzhiyu.yuyucode.android.ui.common

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class LockAwareWindowsTest {
    /** Files allowed to reference raw Compose window primitives (only the wrapper definitions). */
    private val allowed = setOf(
        "ui/common/LockAwareWindows.kt",
    )

    @Test
    fun `a dialog keeps a margin where the platform's 320dp fills the screen`() {
        assertEquals(272, dialogMaxWidthDp(320))
        assertEquals(312, dialogMaxWidthDp(360))
    }

    @Test
    fun `app sources use lock-aware wrappers instead of raw Compose windows`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")
        val blockComments = Regex("/\\*[\\s\\S]*?\\*/")
        val rawWindow = Regex(
            "(?:import\\s+|(?<![A-Za-z0-9_]))" +
                "(?:androidx\\.compose\\.material3\\.(?:ModalBottomSheet|AlertDialog|DropdownMenu|DatePickerDialog|TimePickerDialog|BasicAlertDialog|\\*)" +
                "|androidx\\.compose\\.ui\\.window\\.(?:Dialog|Popup|\\*))" +
                "(?![A-Za-z0-9_])",
        )
        val offenders = root.walkTopDown()
            .filter { it.extension == "kt" }
            .map { it.relativeTo(root).invariantSeparatorsPath to it.readText() }
            .filter { (path, _) -> path !in allowed }
            .filter { (_, text) ->
                val stripped = blockComments.replace(text, "")
                stripped.lineSequence().any { line ->
                    rawWindow.containsMatchIn(line.substringBefore("//"))
                }
            }
            .map { it.first }
            .sorted()
            .toList()
        assertEquals(emptyList<String>(), offenders)
    }
}
