package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.BotSshTarget
import com.anzhiyu.yuyucode.android.app.botSshTarget
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.requests.formatSshServerAddress
import com.anzhiyu.yuyucode.android.ui.requests.namedSshServerLabel
import com.anzhiyu.yuyucode.android.ui.requests.visibleRequestSingleLine
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

internal data class NewBotHostChoice(
    val id: String,
    val name: String,
    val online: Boolean,
)

internal data class NewBotHomeSwitchedNotice(
    val fromName: String,
    val toName: String,
)

internal fun formatNewBotHomeLabel(hostName: String?, hostId: String): String =
    visibleRequestSingleLine(hostName?.takeIf { it.isNotBlank() } ?: hostId)

internal object YuyuNewBotText {
    fun cardAlreadyHandled(): String =
        if (YuyuStrings.isChinese()) "这张卡已经处理过了。" else "This card was already handled."

    fun cannotCheckCard(): String =
        if (YuyuStrings.isChinese()) "无法确认这张卡是否仍在等待处理，请重试。" else "Could not check if this card is still open. Try again."

    fun homeComputerSwitched(fromName: String, toName: String): String {
        val safeFrom = visibleRequestSingleLine(fromName)
        val safeTo = visibleRequestSingleLine(toName)
        return if (YuyuStrings.isChinese()) {
            "「$safeFrom」已不可用，安家的电脑已换为「$safeTo」。"
        } else {
            "“$safeFrom” is no longer available. Home computer switched to “$safeTo”."
        }
    }

    fun fullChatLevelConfirmation(hostName: String): String {
        val safeHost = visibleRequestSingleLine(hostName).trim()
        if (safeHost.isEmpty()) return BotV2Labels.grantLevelSummary(BotGrantLevel.FULL)
        return if (YuyuStrings.isChinese()) {
            "在「$safeHost」的对话里，这个 Bot 将可以直接编辑文件并运行命令，不再逐次确认。"
        } else {
            "In chats on “$safeHost”, this Bot will edit files and run commands without asking for confirmation each step."
        }
    }
}

internal fun BotGrant.isLocalHostGrant(): Boolean = when (this) {
    is BotGrant.Project -> hostId.isNullOrBlank()
    is BotGrant.Folder -> hostId.isNullOrBlank()
    is BotGrant.Computer -> hostId.isNullOrBlank()
    is BotGrant.Ssh -> true
    is BotGrant.McpTool -> false
}

private val BotGrant.needsAccessConfirmation: Boolean
    get() = isFullAccess || (this is BotGrant.Ssh && level == BotSshGrantLevel.EXEC)

internal class NewBotHomeSelection(
    val selectedHostId: String?,
    val homeSwitchedNotice: NewBotHomeSwitchedNotice?,
    private val onSelectHost: (String, String) -> Unit,
) {
    fun selectHost(id: String, name: String) = onSelectHost(id, name)
}

internal class NewBotAgentSelection(
    val agentId: String,
    private val onSelectAgent: (String) -> Unit,
) {
    fun selectAgent(id: String) = onSelectAgent(id)
}

internal enum class SshStatus { LOADING, FAILED, MISSING, READY }

internal class BotSshDirectory(val status: SshStatus, val retry: () -> Unit)

@Composable
internal fun rememberBotSshDirectory(
    hostId: String?,
    online: Boolean,
    revision: Long,
    refresh: suspend () -> Boolean,
): BotSshDirectory {
    var attempt by remember(hostId, online) { mutableStateOf(0) }
    val initialRevision = remember(hostId, online, attempt) { revision }
    var result by remember(hostId, online, attempt) { mutableStateOf(SshStatus.LOADING) }
    LaunchedEffect(hostId, online, attempt) {
        if (online) result = if (refresh()) SshStatus.READY else SshStatus.FAILED
    }
    // A vault event can supply a new list even if the initial read failed.
    val status = when {
        !online -> SshStatus.FAILED
        revision != initialRevision -> SshStatus.READY
        else -> result
    }
    return BotSshDirectory(status) { attempt++ }
}

