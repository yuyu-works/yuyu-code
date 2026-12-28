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
}
