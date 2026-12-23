package com.anzhiyu.yuyucode.android.ui.bots

import com.anzhiyu.yuyucode.android.ui.swarm.SwarmMemberSessionBinding
import com.anzhiyu.yuyucode.android.ui.swarm.extractSwarmApproval
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage
import com.anzhiyu.yuyucode.kit.yuyu.askedAccess
import com.anzhiyu.yuyucode.kit.yuyu.asksForAccess
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What Codex asks to use in a request a Bot passes on, from a computer set to English. */
class BotWorkAccessTest {
    private val shownBefore = HostMessage.showsChinese

    @AfterEach
    fun restoreLanguage() {
        HostMessage.showsChinese = shownBefore
    }

    private val written = listOf("Network access", "Read /etc/hosts")
    private val words = """"type": "markdown", "markdown": "- Network access\n- Read /etc/hosts""""
    private val lines =
        """{"key": "codex.approval.network"}, {"key": "codex.approval.read", "params": {"path": "/etc/hosts"}}"""
    private val listed = """"content": [{$words, "permissionLines": [$lines]}],"""

    /** Codex's "More permissions", without content from a computer that sends none. */
    private fun request(content: String = ""): ThreadRequest.BotWorkRequest = passedOn(
        """
        "toolTitle": "More permissions", "toolKind": "other", $content
        "permission": {"requestId": "r:1", "risk": "safe", "options": [
            {"id": "allow_permissions_turn", "name": "Allow for this turn", "kind": "allow_once"},
            {"id": "allow_permissions_session", "name": "Allow for this session", "kind": "allow_always"},
            {"id": "reject_permissions", "name": "Deny, and keep going", "kind": "reject_once"}]}
        """,
    )

    private fun command(content: String = ""): ThreadRequest.BotWorkRequest = passedOn(
        """
        "toolTitle": "Run a command", "toolKind": "execute", "rawInput": "npm ci", $content
        "permission": {"requestId": "r:1", "risk": "safe", "options": [
            {"id": "allow_once", "name": "Allow once", "kind": "allow_once"},
            {"id": "cancel", "name": "Deny, and say what to do instead", "kind": "reject_once"}]}
        """,
    )

    private fun passedOn(fields: String): ThreadRequest.BotWorkRequest {
        val sent = """{"kind": "bot_work_request", "id": "e:1", "workSessionId": "s:2", $fields}"""
        val entry = ThreadEntry.fromJson(Json.parseToJsonElement(sent).jsonObject)
        return entry.toPendingRequest() as ThreadRequest.BotWorkRequest
    }

    /** What its card draws. */
    private fun card(request: ThreadRequest.BotWorkRequest): ToolEntry = syntheticBotWorkToolEntry(request.entry)

    @Test
    fun `lists the access as in the session it comes from`() {
        for (tool in listOf(card(request(listed)), card(command(listed)))) {
            assertTrue(tool.asksForAccess)
            HostMessage.showsChinese = { true }
            assertEquals(listOf("网络访问", "读取 /etc/hosts"), tool.askedAccess)
            HostMessage.showsChinese = { false }
            assertEquals(written, tool.askedAccess)
        }

        // A computer before 0.2.6 lists it in plain text.
        HostMessage.showsChinese = { true }
        assertEquals(written, card(request(""""content": [{$words}],""")).askedAccess)

        val unsaid = card(request())
        assertTrue(unsaid.asksForAccess && unsaid.askedAccess.isEmpty())
    }

    @Test
    fun `is not allowed from the team panel, which does not show the access`() {
        val session = SessionSummary("s:1", "codex", "/work", status = SessionStatus.AWAITING_PERMISSION)
        val worker = SwarmMemberSessionBinding("atlas", session.id, session)
        fun answers(request: ThreadRequest): Pair<String?, String?> {
            val approval = extractSwarmApproval(request, worker, askedAtMs = 1, fallbackTitle = "Permission")
            return approval.approveOptionId to approval.rejectOptionId
        }
        assertEquals("allow_once" to "cancel", answers(command()))
        assertEquals(null to "cancel", answers(command(listed)))
        for (asked in listOf(request(listed), request())) {
            assertEquals(null to "reject_permissions", answers(asked))
        }
    }
}
