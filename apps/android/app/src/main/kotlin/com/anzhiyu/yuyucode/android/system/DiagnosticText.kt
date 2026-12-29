package com.anzhiyu.yuyucode.android.system

import com.anzhiyu.yuyucode.kit.account.SignInSecrets

/** The archive, preview and shared text use the same rules, including for reports kept across upgrades. */
internal object DiagnosticText {
    private val eventHeader = Regex("""^\d{2}:\d{2}:\d{2}(?:\.\d{3})? \[([a-zA-Z0-9_-]+)\] """)
    private val direct = Regex("""(?i)\bdirect\s+\S{1,255}\s+\d{1,5}\b""")
    private val network = Regex(
        """(?i)\d{1,3}(?:\.\d{1,3}){3}|\.(?:local|lan|internal|localdomain|home\.arpa|ts\.net)\b|:\d{1,5}\b""",
    )
    private val word = Regex("""\S+""")
    private val bearer = Regex("""(?i)\bBearer\s+(?!yc[ar]_\*{3})\S+""")
    private val credential = Regex("""\b(?:kr1\.|eyJ[\w-]+\.eyJ|sk-|gh[pousr]_|github_pat_)\S+""")

    fun masked(value: String): String = SignInSecrets.masked(value)
        .replace(direct, "direct <host>")
        .replace(bearer, "Bearer <token>")
        .replace(credential, "<token>")
        .replace(word) { match ->
            val token = match.value
            when {
                '/' in token || '\\' in token || '@' in token -> "<redacted>"
                token.count { it == ':' } >= 2 || network.containsMatchIn(token) -> "<address>"
                else -> token
            }
        }

    fun log(text: String): String = buildString {
        for (line in text.lineSequence()) {
            val header = eventHeader.find(line) ?: continue
            val message = line.substring(header.value.length)
            // A notification read failure needs only the operation, not the exception message.
            val summary = if (header.groupValues[1] == "notifications") message.substringBefore(':') else message
            append(header.value).appendLine(masked(summary))
        }
    }

    private val timestamp = Regex("""^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}""")
    private val throwable = Regex("""^(?:Caused by: |Suppressed: )?[\w.$]+(?=:|$)""")
    private val frame = Regex("""at [\w.$<>-]+\((?:[\w.$-]+(?::\d+)?|Native Method|Unknown Source)\)""")
    private val elision = Regex("""\.\.\. \d+ more""")

    /** Keep stack locations and exception types. Messages may span several lines. */
    fun crash(text: String): String = buildString {
        var awaitingType = true
        for (line in text.lineSequence()) {
            val trimmed = line.trim()
            if (awaitingType) {
                val time = timestamp.find(trimmed)
                if (time != null) {
                    appendLine(time.value)
                    continue
                }
            }
            if (frame.matches(trimmed) || elision.matches(trimmed)) {
                append('\t').appendLine(SignInSecrets.masked(trimmed))
            } else {
                val type = throwable.find(trimmed)?.value
                if (type != null && (awaitingType || ": " in type)) appendLine(masked(type))
            }
            awaitingType = false
        }
    }
}