internal fun SshStatus.forServer(servers: List<ManagedSshServer>, serverId: String, hostId: String?): SshStatus =
    when {
        this != SshStatus.READY -> this
        servers.none { it.id == serverId && it.deletedAt == null } -> SshStatus.MISSING
        servers.botSshTarget(hostId, serverId) == null -> SshStatus.FAILED
        else -> SshStatus.READY
    }

internal data class PendingFullGrant(
    val grant: BotGrant,
    val hostId: String?,
)

internal class NewBotFullAccessState(
    val grants: List<BotGrant>,
    val defaultChatLevel: BotGrantLevel,
    val confirmFullChatLevel: Boolean,
    val confirmFullChatLevelHostId: String?,
    val pendingFullGrantPrompt: PendingFullGrant?,
    val pendingSshLabel: String?,
    val pendingSshStatus: SshStatus?,
    val hasUnverifiedFullAccess: Boolean,
    private val currentSshTarget: (String) -> BotSshTarget?,
    private val creating: () -> Boolean,
    private val onHomeSwitched: (String?) -> Unit,
    private val onAddGrant: (BotGrant, String?, BotSshTarget?) -> Unit,
    private val onRemoveGrant: (String) -> Unit,
    private val onConfirmPendingGrant: (String?, String) -> Unit,
    private val onDismissPendingGrant: () -> Unit,
    private val onRequestFullChatLevel: () -> Unit,
    private val onConfirmFullChatLevel: (String?) -> Unit,
    private val onDismissFullChatLevel: () -> Unit,
    private val onSetChatLevel: (BotGrantLevel) -> Unit,
) {
    val pendingFullGrant: BotGrant?
        get() = pendingFullGrantPrompt?.grant

    fun onHomeComputerSwitched(toHostId: String?) = onHomeSwitched(toHostId)

    private inline fun edit(change: () -> Unit) {
        if (!creating()) change()
    }

    fun requestAddGrant(grant: BotGrant, expectedHostId: String? = null) = edit {
        onAddGrant(grant, expectedHostId, null)
    }

    suspend fun requestSshExecution(
        grant: BotGrant.Ssh,
        expectedHostId: String,
        selected: ManagedSshServer,
        verify: suspend () -> Boolean,
    ) {
        if (creating() || grant.level != BotSshGrantLevel.EXEC) return
        val shown = selected.botSshTarget(expectedHostId)
        if (shown == null || shown != currentSshTarget(grant.serverId)) {
            requestAddGrant(grant, expectedHostId)
        } else if (verify()) {
            edit { onAddGrant(grant, expectedHostId, shown.takeIf { it == currentSshTarget(grant.serverId) }) }
        }
    }

    fun removeGrant(grantId: String) = edit { onRemoveGrant(grantId) }
    fun confirmCurrentPendingGrant(expectedHostId: String?, expectedGrantId: String) =
        edit { onConfirmPendingGrant(expectedHostId, expectedGrantId) }
    fun dismissCurrentPendingGrant() = edit { onDismissPendingGrant() }
    fun confirmFullChatLevelPrompt() = edit { onRequestFullChatLevel() }
    fun confirmFullChatLevelAccess(expectedHostId: String?) = edit { onConfirmFullChatLevel(expectedHostId) }
    fun dismissFullChatLevel() = edit { onDismissFullChatLevel() }
    fun setChatLevel(level: BotGrantLevel) = edit { onSetChatLevel(level) }
}

/**
 * Keeps the user's chosen home computer stable across connects, disconnects, and unrelated host
 * list changes. As long as the selected computer remains in [hosts], it stays selected (even while
 * offline). Re-selects only when the selected computer is removed from [hosts], surfacing an
 * explicit notice naming both computers.
 */
