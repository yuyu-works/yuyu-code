package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.PublishedArtifact
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharePage.Control
import com.anzhiyu.yuyucode.kit.model.SharingFailureException
import com.anzhiyu.yuyucode.kit.model.SharingStatus
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Confined to the viewer's UI thread. Events and replies share one revision, even with the sheet closed. */
class ShareSession(private val id: String, private val client: HostClient) {
    data class Input(
        val head: Int?, val shown: Int?, val cloudEnabled: Boolean, val connection: Long?,
        val allowed: Boolean, val companyOff: Boolean,
    )

    enum class Availability { Loading, Ready, Unsupported, Forbidden, Failed, Unreached, Pending, CheckFailed }

    data class Selection(
        val page: PublishedArtifact?, val target: SharingTarget?, val account: String?, val access: ShareAccess,
        val version: Int?, val cloudEnabled: Boolean, val auto: Boolean, val closed: Boolean, val companyOff: Boolean,
    )

    data class ButtonId(val selection: Selection, val connection: Long?, val serial: Long)
    data class Snapshot(
        val id: ButtonId, val plan: SharePage, val failed: SharePage.Failure?, val availability: Availability,
    )

    private data class Attempt(val selection: Selection, val failure: SharePage.Failure, val connection: Long?)
    private val changes = MutableStateFlow(0L)
    val revision = changes.asStateFlow()
    private var serial = 0L
    private var event = 0L
    private var request = 0L
    private var read = Availability.Loading
    private var connection: Long? = null
    private var attempt: Attempt? = null
    private var checkFailed = false
    private var changed = false
    private var target: SharingTarget? = null
    private var choice = ShareAccess.PRIVATE

    var status: SharingStatus? = null
        private set
    var doing: Action? = null
        private set
    val page get() = status?.page(id)
    private val unanswered get() = status?.unanswered?.firstOrNull { it.id == id && page == null }
    val unmatched get() = unanswered?.unmatched == true
    val pending get() = unanswered != null && !unmatched
    val destinationChanged get() = changed
    private val needsCheck get() = checkFailed || pending || attempt?.failure?.error?.reason == "unconfirmed"

    private fun redraw() { changes.value++ }

    private fun clearFailure() {
        attempt = null
        checkFailed = false
        changed = false
        serial++
    }

    private fun account(target: SharingTarget?) = when (target) {
        SharingTarget.KETTU -> status?.kettu?.account?.email
        SharingTarget.CLOUDFLARE -> status?.cloudflare?.accountId
        else -> null
    }

    private fun selection(input: Input): Selection {
        val destination = page?.target ?: SharePage.destination(target, status, input.cloudEnabled)
        return Selection(
            page, destination, account(destination),
            page?.access ?: if (destination == SharingTarget.CLOUDFLARE) ShareAccess.PUBLIC else choice,
            if (page == null) input.shown ?: input.head else input.head,
            input.cloudEnabled, page?.target == SharingTarget.KETTU && status?.auto?.enabled == true,
            destination == SharingTarget.KETTU && status?.kettu?.offered == false, input.companyOff,
        )
    }

    fun receive(next: SharingStatus) {
        event++
        val wasPending = pending
        val wasUnmatched = unmatched
        val wasUnreachable = status?.kettu?.serviceUnavailable == true
        val previous = page
        val oldAccount = account(page?.target ?: target ?: SharingTarget.KETTU)
        status = next
        val last = attempt?.selection
        val unreachable = next.kettu.serviceUnavailable
        if (last != null && (last.page != page || last.account != account(last.target) ||
                (page == null && last.target != SharePage.destination(target, next, last.cloudEnabled)))) {
            clearFailure()
            changed = page == null
        } else if (wasUnmatched != unmatched) {
            clearFailure()
        } else if (doing == null && last != null && last.page == null && !unreachable &&
            (wasPending && !pending || wasUnreachable && last.target == SharingTarget.KETTU)
        ) {
            clearFailure()
        } else if (previous != page || oldAccount != account(page?.target ?: target ?: SharingTarget.KETTU) ||
            wasPending != pending || wasUnreachable != unreachable
        ) {
            serial++
        }
        if (page != null) changed = false
        redraw()
    }

    fun discardStaleFailure(input: Input) {
        val last = attempt ?: return
        if (!input.allowed || last.selection != selection(input) || last.connection != input.connection) {
            clearFailure()
            redraw()
        }
    }

    fun snapshot(input: Input, visitors: Int? = null): Snapshot {
        val current = selection(input)
        val button = ButtonId(current, input.connection, serial)
        val failed = attempt?.takeIf { it.selection == current && it.connection == input.connection }?.failure
        val service = status?.kettu
        val availability = when {
            !input.allowed -> Availability.Forbidden
            input.connection == null -> Availability.Failed
            input.connection != connection -> Availability.Loading
            read == Availability.CheckFailed && failed == null -> Availability.Failed
            read != Availability.Ready -> read
            pending -> Availability.Pending
            page == null && !input.companyOff && failed == null && input.cloudEnabled &&
                service?.account != null && !service.canShare && status?.cloudflare == null &&
                (service.offered == null || service.serviceUnavailable) -> Availability.Unreached
            else -> Availability.Ready
        }
        val plan = SharePage.plan(
            page, status, input.head, input.cloudEnabled, visitors, doing, failed, current.target,
            choice, unmatched, changed, checkFailed && failed != null, input.companyOff,
        )
        return Snapshot(button, plan, failed, availability)
    }

    suspend fun prefetch() {
        if (request != 0L || status != null) return
        val before = event
        val answer = client.sharingStatus()
        if (request == 0L && before == event) receive(answer)
    }

