package com.anzhiyu.yuyucode.android.ui.overview

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class InboxTargetTest {
    private val one = InboxTarget(
        "first", "home", "s1", "work", "bot", setOf("permit", "tool"), entryId = "wait", parentId = "legacy",
    )
    private val two = one.copy(key = "second", hostId = "other")
    private val otherSession = one.copy(key = "third", sessionId = "s2")
    private val message = InboxTarget("inbox:home/message", "home", "s1", null, null, messageId = "message")
    private val targets = listOf(one, two, otherSession, message)

    @Test
    fun matchingRequiresTheSpecificHostAndSession() {
        assertEquals("first", resolveInboxTarget(targets, "home", "request:permit", "s1"))
        assertEquals("third", resolveInboxTarget(targets, "home", "request:tool", "s2"))
        assertEquals("second", resolveInboxTarget(targets, "other", "request:permit", "s1"))
        assertNull(resolveInboxTarget(targets, "home", "request:permit", null))
        assertNull(resolveInboxTarget(targets, "", "request:permit", "s1"))
        assertNull(resolveInboxTarget(targets, "missing", "request:permit", "s1"))
        assertNull(resolveInboxTarget(targets, "home", "request:expired", "s1"))
        assertNull(resolveInboxTarget(targets.drop(1), "home", "request:permit", "s1"))
    }

    @Test
    fun linksFindTheExactMessageEvenWhenTheSenderHasNewerMessages() {
        val latest = message.copy(key = "inbox:home/latest", messageId = "latest")
        assertEquals(message.key, resolveInboxTarget(listOf(latest) + targets, "home", "inbox:message", null))
        assertEquals(message.key, resolveInboxTarget(targets, "home", "message", null))
        assertEquals("first", resolveInboxTarget(targets, "home", "legacy", null))
        assertEquals("first", resolveInboxTarget(targets, "home", "blocking:wait", "s1"))
        assertNull(resolveInboxTarget(targets, "home", "inbox:expired", null))
        assertNull(resolveInboxTarget(targets, "home", "", null))
    }
}
