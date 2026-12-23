package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class RoutinePauseTest {
    private fun routine(pause: String, skipPause: String): Routine = ModelJson.decodeFromString(
        """
        {
          "id": "r1", "name": "Review", "prompt": "Review changes", "agentId": "codex",
          "trigger": {"kind": "schedule", "schedule": {"kind": "every", "minutes": 30, "from": 0}},
          "lastRun": {
            "id": "run1", "routineId": "r1", "trigger": "schedule", "status": "skipped",
            "reason": "plan_limit"$skipPause
          }$pause
        }
        """,
    )

    @Test
    fun `reads where routines pause and nothing from older hosts`() {
        val current = routine(pause = """, "pausePercent": 80""", skipPause = """, "pausePercent": 70""")
        assertEquals(80.0, current.pausePercent)
        assertEquals(70.0, current.lastRun?.pausePercent)
        val general = ModelJson.decodeFromString<HostSettings.General>("""{"routinePausePercent": 80}""")
        assertEquals(80.0, general.routinePausePercent)

        val older = routine(pause = "", skipPause = "")
        assertNull(older.pausePercent)
        assertNull(older.lastRun?.pausePercent)
        assertNull(ModelJson.decodeFromString<HostSettings.General>("{}").routinePausePercent)
    }
}
