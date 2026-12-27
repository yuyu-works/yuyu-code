package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineTextDraftsTest {
    private val account = RoutineTextDrafts()
    private fun open(host: String = "computer", id: String = "job") = account.forRoutine(host, id)

    private val initial = Routine(
        "job", "Name", "Prompt", "codex", trigger = RoutineTrigger(schedule = Schedule.STANDARD),
    )

    @Test
    fun reopeningKeepsTextAndOriginalRevisionUntilExplicitReview() {
        val drafts = open()
        drafts.write(Editor.PROMPT, initial, "  A B\n")
        val newer = initial.copy(prompt = "Edited on host", updatedAt = 2.0)
        assertEquals(initial, drafts.base(Editor.PROMPT, newer))
        assertEquals("  A B\n", drafts[Editor.PROMPT]?.text)
        drafts.keepMine(Editor.PROMPT, newer)
        assertEquals(newer, drafts.base(Editor.PROMPT, newer))
        assertEquals("  A B\n", drafts[Editor.PROMPT]?.text)
    }

    @Test
    fun failedOrUnrelatedSaveDoesNotDropEitherField() {
        val drafts = open()
        drafts.write(Editor.NAME, initial, "Local")
        drafts.write(Editor.PROMPT, initial, "")
        val submitted = requireNotNull(drafts.submission(RoutineChange.Name("Local")))
        drafts.finish(submitted, saved = false)
        assertNull(drafts.submission(RoutineChange.Enabled(false)))
        assertEquals("Local", drafts[Editor.NAME]?.text)
        assertEquals("", drafts[Editor.PROMPT]?.text)
        drafts.finish(submitted, saved = true)
        assertNull(drafts[Editor.NAME])
        assertEquals("", drafts[Editor.PROMPT]?.text)
        drafts.discard(Editor.PROMPT)
        assertNull(drafts[Editor.PROMPT])
    }

    @Test
    fun theAccountKeepsRevisionsAcrossPagesUntilDeletionOrSignOut() {
        open().write(Editor.PROMPT, initial, "first")
        open().write(Editor.NAME, initial, "edit")
        open("other").write(Editor.PROMPT, initial, "second")
        open(id = "other").write(Editor.PROMPT, initial.copy(id = "other"), "third")
        assertEquals("first", open()[Editor.PROMPT]?.text)
        assertEquals(initial, open().base(Editor.NAME, initial.copy(updatedAt = 10.0)))
        account.remove("computer", "job")
        assertNull(open()[Editor.PROMPT])
        assertNull(open()[Editor.NAME])
        assertEquals("second", open("other")[Editor.PROMPT]?.text)
        assertEquals("third", open(id = "other")[Editor.PROMPT]?.text)
        account.clear()
        assertNull(open("other")[Editor.PROMPT])
        assertNull(open(id = "other")[Editor.PROMPT])
    }

    @Test
    fun lateReceiptOnlyClearsTheExactDraftThatWasSubmitted() = runTest {
        val first = open()
        first.write(Editor.PROMPT, initial, "  first\n")
        val submitted = requireNotNull(first.submission(RoutineChange.Prompt("first")))
        val receipt = CompletableDeferred<Boolean>()
        val waiting = launch { first.finish(submitted, receipt.await()) }
        assertEquals("  first\n", open()[Editor.PROMPT]?.text)
        receipt.complete(true)
        waiting.join()
        assertNull(open()[Editor.PROMPT])

        first.write(Editor.PROMPT, initial, "same")
        val earlier = requireNotNull(first.submission(RoutineChange.Prompt("same")))
        open().write(Editor.PROMPT, initial.copy(updatedAt = 2.0), "same")
        first.finish(earlier, saved = true)
        assertEquals(2.0, open()[Editor.PROMPT]?.base?.updatedAt)
    }
}
