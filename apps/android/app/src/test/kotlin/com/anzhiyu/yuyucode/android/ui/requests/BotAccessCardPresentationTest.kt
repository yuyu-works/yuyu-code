package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotSshAccessEntry
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry
import java.io.File
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

/** Bot access cards state grant level, whole-computer scope, full path, SSH level, and production badge. */
class BotAccessCardPresentationTest {

    private lateinit var prevLocale: String

    @BeforeEach
    fun setUp() {
        prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = prevLocale
    }

    @Test
    fun `full access without a path states both Whole computer and Full access in both languages`() {
        val entry = BotTargetAccessEntry(
            id = "t1",
            hostName = "Work Mac",
            requestedProjectPath = null,
            level = BotGrantLevel.FULL,
            reason = "Needs to check builds",
        )
        YuyuStrings.currentLocale = "en"
        val enLines = buildBotTargetAccessCardSummary(entry).displayLines.joinToString("\n")
        assertTrue("Whole computer" in enLines, enLines)
        assertTrue("Full access" in enLines, enLines)

        YuyuStrings.currentLocale = "zh-CN"
        val zhLines = buildBotTargetAccessCardSummary(entry).displayLines.joinToString("\n")
        assertTrue("整台电脑" in zhLines, zhLines)
        assertTrue("完全访问" in zhLines, zhLines)
    }

    @Test
    fun `project and folder grants keep the full path and mark hidden characters`() {
        val fullPath = "/Users/alice/company/secret-parent/my-app"
        val entry = BotTargetAccessEntry(
            id = "t2",
            hostName = "Work\u202EMac",
            requestedProjectName = "my-app",
            requestedProjectPath = fullPath,
            requestedFolder = true,
            level = BotGrantLevel.COMMANDS,
            reason = "Run\u202Etests",
        )
        val summary = buildBotTargetAccessCardSummary(entry)
        assertFalse(summary.isWholeComputer)
        assertEquals(fullPath, summary.fullPath)
        assertEquals("Work[U+202E]Mac", summary.hostName)
        assertEquals("Run[U+202E]tests", summary.reason)
        assertTrue(fullPath in summary.displayLines)
        assertTrue("Commands" in summary.displayLines)
    }

    @Test
    fun sshAccessNamesTheServerWithoutHidingItsAddress() {
        val entry = YuyuJson.decodeFromString<BotSshAccessEntry>(
            """{"id":"ssh","alias":"db","name":"生产\n库\u202E","endpoint":"ops@10.0.1.10","production":true}""",
        )
        val request = ThreadRequest.BotSshAccess(entry)
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("生产 ↵ 库[U+202E]（ops@10.0.1.10）", requestHeadline(request))
        val summary = buildBotSshAccessCardSummary(entry)
        assertEquals("生产 ↵ 库[U+202E]", summary.title)
        assertEquals("ops@10.0.1.10", summary.endpoint)
        assertEquals("生产环境", summary.productionLabel)
        val old = BotSshAccessEntry("old", alias = "db", endpoint = "ops@10.0.1.10")
        assertEquals("db", requestHeadline(ThreadRequest.BotSshAccess(old)))
    }

    @Test
    fun `production exec SSH grant states both Exec and Production in both languages`() {
        val entry = BotSshAccessEntry(
            id = "s1",
            alias = "prod-db",
            endpoint = "root@10.0.0.1",
            production = true,
            level = BotSshGrantLevel.EXEC,
            reason = "Restart service",
        )
        YuyuStrings.currentLocale = "en"
        val enLines = buildBotSshAccessCardSummary(entry).displayLines
        assertTrue("Exec" in enLines, "$enLines")
        assertTrue("Production" in enLines, "$enLines")

        YuyuStrings.currentLocale = "zh-CN"
        val zhLines = buildBotSshAccessCardSummary(entry).displayLines
        assertTrue("执行" in zhLines, "$zhLines")
        assertTrue("生产环境" in zhLines, "$zhLines")
    }

    @Test
    fun `read-only non-production SSH grant omits production label and keeps Read level`() {
        val entry = BotSshAccessEntry(
            id = "s2",
            alias = "staging-1",
            endpoint = "ops@10.0.1.5",
            production = false,
            level = BotSshGrantLevel.READ,
        )
        val summary = buildBotSshAccessCardSummary(entry)
        assertEquals("Read", summary.levelLabel)
        assertEquals(null, summary.productionLabel)
    }

