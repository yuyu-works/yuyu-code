package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer

/** Only the computer's directory can identify the server shown for a grant. */
internal data class BotSshTarget(
    val computerId: String,
    val serverId: String,
    val name: String,
    val username: String,
    val host: String,
    val port: Int,
)

internal fun ManagedSshServer.botSshTarget(computerId: String?): BotSshTarget? {
    val label = name?.takeIf { it.isNotBlank() } ?: alias
    if (computerId.isNullOrBlank() || deletedAt != null || id.isBlank() || label.isBlank() ||
        host.isBlank() || port !in 1..65535
    ) return null
    return BotSshTarget(computerId, id, label, username, host, port)
}

internal fun List<ManagedSshServer>.botSshTarget(computerId: String?, serverId: String): BotSshTarget? =
    singleOrNull { it.id == serverId && it.deletedAt == null }?.botSshTarget(computerId)

internal fun BotChangeEntry.increasedSshGrants(): List<BotGrant.Ssh> {
    if (action == BotChangeEntry.Action.DELETE || action == BotChangeEntry.Action.ROLE_EDIT) return emptyList()
    val previous = if (action == BotChangeEntry.Action.CREATE) emptyList() else before?.grants.orEmpty()
    return bot.grants.orEmpty().filterIsInstance<BotGrant.Ssh>().filter { grant ->
        val old = previous.singleOrNull { it.id == grant.id } as? BotGrant.Ssh
        old == null || grant.level.rank > old.level.rank
    }
}

/** Empty for a reduction or removal, null if even one new grant is unresolved. */
internal fun BotChangeEntry.sshTargets(computerId: String?, servers: List<ManagedSshServer>): List<BotSshTarget>? {
    return increasedSshGrants().sshTargets(computerId, servers)
}

internal fun List<BotGrant>.sshTargets(computerId: String?, servers: List<ManagedSshServer>): List<BotSshTarget>? {
    return filterIsInstance<BotGrant.Ssh>().map { servers.botSshTarget(computerId, it.serverId) ?: return null }
}
