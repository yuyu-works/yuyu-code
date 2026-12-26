package com.anzhiyu.yuyucode.android.ui.home.cards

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
}
