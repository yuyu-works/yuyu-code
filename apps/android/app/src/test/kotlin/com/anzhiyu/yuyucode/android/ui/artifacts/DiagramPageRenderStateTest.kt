package com.anzhiyu.yuyucode.android.ui.artifacts

import kotlinx.coroutines.CancellationException
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.DiagramNode
import com.anzhiyu.yuyucode.kit.model.DiagramNodeShape
import com.anzhiyu.yuyucode.kit.model.DiagramPage

class DiagramPageRenderStateTest {

    private val samplePage = DiagramPage(
        id = "p1",
        name = "Sample",
        nodes = listOf(DiagramNode("a", DiagramNodeShape.STEP, "Hello")),
    )

    @Test
    fun computeDiagramPageRenderStateReturnsReadyForValidPage() {
        val state = computeDiagramPageRenderState(samplePage)
        assertTrue(state is DiagramPageRenderState.Ready)
        assertEquals(1, (state as DiagramPageRenderState.Ready).drawing.nodes.size)
    }

    @Test
    fun computeDiagramPageRenderStateCatchesDrawingFailureAsFailed() {
        val state = computeDiagramPageRenderState(samplePage) {
            throw IllegalStateException("unexpected layout failure")
        }
        assertEquals(DiagramPageRenderState.Failed, state)
    }

    @Test
    fun computeDiagramPageRenderStateRethrowsCancellationException() {
        assertThrows(CancellationException::class.java) {
            computeDiagramPageRenderState(samplePage) {
                throw CancellationException("tab switched")
            }
        }
    }
}