@Composable
internal fun rememberNewBotHomeSelection(
    initialHostId: String?,
    hosts: List<NewBotHostChoice>,
    onHomeComputerSwitched: (fromHostId: String?, toHostId: String, toHostName: String, automatic: Boolean) -> Unit = { _, _, _, _ -> },
): NewBotHomeSelection {
    val currentOnSwitched by rememberUpdatedState(onHomeComputerSwitched)
    var selectedHostId by rememberSaveable(initialHostId) {
        mutableStateOf(
            initialHostId?.takeIf { it.isNotBlank() }
                ?: hosts.firstOrNull { it.online }?.id
                ?: hosts.firstOrNull()?.id,
        )
    }
    var lastKnownHostName by rememberSaveable(initialHostId) {
        mutableStateOf(
            hosts.firstOrNull { it.id == selectedHostId }?.name?.takeIf { it.isNotBlank() }
                ?: selectedHostId.orEmpty(),
        )
    }
    var homeSwitchedNotice by remember(initialHostId) {
        mutableStateOf<NewBotHomeSwitchedNotice?>(null)
    }

    LaunchedEffect(hosts) {
        val online = hosts.filter { it.online }
        val currentId = selectedHostId
        val currentHost = currentId?.let { id -> hosts.firstOrNull { it.id == id } }
        if (currentHost != null) {
            if (currentHost.name.isNotBlank()) {
                lastKnownHostName = currentHost.name
            }
            return@LaunchedEffect
        }
        if (currentId.isNullOrBlank()) {
            val next = online.firstOrNull() ?: hosts.firstOrNull() ?: return@LaunchedEffect
            selectedHostId = next.id
            lastKnownHostName = next.name.ifBlank { next.id }
            return@LaunchedEffect
        }
        val next = online.firstOrNull() ?: hosts.firstOrNull()
        if (next != null) {
            val fromName = lastKnownHostName.takeIf { it.isNotBlank() } ?: currentId
            val toName = next.name.ifBlank { next.id }
            selectedHostId = next.id
            lastKnownHostName = toName
            homeSwitchedNotice = NewBotHomeSwitchedNotice(
                fromName = visibleRequestSingleLine(fromName),
                toName = visibleRequestSingleLine(toName),
            )
            currentOnSwitched(currentId, next.id, toName, true)
        }
    }

    return NewBotHomeSelection(
        selectedHostId = selectedHostId,
        homeSwitchedNotice = homeSwitchedNotice,
        onSelectHost = { id, name ->
            val previous = selectedHostId
            val resolvedName = name.ifBlank { id }
            homeSwitchedNotice = null
            selectedHostId = id
            lastKnownHostName = resolvedName
            if (previous != id) {
                currentOnSwitched(previous, id, resolvedName, false)
            }
        },
    )
}

/**
 * Keeps the user's chosen agent stable across unrelated agent list size changes.
 * Re-selects only when no agent is selected yet or the chosen agent genuinely disappears from a
 * non-empty list of available agents.
 */
@Composable
internal fun rememberNewBotAgentSelection(
    prefillKey: Any?,
    prefillAgentId: String?,
    selectedHostId: String?,
    availableAgentIds: List<String>,
    onAgentChanged: () -> Unit = {},
): NewBotAgentSelection {
    val currentOnAgentChanged by rememberUpdatedState(onAgentChanged)
    var agentId by remember(prefillKey) {
        mutableStateOf(
            prefillAgentId?.takeIf { it.isNotBlank() }
                ?: availableAgentIds.firstOrNull()
                ?: "",
        )
    }

    LaunchedEffect(selectedHostId, availableAgentIds) {
        if (availableAgentIds.isEmpty()) return@LaunchedEffect
        if (agentId.isNotBlank() && agentId in availableAgentIds) return@LaunchedEffect
        val next = availableAgentIds.first()
        val changed = agentId.isNotBlank() && agentId != next
        agentId = next
        if (changed) {
            currentOnAgentChanged()
        }
    }

    val effectiveAgentId = agentId.ifBlank { availableAgentIds.firstOrNull() ?: "claude-code" }
    return NewBotAgentSelection(
        agentId = effectiveAgentId,
        onSelectAgent = { nextId ->
            if (nextId != agentId) {
                agentId = nextId
                currentOnAgentChanged()
            }
        },
    )
}

