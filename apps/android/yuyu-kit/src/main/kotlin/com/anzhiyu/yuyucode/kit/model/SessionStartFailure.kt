package com.anzhiyu.yuyucode.kit.model

/**
 * Trailing status notice for a regular session that failed to start or requires sign-in,
 * plus which recovery buttons should be offered.
 */
sealed interface SessionStartFailure {
    data object None : SessionStartFailure

    data object SignedOut : SessionStartFailure

    data class Failed(
        val message: String?,
        val detail: String?,
        val showRetry: Boolean,
        val showStartOver: Boolean,
    ) : SessionStartFailure {
        val usesFallbackMessage: Boolean get() = message == null
    }
}

fun SessionStartFailure.offersSignInHelp(archived: Boolean, unreadable: Boolean, hasAgent: Boolean): Boolean =
    this == SessionStartFailure.SignedOut && !archived && !unreadable && hasAgent

fun SessionSummary.archivedProject(projects: List<Project>): Project? {
    if (scratch || projectPath.isBlank()) return null
    val owner = projectOwner?.takeIf { it.isNotBlank() } ?: projectPath
    return projects.firstOrNull { it.path == owner && it.archivedAt != null }
}

fun resolveSessionStartFailure(
    status: SessionStatus?,
    origin: SessionOrigin?,
    isBotWork: Boolean,
    error: SessionError?,
    isOnline: Boolean,
    isArchived: Boolean,
    worktreeUnreadable: Boolean,
    agentRemoved: Boolean,
    hideAccountNames: Boolean = false,
    isProjectArchived: Boolean = false,
): SessionStartFailure {
    if (origin == SessionOrigin.SUBAGENT || origin == SessionOrigin.BOT_WORK || isBotWork) {
        return SessionStartFailure.None
    }
    return when (status) {
        SessionStatus.AUTH_REQUIRED -> SessionStartFailure.SignedOut
        SessionStatus.FAILED -> {
            val message = if (hideAccountNames) null else error?.message?.trim()?.takeIf { it.isNotEmpty() }
            val detail = if (hideAccountNames) null else error?.detail?.trim()?.takeIf { it.isNotEmpty() }
            val canAct = isOnline && !isArchived && !isProjectArchived && !worktreeUnreadable && !agentRemoved
            SessionStartFailure.Failed(
                message = message,
                detail = detail,
                showRetry = canAct,
                showStartOver = canAct && error?.canStartOver == true,
            )
        }
        else -> SessionStartFailure.None
    }
}
