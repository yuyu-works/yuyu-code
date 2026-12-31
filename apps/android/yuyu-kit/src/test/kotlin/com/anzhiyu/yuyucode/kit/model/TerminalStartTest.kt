package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class TerminalStartTest {
    private val old = Project("/home/me", "Home", lastOpenedAt = 1.0)
    private val recent = Project("/work", "Work", lastOpenedAt = 2.0)

    @Test
    fun homeAndPreviousChoiceMustMatchRealProjectPaths() {
        val projects = listOf(old, recent)
        assertEquals(old.path, TerminalStart.folder("/home/me/", projects, keeping = recent.path))
        assertEquals(recent.path, TerminalStart.folder("/home", projects))
        assertEquals(old.path, TerminalStart.folder(null, projects, keeping = "/home/me/"))
        assertEquals(recent.path, TerminalStart.folder(null, projects, keeping = "/removed"))
        val drive = old.copy(path = "C:\\")
        assertEquals(drive.path, TerminalStart.folder("C:\\\\", listOf(drive, recent)))
        assertEquals(recent.path, TerminalStart.folder("C:", listOf(drive, recent)))
    }

    @Test
    fun skipsMissingBlankAndArchivedFallbacksAndResolvesTiesByPath() {
        val unavailable = listOf(
            recent.copy(path = "  "),
            recent.copy(missing = true),
            recent.copy(path = "/shelved", archivedAt = 1.0),
        )
        assertNull(TerminalStart.folder(recent.path, unavailable, keeping = recent.path))
        assertNull(TerminalStart.folder("/home/me", emptyList()))
        val other = old.copy(path = "/a")
        val projects = unavailable + old + other
        assertEquals(other.path, TerminalStart.folder(null, projects))
        assertEquals(other.path, TerminalStart.folder(null, projects.reversed()))
        assertEquals(recent.path, TerminalStart.folder(null, listOf(old, recent)))
    }

    @Test
    fun showsFallbackOnlyWhenTheComputerReportedADifferentHome() {
        assertEquals(false, TerminalStart.startedElsewhere(null, recent.path))
        assertEquals(false, TerminalStart.startedElsewhere("  ", recent.path))
        assertEquals(false, TerminalStart.startedElsewhere("/work/", recent.path))
        assertEquals(true, TerminalStart.startedElsewhere(old.path, recent.path))
    }
}