@Serializable
private data class SavedBotAccess(
    val homeId: String?,
    val grants: List<BotGrant>,
    val level: BotGrantLevel,
    val pending: List<BotGrant>,
    val awaitingFullChat: Boolean = false,
)

private class BotAccessDraft(
    initialGrants: List<BotGrant>,
    level: BotGrantLevel,
    fullChatHost: String? = null,
    pending: List<PendingFullGrant> = emptyList(),
) {
    val grants = mutableStateOf(initialGrants)
    val defaultChatLevel = mutableStateOf(level)
    val confirmFullChatLevel = mutableStateOf(fullChatHost != null)
    val confirmFullChatLevelHostId = mutableStateOf(fullChatHost)
    val pendingFullGrants = mutableStateOf(pending)
}

// Save choices only. A restored form must earn each Full grant again, even on the same computer.
private fun botAccessSaver(homeId: String?) = Saver<BotAccessDraft, String>(
    save = { draft ->
        val pending = draft.pendingFullGrants.value.filter { it.hostId == homeId }.map { it.grant }
        YuyuJson.encodeToString(
            SavedBotAccess(
                homeId, draft.grants.value, draft.defaultChatLevel.value, pending,
                awaitingFullChat = draft.confirmFullChatLevel.value && draft.confirmFullChatLevelHostId.value == homeId,
            ),
        )
    },
    restore = { encoded ->
        val saved = runCatching { YuyuJson.decodeFromString<SavedBotAccess>(encoded) }.getOrNull()
        if (saved == null || homeId == null || saved.homeId != homeId) {
            BotAccessDraft(emptyList(), BotGrantLevel.READ)
        } else {
            val (full, other) = saved.grants.partition { it.needsAccessConfirmation }
            val askChat = saved.awaitingFullChat || saved.level == BotGrantLevel.FULL
            BotAccessDraft(
                initialGrants = other,
                level = BotGrantLevel.minLevel(saved.level, BotGrantLevel.COMMANDS),
                fullChatHost = homeId.takeIf { askChat },
                pending = BotGrant.merging(full, saved.pending).map { PendingFullGrant(it, homeId) },
            )
        }
    },
)

/**
 * Tracks grants, default chat level, pending Full-access confirmations, and verified marks on
 * NewBotScreen. Switching home computer clears all verified marks, pulls local (`hostId == null`)
 * Full and SSH execution grants out for confirmation on the new computer, and downgrades Full default
 * chat level until re-confirmed; non-full local grants and explicit remote grants stay as-is.
 */
