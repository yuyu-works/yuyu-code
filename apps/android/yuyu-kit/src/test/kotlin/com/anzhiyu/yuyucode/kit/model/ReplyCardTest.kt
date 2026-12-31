package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/**
 * What the desktop makes of every sample card, whole and while it is written, and of whole replies
 * with cards in them.
 */
class ReplyCardTest {
    private val samples = Json.parseToJsonElement(
        checkNotNull(javaClass.classLoader.getResource("reply-cards.json")).readText(),
    ).jsonObject

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    @Test
    fun `reads each card as the desktop does, whole and while it is written`() {
        val cards = samples.getValue("cards").jsonArray.map { it.jsonObject }
        assertEquals(210, cards.size)
        for (card in cards) {
            val done = card.getValue("done").jsonPrimitive.boolean
            val read = ReplyCard.parse(ReplyCard.nameOf(card.text("name")), card.text("source"), done)
            assertEquals(card.text("plain"), read.markdown(), "${card.text("name")}, done $done: ${card.text("source")}")
        }
    }

    @Test
    fun `takes the cards out of a reply and leaves other fences alone`() {
        for (reply in samples.getValue("replies").jsonArray.map { it.jsonObject }) {
            assertEquals(reply.text("plain"), ReplyCard.plain(reply.text("markdown")))
        }
    }

    @Test
    fun `app source stays private even while streaming and across line endings`() {
        val body = "title: 容量\nnote: 可见备注\n\n<div>HIDDEN42 https://demo.invalid/t/42</div>"
        val rendered = "**容量**\n\n可见备注"
        for (mark in listOf("```", "~~~")) {
            for (newline in listOf("\n", "\r\n", "\r")) {
                val opening = "$mark" + "UI app\n$body"
                assertEquals(rendered, ReplyCard.plain(opening.replace("\n", newline)))
                val full = "$opening\n$mark\n普通内容"
                assertEquals("$rendered\n普通内容", ReplyCard.plain(full.replace("\n", newline)))
            }
        }
        assertEquals(rendered, ReplyCard.parse("app", body, done = false).markdown())
        val sample = "````markdown\n```ui app\n$body\n```\n````"
        assertEquals(sample, ReplyCard.plain(sample))
        val ordinary = "```uid\n$body\n```"
        assertEquals(ordinary, ReplyCard.plain(ordinary))
        assertEquals("someone/gantt", ReplyCard.nameOf("@Someone/Gantt"))
        assertEquals("table", ReplyCard.nameOf(""))
    }

    @Test
    fun `a chart completes one row at a time without duplicating its note`() {
        val partial = "title: 容量\nnote: 备注\n|区|值|\n|A|1|\n|B|"
        val live = ReplyCard.parse("chart", partial, done = false)
        assertEquals(listOf(listOf("A", "1")), live.rows)
        val complete = partial + "2|"
        val done = ReplyCard.parse("chart", complete, done = true)
        assertEquals(listOf("B", "2"), done.rows.last())
        assertEquals(done.markdown(), ReplyCard.plain("```ui chart\n$complete\n```"))
        assertEquals(1, Regex("备注").findAll(done.markdown()).count())
    }

    @Test
    fun `gallery file names beginning with numbers are not list labels`() {
        fun paths(a: String, b: String) = ReplyCard.parse(
            "gallery", "| File | Caption |\n|---|---|\n| $a | First |\n| $b | Second |", done = true,
        ).galleryItems().map { it.path }
        assertEquals(listOf("1.png", "2.png"), paths("1.png", "2.png"))
        assertEquals(listOf("1.a.png", "2.b.png"), paths("1.a.png", "2.b.png"))
        assertEquals(listOf("1. a.png", "2. b.png"), paths("1. a.png", "2. b.png"))
    }

