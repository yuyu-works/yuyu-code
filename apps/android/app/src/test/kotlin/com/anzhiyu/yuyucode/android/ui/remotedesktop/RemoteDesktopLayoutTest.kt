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
    fun shortcutTargetsAvoidPicturesCutoutsAndOtherControls() {
        for (base in everyInput().filter { minOf(it.width, it.height) >= 320f && maxOf(it.width, it.height) >= 568f }) {
            val input = base.copy(showShortcuts = true)
            val layout = remoteDesktopLayout(input)
            if (base.tablet) {
                val direct = remoteDesktopLayout(input.copy(showMouseKeys = false))
                assertFalse(checkNotNull(direct.shortcuts).overlaps(direct.picture))
                assertFalse(direct.toolbar.deflate(0.01f).overlaps(direct.picture))
            }
            val strip = layout.shortcuts
            if (layout.sideways && remoteDesktopLayout(base).picture.left - input.insetLeft < 66f) {
                assertTrue(strip == null) { "$input" }
                continue
            }
            checkNotNull(strip) { "$input" }
            assertEquals(8, layout.targets.size) { "$input" }
            assertTrue(strip.width >= 44f && strip.height >= 44f && strip.left >= input.insetLeft &&
                strip.right <= input.width - input.insetRight && strip.top >= input.insetTop &&
                strip.bottom <= input.height - input.insetBottom) { "$strip on $input" }
            assertFalse(strip.overlaps(layout.picture)) { "$strip covers ${layout.picture} on $input" }
            val targets = layout.targets.values.toList()
            for ((i, target) in targets.withIndex()) {
                assertFalse(strip.overlaps(target.deflate(0.01f))) { "$strip overlaps $target on $input" }
                assertTrue(target.width >= 44f && target.height >= 44f)
                assertFalse(targets.drop(i + 1).any { target.deflate(0.01f).overlaps(it) })
                assertFalse(target.deflate(0.01f).overlaps(layout.picture)) { "$layout" }
            }
            when {
                layout.sideways -> {
                    assertEquals(58f, strip.width, 0.01f)
                    assertTrue(strip.right <= layout.picture.left)
                    assertFalse(layout.showsShortcuts(layout.picture.translate(strip.left - layout.picture.left, 0f)))
                }
                input.tablet -> {
                    assertEquals(layout.toolbar.center.y, strip.center.y, 0.01f)
                    assertTrue(strip.right <= layout.toolbar.left)
                }
                else -> {
                    assertEquals(44f, strip.height)
                    val before = remoteDesktopLayout(base)
                    for (key in listOf(RemoteDesktopControl.LEFT, RemoteDesktopControl.RIGHT)) {
                        assertEquals(before.targets.getValue(key).top - 52f, layout.targets.getValue(key).top, 0.01f)
                    }
                }
            }
        }
    }

    @Test
    fun landscapeMouseKeysUseTheOppositeBarWithoutScalingWhenSpaceAllows() {
        val screen = input(874f, 402f, picture = 1728 to 1117).copy(showShortcuts = true)
        val layout = remoteDesktopLayout(screen)
        assertEquals(screen.picture.width, layout.picture.width, 0.01f)
        assertTrue(checkNotNull(layout.shortcuts).right < layout.picture.left)
        for (key in roundKeys + RemoteDesktopControl.WHEEL) {
            val hit = layout.targets.getValue(key)
            assertTrue(hit.left >= layout.picture.right - 0.01f && hit.right <= layout.toolbar.left)
        }
        val direct = remoteDesktopLayout(screen.copy(showMouseKeys = false))
        assertEquals(screen.picture, direct.picture)
        val small = remoteDesktopLayout(input(568f, 320f, picture = 1 to 1, bottom = 48f).copy(showShortcuts = true))
        assertEquals(8, small.targets.size)
        assertTrue(small.targets.values.none { it.deflate(0.01f).overlaps(small.picture) })
    }

    @Test
    fun landscapeLatencyUsesFreeSpaceAboveToolbarOrShortcutColumn() {
        val tall = input(874f, 402f, picture = 1728 to 1117)
        val short = input(568f, 320f, picture = 1 to 1, bottom = 48f)
        for (base in listOf(tall, short)) for (scale in fontScales) for (mouse in listOf(false, true)) {
            for ((left, right) in listOf(0f to 0f, 52f to 0f, 0f to 52f)) {
                val screen = base.copy(
                    insetLeft = left, insetRight = right, fontScale = scale,
                    showShortcuts = true, showMouseKeys = mouse,
                )
                val hidden = remoteDesktopLayout(screen)
                assertTrue(hidden.latency == null)
                assertEquals(screen.insetTop + 62f, hidden.toolbar.top)
                // A short reading and a wrapped poor-network message.
                for (height in listOf(48f, 88f)) {
                    val layout = remoteDesktopLayout(screen.copy(latencyHeight = height))
                    val badge = checkNotNull(layout.latency) { "$screen" }
                    val keys = checkNotNull(layout.shortcuts)
                    assertEquals(height, badge.height, 0.01f)
                    assertTrue(badge.width >= 48f && badge.left >= left && badge.right <= screen.width - right)
                    assertTrue(badge.top >= screen.insetTop && badge.bottom <= screen.height - screen.insetBottom)
                    assertFalse(badge.overlaps(layout.picture))
                    assertFalse(badge.overlaps(keys))
                    assertFalse(badge.overlaps(layout.toolbar))
                    assertFalse(layout.targets.values.any { badge.overlaps(it) }) { "$badge on $layout" }
                    assertTrue(layout.targets.values.all { it.height >= 48f })
                    assertEquals(hidden.toolbar, layout.toolbar)
                    if (height <= 48f) {
                        assertTrue(badge.left >= layout.toolbar.left && badge.bottom < layout.toolbar.top)
                        assertEquals(hidden.shortcuts, keys)
                    } else {
                        assertEquals(keys.left, badge.left)
                        assertTrue(badge.bottom < keys.top)
                    }
                }
            }
        }
    }

    @Test
    fun changingVideoAndReadingCannotMoveEnabledToolbar() {
        for (window in listOf(input(874f, 402f), input(800f, 820f), input(640f, 640f))) {
            val screen = window.copy(showShortcuts = true)
            val fixed = remoteDesktopLayout(screen).toolbar
            for (picture in listOf(Rect.Zero, Rect(0f, 0f, window.width, window.height), window.picture)) {
                for (height in listOf(0f, 48f, 88f)) {
                    val changed = screen.copy(picture = picture, fontScale = 1.3f, latencyHeight = height)
                    assertEquals(fixed, remoteDesktopLayout(changed).toolbar)
                }
            }
        }
    }

    @Test
    fun latencyAvoidsTheFinalPictureIncludingPanZoomAndKeyboardShift() {
        val compact = remoteDesktopLayout(input(320f, 568f).copy(showShortcuts = true))
        val hit = Rect(8f, 1f, 62f, 49f)
        val picture = compact.picture
        assertTrue(compact.fitsLatency(hit, picture, true))
        val zoomed = TrackpadViewportState(zoom = 2f)
        assertFalse(compact.fitsLatency(hit, zoomed.drawn(picture), true))
        assertTrue(compact.fitsLatency(hit, zoomed.copy(panY = 0.25f).drawn(picture), true))
        val shift = keyboardShift(0f, picture, picture.center.y, 0f, 200f, 28f)
        assertFalse(compact.fitsLatency(hit, picture.translate(0f, -shift), true))
        for (control in compact.targets.values + checkNotNull(compact.shortcuts)) {
            assertFalse(compact.fitsLatency(control, Rect.Zero, true))
        }
    }

    @Test
    fun ordinaryLatencyNeedsEnoughRoomForTheEntireHitTarget() {
        for ((width, height, mouse) in listOf(
            Triple(320f, 568f, true), Triple(360f, 400f, false), Triple(800f, 820f, true),
        )) {
            val layout = remoteDesktopLayout(input(width, height, 1024 to 768).copy(
                showShortcuts = true, showMouseKeys = mouse,
            ))
            assertTrue(layout.latency == null)
            assertFalse(layout.fitsLatency(Rect(8f, 1f, 62f, 49f), layout.picture, mouse))
        }
        val narrow = input(771f, 360f, fontScale = RemoteDesktopMetrics.MAX_FONT_SCALE).copy(showShortcuts = true)
        val layout = remoteDesktopLayout(narrow)
        assertTrue(layout.shortcuts == null)
        assertTrue(layout.fitsLatency(Rect(6f, 1f, 54f, 49f), layout.picture, true))
        assertFalse(layout.fitsLatency(Rect(8f, 1f, 62f, 49f), layout.picture, true))
        assertFalse(layout.fitsLatency(Rect(8f, 8f, 220f, 76f), layout.picture, true))
        val resized = remoteDesktopLayout(input(736f, 360f).copy(showShortcuts = true))
        assertFalse(resized.fitsLatency(Rect(8f, 1f, 62f, 49f), resized.picture, true))
    }

    @Test
    fun shortcutRailNeeds66FreeDpAndUprightWheelStaysPutWhenClear() {
        fun rail(width: Float) = remoteDesktopLayout(input(width, 360f).copy(showShortcuts = true)).shortcuts
        assertTrue(rail(771f) == null)
        assertTrue(rail(772f) != null)
        val portrait = input(402f, 874f, picture = 1728 to 1117, bottom = 34f)
        val before = remoteDesktopLayout(portrait)
        val after = remoteDesktopLayout(portrait.copy(showShortcuts = true))
        assertEquals(722f, checkNotNull(after.shortcuts).top)
        assertEquals(664f, after.targets.getValue(RemoteDesktopControl.LEFT).center.y)
        for (key in listOf(RemoteDesktopControl.MIDDLE, RemoteDesktopControl.WHEEL)) {
            assertEquals(before.targets[key], after.targets[key])
        }
    }

    @Test
    fun scrollableShortcutRowsHintAtMoreWithoutShrinkingTargets() {
        val natural = listOf(53f, 53f, 53f, 82f, 53f, 48f)
        assertEquals(natural, shortcutWidths(402f, natural))
        for (room in listOf(320f, 360f, 380f)) {
            val widths = shortcutWidths(room, natural)
            var x = 8f
            assertTrue(widths.any { width ->
                val fraction = (room - x) / width
                x += width + 6f
                fraction in 0.3f..0.7f
            })
            assertTrue(widths.all { it >= 44f })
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
}
