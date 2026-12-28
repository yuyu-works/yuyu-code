package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.fenceToolOutput
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RoutineQuickPermissionTest {
    private val permission = PendingPermission(
        requestId = "request",
        options = listOf(
            PendingPermission.Option("allow", "Allow once", PermissionKind.ALLOW_ONCE),
            PendingPermission.Option("deny", "Deny", PermissionKind.REJECT_ONCE),
        ),
    )
    private val command = ToolEntry("tool", "Shell", ToolEntry.Kind.EXECUTE, rawInput = "pnpm test")
    private val fetch = command.copy(title = "Open", toolKind = ToolEntry.Kind.FETCH, rawInput = "https://example.org/?a=1&b=2")

    private fun quick(tool: ToolEntry, pending: PendingPermission = permission) =
        routineQuickPermission(listOf(ThreadRequest.Permission(tool.copy(permission = pending), pending)))

    @Test
    fun decodedArgumentsChangeTheRequestEvenWhenTheCommandLooksIdentical() {
        fun decode(extra: String) = YuyuJson.decodeFromString<ToolEntry>(
            """{"id":"tool","title":"Shell","toolKind":"execute","rawInput":"pnpm test"$extra}""",
        )
        val old = decode("")
        val changed = decode(""","commandInput":"{\"cwd\":\"/other\"}"""")
        assertEquals(command, old)
        assertEquals("""{"cwd":"/other"}""", changed.commandInput)
        assertNotEquals(ThreadRequest.Permission(old, permission), ThreadRequest.Permission(changed, permission))
        assertEquals(old.rawInput, quick(old)?.tool?.rawInput)
        assertNull(quick(changed))
        assertNull(quick(fetch.copy(commandInput = "{}")))
    }

    @Test
    fun eitherMcpIdentityChangesTheRequestAndRulesOutQuickApproval() {
        val old = YuyuJson.decodeFromString<PendingPermission>("""{"requestId":"request"}""")
        assertNull(old.mcpTool)
        assertNull(old.displayMcpTool)
        for (field in listOf("mcpTool", "displayMcpTool")) {
            val marked = YuyuJson.decodeFromString<PendingPermission>(
                """{"requestId":"request","$field":{"server":"server","tool":"exec"}}""",
            ).copy(options = permission.options)
            val tool = if (field == "mcpTool") marked.mcpTool else marked.displayMcpTool
            assertEquals(PendingPermission.McpTool("server", "exec"), tool)
            assertNotEquals(ThreadRequest.Permission(command, permission), ThreadRequest.Permission(command, marked))
            assertNull(quick(command, marked))
            assertNull(quick(fetch, marked))
        }
    }

    @Test
    fun onlySingleCommandsOrSingleUrlsAreEligible() {
        for (input in listOf(" \npnpm test\r\n", "pnpm test 2>&1", "pnpm test &>log", "pnpm test &>>log")) {
            assertEquals(input, quick(command.copy(rawInput = input))?.tool?.rawInput)
        }
        assertEquals(fetch.rawInput, quick(fetch)?.tool?.rawInput)
        for (input in listOf(
            "{}", " [] ", """{"cmd":"build"}""", "[1,2]", "echo A & echo B", "server &",
            "echo 'A&B'", "one&&two", "one\ntwo", "echo \u202Ehidden", " ", "a".repeat(61),
        )) {
            assertNull(quick(command.copy(rawInput = input)), input)
        }
        assertNull(quick(command.copy(title = "mcp__example__run")))
        assertNull(quick(fetch.copy(title = "kettu: browser_navigate")))
        assertNull(quick(fetch.copy(rawInput = "https://example.org/ more")))
        assertNull(quick(command, permission.copy(risk = PermissionRisk.DESTRUCTIVE)))
    }

    @Test
    fun codexDeclineComesBeforeCancelAndAllowMustStayUnambiguous() {
        val options = listOf(
            PendingPermission.Option("allow_once", "Allow", PermissionKind.ALLOW_ONCE),
            PendingPermission.Option("allow_for_session", "Session", PermissionKind.ALLOW_ALWAYS),
            PendingPermission.Option("decline", "Decline", PermissionKind.REJECT_ONCE),
            PendingPermission.Option("cancel", "Cancel", PermissionKind.REJECT_ONCE),
        )
        val codex = permission.copy(options = options)
        val approved = requireNotNull(quick(command, codex)).permission
        assertEquals("decline", approved.routineAnswerOption(PermissionKind.REJECT_ONCE)?.id)
        assertEquals("allow_once", approved.routineAnswerOption(PermissionKind.ALLOW_ONCE)?.id)
        assertNull(approved.routineAnswerOption(PermissionKind.ALLOW_ALWAYS))
        assertNull(quick(command, codex.copy(options = options + options.first().copy(id = "other"))))
        assertNull(quick(command, codex.copy(options = options + options[2])))
        assertNull(quick(command, codex.copy(options = options.take(2))))
    }

    @Test
    fun refreshedRequestMustStillBeTheOnlyUnchangedOne() {
        val shown = requireNotNull(quick(command))
        val changed = requireNotNull(quick(command.copy(rawInput = "pnpm build")))
        assertTrue(sameRoutinePermission(shown, listOf(shown), 1, 0, 1))
        assertFalse(sameRoutinePermission(shown, listOf(changed), 1, 0, 1))
        assertFalse(sameRoutinePermission(shown, listOf(shown, changed), 2, 0, 2))
        assertFalse(sameRoutinePermission(shown, listOf(shown), 2, 0, 1))
        assertFalse(sameRoutinePermission(shown, listOf(shown), 1, 1, 1))
        assertFalse(sameRoutinePermission(shown, listOf(shown), 1, 0, 2))
        assertFalse(sameRoutinePermission(shown, emptyList(), 0, 0, 0))
    }

    @Test
    fun terminalEchoMustRepeatExactlyTheVisibleCommand() {
        for (text in listOf(
            "pnpm test", "  $ pnpm test\n", "`pnpm test`", "`$ pnpm test`", fenceToolOutput("pnpm test"),
            "```console\n$ pnpm test\n```", "```sh\r\npnpm test\r\n```",
        )) {
            val echo = ToolContent.Markdown(text)
            assertEquals(command.rawInput, quick(command.copy(content = listOf(echo)))?.tool?.rawInput, text)
        }
        for (text in listOf(
            "`$ pnpm test`\nAccess another folder", "`$ pnpm build`", "``pnpm test``",
            fenceToolOutput("`pnpm test`"), "```extra access\npnpm test\n```", "$  pnpm test",
        )) {
            assertNull(quick(command.copy(content = listOf(ToolContent.Markdown(text)))), text)
        }
    }

    @Test
    fun evenSingleFencedNotesAndTerminalOutputRequireReview() {
        val output = ToolContent.Markdown(fenceToolOutput("running"))
        val echo = ToolContent.Markdown("`pnpm test`")
        assertNull(quick(command.copy(content = listOf(echo, output))))
        for (item in listOf(
            output,
            ToolContent.Markdown(fenceToolOutput("Also grant network access")),
            ToolContent.Markdown("Also grant network access"),
            echo.copy(permissionLines = emptyList()),
            ToolContent.Markdown(output.markdown + "\nmore\n" + output.markdown),
            output.copy(permissionLines = emptyList()),
            ToolContent.Diff("file", newText = "change"),
        )) {
            assertNull(quick(command.copy(content = listOf(item))))
            assertNull(quick(fetch.copy(content = listOf(item))))
        }
    }
}
