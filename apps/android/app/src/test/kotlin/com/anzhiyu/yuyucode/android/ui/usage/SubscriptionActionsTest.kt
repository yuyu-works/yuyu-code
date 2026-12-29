package com.anzhiyu.yuyucode.android.ui.usage

import com.anzhiyu.yuyucode.kit.client.SubscriptionChange
import org.junit.jupiter.api.Assertions.assertEquals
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
