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

    private fun TestScope.input(takesClicks: Boolean = false) = RemoteDesktopInput(this, { takesClicks }) { event ->
        sent += when (event) {
            is RemoteDesktopInputEvent.MouseButton ->
                listOfNotNull(event.button.rawValue, event.action.rawValue, event.clicks)
                    .plus(event.modifiers.map { it.rawValue })
                    .joinToString(" ")
            is RemoteDesktopInputEvent.MouseMoveRel -> "move"
            else -> event.toString()
        }
    }

    private val move = RemoteDesktopInputEvent.MouseMoveRel(4.0, 0.0)

    private fun RemoteDesktopInput.down(vararg modifiers: RemoteDesktopModifier, time: Long = 0) =
        keyDown(RemoteDesktopMouseButton.LEFT, modifiers.toList(), time)

    private fun RemoteDesktopInput.up(time: Long = 0) = keyUp(RemoteDesktopMouseButton.LEFT, time)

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
            input.keyDown(button, emptyList(), time = 0)
            input.keyUp(button, liftedAt = 0)
        }
        assertEquals(listOf("right down", "right up", "middle down", "middle up"), sent)

        // The left key was down first, and the computer hears so.
        sent.clear()
        input.down()
        input.keyDown(RemoteDesktopMouseButton.RIGHT, emptyList(), time = 0)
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
        input.keyUp(RemoteDesktopMouseButton.LEFT, liftedAt = null)
        advanceUntilIdle()
        assertEquals(emptyList<String>(), sent)

        input.down()
        advanceTimeBy(RemoteDesktopInput.HOLD_MS + 1)
        input.keyUp(RemoteDesktopMouseButton.LEFT, liftedAt = null)
        assertEquals(listOf("left down", "left up"), sent)
    }

    @Test
    fun `a computer that takes clicks hears of the left key at once`() = runTest {
        val input = input(takesClicks = true)
        input.down(time = 1_000)
        assertEquals(listOf("left down 1"), sent)
        assertTrue(input.keyHeld)
        input.send(move)
        input.up(time = 3_000)
        assertFalse(input.keyHeld)
        assertEquals(listOf("left down 1", "move", "left up 1"), sent)
        advanceUntilIdle()
        assertEquals(3, sent.size, "nothing was kept back")
    }

    @Test
    fun `it hears which press in a row each one is, with the modifiers of the first`() = runTest {
        val input = input(takesClicks = true)
        // The first of them uses up what was armed for a single click.
        input.down(RemoteDesktopModifier.META, time = 1_000)
        input.up(time = 1_080)
        input.down(time = 1_200)
        input.up(time = 1_280)
        input.down(time = 1_280 + RemoteDesktopTaps.COUNT_MS - 1)
        input.up(time = 1_700)
        input.down(time = 1_700 + RemoteDesktopTaps.COUNT_MS)
        input.up(time = 2_100)
        assertEquals(
            listOf(
                "left down 1 meta", "left up 1", "left down 2 meta", "left up 2", "left down 3 meta", "left up 3",
                "left down 1", "left up 1",
            ),
            sent,
        )

        sent.clear()
        repeat(12) {
            input.down(time = 9_000 + it * 100L)
            input.up(time = 9_050 + it * 100L)
        }
        assertEquals("left down 9", sent[16])
        assertEquals("left down 9", sent[22], "the protocol counts no further")
    }

    @Test
    fun `what comes between two presses may keep them apart`() = runTest {
        val input = input(takesClicks = true)
        var time = 1_000L

        /** Which press the second one is, after a first one of [length] and what is done [between] them. */
        fun second(length: Long = 80, between: () -> Unit): String {
            sent.clear()
            time += 10_000
            input.down(time = time)
            input.up(time = time + length)
            between()
            input.down(time = time + length + 100)
            input.up(time = time + length + 200)
            return sent[sent.lastIndex - 1]
        }
        fun move(dx: Double) = input.send(RemoteDesktopInputEvent.MouseMoveRel(dx, 0.0))

        assertEquals("left down 2", second {})
        val trembles: () -> Unit = {
            repeat(10) {
                move(6.0)
                move(-6.0)
            }
        }
        assertEquals("left down 2", second(between = trembles), "a finger on the picture trembles")
        assertEquals("left down 1", second { repeat(3) { move(6.0) } }, "it is somewhere else")
        assertEquals("left down 1", second { input.send(RemoteDesktopInputEvent.MouseMove(0.5, 0.5)) })
        // Once the pointer's absolute position is known, tiny tremble keeps a double click while a real move breaks it.
        input.send(RemoteDesktopInputEvent.MouseMove(0.5, 0.5))
        assertEquals(
            "left down 2",
            second {
                input.send(RemoteDesktopInputEvent.MouseMove(0.504, 0.503))
                input.send(RemoteDesktopInputEvent.MouseMove(0.498, 0.501))
            },
            "tiny absolute tremble keeps a double click",
        )
        assertEquals(
            "left down 1",
            second { input.send(RemoteDesktopInputEvent.MouseMove(0.55, 0.50)) },
            "moving far away breaks a double click",
        )
        val click = {
            input.press(RemoteDesktopMouseButton.LEFT, Source.PICTURE)
            input.release(RemoteDesktopMouseButton.LEFT, Source.PICTURE)
        }
        assertEquals("left down 1", second(between = click))
        assertEquals("left down 1", second(length = 1_000) {}, "the first one was no click")
        val taken = {
            input.down(time = time + 90)
            input.keyUp(RemoteDesktopMouseButton.LEFT, liftedAt = null)
        }
        assertEquals("left down 1", second(between = taken), "the system took one away")
    }

    @Test
    fun `a button that comes up on another connection is not told of clicks it does not take`() = runTest {
        var takesClicks = true
        val input = RemoteDesktopInput(this, { takesClicks }) { event ->
            sent += "${(event as RemoteDesktopInputEvent.MouseButton).action.rawValue} ${event.clicks}"
        }
        input.down()
        takesClicks = false
        input.up()
        assertEquals(listOf("down 1", "up null"), sent)
    }
}
