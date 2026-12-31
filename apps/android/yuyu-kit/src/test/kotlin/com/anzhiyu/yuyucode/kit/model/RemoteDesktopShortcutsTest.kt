package com.anzhiyu.yuyucode.kit.model

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class RemoteDesktopShortcutsTest {
    private val vectors = Json.parseToJsonElement(
        File("../../../src/shared/remote/rd-shortcut-vectors.json").readText(),
    ).jsonObject

    @Test
    fun defaultsAndStoredLists() {
        assertEquals(vectors["defaults"], RemoteShortcut.encode(RemoteShortcut.read(null)))
        assertEquals(emptyList<RemoteShortcut>(), RemoteShortcut.read(JsonArray(emptyList())))
        val messy = vectors.getValue("normalize").jsonObject
        assertEquals(messy["expected"], RemoteShortcut.encode(RemoteShortcut.read(messy["input"])))
        val many = List(25) { RemoteShortcut.custom(RemoteShortcutKey("F24"), "🎨".repeat(16)) }
        assertTrue(many.all { it.id.matches(Regex("u-[a-z0-9]{8}")) })
        assertEquals(many.take(24), RemoteShortcut.read(RemoteShortcut.encode(many)))
    }

    @TestFactory
    fun sharedVectors(): List<DynamicTest> = vectors.getValue("cases").jsonArray.map { entry ->
        val row = entry.jsonObject
        fun value(key: String) = row.getValue(key).jsonPrimitive.content
        DynamicTest.dynamicTest(value("os") + " " + value("nameEn")) {
            val mac = value("os") == "mac"
            val raw = JsonArray(listOf(row.getValue("item")))
            val item = RemoteShortcut.read(raw).single()
            assertEquals(raw, RemoteShortcut.encode(listOf(item)))
            val key = item.resolve(mac)
            assertEquals(row["key"], key.toJson())
            assertEquals(value("symbol"), key.symbol(mac, "空格"))
            assertEquals(value("symbolEn"), key.symbol(mac, "Space"))
            val events = key.events().map { it.toJson() }
            val expected = row.getValue("events").jsonArray.map {
                val event = it.jsonObject
                if (event.getValue("modifiers").jsonArray.isEmpty()) JsonObject(event - "modifiers") else event
            }
            assertEquals(expected, events)
        }
    }
}
