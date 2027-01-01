package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.compose.runtime.mutableStateMapOf
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange

/** In-memory edits for one account. Opening a page doesn't allocate a stored entry. */
internal class RoutineTextDrafts {
    private data class Key(val hostId: String, val routineId: String, val field: Editor)
    class Draft(val field: Editor, val base: Routine, val text: String)

    private val drafts = mutableStateMapOf<Key, Draft>()

    /** The new routine sent last, until it is made or a page has shown why not. */
    var creation: RoutineCreation? = null

    fun settle(sent: RoutineCreation) {
        if (creation === sent) creation = null
    }

    fun forRoutine(hostId: String, routineId: String) = Fields(hostId, routineId)

    fun remove(hostId: String, routineId: String) {
        drafts.remove(Key(hostId, routineId, Editor.NAME))
        drafts.remove(Key(hostId, routineId, Editor.PROMPT))
    }

    fun clear() {
        drafts.clear()
        creation = null
    }

    inner class Fields(private val hostId: String, private val routineId: String) {
        private fun key(field: Editor) = Key(hostId, routineId, field)

        operator fun get(field: Editor): Draft? = drafts[key(field)]
        fun base(field: Editor, current: Routine): Routine = this[field]?.base ?: current

        fun write(field: Editor, base: Routine, text: String) {
            drafts[key(field)] = Draft(field, base, text)
        }

        fun keepMine(field: Editor, current: Routine) {
            this[field]?.let { write(field, current, it.text) }
        }

        fun discard(field: Editor) {
            drafts.remove(key(field))
        }

        fun remove() = this@RoutineTextDrafts.remove(hostId, routineId)

        fun submission(change: RoutineChange): Draft? = when (change) {
            is RoutineChange.Name -> this[Editor.NAME]?.takeIf { it.text.trim() == change.name }
            is RoutineChange.Prompt -> this[Editor.PROMPT]?.takeIf { it.text.trim() == change.prompt }
            else -> null
        }

        // A later edit, even with identical text, owns a different draft.
        fun finish(submitted: Draft, saved: Boolean) {
            if (saved && this[submitted.field] === submitted) discard(submitted.field)
        }
    }
}
