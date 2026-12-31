package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TeamTaskVisibilityTest {
    @Test
    fun `invites and departures only describe available team features`() {
        val before = YuyuStrings.currentLocale
        val task = Regex("任务|task", RegexOption.IGNORE_CASE)
        try {
            for (language in listOf("en", "zh-CN")) {
                YuyuStrings.currentLocale = language
                val zh = language == "zh-CN"
                with(YuyuTeamStrings) {
                    assertNull(computerReview(tasks = false))
                    val approval = deviceApproval("Alex", tasks = false)
                    assertTrue(approval.contains("Alex"))
                    assertTrue(approval.contains(if (zh) "共享的技能和提示词" else "shared skills and prompts"))
                    assertTrue(leaveCode.contains(if (zh) "代码" else "Code"))
                    for (line in listOf(approval, leaveCode, t(owner), t(ownerOnly))) {
                        assertFalse(task.containsMatchIn(line), line)
                    }
                    assertTrue(task.containsMatchIn(computerReview(tasks = true).orEmpty()))
                    assertTrue(task.containsMatchIn(deviceApproval("Alex", tasks = true)))
                }
            }
        } finally {
            YuyuStrings.currentLocale = before
        }
    }
}
