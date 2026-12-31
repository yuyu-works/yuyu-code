package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.YuyuAccount

/** The service rolls back the entire batch if one device and epoch have no sender slots left. */
internal class TeamKeyDelivery(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val store: TeamStore,
    private val login: YuyuAccount.Session,
    private val place: TeamPlace,
    private val roster: DeliveryRoster?,
    private val reserveForProject: Boolean = false,
    private val deferFailedPost: Boolean = false,
) {
    private fun slot(device: String, epoch: Long) = "${SavedTeam.handedName(place.project, device)}/$epoch"

    fun deferred(device: String, epoch: Long): Boolean =
        (session.saved.conflicts[slot(device, epoch)] ?: 0) >= MAX_CONFLICTS

    // A team batch can split repeatedly. Preserve one project retry, including a
    // fresh roster (two reads), both chain heads, the task list and the post.
    private fun hasRoom(requests: Int): Boolean =
        !reserveForProject || (api.requestsLeft ?: Int.MAX_VALUE) >= requests + PROJECT_RETRY

    /** False leaves the unacknowledged items pending. Only a successful receipt advances handed. */
    suspend fun send(batch: List<SealedKey>, split: Boolean = false): Boolean {
        val retry = split || batch.any { slot(it.deviceId, it.epoch!!) in session.saved.conflicts }
        if (!hasRoom(if (retry) TEAM_RETRY else 3)) return false
        // Immediate approvals can run outside a refresh, even while key tasks are unavailable.
        verify(batch, refreshRoster = retry)
        try {
            api.handOver(place, TeamIds.text(session.deviceId!!), batch, login)
        } catch (e: TeamCallException.Unreachable) {
            // Only this post lost its receipt. Never defer a failed eligibility read or a departure.
            if (!deferFailedPost) throw e
            return false
        } catch (e: TeamCallException.Refused) {
            if (e.status != 409 || e.code != TeamCallException.CONFLICT) {
                if (!deferFailedPost || e.isRestoring || e.code == TeamCallException.DEVICE_NOT_ALLOWED ||
                    e.code == TeamCallException.REAUTH_REQUIRED) throw e
                return false
            }
            if (batch.size > 1) {
                val middle = batch.size / 2
                val first = send(batch.subList(0, middle), split = true)
                val second = send(batch.subList(middle, batch.size), split = true)
                return first && second
            }
            // A change of authority also yields a conflict. Never count it against this recipient.
            if (!hasRoom(TEAM_RETRY - 1)) return false
            verify(batch, refreshRoster = true)
            // A user-initiated retry of a full slot is neither a new failure nor our receipt.
            if (batch.single().let { deferred(it.deviceId, it.epoch!!) }) return false
            val key = batch.single().let { slot(it.deviceId, it.epoch!!) }
            val conflicts = session.saved.conflicts
            session.saved = session.saved.copy(conflicts = conflicts + (key to ((conflicts[key] ?: 0) + 1)))
            session.save(store, account)
            return false
        }

        val handed = session.saved.handed.toMutableMap()
        for ((recipient, keys) in batch.groupBy { it.deviceId }) {
            val name = SavedTeam.handedName(place.project, recipient)
            handed[name] = handed[name].orEmpty() + keys.map { it.epoch!! }
        }
        session.saved = session.saved.copy(
            handed = handed,
            conflicts = session.saved.conflicts - batch.map { slot(it.deviceId, it.epoch!!) },
        )
        // The next half can fail, be cancelled, or have no request budget left.
        session.save(store, account)
        return true
    }

    private suspend fun verify(batch: List<SealedKey>, refreshRoster: Boolean) {
        api.beforeDelivery(login)
        // An immediate handoff has no directory read of its own. A split needs a new one.
        val current = if (roster != null && !refreshRoster) roster else DeliveryRoster(api.members(session.id), api.devices(session.id))
        val devices = session.ledger!!.state!!.devices
        fun allowed(id: String) = devices[TeamIds.hex(id)]?.let { current.allows(id, it) } == true
        if (!allowed(TeamIds.text(session.deviceId!!)) || batch.any { !allowed(it.deviceId) }) {
            throw TeamCallException.Refused(409, TeamCallException.CONFLICT)
        }
        if (!matches(null) || (place.project != null && !matches(place.project))) {
            throw TeamCallException.Refused(409, TeamCallException.CONFLICT)
        }
        if (api.keyTasks(session.id).any { it.project == null || it.project == place.project }) {
            throw TeamCallException.Refused(409, TeamCallException.REKEY_PENDING)
        }
        api.beforeDelivery(login)
    }

    private suspend fun matches(project: String?): Boolean {
        val ledger = session.ledgerOf(project) ?: return false
        val page = api.chain(TeamPlace(session.id, project), ledger.size)
        return !page.hasMore && page.commits.isEmpty() && page.head == ledger.head
    }

    companion object {
        /** Members, devices, team head, task list and submission. */
        const val TEAM_RETRY = 5
        private const val PROJECT_RETRY = TEAM_RETRY + 1
        private const val MAX_CONFLICTS = 3

        fun deferredSlots(saved: SavedTeam, project: String? = null) = saved.conflicts.filter { (slot, count) ->
            count >= MAX_CONFLICTS && (project == null || slot.startsWith("$project/"))
        }.keys
    }
}
