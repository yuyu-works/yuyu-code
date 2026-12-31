package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SessionStartFailureTest {
    @Test
    fun onlySuggestSigningInForAResumableSessionWithAVisibleAgent() {
        val signedOut = SessionStartFailure.SignedOut
        assertTrue(signedOut.offersSignInHelp(false, false, true))
        assertFalse(signedOut.offersSignInHelp(true, false, true))
        assertFalse(signedOut.offersSignInHelp(false, true, true))
        assertFalse(signedOut.offersSignInHelp(false, false, false))
        assertFalse(SessionStartFailure.None.offersSignInHelp(false, false, true))
    }

    private data class Flags(val online: Boolean, val archived: Boolean, val unreadable: Boolean, val removed: Boolean)

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `SessionError decodes canStartOver and stays backward compatible with older hosts`() {
        val modern = json.decodeFromString<SessionError>(
            """{"message":"Folder moved","detail":"ENOENT","canStartOver":true}""",
        )
        assertEquals(SessionError("Folder moved", "ENOENT", true), modern)

        val legacy = json.decodeFromString<SessionError>(
            """{"message":"Program not found"}""",
        )
        assertEquals(SessionError("Program not found", null, null), legacy)
        assertNull(legacy.canStartOver)
    }

    @Test
    fun `HostClient retry with startOver sends sessions retry with startOver true`() = runTest {
        val channel = FixtureChannel().respondOk("sessions.retry")
        val client = HostClient(channel)
        assertTrue(client.retry("sess-1", startOver = true))
        val req = channel.recorded.single()
        assertEquals("sessions.retry", req.method)
        assertEquals("sess-1", req.params.str("sessionId"))
        assertEquals(true, req.params.bool("startOver"))
        assertFalse(req.params.containsKey("failure"))
        assertFalse(req.params.containsKey("switchAgent"))
    }

    @Test
    fun `only the archived owner of a non-scratch session needs restoring`() {
        val session = SessionSummary("s", "agent", "/p", status = SessionStatus.FAILED)
        val archived = Project("/p", "Project", archivedAt = 12.0)
        val projects = listOf(archived, Project("/active", "Active"))
        assertEquals(archived, session.archivedProject(projects))
        assertNull(session.copy(scratch = true).archivedProject(projects))
        assertNull(session.copy(projectPath = "").archivedProject(projects))
        assertNull(session.copy(projectPath = "/active").archivedProject(projects))
        assertNull(session.copy(projectPath = "/p/sub").archivedProject(projects))
        assertEquals(archived, session.copy(projectPath = "/other", projectOwner = "/p").archivedProject(projects))
        val state = resolveSessionStartFailure(
            session.status, session.origin, false, SessionError("Stopped", canStartOver = true),
            isOnline = true, isArchived = false, worktreeUnreadable = false, agentRemoved = false,
            isProjectArchived = true,
        )
        assertEquals(SessionStartFailure.Failed("Stopped", null, false, false), state)
    }

    @Test
    fun `hidden account names suppress both raw fields without disabling recovery`() {
        val failure = resolveSessionStartFailure(
            SessionStatus.FAILED, SessionOrigin.USER, false,
            SessionError("user@example.org stopped", "detail for user@example.org", true),
            isOnline = true, isArchived = false, worktreeUnreadable = false, agentRemoved = false,
            hideAccountNames = true,
        )
        assertEquals(SessionStartFailure.Failed(null, null, showRetry = true, showStartOver = true), failure)
    }

    @Test
    fun `resolveSessionStartFailure covers regular failed, canStartOver, auth_required, bot_work, offline, archived, unreadable, removed agent, and fallback`() {
        val err = SessionError(message = "Context limit", detail = "trace line")

        // Regular failed without canStartOver (older hosts)
        assertEquals(
            SessionStartFailure.Failed(
                message = "Context limit",
                detail = "trace line",
                showRetry = true,
                showStartOver = false,
            ),
            resolveSessionStartFailure(
                status = SessionStatus.FAILED,
                origin = SessionOrigin.USER,
                isBotWork = false,
                error = err,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )

        // Regular failed with canStartOver
        assertEquals(
            SessionStartFailure.Failed(
                message = "Folder moved",
                detail = "ENOENT",
                showRetry = true,
                showStartOver = true,
            ),
            resolveSessionStartFailure(
                status = SessionStatus.FAILED,
                origin = SessionOrigin.USER,
                isBotWork = false,
                error = SessionError(message = "Folder moved", detail = "ENOENT", canStartOver = true),
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )

        // Missing or blank message uses fallback
        val blank = resolveSessionStartFailure(
            status = SessionStatus.FAILED,
            origin = SessionOrigin.USER,
            isBotWork = false,
            error = SessionError(message = "   "),
            isOnline = true,
            isArchived = false,
            worktreeUnreadable = false,
            agentRemoved = false,
        ) as SessionStartFailure.Failed
        assertTrue(blank.usesFallbackMessage)
        assertNull(blank.message)
        assertTrue(blank.showRetry)
        assertFalse(blank.showStartOver)

        // auth_required shows SignedOut on regular sessions
        assertEquals(
            SessionStartFailure.SignedOut,
            resolveSessionStartFailure(
                status = SessionStatus.AUTH_REQUIRED,
                origin = SessionOrigin.USER,
                isBotWork = false,
                error = null,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )

        // Bot work and subagent do not duplicate
        assertEquals(
            SessionStartFailure.None,
            resolveSessionStartFailure(
                status = SessionStatus.FAILED,
                origin = SessionOrigin.BOT_WORK,
                isBotWork = true,
                error = err,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )
        assertEquals(
            SessionStartFailure.None,
            resolveSessionStartFailure(
                status = SessionStatus.AUTH_REQUIRED,
                origin = SessionOrigin.BOT_WORK,
                isBotWork = true,
                error = err,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )
        assertEquals(
            SessionStartFailure.None,
            resolveSessionStartFailure(
                status = SessionStatus.FAILED,
                origin = SessionOrigin.SUBAGENT,
                isBotWork = false,
                error = err,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )

        // Offline, archived, unreadable worktree, removed agent keep card without buttons
        val startOverErr = SessionError(message = "Folder moved", canStartOver = true)
        for ((online, archived, unreadable, removed) in listOf(
            Flags(online = false, archived = false, unreadable = false, removed = false),
            Flags(online = true, archived = true, unreadable = false, removed = false),
            Flags(online = true, archived = false, unreadable = true, removed = false),
            Flags(online = true, archived = false, unreadable = false, removed = true),
        )) {
            assertEquals(
                SessionStartFailure.Failed(
                    message = "Folder moved",
                    detail = null,
                    showRetry = false,
                    showStartOver = false,
                ),
                resolveSessionStartFailure(
                    status = SessionStatus.FAILED,
                    origin = SessionOrigin.USER,
                    isBotWork = false,
                    error = startOverErr,
                    isOnline = online,
                    isArchived = archived,
                    worktreeUnreadable = unreadable,
                    agentRemoved = removed,
                ),
            )
        }

        // Recovered status clears card
        assertEquals(
            SessionStartFailure.None,
            resolveSessionStartFailure(
                status = SessionStatus.READY,
                origin = SessionOrigin.USER,
                isBotWork = false,
                error = null,
                isOnline = true,
                isArchived = false,
                worktreeUnreadable = false,
                agentRemoved = false,
            ),
        )
    }
}
