package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.push.HostAttention

class PermissionRiskTest {
    @Test
    fun `an explicit ask or incomplete details override a safe label`() {
        val safe = PendingPermission("r", risk = PermissionRisk.SAFE)
        val mustAsk = ModelJson.decodeFromString<PendingPermission>(
            """{"requestId":"r","risk":"safe","mustAsk":true}""",
        )
        assertEquals(true, mustAsk.mustAsk)
        assertFalse(isBatchSelectablePermission(mustAsk, ToolEntry.Kind.READ))
        assertFalse(isBatchSelectablePermission(safe.copy(clippedDetails = listOf("locations")), ToolEntry.Kind.READ))
        assertTrue(isBatchSelectablePermission(safe.copy(clippedDetails = emptyList()), ToolEntry.Kind.READ))
    }

    @Test
    fun `decodes missing empty and named clipping details including future fields`() {
        fun decode(fields: String) = YuyuJson.decodeFromString<PendingPermission>(
            """{"requestId":"r1","options":[]$fields}""",
        ).clippedDetails

        assertNull(decode(""))
        assertEquals(emptyList<String>(), decode(""","clippedDetails":[]"""))
        assertEquals(listOf("content"), decode(""","clippedDetails":["content"]"""))
        assertEquals(listOf("locations", "future"), decode(""","clippedDetails":["locations","future"]"""))
    }

    @Test
    fun `host clipping marks take precedence over legacy detail lengths`() {
        val cut = "a".repeat(64 * 1024) + "\n…"
        val edit = ToolEntry("t", "Edit", locations = listOf(ToolEntry.Location(cut)))
        assertTrue(edit.hasClippedPermissionDetails())
        assertFalse(edit.hasClippedPermissionDetails(emptyList()))
        val complete = ToolEntry("t", "Read", content = listOf(ToolContent.Markdown(cut + "more\n…")))
        assertFalse(complete.hasClippedPermissionDetails())
        assertTrue(complete.hasClippedPermissionDetails(listOf("content")))
    }

    @Test
    fun `decodes host risk safe risky destructive and ignores unknown future strings`() {
        val safe = YuyuJson.decodeFromString<PendingPermission>(
            """{"requestId":"r1","risk":"safe","risky":true}""",
        )
        assertEquals(PermissionRisk.SAFE, safe.risk)
        assertEquals(true, safe.risky)
        assertEquals(PermissionRisk.SAFE, resolvePermissionRisk(safe, ToolEntry.Kind.EXECUTE))

        val risky = YuyuJson.decodeFromString<PendingPermission>(
            """{"requestId":"r2","risk":"risky","risky":false}""",
        )
        assertEquals(PermissionRisk.RISKY, risky.risk)
        assertEquals(PermissionRisk.RISKY, resolvePermissionRisk(risky, ToolEntry.Kind.EDIT))

        val destructive = YuyuJson.decodeFromString<PendingPermission>(
            """{"requestId":"r3","risk":"destructive","reason":"Deletes local branch"}""",
        )
        assertEquals(PermissionRisk.DESTRUCTIVE, destructive.risk)
        assertEquals("Deletes local branch", destructive.reason)
        assertEquals(PermissionRisk.DESTRUCTIVE, resolvePermissionRisk(destructive, ToolEntry.Kind.EXECUTE))

        val unknown = YuyuJson.decodeFromString<PendingPermission>(
            """{"requestId":"r4","risk":"future_tier"}""",
        )
        assertNull(unknown.risk)
        assertEquals(PermissionRisk.RISKY, resolvePermissionRisk(unknown, ToolEntry.Kind.EXECUTE))
        assertEquals(PermissionRisk.SAFE, resolvePermissionRisk(unknown, ToolEntry.Kind.EDIT))
    }

    @Test
    fun `older host without risk falls back to risky or local check and never marks destructive`() {
        val legacyFlagged = PendingPermission(requestId = "r1", risky = true)
        assertEquals(PermissionRisk.RISKY, resolvePermissionRisk(legacyFlagged, ToolEntry.Kind.EDIT))

        val legacyClear = PendingPermission(requestId = "r2", risky = false)
        assertEquals(PermissionRisk.SAFE, resolvePermissionRisk(legacyClear, ToolEntry.Kind.EDIT))

        val absentExec = PendingPermission(requestId = "r3")
        assertEquals(PermissionRisk.RISKY, resolvePermissionRisk(absentExec, ToolEntry.Kind.EXECUTE))
        assertEquals(PermissionRisk.RISKY, resolvePermissionRisk(absentExec, ToolEntry.Kind.DELETE))
        assertEquals(PermissionRisk.SAFE, resolvePermissionRisk(absentExec, ToolEntry.Kind.EDIT))
        assertEquals(PermissionRisk.SAFE, resolvePermissionRisk(absentExec, ToolEntry.Kind.READ))
    }

    @Test
    fun `batch selectability requires host risk safe or unflagged legacy plus safe local check`() {
        // Explicit host risk takes precedence.
        assertTrue(isBatchSelectablePermission(PendingPermission("r1", risk = PermissionRisk.SAFE), ToolEntry.Kind.EXECUTE))
        assertFalse(isBatchSelectablePermission(PendingPermission("r2", risk = PermissionRisk.RISKY), ToolEntry.Kind.EDIT))
        assertFalse(isBatchSelectablePermission(PendingPermission("r3", risk = PermissionRisk.DESTRUCTIVE), ToolEntry.Kind.EDIT))

        // Older host without risk: legacy risky must not be true AND local check must not flag Risky.
        assertTrue(isBatchSelectablePermission(PendingPermission("r4", risky = false), ToolEntry.Kind.EDIT))
        assertTrue(isBatchSelectablePermission(PendingPermission("r5", risky = null), ToolEntry.Kind.READ))
        assertFalse(isBatchSelectablePermission(PendingPermission("r6", risky = true), ToolEntry.Kind.EDIT))
        assertFalse(isBatchSelectablePermission(PendingPermission("r7", risky = false), ToolEntry.Kind.EXECUTE))
        assertFalse(isBatchSelectablePermission(PendingPermission("r8", risky = null), ToolEntry.Kind.DELETE))
    }

    @Test
    fun `HostAttention decodes destructive risk and deny request id`() {
        val ev = HostAttention.fromEvent(
            YuyuJson.parseToJsonElement(
                """{"type":"attention","attention":{"kind":"permission","sessionId":"s1","title":"Cleanup",
                "body":"Run git worktree remove --force","risk":"destructive","request":{"id":"req-99"}}}""",
            ),
        )!!
        assertEquals(PermissionRisk.DESTRUCTIVE, ev.risk)
        assertTrue(ev.isDestructive)
        assertEquals("req-99", ev.denyRequestId)
        assertNull(ev.allowOnce)
    }
}
