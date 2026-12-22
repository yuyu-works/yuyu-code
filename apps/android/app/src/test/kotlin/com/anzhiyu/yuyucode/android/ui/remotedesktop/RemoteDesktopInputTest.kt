package com.anzhiyu.yuyucode.android.ui.remotedesktop

import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopInput.Source
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopModifier
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseButton
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteDesktopInputTest {

    private val sent = ArrayList<String>()

    private fun TestScope.input() = RemoteDesktopInput(this) { event ->
        sent += when (event) {
            is RemoteDesktopInputEvent.MouseButton ->
                listOf(event.button.rawValue, event.action.rawValue)
                    .plus(event.modifiers.map { it.rawValue })
                    .joinToString(" ")
            is RemoteDesktopInputEvent.MouseMoveRel -> "move"
            else -> event.toString()
        }
    }

    private val move = RemoteDesktopInputEvent.MouseMoveRel(4.0, 0.0)

    private fun RemoteDesktopInput.down(vararg modifiers: RemoteDesktopModifier) =
        keyDown(RemoteDesktopMouseButton.LEFT, modifiers.toList())

    private fun RemoteDesktopInput.up() = keyUp(RemoteDesktopMouseButton.LEFT)

    @Test
    fun `a quick press of the left key is one click`() = runTest {
        val input = input()
        input.down(RemoteDesktopModifier.SHIFT)
        assertTrue(input.keyHeld)
        advanceTimeBy(80)
        input.up()
        assertFalse(input.keyHeld)
        assertEquals(emptyList<String>(), sent, "a second press may follow")
        advanceUntilIdle()
        assertEquals(listOf("left click shift"), sent)
    }

    @Test
    fun `two quick presses are one double click`() = runTest {
        val input = input()
        input.down()
        advanceTimeBy(80)
        input.up()
        advanceTimeBy(120)
        input.down()
        advanceTimeBy(80)
        input.up()
        advanceUntilIdle()
        assertEquals(listOf("left doubleClick"), sent)

        // Two that are further apart are two clicks.
        sent.clear()
        repeat(2) {
            input.down()
            input.up()
            advanceTimeBy(RemoteDesktopInput.DOUBLE_PRESS_MS + 1)
        }
        assertEquals(listOf("left click", "left click"), sent)
    }

    @Test
    fun `a press that lasts holds the button until the finger lifts`() = runTest {
        val input = input()
        input.down()
        advanceTimeBy(RemoteDesktopInput.HOLD_MS + 1)
        assertEquals(listOf("left down"), sent)
        input.send(move)
        input.send(move)
        advanceTimeBy(5_000)
        input.up()
        advanceUntilIdle()
        assertEquals(listOf("left down", "move", "move", "left up"), sent)
    }

    @Test
    fun `moving the pointer while the left key is down drags at once`() = runTest {
        val input = input()
        input.down(RemoteDesktopModifier.META)
        advanceTimeBy(20)
        input.send(move)
        advanceTimeBy(20)
        input.up()
        advanceUntilIdle()
        assertEquals(listOf("left down meta", "move", "left up"), sent)
    }

    @Test
    fun `what comes after a quick press stays after its click`() = runTest {
        val input = input()
        input.down()
        input.up()
        input.send(move)
        advanceUntilIdle()
        assertEquals(listOf("left click", "move"), sent)

        // A second press that lasts is a click and then a hold.
        sent.clear()
        input.down()
        input.up()
        input.down()
        advanceTimeBy(RemoteDesktopInput.HOLD_MS + 1)
        input.up()
        advanceUntilIdle()
        assertEquals(listOf("left click", "left down", "left up"), sent)
    }

    @Test
    fun `the right and middle keys press at once`() = runTest {
        val input = input()
        for (button in listOf(RemoteDesktopMouseButton.RIGHT, RemoteDesktopMouseButton.MIDDLE)) {
            input.keyDown(button, emptyList())
            input.keyUp(button)
        }
        assertEquals(listOf("right down", "right up", "middle down", "middle up"), sent)

        // The left key was down first, and the computer hears so.
        sent.clear()
        input.down()
        input.keyDown(RemoteDesktopMouseButton.RIGHT, emptyList())
        assertEquals(listOf("left down", "right down"), sent)
    }

    @Test
    fun `a button held twice comes up with the last of the two`() = runTest {
        val input = input()
        input.press(RemoteDesktopMouseButton.LEFT, Source.PICTURE)
        input.down()
        input.release(RemoteDesktopMouseButton.LEFT, Source.PICTURE)
        assertEquals(listOf("left down"), sent)
        assertTrue(input.keyHeld)
        input.up()
        assertEquals(listOf("left down", "left up"), sent)
        input.release(RemoteDesktopMouseButton.LEFT, Source.PICTURE)
        assertEquals(2, sent.size, "nothing is left to let go of")
    }

    @Test
    fun `a touch the system takes away does not click but lets go`() = runTest {
        val input = input()
        input.down()
        input.keyUp(RemoteDesktopMouseButton.LEFT, lifted = false)
        advanceUntilIdle()
        assertEquals(emptyList<String>(), sent)

        input.down()
        advanceTimeBy(RemoteDesktopInput.HOLD_MS + 1)
        input.keyUp(RemoteDesktopMouseButton.LEFT, lifted = false)
        assertEquals(listOf("left down", "left up"), sent)
    }
}
