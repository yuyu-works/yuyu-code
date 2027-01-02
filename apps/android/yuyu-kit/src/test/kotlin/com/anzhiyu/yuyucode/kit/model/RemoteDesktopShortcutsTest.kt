package com.anzhiyu.yuyucode.kit.model

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

class RemoteDesktopShortcutsTest {
    private val vectors = Json.parseToJsonElement(
        File("../../../src/shared/remote/rd-shortcut-vectors.json").readText(),
    ).jsonObject

    private fun parseEdit(obj: JsonObject): RemoteShortcutEdit {
        val kind = obj.getValue("kind").jsonPrimitive.content
        fun parseCustom(raw: JsonObject): RemoteShortcutEntry.Custom {
            val id = raw.getValue("id").jsonPrimitive.content
            val name = raw["name"]?.jsonPrimitive?.content
            val keyObj = raw.getValue("key").jsonObject
            val code = keyObj.getValue("code").jsonPrimitive.content
            val mods = keyObj.getValue("modifiers").jsonArray.map {
                requireNotNull(RemoteDesktopModifier.fromRaw(it.jsonPrimitive.content))
            }
            val hand = raw["hand"]?.jsonPrimitive?.boolean == true
            return RemoteShortcutEntry.Custom(id = id, name = name, key = RemoteShortcutKey(code, mods), hand = hand)
        }
        return when (kind) {
            "pin" -> RemoteShortcutEdit.Pin(obj.getValue("id").jsonPrimitive.content)
            "unpin" -> RemoteShortcutEdit.Unpin(obj.getValue("id").jsonPrimitive.content)
            "delete" -> RemoteShortcutEdit.Delete(obj.getValue("id").jsonPrimitive.content)
            "move" -> RemoteShortcutEdit.Move(
                id = obj.getValue("id").jsonPrimitive.content,
                target = obj.getValue("target").jsonPrimitive.content,
                after = obj.getValue("after").jsonPrimitive.boolean,
            )
            "add" -> RemoteShortcutEdit.Add(
                item = parseCustom(obj.getValue("item").jsonObject),
                nameChanged = obj.getValue("nameChanged").jsonPrimitive.boolean,
            )
            "edit" -> RemoteShortcutEdit.Edit(
                id = obj.getValue("id").jsonPrimitive.content,
                item = parseCustom(obj.getValue("item").jsonObject),
                nameChanged = obj["nameChanged"]?.jsonPrimitive?.boolean ?: true,
            )
            else -> error("Unknown edit kind: $kind")
        }
    }

