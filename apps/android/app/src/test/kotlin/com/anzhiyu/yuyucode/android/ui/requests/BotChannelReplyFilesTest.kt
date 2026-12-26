package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.kit.model.BotChannelReplyEntry
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class BotChannelReplyFilesTest {

    private lateinit var savedLocale: String

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
    }

    @Test
    fun `formats file name, kind, size, hidden characters, and unsent problems in English and Chinese`() {
        val secretFile = BotChannelReplyEntry.ReplyFile(
            name = "invoice\u202Egpj.exe",
            size = 2048,
            kind = BotChannelReplyEntry.FileKind.FILE,
            problem = null,
        )
        val imageFile = BotChannelReplyEntry.ReplyFile(
            name = "shot.png",
            size = 512,
            kind = BotChannelReplyEntry.FileKind.IMAGE,
            problem = BotChannelReplyEntry.ReplyFile.Problem.UNSUPPORTED,
        )
        val missingFile = BotChannelReplyEntry.ReplyFile(
            name = "a.zip",
            size = 10,
            kind = BotChannelReplyEntry.FileKind.FILE,
            problem = BotChannelReplyEntry.ReplyFile.Problem.MISSING,
        )
        val changedFile = BotChannelReplyEntry.ReplyFile(
            name = "b.txt",
            size = 10,
            kind = BotChannelReplyEntry.FileKind.FILE,
            problem = BotChannelReplyEntry.ReplyFile.Problem.CHANGED,
        )

        YuyuStrings.currentLocale = "en"
        val enSecret = formatBotChannelReplyFile(secretFile)
        assertTrue(enSecret.name.contains("[U+202E]"), "Hidden bidi char must be surfaced: ${enSecret.name}")
        assertEquals("File", enSecret.kindLabel)
        assertEquals("2.0 KB", enSecret.sizeLabel)
        assertNull(enSecret.problemLabel)

        val enImage = formatBotChannelReplyFile(imageFile)
        assertEquals("Image", enImage.kindLabel)
        assertEquals("512 B", enImage.sizeLabel)
        assertEquals("This channel cannot send files yet", enImage.problemLabel)
        assertEquals("Not found, will not be sent", formatBotChannelReplyFile(missingFile).problemLabel)
        assertEquals("Changed since, will not be sent", formatBotChannelReplyFile(changedFile).problemLabel)

        YuyuStrings.currentLocale = "zh-CN"
        val zhImage = formatBotChannelReplyFile(imageFile)
        assertEquals("图片", zhImage.kindLabel)
        assertEquals("这个渠道还不能发文件", zhImage.problemLabel)
        assertNotEquals(enImage.problemLabel, zhImage.problemLabel)
        assertEquals("找不到了，不会发出", formatBotChannelReplyFile(missingFile).problemLabel)
        assertEquals("改过了，不会发出", formatBotChannelReplyFile(changedFile).problemLabel)
    }

    @Test
    fun `formats ask with sender and text`() {
        val withSender = formatBotChannelReplyAsk(BotChannelReplyEntry.Ask("Alice", "Attach .env?"))
        assertEquals("Alice: Attach .env?", withSender)

        val noSender = formatBotChannelReplyAsk(BotChannelReplyEntry.Ask(null, "Send logs"))
        assertEquals("Send logs", noSender)

        assertNull(formatBotChannelReplyAsk(BotChannelReplyEntry.Ask("Alice", "   ")))
    }

    @Test
    fun `many attached files fold and block sending until expanded while keep is never blocked`() = runTest {
        assertFalse(botChannelReplyFilesShouldFold(fileCount = 3, compact = true))
        assertTrue(botChannelReplyFilesShouldFold(fileCount = 4, compact = true))
        assertFalse(botChannelReplyFilesShouldFold(fileCount = 4, compact = false))
        assertTrue(botChannelReplyFilesShouldFold(fileCount = 5, compact = false))
        assertFalse(botChannelReplyFilesShouldFold(fileCount = 10, compact = true, collapsible = false))

        var now = 1_000L
        val folds = RequestFolds(clockMs = { now })
        var showAll by mutableStateOf(false)
        withComposition(
            content = {
                RequestFoldsScope(folds) {
                    RegisterRequestFold(
                        folded = botChannelReplyFilesShouldFold(fileCount = 5, compact = true) && !showAll,
                    ) { showAll = true }
                }
            },
        ) { pumpFrame ->
            assertTrue(folds.any)
            assertFalse(folds.interceptAllow(allows = false))
            assertTrue(folds.interceptAllow(allows = true))
            pumpFrame()
            assertTrue(showAll)
            assertFalse(folds.any)
            now += ANSWER_PAUSE_MS
            assertFalse(folds.interceptAllow(allows = true))
        }
    }

    @Test
    fun `both dock and thread channel reply cards show files, ask, and fold gating`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        val dockSrc = File(root, "ui/requests/RequestDockAndCards.kt").readText()
        val dockFn = dockSrc
            .substringAfter("private fun BotChannelReplyRequestBody(")
            .substringBefore("private fun BotWorkRequestBody(")
        assertTrue("BotChannelReplyAskLine(" in dockFn, "Dock channel reply card must show ask")
        assertTrue("BotChannelReplyFilesSection(" in dockFn, "Dock channel reply card must list files")

        val threadSrc = File(root, "ui/bots/BotThreadCardsV2.kt").readText()
        val cardFn = threadSrc
            .substringAfter("fun BotChannelReplyCard(")
            .substringBefore("private fun BotChannelReplyLine(")
        assertTrue("BotChannelReplyFilesSection(" in cardFn, "Thread channel reply card must list files")
        assertTrue("RequestFoldsScope(" in cardFn, "Thread channel reply card must wrap RequestFoldsScope")
        assertTrue("folds.interceptAllow(" in cardFn, "Thread channel reply card must gate Send on RequestFolds")
    }

    @Test
    fun `channel reply edit sheet scrolls long body and attachments while keeping Send edited pinned`() {
        val threadSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotThreadCardsV2.kt").readText()
        val editSheet = threadSrc
            .substringAfter("if (editingOpen) {")
            .substringBefore("private fun BotChannelReplyLine(")
        assertTrue(".imePadding()" in editSheet, "Edit sheet must account for software keyboard")
        val scrollIdx = editSheet.indexOf(".verticalScroll(rememberScrollState())")
        val weightIdx = editSheet.indexOf(".weight(1f, fill = false)")
        val filesIdx = editSheet.indexOf("BotChannelReplyFilesSection(")
        val actionsIdx = editSheet.indexOf("AnswerRow {")
        val sendEditedIdx = editSheet.indexOf("Send edited")
        assertTrue(weightIdx >= 0 && scrollIdx > weightIdx, "Edit sheet body must scroll inside a weighted container")
        assertTrue(filesIdx > scrollIdx, "Attachment list must sit inside the scrollable body")
        assertTrue(actionsIdx > filesIdx && sendEditedIdx > actionsIdx, "AnswerRow with Send edited must stay pinned below scroll area")
    }
}
