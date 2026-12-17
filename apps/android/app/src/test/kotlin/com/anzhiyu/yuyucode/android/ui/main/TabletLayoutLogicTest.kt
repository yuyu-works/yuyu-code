package com.anzhiyu.yuyucode.android.ui.main

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.unit.dp
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.YouSubPage
import com.anzhiyu.yuyucode.android.ui.bots.BotPanelSection

class TabletLayoutLogicTest {

    @Test
    fun `resolveTabletLayoutMode matches Compact, Medium, Docked, and Wide boundary widths`() {
        assertEquals(TabletLayoutMode.Compact, resolveTabletLayoutMode(599.dp))
        assertEquals(TabletLayoutMode.Medium, resolveTabletLayoutMode(600.dp))
        assertEquals(TabletLayoutMode.Medium, resolveTabletLayoutMode(749.dp))
        assertEquals(TabletLayoutMode.Medium, resolveTabletLayoutMode(819.dp))
        assertEquals(TabletLayoutMode.Docked, resolveTabletLayoutMode(820.dp))
        assertEquals(TabletLayoutMode.Docked, resolveTabletLayoutMode(900.dp))
        assertEquals(TabletLayoutMode.Docked, resolveTabletLayoutMode(1099.dp))
        assertEquals(TabletLayoutMode.Wide, resolveTabletLayoutMode(1100.dp))
        assertEquals(TabletLayoutMode.Wide, resolveTabletLayoutMode(1280.dp))

        assertFalse(canDockTwoColumns(TabletLayoutMode.Compact))
        assertFalse(canDockTwoColumns(TabletLayoutMode.Medium))
        assertTrue(canDockTwoColumns(TabletLayoutMode.Docked))
        assertTrue(canDockTwoColumns(TabletLayoutMode.Wide))
        assertFalse(canDockThreeColumns(TabletLayoutMode.Docked))
        assertTrue(canDockThreeColumns(TabletLayoutMode.Wide))

        assertEquals(TABLET_COMPACT_SIDEBAR_WIDTH, resolveTabletSidebarWidth(900.dp, showingYou = false))
        assertEquals(TABLET_SIDEBAR_WIDTH, resolveTabletSidebarWidth(1280.dp, showingYou = false))
        assertEquals(TABLET_COMPACT_YOU_SIDEBAR_WIDTH, resolveTabletSidebarWidth(900.dp, showingYou = true))
        assertEquals(TABLET_YOU_SIDEBAR_WIDTH, resolveTabletSidebarWidth(1280.dp, showingYou = true))

        assertEquals(TABLET_COMPACT_WORKBENCH_WIDTH, resolveDockedColumn3Width(TabletLayoutMode.Docked))
        assertEquals(TABLET_WORKBENCH_WIDTH, resolveDockedColumn3Width(TabletLayoutMode.Wide))

        assertTrue(shouldDockTabletColumn3(TabletLayoutMode.Wide, isFullScreenArtifact = false))
        assertTrue(shouldDockTabletColumn3(TabletLayoutMode.Docked, isFullScreenArtifact = false))
        assertFalse(shouldDockTabletColumn3(TabletLayoutMode.Wide, isFullScreenArtifact = true))
        assertFalse(shouldDockTabletColumn3(TabletLayoutMode.Medium, isFullScreenArtifact = false))

        assertEquals(TABLET_SIDEBAR_WIDTH, resolveMediumSidebarWidth(749.dp, showingYou = false))
        assertEquals(TABLET_SIDEBAR_WIDTH, resolveMediumSidebarWidth(600.dp, showingYou = false))
        assertEquals(280.dp, resolveMediumSidebarWidth(340.dp, showingYou = false))
        assertEquals(TABLET_WORKBENCH_WIDTH, resolveFloatingColumn3Width(749.dp))
        assertEquals(TABLET_WORKBENCH_WIDTH, resolveFloatingColumn3Width(600.dp))
        assertEquals(372.dp, resolveFloatingColumn3Width(400.dp))
    }

