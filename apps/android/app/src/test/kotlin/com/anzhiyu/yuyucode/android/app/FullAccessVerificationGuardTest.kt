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
            "BotSettingsScreen.kt BotAddResourceSheet must verify SSH EXEC via mayChooseFullAccess()",
        )

        assertTrue("botSshTarget(" in applySshBlock)
        assertTrue(onReqSshBlock.indexOf("saveSshGrant(") > onReqSshBlock.indexOf("mayChooseFullAccess("))
        val execIdx = addResBlock.indexOf("onSshExecution =")
        assertTrue(execIdx >= 0, "The resource sheet must pass the selected server to settings")
        val exec = extractBalanced(addResBlock, addResBlock.indexOf('{', execIdx), '{', '}')
        assertTrue("server.botSshTarget(" in exec && "mayChooseFullAccess(" in exec)
        assertTrue(exec.indexOf("saveSshGrant(") > exec.indexOf("mayChooseFullAccess("))
        val saveIdx = botSettings.indexOf("fun saveSshGrant(")
        assertTrue(saveIdx >= 0)
        val save = extractBalanced(botSettings, botSettings.indexOf('{', saveIdx), '{', '}')
        assertTrue("host.state.value" in save && "shown == null" in save && "shown !=" in save)
        val check = save.indexOf("sshServers.botSshTarget(")
        assertTrue(check >= 0 && save.indexOf("saveChanges(") > check)
        val changesIdx = botSettings.indexOf("fun saveChanges(")
        assertTrue(changesIdx >= 0)
        val changes = extractBalanced(botSettings, botSettings.indexOf('{', changesIdx), '{', '}')
        val base = changes.indexOf("changes.copy(baseGrants = bot.effectiveGrants)")
        assertTrue(base >= 0 && changes.indexOf("host.updateBot(bot.id, edit)") > base)

        val newBot = File(root, "ui/bots/NewBotScreen.kt").readText()
        val newBotAddIdx = newBot.indexOf("BotAddResourceSheet(")
        assertTrue(newBotAddIdx >= 0, "BotAddResourceSheet not found in NewBotScreen.kt")
        val newBotAddBlock = extractBalanced(newBot, newBot.indexOf('(', newBotAddIdx), '(', ')')
        val onSshExecMatch = Regex("\\bonSshExecution\\s*=").find(newBotAddBlock)
        assertTrue(onSshExecMatch != null, "onSshExecution callback not found in NewBotScreen.kt BotAddResourceSheet")
        var onSshExecBraceIdx = onSshExecMatch!!.range.last + 1
        while (onSshExecBraceIdx < newBotAddBlock.length && newBotAddBlock[onSshExecBraceIdx].isWhitespace()) {
            onSshExecBraceIdx += 1
        }
        assertTrue(
            onSshExecBraceIdx < newBotAddBlock.length && newBotAddBlock[onSshExecBraceIdx] == '{',
            "onSshExecution must be a lambda in NewBotScreen.kt BotAddResourceSheet",
        )
        val onSshExecBlock = extractBalanced(newBotAddBlock, onSshExecBraceIdx, '{', '}')
        val reqSshExecIdx = onSshExecBlock.indexOf("requestSshExecution(")
        assertTrue(
            reqSshExecIdx >= 0,
            "NewBotScreen.kt BotAddResourceSheet onSshExecution must call requestSshExecution()",
        )
        val reqParenIdx = onSshExecBlock.indexOf('(', reqSshExecIdx)
        val reqArgs = extractBalanced(onSshExecBlock, reqParenIdx, '(', ')')
        var trailingIdx = reqParenIdx + reqArgs.length
        while (trailingIdx < onSshExecBlock.length && onSshExecBlock[trailingIdx].isWhitespace()) {
            trailingIdx += 1
        }
        val reqTrailingLambda = if (trailingIdx < onSshExecBlock.length && onSshExecBlock[trailingIdx] == '{') {
            extractBalanced(onSshExecBlock, trailingIdx, '{', '}')
        } else {
            ""
        }
        assertTrue(
            "mayChooseFullAccess(" in reqArgs || "mayChooseFullAccess(" in reqTrailingLambda,
            "NewBotScreen.kt BotAddResourceSheet onSshExecution must pass mayChooseFullAccess() into requestSshExecution()",
        )

        val sheetDefIdx = botSettings.indexOf("fun BotAddResourceSheet(")
        assertTrue(sheetDefIdx >= 0, "fun BotAddResourceSheet not found in BotSettingsScreen.kt")
        val sheetParamsIdx = botSettings.indexOf('(', sheetDefIdx)
        val sheetParams = extractBalanced(botSettings, sheetParamsIdx, '(', ')')
        val sheetBodyIdx = botSettings.indexOf('{', sheetParamsIdx + sheetParams.length)
        assertTrue(sheetBodyIdx >= 0, "BotAddResourceSheet body not found in BotSettingsScreen.kt")
        val sheetBody = extractBalanced(botSettings, sheetBodyIdx, '{', '}')
        val sshBranchIdx = sheetBody.indexOf("ResourcePickerKind.Ssh ->")
        assertTrue(sshBranchIdx >= 0, "ResourcePickerKind.Ssh branch not found in BotAddResourceSheet")
        val sshBranch = extractBalanced(sheetBody, sheetBody.indexOf('{', sshBranchIdx), '{', '}')
        assertEquals(
            1,
            Regex("\\bBotGrant\\.Ssh\\s*\\(").findAll(sheetBody).count(),
            "BotAddResourceSheet must only construct BotGrant.Ssh in ResourcePickerKind.Ssh",
        )
        assertTrue("BotGrant.Ssh(" in sshBranch, "ResourcePickerKind.Ssh branch must construct BotGrant.Ssh")
        val sshClickMatches = Regex("\\.clickable\\s*\\{").findAll(sshBranch).toList()
        assertEquals(
            1,
            sshClickMatches.size,
            "Expected a single clickable handler in BotAddResourceSheet ResourcePickerKind.Ssh",
        )
        val sshClickBlock = extractBalanced(sshBranch, sshBranch.indexOf('{', sshClickMatches.single().range.first), '{', '}')
        val sshIfMatch = Regex("\\bif\\s*\\(").find(sshClickBlock)
        assertTrue(sshIfMatch != null, "BotAddResourceSheet SSH click must branch on SSH EXEC")
        val sshIfCondIdx = sshClickBlock.indexOf('(', sshIfMatch!!.range.first)
        val sshIfCond = extractBalanced(sshClickBlock, sshIfCondIdx, '(', ')')
        val execGuardCond = Regex(
            "^\\(\\s*(?:" +
                "(?:candidate\\.level|sshLevel)\\s*==\\s*BotSshGrantLevel\\.EXEC\\s*&&\\s*onSshExecution\\s*!=\\s*null|" +
                "onSshExecution\\s*!=\\s*null\\s*&&\\s*(?:candidate\\.level|sshLevel)\\s*==\\s*BotSshGrantLevel\\.EXEC" +
                ")\\s*\\)$",
        )
        assertTrue(
            execGuardCond.matches(sshIfCond),
            "BotAddResourceSheet SSH click must gate BotSshGrantLevel.EXEC with onSshExecution != null",
        )
        assertTrue(
            "onAdd(" !in sshClickBlock.substring(0, sshIfMatch.range.first),
            "BotAddResourceSheet SSH click must not call onAdd() before checking SSH EXEC",
        )
        var sshThenIdx = sshIfCondIdx + sshIfCond.length
        while (sshThenIdx < sshClickBlock.length && sshClickBlock[sshThenIdx].isWhitespace()) {
            sshThenIdx += 1
        }
        assertTrue(
            sshThenIdx < sshClickBlock.length && sshClickBlock[sshThenIdx] == '{',
            "BotAddResourceSheet SSH EXEC branch must have a block body",
        )
        val sshThenBlock = extractBalanced(sshClickBlock, sshThenIdx, '{', '}')
        assertTrue(
            "onSshExecution(" in sshThenBlock && "onAdd(" !in sshThenBlock,
            "BotAddResourceSheet SSH EXEC branch must route only to onSshExecution(), never onAdd()",
        )
        val afterSshThen = sshClickBlock.substring(sshThenIdx + sshThenBlock.length, sshClickBlock.length - 1).trim()
        val elseMatch = Regex("^else\\b").find(afterSshThen)
        assertTrue(
            elseMatch != null,
            "BotAddResourceSheet SSH click must keep onAdd() in the else branch so EXEC cannot fall through",
        )
        val elseRest = afterSshThen.substring(elseMatch!!.range.last + 1).trim()
        val onAddOnlyInElse = if (elseRest.startsWith("{")) {
            val elseBlock = extractBalanced(elseRest, 0, '{', '}')
            "onAdd(" in elseBlock && elseRest.substring(elseBlock.length).isBlank()
        } else {
            val onAddParen = elseRest.indexOf('(')
            elseRest.startsWith("onAdd(") &&
                onAddParen >= 0 &&
                elseRest.substring(onAddParen + extractBalanced(elseRest, onAddParen, '(', ')').length).isBlank()
        }
        assertTrue(
            onAddOnlyInElse,
            "BotAddResourceSheet SSH click must call onAdd() only in the else branch",
        )
        assertEquals(
            1,
            Regex("\\bonAdd\\s*\\(").findAll(sshBranch).count(),
            "BotAddResourceSheet ResourcePickerKind.Ssh must have no other onAdd() call",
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
