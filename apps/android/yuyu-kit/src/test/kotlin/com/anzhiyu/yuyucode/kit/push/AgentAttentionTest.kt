package com.anzhiyu.yuyucode.kit.push

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class AgentAttentionTest {
    private fun parse(raw: String) = AgentAttention.fromEvent(
        YuyuJson.parseToJsonElement("""{"type":"attention","attention":$raw}"""),
    )

    @Test
    fun `a limit keeps the window and optional session and uses host wording for reset times`() {
        val previous = HostMessage.showsChinese
        try {
            HostMessage.showsChinese = { false }
            val limit = parse(
                """{"kind":"plan-limit","agentId":"codex","level":"reached","key":"codex:a:5h","usedPercent":100,
                "sessionId":"s","title":"Limit","body":"Resets at noon",
                "titleTemplate":{"key":"planLimitNotice.reached","params":{"limit":"5h"}},
                "bodyTemplate":{"key":"planLimitNotice.resetTime","params":{"time":1234}}}""",
            ) as AgentAttention.PlanLimit
            assertEquals("codex:a:5h", limit.key)
            assertEquals("s", limit.sessionId)
            assertEquals(100.0, limit.usedPercent)
            assertEquals("5h limit reached", limit.title)
            assertEquals("Resets at noon", limit.body)
            for (level in listOf("near", "reset")) {
                val other = parse(
                    """{"kind":"plan-limit","agentId":"a","level":"$level","key":"k",
                    "usedPercent":null,"title":"Limit","body":"Details"}""",
                ) as AgentAttention.PlanLimit
                assertEquals(level, other.level)
                assertNull(other.sessionId)
                assertNull(other.usedPercent)
            }
        } finally {
            HostMessage.showsChinese = previous
        }
    }

    @Test
    fun `a paused routine keeps the host description of the limit window`() {
        val paused = parse(
            """{"kind":"routine-paused","agentId":"agent","title":"Paused","body":"Weekly limit reached",
            "bodyTemplate":{"key":"routines.pausedReachedNoReset","params":{"limit":"weekly"}}}""",
        )
        assertEquals(AgentAttention.RoutinePaused("agent", "Paused", "Weekly limit reached"), paused)
    }

    @Test
    fun `malformed targets and unrelated events are ignored`() {
        assertNull(parse("""{"kind":"routine-paused","title":"Paused","body":"Body"}"""))
        assertNull(parse("""{"kind":"subscription-expiry","agentId":"a","title":"T","body":"B"}"""))
        assertNull(parse("""{"kind":"plan-limit","level":"near","agentId":"a","title":"T","body":"B"}"""))
        assertNull(parse("""{"kind":"plan-limit","level":"invalid","key":"k","agentId":"a","title":"T","body":"B"}"""))
        assertNull(parse("""{"kind":"plan-limit","level":"near","key":"k","agentId":"a","sessionId":"","title":"T","body":"B"}"""))
    }
}