    @Test
    fun emptyDefaultsNormalizationAndLimit() {
        assertEquals(emptyList<RemoteShortcutEntry>(), RemoteShortcut.read(null, mac = true))
        assertEquals(emptyList<RemoteShortcutEntry>(), RemoteShortcut.read(null, mac = false))
        assertEquals(emptyList<RemoteShortcutEntry>(), RemoteShortcut.read(JsonArray(emptyList()), mac = true))

        val messy = vectors.getValue("normalize").jsonObject
        assertEquals(messy["expected"], RemoteShortcut.encode(RemoteShortcut.read(messy["input"], mac = true)))
        assertEquals(messy["expectedWindows"], RemoteShortcut.encode(RemoteShortcut.read(messy["input"], mac = false)))

        // Bare Win (MetaLeft with no modifiers) is accepted only on Windows; all other bare modifiers are rejected.
        val bareWin = RemoteShortcutEntry.Custom("u-single00", null, RemoteShortcutKey("MetaLeft"))
        val bareRows = JsonArray(
            listOf(
                RemoteShortcut.encode(listOf(bareWin)).single(),
                *listOf("ControlLeft", "AltLeft", "ShiftLeft", "MetaRight").mapIndexed { idx, code ->
                    buildJsonObject {
                        put("id", "u-single1$idx")
                        put("key", buildJsonObject {
                            put("code", code)
                            put("modifiers", JsonArray(emptyList()))
                        })
                    }
                }.toTypedArray(),
                buildJsonObject {
                    put("id", "u-single22")
                    put("key", buildJsonObject {
                        put("code", "MetaLeft")
                        put("modifiers", JsonArray(listOf(JsonPrimitive("ctrl"))))
                    })
                },
                buildJsonObject {
                    put("id", "u-extra001")
                    put("name", "Extra")
                    put("unknownFutureField", true)
                    put("key", buildJsonObject {
                        put("code", "F12")
                        put("modifiers", JsonArray(emptyList()))
                        put("extraKeyField", "ignored")
                    })
                },
            ),
        )
        val extraItem = RemoteShortcutEntry.Custom("u-extra001", "Extra", RemoteShortcutKey("F12"))
        assertEquals(listOf(extraItem), RemoteShortcut.read(bareRows, mac = true))
        assertEquals(listOf(bareWin, extraItem), RemoteShortcut.read(bareRows, mac = false))

        val emoji24 = "🎨".repeat(24)
        val many = List(52) { index ->
            RemoteShortcutEntry.Custom(
                id = "u-${index.toString().padStart(8, '0')}",
                name = emoji24,
                key = RemoteShortcutKey("F24"),
            )
        }
        assertTrue(List(20) { RemoteShortcut.newId() }.all { it.matches(Regex("u-[a-z0-9]{8}")) })
        assertEquals(many.take(50), RemoteShortcut.read(RemoteShortcut.encode(many), mac = true))
        assertEquals(many.take(50), RemoteShortcut.read(RemoteShortcut.encode(many), mac = false))
        val overEmoji = RemoteShortcutEntry.Custom("u-over0001", emoji24 + "🎨", RemoteShortcutKey("F12"))
        val overAscii = RemoteShortcutEntry.Custom("u-over0002", emoji24 + "a", RemoteShortcutKey("F12"))
        assertEquals(emptyList<RemoteShortcutEntry>(), RemoteShortcut.read(RemoteShortcut.encode(listOf(overEmoji, overAscii)), mac = true))
        assertEquals(emptyList<RemoteShortcutEntry>(), RemoteShortcut.read(RemoteShortcut.encode(listOf(overEmoji, overAscii)), mac = false))
        assertEquals(emoji24, RemoteShortcut.clipName(emoji24))
        assertEquals(emoji24, RemoteShortcut.clipName(emoji24 + "🎨"))
        assertEquals("123456789012345678901234", RemoteShortcut.clipName("1234567890123456789012345"))
        assertEquals("ab", RemoteShortcut.clipName("a\nb\u0007"))
    }

    @Test
    fun systemsMatchSharedPresetsAndMenus() {
        val systems = vectors.getValue("systems").jsonObject
        for (os in listOf("mac", "windows")) {
            val mac = os == "mac"
            val spec = systems.getValue(os).jsonObject
            assertEquals(
                spec.getValue("presets").jsonArray.map { it.jsonPrimitive.content },
                RemoteShortcut.presetsFor(mac).map { it.id },
            )
            assertEquals(
                spec.getValue("menu").jsonArray.map { it.jsonPrimitive.content },
                RemoteShortcut.desktopMenu(emptyList(), mac).map { it.id },
            )
        }
    }

    @TestFactory
    fun groupVectors(): List<DynamicTest> = vectors.getValue("groups").jsonArray.mapIndexed { idx, entry ->
        val row = entry.jsonObject
        val os = row.getValue("os").jsonPrimitive.content
        DynamicTest.dynamicTest("groups #$idx ($os)") {
            val mac = os == "mac"
            val entries = RemoteShortcut.read(row.getValue("input"), mac)
            val groups = RemoteShortcut.groups(entries, mac)
            assertEquals(row.getValue("hand").jsonArray.map { it.jsonPrimitive.content }, groups.hand.map { it.id })
            assertEquals(row.getValue("others").jsonArray.map { it.jsonPrimitive.content }, groups.others.map { it.id })
            assertEquals(
                row.getValue("menu").jsonArray.map { it.jsonPrimitive.content },
                RemoteShortcut.desktopMenu(entries, mac).map { it.id },
            )
        }
    }

