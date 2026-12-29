package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import java.io.File
import java.io.IOException

class TeamProjectBackfillTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val owner = Gear(Person("Owner"))
    private val admin = Gear(Person("Admin"))
    private val old = Gear(Person("Member"))
    private val team = world.team("Payments", owner)
    private lateinit var holder: WorldPhone
    private lateinit var replacement: WorldPhone
    private lateinit var project: WorldProject

    // Only a project colleague has the earlier keys. The admin who approved the new
    // phone has no access to this project and the member has no other device left.
    private fun replace(approvedHere: Boolean = false, colleagues: List<WorldPhone> = emptyList()) {
        holder = WorldPhone(world, Person("Colleague"), File(folder, "holder"))
        holder.identify(team)
        replacement = WorldPhone(world, old.person, File(folder, "replacement"))
        replacement.identify(team)
        team.admit(admin)
        team.promote(admin.person)
        team.admit(holder.gear)
        if (approvedHere) team.promote(holder.person)
        team.admit(old)
        project = team.project("Shared")
        project.place(holder.person)
        project.place(old.person)
        team.project("Other").place(holder.person)
        team.revoke(old)
        val peer = Gear(Person("Peer"))
        team.admit(peer)
        project.place(peer.person)
        for (colleague in colleagues) {
            colleague.identify(team)
            team.admit(colleague.gear)
            project.place(colleague.person)
        }
        team.admit(replacement.gear, by = if (approvedHere) holder.gear else admin)
    }

    private val expected get() = listOf(4L, 3L).map { Triple(project.id, it, replacement.gear.hex) }
    private val recipient get() = SavedTeam.handedName(project.id, TeamIds.text(replacement.gear.id))
    private fun stored() = SavedTeam.decode(holder.store.read(holder.person.account, team.id, TeamSession.STATE)!!)

    @Test
    fun aFourthSenderCanStillGiveTheMemberTheOlderKeys() = runTest { fourthSender(approvedHere = false) }

    @Test
    fun anApproverCanAlsoBeTheFourthSender() = runTest { fourthSender(approvedHere = true) }

    private suspend fun fourthSender(approvedHere: Boolean) {
        val colleagues = List(3) { WorldPhone(world, Person("Peer $it"), File(folder, "peer-$it")) }
        replace(approvedHere, colleagues)
        for (peer in colleagues) peer.app.refresh()
        val latest = Triple<String?, Long, String>(project.id, 7L, replacement.gear.hex)
        assertEquals(3, team.handedOver.count { it == latest })
        team.handedOver.clear()
        holder.app.refresh()
        val arrived = (6L downTo 3L).map { Triple(project.id, it, replacement.gear.hex) }
        assertEquals(arrived, team.handedOver.filter { it.first == project.id })
        assertEquals(3, team.senders.getValue(latest).size)
        assertTrue(holder.person.account !in team.senders.getValue(latest))
        repeat(4) {
            holder.restart()
            holder.app.refresh()
        }
        val attempts = world.asked.count { it.endsWith("/projects/${project.id}/envelopes") }
        assertEquals(3, stored().conflicts["$recipient/7"])
        assertTrue(7L !in stored().handed[recipient].orEmpty())
        holder.restart()
        holder.app.refresh()
        assertEquals(attempts, world.asked.count { it.endsWith("/projects/${project.id}/envelopes") })
        assertEquals(arrived, team.handedOver.filter { it.first == project.id })
        replacement.app.refresh()
        assertEquals((3L..7L).toSet(), replacement.keys(team)!!.of(project.id).keys)
        assertTrue(world.alarms.isEmpty())

        val target = "/projects/${project.id}/envelopes"
        fun posts() = world.asked.count { it.endsWith(target) }
        val me = TeamIds.text(holder.gear.id)
        if (approvedHere) {
            // A failed delivery still blocks removal. A verified full slot does not.
            world.instead = { if (it.endsWith(target)) TeamWorld.tooMany(30) else null }
            assertEquals(TeamTrouble.TOO_OFTEN, holder.app.revoke(team.id, me))
            assertEquals(attempts + 1, posts())
            assertTrue(!team.isRevoked(holder.gear))
            world.now += 60_000
            world.instead = { if (it == "/teams/${team.id}/chain") throw IOException("Offline") else null }
            assertEquals(TeamTrouble.UNREACHABLE, holder.app.revoke(team.id, me))
            assertEquals(attempts + 2, posts())
            assertEquals(3, stored().conflicts["$recipient/7"])
            assertTrue(7L !in stored().handed[recipient].orEmpty())
            holder.restart()
            world.instead = { null }
            holder.app.refresh()
            assertEquals(attempts + 2, posts())
            assertEquals(null, holder.app.revoke(team.id, me))
            assertTrue(team.isRevoked(holder.gear))
            assertEquals(attempts + 3, posts())
            assertTrue(holder.person.account !in team.senders.getValue(latest))
        } else {
            val preview = holder.app.checkLeave(team.id) as TeamLeave.Confirmation
            assertEquals(attempts, posts())
            world.instead = { if (it.endsWith(target)) throw IOException("Offline") else null }
            assertEquals(TeamLeave.Blocked(TeamTrouble.UNREACHABLE), holder.app.confirmLeave(preview))
            assertEquals(attempts + 1, posts())
            assertTrue(world.asked.none { it.endsWith("/leave/confirm") })
            world.instead = { null }
            team.senders.getValue(latest).clear()
            val again = holder.app.checkLeave(team.id) as TeamLeave.Confirmation
            assertEquals(TeamLeave.Left(false), holder.app.confirmLeave(again))
            assertEquals(attempts + 2, posts())
            assertTrue(holder.person.account in team.senders.getValue(latest))
        }
    }

    @ParameterizedTest
    @ValueSource(strings = ["leave", "signInAgain", "revoke"])
    fun leavingResumesFullSlotsAfterTheLoginWindowRefills(action: String) = runTest {
        val peers = List(10) { WorldPhone(world, Person("Peer $it"), File(folder, "peer-$it")) }
        replace(colleagues = peers)
        team.demand("restore")
        holder.app.refresh()
        team.tasks.clear()
        // Model a previous run in which each of twelve generations filled up.
        val epochs = 3L..14L
        val full = epochs.associate { "$recipient/$it" to 3 }
        for (epoch in epochs) {
            team.senders[Triple(project.id, epoch, replacement.gear.hex)] =
                peers.take(3).mapTo(mutableSetOf()) { it.person.account }
        }
        holder.store.write(holder.person.account, team.id, TeamSession.STATE, stored().copy(conflicts = full).encoded())
        holder.restart()
        holder.app.load()
        world.asked.clear()
        suspend fun leave() = holder.app.confirmLeave(holder.app.checkLeave(team.id) as TeamLeave.Confirmation)
        suspend fun revoke() = holder.app.revoke(team.id, TeamIds.text(holder.gear.id))
        fun posts() = world.asked.count { it.endsWith("/projects/${project.id}/envelopes") }
        if (action == "revoke") {
            assertEquals(TeamTrouble.TOO_OFTEN, revoke())
            assertTrue(!team.isRevoked(holder.gear))
        } else assertEquals(TeamLeave.Blocked(TeamTrouble.TOO_OFTEN), leave())
        assertTrue(posts() in 1..11)
        assertEquals(full, stored().conflicts)
        assertTrue(stored().handed[recipient].isNullOrEmpty())
        assertTrue(world.asked.none { it.endsWith("/leave/confirm") })
        assertTrue(world.asked.size <= 120)
        if (action == "signInAgain") {
            // Even the same account must start a new pass when the login changes.
            holder.signIn.session = YuyuAccount.Session(1)
            world.asked.clear()
            world.now += 61_000
            assertEquals(TeamLeave.Blocked(TeamTrouble.TOO_OFTEN), leave())
        }
        // A generation not reached in the first window can still be delivered.
        val last = Triple(project.id, epochs.last, replacement.gear.hex)
        team.senders.getValue(last).clear()
        world.now += 61_000
        if (action == "revoke") {
            assertEquals(null, revoke())
            assertTrue(team.isRevoked(holder.gear))
        } else {
            assertEquals(TeamLeave.Left(false), leave())
            assertEquals(1, world.asked.count { it.endsWith("/leave/confirm") })
        }
        assertTrue(holder.person.account in team.senders.getValue(last))
        assertEquals(12, posts())
    }

    @ParameterizedTest
    @ValueSource(strings = ["revoke", "team", "project"])
    fun retryingFullSlotsDoesNotReadUnrelatedProjectsDuringDeparture(action: String) = runTest {
        replace(approvedHere = action == "revoke")
        holder.app.refresh()
        val before = stored()
        val slot = "$recipient/4"
        val full = before.copy(conflicts = mapOf(slot to 3), handed = before.handed - recipient)
        holder.store.write(holder.person.account, team.id, TeamSession.STATE, full.encoded())
        holder.restart()
        holder.app.load()
        world.asked.clear()
        if (action == "revoke") {
            assertEquals(null, holder.app.revoke(team.id, TeamIds.text(holder.gear.id)))
            assertTrue(team.isRevoked(holder.gear))
        } else {
            val preview = holder.app.checkLeave(team.id, project.id.takeIf { action == "project" }) as TeamLeave.Confirmation
            assertEquals(TeamLeave.Left(false), holder.app.confirmLeave(preview))
        }
        assertTrue(world.asked.any { it.endsWith("/projects/${project.id}/envelopes") })
        assertTrue(world.asked.none { "/projects/" in it && "/projects/${project.id}/" !in it })
        assertTrue(world.asked.none { it.endsWith("/resources") })
    }

    @Test
    fun retryingFullSlotsKeepsReadsInsideTheWindowAndRechecksTasksBeforeLeaving() = runTest {
        replace()
        holder.app.refresh()
        val before = stored()
        val waiting = before.copy(conflicts = mapOf("$recipient/4" to 3), handed = before.handed - recipient)
        holder.store.write(holder.person.account, team.id, TeamSession.STATE, waiting.encoded())
        holder.restart()
        holder.app.load()
        world.asked.clear()
        suspend fun leave() = holder.app.confirmLeave(holder.app.checkLeave(team.id) as TeamLeave.Confirmation)
        repeat(118) { holder.app.checkLeave(team.id) }
        assertEquals(TeamLeave.Blocked(TeamTrouble.TOO_OFTEN), leave())
        assertTrue(world.asked.size <= 120)

        world.now += 61_000
        world.instead = { path ->
            when {
                path.endsWith("/envelopes") -> TeamWorld.refusal(409, TeamCallException.CONFLICT)
                path.endsWith("/leave/confirm") -> TeamWorld.tooMany()
                else -> null
            }
        }
        assertEquals(TeamLeave.Blocked(TeamTrouble.TOO_OFTEN), leave())
        assertEquals(1, world.asked.count { it.endsWith("/leave/confirm") })
        world.now += 61_000
        team.demand("restore", project)
        world.instead = { null }
        assertEquals(TeamLeave.Blocked(TeamTrouble.REKEYING), leave())
        assertEquals(1, world.asked.count { it.endsWith("/leave/confirm") })
        assertEquals(1, world.asked.count { it.endsWith("/envelopes") })
    }

    @Test
    fun retryingAFullSlotDoesNotSkipOrdinaryApprovalsInNewProjects() = runTest {
        replace(approvedHere = true)
        holder.app.refresh()
        val before = stored()
        val waiting = before.copy(conflicts = mapOf("$recipient/4" to 3), handed = before.handed - recipient)
        holder.store.write(holder.person.account, team.id, TeamSession.STATE, waiting.encoded())
        // An ordinary approval also needs keys from a project first granted since the last reading.
        val recent = team.project("Recent")
        recent.place(holder.person)
        val newPhone = Gear(holder.person)
        team.add(newPhone, by = holder.gear, withKeys = false)
        holder.restart()
        holder.app.load()
        world.asked.clear()
        assertEquals(null, holder.app.revoke(team.id, TeamIds.text(holder.gear.id)))
        assertTrue(team.handedOver.any { it.first == recent.id && it.third == newPhone.hex })
        assertTrue(team.isRevoked(holder.gear))
        assertTrue(world.asked.none { it.endsWith("/resources") })
    }

    @Test
    fun aSplitBatchSavesTheAcceptedPartBeforeTheNextRequest() = runTest {
        replace()
        var calls = 0
        world.instead = { path ->
            if (!path.endsWith("/envelopes")) null else when (++calls) {
                1 -> TeamWorld.refusal(409, TeamCallException.CONFLICT)
                3 -> {
                    assertEquals(setOf(4L), stored().handed[recipient])
                    throw IOException("Interrupted")
                }
                else -> null
            }
        }
        holder.app.refresh()
        assertEquals(expected.take(1), team.handedOver)
        holder.restart()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
        assertEquals(4, calls)
    }

    @Test
    fun aConflictRechecksBothDirectoryStatusesBeforeSplitting() = runTest {
        replace()
        var attempts = 0
        world.instead = { path ->
            if (!path.endsWith("/envelopes")) null else when (++attempts) {
                1 -> {
                    world.disabledAccount = old.person.account
                    TeamWorld.refusal(409, TeamCallException.CONFLICT)
                }
                2 -> {
                    world.revokedDevice = holder.gear.hex
                    TeamWorld.refusal(409, TeamCallException.CONFLICT)
                }
                else -> null
            }
        }
        holder.app.refresh()
        assertEquals(1, attempts)
        world.disabledAccount = null
        holder.app.refresh()
        assertEquals(2, attempts)
        assertTrue(team.handedOver.isEmpty())
        world.revokedDevice = null
        holder.restart()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun aConflictDoesNotBypassANewRotationTask() = runTest {
        replace()
        var calls = 0
        world.instead = { path ->
            if (path.endsWith("/envelopes") && ++calls == 1) {
                team.demand("restore", project)
                TeamWorld.refusal(409, TeamCallException.CONFLICT)
            } else null
        }
        holder.app.refresh()
        assertEquals(1, calls)
        assertTrue(team.handedOver.isEmpty())
        team.tasks.clear()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun aSingleBadCachedEpochIsFetchedAgainWithoutBlockingOtherEpochs() = runTest {
        replace()
        team.demand("restore", project)
        holder.app.refresh()
        val keys = holder.keys(team)!!
        holder.store.saveKeys(holder.person.account, team.id, keys.with(project.id, mapOf(4L to ByteArray(32))))
        val missing = project.records.envelopes.remove(4L to holder.gear.hex)!!
        team.tasks.clear()
        holder.restart()
        holder.app.refresh()
        assertEquals(expected.drop(1), team.handedOver)
        project.records.envelopes[4L to holder.gear.hex] = missing
        holder.restart()
        holder.app.refresh()
        assertEquals(expected.reversed(), team.handedOver)
    }

    @Test
    fun aPeerWaitsForProjectWritesToResume() = runTest { pauseAndResume(approvedHere = false) }

    @Test
    fun theApproverRechecksAProjectBeforeAnImmediateHandoff() = runTest {
        replace(approvedHere = true)
        team.demand("restore", project)
        val destination = "/projects/${project.id}/envelopes"
        holder.app.refresh()
        assertTrue(world.asked.none { it.endsWith(destination) })
        team.tasks.clear()
        world.disabledAccount = old.person.account
        holder.app.tend(team.id)
        assertTrue(world.asked.none { it.endsWith(destination) })
        world.disabledAccount = null
        project.remove(old.person)
        holder.app.tend(team.id)
        assertTrue(world.asked.none { it.endsWith(destination) })
        assertTrue(team.handedOver.none { it.first == project.id })
    }

    @Test
    fun theApproverAlsoWaitsForProjectWritesToResume() = runTest { pauseAndResume(approvedHere = true) }

    private suspend fun pauseAndResume(approvedHere: Boolean) {
        replace(approvedHere)
        // An unanchored revocation marks the grant signed by the retired lead device.
        val spare = Gear(owner.person)
        team.add(spare, by = owner)
        val newcomer = Gear(Person("Newcomer"))
        team.admit(newcomer)
        project.place(newcomer.person, by = spare)
        team.revoke(spare)
        holder.app.refresh()
        assertTrue(team.handedOver.none { it.first == project.id })
        if (approvedHere) {
            assertEquals(TeamTrouble.STOPPED, holder.app.revoke(team.id, TeamIds.text(holder.gear.id)))
            assertTrue(team.handedOver.none { it.first == project.id })
        }
        holder.restart()
        project.remove(newcomer.person)
        holder.app.refresh()
        assertEquals(expected, team.handedOver.filter { it.first == project.id && it.third == replacement.gear.hex })
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun aProjectMemberDeliversOnlyEligibleGenerationsOnce() = runTest {
        replace()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
        replacement.app.refresh()
        val keys = replacement.keys(team)!!.of(project.id)
        assertEquals(setOf(3L, 4L), keys.keys)
        for ((epoch, key) in keys) assertTrue(key.contentEquals(project.records.keys.getValue(epoch)))
        world.asked.clear()
        holder.app.refresh()
        holder.restart()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun aLaterRotationAlreadyCoversTheNewDevice() = runTest {
        replace()
        val next = Gear(Person("Another member"))
        team.admit(next)
        project.place(next.person)
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
        replacement.app.refresh()
        assertEquals(setOf(3L, 4L, 5L), replacement.keys(team)!!.of(project.id).keys)
    }

    @Test
    fun aRotationAndNetworkFailuresDeferDeliveryUntilAFreshRead() = runTest {
        replace()
        team.demand("restore", project)
        holder.app.refresh()
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        team.tasks.clear()
        world.instead = { if (it.endsWith("/envelopes")) throw IOException("Offline") else null }
        holder.app.refresh()
        world.instead = { if (it.endsWith("/envelopes")) TeamWorld.refusal(429, "rate_limited") else null }
        holder.restart()
        holder.app.refresh()
        assertEquals(2, world.asked.count { it.endsWith("/envelopes") })
        assertTrue(team.handedOver.isEmpty())
        world.now += 120_000
        world.instead = { null }
        holder.restart()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun aLimitOnTheRequestListDoesNotPreventDelivery() = runTest {
        replace()
        val requests = "/teams/${team.id}/devices/requests"
        world.instead = { if (it.endsWith(requests)) TeamWorld.tooMany(90) else null }
        repeat(2) {
            holder.app.refresh()
            assertEquals("Shared", holder.view(team).projects.single { it.id == project.id }.name)
        }
        assertEquals(1, world.asked.count { it.endsWith(requests) })
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun aDeliveryLimitLeavesTheProjectReadableDuringManualRefresh() = runTest {
        replace()
        val destination = "/projects/${project.id}/envelopes"
        world.instead = { path -> if (path.endsWith(destination)) TeamWorld.tooMany(90) else null }
        repeat(2) {
            holder.app.refresh()
            assertEquals("Shared", holder.view(team).projects.single { it.id == project.id }.name)
        }
        assertEquals(1, world.asked.count { it.endsWith(destination) })
        assertTrue(team.handedOver.isEmpty())
        world.now += 90_000
        world.instead = { null }
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun aKeyTaskLimitStillLetsThePhoneReadButNeverHandOverKeys() = runTest {
        replace()
        world.instead = { if (it.endsWith("/rekey")) TeamWorld.tooMany(90) else null }
        repeat(2) {
            holder.app.refresh()
            assertEquals("Shared", holder.view(team).projects.single { it.id == project.id }.name)
        }
        assertEquals(1, world.asked.count { it.endsWith("/rekey") })
        assertTrue(world.asked.any { it.endsWith("/projects/${project.id}/resources") })
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        world.now += 90_000
        world.instead = { null }
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun theApproverWaitsForKeyTasksBeforeHandingOverEarlierTeamKeys() = runTest {
        replace(approvedHere = true)
        world.instead = { if (it.endsWith("/rekey")) TeamWorld.tooMany(90) else null }
        holder.app.refresh()
        holder.app.tend(team.id)
        assertEquals(1, world.asked.count { it.endsWith("/rekey") })
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        world.now += 90_000
        world.instead = { null }
        holder.app.tend(team.id)
        assertTrue(team.handedOver.any { it.first == null && it.third == replacement.gear.hex })
        assertEquals(expected, team.handedOver.filter { it.first == project.id })
    }

    @Test
    fun aRateLimitOnTheFinalReadDefersTheWriteForTheRequestedTime() = runTest {
        replace()
        var reads = 0
        world.instead = { if (it.endsWith("/rekey") && ++reads == 2) TeamWorld.tooMany(90) else null }
        holder.app.refresh()
        assertEquals(2, reads)
        world.now += 89_000
        holder.app.refresh()
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        world.now += 1_000
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun directoryStatusOnlyNarrowsTheSignedMembership() = runTest {
        replace()
        world.disabledAccount = old.person.account
        holder.app.refresh()
        world.disabledAccount = null
        world.revokedDevice = replacement.gear.hex
        holder.app.refresh()
        world.revokedDevice = holder.gear.hex
        holder.app.refresh()
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        world.revokedDevice = null
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun missingOlderKeysAreRetriedWithoutResendingTheNewest() = runTest {
        replace()
        val earlier = 3L to holder.gear.hex
        val missing = project.records.envelopes.remove(earlier)!!
        holder.app.refresh()
        assertEquals(expected.take(1), team.handedOver)
        holder.restart()
        project.records.envelopes[earlier] = missing
        holder.app.refresh()
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
    }

    @Test
    fun aLostReplyCanBeSettledByAnAlreadyStoredBatch() = runTest {
        replace()
        world.losesAnswer = { _, path -> path.endsWith("/envelopes") }
        holder.app.refresh()
        assertEquals(expected, team.handedOver)
        world.losesAnswer = { _, _ -> false }
        world.instead = { if (it.endsWith("/envelopes")) TeamWorld.answer { put("stored", 0) } else null }
        holder.restart()
        holder.app.refresh()
        holder.restart()
        holder.app.refresh()
        assertEquals(2, world.asked.count { it.endsWith("/envelopes") })
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun aNewHeadBeforeDeliveryDefersTheBatchAndHonorsRevocation() = runTest {
        replace()
        // The initial read is paginated. Only a request beyond the last record checks freshness.
        val afterLast = "/teams/${team.id}/chain/from/${team.records.seq}"
        var revoked = false
        world.waits = { _, path ->
            if (path == afterLast && !revoked) {
                team.revoke(replacement.gear)
                revoked = true
            }
        }
        holder.app.refresh()
        assertTrue(revoked)
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        holder.restart()
        holder.app.refresh()
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun changingLoginDuringTheFinalCheckCancelsTheWrite() = runTest {
        replace()
        var checks = 0
        world.waits = { _, path ->
            if (path.endsWith("/rekey") && ++checks == 2) holder.signIn.session = YuyuAccount.Session(1)
        }
        holder.app.refresh()
        assertEquals(2, checks)
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
    }

    @Test
    fun aPendingTransferDoesNotOutliveTheProjectGrant() = runTest {
        replace()
        world.instead = { if (it.endsWith("/envelopes")) throw IOException("Offline") else null }
        holder.app.refresh()
        assertEquals(1, world.asked.count { it.endsWith("/envelopes") })
        world.asked.clear()
        world.instead = { null }
        project.remove(old.person)
        project.place(old.person)
        holder.restart()
        holder.app.refresh()
        assertTrue(world.asked.none { it.endsWith("/envelopes") })
        replacement.app.refresh()
        assertEquals(setOf(6L), replacement.keys(team)!!.of(project.id).keys)
        assertTrue(world.alarms.isEmpty())
    }
}
