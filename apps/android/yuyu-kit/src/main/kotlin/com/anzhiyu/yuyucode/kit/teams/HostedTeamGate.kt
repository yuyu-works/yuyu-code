package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.util.concurrent.atomic.AtomicReference

/** One login. A failed request never replaces a previous decision. */
class HostedTeamGate {
    private var account: String? = null
    private var last: Long? = null
    private val first = AtomicReference<AccountHttpResponse?>()
    @Volatile private var update: AccountHttpResponse? = null
    val updateRequired get() = update != null

    fun begin(id: String?, now: Long, enabled: Boolean = YuyuBrand.HOSTED_TEAMS): Boolean {
        if (account != id) {
            account = id
            last = null
            first.set(null)
            update = null
        }
        if (!enabled || id == null || updateRequired || last?.let { now - it < 1_800_000L } == true) return false
        last = now
        return true
    }

    suspend fun read(origin: String, fetch: AccountHttpFetcher, access: suspend () -> String?): Boolean? {
        val login = object : TeamSignIn {
            override val isSignedIn = true
            override val session: YuyuAccount.Session? = null
            override suspend fun token(refused: String?) = if (refused == null) access() else null
        }
        var reply: AccountHttpResponse? = null
        val api = TeamApi(origin, AccountHttpFetcher { fetch.fetch(it).also { response -> reply = response } }, login)
        return try {
            api.teams()
            if (reply?.statusCode != 200) return null
            first.set(reply)
            true
        } catch (_: TeamCallException.UpdateRequired) {
            // Only a previously granted account may open its cache. Forward the result without polling again.
            update = reply
            null
        } catch (_: TeamCallException) {
            if (reply?.statusCode == 404) false else null
        }
    }

    /** Reuse the validated list once, only on this sign-in's first sync. */
    fun forSync(fetch: AccountHttpFetcher, withdrawn: () -> Unit) = AccountHttpFetcher { request ->
        val list = request.method == "GET" && request.url.endsWith("/api/v1/teams")
        val notice = update
        // A new invitation can arrive before a directory exists. Leave a preview already in use alone.
        if (notice != null && (list || request.url.endsWith("/api/v1/team-invites/preview"))) {
            notice
        } else if (list) {
            first.getAndSet(null) ?: fetch.fetch(request).also { if (it.statusCode == 404) withdrawn() }
        } else fetch.fetch(request)
    }

    companion object {
        fun acceptsInvite(signedIn: Boolean, isLink: Boolean) = YuyuBrand.HOSTED_TEAMS && (signedIn || isLink)

        /** Native links name a server by ID. The official service verifies that ID after sign-in. */
        fun inviteServer(invitation: TeamInvitation, active: ServerInstance): ServerInstance? =
            active.takeIf { it.isOfficial && (invitation.to !is InvitedTo.Address || invitation.isFrom(it)) }

        fun resumeDelay(last: Long?, now: Long, hasTeams: Boolean): Long {
            if (last == null) return 0L
            val elapsed = now - last
            if (!hasTeams) return if (elapsed < 1_800_000L) 60_000L else 0L
            return (60_000L - elapsed).coerceAtLeast(0L)
        }
    }
}
