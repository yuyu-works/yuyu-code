package com.anzhiyu.yuyucode.android.ui.tasks

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.BlockedReason
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class TaskBlockedWordsTest {

    private lateinit var savedCurrentLocale: String
    private lateinit var savedJvmLocale: Locale

    private val names = mapOf(
        "claude-code" to "Claude Code",
        "codex" to "Codex",
        "gemini" to "Gemini",
    )
    private val agentName: (String) -> String = { id -> names[id] ?: id }
    private val utc = ZoneOffset.UTC
    private val nowMs = Instant.parse("2026-05-10T08:00:00Z").toEpochMilli()
    private val futureMs = Instant.parse("2026-05-10T10:30:00Z").toEpochMilli().toDouble()

    @BeforeEach
    fun setUp() {
        savedCurrentLocale = YuyuStrings.currentLocale
        savedJvmLocale = Locale.getDefault()
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedCurrentLocale
        Locale.setDefault(savedJvmLocale)
    }

    private data class BlockedCase(
        val reason: BlockedReason,
        val byAgent: Boolean = true,
        val zh: String,
        val en: String,
    )

    @Test
    fun `formats every blocked reason in Chinese and English without raw codes or agent ids`() {
        val cases = listOf(
            BlockedCase(
                reason = BlockedReason.Limit("claude-code", resetsAt = futureMs),
                byAgent = true,
                zh = "Claude Code 的套餐限额用完了。到 10:30 自动开始，除非你固定别的智能体。",
                en = "Claude Code has reached its plan limit. The step starts at 10:30 unless you pin someone else.",
            ),
            BlockedCase(
                reason = BlockedReason.Limit("claude-code", resetsAt = futureMs),
                byAgent = false,
                zh = "Claude Code 的套餐限额用完了。这一步会在 10:30 开始。",
                en = "Claude Code has reached its plan limit. The step starts at 10:30.",
            ),
            BlockedCase(
                reason = BlockedReason.Limit("claude-code", resetsAt = null),
                zh = "Claude Code 的套餐限额用完了。",
                en = "Claude Code has reached its plan limit.",
            ),
            BlockedCase(
                reason = BlockedReason.Limit("claude-code", resetsAt = (nowMs - 1_000L).toDouble()),
                zh = "Claude Code 的套餐限额用完了。",
                en = "Claude Code has reached its plan limit.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "disabled"),
                zh = "Claude Code 已关闭。",
                en = "Claude Code is turned off.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "removed"),
                zh = "Claude Code 已被移除。",
                en = "Claude Code was removed.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "harness"),
                zh = "Claude Code 不能执行工作流步骤。",
                en = "Claude Code can't run workflow steps.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "model"),
                zh = "Claude Code 不再列出固定时选的模型。",
                en = "Claude Code no longer lists the model it was pinned with.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "effort"),
                zh = "Claude Code 不再提供固定时选的推理强度。",
                en = "Claude Code no longer offers the effort it was pinned with.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "no_kettu"),
                zh = "Claude Code 没有鱼鱼 Code 的工具，步骤要用它上报。",
                en = "Claude Code doesn't have Yuyu Code's tools, which a step reports with.",
            ),
            BlockedCase(
                reason = BlockedReason.Unusable("claude-code", "not_ready"),
                zh = "Claude Code 还没准备好。",
                en = "Claude Code isn't ready yet.",
            ),
            BlockedCase(
                reason = BlockedReason.Tools(listOf("figma", "linear")),
                zh = "它要用 figma, linear，这台电脑上没装或已关掉。在市场里装好后重试。",
                en = "It needs figma, linear, which this computer doesn't have installed and on. Add it in the Marketplace, then retry.",
            ),
            BlockedCase(
                reason = BlockedReason.NoAgent,
                zh = "没有允许 Auto 选的智能体。去这台电脑的智能体设置里打开一个，或者选一个。",
                en = "No agent is allowed for Auto. Turn one on in the computer's Agents settings, or choose one.",
            ),
            BlockedCase(
                reason = BlockedReason.NoPicker,
                zh = "没有步骤交棒给它，需要你选一个智能体。",
                en = "No step handed off to it, so it needs someone chosen.",
            ),
            BlockedCase(
                reason = BlockedReason.Picking("r1"),
                zh = "它在等前一步选人。",
                en = "It waits for the step before it to pick who does it.",
            ),
            BlockedCase(
                reason = BlockedReason.HostOffline("Mac mini"),
                zh = "主机“Mac mini”当前离线，重新连上后自动开始。",
                en = "Host “Mac mini” is offline. The step starts once it reconnects.",
            ),
            BlockedCase(
                reason = BlockedReason.HostUnknown("Lab"),
                zh = "主机“Lab”未与这台电脑配对，请先配对或固定到其他主机。",
                en = "Host “Lab” isn't paired with this computer. Pair it or pin another host.",
            ),
            BlockedCase(
                reason = BlockedReason.ProjectUnknown("Lab", "web"),
                zh = "主机“Lab”上未找到项目“web”。请核对步骤的远端项目配置，或在该主机上添加该项目后重试。",
                en = "Project “web” wasn't found on host “Lab”. Check the step's remote project setting or add it on that host, then retry.",
            ),
            BlockedCase(
                reason = BlockedReason.PoolUnavailable(empty = true, issues = emptyList()),
                zh = "本次任务的 Auto 候选池为空。请至少添加一个智能体 + 模型组合，或解除本次任务的候选池限制后继续。",
                en = "This task's Auto candidate pool is empty. Add at least one Agent + Model or clear the pool restriction to continue.",
            ),
            BlockedCase(
                reason = BlockedReason.PoolUnavailable(
                    empty = false,
                    issues = listOf(
                        BlockedReason.PoolIssue("claude-code", "sonnet", "disabled"),
                        BlockedReason.PoolIssue("codex", "gpt-5", "limit"),
                        BlockedReason.PoolIssue("gemini", "pro", "tools"),
                        BlockedReason.PoolIssue("claude-code", "opus", "removed"),
                    ),
                ),
                zh = "本次任务的 Auto 候选池中当前没有可用组合：Claude Code · sonnet（智能体已停用）; Codex · gpt-5（已达套餐限额）; Gemini · pro（缺少所需工具）。",
                en = "No candidate in this task's Auto pool is currently usable: Claude Code · sonnet (agent disabled); Codex · gpt-5 (plan limit reached); Gemini · pro (missing required tools).",
            ),
            BlockedCase(
                reason = BlockedReason.PoolUnavailable(
                    empty = false,
                    issues = listOf(
                        BlockedReason.PoolIssue("claude-code", "a", "removed"),
                        BlockedReason.PoolIssue("codex", "b", "harness"),
                        BlockedReason.PoolIssue("gemini", "c", "not_allowed"),
                    ),
                ),
                zh = "本次任务的 Auto 候选池中当前没有可用组合：Claude Code · a（智能体已移除）; Codex · b（不支持步骤执行）; Gemini · c（未开启 Auto）。",
                en = "No candidate in this task's Auto pool is currently usable: Claude Code · a (agent removed); Codex · b (cannot run steps); Gemini · c (Auto off).",
            ),
            BlockedCase(
                reason = BlockedReason.PoolUnavailable(
                    empty = false,
                    issues = listOf(
                        BlockedReason.PoolIssue("claude-code", "a", "model"),
                        BlockedReason.PoolIssue("codex", "b", "custom_why"),
                    ),
                ),
                zh = "本次任务的 Auto 候选池中当前没有可用组合：Claude Code · a（模型不可用）; Codex · b（custom_why）。",
                en = "No candidate in this task's Auto pool is currently usable: Claude Code · a (model unavailable); Codex · b (custom_why).",
            ),
            BlockedCase(
                reason = BlockedReason.PoolConflict("pin", "claude-code", "opus"),
                zh = "该步骤固定了 Claude Code（opus），但不在本次任务锁定的 Auto 候选池中。请调整候选池、改选池内模型或切回 Auto。",
                en = "This step is pinned to Claude Code (opus), which is outside this task's locked Auto candidate pool. Adjust the pool, pin an in-pool model, or switch this step back to Auto.",
            ),
            BlockedCase(
                reason = BlockedReason.PoolConflict("pin", "claude-code", null),
                zh = "该步骤固定了 Claude Code（默认模型），但不在本次任务锁定的 Auto 候选池中。请调整候选池、改选池内模型或切回 Auto。",
                en = "This step is pinned to Claude Code (default model), which is outside this task's locked Auto candidate pool. Adjust the pool, pin an in-pool model, or switch this step back to Auto.",
            ),
            BlockedCase(
                reason = BlockedReason.PoolConflict("review", "codex", "gpt-5"),
                zh = "该审查步骤不能复用被审步骤使用的 Codex（gpt-5），且本次任务的 Auto 候选池中没有其他可用组合。",
                en = "This review step cannot reuse Codex (gpt-5) from the reviewed step, and no other usable candidate exists in this task's Auto candidate pool.",
            ),
            BlockedCase(
                reason = BlockedReason.PoolConflict("review", "codex", null),
                zh = "该审查步骤不能复用被审步骤使用的 Codex（默认模型），且本次任务的 Auto 候选池中没有其他可用组合。",
                en = "This review step cannot reuse Codex (default model) from the reviewed step, and no other usable candidate exists in this task's Auto candidate pool.",
            ),
            BlockedCase(
                reason = BlockedReason.Unknown,
                zh = "它还不能开始。",
                en = "It can't start yet.",
            ),
        )

        val forbidden = listOf("no_kettu", "not_ready", "not_allowed", "claude-code", "Kettu")
        for (item in cases) {
            YuyuStrings.currentLocale = "zh-CN"
            val zh = taskBlockedReasonText(item.reason, agentName, item.byAgent, nowMs, utc)
            assertEquals(item.zh, zh, item.reason.toString())
            for (token in forbidden) {
                assertFalse(zh.contains(token), "zh leaked $token in: $zh")
            }
            assertFalse(zh.contains("disabled"), "zh leaked disabled in: $zh")

            YuyuStrings.currentLocale = "en"
            val en = taskBlockedReasonText(item.reason, agentName, item.byAgent, nowMs, utc)
            assertEquals(item.en, en, item.reason.toString())
            for (token in forbidden) {
                assertFalse(en.contains(token), "en leaked $token in: $en")
            }
            if (item.reason is BlockedReason.Unusable) {
                assertFalse(en.contains("disabled"), "en leaked disabled in: $en")
            }
        }
    }

    @Test
    fun `formats computer-only blocked guidance in Chinese and English`() {
        val expected = listOf(
            BlockedReason.Limit("claude-code") to (
                "要忽略限额继续，请到电脑上处理。" to
                    "To ignore the limit and continue, use your computer."
                ),
            BlockedReason.HostOffline("Mac") to (
                "要转到本机续跑，请到电脑上处理。" to
                    "To run it locally instead, use your computer."
                ),
            BlockedReason.HostUnknown("Mac") to (
                "要转到本机续跑，请到电脑上处理。" to
                    "To run it locally instead, use your computer."
                ),
            BlockedReason.PoolUnavailable(
                empty = false,
                issues = listOf(BlockedReason.PoolIssue("claude-code", "sonnet", "limit")),
            ) to (
                "要调整候选池或忽略限额，请到电脑上处理。" to
                    "To change the Auto pool or ignore the limit, use your computer."
                ),
            BlockedReason.PoolUnavailable(empty = true, issues = emptyList()) to (
                "要调整候选池，请到电脑上处理。" to
                    "To change the Auto pool, use your computer."
                ),
            BlockedReason.PoolConflict("pin", "claude-code", "opus") to (
                "要调整候选池，请到电脑上处理。" to
                    "To change the Auto pool, use your computer."
                ),
            BlockedReason.PoolConflict("review", "codex", "gpt-5") to (
                "要允许同模型审查或调整候选池，请到电脑上处理。" to
                    "To allow the same model or change the Auto pool, use your computer."
                ),
        )

        for ((reason, pair) in expected) {
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals(pair.first, taskBlockedElsewhereText(reason), reason.toString())
            YuyuStrings.currentLocale = "en"
            assertEquals(pair.second, taskBlockedElsewhereText(reason), reason.toString())
        }

        val withoutGuidance = listOf(
            BlockedReason.Unusable("claude-code", "disabled"),
            BlockedReason.Tools(listOf("figma")),
            BlockedReason.NoAgent,
            BlockedReason.NoPicker,
            BlockedReason.Picking("r1"),
            BlockedReason.ProjectUnknown("Lab", "web"),
            BlockedReason.Unknown,
        )
        for (reason in withoutGuidance) {
            YuyuStrings.currentLocale = "zh-CN"
            assertNull(taskBlockedElsewhereText(reason), reason.toString())
            YuyuStrings.currentLocale = "en"
            assertNull(taskBlockedElsewhereText(reason), reason.toString())
        }
    }
}
