package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import kotlinx.serialization.SerializationException

class TaskRecordTest {
    private fun read(fields: String) = YuyuJson.decodeFromString<TaskView>(
        """{"id":"t","projectPath":"/p","title":"Test","workflowId":"w","workflowName":"W",
            "workflow":{"name":"W"},"text":"Go",$fields}""",
    )

    @Test
    fun `one unreadable note does not hide a valid note or the task`() {
        val view = read(""""notes":[null,{"at":1,"text":"Keep me"}]""")
        assertEquals(listOf(TaskNote(1.0, "Keep me")), view.notes)
    }

    @Test
    fun `count damaged records and unknown needs once without dropping valid siblings`() {
        val view = read(
            """"waiting":[false,{"stepId":"test","since":1}],"arrows":[null],
                "pins":{"test":false},"stepOverrides":{"test":false},
                "deliverables":[false],"keptWorktrees":[null],
                "needs":[{"kind":"future"},{"kind":"review","roundId":"r","stepId":"test"}]""",
        )
        assertEquals(7, view.unreadableRecordCount)
        assertEquals("test", view.waiting.single().stepId)
        assertEquals(TaskNeed.Review("test", "r"), view.needs.last())
        assertEquals(0, read(""""notes":[]""").unreadableRecordCount)
    }

    @Test
    fun `a broken round still prevents actions on an incomplete history`() {
        assertThrows(SerializationException::class.java) { read(""""rounds":[false]""") }
    }
}