    @Test
    fun `galleryItems extracts paths, captions, and joined details only for gallery cards`() {
        val card = ReplyCard.parse(
            name = "gallery",
            source = """
                title: Before and after
                note: Captured on light and dark themes
                | File | Caption | Size | Theme |
                |---|---|---|---|
                | /Users/alice/.local/shots/sidebar-light.png | Sidebar light | 272×820 | Light |
                | `shots/home-desktop.png` | Computer | 1280 wide | |
                | ![After](</Users/alice/My Shots/after (1).png> "After") | After spacing fix | | Dark |
                | [Mobile shot](shots/mobile.webp) | Mobile | 390 wide | |
                | [External](https://example.com/preview.png) | Hosted preview | | |
                |   | Blank path skipped | 100 | |
                | `` | Backtick-only skipped | | |
                | ![]() | Empty image skipped | | |
            """.trimIndent(),
            done = true,
        )

        assertEquals("Before and after", card.title)
        assertEquals("Captured on light and dark themes", card.note)
        assertEquals(true, card.done)
        assertEquals(
            listOf(
                ReplyCard.GalleryItem(
                    path = "/Users/alice/.local/shots/sidebar-light.png",
                    caption = "Sidebar light",
                    detail = "272×820 · Light",
                ),
                ReplyCard.GalleryItem(
                    path = "shots/home-desktop.png",
                    caption = "Computer",
                    detail = "1280 wide",
                ),
                ReplyCard.GalleryItem(
                    path = "/Users/alice/My Shots/after (1).png",
                    caption = "After spacing fix",
                    detail = "Dark",
                ),
                ReplyCard.GalleryItem(
                    path = "shots/mobile.webp",
                    caption = "Mobile",
                    detail = "390 wide",
                ),
                ReplyCard.GalleryItem(
                    path = "https://example.com/preview.png",
                    caption = "Hosted preview",
                    detail = "",
                ),
            ),
            card.galleryItems(),
        )

        // Non-gallery cards never produce gallery items even if their rows contain image paths.
        val filesCard = ReplyCard.parse(
            name = "files",
            source = """
                | Path | Note |
                |---|---|
                | shots/home-desktop.png | Updated |
            """.trimIndent(),
            done = true,
        )
        assertEquals(emptyList<ReplyCard.GalleryItem>(), filesCard.galleryItems())
    }

    @Test
    fun `galleryItemsInMarkdown collects top-level galleries and skips nested code fences`() {
        val markdown = """
            Here are the screenshots:

            ```ui gallery
            title: First set
            | File | Caption |
            |---|---|
            | /Users/alice/shots/a.png | First |
            | `shots/b.png` | Second |
            ```

            ````markdown
            ```ui gallery
            | File | Caption |
            |---|---|
            | /Users/alice/shots/nested.png | Should not be extracted |
            ```
            ````

            ~~~ui gallery
            | File | Caption |
            |---|---|
            | ![Third](</Users/alice/My Shots/c.png>) | Third |
            ~~~
        """.trimIndent()

        assertEquals(
            listOf(
                ReplyCard.GalleryItem("/Users/alice/shots/a.png", "First", ""),
                ReplyCard.GalleryItem("shots/b.png", "Second", ""),
                ReplyCard.GalleryItem("/Users/alice/My Shots/c.png", "Third", ""),
            ),
            ReplyCard.galleryItemsInMarkdown(markdown),
        )
    }

    @Test
    fun `galleryItems respects streaming partial rows when done is false`() {
        val partial = ReplyCard.parse(
            name = "gallery",
            source = """
                title: Streaming
                | File | Caption |
                |---|---|
                | shots/first.png | Ready |
                | shots/sec
            """.trimIndent(),
            done = false,
        )
        assertEquals(false, partial.done)
        assertEquals(
            listOf(ReplyCard.GalleryItem("shots/first.png", "Ready", "")),
            partial.galleryItems(),
        )
    }

    @Test
    fun `gallery preserves numbered image filenames without stripping leading digits`() {
        val card = ReplyCard.parse(
            name = "gallery",
            source = """
                | File | Caption |
                |---|---|
                | 1.png | First |
                | 2.png | Second |
            """.trimIndent(),
            done = true,
        )
        assertEquals(
            listOf(
                ReplyCard.GalleryItem("1.png", "First", ""),
                ReplyCard.GalleryItem("2.png", "Second", ""),
            ),
            card.galleryItems(),
        )
        assertEquals(
            "| File | Caption |\n|---|---|\n| 1.png | First |\n| 2.png | Second |",
            card.markdown(),
        )
        assertEquals(
            listOf(
                ReplyCard.GalleryItem("1. Cover.png", "Cover", ""),
                ReplyCard.GalleryItem("2. Detail.png", "Detail", ""),
            ),
            ReplyCard.galleryItemsInMarkdown(
                "```ui gallery\n| File | Caption |\n|---|---|\n| 1. Cover.png | Cover |\n| 2. Detail.png | Detail |\n```",
            ),
        )
    }
}
