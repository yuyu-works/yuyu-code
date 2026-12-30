package com.anzhiyu.yuyucode.android.app

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.NewWorktree
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.UserContent

internal const val SESSION_CREATE_SCOPE: String = "sessions.create"

/**
 * Builds the `SendOnce` fingerprint parts for a `sessions.create` request.
 *
 * Mirrors iOS `SessionStart.asked`: keeps only what the user explicitly chose (agent, project,
 * prompt text/attachments/refs, parent, role, manually picked options and provider, worktree
 * enabled state with manually picked base and branch, plus optional delegation origin). Omits
 * auto-resolved defaults and `preparedId`, which can change across a reconnect.
 */
internal fun sessionCreateSent(
    agentId: String,
    projectPath: String?,
    prompt: List<UserContent>,
    parentId: String? = null,
    role: String? = null,
    pickedOptions: Map<String, ConfigValue> = emptyMap(),
    pickedProvider: SessionProviderArg? = null,
    worktree: NewWorktree? = null,
    pickedWorktreeBase: String? = null,
    origin: String? = null,
): List<String> {
    fun optionalString(value: String?): String = value?.let { JsonPrimitive(it).toString() } ?: "null"

    val sortedOptions = JsonObject(
        pickedOptions.entries
            .sortedBy { it.key }
            .associate { (k, v) -> k to v.toJsonElement() },
    )
    val providerPart = when (pickedProvider) {
        null -> "none"
        SessionProviderArg.Official -> "official"
        is SessionProviderArg.Provider -> "provider:${pickedProvider.toJsonElement()}"
    }
    val worktreePart = if (worktree == null) {
        "none"
    } else {
        JsonObject(
            mapOf(
                "base" to (pickedWorktreeBase?.let(::JsonPrimitive) ?: JsonNull),
                "branch" to (worktree.branch?.let(::JsonPrimitive) ?: JsonNull),
            ),
        ).toString()
    }
    return listOf(
        "o:${optionalString(origin)}",
        "a:${JsonPrimitive(agentId)}",
        "p:${optionalString(projectPath)}",
        "m:${PendingSend.message(prompt)}",
        "parent:${optionalString(parentId)}",
        "role:${optionalString(role)}",
        "opts:$sortedOptions",
        "prov:$providerPart",
        "wt:$worktreePart",
    )
}
