package com.anzhiyu.yuyucode.android.ui.requests

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.AgentInboxStore
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.blockingRequestDraftKey
import com.anzhiyu.yuyucode.kit.model.ThreadRequest

/** Only editor presentation is local. Overview and the session edit the same note. */
@Stable
internal class RequestNote(
    private val inbox: AgentInboxStore,
    private val hostId: String,
    sessionId: String,
    answerKey: String,
) {
    private val key = blockingRequestDraftKey(hostId, sessionId, answerKey)
    var text: String
        get() = inbox.draft(hostId, key, blocking = true).text
        set(value) = inbox.editDraft(hostId, key, blocking = true) { it.copy(text = value) }

    var noteMode by mutableStateOf(text.isNotEmpty())
    var requireNoteHint by mutableStateOf(false)
}

@Composable
internal fun rememberRequestNote(request: ThreadRequest, host: HostModel?, sessionId: String?): RequestNote {
    val inbox = host?.app?.agentInbox?.takeIf { sessionId != null } ?: run {
        val scope = rememberCoroutineScope()
        remember(scope) { AgentInboxStore(scope) }
    }
    return remember(inbox, host?.id, sessionId, request.answerKey) {
        RequestNote(inbox, host?.id.orEmpty(), sessionId.orEmpty(), request.answerKey)
    }
}
