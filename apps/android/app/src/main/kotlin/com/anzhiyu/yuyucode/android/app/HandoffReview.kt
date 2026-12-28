package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry

private const val HANDOFF_REASON_CHARS = 500

/** One mounted card. A layout alone (including a premeasured preview) is not a display. */
internal class HandoffReview(private val entry: BotTargetAccessEntry) {
    private val ask = entry.handoff
    private val expectedLength = ask?.textLength
    val incomplete = expectedLength != null && expectedLength != ask?.text?.length
    private val eligible = ask != null && !incomplete && ask.external == null &&
        ask.botId.isNotBlank() && ask.text.isNotBlank() && ask.text.startsWith(entry.reason) &&
        entry.outcome == null && entry.level == BotGrantLevel.READ && entry.hostId == null &&
        entry.requestedProjectPath == null && entry.requestedFolder != true && !entry.registerProjectOnly &&
        entry.availableProjects.isEmpty() && entry.existingProjects.isEmpty()

    private var completeLayout = false
    var canAllow by mutableStateOf(false)
        private set

    val fullTextShown: Boolean
        get() = canAllow && expectedLength != null && expectedLength > HANDOFF_REASON_CHARS

    fun layout(source: String, complete: Boolean) {
        completeLayout = eligible && complete && source == ask?.text
        if (!completeLayout) canAllow = false
    }

    fun drawn(folded: Boolean) {
        canAllow = !folded && completeLayout
    }

    fun clear() {
        completeLayout = false
        canAllow = false
    }

    fun payloadFor(current: BotTargetAccessEntry): Map<String, Any?>? {
        if (!canAllow || current != entry) return null
        return mapOf(
            "handoff" to this, // Local only. Never upload the text or substitute the short reason.
            "projectMode" to BotHostProjectMode.SELECTED_PROJECTS,
            "projectPaths" to emptyList<String>(),
            "level" to BotGrantLevel.READ,
        )
    }
}
