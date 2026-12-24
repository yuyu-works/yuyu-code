package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class TeamLedgerTest {
    private val world = TeamWorld()
    private val lin = Gear(Person("Lin Xiao"))
    private val team = world.team("Payments", lin)

    private fun ledger(records: WorldRecords, team: TeamLedger? = null) = TeamLedger(records.scope, 2, team)

    /** Takes in the records of [records] that are not in yet, up to number [until]. */
    private fun TeamLedger.follow(records: WorldRecords, until: Long = records.seq) = apply {
        while (size < until) records.rows[size.toInt()].let { append(it.record, it.receipt, world.server.receiptKeys) }
    }

    private fun reason(block: () -> Unit): ProtocolReason =
        assertThrows(TeamCryptoException::class.java) { block() }.reason

    @Test
    fun `records are taken in one by one and come back from the disk`() {
        team.admit(Gear(Person("Tang Tang")))
        val project = team.project("Settlement")
        project.repository("https://git.example.com/pay/settlement")
        val ledger = ledger(team.records).follow(team.records)
        val inProject = ledger(project.records, ledger).follow(project.records)
        assertEquals(team.records.state, ledger.state)
        assertEquals(project.records.state, inProject.state)

        val restored = TeamLedger.restored(ledger.encoded())
        assertEquals(ledger.state, restored.state)
        assertEquals(ledger.scope, restored.scope)
        assertEquals(ledger.history(), restored.history())
        val restoredProject = TeamLedger.restored(inProject.encoded(), restored)
        assertEquals(inProject.state, restoredProject.state)
        // They go on from there.
        project.rename("Settlement 2")
        assertEquals(project.records.state, restoredProject.follow(project.records).state)
    }

    @Test
    fun `a record that does not pass changes nothing`() {
        team.admit(Gear(Person("Tang Tang")))
        val ledger = ledger(team.records).follow(team.records, until = 1)
        val good = team.records.rows[1]
        val before = ledger.state

        val signature = good.record.signature.copyOf().also { it[0]++ }
        assertEquals(ProtocolReason.INVALID_SIGNATURE, reason { ledger.append(SignedRecord(good.record.body, signature), good.receipt, world.server.receiptKeys) })
        val receipt = good.receipt.copyOf().also { it[0]++ }
        assertEquals(ProtocolReason.INVALID_RECEIPT, reason { ledger.append(good.record, receipt, world.server.receiptKeys) })
        assertEquals(ProtocolReason.INVALID_RECEIPT, reason { ledger.append(good.record, good.receipt, TeamWorld().server.receiptKeys) })
        // The first record again, in place of the second.
        assertEquals(ProtocolReason.CHAIN_CONFLICT, reason { ledger.append(team.records.rows[0].record, team.records.rows[0].receipt, world.server.receiptKeys) })

        assertEquals(1, ledger.size)
        assertEquals(before, ledger.state)
        assertEquals(team.records.state, ledger.follow(team.records).state)
    }

    @Test
    fun `a kept record that was changed is not taken back`() {
        val ledger = ledger(team.records).follow(team.records)
        val kept = ledger.encoded()
        // Somewhere in the first record, and its signature.
        for (at in listOf(60, kept.size - 64 - 4 - 10)) {
            assertTrue(runCatching { TeamLedger.restored(kept.copyOf().also { it[at]++ }) }.isFailure, "$at")
        }
        assertTrue(runCatching { TeamLedger.restored(kept.copyOf(kept.size - 1)) }.isFailure)
        assertTrue(runCatching { TeamLedger.restored(ByteArray(0)) }.isFailure)
        assertEquals(ledger.state, TeamLedger.restored(kept).state)
    }

    @Test
    fun `a project tells a record that is still to come from one that contradicts`() {
        val early = ledger(team.records).follow(team.records)
        team.admit(Gear(Person("Tang Tang")))
        val project = team.project("Settlement")
        assertEquals(ProtocolReason.SYNC_REQUIRED, reason { ledger(project.records, early).follow(project.records) })
        early.follow(team.records)
        assertEquals(project.records.state, ledger(project.records, early).follow(project.records).state)

        // The same place in the records, taken by another one.
        team.records.loseFrom(1)
        team.admit(Gear(Person("Zhou Yuan")))
        val other = ledger(team.records).follow(team.records)
        assertEquals(ProtocolReason.CHAIN_CONFLICT, reason { ledger(project.records, other).follow(project.records) })
    }

    @Test
    fun `every earlier state can be had again`() {
        val project = team.project("Settlement")
        repeat(150) { project.rename("Settlement $it") }
        val ledger = ledger(project.records, ledger(team.records).follow(team.records)).follow(project.records)
        for (seq in listOf(0, 1, 63, 64, 65, 127, 128, 150, 151)) {
            assertEquals(project.records.states[seq], ledger.stateAt(seq.toLong()), "$seq")
        }
        assertEquals(ProtocolReason.SYNC_REQUIRED, reason { ledger.stateAt(ledger.size) })
        assertNull(ledger.publicationOf("1-none", 1))
    }
}
