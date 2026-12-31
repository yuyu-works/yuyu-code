package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpRequest
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test

class HostedTeamGateTest {
    @Test fun anUpdateOnDiscoveryStopsNewPreviewsButKeepsAnOpenInvite() = runTest {
        val gate = HostedTeamGate()
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        val sent = mutableListOf<String>()
        val normal = AccountHttpResponse(200, "{}".toByteArray())
        val sync = gate.forSync(AccountHttpFetcher { request -> sent.add(request.url); normal }) { error("Not withdrawn") }
        val base = "https://example.test/api/v1"
        val preview = AccountHttpRequest("$base/team-invites/preview", method = "POST")
        val claim = AccountHttpRequest("$base/team-invites/claim", method = "POST")
        assertTrue(gate.begin("a", 0, enabled = true))
        assertSame(normal, sync.fetch(preview))
        assertNull(gate.read("https://example.test", AccountHttpFetcher { update }) { "sample" })
        assertSame(normal, sync.fetch(claim))
        assertSame(update, sync.fetch(preview))
        assertSame(update, sync.fetch(AccountHttpRequest("$base/teams")))
        assertEquals(listOf(preview.url, claim.url), sent)
        assertTrue(gate.begin("b", 1, enabled = true))
        assertSame(normal, sync.fetch(preview))
    }

    @Test fun anUpdateRequestDoesNotGrantEntryOrRepeatTheProbe() = runTest {
        val gate = HostedTeamGate()
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        assertTrue(gate.begin("a", 0, enabled = true))
        assertNull(gate.read("https://example.test", AccountHttpFetcher { update }) { "sample" })
        assertTrue(gate.updateRequired)
        assertFalse(gate.begin("a", 1_800_001, enabled = true))
        val sync = gate.forSync(AccountHttpFetcher { error("Must reuse the probe") }) { error("Not withdrawn") }
        assertSame(update, sync.fetch(AccountHttpRequest("https://example.test/api/v1/teams")))
        assertTrue(gate.begin("b", 1_800_002, enabled = true))
        assertFalse(gate.updateRequired)
    }

    @Test fun returningUsesTheRemainingMinuteOnlyForAccountsWithTeams() {
        assertEquals(0L, HostedTeamGate.resumeDelay(null, 42, true))
        assertEquals(15_000L, HostedTeamGate.resumeDelay(100_000, 145_000, true))
        assertEquals(0L, HostedTeamGate.resumeDelay(100_000, 160_000, true))
        assertEquals(0L, HostedTeamGate.resumeDelay(100_000, 200_000, true))
        assertEquals(60_000L, HostedTeamGate.resumeDelay(100_000, 200_000, false))
    }

    @Test fun onlyAnAllowedAccountOpensStorage() = runTest {
        var requests = 0
        var reads = 0
        var opened = 0
        var status = 404
        val gate = HostedTeamGate()
        val fetch = AccountHttpFetcher {
            requests++
            assertEquals("https://example.test/api/v1/teams", it.url)
            AccountHttpResponse(status, """{"teams":[]}""".toByteArray())
        }
        suspend fun ask(id: String?, at: Long, enabled: Boolean = true, saved: Boolean = false) {
            if (!gate.begin(id, at, enabled)) return
            val answer = gate.read("https://example.test", fetch) { reads++; "sample" }
            if (answer ?: saved) opened++
        }
        assertTrue(YuyuBrand.HOSTED_TEAMS)
        assertFalse(YuyuBrand.TEAM_INSTANCES)
        ask(null, 0)
        ask("a", 0, enabled = false)
        assertEquals(0, reads)
        ask("a", 1)
        ask("a", 1_800_000)
        assertEquals(1, reads)
        assertEquals(1, requests)
        assertEquals(0, opened)
        status = 200
        ask("a", 1_800_001)
        status = 500
        ask("a", 3_600_001, saved = true)
        ask("b", 3_600_002)
        status = 404
        ask("a", 3_600_003, saved = true)
        assertEquals(2, opened)
        assertEquals(5, requests)
    }
}
