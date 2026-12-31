package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.ui.text.input.TextFieldValue
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.remote.KnownHost

/** Only a computer bound to the original user has an account-private draft on this server. */
internal class VoiceDraft(
    val host: HostModel,
    private val read: () -> String,
    val save: suspend (String) -> Boolean,
) {
    suspend fun keep(owner: String?, binding: KnownHost?, words: String): Boolean {
        if (owner.isNullOrBlank() || binding == null || binding.wasRemoved || binding.id != host.id ||
            binding.accountId != owner || host.currentKnownHost.accountId != owner
        ) return false
        return try {
            val next = insertVoiceTranscript(programmaticDraftValue(read()), words) ?: return false
            save(next.text)
        } catch (_: java.io.IOException) {
            false
        }
    }
}

/** A blank result must not trigger direct send of an existing draft or attachment. */
internal fun insertVoiceTranscript(
    field: TextFieldValue,
    transcript: String,
    latestDraft: String = field.text,
): TextFieldValue? {
    val words = transcript.trim().ifEmpty { return null }
    // An external edit can arrive while the editor is hidden. Keep it and append in that case.
    val caret = if (latestDraft == field.text) field.selection.max else latestDraft.length
    val prefix = latestDraft.take(caret)
    val suffix = latestDraft.drop(caret)
    val leading = wordBoundary(prefix.lastOrNull(), words.first())
    val trailing = wordBoundary(words.last(), suffix.firstOrNull())
    val beforeCaret = prefix + leading + words
    return programmaticDraftValue(beforeCaret + trailing + suffix, beforeCaret.length)
}

private fun wordBoundary(left: Char?, right: Char?): String {
    if (left == null || right == null || left.code > 127 || right.code > 127) return ""
    val endsWord = left.isLetterOrDigit() || left in ".,!?;:)]}"
    val startsWord = right.isLetterOrDigit() || right in "([\""
    return if (endsWord && startsWord) " " else ""
}
