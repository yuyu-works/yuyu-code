package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.PublishedArtifact
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharingStatus
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.flow.MutableStateFlow

/** Only first publishes outlive the client. They have no previous page, link or access code. */
class PendingPublishes internal constructor() {
    internal val writes = mutableMapOf<String, ShareState.Write>()
    internal val revision = MutableStateFlow(0L)
}

/** One computer's receipts. A viewer owns its choices, never the lifetime of a submitted write. */
internal class ShareState(private val publishes: PendingPublishes) {
    val revision = publishes.revision
    var status: SharingStatus? = null
        private set
    var event = 0L
        private set
    private var order = 0L

    class Write(
        val action: Action?,
        val target: SharingTarget,
        val account: String?,
        val exposure: ShareAccess?,
        val replacingUnmatched: Boolean,
        private val previous: PublishedArtifact? = null,
    ) {
        var sending = action != null
        private var seenUnanswered = false
        private var pendingAt: Long? = null
        private var version = previous?.version ?: 0
        private var publishedAt = previous?.publishedAt ?: 0.0

        fun settled(id: String, value: SharingStatus, event: Long, checkedAt: Long?): Boolean {
            val page = value.page(id)
            val hosted = target == SharingTarget.KETTU
            val owner = if (hosted) value.kettu.account?.email else value.cloudflare?.accountId
            if (owner == null || account != null && owner != account ||
                hosted && value.kettu.unreached == true || page?.otherAccount == true ||
                page != null && page.target != target) return false
            val checked = !sending && checkedAt != null
            if (action == Action.Publish) {
                // An empty list or a replay of the unmatched entry we replaced proves nothing.
                val entry = value.unanswered?.firstOrNull { it.id == id }
                if (entry?.otherAccount == true) return false
                if (entry != null && entry.unmatched != true) {
                    seenUnanswered = true
                    return false
                }
                if (sending) return false
                return checked && (page != null || seenUnanswered) ||
                    entry?.unmatched == true && (seenUnanswered || checked && !replacingUnmatched)
            }
            if (previous == null || !hosted) return checked && page?.unconfirmed == null
            if (page == null) return checked && action == Action.Unpublish
            if (!checked && page.unconfirmed == null) return false
            if (page.url != previous.url || page.version < version || page.publishedAt < publishedAt) {
                return false
            }
            version = page.version
            publishedAt = page.publishedAt
            if (page.unconfirmed != null) {
                // A push or prefetch can witness the change, even while its reply is outstanding.
                pendingAt = event
                return false
            }
            // Older computers skip busy pages. Even a newer upload can still carry the old code.
            // Only a read started after the marker can confirm that the computer cleared it.
            return pendingAt?.let { checkedAt != null && it <= checkedAt } == true || page.access != previous.access ||
                !page.code.isNullOrBlank() && page.code != previous.code
        }
    }

    private val changes = mutableMapOf<String, Write>()
    operator fun get(id: String) = publishes.writes[id] ?: changes[id]

    fun begin(id: String, action: Action, selected: ShareSession.Selection, unmatched: Boolean) {
        val target = requireNotNull(selected.target)
        if (action == Action.Publish) {
            publishes.writes[id] = Write(action, target, selected.account, null, unmatched)
            return
        }
        val next = (action as? Action.Access)?.level
        val widest = if (next == ShareAccess.PUBLIC || selected.access == ShareAccess.PRIVATE) next else null
        changes[id] = Write(action, target, selected.account, widest ?: selected.access, unmatched, selected.page)
    }

    fun finish(id: String, uncertain: Boolean) {
        val write = get(id) ?: return
        if (!uncertain) {
            if (write.action == Action.Publish) publishes.writes.remove(id) else changes.remove(id)
        } else {
            write.sending = false
            status = status?.let { protect(it) }
        }
        revision.value++
    }

    // An old list can still contain the password, even without the host's unconfirmed flag.
    private fun protect(value: SharingStatus): SharingStatus {
        if (changes.isEmpty()) return value
        return value.copy(published = value.published.map { page ->
            val write = changes[page.id]
            if (write == null || write.sending || write.exposure == null) page
            else page.copy(unconfirmed = maxOf(write.exposure, page.unconfirmed ?: page.access))
        })
    }

    /** A refresh started after a lost reply can settle that write. A cached status cannot. */
    fun accept(value: SharingStatus, pushed: Long?, viewer: String, checkedAt: Long?): Boolean {
        if (pushed != null && pushed > 0 && pushed <= order) return false
        val place = value.place
        if (place != null && place < order) return false
        order = maxOf(order, pushed ?: 0L, place ?: 0L)
        event++
        for (writes in listOf(publishes.writes, changes)) {
            writes.entries.removeAll { (id, write) ->
                write.settled(id, value, event, checkedAt.takeIf { id == viewer })
            }
        }
        // Another viewer or the computer itself may have started the change.
        for (page in value.published) {
            if (page.unconfirmed == null || page.target != SharingTarget.KETTU || get(page.id) != null) continue
            val owner = if (page.otherAccount) page.accountEmail else value.kettu.account?.email
            changes[page.id] = Write(null, page.target, owner, page.unconfirmed, false)
        }
        status = protect(value)
        return true
    }
}
