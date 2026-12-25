package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

/**
 * Ensures every code path that allows an agent, Bot, task, artifact, or workflow request
 * either dispatches through RequestAnswers or verifies through mayAllow / verifyAllow / verifiedGivenHere.
 */
class ApprovalVerificationGuardTest {

    private val allowingRpcs = listOf(
        "respondToPermission",
        "answerDeviceAccess",
        "answerProjectMcp",
        "answerExtensionChange",
        "answerMcpChange",
        "answerBrowserOrigin",
        "answerComputerApp",
        "answerProjectHooks",
        "answerSettingsChange",
        "answerSurfaceAccess",
        "answerWorkflowSuggestion",
        "answerBotChange",
        "answerBotTargetAccess",
        "answerBotSshAccess",
        "answerBotChannelReply",
        "answerBotChannelGroup",
        "answerSshAccess",
        "answerSshExec",
        "answerSshRollout",
        "answerRoutineChange",
        "reviewRound",
        "answerStep",
        "approveWorkflow",
        "answerConsent",
        "installPlugin",
        "applyPluginUpdate",
        "answerPublish",
        "answerDecision",
    )

    @Test
    fun `every allowing request RPC outside RequestAnswers verifies before sending`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")

        val rpcCall = Regex(
            "(?:client|it)\\.(${allowingRpcs.joinToString("|")})\\s*\\(",
        )
        val verificationGate = Regex(
            "answers\\.(?:send|verifiedGivenHere|verifyAllow)\\s*\\(|\\bmayAllow\\s*\\(",
        )
        val declineOnlyCall = Regex(
            "(?:approve\\s*=\\s*false|join\\s*=\\s*false|allow\\s*=\\s*false)",
        )

        val unverified = mutableListOf<String>()
        root.walkTopDown()
            .filter { it.extension == "kt" }
            .sortedBy { it.relativeTo(root).invariantSeparatorsPath }
            .forEach { file ->
                val rel = file.relativeTo(root).invariantSeparatorsPath
                if (rel == "app/RequestAnswers.kt") return@forEach
                val lines = file.readLines()
                lines.forEachIndexed { idx, rawLine ->
                    val code = rawLine.substringBefore("//")
                    val match = rpcCall.find(code) ?: return@forEachIndexed
                    val method = match.groupValues[1]
                    val callWindow = lines.subList(idx, minOf(lines.size, idx + 8))
                        .joinToString(" ") { it.substringBefore("//") }
                    if (declineOnlyCall.containsMatchIn(callWindow)) return@forEachIndexed

                    val beforeWindow = lines.subList(maxOf(0, idx - 32), idx + 1)
                        .joinToString("\n") { it.substringBefore("//") }
                    val verified = verificationGate.containsMatchIn(beforeWindow)
                    if (!verified) {
                        unverified += "$rel:${idx + 1} ($method)"
                    }
                }
            }

        assertEquals(emptyList<String>(), unverified)
    }

    @Test
    fun `HostModel Bot answer helpers verify instead of using bare givenHere`() {
        val hostModel = File("src/main/kotlin/com/anzhiyu/yuyucode/android/app/HostModel.kt")
        assertTrue(hostModel.isFile)
        val text = hostModel.readText()
        for (fnName in listOf(
            "answerBotTargetAccess",
            "answerBotSshAccess",
            "answerBotChannelReply",
            "answerBotChannelGroup",
        )) {
            val start = text.indexOf("suspend fun $fnName(")
            assertTrue(start >= 0, "HostModel.$fnName missing")
            val nextFun = text.indexOf("suspend fun ", start + 12).takeIf { it > start } ?: text.length
            val body = text.substring(start, nextFun)
            assertTrue(
                "answers.verifiedGivenHere(" in body || "answers.verifyAllow(" in body,
                "HostModel.$fnName must verify via answers.verifiedGivenHere or answers.verifyAllow",
            )
        }
    }
}