@Composable
internal fun rememberNewBotFullAccessState(
    prefillKey: Any?,
    currentHostId: String?,
    initialGrants: List<BotGrant>,
    initialDefaultChatLevel: BotGrantLevel,
    verificationEnabled: Boolean = false,
    sshServers: () -> List<ManagedSshServer> = { emptyList() },
    sshStatus: SshStatus = SshStatus.READY,
    creating: () -> Boolean = { false },
): NewBotFullAccessState {
    val latestHostId by rememberUpdatedState(currentHostId)
    val draft = rememberSaveable(prefillKey, saver = botAccessSaver(currentHostId)) {
        BotAccessDraft(initialGrants, initialDefaultChatLevel)
    }
    var grants by draft.grants
    var defaultChatLevel by draft.defaultChatLevel
    var confirmFullChatLevel by draft.confirmFullChatLevel
    var confirmFullChatLevelHostId by draft.confirmFullChatLevelHostId
    var pendingFullGrants by draft.pendingFullGrants
    var verifiedFullGrantIds by remember(prefillKey, verificationEnabled) { mutableStateOf<Set<String>>(emptySet()) }
    var verifiedFullChatLevel by remember(prefillKey, verificationEnabled) { mutableStateOf(false) }

    var verifiedSsh by remember(prefillKey, verificationEnabled, currentHostId) {
        mutableStateOf<Map<String, BotSshTarget>>(emptyMap())
    }
    val latestServers by rememberUpdatedState(sshServers)
    fun currentTarget(id: String) = latestServers().botSshTarget(latestHostId, id)

    val hasUnverifiedFullAccess = (defaultChatLevel == BotGrantLevel.FULL && !verifiedFullChatLevel) ||
        grants.any {
            if (it is BotGrant.Ssh && it.level == BotSshGrantLevel.EXEC) {
                val verified = verifiedSsh[it.id]
                verified == null || verified != currentTarget(it.serverId)
            } else it.needsAccessConfirmation && it.id !in verifiedFullGrantIds
        }

    val prompt = if (confirmFullChatLevel) null else pendingFullGrants.firstOrNull()
    val ssh = prompt?.grant as? BotGrant.Ssh
    val server = ssh?.takeIf { prompt?.hostId == currentHostId }?.let { grant ->
        sshServers().singleOrNull { it.id == grant.serverId && it.deletedAt == null }
    }
    val status = ssh?.let { sshStatus.forServer(sshServers(), it.serverId, currentHostId) }
    val target = server?.botSshTarget(currentHostId)?.takeIf { status == SshStatus.READY }
    val label = when {
        target != null -> namedSshServerLabel(target.name, requireNotNull(formatSshServerAddress(server)))
        status == SshStatus.MISSING -> ssh?.serverId?.let(::visibleRequestSingleLine)
        else -> null
    }

    return NewBotFullAccessState(
        grants = grants,
        defaultChatLevel = defaultChatLevel,
        confirmFullChatLevel = confirmFullChatLevel,
        confirmFullChatLevelHostId = confirmFullChatLevelHostId,
        pendingFullGrantPrompt = prompt,
        pendingSshLabel = label,
        pendingSshStatus = status,
        currentSshTarget = ::currentTarget,
        hasUnverifiedFullAccess = hasUnverifiedFullAccess,
        creating = creating,
        onHomeSwitched = { toHostId ->
            verifiedFullGrantIds = emptySet()
            verifiedFullChatLevel = false
            val targetHostId = toHostId ?: latestHostId
            val (localFull, kept) = grants.partition { it.isLocalHostGrant() && it.needsAccessConfirmation }
            val unconfirmed = pendingFullGrants.map { it.grant }
            grants = kept
            pendingFullGrants = BotGrant.merging(unconfirmed, localFull).map { PendingFullGrant(it, targetHostId) }
            if (defaultChatLevel == BotGrantLevel.FULL) {
                defaultChatLevel = BotGrantLevel.COMMANDS
                confirmFullChatLevel = true
                confirmFullChatLevelHostId = targetHostId
            } else {
                confirmFullChatLevel = false
                confirmFullChatLevelHostId = null
            }
        },
        onAddGrant = { added, expectedHostId, verified ->
            if (expectedHostId != null && latestHostId != expectedHostId) {
                return@NewBotFullAccessState
            }
            if (added.needsAccessConfirmation && verified == null) {
                pendingFullGrants = pendingFullGrants.filterNot { it.grant.id == added.id } +
                    PendingFullGrant(added, latestHostId)
            } else {
                grants = BotGrant.merging(grants, listOf(added))
                if (verified != null) {
                    verifiedSsh = verifiedSsh + (added.id to verified)
                } else {
                    verifiedFullGrantIds = verifiedFullGrantIds - added.id
                }
            }
        },
        onRemoveGrant = { grantId ->
            grants = grants.filterNot { it.id == grantId }
            verifiedFullGrantIds = verifiedFullGrantIds - grantId
            verifiedSsh = verifiedSsh - grantId
        },
        onConfirmPendingGrant = { expectedHostId, expectedGrantId ->
            val head = pendingFullGrants.firstOrNull() ?: return@NewBotFullAccessState
            if (head.grant.id != expectedGrantId || expectedHostId == null ||
                head.hostId != expectedHostId || latestHostId != expectedHostId
            ) {
                return@NewBotFullAccessState
            }
            if (head.grant is BotGrant.Ssh) {
                if (head !== prompt || target == null || target != currentTarget(head.grant.serverId)) {
                    return@NewBotFullAccessState
                }
                verifiedSsh = verifiedSsh + (head.grant.id to target)
            } else {
                verifiedFullGrantIds = verifiedFullGrantIds + head.grant.id
            }
            pendingFullGrants = pendingFullGrants.drop(1)
            grants = BotGrant.merging(grants, listOf(head.grant))
        },
        onDismissPendingGrant = {
            if (pendingFullGrants.isNotEmpty()) {
                pendingFullGrants = pendingFullGrants.drop(1)
            }
        },
        onRequestFullChatLevel = {
            confirmFullChatLevel = true
            confirmFullChatLevelHostId = latestHostId
        },
        onConfirmFullChatLevel = { expectedHostId ->
            if (!confirmFullChatLevel || confirmFullChatLevelHostId != expectedHostId || latestHostId != expectedHostId) {
                return@NewBotFullAccessState
            }
            confirmFullChatLevel = false
            confirmFullChatLevelHostId = null
            defaultChatLevel = BotGrantLevel.FULL
            verifiedFullChatLevel = true
        },
        onDismissFullChatLevel = {
            confirmFullChatLevel = false
            confirmFullChatLevelHostId = null
        },
        onSetChatLevel = { lvl ->
            defaultChatLevel = lvl
            if (lvl != BotGrantLevel.FULL) {
                verifiedFullChatLevel = false
            }
        },
    )
}

