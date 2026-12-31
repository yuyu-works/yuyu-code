package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.model.SshAgentProvider
import com.anzhiyu.yuyucode.kit.model.SshAuthType
import com.anzhiyu.yuyucode.kit.model.SshCredentialMeta
import kotlinx.coroutines.CancellationException

/** Validates required fields for adding or editing an SSH server bookmark. */
internal fun isSshServerFormValid(
    alias: String,
    hostAddr: String,
    port: String,
    username: String,
): Boolean =
    alias.trim().isNotEmpty() &&
        hostAddr.trim().isNotEmpty() &&
        username.trim().isNotEmpty() &&
        (port.toIntOrNull() in 1..65535)

/**
 * Validates required fields for an SSH credential form, matching `ssh-vault.ts`:
 * - Name is always required.
 * - `MANAGED_KEY` requires a private key when creating or switching auth types (optional when editing same type).
 * - `MANAGED_PASSWORD` requires a non-empty password when creating or switching auth types (optional when editing same type).
 * - `KEY_FILE` always requires a key file path.
 * - `SSH_AGENT` requires a socket path when `agentProvider == CUSTOM`.
 */
internal fun isSshCredentialFormValid(
    existing: SshCredentialMeta?,
    name: String,
    authType: SshAuthType,
    privateKey: String,
    password: String,
    keyFilePath: String,
    agentProvider: SshAgentProvider,
    socketPath: String,
): Boolean {
    if (name.trim().isEmpty()) return false
    val keepingSameType = existing != null && existing.authType == authType
    return when (authType) {
        SshAuthType.MANAGED_KEY -> keepingSameType || privateKey.trim().isNotEmpty()
        SshAuthType.MANAGED_PASSWORD -> keepingSameType || password.isNotEmpty()
        SshAuthType.KEY_FILE -> keyFilePath.trim().isNotEmpty()
        SshAuthType.SSH_AGENT -> agentProvider != SshAgentProvider.CUSTOM || socketPath.trim().isNotEmpty()
    }
}

/** Coordinates in-sheet submission state (anti-double-tap + inline error capture). */
internal class SshSheetSubmitGuard {
    var saving: Boolean = false
        private set
    var error: String? = null
        private set

    suspend fun submit(
        fallbackError: String,
        onStateChanged: (saving: Boolean, error: String?) -> Unit = { _, _ -> },
        action: suspend () -> Unit,
    ): Boolean {
        if (saving) return false
        saving = true
        error = null
        onStateChanged(true, null)
        return try {
            action()
            true
        } catch (ce: CancellationException) {
            throw ce
        } catch (err: Throwable) {
            error = err.message?.takeIf { it.isNotBlank() } ?: fallbackError
            false
        } finally {
            saving = false
            onStateChanged(false, error)
        }
    }
}