    @Test
    fun `single-sidebar docking, 2-column yield, primary detail routing, and sidebar toggle cover all tiers`() {
        // Medium (600..<820dp, unfolded foldables & narrow splits): never docks Column 1, renders every
        // primary section directly at root, and always exposes the top-leading drawer toggle.
        for (section in AppSection.entries) {
            assertFalse(
                shouldDockTabletSidebar(
                    mode = TabletLayoutMode.Medium,
                    sidebarOpenWide = true,
                    column3DockedOpen = false,
                ),
            )
            assertTrue(
                shouldShowPrimaryInDetail(
                    hasDetailRoute = false,
                    showsDockedSidebar = false,
                    selectedSection = section,
                ),
            )
        }
        assertTrue(shouldShowTabletSidebarToggle(TabletLayoutMode.Medium))
        assertFalse(shouldShowTabletSidebarToggle(TabletLayoutMode.Medium, isFullScreenArtifact = true))
        assertFalse(shouldShowTabletSidebarToggle(TabletLayoutMode.Compact))

        // Docked (820..<1100dp): docks unified sidebar across all sections, yielding cleanly when Column 3 opens.
        assertTrue(
            shouldDockTabletSidebar(
                mode = TabletLayoutMode.Docked,
                sidebarOpenWide = true,
                column3DockedOpen = false,
            ),
        )
        assertFalse(
            shouldDockTabletSidebar(
                mode = TabletLayoutMode.Docked,
                sidebarOpenWide = true,
                column3DockedOpen = true,
            ),
        )
        assertTrue(shouldShowTabletSidebarToggle(TabletLayoutMode.Docked))

        // Wide (>= 1100dp): keeps unified sidebar docked simultaneously alongside docked Column 3.
        assertTrue(
            shouldDockTabletSidebar(
                mode = TabletLayoutMode.Wide,
                sidebarOpenWide = true,
                column3DockedOpen = true,
            ),
        )
        assertFalse(
            shouldDockTabletSidebar(
                mode = TabletLayoutMode.Wide,
                sidebarOpenWide = true,
                column3DockedOpen = false,
                isFullScreenArtifact = true,
            ),
        )
        // Sessions root shows empty detail state when docked, and falls back to Home when collapsed.
        assertFalse(
            shouldShowPrimaryInDetail(
                hasDetailRoute = false,
                showsDockedSidebar = true,
                selectedSection = AppSection.Sessions,
            ),
        )
        assertTrue(
            shouldShowPrimaryInDetail(
                hasDetailRoute = false,
                showsDockedSidebar = false,
                selectedSection = AppSection.Sessions,
            ),
        )
        // Non-Sessions sections render directly in Column 2 even while the unified sidebar stays docked.
        for (section in listOf(AppSection.Artifacts, AppSection.Routines, AppSection.Usage)) {
            assertTrue(
                shouldShowPrimaryInDetail(
                    hasDetailRoute = false,
                    showsDockedSidebar = true,
                    selectedSection = section,
                ),
            )
        }
    }

    @Test
    fun `resolveTabletSidebarNavigationStack replaces session roots while preserving modal and You bases`() {
        val s1 = AppRoute.Session(SessionRef("h1", "s1"))
        val s2 = AppRoute.Session(SessionRef("h1", "s2"))
        val newSession = AppRoute.NewSession(NewSessionTarget(hostId = "h1"))

        assertEquals(
            listOf(s2),
            resolveTabletSidebarNavigationStack(listOf(s1), s2, sidebarShowsYou = false),
        )
        assertEquals(
            listOf(s1, newSession),
            resolveTabletSidebarNavigationStack(listOf(s1), newSession, sidebarShowsYou = false),
        )
        assertEquals(
            listOf(s1, AppRoute.You),
            resolveTabletSidebarNavigationStack(listOf(s1), AppRoute.You, sidebarShowsYou = false),
        )

        val appearance = AppRoute.YouPage(YouSubPage.Appearance)
        val notifications = AppRoute.YouPage(YouSubPage.Notifications)
        assertEquals(
            listOf(s1, AppRoute.You, appearance),
            resolveTabletSidebarNavigationStack(listOf(s1, AppRoute.You), appearance, sidebarShowsYou = true),
        )
        assertEquals(
            listOf(s1, AppRoute.You, notifications),
            resolveTabletSidebarNavigationStack(
                listOf(s1, AppRoute.You, appearance),
                notifications,
                sidebarShowsYou = true,
            ),
        )
    }

