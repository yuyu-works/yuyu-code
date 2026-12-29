package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.serialization.Serializable

/** A cursor into verified team records and unfinished recipients, never a grant of access. */
@Serializable
internal data class ProjectBackfill(val nextCommit: Int = 0, val pending: Set<String> = emptySet())

/** The service may already know about a suspension or revocation. It can only narrow eligibility. */
internal class DeliveryRoster(people: List<MemberRow>, devices: List<DeviceRow>) {
    private val accounts by lazy { people.groupBy { it.accountId } }
    private val listed by lazy { devices.groupBy { it.deviceId } }

    fun allows(id: String, device: ChainDevice): Boolean {
        val account = TeamIds.textOfHex(device.account)
        val row = listed[id]?.singleOrNull() ?: return false
        return accounts[account]?.singleOrNull()?.active == true && row.account == account &&
            row.kind == device.kind.toLong() && !row.revoked
    }
}

/** A replacement may have been approved by an administrator outside this project. */
internal class TeamProjectBackfill(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val store: TeamStore,
    private val login: YuyuAccount.Session,
    private val roster: DeliveryRoster,
) {
    private val me = TeamIds.hex(account)
    private val team = session.ledger!!
    private val members = team.state!!
    private val ownId = session.deviceId!!

    suspend fun run(wasRead: (String) -> Boolean) {
        val sender = members.devices[TeamSuite.hexEncode(ownId)] ?: return
        if (sender.account != me || !sender.personal() || session.saved.view.rekeyingSinceMs != null) return
        for (view in session.saved.view.projects) {
            val id = view.id
            if (!wasRead(id) || view.rekeyingSinceMs != null || id in session.saved.leavingProjects ||
                session.saved.stops.any { it.project == id }) continue
            val project = session.projects[id] ?: continue
            val state = project.state ?: continue
            if (state.recovering || !TeamChain.active(state, members, me)) continue
            val previous = session.saved.backfill[id] ?: ProjectBackfill()
            if (previous.nextCommit == team.entries.size && previous.pending.isEmpty()) continue
            if (!roster.allows(TeamIds.text(ownId), sender)) return
            try {
                deliver(id, project, previous)
            } catch (e: TeamCallException) {
                // A failed handoff is not evidence of a bad record or a missing project. Try again
                // after the next full read, observing the same request budget as the rest of sync.
                if (e.isEnough || e is TeamCallException.SignInNeeded) throw e
                if (e is TeamCallException.Unreachable) return
            }
        }
    }

    private fun ChainDevice.personal() = !revoked && kind in 1..TeamLedger.MAX_PERSONAL_KIND

    private fun discover(project: TeamLedger, previous: ProjectBackfill): ProjectBackfill {
        val pending = previous.pending.toMutableSet()
        val start = previous.nextCommit.takeIf { it in 0..team.entries.size } ?: 0
        for (index in start until team.entries.size) {
            val entry = team.entries[index].verified
            // Our approvals are handled by TeamUpkeep, and ordinary additional devices by their owner.
            if (entry.commit.signer.contentEquals(ownId)) continue
            for (op in entry.commit.ops) {
                if (op !is TeamOperation.DeviceAdd || op.kind !in 1..TeamLedger.MAX_PERSONAL_KIND) continue
                val who = op.account ?: continue
                if (entry.account?.contentEquals(who) == true) continue
                val person = TeamSuite.hexEncode(who)
                val grant = project.state!!.members[person] ?: continue
                // A new project grant always rotates. Only a pre-existing grant can have a gap.
                if (person != me && grant.since < entry.commit.seq) pending.add(TeamSuite.hexEncode(TeamSuite.deviceId(op.keys)))
            }
        }
        return ProjectBackfill(team.entries.size, pending)
    }

    private suspend fun deliver(id: String, project: TeamLedger, previous: ProjectBackfill) {
        val progress = discover(project, previous)
        // Discovery alone cannot settle a delivery. Persist the cursor even if the network fails.
        if (progress != previous) session.saved = session.saved.copy(backfill = session.saved.backfill + (id to progress))
        if (progress.pending.isEmpty()) return
        api.beforeDelivery(login)
        val state = project.state!!
        val batch = ArrayList<SealedKey>()
        val remaining = progress.pending.toMutableSet()
        val completed = HashSet<String>()
        for (hex in progress.pending) {
            val device = members.devices[hex]
            val grant = device?.let { state.members[it.account] }
            // Both ends must still belong to the same membership generations on both chains.
            if (device == null || !device.personal() || device.account == me || grant == null ||
                !TeamChain.active(state, members, device.account) || grant.since >= device.added) {
                remaining.remove(hex)
                completed.add(SavedTeam.handedName(id, TeamIds.textOfHex(hex)))
                continue
            }
            val recipient = TeamIds.textOfHex(hex)
            if (!roster.allows(recipient, device)) continue
            val name = SavedTeam.handedName(id, recipient)
            val sent = session.saved.handed[name].orEmpty()
            val first = maxOf(grant.epoch, state.members.getValue(me).epoch)
            // Rotations after enrollment already included this device. Missing local keys can
            // arrive later, independently of either chain advancing.
            var more = false
            for (epoch in project.epochBefore(device.added) downTo first) {
                if (epoch in sent) continue
                if (batch.size == TeamUpkeep.MAX_KEYS) {
                    more = true
                    break
                }
                val envelope = TeamUpkeep.seal(project, session.keys.of(id), recipient, device.keys(), epoch)
                if (envelope == null) more = true else batch.add(envelope)
            }
            if (!more) {
                remaining.remove(hex)
                completed.add(name)
            }
            if (batch.size == TeamUpkeep.MAX_KEYS) break
        }
        if (batch.isEmpty() && remaining == progress.pending) return
        if (batch.isNotEmpty()) {
            val place = TeamPlace(session.id, id)
            if (!matches(TeamPlace(session.id), team) || !matches(place, project)) return
            if (api.keyTasks(session.id).any { it.project == null || it.project == id }) return
            api.handOver(place, TeamIds.text(ownId), batch, login)
        }
        // Once a recipient is complete the cursor prevents rediscovery. Only partial batches
        // need a record of the exact epochs that have already been accepted.
        val handed = session.saved.handed.toMutableMap()
        for ((recipient, keys) in batch.groupBy { it.deviceId }) {
            val name = SavedTeam.handedName(id, recipient)
            if (name !in completed) handed[name] = handed[name].orEmpty() + keys.map { it.epoch!! }
        }
        handed.keys.removeAll(completed)
        session.saved = session.saved.copy(
            backfill = session.saved.backfill + (id to progress.copy(pending = remaining)),
            handed = handed,
        )
        if (batch.isNotEmpty()) session.save(store, account)
    }

    /** A concurrent update must be read and verified before sending a different batch. */
    private suspend fun matches(place: TeamPlace, ledger: TeamLedger): Boolean {
        val page = api.chain(place, ledger.size)
        return !page.hasMore && page.commits.isEmpty() && page.head == ledger.head
    }
}
