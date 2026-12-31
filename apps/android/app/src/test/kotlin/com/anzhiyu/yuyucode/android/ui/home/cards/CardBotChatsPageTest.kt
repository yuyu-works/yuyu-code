package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ProjectSessionGroup.Kind
import com.anzhiyu.yuyucode.kit.model.archivedChatCount
import com.anzhiyu.yuyucode.kit.model.openChatCount
import com.anzhiyu.yuyucode.kit.model.SessionListSection
import java.time.YearMonth
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class CardBotChatsPageTest {
    @Test fun onlyAnEmptyArchiveHidesSearch() {
        assertFalse(ChatTab.Archived.showsSearch(totalChats = 0))
        assertTrue(ChatTab.Archived.showsSearch(totalChats = 1))
        assertTrue(ChatTab.Chats.showsSearch(totalChats = 0))
        assertTrue(ChatTab.Dispatched.showsSearch(totalChats = 0))
    }

    @Test fun defaultExpansionSettlesOnceOnFirstContentAndNeverRevertsUserChoices() {
        val thisWeek = SessionListSection.Group(Kind.ThisWeek)
        val dec = SessionListSection.Group(Kind.Month(YearMonth.of(2026, 12)))
        val today = SessionListSection.Group(Kind.Today)

        // Empty list while loading or offline-empty does not settle.
        var state = SectionExpansionState().resolveDefault(emptyList(), searching = false)
        assertFalse(state.settled)
        assertTrue(state.expanded.isEmpty())

        // First content with only folded sections opens the first one and settles.
        state = state.resolveDefault(listOf(thisWeek, dec), searching = false)
        assertTrue(state.settled)
        assertEquals(listOf(sessionSectionId(thisWeek)), state.expanded)

        // Later running or today sessions do not collapse the section the user is viewing.
        state = state.resolveDefault(listOf(SessionListSection.Running, today, thisWeek, dec), searching = false)
        assertEquals(listOf(sessionSectionId(thisWeek)), state.expanded)

        // Collapsing a section stays collapsed on subsequent updates and after save/restore.
        state = state.withExpanded(emptyList())
        val restored = SectionExpansionState(state.expanded, state.settled)
            .resolveDefault(listOf(thisWeek, dec), searching = false)
        assertTrue(restored.settled)
        assertTrue(restored.expanded.isEmpty())
    }

    @Test fun searchingDoesNotSettleAndResetReevaluatesForNewTab() {
        val thisWeek = SessionListSection.Group(Kind.ThisWeek)
        val projOne = SessionListSection.Project("one")
        val projTwo = SessionListSection.Project("two")

        // Searching while content arrives leaves settlement pending until search clears.
        var state = SectionExpansionState().resolveDefault(listOf(thisWeek), searching = true)
        assertFalse(state.settled)
        assertTrue(state.expanded.isEmpty())

        state = state.resolveDefault(listOf(thisWeek), searching = false)
        assertTrue(state.settled)
        assertEquals(listOf(sessionSectionId(thisWeek)), state.expanded)

        // Switching tab resets both expanded and settled so a single project opens by default.
        state = state.reset().resolveDefault(listOf(projOne), searching = false)
        assertTrue(state.settled)
        assertEquals(listOf(sessionSectionId(projOne)), state.expanded)

        // Switching to a tab with multiple projects settles with none expanded.
        state = state.reset().resolveDefault(listOf(projOne, projTwo), searching = false)
        assertTrue(state.settled)
        assertTrue(state.expanded.isEmpty())

        // Once settled with nothing expanded (e.g., after Today existed), losing Today does not auto-open.
        val afterToday = SectionExpansionState()
            .resolveDefault(listOf(SessionListSection.Group(Kind.Today), thisWeek), searching = false)
        assertTrue(afterToday.settled)
        assertTrue(afterToday.expanded.isEmpty())
        val withoutToday = afterToday.resolveDefault(listOf(thisWeek), searching = false)
        assertTrue(withoutToday.expanded.isEmpty())
    }

    @Test fun paginatedTotalsDriveTabCountsAndArchiveSearchVisibility() {
        val openChats = (2..51).map { i -> BotChat(id = "o$i", updatedAt = i.toDouble()) }
        val archivedChats = (2..21).map { i -> BotChat(id = "a$i", archived = true, updatedAt = i.toDouble()) }
        val bot = BotView(
            id = "b",
            name = "Bot",
            defaultChatId = "o51",
            chats = openChats + archivedChats,
            chatPage = BotChatPage(
                open = BotChatPage.Mark(total = 91, before = BotChatPage.Cursor(at = 2.0, id = "o2")),
                archived = BotChatPage.Mark(total = 44, before = BotChatPage.Cursor(at = 2.0, id = "a2")),
                removed = emptyList(),
            ),
        )
        assertEquals(91, maxOf(bot.openChatCount, openChats.size))
        assertEquals(44, maxOf(bot.archivedChatCount, archivedChats.size))
        assertTrue(ChatTab.Archived.showsSearch(maxOf(bot.archivedChatCount, archivedChats.size)))
        assertFalse(ChatTab.Archived.showsSearch(0))

        val legacy = bot.copy(chatPage = null)
        assertEquals(50, maxOf(legacy.openChatCount, openChats.size))
        assertEquals(20, maxOf(legacy.archivedChatCount, archivedChats.size))
    }
}
