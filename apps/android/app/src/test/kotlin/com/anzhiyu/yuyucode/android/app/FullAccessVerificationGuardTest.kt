package com.anzhiyu.yuyucode.android.app

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

/**
 * Ensures every Full access mode or Bot grant entry point checks mayChooseFullAccess (via pickMode
 * or direct lock verification) when the user enabled Full access verification.
 */
class FullAccessVerificationGuardTest {

    private fun extractBalanced(text: String, openIndex: Int, openChar: Char, closeChar: Char): String {
        var depth = 0
        var i = openIndex
        while (i < text.length) {
            when (text[i]) {
                openChar -> depth += 1
                closeChar -> {
                    depth -= 1
                    if (depth == 0) return text.substring(openIndex, i + 1)
                }
            }
            i += 1
        }
        return text.substring(openIndex)
    }

    @Test
    fun `every PermissionModeSheet onSelect routes through pickMode`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")

        val callRegex = Regex("(?<!fun )\\bPermissionModeSheet\\s*\\(")
        val missing = mutableListOf<String>()
        var sheetCalls = 0

        root.walkTopDown()
            .filter { it.extension == "kt" }
            .sortedBy { it.relativeTo(root).invariantSeparatorsPath }
            .forEach { file ->
                val rel = file.relativeTo(root).invariantSeparatorsPath
                val text = file.readText()
                callRegex.findAll(text).forEach { match ->
                    sheetCalls += 1
                    val parenIdx = text.indexOf('(', match.range.first)
                    val args = extractBalanced(text, parenIdx, '(', ')')
                    val onSelectIdx = args.indexOf("onSelect")
                    if (onSelectIdx < 0) {
                        missing += "$rel (missing onSelect)"
                        return@forEach
                    }
                    val braceIdx = args.indexOf('{', onSelectIdx)
                    val lambda = if (braceIdx >= 0) extractBalanced(args, braceIdx, '{', '}') else ""
                    if ("pickMode(" !in lambda) {
                        val line = text.substring(0, match.range.first).count { it == '\n' } + 1
                        missing += "$rel:$line"
                    }
                }
            }

