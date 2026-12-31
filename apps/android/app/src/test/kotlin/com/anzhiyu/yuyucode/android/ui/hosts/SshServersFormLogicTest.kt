package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.kit.model.SshAgentProvider
import com.anzhiyu.yuyucode.kit.model.SshAuthType
import com.anzhiyu.yuyucode.kit.model.SshCredentialMeta
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SshServersFormLogicTest {

    @Test
    fun `credential validation requires auth-specific fields when creating or switching auth types`() {
        // Blank name is never valid.
        assertFalse(
            isSshCredentialFormValid(
                existing = null,
                name = "   ",
                authType = SshAuthType.SSH_AGENT,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )

        // New managed key requires PEM; editing existing managed key allows leaving PEM blank.
        assertFalse(
            isSshCredentialFormValid(
                existing = null,
                name = "prod-key",
                authType = SshAuthType.MANAGED_KEY,
                privateKey = "   ",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        assertTrue(
            isSshCredentialFormValid(
                existing = null,
                name = "prod-key",
                authType = SshAuthType.MANAGED_KEY,
                privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        val existingKey = SshCredentialMeta(id = "cred-1", name = "prod-key", authType = SshAuthType.MANAGED_KEY)
        assertTrue(
            isSshCredentialFormValid(
                existing = existingKey,
                name = "prod-key-renamed",
                authType = SshAuthType.MANAGED_KEY,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        // Switching an existing password credential to managed key requires providing the key.
        val existingPwd = SshCredentialMeta(id = "cred-2", name = "prod-pwd", authType = SshAuthType.MANAGED_PASSWORD)
        assertFalse(
            isSshCredentialFormValid(
                existing = existingPwd,
                name = "prod-pwd",
                authType = SshAuthType.MANAGED_KEY,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )

        // Managed password requires non-empty password when creating, optional when editing same type.
        assertFalse(
            isSshCredentialFormValid(
                existing = null,
                name = "db-pwd",
                authType = SshAuthType.MANAGED_PASSWORD,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        assertTrue(
            isSshCredentialFormValid(
                existing = null,
                name = "db-pwd",
                authType = SshAuthType.MANAGED_PASSWORD,
                privateKey = "",
                password = "secret",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        assertTrue(
            isSshCredentialFormValid(
                existing = existingPwd,
                name = "db-pwd-2",
                authType = SshAuthType.MANAGED_PASSWORD,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )

        // Key file always requires a path.
        assertFalse(
            isSshCredentialFormValid(
                existing = SshCredentialMeta(id = "cred-3", name = "local", authType = SshAuthType.KEY_FILE),
                name = "local",
                authType = SshAuthType.KEY_FILE,
                privateKey = "",
                password = "",
                keyFilePath = "  ",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        assertTrue(
            isSshCredentialFormValid(
                existing = null,
                name = "local",
                authType = SshAuthType.KEY_FILE,
                privateKey = "",
                password = "",
                keyFilePath = "~/.ssh/id_ed25519",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )

        // SSH agent requires socket path only for CUSTOM provider.
        assertTrue(
            isSshCredentialFormValid(
                existing = null,
                name = "agent",
                authType = SshAuthType.SSH_AGENT,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.SYSTEM,
                socketPath = "",
            ),
        )
        assertFalse(
            isSshCredentialFormValid(
                existing = null,
                name = "agent",
                authType = SshAuthType.SSH_AGENT,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.CUSTOM,
                socketPath = "",
            ),
        )
        assertTrue(
            isSshCredentialFormValid(
                existing = null,
                name = "agent",
                authType = SshAuthType.SSH_AGENT,
                privateKey = "",
                password = "",
                keyFilePath = "",
                agentProvider = SshAgentProvider.CUSTOM,
                socketPath = "~/.1password/agent.sock",
            ),
        )
    }

    @Test
    fun `submit guard prevents double-tap while saving and captures inline errors`() = runTest {
        val guard = SshSheetSubmitGuard()
        val gate = CompletableDeferred<Unit>()
        var calls = 0

        val firstJob = launch {
            val ok = guard.submit(fallbackError = "Save failed") {
                calls++
                gate.await()
                throw IllegalStateException("Duplicate alias")
            }
            assertFalse(ok)
        }
        runCurrent()
        assertTrue(guard.saving)

        // Second tap while saving is ignored without running the action again.
        val secondRan = guard.submit(fallbackError = "Save failed") {
            calls++
        }
        assertFalse(secondRan)
        assertEquals(1, calls)

        gate.complete(Unit)
        firstJob.join()
        assertFalse(guard.saving)
        assertEquals("Duplicate alias", guard.error)

        // Next retry succeeds and clears the previous error.
        val retryOk = guard.submit(fallbackError = "Save failed") {
            calls++
        }
        assertTrue(retryOk)
        assertEquals(2, calls)
        assertFalse(guard.saving)
        assertNull(guard.error)
    }
}
