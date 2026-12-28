package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject

/** Only the full approval may show these fields. Never echo a clipped JSON tail. */
data class CommandContext(val detail: String, val complete: Boolean)

fun ToolEntry.commandContext(targetText: String? = null): CommandContext? {
    val input = commandInput ?: return null
    val cut = input.endsWith("\n…")
    val incomplete = CommandContext("", false)
    return try {
        val fields = Json.parseToJsonElement(if (cut) input.substringBefore('\n') else input).jsonObject
        val command = expandedCommand(fields["command"], rawInput) ?: return incomplete
        val commandShown = targetText != null && targetText == rawInput && command == JsonPrimitive(targetText)
        // Without rawInput the command and cwd must both survive masking in the full review.
        val cwd = fields["cwd"] as? JsonPrimitive
        var standalone = rawInput == null && !isDigested && cwd?.isString == true && cwd.content.isNotBlank()
        val detail = fields.mapNotNull { (key, value) ->
            if (key == "command" && commandShown) return@mapNotNull null
            val shown = if (key == "command") command else value
            val masked = if (key == "command") shown else maskedArgument(key, shown)
            if (key == "cwd" && masked != shown) standalone = false
            "$key: $masked"
        }.joinToString("\n")
        CommandContext(detail, !cut && (standalone || !rawInput.isNullOrBlank()))
    } catch (_: IllegalArgumentException) {
        incomplete
    }
}

private fun expandedCommand(ref: JsonElement?, raw: String?): JsonElement? {
    if (ref is JsonPrimitive && ref.isString && ref.content.isNotBlank()) return ref
    if (ref is JsonArray && ref.isNotEmpty() && ref.all { it is JsonPrimitive && it.isString }) {
        return ref.takeIf { (it.first() as JsonPrimitive).content.isNotBlank() }
    }
    if (ref !is JsonObject || raw.isNullOrBlank()) return null
    val prefix = ref["prefix"] as? JsonPrimitive
    val suffix = ref["suffix"] as? JsonPrimitive
    if (ref.size == 2 && prefix?.isString == true && suffix?.isString == true) {
        return JsonPrimitive(prefix.content + raw + suffix.content)
    }
    // The host stores UTF-16 lengths for arguments joined by a single space in rawInput.
    val lengths = ref["lengths"] as? JsonArray ?: return null
    if (ref.size != 1 || lengths.isEmpty()) return null
    var start = 0
    val args = lengths.map {
        val count = (it as? JsonPrimitive)?.takeUnless { n -> n.isString }?.intOrNull ?: return null
        if (count < 0 || count > raw.length - start) return null
        val end = start + count
        if (end < raw.length && raw[end] != ' ') return null
        val part = raw.substring(start, end)
        start = end + 1
        JsonPrimitive(part)
    }
    return JsonArray(args).takeIf { start == raw.length + 1 }
}

private val environment = Regex("""(?:env|environment)(?:[_-]?(?:vars|variables))?""", RegexOption.IGNORE_CASE)
private val visibleEnvironment = setOf(
    "PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_ENV", "PYTHONPATH", "HOME", "SHELL",
    "LANG", "TERM", "TZ", "CI", "DEBUG",
)
private val sensitiveName = Regex(
    """api[_-]?key|secret|token|passw(?:or)?d|pwd|credential|private[_-]?key|access[_-]?key|authorization|cookie|yuyu-session-proof""",
    RegexOption.IGNORE_CASE,
)
private val secretValue = Regex(
    """(?:Bearer|Basic|--token|--password)\s+|-----BEGIN .*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|yc[ar]_)[\w-]{12}|(?:AKIA|ASIA)[\dA-Z]{16}|eyJ[\w-]+\.eyJ|://[^/ ]+:[^/ ]+@|[?&](?:sig|sign|signature|code|state|code_challenge|x-(?:amz|goog|oss|cos)-signature|auth_key)=""",
    RegexOption.IGNORE_CASE,
)

private fun maskedArgument(key: String, value: JsonElement): JsonElement {
    if (environment.matches(key)) {
        if (value !is JsonObject) return JsonPrimitive("<redacted>")
        return JsonObject(value.mapValues { (name, argument) ->
            val visible = name in visibleEnvironment || name.startsWith("DYLD_") || name.startsWith("LC_")
            if (visible && argument is JsonPrimitive && argument.isString) maskedArgument(name, argument)
            else JsonPrimitive("<redacted>")
        })
    }
    if (sensitiveName.containsMatchIn(key)) return JsonPrimitive("<redacted>")
    return when (value) {
        is JsonObject -> JsonObject(value.mapValues { (k, v) -> maskedArgument(k, v) })
        is JsonArray -> JsonArray(value.map { maskedArgument("", it) })
        is JsonPrimitive -> {
            val text = value.content
            if (secretValue.containsMatchIn(text) ||
                ((':' in text || '=' in text) && sensitiveName.containsMatchIn(text))
            ) JsonPrimitive("<redacted>") else value
        }
    }
}
