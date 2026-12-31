package com.anzhiyu.yuyucode.kit.model

private val spaces = Regex("[\\s\\p{Z}\\u0085]+")

/** Only for a compact status line. Keep the original activity for the session and TalkBack. */
fun homeCommand(command: String): String {
    var start = command.indexOfFirst { !it.isWhitespace() }
    if (start < 0) return ""
    while (command.startsWith("cd", start)) {
        val next = command.afterDirectoryChange(start) ?: break
        start = next
    }
    return command.substring(start).replace(spaces, " ").trim()
}

// Accept one path, including quoted and escaped shell characters. Leave other syntax alone.
private fun String.afterDirectoryChange(start: Int): Int? {
    var i = start + 2
    fun skipBlanks(): Boolean {
        val before = i
        while (i < length && (this[i] == ' ' || this[i] == '\t')) i++
        return i > before
    }
    if (!skipBlanks()) return null
    if (startsWith("-- ", i) || startsWith("--\t", i)) {
        i += 2
        skipBlanks()
    }
    val path = i
    var quote: Char? = null
    while (i < length) {
        val c = this[i]
        when {
            c == '\\' && quote != '\'' -> i++
            quote != null -> if (c == quote) quote = null
            c == '\'' || c == '"' -> quote = c
            c.isWhitespace() || c in ";&|()<>`" -> break
        }
        i++
    }
    if (i == path || quote != null) return null
    skipBlanks()
    i += when {
        startsWith("&&", i) -> 2
        startsWith(";", i) -> 1
        else -> return null
    }
    while (i < length && this[i].isWhitespace()) i++
    return i.takeIf { it < length }
}
