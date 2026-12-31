package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BlockedReasonTest {

    @Test
    fun `decodes and round-trips all six new blocked reasons`() {
        val cases = listOf(
            """{"kind":"tools","missing":["figma","linear"]}""" to
                BlockedReason.Tools(listOf("figma", "linear")),
            """{"kind":"host_offline","host":"Mac mini"}""" to
                BlockedReason.HostOffline("Mac mini"),
            """{"kind":"host_unknown","host":"BuildBox"}""" to
                BlockedReason.HostUnknown("BuildBox"),
            """{"kind":"project_unknown","host":"BuildBox","project":"api"}""" to
                BlockedReason.ProjectUnknown("BuildBox", "api"),
            """{"kind":"pool_unavailable","empty":true,"issues":[]}""" to
                BlockedReason.PoolUnavailable(empty = true, issues = emptyList()),
            """{"kind":"pool_unavailable","empty":false,"issues":[{"agentId":"claude-code","model":"sonnet","why":"limit"}]}""" to
                BlockedReason.PoolUnavailable(
                    empty = false,
                    issues = listOf(BlockedReason.PoolIssue("claude-code", "sonnet", "limit")),
                ),
            """{"kind":"pool_conflict","conflict":"pin","agentId":"claude-code","model":"opus"}""" to
                BlockedReason.PoolConflict("pin", "claude-code", "opus"),
            """{"kind":"pool_conflict","conflict":"review","agentId":"codex","model":null}""" to
                BlockedReason.PoolConflict("review", "codex", null),
        )

        for ((raw, expected) in cases) {
            val decoded = YuyuJson.decodeFromString(BlockedReason.serializer(), raw)
            assertEquals(expected, decoded, raw)
            val reencoded = YuyuJson.encodeToString(BlockedReason.serializer(), decoded)
            assertEquals(expected, YuyuJson.decodeFromString(BlockedReason.serializer(), reencoded), raw)
        }
    }

    @Test
    fun `missing required fields degrade to Unknown while keeping the blocked need`() {
        val malformed = listOf(
            """{"kind":"tools","missing":[]}""",
            """{"kind":"tools"}""",
            """{"kind":"host_offline"}""",
            """{"kind":"host_unknown","host":""}""",
            """{"kind":"project_unknown","host":"BuildBox"}""",
            """{"kind":"project_unknown","project":"api"}""",
            """{"kind":"pool_unavailable","empty":false,"issues":[]}""",
            """{"kind":"pool_conflict","agentId":"claude-code"}""",
        )

        for (reasonJson in malformed) {
            val needJson = """{"kind":"blocked","stepId":"build","reason":$reasonJson}"""
            val need = YuyuJson.decodeFromString(TaskNeed.serializer(), needJson)
            assertEquals(TaskNeed.Blocked(stepId = "build", reason = BlockedReason.Unknown), need, reasonJson)
        }
    }

    @Test
    fun `canRetry classifies all twelve BlockedReason kinds`() {
        val retryable = listOf(
            BlockedReason.Unusable("claude-code", "disabled"),
            BlockedReason.NoAgent,
            BlockedReason.Tools(listOf("figma")),
            BlockedReason.ProjectUnknown("BuildBox", "api"),
        )
        for (reason in retryable) {
            assertTrue(reason.canRetry, reason.toString())
        }

        val nonRetryable = listOf(
            BlockedReason.Limit("claude-code", resetsAt = 1_700_000_000_000.0),
            BlockedReason.NoPicker,
            BlockedReason.Picking("r1"),
            BlockedReason.HostOffline("Mac mini"),
            BlockedReason.HostUnknown("BuildBox"),
            BlockedReason.PoolUnavailable(empty = true, issues = emptyList()),
            BlockedReason.PoolConflict("pin", "claude-code", "opus"),
            BlockedReason.Unknown,
        )
        for (reason in nonRetryable) {
            assertFalse(reason.canRetry, reason.toString())
        }
    }
}
