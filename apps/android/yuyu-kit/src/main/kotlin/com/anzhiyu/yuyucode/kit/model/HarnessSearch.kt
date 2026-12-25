package com.anzhiyu.yuyucode.kit.model

/**
 * Searchable aliases for harness ids.
 * Keep in sync with `HARNESS_SEARCH_ALIASES` in `src/shared/harness-list.ts`.
 */
object HarnessSearch {
    val aliases: Map<String, List<String>> = mapOf(
        "doubao" to listOf("豆包", "doubao-cli", "bytedance", "字节跳动", "字节"),
        "trae" to listOf("doubao", "豆包", "bytedance", "字节跳动", "字节"),
    )

    fun aliasesFor(agentOrHarnessId: String): List<String> {
        val harness = agentOrHarnessId.substringBefore('~')
        return aliases[harness].orEmpty()
    }

    fun matches(harnessId: String, name: String, query: String): Boolean {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) return true
        if (name.lowercase().contains(needle) || harnessId.lowercase().contains(needle)) {
            return true
        }
        return aliasesFor(harnessId).any { it.lowercase().contains(needle) }
    }
}
