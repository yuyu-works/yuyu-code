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
) {
    private fun slot(device: String, epoch: Long) = "${SavedTeam.handedName(place.project, device)}/$epoch"

    fun deferred(device: String, epoch: Long): Boolean =
        (session.saved.conflicts[slot(device, epoch)] ?: 0) >= MAX_CONFLICTS

    /** False leaves the unacknowledged items pending. Only a successful receipt advances handed. */
    suspend fun send(batch: List<SealedKey>, recheck: Boolean): Boolean {
        if (recheck || batch.any { slot(it.deviceId, it.epoch!!) in session.saved.conflicts }) verify()
        try {
            api.handOver(place, TeamIds.text(session.deviceId!!), batch, login)
        } catch (e: TeamCallException.Refused) {
            if (e.status != 409 || e.code != TeamCallException.CONFLICT) throw e
            if (batch.size > 1) {
                val middle = batch.size / 2
                val first = send(batch.subList(0, middle), recheck = true)
                val second = send(batch.subList(middle, batch.size), recheck = true)
                return first && second
            }
            // A change of authority also yields a conflict. Never count it against this recipient.
            verify()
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

    private suspend fun verify() {
        api.beforeDelivery(login)
        if (!matches(null) || (place.project != null && !matches(place.project)) ||
            api.keyTasks(session.id).any { it.project == null || it.project == place.project }
        ) throw TeamCallException.Refused(409, TeamCallException.CONFLICT)
    }

    private suspend fun matches(project: String?): Boolean {
        val ledger = session.ledgerOf(project) ?: return false
        val page = api.chain(TeamPlace(session.id, project), ledger.size)
        return !page.hasMore && page.commits.isEmpty() && page.head == ledger.head
    }

    private companion object {
        const val MAX_CONFLICTS = 3
    }
}
