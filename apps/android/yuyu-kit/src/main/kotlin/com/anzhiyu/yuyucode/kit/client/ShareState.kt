package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharingStatus
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.flow.MutableStateFlow

/** One computer's receipts. A viewer owns its choices, never the lifetime of a submitted write. */
internal class ShareState {
    val revision = MutableStateFlow(0L)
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
    ) {
        var sending = action != null
        var seenPending = false
    }

    private val writes = mutableMapOf<String, Write>()
    operator fun get(id: String) = writes[id]

    fun begin(id: String, action: Action, selected: ShareSession.Selection, unmatched: Boolean) {
        val next = (action as? Action.Access)?.level
        val widest = if (next == ShareAccess.PUBLIC || selected.access == ShareAccess.PRIVATE) next else null
        writes[id] = Write(action, requireNotNull(selected.target), selected.account,
            if (action == Action.Publish) null else widest ?: selected.access, unmatched)
    }

    fun finish(id: String, uncertain: Boolean) {
        val write = writes[id] ?: return
        if (!uncertain) {
            writes.remove(id)
        } else {
            write.sending = false
            status = status?.let { protect(it) }
        }
        revision.value++
    }

    // An old list can still contain the password, even without the host's unconfirmed flag.
    private fun protect(value: SharingStatus): SharingStatus {
        if (writes.isEmpty()) return value
        return value.copy(published = value.published.map { page ->
            val write = writes[page.id]
            if (write == null || write.sending || write.exposure == null) page
            else page.copy(unconfirmed = maxOf(write.exposure, page.unconfirmed ?: page.access))
        })
    }

    /** A refresh started after a lost reply can settle that write. A cached status cannot. */
    fun accept(value: SharingStatus, pushed: Long? = null, checked: String? = null): Boolean {
        if (pushed != null && pushed > 0 && pushed <= order) return false
        val place = value.place
        if (place != null && place < order) return false
        order = maxOf(order, pushed ?: 0L, place ?: 0L)
        event++
        val iterator = writes.iterator()
        while (iterator.hasNext()) {
            val (id, write) = iterator.next()
            val page = value.page(id)
            val hosted = write.target == SharingTarget.KETTU
            val account = if (hosted) value.kettu.account?.email else value.cloudflare?.accountId
            if (account == null || write.account != null && account != write.account ||
                hosted && value.kettu.unreached == true || page?.otherAccount == true ||
                page != null && page.target != write.target) continue
            if (write.action == Action.Publish) {
                // The host hides a first publish while sending it. In particular an empty list
                // or a replay of the unmatched entry the user just replaced proves nothing.
                val entry = value.unanswered?.firstOrNull { it.id == id }
                if (entry?.otherAccount == true) continue
                when {
                    entry != null && entry.unmatched != true -> write.seenPending = true
                    write.sending -> continue
                    page != null && checked == id -> iterator.remove()
                    entry?.unmatched == true && (write.seenPending || checked == id && !write.replacingUnmatched) ->
                        iterator.remove()
                    entry == null && checked == id && write.seenPending -> iterator.remove()
                }
            } else if (!write.sending && checked == id && page?.unconfirmed == null) {
                iterator.remove()
            }
        }
        // Another viewer or the computer itself may have started the change.
        for (page in value.published) {
            if (page.unconfirmed == null || page.target != SharingTarget.KETTU || page.id in writes) continue
            val owner = if (page.otherAccount) page.accountEmail else value.kettu.account?.email
            writes[page.id] = Write(null, page.target, owner, page.unconfirmed, false)
        }
        status = protect(value)
        return true
    }
}
