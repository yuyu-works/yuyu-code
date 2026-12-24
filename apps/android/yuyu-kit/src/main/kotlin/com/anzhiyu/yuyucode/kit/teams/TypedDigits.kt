package com.anzhiyu.yuyucode.kit.teams

/**
 * The digits of another device as somebody types them in here: three groups, one after the other. Each is
 * compared once it is full, and nothing is taken after one that is not right.
 */
object TypedDigits {
    const val GROUPS = 3
    const val GROUP_SIZE = 5

    /**
     * What is there once the text of the field went from [before] to [input]. One digit goes on where the last one
     * was, or begins a group anew that was not right. What was pasted counts only as one whole group or as all of
     * them, and an [input] with anything else in it changes nothing.
     */
    fun after(before: String, input: String, isRight: (group: Int, typed: String) -> Boolean): String {
        val typed = input.filterNot(Char::isWhitespace).map { it.digitToIntOrNull() ?: return before }.joinToString("")
        if (typed.length < before.length) return typed
        val added = if (typed.startsWith(before)) typed.substring(before.length) else typed
        // The group that is being typed in, or the one that was not right.
        val group = groups(before).indices.firstOrNull { !isFull(before, it) || !isRight(it, groups(before)[it]) }
            ?: return before
        val kept = before.take(group * GROUP_SIZE)
        val now = when (added.length) {
            0 -> return before
            1 -> if (isFull(before, group)) kept + added else before + added
            GROUP_SIZE -> kept + added
            GROUPS * GROUP_SIZE -> added
            else -> return before
        }
        val wrong = groups(now).withIndex().firstOrNull { (index, digits) -> isFull(now, index) && !isRight(index, digits) }
        return if (wrong == null) now else now.take((wrong.index + 1) * GROUP_SIZE)
    }

    /** [typed] in its groups, those to come being empty. */
    fun groups(typed: String): List<String> =
        List(GROUPS) { group -> typed.drop(group * GROUP_SIZE).take(GROUP_SIZE) }

    private fun isFull(typed: String, group: Int) = typed.length >= (group + 1) * GROUP_SIZE
}