    @TestFactory
    fun editVectors(): List<DynamicTest> = vectors.getValue("edits").jsonArray.mapIndexed { idx, entry ->
        val row = entry.jsonObject
        val editObj = row.getValue("edit").jsonObject
        val kind = editObj.getValue("kind").jsonPrimitive.content
        DynamicTest.dynamicTest("edit #$idx ($kind)") {
            val mac = row.getValue("os").jsonPrimitive.content == "mac"
            val input = RemoteShortcut.read(row.getValue("input"), mac)
            val before = RemoteShortcut.encode(input)
            val result = RemoteShortcut.applyEdit(input, mac, parseEdit(editObj))
            val errorName = row["error"]?.jsonPrimitive?.content
            if (errorName != null) {
                val expectedError = when (errorName) {
                    "full" -> RemoteShortcut.MutationResult.AtLimit
                    "duplicate" -> RemoteShortcut.MutationResult.Duplicate
                    else -> RemoteShortcut.MutationResult.Invalid
                }
                assertEquals(expectedError, result)
            } else {
                assertTrue(result is RemoteShortcut.MutationResult.Ok) { "Expected Ok, got $result" }
                val ok = result as RemoteShortcut.MutationResult.Ok
                assertEquals(row.getValue("expected"), RemoteShortcut.encode(ok.entries))
                if (row["noWrite"]?.jsonPrimitive?.boolean == true) {
                    assertSame(input, ok.entries) { "Expected noWrite edit #$idx to return original list reference" }
                }
            }
            assertEquals(before, RemoteShortcut.encode(input))
        }
    }

    @Test
    fun recognizedCombinationsMatchIgnoringModifierOrder() {
        for (entry in vectors.getValue("recognized").jsonArray) {
            val row = entry.jsonObject
            val mac = row.getValue("os").jsonPrimitive.content == "mac"
            val keyObj = row.getValue("key").jsonObject
            val mods = keyObj.getValue("modifiers").jsonArray.map {
                requireNotNull(RemoteDesktopModifier.fromRaw(it.jsonPrimitive.content))
            }.reversed()
            val key = RemoteShortcutKey(keyObj.getValue("code").jsonPrimitive.content, mods)
            val hit = RemoteShortcut.recognize(key, mac)
            assertNotNull(hit) { "Missing recognition for $row" }
            assertEquals(row.getValue("id").jsonPrimitive.content, hit!!.id)
            assertEquals(row.getValue("name").jsonPrimitive.content, hit.zh)
            assertEquals(row.getValue("nameEn").jsonPrimitive.content, hit.en)
        }
    }

    @TestFactory
    fun sharedCases(): List<DynamicTest> = vectors.getValue("cases").jsonArray.map { entry ->
        val row = entry.jsonObject
        fun value(key: String) = row.getValue(key).jsonPrimitive.content
        DynamicTest.dynamicTest(value("os") + " " + value("nameEn")) {
            val mac = value("os") == "mac"
            val raw = JsonArray(listOf(row.getValue("item")))
            val stored = RemoteShortcut.read(raw, mac).single()
            assertEquals(raw, RemoteShortcut.encode(listOf(stored)))
            val item = RemoteShortcut.groups(listOf(stored), mac).let { it.hand + it.others }
                .single { it.id == stored.id }
            val key = item.key
            assertEquals(row["key"], key.toJson())
            val expectedLiteral = row.getValue("literal").jsonPrimitive.boolean
            assertEquals(expectedLiteral, key.needsLiteralControl(mac))
            assertEquals(!expectedLiteral, key.canSend(mac, supportsLiteral = false))
            assertTrue(key.canSend(mac, supportsLiteral = true))
            if (item.preset) {
                val preset = checkNotNull(RemoteShortcut.preset(item.id))
                assertEquals(item.id, RemoteShortcut.recognize(key, mac)?.id)
                assertEquals(value("name"), preset.zh)
                assertEquals(value("nameEn"), preset.en)
            }
            assertEquals(value("symbol"), key.symbol(mac, "空格"))
            assertEquals(value("symbolEn"), key.symbol(mac, "Space"))
            val events = key.events().map { it.toJson() }
            val expected = row.getValue("events").jsonArray.map {
                val event = it.jsonObject
                if (event.getValue("modifiers").jsonArray.isEmpty()) JsonObject(event - "modifiers") else event
            }
            assertEquals(expected, events)
            val sent = key.events(literal = expectedLiteral)
            if (expectedLiteral) {
                assertTrue(sent.all { it.literal && it.toJson()["literal"] == JsonPrimitive(true) })
            } else {
                assertTrue(sent.all { !it.literal && "literal" !in it.toJson() })
            }
        }
    }

