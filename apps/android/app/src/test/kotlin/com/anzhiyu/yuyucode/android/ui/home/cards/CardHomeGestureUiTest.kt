package com.anzhiyu.yuyucode.android.ui.home.cards

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.Interaction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.view.descendants
import com.anzhiyu.yuyucode.android.theme.LocalYuyuColors
import com.anzhiyu.yuyucode.android.theme.LightYuyuColors
import com.anzhiyu.yuyucode.android.ui.common.YuyuPressIndication
import com.anzhiyu.yuyucode.android.ui.home.HorizontalInsetRoundedShape
import com.anzhiyu.yuyucode.android.ui.home.VerticalDragReorderState
import com.anzhiyu.yuyucode.android.ui.home.homeDragVisual
import com.anzhiyu.yuyucode.android.ui.home.inPlaceHoldDragProject
import com.anzhiyu.yuyucode.android.ui.home.rememberVerticalDragReorderState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Duration

/**
 * Real Compose UI gesture tests running on Android Compose 1.8.1 via Robolectric + real
 * MotionEvents (`ACTION_DOWN`, `ACTION_MOVE`, `ACTION_CANCEL`, `ACTION_UP`) over real `LazyColumn`
 * lists, verifying every review item from the second round.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CardHomeGestureUiTest {

    @Test
    fun tapDuringFlingStopsScrollWithoutOpeningAndTapAfterSettlingOpens() {
        var openCount = 0
        val itemsList = (1..24).map { "s$it" }
        var listStateRef: LazyListState? = null

        withRealCompose(widthPx = 360, heightPx = 640) {
            setContent {
                val listState = remember { LazyListState() }
                listStateRef = listState
                val reorder = rememberVerticalDragReorderState(listState)
                val opened = remember { mutableStateOf<String?>(null) }
                LazyColumn(
                    state = listState,
                    userScrollEnabled = reorder.draggingItemKey == null && reorder.holdingItemKey == null,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(itemsList, key = { it }) { id ->
                        val gesture = Modifier.inPlaceHoldDragProject(
                            itemKey = id,
                            groupKey = "rows:p1",
                            groupItemKeys = itemsList,
                            dragEnabled = true,
                            reorderState = reorder,
                            onTap = { openCount++ },
                            onLongPressMenu = {},
                            onCommit = { _, _, _, _ -> },
                            applyLiftVisuals = false,
                        )
                        HomeCardSwipe(
                            key = id,
                            opened = opened,
                            leading = emptyList(),
                            delete = null,
                            archive = null,
                            modifier = Modifier.padding(bottom = 8.dp)
                                .homeDragVisual(id, reorder, cornerRadius = 18.dp, horizontalInset = 12.dp),
                            horizontalInset = 12.dp,
                            dragBlocked = { reorder.draggingItemKey != null || reorder.holdingItemKey != null },
                            provideActionsToChild = true,
                        ) {
                            HomeSessionCard(
                                title = "Session $id",
                                subtitle = "Ready",
                                agentId = "claude",
                                onClick = { openCount++ },
                                gesture = gesture,
                            )
                        }
                    }
                }
            }

            // Session cards expose Role.Button semantics for TalkBack.
            val firstCardNode = findNodeWithText("Session s1")
            assertNotNull(firstCardNode)
            assertEquals(Role.Button, firstCardNode!!.config.getOrNull(SemanticsProperties.Role))

            // Fling the list rapidly upward so LazyColumn enters an active fling.
            val listState = checkNotNull(listStateRef)
            touch(MotionEvent.ACTION_DOWN, Offset(180f, 520f), delay = 8)
            touch(MotionEvent.ACTION_MOVE, Offset(180f, 410f), delay = 8)
            touch(MotionEvent.ACTION_MOVE, Offset(180f, 280f), delay = 8)
            touch(MotionEvent.ACTION_MOVE, Offset(180f, 140f), delay = 8)
            touch(MotionEvent.ACTION_UP, Offset(180f, 80f), delay = 16)
            assertTrue("Expected LazyColumn to be actively flinging", listState.isScrollInProgress)

            // Tap to stop the fling: down is consumed by LazyColumn, so it must NOT open a session.
            touch(MotionEvent.ACTION_DOWN, Offset(180f, 240f), delay = 16)
            touch(MotionEvent.ACTION_UP, Offset(180f, 240f), delay = 32)
            assertEquals(0, openCount)

            // Wait until scrolling has fully settled, then tap cleanly: must open once.
            repeat(60) {
                if (!listState.isScrollInProgress) return@repeat
                advance(16)
            }
            assertTrue("Expected LazyColumn to have settled", !listState.isScrollInProgress)
            touch(MotionEvent.ACTION_DOWN, Offset(180f, 240f), delay = 16)
            touch(MotionEvent.ACTION_UP, Offset(180f, 240f), delay = 32)
            assertEquals(1, openCount)
        }
    }

    @Test
    fun draggingBotChatInRealListKeepsMainChatFirst() {
        val allChats = listOf("main", "cA", "cB", "cC", "cD")
        var committedFinal: List<String>? = null
        var reorderRef: VerticalDragReorderState? = null

        withRealCompose(widthPx = 360, heightPx = 640) {
            setContent {
                val listState = remember { LazyListState() }
                val reorder = rememberVerticalDragReorderState(listState)
                reorderRef = reorder
                val groupKey = "rows:bot1"
                val rows = resolveDisplayHomeRows(
                    baseRows = allChats,
                    existingKeys = allChats.toSet(),
                    mainChatKey = "main",
                    rowGroupKey = groupKey,
                    reorder = reorder,
                )
                val draggable = rows.filter { it != "main" }
                LazyColumn(
                    state = listState,
                    userScrollEnabled = reorder.draggingItemKey == null && reorder.holdingItemKey == null,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(rows, key = { it }) { id ->
                        val canDrag = id != "main"
                        val gesture = Modifier.inPlaceHoldDragProject(
                            itemKey = id,
                            groupKey = groupKey,
                            groupItemKeys = draggable,
                            dragEnabled = canDrag,
                            reorderState = reorder,
                            onTap = {},
                            onLongPressMenu = {},
                            onCommit = { _, _, _, final -> committedFinal = final },
                            applyLiftVisuals = false,
                        )
                        Box(
                            Modifier.fillMaxWidth().padding(bottom = 8.dp)
                                .homeDragVisual(id, reorder, cornerRadius = 18.dp, horizontalInset = 12.dp)
                                .padding(horizontal = 12.dp),
                        ) {
                            HomeSessionCard(
                                title = "Chat $id",
                                subtitle = "Ready",
                                agentId = "claude",
                                onClick = {},
                                gesture = gesture,
                            )
                        }
                    }
                }
            }

            val bBounds = checkNotNull(findNodeWithText("Chat cB")).boundsInRoot
            val aBounds = checkNotNull(findNodeWithText("Chat cA")).boundsInRoot
            val mainBefore = checkNotNull(findNodeWithText("Chat main")).boundsInRoot
            assertTrue(mainBefore.top < aBounds.top && aBounds.top < bBounds.top)

            // Hold cB past 400ms long-press timeout, then drag upward over cA.
            val startX = bBounds.center.x
            val startY = bBounds.center.y
            touch(MotionEvent.ACTION_DOWN, Offset(startX, startY), delay = 450)
            assertEquals("cB", reorderRef?.holdingItemKey)

            val steps = 8
            val targetY = aBounds.top + 8f
            for (i in 1..steps) {
                val y = startY + (targetY - startY) * (i.toFloat() / steps)
                touch(MotionEvent.ACTION_MOVE, Offset(startX, y), delay = 20)
            }
            assertEquals("cB", reorderRef?.draggingItemKey)
            assertEquals(listOf("cB", "cA", "cC", "cD"), reorderRef?.workingOrder)

            // WHILE DRAGGING: main chat MUST stay at the top (never dropped to the bottom of the Bot section).
            val mainDuring = checkNotNull(findNodeWithText("Chat main")).boundsInRoot
            val aDuring = checkNotNull(findNodeWithText("Chat cA")).boundsInRoot
            val cDuring = checkNotNull(findNodeWithText("Chat cC")).boundsInRoot
            assertEquals(mainBefore.top, mainDuring.top, 1f)
            assertTrue("Main chat must stay above cA during drag", mainDuring.top < aDuring.top)
            assertTrue("Main chat must stay above cC during drag", mainDuring.top < cDuring.top)

            touch(MotionEvent.ACTION_UP, Offset(startX, targetY), delay = 32)
            assertEquals(listOf("cB", "cA", "cC", "cD"), committedFinal)
        }
    }

    @Test
    fun systemCancelMidDragRevertsWithoutCommitWhileNormalUpCommits() {
        var rowsState by mutableStateOf(listOf("s1", "s2", "s3", "s4"))
        var commitCount = 0
        var lastFinal: List<String>? = null
        var reorderRef: VerticalDragReorderState? = null

        withRealCompose(widthPx = 360, heightPx = 640) {
            setContent {
                val listState = remember { LazyListState() }
                val reorder = rememberVerticalDragReorderState(listState)
                reorderRef = reorder
                val groupKey = "rows:proj"
                val shown = resolveDisplayHomeRows(
                    baseRows = rowsState,
                    existingKeys = rowsState.toSet(),
                    mainChatKey = null,
                    rowGroupKey = groupKey,
                    reorder = reorder,
                )
                LazyColumn(
                    state = listState,
                    userScrollEnabled = reorder.draggingItemKey == null && reorder.holdingItemKey == null,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(shown, key = { it }) { id ->
                        val gesture = Modifier.inPlaceHoldDragProject(
                            itemKey = id,
                            groupKey = groupKey,
                            groupItemKeys = shown,
                            dragEnabled = true,
                            reorderState = reorder,
                            onTap = {},
                            onLongPressMenu = {},
                            onCommit = { _, _, _, final ->
                                commitCount++
                                lastFinal = final
                                rowsState = final
                            },
                            applyLiftVisuals = false,
                        )
                        Box(
                            Modifier.fillMaxWidth().padding(bottom = 8.dp)
                                .homeDragVisual(id, reorder, cornerRadius = 18.dp, horizontalInset = 12.dp)
                                .padding(horizontal = 12.dp),
                        ) {
                            HomeSessionCard(
                                title = "Row $id",
                                subtitle = "Ready",
                                agentId = "claude",
                                onClick = {},
                                gesture = gesture,
                            )
                        }
                    }
                    item("tail:proj") {
                        Box(Modifier.fillMaxWidth().height(48.dp)) { Text("Show 3 more") }
                    }
                }
            }

            // 1. Drag s2 past s3, then deliver real system ACTION_CANCEL -> must NOT commit!
            val s2Bounds = checkNotNull(findNodeWithText("Row s2")).boundsInRoot
            val s3Bounds = checkNotNull(findNodeWithText("Row s3")).boundsInRoot
            val x = s2Bounds.center.x
            touch(MotionEvent.ACTION_DOWN, Offset(x, s2Bounds.center.y), delay = 450)
            for (i in 1..6) {
                val y = s2Bounds.center.y + (s3Bounds.bottom - s2Bounds.center.y) * (i / 6f)
                touch(MotionEvent.ACTION_MOVE, Offset(x, y), delay = 20)
            }
            assertEquals("s2", reorderRef?.draggingItemKey)
            assertEquals(listOf("s1", "s3", "s2", "s4"), reorderRef?.workingOrder)

            touch(MotionEvent.ACTION_CANCEL, Offset(x, s3Bounds.bottom), delay = 32)
            assertNull(reorderRef?.draggingItemKey)
            assertEquals(0, commitCount)
            assertEquals(listOf("s1", "s2", "s3", "s4"), rowsState)

            // 2. Drag s2 past s3 and release normally (ACTION_UP) over the tail row -> MUST commit!
            val tailBounds = checkNotNull(findNodeWithText("Show 3 more")).boundsInRoot
            val s2Again = checkNotNull(findNodeWithText("Row s2")).boundsInRoot
            touch(MotionEvent.ACTION_DOWN, Offset(x, s2Again.center.y), delay = 450)
            for (i in 1..12) {
                val y = s2Again.center.y + (tailBounds.center.y - s2Again.center.y) * (i / 12f)
                touch(MotionEvent.ACTION_MOVE, Offset(x, y), delay = 20)
            }
            assertEquals(listOf("s1", "s3", "s4", "s2"), reorderRef?.workingOrder)
            touch(MotionEvent.ACTION_UP, Offset(x, tailBounds.center.y), delay = 32)
            assertEquals(1, commitCount)
            assertEquals(listOf("s1", "s3", "s4", "s2"), lastFinal)
        }
    }

    @Test
    fun liftedCardUsesInsetShapeAndBumpedRowStaysMountedMidDrag() {
        // HorizontalInsetRoundedShape wraps [12..348] rather than full-bleed [0..360].
        val shape = HorizontalInsetRoundedShape(horizontalInset = 12.dp, cornerRadius = 18.dp)
        val outline = shape.createOutline(Size(360f, 74f), LayoutDirection.Ltr, Density(1f)) as Outline.Rounded
        assertEquals(12f, outline.roundRect.left, 0.01f)
        assertEquals(348f, outline.roundRect.right, 0.01f)
        assertEquals(0f, outline.roundRect.top, 0.01f)
        assertEquals(74f, outline.roundRect.bottom, 0.01f)

        // Verify in a real LazyColumn that:
        // (a) lifted card stays inset by 12dp (not double-inset to 24dp), and
        // (b) if another row enters top-N mid-drag and bumps s5 out of baseRows, s5 stays mounted.
        val allExisting = setOf("s1", "s2", "s3", "s4", "s5", "s6")
        var visibleTopN by mutableStateOf(listOf("s1", "s2", "s3", "s4", "s5"))
        var reorderRef: VerticalDragReorderState? = null

        withRealCompose(widthPx = 360, heightPx = 640) {
            setContent {
                val listState = remember { LazyListState() }
                val reorder = rememberVerticalDragReorderState(listState)
                reorderRef = reorder
                val opened = remember { mutableStateOf<String?>(null) }
                val groupKey = "rows:p1"
                val shown = resolveDisplayHomeRows(
                    baseRows = visibleTopN,
                    existingKeys = allExisting,
                    mainChatKey = null,
                    rowGroupKey = groupKey,
                    reorder = reorder,
                )
                LazyColumn(
                    state = listState,
                    userScrollEnabled = reorder.draggingItemKey == null && reorder.holdingItemKey == null,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(shown, key = { it }) { id ->
                        val gesture = Modifier.inPlaceHoldDragProject(
                            itemKey = id,
                            groupKey = groupKey,
                            groupItemKeys = shown,
                            dragEnabled = true,
                            reorderState = reorder,
                            onTap = {},
                            onLongPressMenu = {},
                            onCommit = { _, _, _, _ -> },
                            applyLiftVisuals = false,
                        )
                        HomeCardSwipe(
                            key = id,
                            opened = opened,
                            leading = emptyList(),
                            delete = null,
                            archive = null,
                            modifier = Modifier.padding(bottom = 8.dp)
                                .homeDragVisual(id, reorder, cornerRadius = 18.dp, horizontalInset = 12.dp),
                            horizontalInset = 12.dp,
                            dragBlocked = { reorder.draggingItemKey != null || reorder.holdingItemKey != null },
                            provideActionsToChild = true,
                        ) {
                            HomeSessionCard(
                                title = "Card $id",
                                subtitle = "Ready",
                                agentId = "claude",
                                onClick = {},
                                gesture = gesture,
                            )
                        }
                    }
                }
            }

            // Hold s5 past 400ms and check card bounds stay at 12..348 (scaled 1.03 around center).
            val s5Before = checkNotNull(findNodeWithText("Card s5")).boundsInRoot
            assertEquals(12f, s5Before.left, 1f)
            assertEquals(348f, s5Before.right, 1f)

            touch(MotionEvent.ACTION_DOWN, s5Before.center, delay = 450)
            assertEquals("s5", reorderRef?.holdingItemKey)

            // Begin dragging s5 upward by 30px, then bump s5 out of visibleTopN via s6 becoming active.
            touch(MotionEvent.ACTION_MOVE, Offset(s5Before.center.x, s5Before.center.y - 30f), delay = 20)
            assertEquals("s5", reorderRef?.draggingItemKey)
            visibleTopN = listOf("s6", "s1", "s2", "s3", "s4")
            advance(32)
            assertEquals("s5", reorderRef?.draggingItemKey)
            assertNotNull("Dragged row s5 must stay mounted when bumped past top-N", findNodeWithText("Card s5"))

            touch(MotionEvent.ACTION_CANCEL, Offset(s5Before.center.x, s5Before.center.y - 30f), delay = 32)
            assertNull(reorderRef?.draggingItemKey)
        }
    }

    @Test
    fun pressRippleDelaysForScrollEmitsOnTapAndHoldAndClearsOnDragAndDispose() {
        val sources = LinkedHashMap<String, MutableInteractionSource>()
        val interactionsByRow = LinkedHashMap<String, MutableList<Interaction>>()
        var rowsState by mutableStateOf((1..16).map { "s$it" })
        var tapCount = 0
        var listStateRef: LazyListState? = null
        var reorderRef: VerticalDragReorderState? = null

        withRealCompose(widthPx = 360, heightPx = 640) {
            setContent {
                val listState = remember { LazyListState() }
                listStateRef = listState
                val reorder = rememberVerticalDragReorderState(listState)
                reorderRef = reorder
                val collectScope = rememberCoroutineScope()
                LazyColumn(
                    state = listState,
                    userScrollEnabled = reorder.draggingItemKey == null && reorder.holdingItemKey == null,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(rowsState, key = { it }) { id ->
                        val source = remember(id) {
                            sources.getOrPut(id) {
                                MutableInteractionSource().also { created ->
                                    val log = interactionsByRow.getOrPut(id) { mutableListOf() }
                                    collectScope.launch { created.interactions.collect { log.add(it) } }
                                }
                            }
                        }
                        val gesture = Modifier.inPlaceHoldDragProject(
                            itemKey = id,
                            groupKey = "rows:ripple",
                            groupItemKeys = rowsState,
                            dragEnabled = true,
                            reorderState = reorder,
                            onTap = { tapCount++ },
                            onLongPressMenu = {},
                            onCommit = { _, _, _, _ -> },
                            applyLiftVisuals = false,
                            interactionSource = source,
                        )
                        Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 8.dp)) {
                            HomeSessionCard(
                                title = "Ripple $id",
                                subtitle = "Ready",
                                agentId = "claude",
                                onClick = { tapCount++ },
                                gesture = gesture,
                            )
                        }
                    }
                }
            }

            // 1. Scroll within 50ms of touch down -> 0 Press interactions (no scroll flash).
            val listState = checkNotNull(listStateRef)
            val s2 = checkNotNull(findNodeWithText("Ripple s2")).boundsInRoot
            val s2Log = interactionsByRow.getValue("s2")
            touch(MotionEvent.ACTION_DOWN, s2.center, delay = 20)
            touch(MotionEvent.ACTION_MOVE, Offset(s2.center.x, s2.center.y - 48f), delay = 16)
            touch(MotionEvent.ACTION_MOVE, Offset(s2.center.x, s2.center.y - 110f), delay = 16)
            touch(MotionEvent.ACTION_UP, Offset(s2.center.x, s2.center.y - 140f), delay = 140)
            repeat(60) {
                if (!listState.isScrollInProgress) return@repeat
                advance(16)
            }
            assertEquals(
                "Scrolling within tap timeout must emit 0 Press interactions",
                0,
                s2Log.count { it is PressInteraction.Press },
            )
            assertEquals(0, tapCount)

            // 2. Quick tap (< tapTimeout) -> emits Press + Release and fires onTap.
            val s4 = checkNotNull(findNodeWithText("Ripple s4")).boundsInRoot
            val s4Log = interactionsByRow.getValue("s4")
            s4Log.clear()
            touch(MotionEvent.ACTION_DOWN, s4.center, delay = 24)
            touch(MotionEvent.ACTION_UP, s4.center, delay = 120)
            assertEquals(2, s4Log.size)
            assertTrue(s4Log[0] is PressInteraction.Press)
            assertTrue(s4Log[1] is PressInteraction.Release)
            assertEquals(1, tapCount)

            // 3. Hold stationary for 150ms (> tapTimeout) -> emits Press;
            // 4. Continue into hold-drag -> ripple cancels cleanly before drag starts.
            val s5 = checkNotNull(findNodeWithText("Ripple s5")).boundsInRoot
            val s5Log = interactionsByRow.getValue("s5")
            s5Log.clear()
            touch(MotionEvent.ACTION_DOWN, s5.center, delay = 150)
            assertEquals(1, s5Log.size)
            assertTrue(s5Log[0] is PressInteraction.Press)

            advance(300)
            touch(MotionEvent.ACTION_MOVE, Offset(s5.center.x, s5.center.y - 32f), delay = 24)
            assertEquals("s5", reorderRef?.draggingItemKey)
            assertEquals(2, s5Log.size)
            assertTrue("Press highlight must be cancelled once drag begins", s5Log[1] is PressInteraction.Cancel)
            touch(MotionEvent.ACTION_CANCEL, Offset(s5.center.x, s5.center.y - 32f), delay = 32)

            // 5. Removing/recycling a row while Press is active cancels the lingering Press.
            val s6 = checkNotNull(findNodeWithText("Ripple s6")).boundsInRoot
            val s6Log = interactionsByRow.getValue("s6")
            s6Log.clear()
            touch(MotionEvent.ACTION_DOWN, s6.center, delay = 150)
            assertEquals(1, s6Log.size)
            assertTrue(s6Log[0] is PressInteraction.Press)
            rowsState = rowsState.filterNot { it == "s6" }
            advance(32)
            assertEquals(2, s6Log.size)
            assertTrue("Disposing a pressed row must emit Cancel", s6Log[1] is PressInteraction.Cancel)
            touch(MotionEvent.ACTION_CANCEL, s6.center, delay = 16)
        }
    }

    @Test
    fun headingPressRippleCoversFullCardAndClipsToRoundedCorners() {
        val hoverTint = Color(0x660000FF)
        withRealCompose(widthPx = 360, heightPx = 200) {
            setContent {
                val listState = remember { LazyListState() }
                val reorder = rememberVerticalDragReorderState(listState)
                val source = remember { MutableInteractionSource() }
                val gesture = Modifier.inPlaceHoldDragProject(
                    itemKey = "project:/p",
                    groupKey = "projects",
                    groupItemKeys = listOf("project:/p", "project:/q"),
                    dragEnabled = true,
                    reorderState = reorder,
                    onTap = {},
                    onLongPressMenu = {},
                    onCommit = { _, _, _, _ -> },
                    applyLiftVisuals = false,
                    interactionSource = source,
                    applyIndication = false,
                )
                CompositionLocalProvider(
                    LocalYuyuColors provides LightYuyuColors,
                    LocalIndication provides YuyuPressIndication(hoverTint),
                ) {
                    Box(Modifier.fillMaxSize().background(LightYuyuColors.desk)) {
                        HomeFolderHeader(
                            name = "yuyu-code",
                            count = 3,
                            icon = {},
                            running = 0,
                            waiting = 0,
                            expanded = false,
                            onClick = {},
                            onAdd = {},
                            gesture = gesture,
                            pressInteractionSource = source,
                        )
                    }
                }
            }

            val idleBitmap = captureBitmap()
            val headerNode = checkNotNull(findNodeWithText("yuyu-code"))
            val idleRight = idleBitmap.getPixel(352, 27)
            val idleLeftPad = idleBitmap.getPixel(4, 27)
            val deskArgb = LightYuyuColors.desk.toArgb()
            assertEquals("Top-left outside 18dp corner must be desk color", deskArgb, idleBitmap.getPixel(1, 1))

            // Hold past tapTimeout (100ms) + press fade-in (60ms) so the full-card highlight renders.
            touch(MotionEvent.ACTION_DOWN, headerNode.boundsInRoot.center, delay = 140)
            repeat(8) { advance(16) }
            val pressedBitmap = captureBitmap()

            // Corner outside the 18dp rounded card stays un-tinted desk (no sharp rectangular bleed).
            assertEquals(
                "Heading ripple must clip to the 18dp rounded card corner",
                deskArgb,
                pressedBitmap.getPixel(1, 1),
            )
            // Left outer padding AND right header edge (past HeaderEnd) both receive the press tint.
            assertTrue(
                "Heading ripple must cover the left card padding",
                pressedBitmap.getPixel(4, 27) != idleLeftPad,
            )
            assertTrue(
                "Heading ripple must cover the right end of the card",
                pressedBitmap.getPixel(352, 27) != idleRight,
            )
            touch(MotionEvent.ACTION_CANCEL, headerNode.boundsInRoot.center, delay = 16)
        }
    }

    private class ComposeHarness(
        private val activity: ComponentActivity,
        private val recomposer: Recomposer,
        private val widthPx: Int,
        private val heightPx: Int,
        private val frames: BroadcastFrameClock,
    ) {
        private var rootView: View? = null
        private var downTime = 0L

        fun setContent(content: @androidx.compose.runtime.Composable () -> Unit) {
            activity.setContent(recomposer, content)
            draw()
            val window = activity.window.decorView as ViewGroup
            rootView = window.descendants.filterIsInstance<RootForTest>().single() as View
        }

        fun advance(millis: Long) {
            val main = shadowOf(Looper.getMainLooper())
            main.idleFor(Duration.ofMillis(millis))
            Snapshot.sendApplyNotifications()
            frames.sendFrame(SystemClock.uptimeMillis() * 1_000_000)
            main.idle()
            val window = activity.window.decorView as ViewGroup
            if (window.isLayoutRequested) {
                fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
                window.measure(exact(widthPx), exact(heightPx))
                window.layout(0, 0, widthPx, heightPx)
                main.idle()
            }
        }

        fun draw() {
            advance(32)
            val window = activity.window.decorView as ViewGroup
            fun exact(px: Int) = View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY)
            window.measure(exact(widthPx), exact(heightPx))
            window.layout(0, 0, widthPx, heightPx)
            advance(16)
        }

        fun touch(action: Int, point: Offset, delay: Long = 16) {
            val now = SystemClock.uptimeMillis()
            if (action == MotionEvent.ACTION_DOWN) downTime = now
            val props = MotionEvent.PointerProperties().apply {
                toolType = MotionEvent.TOOL_TYPE_FINGER
                id = 0
            }
            val coords = MotionEvent.PointerCoords().apply {
                x = point.x
                y = point.y
                pressure = 1f
                size = 1f
            }
            val event = MotionEvent.obtain(
                downTime, now, action, 1, arrayOf(props), arrayOf(coords),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                checkNotNull(rootView).dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
            advance(delay)
        }

        fun captureBitmap(): Bitmap {
            val bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            checkNotNull(rootView).draw(canvas)
            return bitmap
        }

        fun findNodeWithText(expected: String): SemanticsNode? {
            val owner = (checkNotNull(rootView) as RootForTest).semanticsOwner
            return owner.getAllSemanticsNodes(mergingEnabled = true).firstOrNull { node ->
                node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == expected }
            }
        }
    }

    private fun withRealCompose(widthPx: Int, heightPx: Int, block: ComposeHarness.() -> Unit) {
        val controller = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        val frames = BroadcastFrameClock()
        val context = Dispatchers.Main.immediate + frames
        val recomposer = Recomposer(context)
        val job = CoroutineScope(context).launch { recomposer.runRecomposeAndApplyChanges() }
        try {
            ComposeHarness(controller.get(), recomposer, widthPx, heightPx, frames).block()
        } finally {
            controller.close()
            recomposer.cancel()
            job.cancel()
        }
    }
}
