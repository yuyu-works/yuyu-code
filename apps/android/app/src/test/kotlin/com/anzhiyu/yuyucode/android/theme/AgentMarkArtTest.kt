package com.anzhiyu.yuyucode.android.theme

import androidx.core.graphics.PathParser
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AgentMarkArtTest {

    @Test
    fun `maps deveco harness to ink even-odd vector mark`() {
        assertTrue(AgentMarkArt.harnesses.contains("deveco"))

        val art = AgentMarkArt.of("deveco")
        assertNotNull(art)
        assertSame(art, AgentMarkArt.of("deveco~work".substringBefore("~")))

        val resolved = art!!
        assertEquals(0f, resolved.vbX)
        assertEquals(0f, resolved.vbY)
        assertEquals(24f, resolved.vbW)
        assertEquals(24f, resolved.vbH)

        for (layers in listOf(resolved.color, resolved.mono)) {
            assertEquals(1, layers.size)
            val layer = layers.single()
            assertEquals(MarkPaint.Ink, layer.paint)
            assertTrue(layer.evenOdd)
            assertTrue(layer.d.startsWith("M"))
            assertTrue(layer.d.endsWith("z"))
            val nodes = PathParser.createNodesFromPathData(normalizeSvgArcFlags(layer.d))
            assertTrue(nodes.isNotEmpty())
        }
    }

    @Test
    fun `maps doubao and trae harnesses to ink even-odd vector marks`() {
        assertTrue(AgentMarkArt.harnesses.contains("doubao"))
        assertTrue(AgentMarkArt.harnesses.contains("trae"))
        assertNotNull(AgentMarkArt.of("trae"))

        val art = AgentMarkArt.of("doubao")
        assertNotNull(art)
        assertSame(art, AgentMarkArt.of("doubao~work".substringBefore("~")))

        val resolved = art!!
        assertEquals(0f, resolved.vbX)
        assertEquals(0f, resolved.vbY)
        assertEquals(24f, resolved.vbW)
        assertEquals(24f, resolved.vbH)

        for (layers in listOf(resolved.color, resolved.mono)) {
            assertEquals(3, layers.size)
            assertEquals(listOf(0.5f, 1f, 0.5f), layers.map { it.opacity })
            for (layer in layers) {
                assertEquals(MarkPaint.Ink, layer.paint)
                assertTrue(layer.evenOdd)
                val nodes = PathParser.createNodesFromPathData(normalizeSvgArcFlags(layer.d))
                assertTrue(nodes.isNotEmpty())
            }
        }
    }
}
