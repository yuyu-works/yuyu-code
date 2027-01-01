package com.anzhiyu.yuyucode.android.ui.tasks

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

/**
 * Keeps step notes from being cleared before the host accepts the answer.
 */
class TaskStepNoteGuardTest {

    @Test
    fun `TaskDock never clears note or chosenOutcome locally`() {
        val dock = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/tasks/TaskDock.kt")
        assertTrue(dock.isFile, "TaskDock.kt not found from ${File("").absolutePath}")

        val clearNote = Regex("\\bnote\\s*=\\s*\"\"")
        val clearOutcome = Regex("\\bchosenOutcome\\s*=\\s*null\\b")
        val offenders = mutableListOf<String>()

        dock.readLines().forEachIndexed { idx, rawLine ->
            val code = rawLine.substringBefore("//")
            if (clearNote.containsMatchIn(code) || clearOutcome.containsMatchIn(code)) {
                offenders += "TaskDock.kt:${idx + 1}: ${code.trim()}"
            }
        }

        assertEquals(emptyList<String>(), offenders)
    }

    @Test
    fun `every step answer RPC in TaskScreen marks the draft sent right after returning`() {
        val screen = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/tasks/TaskScreen.kt")
        assertTrue(screen.isFile, "TaskScreen.kt not found from ${File("").absolutePath}")

        val stripped = screen.readLines().joinToString("\n") { it.substringBefore("//") }
        val rpcCall = Regex("\\b(reviewRound|answerStep|retryStep|extendCircuitBreaker)\\s*\\(")
        val markSent = Regex("^\\s*(?:\\.also\\s*\\{\\s*sent\\(\\)\\s*\\}|(?:[\\w.]+\\.)?stepDraftSent\\()")

        // Document reviews discard receipts from a different host, connection or lock state.
        val staleReviewReceipt = Regex(
            """^\s*if\s*\(app\.lock\.locked\.value \|\| app\.hostById\(host\.id\) !== host \|\|\s*""" +
                """host\.state\.value\.onlineEpoch != answerEpoch\) return@runCatching""",
        )
        val matches = rpcCall.findAll(stripped).toList()
        assertTrue(
            matches.size >= 6,
            "Expected at least 6 step answer RPC calls in TaskScreen.kt, found ${matches.size}",
        )

        val unguarded = mutableListOf<String>()
        for (match in matches) {
            val openParen = match.range.last
            val closeParen = findClosingParen(stripped, openParen)
            val lineNum = stripped.substring(0, match.range.first).count { it == '\n' } + 1
            if (closeParen < 0) {
                unguarded += "TaskScreen.kt:$lineNum (${match.groupValues[1]}): unmatched parenthesis"
                continue
            }
            val afterCall = stripped.substring(closeParen + 1)
            val receipt = if (match.groupValues[1] == "reviewRound") {
                afterCall.replaceFirst(staleReviewReceipt, "")
            } else afterCall
            if (!markSent.containsMatchIn(receipt)) {
                unguarded += "TaskScreen.kt:$lineNum (${match.groupValues[1]})"
            }
        }

        assertEquals(emptyList<String>(), unguarded)
    }

    private fun findClosingParen(source: String, openIndex: Int): Int {
        var depth = 0
        var inString = false
        var escaped = false
        var i = openIndex
        while (i < source.length) {
            val ch = source[i]
            if (inString) {
                if (escaped) {
                    escaped = false
                } else if (ch == '\\') {
                    escaped = true
                } else if (ch == '"') {
                    inString = false
                }
            } else {
                when (ch) {
                    '"' -> inString = true
                    '(' -> depth++
                    ')' -> {
                        depth--
                        if (depth == 0) return i
                    }
                }
            }
            i++
        }
        return -1
    }
}
