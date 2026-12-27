package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutineTextDraftsTest {
    private val initial = Routine(
        "job", "Name", "Prompt", "codex", trigger = RoutineTrigger(schedule = Schedule.STANDARD),
    )

    @Test
    fun reopeningKeepsTextAndOriginalRevisionUntilExplicitReview() {
        val drafts = RoutineTextDrafts()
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
        val drafts = RoutineTextDrafts()
        drafts.write(Editor.NAME, initial, "Local")
        drafts.write(Editor.PROMPT, initial, "")
        drafts.finish(RoutineChange.Name("Local"), saved = false)
        drafts.finish(RoutineChange.Enabled(false), saved = true)
        assertEquals("Local", drafts[Editor.NAME]?.text)
        assertEquals("", drafts[Editor.PROMPT]?.text)
        drafts.finish(RoutineChange.Name("Local"), saved = true)
        assertNull(drafts[Editor.NAME])
        assertEquals("", drafts[Editor.PROMPT]?.text)
        drafts.discard(Editor.PROMPT)
        assertNull(drafts[Editor.PROMPT])
    }

    @Test
    fun independentPagesAndLaterTypingAreIsolated() {
        val first = RoutineTextDrafts()
        val second = RoutineTextDrafts()
        first.write(Editor.PROMPT, initial, "first")
        first.write(Editor.PROMPT, initial, "second")
        first.finish(RoutineChange.Prompt("first"), saved = true)
        assertEquals("second", first[Editor.PROMPT]?.text)
        assertNull(second[Editor.PROMPT])
        first.finish(RoutineChange.Prompt("second"), saved = true)
        assertNull(first[Editor.PROMPT])
    }
}