        assertTrue(sheetCalls >= 3, "Expected at least 3 PermissionModeSheet call sites, found $sheetCalls")
        assertEquals(emptyList<String>(), missing)
    }

    @Test
    fun `Bot settings and New Bot verify through mayChooseFullAccess before granting Full access`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")

        val botSettings = File(root, "ui/bots/BotSettingsScreen.kt").readText()
        val pendingFullIdx = botSettings.indexOf("pendingFullConfirm?.let")
        assertTrue(pendingFullIdx >= 0, "pendingFullConfirm block not found")
        val pendingFullBlock = extractBalanced(botSettings, botSettings.indexOf('{', pendingFullIdx), '{', '}')
        assertTrue(
            "mayChooseFullAccess(" in pendingFullBlock,
            "BotSettingsScreen.kt pendingFullConfirm must verify via mayChooseFullAccess()",
        )

        val chatLevelIdx = botSettings.indexOf("Default chat level")
        assertTrue(chatLevelIdx >= 0, "BotSettingsScreen.kt Default chat level not found")
        val chatLevelSlice = botSettings.substring(chatLevelIdx, minOf(botSettings.length, chatLevelIdx + 1800))
        assertTrue(
            "onRequestFullChatLevel" in chatLevelSlice || "mayChooseFullAccess(" in chatLevelSlice,
            "BotSettingsScreen.kt Default chat level must gate Full access behind mayChooseFullAccess()",
        )

        val newBot = File(root, "ui/bots/NewBotScreen.kt").readText()
        assertTrue(
            "mayChooseFullAccess(" in newBot,
            "NewBotScreen.kt must verify via mayChooseFullAccess() when granting Full access",
        )
        val newBotLevelIdx = newBot.indexOf("Default chat level")
        assertTrue(newBotLevelIdx >= 0, "NewBotScreen.kt Default chat level not found")
        val newBotLevelSlice = newBot.substring(newBotLevelIdx, minOf(newBot.length, newBotLevelIdx + 3500))
        assertTrue(
            "BotGrantLevel.FULL" in newBotLevelSlice &&
                ("confirmFull" in newBotLevelSlice || "mayChooseFullAccess(" in newBotLevelSlice),
            "NewBotScreen.kt Default chat level must gate BotGrantLevel.FULL behind confirmation + mayChooseFullAccess()",
        )
    }

    @Test
    fun `startMode patches route through pickMode`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        assertTrue(root.isDirectory, "sources not found from ${File("").absolutePath}")

        val startModeCall = Regex("\\.startMode\\s*\\(")
        val unverified = mutableListOf<String>()
        var callSites = 0

        root.walkTopDown()
            .filter { it.extension == "kt" }
            .sortedBy { it.relativeTo(root).invariantSeparatorsPath }
            .forEach { file ->
                val rel = file.relativeTo(root).invariantSeparatorsPath
                val text = file.readText()
                startModeCall.findAll(text).forEach { match ->
                    callSites += 1
                    val clickableIdx = text.lastIndexOf(".clickable", match.range.first)
                    val block = if (clickableIdx >= 0) {
                        val braceIdx = text.indexOf('{', clickableIdx)
                        if (braceIdx >= 0) extractBalanced(text, braceIdx, '{', '}') else ""
                    } else {
                        ""
                    }
                    if ("pickMode(" !in block) {
                        val line = text.substring(0, match.range.first).count { it == '\n' } + 1
                        unverified += "$rel:$line"
                    }
                }
            }

        assertTrue(callSites >= 1, "Expected at least 1 startMode() call site, found $callSites")
        assertEquals(emptyList<String>(), unverified)
    }

    @Test
    fun `relaxing host, computer use, sync, and Bot SSH exec settings verify via mayChooseFullAccess`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")

        // 1. Turning Computer use ON verifies via mayChooseFullAccess()
        val computerLive = File(root, "ui/live/ComputerLiveScreen.kt").readText()
        val cuaIdx = computerLive.indexOf("setComputerUseEnabled(")
        assertTrue(cuaIdx >= 0, "setComputerUseEnabled call not found in ComputerLiveScreen.kt")
        val cuaContext = computerLive.substring(maxOf(0, cuaIdx - 300), cuaIdx)
        assertTrue(
            "mayChooseFullAccess(" in cuaContext,
            "ComputerLiveScreen.kt must verify via mayChooseFullAccess() before enabling Computer use",
        )

        // 2. Bot SSH READ -> EXEC and adding SSH EXEC verify via mayChooseFullAccess()
        val botSettings = File(root, "ui/bots/BotSettingsScreen.kt").readText()
        val applySshIdx = botSettings.indexOf("fun applySshLevel(")
        assertTrue(applySshIdx >= 0, "applySshLevel not found in BotSettingsScreen.kt")
        val applySshBlock = extractBalanced(botSettings, botSettings.indexOf('{', applySshIdx), '{', '}')
        assertTrue(
            "BotSshGrantLevel.EXEC" in applySshBlock &&
                ("onRequestSshExec(" in applySshBlock || "mayChooseFullAccess(" in applySshBlock),
            "BotSettingsScreen.kt applySshLevel must gate upgrading to EXEC",
        )
        val onReqSshIdx = botSettings.indexOf("onRequestSshExec =")
        assertTrue(onReqSshIdx >= 0, "onRequestSshExec callback not found in BotSettingsScreen.kt")
        val onReqSshBlock = extractBalanced(botSettings, botSettings.indexOf('{', onReqSshIdx), '{', '}')
        assertTrue(
            "mayChooseFullAccess(" in onReqSshBlock,
            "BotSettingsScreen.kt onRequestSshExec must verify via mayChooseFullAccess()",
        )
        val addResIdx = botSettings.indexOf("BotAddResourceSheet(")
        assertTrue(addResIdx >= 0, "BotAddResourceSheet not found in BotSettingsScreen.kt")
        val addResBlock = extractBalanced(botSettings, botSettings.indexOf('(', addResIdx), '(', ')')
        assertTrue(
            "BotSshGrantLevel.EXEC" in addResBlock && "mayChooseFullAccess(" in addResBlock,
            "BotSettingsScreen.kt BotAddResourceSheet onAdd must verify SSH EXEC via mayChooseFullAccess()",
        )

        val newBot = File(root, "ui/bots/NewBotScreen.kt").readText()
        val newBotAddIdx = newBot.indexOf("BotAddResourceSheet(")
        assertTrue(newBotAddIdx >= 0, "BotAddResourceSheet not found in NewBotScreen.kt")
        val newBotAddBlock = extractBalanced(newBot, newBot.indexOf('(', newBotAddIdx), '(', ')')
        assertTrue(
            "BotSshGrantLevel.EXEC" in newBotAddBlock && "mayChooseFullAccess(" in newBotAddBlock,
            "NewBotScreen.kt BotAddResourceSheet onAdd must verify SSH EXEC via mayChooseFullAccess()",
        )

        // 3. Relaxing Cloud sync security toggles verifies via mayChooseFullAccess()
        val syncScreen = File(root, "ui/hosts/HostRemoteFilesAndSyncScreens.kt").readText()
        for (rpc in listOf("setSyncAutoTrustHandoff(", "setSyncRequireExecutableGate(")) {
            val idx = syncScreen.indexOf(rpc)
            assertTrue(idx >= 0, "$rpc not found in HostRemoteFilesAndSyncScreens.kt")
            val ctx = syncScreen.substring(maxOf(0, idx - 350), idx)
            assertTrue(
                "mayChooseFullAccess(" in ctx,
                "HostRemoteFilesAndSyncScreens.kt $rpc must verify via mayChooseFullAccess() when relaxing",
            )
        }

        // 4. Relaxing remote port-forward / inbox confirm switches verifies via mayChooseFullAccess()
        val hostManage = File(root, "ui/hosts/HostManageAndSettingsScreens.kt").readText()
        val updateSettingsIdx = hostManage.indexOf("fun updateSettings(")
        assertTrue(updateSettingsIdx >= 0, "updateSettings not found in HostManageAndSettingsScreens.kt")
        val updateSettingsBlock = extractBalanced(hostManage, hostManage.indexOf('{', updateSettingsIdx), '{', '}')
        assertTrue(
            "mayChooseFullAccess(" in updateSettingsBlock,
            "HostManageAndSettingsScreens.kt updateSettings must verify relaxing changes via mayChooseFullAccess()",
        )
        assertTrue(
            "allowUserForwards(on), verifyRelaxing = on" in hostManage &&
                "allowLanForwards(on), verifyRelaxing = on" in hostManage &&
                "inboxRequireConfirm(on), verifyRelaxing = !on" in hostManage,
            "HostManageAndSettingsScreens.kt relaxing remote switches must set verifyRelaxing",
        )
    }
}