    @Test
    fun panelItemsKeepFixedFourThenHandThenCustomWithoutDuplicates() {
        val build = RemoteShortcutEntry.Custom(
            id = "u-00000001",
            name = "Build",
            key = RemoteShortcutKey("KeyB", listOf(RemoteDesktopModifier.META)),
            hand = false,
        )
        val pinnedCustom = RemoteShortcutEntry.Custom(
            id = "u-00000002",
            name = "Deploy",
            key = RemoteShortcutKey("KeyD", listOf(RemoteDesktopModifier.META)),
            hand = true,
        )
        val entries = listOf(
            RemoteShortcutEntry.Preset("copy", off = true),
            RemoteShortcutEntry.Preset("save", hand = true),
            build,
            RemoteShortcutEntry.Preset("paste", hand = true),
            pinnedCustom,
        )
        val panel = RemoteShortcut.panelItems(entries, mac = true)
        assertEquals(
            listOf("copy", "paste", "undo", "switchApp", "save", "u-00000002", "u-00000001"),
            panel.map { it.id },
        )
    }

    @Test
    fun keepsBothLanguagesOfEachSuggestedShortcutNameIntactOnSave() {
        val allSamples = vectors.getValue("recognized").jsonArray + vectors.getValue("cases").jsonArray
        for (entry in allSamples) {
            val row = entry.jsonObject
            val keyObj = row.getValue("key").jsonObject
            val code = keyObj.getValue("code").jsonPrimitive.content
            val mac = row.getValue("os").jsonPrimitive.content == "mac"
            val mods = keyObj.getValue("modifiers").jsonArray.map {
                requireNotNull(RemoteDesktopModifier.fromRaw(it.jsonPrimitive.content))
            }
            val key = RemoteShortcutKey(code, mods)
            for (field in listOf("name", "nameEn")) {
                val item = RemoteShortcutEntry.Custom(
                    id = "u-namedkey",
                    name = row.getValue(field).jsonPrimitive.content,
                    key = key,
                )
                assertEquals(listOf(item), RemoteShortcut.read(RemoteShortcut.encode(listOf(item)), mac))
            }
        }
    }

    @Test
    fun macCtrlShortcutsNeedLiteralAndTagEveryKeyEdgeWhenEnabled() {
        val ctrlUp = checkNotNull(RemoteShortcut.presetKey("allWindows", mac = true))
        val lock = checkNotNull(RemoteShortcut.presetKey("lockScreen", mac = true))
        val macCopy = checkNotNull(RemoteShortcut.presetKey("copy", mac = true))
        val winCopy = checkNotNull(RemoteShortcut.presetKey("copy", mac = false))
        val winTask = checkNotNull(RemoteShortcut.presetKey("taskManager", mac = false))

        assertTrue(ctrlUp.needsLiteralControl(mac = true))
        assertTrue(lock.needsLiteralControl(mac = true))
        assertFalse(macCopy.needsLiteralControl(mac = true))
        assertFalse(winCopy.needsLiteralControl(mac = false))
        assertFalse(winTask.needsLiteralControl(mac = false))

        assertFalse(ctrlUp.canSend(mac = true, supportsLiteral = false))
        assertTrue(ctrlUp.canSend(mac = true, supportsLiteral = true))
        assertTrue(macCopy.canSend(mac = true, supportsLiteral = false))
        assertTrue(winCopy.canSend(mac = false, supportsLiteral = false))

        for (key in listOf(ctrlUp, lock)) {
            val literalEvents = key.events(literal = true)
            assertTrue(literalEvents.all { it.literal && it.toJson()["literal"] == JsonPrimitive(true) })
            val plainEvents = key.events(literal = false)
            assertTrue(plainEvents.all { !it.literal && "literal" !in it.toJson() })
        }
    }
}
