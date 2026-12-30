package com.anzhiyu.yuyucode.android.ui.session

import com.anzhiyu.yuyucode.kit.model.ConnectStart
import com.anzhiyu.yuyucode.kit.model.MarketConnection
import com.anzhiyu.yuyucode.kit.model.MarketConnectionChange
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SessionMcpSignInLogicTest {

    @Test
    fun `expired device code surfaces error with retry and fetches a fresh code on retry`() {
        val firstCode = ConnectStart.Device(
            loginId = "login-1",
            userCode = "ABCD-1234",
            verificationUri = "https://auth.example.com/device",
            expiresAt = 1_700_000_000.0,
        )
        var state = SessionMcpSignInState().onBeginConnect().onConnectStarted(firstCode)
        assertFalse(state.showsDeviceErrorRetry)
        assertNull(state.error)

        // Unrelated server or stale loginId error does not clobber the active device code.
        val (afterOtherServer, otherOutcome) = state.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-other", MarketConnection.Error("Other error"), loginId = "login-1"),
            fallbackError = "Could not start sign-in",
        )
        assertEquals(SessionMcpConnectionOutcome.Ignore, otherOutcome)
        assertEquals(state, afterOtherServer)

        val (afterStaleLogin, staleOutcome) = state.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Error("Old login cancelled"), loginId = "login-0"),
            fallbackError = "Could not start sign-in",
        )
        assertEquals(SessionMcpConnectionOutcome.Ignore, staleOutcome)
        assertEquals(state, afterStaleLogin)

        // Expiry error for the active login transitions device step into error + retry mode.
        val (afterExpiry, expiryOutcome) = state.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Error("Verification code expired."), loginId = "login-1"),
            fallbackError = "Could not start sign-in",
        )
        assertEquals(SessionMcpConnectionOutcome.Failed("Verification code expired."), expiryOutcome)
        assertTrue(afterExpiry.showsDeviceErrorRetry)
        assertEquals("Verification code expired.", afterExpiry.error)

        // Tapping Retry clears the expired code and error, then displays the newly issued code.
        val retrying = afterExpiry.onBeginConnect()
        assertTrue(retrying.starting)
        assertNull(retrying.connectStart)
        assertNull(retrying.error)

        val freshCode = ConnectStart.Device(
            loginId = "login-2",
            userCode = "WXYZ-9999",
            verificationUri = "https://auth.example.com/device",
            expiresAt = 1_700_000_600.0,
        )
        state = retrying.onConnectStarted(freshCode)
        assertFalse(state.showsDeviceErrorRetry)
        assertEquals("WXYZ-9999", (state.connectStart as ConnectStart.Device).userCode)

        // Successful connection completes cleanly.
        val (afterConnected, connectedOutcome) = state.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Connected("alice@example.com"), loginId = "login-2"),
            fallbackError = "Could not start sign-in",
        )
        assertEquals(SessionMcpConnectionOutcome.Connected, connectedOutcome)
        assertNull(afterConnected.error)
    }

    @Test
    fun `empty connection error falls back to change error then default message`() {
        val code = ConnectStart.Device("login-1", "1111-2222", "https://auth.example.com", 0.0)
        val state = SessionMcpSignInState().onConnectStarted(code)

        val (_, fromChangeError) = state.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Error(""), loginId = "login-1", error = "Denied by user"),
            fallbackError = "Fallback",
        )
        assertEquals(SessionMcpConnectionOutcome.Failed("Denied by user"), fromChangeError)

        val (_, fromFallback) = state.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Error(""), loginId = null, error = null),
            fallbackError = "Fallback",
        )
        assertEquals(SessionMcpConnectionOutcome.Failed("Fallback"), fromFallback)
    }

    @Test
    fun `late old-login error while starting retry is ignored and untagged failure does not complete pending login`() {
        val retrying = SessionMcpSignInState().onBeginConnect()
        assertTrue(retrying.starting)
        assertNull(retrying.connectStart)

        val (afterOldLoginError, oldOutcome) = retrying.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Error("Cancelled"), loginId = "login-old"),
            fallbackError = "Fallback",
        )
        assertEquals(SessionMcpConnectionOutcome.Ignore, oldOutcome)
        assertTrue(afterOldLoginError.starting)
        assertNull(afterOldLoginError.error)

        val (afterUntaggedStartingError, untaggedOutcome) = retrying.onConnectionChange(
            serverId = "srv-1",
            change = MarketConnectionChange("srv-1", MarketConnection.Error("Stale"), loginId = null),
            fallbackError = "Fallback",
        )
        assertEquals(SessionMcpConnectionOutcome.Ignore, untaggedOutcome)
        assertTrue(afterUntaggedStartingError.starting)
        assertNull(afterUntaggedStartingError.error)

        assertFalse(shouldMarkPendingLoginCompletedOnFailure(pendingLoginId = "login-2", eventLoginId = null))
        assertFalse(shouldMarkPendingLoginCompletedOnFailure(pendingLoginId = "login-2", eventLoginId = "login-1"))
        assertTrue(shouldMarkPendingLoginCompletedOnFailure(pendingLoginId = "login-2", eventLoginId = "login-2"))
    }
}
