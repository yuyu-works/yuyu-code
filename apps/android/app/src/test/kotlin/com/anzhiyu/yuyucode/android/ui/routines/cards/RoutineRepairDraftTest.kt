package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.RunTrigger
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineRepairDraftTest {
    @Test
    fun localizedRepairInstructionsPreserveEveryInsertedCharacter() {
        val previous = YuyuStrings.currentLocale
        try {
            val name = "工 作 %@"
            val prompt = "  甲 乙\n原  文 %3\$@ \\path\n"
            val error = "错 误 %lld\n甲 乙 100%  "
            for (language in listOf("zh-CN", "en")) {
                YuyuStrings.currentLocale = language
                val draft = routineRepairDraft(name, prompt, error)
                assertTrue(draft.startsWith(if (language == "en") "The routine" else "定时任务"))
                assertTrue(draft.contains(name))
                assertTrue(draft.contains(prompt))
                assertTrue(draft.endsWith(error))
            }
        } finally {
            YuyuStrings.currentLocale = previous
        }
    }

    @Test
    fun failureDetailUsesErrorDetailThenOutputAndSkipsDuplicatesOfReason() {
        val base = RoutineRun(id = "run", routineId = "r", trigger = RunTrigger.Manual, status = RunStatus.Failed)
        val withDetail = base.copy(error = RoutineRun.RunError("Exit 1", "stack trace"), output = "stdout")
        assertEquals("stack trace", withDetail.failureDetail())
        val withOutput = base.copy(error = RoutineRun.RunError("Exit 1", "   "), output = "stdout")
        assertEquals("stdout", withOutput.failureDetail())
        val duplicate = base.copy(error = RoutineRun.RunError("Exit 1", "Exit 1"), output = "Exit 1")
        assertNull(duplicate.failureDetail())
        val empty = base.copy(error = RoutineRun.RunError("Exit 1"), output = " ")
        assertNull(empty.failureDetail())
    }
}