    @Test
    fun `TabletWorkbenchState manages panel navigation, 2-column yield, sidebar modes, and context switches`() {
        val state = TabletWorkbenchState()
        assertFalse(state.isOpen)
        assertTrue(state.isSidebarVisible(TabletLayoutMode.Wide))
        assertTrue(state.isSidebarVisible(TabletLayoutMode.Docked))
        assertFalse(state.isSidebarVisible(TabletLayoutMode.Medium))

        state.toggleSidebar(TabletLayoutMode.Medium)
        assertTrue(state.isSidebarVisible(TabletLayoutMode.Medium))
        state.closeSidebarIfMedium(TabletLayoutMode.Medium)
        assertFalse(state.isSidebarVisible(TabletLayoutMode.Medium))

        state.open(SessionPanelKind.Changes)
        assertTrue(state.isOpen)
        assertEquals(SessionPanelKind.Changes, state.selectedPanel)
        // Docked 2-column yield: opening Column 3 hides sidebar; toggling sidebar back closes Column 3.
        assertFalse(state.isSidebarVisible(TabletLayoutMode.Docked, hasColumn3Context = true))
        state.toggleSidebar(TabletLayoutMode.Docked, hasColumn3Context = true)
        assertFalse(state.isOpen)
        assertTrue(state.isSidebarVisible(TabletLayoutMode.Docked, hasColumn3Context = true))

        state.open(SessionPanelKind.Changes)
        state.backToGrid()
        assertTrue(state.isOpen)
        assertNull(state.selectedPanel)

        // Switching to a different session resets selectedPanel back to the Workbench grid.
        state.open(SessionPanelKind.Terminal)
        val s1 = TabletColumn3Context.Session(SessionRef("h1", "s1"), "One")
        val s2 = TabletColumn3Context.Session(SessionRef("h1", "s2"), "Two")
        state.onContextChanged(s1, s2)
        assertTrue(state.isOpen)
        assertNull(state.selectedPanel)

        // Selecting an Overview detail opens Column 3 and stores the selection; leaving Overview clears it.
        state.selectOverviewDetail("h1", "p1")
        assertEquals(TabletOverviewSelection("h1", "p1"), state.overviewDetail)
        state.onContextChanged(TabletColumn3Context.Overview, TabletColumn3Context.Bot("h1", "b1", "Dev"))
        assertNull(state.overviewDetail)
        assertEquals(BotPanelSection.Tasks, state.selectedBotTab)

        // Switching to None closes Column 3 cleanly.
        state.selectedBotTab = BotPanelSection.Memory
        state.onContextChanged(TabletColumn3Context.Bot("h1", "b1", "Dev"), TabletColumn3Context.None)
        assertFalse(state.isOpen)
        assertNull(state.selectedPanel)
    }

    @Test
    fun `matchTabletKeyStroke resolves Android Ctrl, Shift, Alt chords and gates digit keys on text input`() {
        assertEquals(
            TabletShortcutAction.NewSession,
            matchTabletKeyStroke(Key.N, isCtrl = true, isShift = false, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.GoBack,
            matchTabletKeyStroke(Key.DirectionLeft, isCtrl = false, isShift = false, isAlt = true),
        )
        assertEquals(
            TabletShortcutAction.ToggleHelp,
            matchTabletKeyStroke(Key.Slash, isCtrl = true, isShift = false, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.PreviousSession,
            matchTabletKeyStroke(Key.LeftBracket, isCtrl = true, isShift = true, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.NextSession,
            matchTabletKeyStroke(Key.RightBracket, isCtrl = true, isShift = true, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.ToggleTerminal,
            matchTabletKeyStroke(Key.Grave, isCtrl = true, isShift = false, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.NewTerminal,
            matchTabletKeyStroke(Key.Grave, isCtrl = true, isShift = true, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.StopActiveSession,
            matchTabletKeyStroke(Key.Escape, isCtrl = false, isShift = false, isAlt = false),
        )
        assertEquals(
            TabletShortcutAction.AnswerRequest(3),
            matchTabletKeyStroke(Key.Three, isCtrl = false, isShift = false, isAlt = false, textInputActive = false),
        )
        assertNull(
            matchTabletKeyStroke(Key.Three, isCtrl = false, isShift = false, isAlt = false, textInputActive = true),
        )
    }

    @Test
    fun `filterTabletShortcuts filters by category and search query`() {
        val all = filterTabletShortcuts(query = "", selectedCategory = null, labelResolver = { it })
        assertEquals(4, all.size)

        val terminalOnly = filterTabletShortcuts(
            query = "",
            selectedCategory = TabletShortcutCategory.Terminal,
            labelResolver = { it },
        )
        assertEquals(setOf(TabletShortcutCategory.Terminal), terminalOnly.keys)
        assertEquals(3, terminalOnly[TabletShortcutCategory.Terminal]?.size)

        val byKey = filterTabletShortcuts(query = "ctrl+k", selectedCategory = null, labelResolver = { it })
        assertEquals(1, byKey[TabletShortcutCategory.General]?.size)
        assertEquals("Search", byKey[TabletShortcutCategory.General]?.first()?.labelKey)
    }
}
