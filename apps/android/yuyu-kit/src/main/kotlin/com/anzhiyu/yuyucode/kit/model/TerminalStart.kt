package com.anzhiyu.yuyucode.kit.model

/** A new computer terminal may use only a project path the host actually supplied. */
object TerminalStart {
    fun folder(home: String?, projects: List<Project>, keeping: String? = null): String? {
        val present = projects.filter { !it.missing && it.path.isNotBlank() }
        fun match(path: String?): String? {
            val wanted = path?.let(::normalized) ?: return null
            return present.firstOrNull { normalized(it.path) == wanted }?.path
        }
        return match(home) ?: match(keeping) ?: present.asSequence()
            .filter { it.archivedAt == null }
            .minWithOrNull(compareByDescending<Project> { it.lastOpenedAt }.thenBy { it.path })?.path
    }

    fun startedElsewhere(home: String?, path: String): Boolean =
        !home.isNullOrBlank() && normalized(home) != normalized(path)

    /** Ignore trailing separators without collapsing a drive root into a drive-relative path. */
    private fun normalized(raw: String): String {
        val path = raw.trim()
        val trimmed = path.trimEnd('/', '\\')
        return when {
            path.isEmpty() -> ""
            trimmed.isEmpty() -> if (path.all { it == '\\' }) path.take(2) else path.take(1)
            trimmed.length == 2 && trimmed[0].isLetter() && trimmed[1] == ':' -> path.take(3)
            else -> trimmed
        }
    }
}
