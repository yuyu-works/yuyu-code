package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.builtins.ListSerializer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ProviderAndHarnessSearchTest {
    @Test
    fun decodesModelKeywordsAndMatchesDoubaoQueries() {
        val raw = """
            [
              {
                "id": "volcengine-ark",
                "name": "Volcengine Ark",
                "zhName": "火山方舟",
                "icon": "volcengine",
                "category": "official",
                "modelKeywords": ["doubao", "豆包", "seed", "deepseek", "ark", "bytedance", "字节"],
                "endpoints": {"chat": "https://ark.cn-beijing.volces.com/api/v3"},
                "authKind": "bearer",
                "models": []
              },
              {
                "id": "volcengine-ark-coding",
                "name": "Ark Coding Plan",
                "zhName": "方舟 Coding Plan",
                "icon": "volcengine",
                "category": "official",
                "modelKeywords": ["doubao", "豆包", "seed", "volcengine", "bytedance", "字节", "coding"],
                "endpoints": {"chat": "https://ark.cn-beijing.volces.com/api/coding/v3"},
                "authKind": "bearer",
                "models": []
              },
              {
                "id": "deepseek",
                "name": "DeepSeek",
                "icon": "deepseek",
                "category": "official",
                "modelKeywords": ["deepseek", "v4"],
                "endpoints": {"chat": "https://api.deepseek.com/v1"},
                "authKind": "bearer",
                "models": []
              }
            ]
        """.trimIndent()
        val presets = ModelJson.decodeFromString(ListSerializer(ProviderPreset.serializer()), raw)
        assertTrue(presets[0].modelKeywords?.contains("豆包") == true)
        assertTrue(presets[1].modelKeywords?.contains("豆包") == true)

        for (query in listOf("豆包", "doubao", "字节")) {
            val hits = presets.filter { it.matchesSearch(query) }.map { it.id }
            assertEquals(listOf("volcengine-ark", "volcengine-ark-coding"), hits)
        }
        assertTrue(presets[0].matchesSearch("火山方舟"))
        assertFalse(presets[2].matchesSearch("豆包"))
    }

    @Test
    fun harnessSearchMatchesDoubaoAndTraeAliases() {
        for (query in listOf("豆包", "doubao", "Doubao", "字节", "ByteDance")) {
            assertTrue(HarnessSearch.matches("doubao", "Doubao CLI", query))
            assertTrue(HarnessSearch.matches("doubao~work", "Doubao Work", query))
            assertTrue(HarnessSearch.matches("trae", "TRAE CLI", query))
            assertTrue(HarnessSearch.matches("trae~work", "TRAE Work", query))
            assertFalse(HarnessSearch.matches("claude-code", "Claude Code", query))
        }
    }
}
