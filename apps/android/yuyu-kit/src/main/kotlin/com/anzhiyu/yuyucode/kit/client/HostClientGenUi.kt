package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.model.GenUiPromoteResult
import com.anzhiyu.yuyucode.kit.model.GenUiState
import com.anzhiyu.yuyucode.kit.model.encodeGenUiState

// ============================================================================
// In-session GenUI host RPC methods (`genui.*`)
// ============================================================================

/** Persists local interactive state edits on an inline GenUI card without waking the agent. */
suspend fun HostClient.genUiSaveState(
    sessionId: String,
    entryId: String,
    state: GenUiState,
) {
    send(
        "genui.saveState",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("state", encodeGenUiState(state))
        },
    )
}

/** Submits a user action from an inline GenUI card (settles blocking wait or sends passive turn). */
suspend fun HostClient.genUiSubmit(
    sessionId: String,
    entryId: String,
    action: String,
    state: GenUiState,
    label: String? = null,
    summary: String? = null,
    payload: GenUiState? = null,
) {
    send(
        "genui.submit",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("action", action)
            if (!label.isNullOrBlank()) put("label", label)
            if (!summary.isNullOrBlank()) put("summary", summary)
            put("state", encodeGenUiState(state))
            if (payload != null) put("payload", encodeGenUiState(payload))
        },
    )
}

/** Dismisses a waiting blocking GenUI card without submitting so the agent turn can resume. */
suspend fun HostClient.genUiDismiss(
    sessionId: String,
    entryId: String,
) {
    send(
        "genui.dismiss",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
        },
    )
}

/** Promotes an inline GenUI card (typically Tier-2 HTML) into a versioned project Artifact. */
suspend fun HostClient.genUiPromote(
    sessionId: String,
    entryId: String,
): GenUiPromoteResult = call(
    "genui.promote",
    buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
    },
)
