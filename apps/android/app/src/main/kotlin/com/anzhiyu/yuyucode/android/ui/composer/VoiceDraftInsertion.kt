package com.anzhiyu.yuyucode.android.ui.composer

import androidx.compose.ui.text.input.TextFieldValue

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