    @Test
    fun `dock and timeline Bot access cards render grant level, full path, SSH level, and production badge`() {
        val root = File("src/main/kotlin/com/anzhiyu/yuyucode/android")
        val dock = File(root, "ui/requests/RequestDockAndCards.kt").readText()

        val targetBody = dock.substringAfter("private fun BotTargetAccessRequestBody(")
            .substringBefore("private fun BotSshAccessRequestBody(")
        assertTrue("summary.projectNote" in targetBody && "summary.preview?.let" in targetBody)
        assertTrue("BotGrantLevelPill(" in targetBody, "BotTargetAccessRequestBody must render BotGrantLevelPill")
        assertTrue("ExpandableRequestText(" in targetBody, "BotTargetAccessRequestBody must show full path via ExpandableRequestText")

        val sshBody = dock.substringAfter("private fun BotSshAccessRequestBody(")
            .substringBefore("private fun BotChannelReplyRequestBody(")
        assertTrue("BotSshLevelPill(" in sshBody, "BotSshAccessRequestBody must render BotSshLevelPill")
        assertTrue("entry.production" in sshBody, "BotSshAccessRequestBody must mark production servers")

        val botCards = File(root, "ui/bots/BotThreadCardsV2.kt").readText()
        val timelineTarget = botCards.substringAfter("fun BotTargetAccessCard(")
            .substringBefore("private fun BotTargetAccessLine(")
        assertTrue("summary.projectNote" in timelineTarget && "preview = summary.preview" in timelineTarget)
        assertFalse("shortenGrantPath(" in timelineTarget, "BotTargetAccessCard must not shorten the requested path")
        assertTrue("ExpandableRequestText(" in timelineTarget, "BotTargetAccessCard must show full path via ExpandableRequestText")
    }

    @Test
    fun `handoff target access names target Bot, preserves full prompt text, and does not claim Whole computer`() {
        val longText = "Step ".repeat(200) + "FINAL_SENTENCE"
        val entry = BotTargetAccessEntry(
            id = "t-ho",
            hostName = "Work Mac",
            requestedProjectPath = null,
            level = BotGrantLevel.READ,
            handoff = BotTargetAccessEntry.HandoffAsk(
                botId = "b2",
                name = "Deployer",
                handle = "deploy",
                text = longText,
            ),
        )

        YuyuStrings.currentLocale = "zh-CN"
        val zh = buildBotTargetAccessCardSummary(entry)
        assertTrue(zh.isHandoff)
        assertFalse(zh.isWholeComputer)
        assertEquals("把活转交给 Deployer (@deploy)", zh.title)
        assertEquals("Bot 转交", zh.scopeLabel)
        assertEquals(longText, zh.handoffText)
        val incomplete = entry.copy(reason = longText.take(500), handoff = entry.handoff!!.copy(text = ""))
        assertTrue(buildBotTargetAccessCardSummary(incomplete).handoffText == null)
        assertFalse(zh.displayLines.joinToString("\n").contains("整台电脑"))

        YuyuStrings.currentLocale = "en"
        val en = buildBotTargetAccessCardSummary(entry)
        assertEquals("Hand off to Deployer (@deploy)", en.title)
        assertEquals("Bot handoff", en.scopeLabel)
        assertTrue(en.handoffText!!.endsWith("FINAL_SENTENCE"))

        val dockSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val dockHandoff = dockSrc
            .substringAfter("if (summary.isHandoff) {")
            .substringBefore("val registerOnly = entry.registerProjectOnly")
        assertTrue("ExpandableRequestText(" in dockHandoff, "Dock handoff card must render full text with ExpandableRequestText")
        assertFalse("allow_permanent" in dockHandoff, "Dock handoff card must only offer allow_once and decline")

        val threadSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotThreadCardsV2.kt").readText()
        val threadHandoff = threadSrc
            .substringAfter("} else if (isHandoff) {")
            .substringBefore("} else if (registerOnly) {")
        assertTrue("ALLOW_ONCE" in threadHandoff)
        assertFalse("ALLOW_PERMANENT" in threadHandoff, "Thread handoff card must only offer allow_once and decline")
    }
}
