package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** What a card shows before a command may run, as in the desktop's `src/shared/swarm.test.ts`. */
class ApprovalWordsTest {
    private val script = "printf 'one\\n'\nprintf 'two\\n'\nprintf 'three\\n'"
    private val asks = PendingPermission(requestId = "r1", reason = "Auto mode asks before a script")
    private val call = ToolEntry(
        id = "e1",
        title = "Print three lines",
        toolKind = ToolEntry.Kind.EXECUTE,
        rawInput = script,
        description = "Counts to three",
        permission = asks,
    )
    private val passedOn = BotWorkRequestEntry(
        id = "e2",
        toolTitle = script,
        toolKind = ToolEntry.Kind.EXECUTE,
        rawInput = script,
        permission = PendingPermission(requestId = "r2"),
        reason = "The release waits for it",
    )

    /** The card's parts, from the top. */
    private fun ApprovalWords.shown(): List<String> = listOfNotNull(heading, command, reason)

    @Test
    fun `shows the whole command, then why it is asked`() {
        assertEquals(
            listOf("Print three lines", script, "Auto mode asks before a script\nCounts to three"),
            call.approvalWords(call.title).shown(),
        )
        assertEquals(
            listOf("Print three lines", script, "Counts to three"),
            call.copy(permission = PendingPermission("r1")).approvalWords(call.title).shown(),
        )
        assertEquals(
            listOf("Print three lines", script, "Auto mode asks before a script\nThe release waits for it"),
            passedOn.copy(permission = asks).approvalWords("Print three lines").shown(),
        )
    }

    @Test
    fun `shows a command once when the title only repeats it`() {
        val once = listOf(script, "The release waits for it")
        val line = "printf 'one\\n' printf 'two\\n' printf 'three\\n'"
        for (title in listOf(script, line, "Run $line", "Execute `$line`", "printf 'one\\n'")) {
            assertEquals(once, passedOn.approvalWords(title).shown(), title)
        }
        // A title that names only the program leaves out what it does.
        assertEquals(listOf("Run printf") + once, passedOn.approvalWords("Run printf").shown())

        val same = call.copy(permission = PendingPermission("r1", reason = "Counts to three"))
        assertEquals(listOf(script, "Counts to three"), same.approvalWords(script).shown())
        assertEquals(listOf("Counts to three", script), same.approvalWords("Counts to three").shown())
    }

    @Test
    fun `shows the title and the reasons of a request that runs no command`() {
        val edit = call.copy(toolKind = ToolEntry.Kind.EDIT, rawInput = """{"path":"notes.txt"}""", description = null)
        assertEquals(
            listOf("Edit notes.txt", "Auto mode asks before a script"),
            edit.approvalWords("Edit notes.txt").shown(),
        )
        val question = PendingPermission("r2", questions = listOf(PendingQuestion("Release", "Ship it now?")))
        assertEquals(
            listOf("Release", "The release waits for it"),
            passedOn.copy(rawInput = """{"questions":[]}""", permission = question).approvalWords("Release").shown(),
        )
    }
}