    /** An event may be the answer itself. A conflicting response cannot authorize a write. */
    private suspend fun load(turn: Long): Boolean {
        val before = event
        val result = client.refreshSharing()
        currentCoroutineContext().ensureActive()
        if (turn != request) return false
        if (event != before) return result == status
        receive(result)
        return true
    }

    suspend fun open(input: Input) {
        if (input.connection == null || !input.allowed) return
        val turn = ++request
        serial++
        connection = input.connection
        read = Availability.Loading
        discardStaleFailure(input)
        redraw()
        try {
            val supported = client.publishes()
            currentCoroutineContext().ensureActive()
            if (request != turn) return
            if (!supported) {
                clearFailure()
                read = Availability.Unsupported
                return
            }
            val loaded = load(turn)
            if (turn != request) return
            if (loaded && (attempt?.failure?.what == Action.Publish || checkFailed) &&
                (attempt?.selection?.target != SharingTarget.KETTU || status?.kettu?.unreached != true)
            ) clearFailure()
            read = if (loaded || status != null) Availability.Ready else Availability.Failed
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (turn != request) return
            read = when {
                e is HostRpcException && e.code == "forbidden" -> {
                    clearFailure()
                    Availability.Forbidden
                }
                checkFailed && attempt != null && !pending -> Availability.CheckFailed
                else -> Availability.Failed
            }
        } finally {
            redraw()
        }
    }

    fun close() {
        request++
        read = Availability.Loading
        choice = ShareAccess.PRIVATE
        target = null
        clearFailure()
        redraw()
    }

    fun select(next: SharingTarget) {
        if (doing != null || page != null || needsCheck) return
        target = next
        clearFailure()
        redraw()
    }

    fun select(next: ShareAccess) {
        if (doing != null || page != null || needsCheck) return
        choice = next
        clearFailure()
        redraw()
    }

    fun item(from: Snapshot, now: Input): SharePage.Item? {
        val current = snapshot(now)
        if (current.availability != Availability.Ready || current.id != from.id) return null
        return page?.let { current.plan.item(it) }
    }

    private fun permits(action: Action, from: Snapshot, now: Input): Boolean {
        val current = snapshot(now)
        if (current.availability != Availability.Ready || current.id != from.id) return false
        val selected = from.id.selection
        val plan = from.plan
        if (now.companyOff && action != Action.Unpublish) return false
        if (pending || checkFailed || page?.unconfirmed != null) return false
        return when (action) {
            Action.Publish -> page == null && selected.target != null && selected.version != null &&
                (plan.buttons == listOf(SharePage.Button.Publish) || from.failed?.what == action) &&
                (selected.target != SharingTarget.KETTU || status?.kettu?.serviceUnavailable != true)
            Action.Update -> plan.unpublish == Control.On && plan.open && now.head != null &&
                (plan.notice == SharePage.Notice.Newer || from.failed?.what == action)
            is Action.Access -> page != null && plan.accessChange(action.level, ended = true) != null
            Action.NewCode -> plan.levels == Control.On && plan.code
            Action.Unpublish -> plan.unpublish == Control.On
        }
    }

    suspend fun perform(action: Action, from: Snapshot, confirmed: Boolean = false, current: () -> Input) {
        if (doing != null || !permits(action, from, current())) return
        if (!confirmed && (action == Action.Unpublish || action == Action.Access(ShareAccess.PUBLIC))) return
        val retry = action == from.failed?.what
        val selected = from.id.selection
        if (retry && attempt?.selection != selected) return
        val turn = ++request
        doing = action
        changed = false
        redraw()
        try {
            if (retry && (action == Action.Publish || action == Action.Update)) {
                val verified = try {
                    load(turn)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (e is HostRpcException && e.code == "forbidden") {
                        clearFailure()
                        read = Availability.Forbidden
                        return
                    }
                    false
                }
                if (turn != request || attempt == null) return
                if (!verified || selected.target == SharingTarget.KETTU && status?.kettu?.unreached == true) {
                    checkFailed = true
                    return
                }
                if (unmatched) {
                    clearFailure()
                    return
                }
            }
            currentCoroutineContext().ensureActive()
            if (turn != request || !permits(action, from, current())) return
            attempt = null
            val before = event
            val result = when (action) {
                Action.Publish -> client.publish(id, selected.version!!, selected.access, selected.target!!)
                Action.Update -> client.updatePublished(id, selected.version!!, selected.target!!)
                is Action.Access -> client.setShareAccess(id, action.level)
                Action.NewCode -> client.newShareCode(id)
                Action.Unpublish -> client.unpublish(id, selected.target!!)
            }
            if (turn == request && before == event) receive(result)
            if (action == Action.Unpublish && turn == request) {
                choice = ShareAccess.PRIVATE
                target = null
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (turn != request || !permits(action, from, current())) return
            if (e is HostRpcException && e.code == "forbidden") {
                read = Availability.Forbidden
                return
            }
            val error = e as? SharingFailureException ?: SharingFailureException(
                if (action == Action.Publish) "unconfirmed" else "unavailable",
            )
            val prior = selected.page
            if (prior != null && prior.target == SharingTarget.KETTU && action != Action.Update &&
                error.unchanged != true && error.reason in setOf("network", "unavailable", "failed", "unconfirmed")
            ) {
                // The reply can be lost before sharing.changed reaches this phone.
                val next = (action as? Action.Access)?.level
                val widest = if (next == ShareAccess.PUBLIC || prior.access == ShareAccess.PRIVATE) next else null
                status?.let { value ->
                    receive(value.copy(published = value.published.map {
                        if (it.id == id) it.copy(unconfirmed = widest ?: prior.access) else it
                    }))
                }
            } else {
                attempt = Attempt(selected, SharePage.Failure(action, error), from.id.connection)
            }
        } finally {
            doing = null
            serial++
            redraw()
        }
    }
}
