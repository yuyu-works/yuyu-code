package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.kit.client.SubscriptionChange
import com.anzhiyu.yuyucode.kit.model.AccountResets
import com.anzhiyu.yuyucode.kit.model.PlanResets
import com.anzhiyu.yuyucode.kit.model.PlanStatus
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SubscriptionActionsTest {
    private val a = PlanCardHostRef(
        hostId = "a", hostName = "Studio", platform = null, agentId = "codex", agentName = "Codex",
        harnessName = null, isOnline = true, editable = true, loginRequired = false, deviceCode = false,
    )
    private val b = a.copy(hostId = "b")
    private val day = SubscriptionChange.Day("2030-01-02")

    @Test
    fun `a merged plan can spend only the credits of the computer and profile that supplied them`() {
        val credits = AccountResets(1, listOf(PlanResets.Credit("credit")), observedAt = 10.0,
            hostId = b.hostId, agentId = b.agentId)
        val card = PlanCardItem(
            cardKey = "plan", agentId = a.agentId, title = "Codex", subtitle = null, planTier = null,
            limits = emptyList(), balances = emptyList(), resets = credits, readAt = 20.0,
            primaryHostId = a.hostId, hosts = listOf(a.copy(isOnline = false), b),
            status = PlanStatus(), harness = "codex",
        )
        assertEquals(b, card.resetSource)
        assertTrue(card.canSpendReset)
        assertFalse(card.copy(hosts = listOf(a, b.copy(isOnline = false))).canSpendReset)
        assertNull(card.copy(hosts = listOf(a)).resetSource)
        assertNull(card.copy(hosts = listOf(a, b.copy(agentId = "codex~other"))).resetSource)
        assertFalse(card.copy(resets = credits.copy(count = 0)).canSpendReset)
        assertFalse(card.copy(resets = credits.copy(each = null)).canSpendReset)
    }

    @Test
    fun `a retry that succeeds on A keeps the failed date change for B until it reconnects`() {
        val offline = b.copy(isOnline = false)
        val otherAgent = b.copy(agentId = "codex~2")
        val (ready, pending) = subscriptionTargets(listOf(a, offline, otherAgent), day, retry = listOf(a, b))
        assertEquals(listOf(a), ready)
        assertEquals(listOf(offline), pending)

        val (reconnected, remaining) = subscriptionTargets(listOf(a, b, otherAgent), day, retry = pending)
        assertEquals(listOf(b), reconnected)
        assertTrue(remaining.isEmpty())
    }

    @Test
    fun `only a previously failed change stays pending while a computer cannot edit the account`() {
        val locked = b.copy(editable = false)
        val hosts = listOf(a, locked)
        val (ready, pending) = subscriptionTargets(hosts, day, retry = null)
        assertEquals(listOf(a), ready)
        assertTrue(pending.isEmpty())
        assertEquals(listOf(locked), subscriptionTargets(hosts, day, retry = listOf(a, b)).second)
        assertEquals(hosts, subscriptionTargets(hosts, change = null, retry = listOf(a, b)).first)
    }
}
