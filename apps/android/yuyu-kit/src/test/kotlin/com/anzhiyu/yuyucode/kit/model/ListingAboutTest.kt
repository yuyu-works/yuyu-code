package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class ListingAboutTest {
    private val english = "Push notifications to your phone through ntfy."

    private fun listing(
        description: String = "Notify",
        about: String? = english,
        locales: String = "null",
    ): MarketListing = ModelJson.decodeFromString(
        """{"id":"1","handle":"demo","slug":"ntfy","name":"ntfy","kind":"agent-plugin",
            "description":"$description","about":${JsonPrimitive(about)},"locales":$locales}""",
    )

    @Test
    fun `a translated about is shown in the reader's language`() {
        val exact = listing(
            locales = """{"zh-CN":{"description":"通知","about":"通过 ntfy 推送。"},
                "zh":{"about":"通用"},"en":{"about":"English"}}""",
        )
        val own = MarketShownText("通过 ntfy 推送。")
        assertEquals(own, exact.shownAbout("zh-CN"))
        assertEquals(own, exact.shownAbout("zh_cn"))
        assertEquals(own, exact.shownLead("zh-CN"))
        assertEquals(MarketShownText("通用"), exact.shownAbout("zh-TW"))
        assertEquals(MarketShownText("English"), exact.shownAbout("en"))

        // A blank translation is none, and English under `locales` comes before the author's own text.
        val blank = listing(locales = """{"zh-CN":{"about":"  "},"en":{"about":"English"}}""")
        assertEquals(MarketShownText("English", englishFallback = true), blank.shownAbout("zh-CN"))
    }

    @Test
    fun `an English about does not replace a translated description`() {
        val short = listing(locales = """{"zh-CN":{"description":"把提醒推送到手机"}}""")
        assertEquals(MarketShownText(english, englishFallback = true), short.shownAbout("zh-CN"))
        assertEquals(MarketShownText("把提醒推送到手机"), short.shownLead("zh-CN"))
        assertEquals(MarketShownText(english), short.shownLead("en"))
        assertEquals(MarketShownText("把提醒推送到手机"), listing(description = "把提醒推送到手机").shownLead("zh-CN"))
    }

    @Test
    fun `an author's own Chinese is not marked English`() {
        val chinese = "把 Kettu 的提醒推送到手机，支持 GitHub 和 Slack。"
        assertEquals(MarketShownText(chinese), listing(about = chinese).shownAbout("zh-CN"))
        assertEquals(MarketShownText(chinese), listing(about = chinese).shownLead("zh-CN"))

        val hinted = "Connects issues to your agents. Supports Chinese (中文) labels."
        assertEquals(true, listing(about = hinted).shownAbout("zh-CN")?.englishFallback)
    }

    @Test
    fun `an untranslated about is marked English only outside English`() {
        assertEquals(MarketShownText(english, englishFallback = true), listing().shownLead("zh-CN"))
        assertEquals(MarketShownText(english), listing().shownLead("en-US"))
        assertNull(listing(about = null).shownAbout("zh-CN"))
        assertEquals(MarketShownText("Notify"), listing(about = null).shownLead("zh-CN"))
    }
}
