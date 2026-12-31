package com.anzhiyu.yuyucode.kit.push

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class TaskAttentionTest {
    private fun parse(raw: String) = TaskAttention.fromEvent(
        YuyuJson.parseToJsonElement("""{"type":"attention","attention":$raw}"""),
    )

    @Test
    fun `a question needs only a task and keeps the original question without a template`() {
        val fields = """{"kind":"task-needs-you","taskId":"t1","title":"Review","body":"Ready?"}"""
        assertEquals(TaskAttention(TaskAttention.Kind.NEEDS_YOU, "t1", "Review", "Ready?"), parse(fields))
    }

    @Test
    fun `finished task templates follow the app language`() {
        val previous = HostMessage.showsChinese
        try {
            HostMessage.showsChinese = { true }
            val notice = parse(
                """{"kind":"task-ended","taskId":"t2","title":"Done","body":"2 steps",
                "titleTemplate":{"key":"tasks.done","params":{"title":"Release"}},
                "bodyTemplate":{"key":"tasks.endedBody","params":{"workflow":"Build","steps":2}}}""",
            )
            assertEquals(TaskAttention(TaskAttention.Kind.ENDED, "t2", "Release 做完了", "Build · 2 步", TaskStatus.DONE), notice)
        } finally {
            HostMessage.showsChinese = previous
        }
    }

    @Test
    fun `only known end templates identify the outcome`() {
        fun outcome(template: String = "") = requireNotNull(parse(
            """{"kind":"task-ended","taskId":"t","title":"Done","body":"Build"$template}""",
        )).endStatus
        assertEquals(TaskStatus.DROPPED, outcome(""","titleTemplate":{"key":"tasks.dropped"}"""))
        assertEquals(TaskStatus.CANCELLED, outcome(""","titleTemplate":{"key":"tasks.cancelled"}"""))
        assertNull(outcome(""","titleTemplate":{"key":"future"}"""))
        assertNull(outcome())
    }

    @Test
    fun `invalid ids and unrelated notices are not task alerts`() {
        assertNull(parse("""{"kind":"task-ended","title":"t","body":"b"}"""))
        assertNull(parse("""{"kind":"task-ended","taskId":"${"a".repeat(201)}","title":"t","body":"b"}"""))
        assertNull(parse("""{"kind":"permission","taskId":"t","title":"t","body":"b"}"""))
        assertNull(parse("""{"kind":"task-ended","taskId":"t","body":"b"}"""))
        val other = """{"type":"task.changed","attention":{"kind":"task-ended","taskId":"t","title":"t","body":"b"}}"""
        assertNull(TaskAttention.fromEvent(YuyuJson.parseToJsonElement(other)))
    }

    @Test
    fun `unknown templates fall back to clipped host text`() {
        val title = "a".repeat(118) + "😀tail"
        val notice = parse(
            """{"kind":"task-ended","taskId":"t","title":"$title","titleTemplate":{"key":"future"},
            "body":"${"b".repeat(500)}"}""",
        )!!
        assertEquals("a".repeat(118) + "…", notice.title)
        assertEquals("b".repeat(HostAttention.MAX_BODY - 1) + "…", notice.body)
    }
}
