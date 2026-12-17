package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.yuyu.BootGate.Decision
import com.anzhiyu.yuyucode.kit.yuyu.BootGate.Input
import com.anzhiyu.yuyucode.kit.yuyu.BootGate.Link
import com.anzhiyu.yuyucode.kit.yuyu.BootGate.Step
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BootGateTest {
    private fun host(link: Link, name: String = "MacBook Pro", loaded: Boolean = false) =
        BootGate.Host(name, link, loaded)

    @Test
    fun `cached lists go straight to Home`() {
        assertEquals(Decision.Yield, BootGate.decide(Input(0, hosts = listOf(host(Link.CONNECTING, loaded = true)))))
    }

    @Test
    fun `no computer gives way at once`() {
        assertEquals(Decision.Yield, BootGate.decide(Input(0, hosts = emptyList())))
    }

    @Test
    fun `other pages are never covered`() {
        assertEquals(Decision.Yield, BootGate.decide(Input(0, otherPage = true, hosts = listOf(host(Link.CONNECTING)))))
    }

    @Test
    fun `the background gives way`() {
        assertEquals(Decision.Yield, BootGate.decide(Input(100, foreground = false, hosts = listOf(host(Link.CONNECTING)))))
    }

    @Test
    fun `waits three seconds at most`() {
        val hosts = listOf(host(Link.CONNECTING))
        assertEquals(Decision.Show(Step.Connecting("MacBook Pro")), BootGate.decide(Input(2_999, hosts = hosts)))
        assertEquals(Decision.Yield, BootGate.decide(Input(BootGate.LIMIT_MS, hosts = hosts)))
    }

    @Test
    fun `follows the real steps`() {
        assertEquals(Decision.Show(Step.Finding), BootGate.decide(Input(0, hosts = listOf(host(Link.WAITING)))))
        assertEquals(
            Decision.Show(Step.Finding),
            BootGate.decide(Input(0, hosts = listOf(host(Link.CONNECTING, "A"), host(Link.CONNECTING, "B")))),
        )
        assertEquals(
            Decision.Show(Step.Connecting("MacBook Pro")),
            BootGate.decide(Input(0, hosts = listOf(host(Link.CONNECTING)))),
        )
        assertEquals(
            Decision.Show(Step.Loading),
            BootGate.decide(Input(0, hosts = listOf(host(Link.CONNECTED), host(Link.CONNECTING, "B")))),
        )
        assertTrue(Step.Finding.progress < Step.Connecting("").progress)
        assertTrue(Step.Connecting("").progress < Step.Loading.progress)
    }

    @Test
    fun `failed computers show Home with their state`() {
        assertEquals(
            Decision.Yield,
            BootGate.decide(Input(200, hosts = listOf(host(Link.FAILED), host(Link.FAILED, "B")))),
        )
        assertEquals(
            Decision.Show(Step.Connecting("B")),
            BootGate.decide(Input(200, hosts = listOf(host(Link.FAILED), host(Link.CONNECTING, "B")))),
        )
    }

    @Test
    fun `once gone it stays gone`() {
        val gate = BootGate()
        assertEquals(Decision.Show(Step.Connecting("MacBook Pro")), gate.update(Input(0, hosts = listOf(host(Link.CONNECTING)))))
        assertEquals(Decision.Yield, gate.update(Input(500, hosts = listOf(host(Link.CONNECTED, loaded = true)))))
        assertEquals(Decision.Yield, gate.update(Input(600, hosts = listOf(host(Link.CONNECTING)))))
        assertTrue(gate.yielded)
    }

    @Test
    fun `the detail waits 400 ms`() {
        assertFalse(BootGate.showsDetail(399))
        assertTrue(BootGate.showsDetail(400))
    }
}