/**
 * Resolves the computer that owns the originating `bot_change` card.
 * Always prefers `prefill.changeHostId` (or `initialHostId` for older callers), never the newly
 * switched home computer.
 */
internal fun resolveBotChangeAnswerHostId(
    prefill: NewBotPrefill?,
    initialHostId: String?,
): String? {
    if (prefill?.changeSessionId.isNullOrBlank() || prefill?.changeRequestId.isNullOrBlank()) return null
    return prefill.changeHostId?.takeIf { it.isNotBlank() }
        ?: initialHostId?.takeIf { it.isNotBlank() }
}

internal data class BotChangeOriginAnswer(
    val hostId: String,
    val sessionId: String,
    val entryId: String,
    val decision: com.anzhiyu.yuyucode.kit.model.BotChangeEntry.Decision,
    val createdBotId: String?,
)

/**
 * Computes how to answer the originating `bot_change` card after Bot creation succeeds:
 * - Same computer (`originHostId == createdOnHostId`): CONFIRM with `createdBotId`.
 * - Different computer: DECLINE without `createdBotId`, because the origin computer only looks up
 *   `createdBotId` in its own store and would mark the card failed ("Bot not found").
 */
internal fun resolveBotChangeOriginAnswer(
    prefill: NewBotPrefill?,
    initialHostId: String?,
    createdOnHostId: String,
    createdBotId: String,
): BotChangeOriginAnswer? {
    val originHostId = resolveBotChangeAnswerHostId(prefill, initialHostId) ?: return null
    val sameHost = originHostId == createdOnHostId
    return BotChangeOriginAnswer(
        hostId = originHostId,
        sessionId = prefill!!.changeSessionId!!,
        entryId = prefill.changeRequestId!!,
        decision = if (sameHost) {
            com.anzhiyu.yuyucode.kit.model.BotChangeEntry.Decision.CONFIRM
        } else {
            com.anzhiyu.yuyucode.kit.model.BotChangeEntry.Decision.DECLINE
        },
        createdBotId = if (sameHost) createdBotId else null,
    )
}
