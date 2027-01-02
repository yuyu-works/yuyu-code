package com.anzhiyu.yuyucode.android.ui.remotedesktop

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseButton
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopInputEvent.MouseMove
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouse
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMouseAction
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopLayoutTest {

    /** Phones, tablets, an unfolded phone and split-screen windows, in dp and upright. */
    private val screens = listOf(
        320f to 568f, 360f to 640f, 360f to 740f, 360f to 800f, 393f to 852f, 412f to 915f, 480f to 960f,
        600f to 960f, 673f to 841f, 800f to 1280f,
        360f to 380f, 280f to 653f, 200f to 320f,
    )
    private val pictures = listOf(1920 to 1080, 1728 to 1117, 1024 to 768, 3440 to 1440, 1080 to 1920, 1 to 1)
    private val fontScales = listOf(0.85f, 1f, 1.15f, RemoteDesktopMetrics.MAX_FONT_SCALE)
    private val roundKeys =
        listOf(RemoteDesktopControl.LEFT, RemoteDesktopControl.RIGHT, RemoteDesktopControl.MIDDLE)

    private fun input(
        width: Float,
        height: Float,
        picture: Pair<Int, Int> = 1920 to 1080,
        side: Float = 0f,
        top: Float = 0f,
        bottom: Float = 14f,
        fontScale: Float = 1f,
    ): RemoteDesktopLayoutInput {
        val fitted = computeLetterboxRect(width, height, picture.first, picture.second)
        return RemoteDesktopLayoutInput(
            width = width,
            height = height,
            picture = fitted.bounds,
            insetLeft = side,
            insetTop = top,
            insetRight = side,
            insetBottom = bottom,
            tablet = minOf(width, height) >= 600f,
            fontScale = fontScale,
        )
    }

    private fun everyInput(): Sequence<RemoteDesktopLayoutInput> = sequence {
        for ((short, long) in screens) for (picture in pictures) for (fontScale in fontScales) {
            for (bottom in listOf(0f, 14f, 24f, 48f)) {
                for (top in listOf(0f, 24f, 52f)) {
                    yield(input(short, long, picture, top = top, bottom = bottom, fontScale = fontScale))
                }
                for (side in listOf(0f, 30f, 52f)) {
                    yield(input(long, short, picture, side = side, bottom = bottom, fontScale = fontScale))
                }
            }
        }
    }

    @Test
    fun `banners center between the cutout and an open side panel`() {
        fun check(input: RemoteDesktopLayoutInput, open: Boolean, left: Float, width: Float) {
            val layout = remoteDesktopLayout(input)
            val bounds = bannerBounds(input, layout, open)
            assertEquals(left, bounds.left)
            assertEquals(width, bounds.width)
            assertTrue(bounds.left >= layout.clear.left + 12f)
            assertTrue(bounds.right <= layout.clear.right - 12f)
            if (open && (layout.sideways || input.tablet)) {
                assertTrue(bounds.right <= layout.panel.left - 12f)
                assertEquals((layout.clear.left + layout.panel.left) / 2, bounds.center.x)
            }
        }

        check(input(640f, 360f, side = 20f), true, 32f, 182f)
        check(input(800f, 1280f), true, 12f, 416f)
        check(input(1280f, 800f), true, 220f, 480f)
        check(input(640f, 360f, side = 20f), false, 96f, 448f)
        check(input(1280f, 800f), false, 412f, 456f)
        for (open in listOf(true, false)) check(input(360f, 640f), open, 12f, 336f)
    }

    @Test
    fun `every button takes a finger of 48 dp and none overlaps another`() {
        val smallest = RemoteDesktopMetrics.MIN_TARGET - 0.01f
        for (input in everyInput()) {
            val targets = remoteDesktopLayout(input).targets
            val screen = Rect(0f, 0f, input.width, input.height).inflate(0.01f)
            for ((control, target) in targets) {
                assertTrue(target.width >= smallest && target.height >= smallest) { "$control is $target on $input" }
                assertTrue(
                    target.left >= screen.left && target.top >= screen.top &&
                        target.right <= screen.right && target.bottom <= screen.bottom,
                ) { "$control at $target is not on $input" }
            }
            val placed = targets.entries.toList()
            for (i in placed.indices) for (j in i + 1 until placed.size) {
                assertFalse(placed[i].value.deflate(0.01f).overlaps(placed[j].value)) {
                    "${placed[i]} overlaps ${placed[j]} on $input"
                }
            }
        }
    }

    @Test
    fun `every phone has room for all eight buttons`() {
        for (input in everyInput().filter { minOf(it.width, it.height) >= 320f && maxOf(it.width, it.height) >= 568f }) {
            assertEquals(RemoteDesktopControl.entries.toSet(), remoteDesktopLayout(input).targets.keys) { "$input" }
        }
    }

    @Test
    fun `the panel and the row of keys are made of parts that take a finger too`() {
        val smallest = RemoteDesktopMetrics.MIN_TARGET
        with(RemoteDesktopMetrics) {
            for (part in listOf(PANEL_TILE, PANEL_ROW, PANEL_BUTTON, KEY_WIDTH, KEY_ROW_HEIGHT)) {
                assertTrue(part >= smallest, "$part")
            }
        }
        for (input in everyInput().filter { minOf(it.width, it.height) >= 280f }) {
            val panel = remoteDesktopLayout(input).panel
            val fourth = (panel.width - RemoteDesktopMetrics.PANEL_PADDING * 2 - RemoteDesktopMetrics.PANEL_GAP * 3) / 4
            assertTrue(fourth >= smallest) { "a row of four in $panel on $input" }
        }
    }

    @Test
    fun `upright the toolbar is a row of four at the bottom and the mouse keys use the black bar above it`() {
        val input = input(393f, 852f, bottom = 24f)
        val layout = remoteDesktopLayout(input)
        assertEquals(Rect(0f, 764f, 393f, 828f), layout.toolbar)
        assertEquals(
            listOf(
                RemoteDesktopControl.ALL_WINDOWS,
                RemoteDesktopControl.DESKTOP,
                RemoteDesktopControl.KEYBOARD,
                RemoteDesktopControl.CONTROLS,
            ),
            layout.targets.keys.take(4).sortedBy { layout.targets.getValue(it).left },
        )
        assertEquals(input.picture, layout.picture)
        assertFalse(layout.toolbarCovers(layout.picture))
        assertEquals(emptySet<RemoteDesktopControl>(), layout.floating(layout.picture))

        val left = layout.targets.getValue(RemoteDesktopControl.LEFT).center
        val right = layout.targets.getValue(RemoteDesktopControl.RIGHT).center
        assertEquals(96f, right.x - left.x, 0.01f)
        assertEquals(393f / 2, (left.x + right.x) / 2, 0.01f)
        assertEquals(layout.toolbar.top - 60f, left.y, 0.01f)

        val wheel = layout.targets.getValue(RemoteDesktopControl.WHEEL)
        val middle = layout.targets.getValue(RemoteDesktopControl.MIDDLE)
        assertEquals(393f - 32f, wheel.center.x, 0.01f)
        assertEquals(393f - 88f, middle.center.x, 0.01f)
        assertEquals(input.picture.bottom + 12f, wheel.top, 0.01f)
        assertEquals(wheel.center.y, middle.center.y, 0.01f)
    }

    @Test
    fun `turned over the toolbar is a strip on the right in the opposite order`() {
        val layout = remoteDesktopLayout(input(852f, 393f, bottom = 24f))
        assertEquals(Rect(776f, 0f, 852f, 393f), layout.toolbar)
        assertEquals(
            listOf(
                RemoteDesktopControl.CONTROLS,
                RemoteDesktopControl.KEYBOARD,
                RemoteDesktopControl.DESKTOP,
                RemoteDesktopControl.ALL_WINDOWS,
            ),
            layout.targets.keys.take(4).sortedBy { layout.targets.getValue(it).top },
        )
        val left = layout.targets.getValue(RemoteDesktopControl.LEFT).center
        val right = layout.targets.getValue(RemoteDesktopControl.RIGHT).center
        assertEquals(Offset(852f / 2 - 48f, 393f - 64f), left)
        assertEquals(Offset(852f / 2 + 48f, 393f - 64f), right)
        val wheel = layout.targets.getValue(RemoteDesktopControl.WHEEL)
        assertEquals(776f, wheel.right, 0.01f)
        assertEquals(393f / 2, wheel.center.y, 0.01f)
        assertEquals(Offset(776f - 88f, 393f / 2), layout.targets.getValue(RemoteDesktopControl.MIDDLE).center)
    }

    @Test
    fun `a narrow black bar narrows the strip, then moves the picture, then puts the strip over it`() {
        // Bars of 90, 70, 50 and 10 dp beside a picture of 640 by 360.
        fun check(width: Float, strip: Float, left: Float, covered: Boolean) {
            val layout = remoteDesktopLayout(input(width, 360f))
            assertEquals(strip, layout.toolbar.width, 0.01f)
            assertEquals(left, layout.picture.left, 0.01f)
            assertEquals(covered, layout.toolbarCovers(layout.picture))
        }
        check(820f, strip = 76f, left = 90f, covered = false)
        check(780f, strip = 70f, left = 70f, covered = false)
        check(740f, strip = 64f, left = 36f, covered = false)
        check(660f, strip = 64f, left = 0f, covered = true)
        // A cutout beside the strip makes it wider, not its buttons narrower.
        val cutout = remoteDesktopLayout(input(820f, 360f, side = 30f))
        assertEquals(94f, cutout.toolbar.width, 0.01f)
        assertEquals(30f, cutout.toolbarInset)
        assertEquals(cutout.toolbar.left, cutout.picture.right, 0.01f)
    }

    @Test
    fun `the picture leaves the middle only for the controls and only as far as it has to`() {
        for (input in everyInput()) {
            val layout = remoteDesktopLayout(input)
            // On a phone the mouse keys may float over it.
            val end = when {
                layout.sideways -> layout.toolbar.left
                input.tablet -> minOf(layout.toolbar.top, layout.targets.getValue(RemoteDesktopControl.LEFT).top)
                else -> layout.toolbar.top
            }
            fun reach(picture: Rect) = if (layout.sideways) picture.right else picture.bottom
            if (reach(input.picture) <= end + 0.01f) {
                assertEquals(input.picture, layout.picture) { "$input" }
                continue
            }
            val room = if (layout.sideways) layout.picture.left else layout.picture.top
            val gap = end - reach(layout.picture)
            assertTrue(room >= 0f && gap <= 0.01f) { "${layout.picture} on $input" }
            val used = room <= 0.01f || input.tablet && room <= layout.clear.top + 0.01f
            assertTrue(gap >= -0.01f || used) { "${layout.picture} is covered with room to spare on $input" }
        }
    }

    @Test
    fun `a tablet makes the picture smaller rather than leave it under the toolbar`() {
        val sameShape = remoteDesktopLayout(input(1200f, 800f, picture = 1800 to 1200))
        assertEquals(Rect(58.5f, 0f, 1141.5f, 722f), sameShape.picture)
        for (input in everyInput().filter { it.tablet }) {
            val layout = remoteDesktopLayout(input)
            val picture = layout.picture
            assertFalse(layout.toolbarCovers(picture)) { "$picture is under the toolbar on $input" }
            val scale = picture.width / input.picture.width
            assertEquals(input.picture.height * scale, picture.height, 0.01f) { "$picture is bent on $input" }
            if (scale > 0.9999f) continue
            // No smaller than it has to be.
            assertTrue(
                picture.width > layout.clear.width - 0.01f || picture.height > layout.clear.height - 0.01f,
            ) { "$picture has room to spare in ${layout.clear} on $input" }
        }
    }

    @Test
    fun `zoomed, every corner comes out from under the toolbar and the camera, and the pointer stays out`() {
        val corners = listOf(0f to 0f, 1f to 0f, 0f to 1f, 1f to 1f, 0.5f to 0.97f, 0.97f to 0.5f)
        for (input in everyInput()) {
            val layout = remoteDesktopLayout(input)
            val whole = TrackpadViewportState(area = layout.viewportArea)
            for ((x, y) in corners) {
                val drawn = whole.withRemoteCursor(x, y).drawn(layout.picture)
                assertEquals(layout.picture.left, drawn.left, 0.01f) { "the whole picture moves on $input" }
                assertEquals(layout.picture.bottom, drawn.bottom, 0.01f) { "the whole picture moves on $input" }
                for (zoom in listOf(1.1f, 2f, 4f)) {
                    val zoomed = whole.applyPinchZoom(zoom).withRemoteCursor(x, y).drawn(layout.picture)
                    val pointer = Offset(zoomed.left + x * zoomed.width, zoomed.top + y * zoomed.height)
                    assertTrue(
                        pointer.x >= layout.clear.left - 0.1f && pointer.x <= layout.clear.right + 0.1f &&
                            pointer.y >= layout.clear.top - 0.1f && pointer.y <= layout.clear.bottom + 0.1f,
                    ) { "$x, $y is at $pointer, outside ${layout.clear}, at $zoom on $input" }
                }
            }
        }
    }

    @Test
    fun `mouse keys float where the picture leaves no room for them`() {
        val all = setOf(
            RemoteDesktopControl.LEFT,
            RemoteDesktopControl.RIGHT,
            RemoteDesktopControl.MIDDLE,
            RemoteDesktopControl.WHEEL,
        )
        val tall = remoteDesktopLayout(input(360f, 800f, picture = 1080 to 1920))
        assertEquals(all, tall.floating(tall.picture))
        // Zoomed, a wide one reaches them too, and the toolbar.
        val wide = remoteDesktopLayout(input(360f, 800f))
        val zoomed = TrackpadViewportState(area = wide.viewportArea).applyPinchZoom(4f).drawn(wide.picture)
        assertEquals(all, wide.floating(zoomed))
        assertTrue(wide.toolbarCovers(zoomed))
        // Half on the black bar beside the picture is not on the picture.
        val turned = remoteDesktopLayout(input(914f, 411f))
        assertEquals(all - RemoteDesktopControl.WHEEL, turned.floating(turned.picture))
    }

    @Test
    fun tabletMousePansToTheToolbarOnlyDirectlyAboveIt() {
        val window = RemoteDesktopLayoutInput(
            1000f, 700f, Rect(0f, 0f, 1000f, 700f), insetBottom = 16f, tablet = true,
        )
        val layout = remoteDesktopLayout(window)
        val area = layout.mouseArea(window, toolbarVisible = true, covered = 0f, video = window.picture)
        val bar = layout.toolbar
        val safe = window.height - window.insetBottom
        for (x in listOf(bar.center.x, bar.left - 10f, bar.right + 10f)) {
            val middle = x == bar.center.x
            val mouse = RemoteDesktopMouse {}
            var view = TrackpadViewportState(zoom = 2f)
            fun aim(y: Float) {
                view = mouse.handle(RemoteDesktopMouse.Kind.MOVE, 0, x, y, 0, view, area, true, true)
                view = mouse.step(view, area, 0.016f)
            }
            assertEquals(!middle, area.contains(x, bar.top + 3f, view))
            assertFalse(area.contains(x, safe + 1f, view))
            aim(bar.top - 4f)
            assertEquals(middle, view.panY > 0.5f)
            if (!middle) {
                aim(safe - 4f)
                assertTrue(view.panY > 0.5f)
            }
        }
    }

    @Test
    fun draggingFromAboveTheTabletToolbarToEitherEdgeStaysOnTheSameRow() {
        val window = RemoteDesktopLayoutInput(
            1000f, 700f, Rect(0f, 0f, 1000f, 700f), insetBottom = 16f, tablet = true,
        )
        val layout = remoteDesktopLayout(window)
        val area = layout.mouseArea(window, toolbarVisible = true, covered = 0f, video = window.picture)
        val bar = layout.toolbar
        val sent = mutableListOf<RemoteDesktopInputEvent>()
        val mouse = RemoteDesktopMouse { sent += it }
        var view = TrackpadViewportState(zoom = 2f)
        fun point(kind: RemoteDesktopMouse.Kind, keys: Int, x: Float, y: Float = bar.top - 4f) {
            view = mouse.handle(kind, keys, x, y, 0, view, area, true, true)
        }
        point(RemoteDesktopMouse.Kind.BUTTON, 1, bar.center.x, bar.center.y)
        point(RemoteDesktopMouse.Kind.BUTTON, 0, bar.center.x, bar.center.y)
        assertTrue(sent.isEmpty())
        point(RemoteDesktopMouse.Kind.MOVE, 0, bar.center.x)
        repeat(120) { view = mouse.step(view, area, 0.016f) }
        assertEquals(bar.top, view.desktopToViewportNormalized(0.5f, 1f).second * window.height, 0.001f)
        val panY = view.panY
        val row = view.cursorY.toDouble()
        point(RemoteDesktopMouse.Kind.BUTTON, 1, bar.center.x)
        for (edge in listOf(4f, window.width - 4f)) {
            point(RemoteDesktopMouse.Kind.MOVE, 1, edge)
            assertEquals(row, (sent.last() as MouseMove).y)
            repeat(24) {
                val before = view.panX
                val count = sent.size
                view = mouse.step(view, area, 0.016f)
                assertTrue(if (edge < bar.left) view.panX < before else view.panX > before)
                assertEquals(panY, view.panY)
                assertEquals(count + 1, sent.size)
                assertEquals(row, (sent.last() as MouseMove).y)
            }
        }
        point(RemoteDesktopMouse.Kind.BUTTON, 0, window.width - 4f)
        assertEquals(row, view.cursorY.toDouble())
        assertEquals(listOf(RemoteDesktopMouseAction.DOWN, RemoteDesktopMouseAction.UP),
            sent.filterIsInstance<MouseButton>().map { it.action })
        assertEquals(row, sent.filterIsInstance<MouseMove>().last().y)
    }

    @Test
    fun `on a tablet on its side the mouse keys are beside the toolbar and off the picture`() {
        fun check(width: Float, height: Float, toolbar: Float) {
            val layout = remoteDesktopLayout(input(width, height, picture = 1728 to 1117, bottom = 24f))
            val top = height - 24f - 64f
            assertEquals(Rect((width - toolbar) / 2f, top, (width + toolbar) / 2f, top + 64f), layout.toolbar)
            for ((index, key) in roundKeys.map(layout.targets::getValue).withIndex()) {
                assertEquals(width - 88f - 72f * (2 - index), key.center.x, 0.01f)
                assertEquals(layout.toolbar.center.y, key.center.y, 0.01f)
                assertFalse(key.deflate(0.01f).overlaps(layout.picture)) { "$key is on ${layout.picture}" }
            }
            val wheel = layout.targets.getValue(RemoteDesktopControl.WHEEL)
            assertEquals(width - 32f, wheel.center.x, 0.01f)
            assertEquals(layout.toolbar.bottom, wheel.bottom, 0.01f)
            // Zoomed, the picture is under them, but so is the toolbar's backing, except for the wheel.
            val zoomed = TrackpadViewportState(area = layout.viewportArea).applyPinchZoom(4f).drawn(layout.picture)
            assertTrue(layout.toolbarCovers(zoomed))
            assertEquals(setOf(RemoteDesktopControl.WHEEL), layout.floating(zoomed))
        }
        check(1280f, 800f, toolbar = 480f)
        check(1024f, 768f, toolbar = 480f)
        // A small one has a shorter toolbar instead of no room.
        check(960f, 600f, toolbar = 432f)
        // Upright there is room above the toolbar.
        val upright = remoteDesktopLayout(input(800f, 1280f))
        assertEquals(upright.toolbar.top - 60f, upright.targets.getValue(RemoteDesktopControl.LEFT).center.y, 0.01f)
    }

    @Test
    fun `an unfolded phone moves the picture up from the mouse keys`() {
        for ((width, height) in listOf(841f to 701f, 829f to 690f)) {
            val input = input(width, height, bottom = 24f)
            val layout = remoteDesktopLayout(input)
            assertEquals(input.picture.width, layout.picture.width, 0.01f)
            val row = layout.toolbar.top - 60f
            for (control in roundKeys) {
                val key = layout.targets.getValue(control)
                assertEquals(row, key.center.y, 0.01f) { "$control on $width x $height" }
                assertFalse(key.deflate(0.01f).overlaps(layout.picture)) { "$control is on ${layout.picture}" }
            }
        }
    }

    @Test
    fun `a window too small for the mouse keys keeps the toolbar`() {
        assertEquals(4, remoteDesktopLayout(input(200f, 320f)).targets.size)
    }

    @Test
    fun `the panel stops at the toolbar`() {
        val upright = remoteDesktopLayout(input(360f, 800f))
        assertEquals(Rect(0f, upright.toolbar.top - 360f, 360f, upright.toolbar.top), upright.panel)
        val turned = remoteDesktopLayout(input(800f, 360f))
        assertEquals(Rect(turned.toolbar.left - 330f, 0f, turned.toolbar.left, 360f), turned.panel)
        val tablet = remoteDesktopLayout(input(800f, 1280f))
        assertEquals(Rect(440f, 0f, 800f, tablet.toolbar.top), tablet.panel)
        assertEquals(480f, tablet.toolbar.width, 0.01f)
        val turnedTablet = remoteDesktopLayout(input(1280f, 800f))
        assertEquals(Rect(920f, 0f, 1280f, turnedTablet.toolbar.top), turnedTablet.panel)
    }

    @Test
    fun `tiles and keys that do not all fit leave part of the last one showing`() {
        fun shown(room: Int, width: Float, gap: Float, padding: Float): Float = (room - padding) % (width + gap) / width

        assertEquals(80f, panelTileWidth(panelWidth = 393f, count = 4, fontScale = 1f), 0.01f)
        for (panel in 280..480) for (scale in fontScales) {
            val width = panelTileWidth(panel.toFloat(), count = 6, fontScale = scale)
            assertTrue(width >= 76f) { "$width in $panel at $scale" }
            val last = shown(panel, width, RemoteDesktopMetrics.PANEL_TILE_GAP, RemoteDesktopMetrics.PANEL_PADDING)
            assertTrue(last in 0.3f..0.7f) { "$last of the last tile in $panel at $scale" }
        }

        assertEquals(48f, keyWidth(room = 740f, count = 12), 0.01f)
        for (row in 200..650) {
            val width = keyWidth(row.toFloat(), count = 12)
            assertTrue(width >= RemoteDesktopMetrics.MIN_TARGET) { "$width in $row" }
            val last = shown(row, width, RemoteDesktopMetrics.KEY_GAP, RemoteDesktopMetrics.KEY_ROW_PADDING)
            assertTrue(last in 0.3f..0.7f) { "$last of the last key in $row" }
        }
    }

    @Test
    fun `the keyboard pushes the picture up as far as the pointer needs`() {
        fun shift(previous: Float, picture: Rect, pointerY: Float) =
            keyboardShift(previous, picture, pointerY, visibleTop = 40f, visibleBottom = 440f, margin = 28f)

        val small = Rect(0f, 300f, 360f, 502f)
        assertEquals(62f, shift(0f, small, pointerY = 310f), 0.01f, "it fits, so it sits on the keyboard")
        assertEquals(0f, shift(0f, Rect(0f, 100f, 360f, 300f), pointerY = 200f), 0.01f, "nothing covers it")

        val tall = Rect(0f, 80f, 360f, 720f)
        val low = shift(0f, tall, pointerY = 700f)
        assertTrue(700f - low <= 440f, "the pointer is above the keyboard")
        assertEquals(low, shift(low, tall, pointerY = 690f), 0.01f, "a small motion leaves the picture alone")
        assertEquals(40f, shift(low, tall, pointerY = 80f), 0.01f, "it stops where its top edge shows")
    }

    @Test
    fun `empty hand shortcuts match mainline geometry across phones tablets and cutouts`() {
        val toolbarControls = listOf(
            RemoteDesktopControl.ALL_WINDOWS,
            RemoteDesktopControl.DESKTOP,
            RemoteDesktopControl.KEYBOARD,
            RemoteDesktopControl.CONTROLS,
        )
        // Phone upright (393x852), phone landscape (852x393, cutout), tablet upright (800x1280),
        // tablet landscape (1280x800), unfolded (841x701), large font (1.3x).
        val samples = listOf(
            input(393f, 852f, 1920 to 1080, top = 24f, bottom = 24f),
            input(852f, 393f, 1920 to 1080, side = 30f, bottom = 14f),
            input(800f, 1280f, 1920 to 1080, top = 24f, bottom = 14f),
            input(1280f, 800f, 1920 to 1080, top = 24f, bottom = 14f),
            input(841f, 701f, 1920 to 1080, bottom = 24f),
            input(360f, 800f, 1728 to 1117, bottom = 14f, fontScale = RemoteDesktopMetrics.MAX_FONT_SCALE),
        )
        for (sample in samples) {
            val layout = remoteDesktopLayout(sample.copy(hasHandShortcuts = false))
            assertEquals(null, layout.shortcuts)
            assertEquals(null, layout.shortcutsBacking)
            assertEquals(remoteDesktopLayout(sample), layout)
            assertTrue(toolbarControls.all { it in layout.targets })
            // Changing latencyHeight or showMouseKeys has zero effect when hasHandShortcuts is false.
            val varied = remoteDesktopLayout(
                sample.copy(hasHandShortcuts = false, showMouseKeys = false, latencyHeight = 88f),
            )
            assertEquals(layout, varied)
            assertEquals(
                layout.mouseArea(sample, toolbarVisible = true, covered = 0f, video = layout.picture),
                varied.mouseArea(sample, toolbarVisible = true, covered = 0f, video = varied.picture),
            )
        }
    }

    @Test
    fun `four toolbar buttons never move when hand shortcuts appear or disappear`() {
        val toolbarControls = listOf(
            RemoteDesktopControl.ALL_WINDOWS,
            RemoteDesktopControl.DESKTOP,
            RemoteDesktopControl.KEYBOARD,
            RemoteDesktopControl.CONTROLS,
        )
        for (base in everyInput()) {
            val empty = remoteDesktopLayout(base)
            for (latency in listOf(0f, 48f, 88f)) {
                for (mouse in listOf(true, false)) {
                    val withHand = remoteDesktopLayout(
                        base.copy(hasHandShortcuts = true, showMouseKeys = mouse, latencyHeight = latency),
                    )
                    assertEquals(empty.toolbar, withHand.toolbar) { "toolbar moved on $base" }
                    assertEquals(empty.strip, withHand.strip) { "strip moved on $base" }
                    assertEquals(empty.clear, withHand.clear) { "clear moved on $base" }
                    assertEquals(empty.panel, withHand.panel) { "panel moved on $base" }
                    for (control in toolbarControls) {
                        assertEquals(empty.targets[control], withHand.targets[control]) {
                            "$control moved on $base"
                        }
                    }
                }
            }
        }
    }

    @Test
    fun `upright phone and portrait tablet place 44dp strip above toolbar and shift mouse keys up`() {
        for (base in listOf(
            input(320f, 568f, 1920 to 1080, bottom = 14f),
            input(360f, 800f, 1920 to 1080, bottom = 14f),
            input(393f, 852f, 1728 to 1117, bottom = 34f),
            input(800f, 1280f, 1920 to 1080, bottom = 14f),
        )) {
            val before = remoteDesktopLayout(base)
            val after = remoteDesktopLayout(base.copy(hasHandShortcuts = true))
            val strip = checkNotNull(after.shortcuts) { "Expected strip on $base" }
            val backing = checkNotNull(after.shortcutsBacking)
            assertFalse(after.sideways)
            assertEquals(RemoteDesktopMetrics.SHORTCUT_HEIGHT, strip.height, 0.01f)
            assertEquals(after.toolbar.top - RemoteDesktopMetrics.SHORTCUT_GAP, strip.bottom, 0.01f)
            assertEquals(base.insetLeft, strip.left, 0.01f)
            assertEquals(base.width - base.insetRight, strip.right, 0.01f)
            assertTrue(backing.top <= strip.top && backing.bottom == after.toolbar.top)

            // Left and right mouse keys lift by 52dp; middle and wheel remain clear above the strip.
            val beforeLeft = before.targets.getValue(RemoteDesktopControl.LEFT)
            val afterLeft = after.targets.getValue(RemoteDesktopControl.LEFT)
            assertEquals(beforeLeft.center.y - RemoteDesktopMetrics.SHORTCUT_SHIFT, afterLeft.center.y, 0.01f)
            for ((control, rect) in after.targets) {
                assertFalse(rect.deflate(0.01f).overlaps(strip)) { "$control overlaps $strip on $base" }
            }

            // Zooming the picture down under the strip activates the backing flag.
            assertFalse(after.shortcutsCover(Rect(0f, 0f, base.width, strip.top - 10f)))
            val zoomed = TrackpadViewportState(area = after.viewportArea).applyPinchZoom(3f).drawn(after.picture)
            assertTrue(after.shortcutsCover(zoomed)) { "Zoomed $zoomed should cover $strip" }
        }
    }

    @Test
    fun `landscape phone puts 64dp strip in left black bar or backed edge below latency`() {
        // Wide left black bar (4:3 picture on 874x402 phone): fits cleanly inside black bar.
        val wide = input(874f, 402f, 1024 to 768, bottom = 14f)
        val wideLayout = remoteDesktopLayout(wide.copy(hasHandShortcuts = true, latencyHeight = 48f))
        val wideStrip = checkNotNull(wideLayout.shortcuts)
        assertTrue(wideLayout.sideways)
        assertEquals(RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH, wideStrip.width, 0.01f)
        assertTrue(wideStrip.right <= wideLayout.picture.left - 3.9f)
        assertFalse(wideLayout.shortcutsCover(wideLayout.picture))
        assertEquals(wide.insetTop + 8f + 48f + 6f, wideStrip.top, 0.01f)
        for ((control, rect) in wideLayout.targets) {
            assertFalse(rect.deflate(0.01f).overlaps(wideStrip)) { "$control overlaps $wideStrip" }
        }

        // Narrow left bar (16:9 picture with 30dp side cutouts on 800x360): pins to insetLeft and backs over video.
        val tight = input(800f, 360f, 1920 to 1080, side = 30f, bottom = 14f)
        val tightLayout = remoteDesktopLayout(tight.copy(hasHandShortcuts = true, latencyHeight = 0f))
        val tightStrip = checkNotNull(tightLayout.shortcuts)
        val tightBacking = checkNotNull(tightLayout.shortcutsBacking)
        assertEquals(30f, tightStrip.left, 0.01f)
        assertEquals(RemoteDesktopMetrics.SIDE_SHORTCUT_WIDTH, tightStrip.width, 0.01f)
        assertTrue(tightLayout.shortcutsCover(tightLayout.picture))
        assertEquals(0f, tightBacking.left, 0.01f)
        assertEquals(tightStrip.right + 4f, tightBacking.right, 0.01f)
        for ((control, rect) in tightLayout.targets) {
            assertFalse(rect.deflate(0.01f).overlaps(tightStrip)) { "$control overlaps $tightStrip" }
        }
    }

    @Test
    fun `landscape tablet strip avoids the wheel when mouse keys are shown`() {
        for ((w, h) in listOf(1280f to 800f, 1024f to 768f, 960f to 600f)) {
            val base = input(w, h, 1920 to 1080, bottom = 14f)
            val withMouse = remoteDesktopLayout(base.copy(hasHandShortcuts = true, showMouseKeys = true))
            val strip = checkNotNull(withMouse.shortcuts)
            val wheel = withMouse.targets.getValue(RemoteDesktopControl.WHEEL)
            assertEquals(RemoteDesktopMetrics.SHORTCUT_HEIGHT, strip.height, 0.01f)
            assertEquals(withMouse.toolbar.top - RemoteDesktopMetrics.SHORTCUT_GAP, strip.bottom, 0.01f)
            assertTrue(strip.right <= wheel.left - 7.9f) { "strip $strip too close to wheel $wheel" }
            assertEquals(8, withMouse.targets.size)
            for ((control, rect) in withMouse.targets) {
                assertFalse(rect.deflate(0.01f).overlaps(strip)) { "$control overlaps $strip" }
            }

            val noMouse = remoteDesktopLayout(base.copy(hasHandShortcuts = true, showMouseKeys = false))
            assertEquals(w - base.insetRight, checkNotNull(noMouse.shortcuts).right, 0.01f)
        }
    }

    @Test
    fun `shortcutWidths keeps short rows unchanged and peeks the last item on long rows`() {
        assertEquals(listOf(72f), shortcutWidths(room = 360f, natural = listOf(72f)))
        assertEquals(listOf(72f, 84f, 68f), shortcutWidths(room = 360f, natural = listOf(72f, 84f, 68f)))
        val twelve = List(12) { 78f }
        val sized = shortcutWidths(room = 360f, natural = twelve)
        assertEquals(12, sized.size)
        assertTrue(sized.first() >= 78f)
        var x = RemoteDesktopMetrics.KEY_ROW_PADDING
        var peek = 0f
        for (w in sized) {
            if (x < 360f && x + w > 360f) {
                peek = (360f - x) / w
                break
            }
            x += w + RemoteDesktopMetrics.KEY_GAP
        }
        assertTrue(peek in 0.3f..0.7f) { "Expected peek in 0.3..0.7, got $peek (widths=$sized)" }
    }
}
