package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.system.YuyuAppIcon
import java.util.Locale
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class YuyuStringsFormatTest {
    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    @Test
    fun chineseTemplateDropsSpacesAroundAChineseWord() {
        assertEquals(
            "这台设备会立刻断开，要重新配对。",
            YuyuStrings.formatAppleTemplate("这台 %@ 会立刻断开，要重新配对。", Locale.SIMPLIFIED_CHINESE, "设备"),
        )
    }

    @Test
    fun latinNamesKeepTheirSpaces() {
        assertEquals(
            "这台 Pixel 会立刻断开",
            YuyuStrings.formatAppleTemplate("这台 %@ 会立刻断开", Locale.SIMPLIFIED_CHINESE, "Pixel"),
        )
    }

    @Test
    fun englishInflectionTracksSequentialPlaceholderIndex() {
        assertEquals(
            "Pixel joined 1 computer",
            YuyuStrings.formatAppleTemplate("%@ joined ^[%lld computer](inflect: true)", Locale.US, "Pixel", 1),
        )
        assertEquals(
            "Pixel joined 2 computers",
            YuyuStrings.formatAppleTemplate("%@ joined ^[%lld computer](inflect: true)", Locale.US, "Pixel", 2),
        )
        assertEquals(
            "Mac has 2 unsaved files. Save on the computer first, skip it, or restart without saving.",
            YuyuStrings.formatAppleTemplate(
                "%@ has ^[%lld unsaved file](inflect: true). Save on the computer first, skip it, or restart without saving.",
                Locale.US,
                "Mac",
                2,
            ),
        )
        assertEquals(
            "1 selected · 3 computers",
            YuyuStrings.formatAppleTemplate("%lld selected · ^[%lld computer](inflect: true)", Locale.US, 1, 3),
        )
        assertEquals(
            "3 selected · 1 computer",
            YuyuStrings.formatAppleTemplate("%lld selected · ^[%lld computer](inflect: true)", Locale.US, 3, 1),
        )
        assertEquals(
            "1 match in 3 files · searched on Mac",
            YuyuStrings.formatAppleTemplate(
                "^[%lld match](inflect: true) in ^[%lld file](inflect: true) · searched on %@",
                Locale.US,
                1,
                3,
                "Mac",
            ),
        )
        assertEquals(
            "2 matches in 1 file · searched on Mac",
            YuyuStrings.formatAppleTemplate(
                "^[%lld match](inflect: true) in ^[%lld file](inflect: true) · searched on %@",
                Locale.US,
                2,
                1,
                "Mac",
            ),
        )
        assertEquals(
            "Granted Bot SSH access to 2 servers (read-only)",
            YuyuStrings.formatAppleTemplate(
                "Granted %1\$@ SSH access to ^[%2\$lld server](inflect: true) (%3\$@)",
                Locale.US,
                "Bot",
                2,
                "read-only",
            ),
        )
        assertEquals(
            "CPU 50% · 2 computers",
            YuyuStrings.formatAppleTemplate("CPU %lld%% · ^[%lld computer](inflect: true)", Locale.US, 50, 2),
        )
    }

    @Test
    fun englishInflectionHandlesHyphenatedAndInvariantWords() {
        assertEquals(
            "1 sub-agent running",
            YuyuStrings.formatAppleTemplate("^[%lld sub-agent](inflect: true) running", Locale.US, 1),
        )
        assertEquals(
            "2 sub-agents running",
            YuyuStrings.formatAppleTemplate("^[%lld sub-agent](inflect: true) running", Locale.US, 2),
        )
        assertEquals(
            "0 sub-agents running",
            YuyuStrings.formatAppleTemplate("^[%lld sub-agent](inflect: true) running", Locale.US, 0),
        )
        assertEquals(
            "3 more found on Mac",
            YuyuStrings.formatAppleTemplate("^[%lld more](inflect: true) found on %@", Locale.US, 3, "Mac"),
        )
        assertEquals(
            "4 running",
            YuyuStrings.formatAppleTemplate("^[%lld running](inflect: true)", Locale.US, 4),
        )
        assertEquals(
            "Search 5 archived",
            YuyuStrings.formatAppleTemplate("Search ^[%lld archived](inflect: true)", Locale.US, 5),
        )
    }

    /** Pages that have nothing to do with a personal agent show these, so its other words have keys of their own. */
    @Test
    fun personalAgentCopyLeavesTheWordsOfOtherPagesAlone() {
        YuyuStrings.currentLocale = "zh-CN"
        val shown = mapOf(
            "Sending…" to "发送中…",
            "Current" to "当前版本",
            "Send back" to "退回",
            "Slides" to "幻灯片",
            "Waiting for computer" to "等待电脑在线",
            "Switch computer" to "切换电脑",
            "%@ finished" to "%@ 已完成",
            "Computer is no longer paired" to "此电脑已取消配对",
            "Forward" to "前进",
            "Handed to %@" to "已转交给 %@",
            "Sent to %@" to "发给 %@",
            "Where" to "运行位置",
        )
        assertEquals(shown, shown.mapValues { (key, _) -> YuyuStrings.t(key) })
        assertEquals("转发", YuyuStrings.t("Forward (assistant)"))
    }

    @Test
    fun catalogProvidesMissingKeysUntranslatedEntriesAndAlignedCopy() {
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("目录", YuyuStrings.t("Directory"))
        assertEquals("它刚刚说", YuyuStrings.t("What it just said"))
        assertEquals("请求你做决定", YuyuStrings.t("Ask for decision"))
        assertEquals("显示键盘", YuyuStrings.t("Show keyboard"))
        assertEquals("无法准备会话", YuyuStrings.t("Could not prepare session"))
        assertEquals("电脑操控", YuyuStrings.t("Computer use"))
        assertEquals("引擎", YuyuStrings.t("Harness"))
        assertEquals("标星", YuyuStrings.t("Star"))
        assertEquals("正在标星…", YuyuStrings.t("Starring…"))
        assertEquals("已标星", YuyuStrings.t("Starred"))
        assertEquals("作为 yuyu:review", YuyuStrings.tf("As kettu:%@", "review"))
        assertEquals(
            "作为 yuyu:review 交给智能体。鱼鱼 Code 保留一份副本，所以文件夹改了要在这个 Skill 的页上点更新。",
            YuyuStrings.tf(
                "As kettu:%@. Kettu keeps a copy, so a change in the folder needs Update on the skill's page.",
                "review",
            ),
        )
        assertEquals("7 天", YuyuStrings.tf("%lldd", 7))
        assertEquals("3 小时", YuyuStrings.tf("%lldh", 3))
        assertEquals("智能体插件", YuyuStrings.t("Agent Plugins"))
        assertEquals("控制", YuyuStrings.t("Control"))
        assertEquals("系统", YuyuStrings.t("System (request part)"))
        assertEquals("分叉会话", YuyuStrings.t("Fork session"))
        assertEquals("Bot 人设", YuyuStrings.t("Bot personas"))
        assertEquals("凭据库（端到端加密）", YuyuStrings.t("Credentials vault (E2EE)"))
        assertEquals("鱼鱼 Code 内置", YuyuStrings.t("Built into Kettu"))
        assertEquals("由你决定", YuyuStrings.t("You decide"))
        assertEquals("官方中继", YuyuStrings.t("Official Relay (Pro)"))
        assertFalse(
            YuyuStrings.tf(
                "Prefers Official Relay (Pro) on this %@ and falls back automatically if unavailable.",
                "设备",
            ).contains("Pro"),
        )

        YuyuStrings.currentLocale = "en"
        assertEquals("Directory", YuyuStrings.t("Directory"))
        assertEquals("System", YuyuStrings.t("System (request part)"))
        assertEquals("As yuyu:review", YuyuStrings.tf("As kettu:%@", "review"))
        assertEquals(
            "As yuyu:review. Yuyu Code keeps a copy, so a change in the folder needs Update on the skill's page.",
            YuyuStrings.tf(
                "As kettu:%@. Kettu keeps a copy, so a change in the folder needs Update on the skill's page.",
                "review",
            ),
        )
        assertEquals("Official relay", YuyuStrings.t("Official Relay (Pro)"))
        assertFalse(
            YuyuStrings.tf(
                "Prefers Official Relay (Pro) on this %@ and falls back automatically if unavailable.",
                "device",
            ).contains("Pro"),
        )
    }

    @Test
    fun chinesePlaceholdersMatchEnglishPlaceholderCounts() {
        YuyuStrings.currentLocale = "zh-CN"
        val changed = YuyuStrings.tf("%lld %@ added or changed since this session started.", 2, "github, linear")
        assertTrue(changed.contains("2"))
        assertTrue(changed.contains("github, linear"))

        val runs = YuyuStrings.tf(
            "%lld %@ runs %@ itself once used, so Kettu shows no calls or tool changes for them.",
            2,
            "Claude",
            "github",
        )
        assertTrue(runs.contains("2"))
        assertTrue(runs.contains("Claude"))
        assertTrue(runs.contains("github"))

        val official = YuyuStrings.tf(
            "This %@ is connected through the official Kettu relay right now. Turning it off will disconnect this %@ immediately while it switches over to your own relay or local network.",
            "Pixel",
            "Pixel",
        )
        assertEquals(2, Regex("Pixel").findAll(official).count())

        val own = YuyuStrings.tf(
            "This %@ is connected through your own relay right now. Turning it off will disconnect this %@ immediately while it switches to the official Kettu relay or local network.",
            "Pixel",
            "Pixel",
        )
        assertEquals(2, Regex("Pixel").findAll(own).count())
    }

    @Test
    fun deviceNeutralWordingNormalizesIphoneVariantsAndIconLabel() {
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("这台设备", YuyuStrings.t("This iPhone"))
        assertEquals("当前设备正在使用", YuyuStrings.t("Active on this iPhone"))
        assertEquals(
            "应用于这台设备的首页与电脑切换器。离线的电脑同样可以调整顺序。",
            YuyuStrings.t(
                "Applies to Home and the computer switcher on this iPhone. Offline computers can still be reordered.",
            ),
        )
        assertEquals(
            "这台设备是如何连接到电脑的？",
            YuyuStrings.t("How does this iPhone connect to my computer?"),
        )

        YuyuStrings.currentLocale = "en"
        assertEquals("This device", YuyuStrings.t("This iPhone"))
        assertEquals("Origami Yuyu", YuyuAppIcon.OrigamiYuyu.label)
        assertFalse(YuyuAppIcon.entries.any { it.label.contains("Kettu", ignoreCase = true) })
    }
}
