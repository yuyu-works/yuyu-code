package com.anzhiyu.yuyucode.android.ui.hosts

import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.UsageLogStatus
import com.anzhiyu.yuyucode.kit.model.UsageStatus

/** Minimal snapshot of a paired computer used to resolve Host Settings switching state. */
internal data class HostSettingsCandidate(
    val hostId: String,
    val name: String,
    val platform: String?,
    val linkVisual: HostLinkVisual,
)

/** One computer entry rendered inside the Host Settings computer switcher sheet. */
internal data class HostSettingsChoice(
    val hostId: String,
    val name: String,
    val platform: String?,
    val linkVisual: HostLinkVisual,
    val selected: Boolean,
) {
    /** Only online computers can serve or persist remote settings RPCs. */
    val online: Boolean
        get() = linkVisual == HostLinkVisual.Online

    /** Offline or still-connecting computers stay listed for context but cannot be selected. */
    val selectable: Boolean
        get() = online

    /** Localization key explaining why this computer cannot be chosen, or null when selectable. */
    val disabledReasonKey: String?
        get() = when (linkVisual) {
            HostLinkVisual.Online -> null
            HostLinkVisual.Connecting,
            HostLinkVisual.Reconnecting,
            -> "Connecting… — wait for connection to view or change its settings"
            HostLinkVisual.Offline,
            HostLinkVisual.Failed,
            -> "Offline — connect this computer to view or change its settings"
        }
}

/** Availability state of the computer currently selected in Host Settings. */
internal enum class HostSettingsActiveStatus {
    ONLINE,
    OFFLINE,
    REMOVED,
}

/** Resolved switcher visibility, current host availability, and picker rows for Host Settings. */
internal data class HostSettingsTargetResolution(
    val activeHostId: String,
    val status: HostSettingsActiveStatus,
    val canSwitchHost: Boolean,
    val hasOtherOnlineHost: Boolean,
    val choices: List<HostSettingsChoice>,
)

/**
 * Resolves the active computer status and switcher choices for Host Settings.
 *
 * Keeps a single paired computer non-clickable (no switcher affordance), exposes the switcher
 * whenever multiple computers exist (or the active computer was removed while others remain),
 * and marks non-online computers as non-selectable with an explicit reason.
 */
internal fun resolveHostSettingsTarget(
    activeHostId: String,
    hosts: List<HostSettingsCandidate>,
): HostSettingsTargetResolution {
    val active = hosts.firstOrNull { it.hostId == activeHostId }
    val status = when {
        active == null -> HostSettingsActiveStatus.REMOVED
        active.linkVisual == HostLinkVisual.Online -> HostSettingsActiveStatus.ONLINE
        else -> HostSettingsActiveStatus.OFFLINE
    }
    val canSwitchHost = hosts.size > 1 || (active == null && hosts.isNotEmpty())
    val hasOtherOnlineHost = hosts.any { it.hostId != activeHostId && it.linkVisual == HostLinkVisual.Online }
    val choices = hosts.map { candidate ->
        HostSettingsChoice(
            hostId = candidate.hostId,
            name = candidate.name,
            platform = candidate.platform,
            linkVisual = candidate.linkVisual,
            selected = candidate.hostId == activeHostId,
        )
    }
    return HostSettingsTargetResolution(
        activeHostId = activeHostId,
        status = status,
        canSwitchHost = canSwitchHost,
        hasOtherOnlineHost = hasOtherOnlineHost,
        choices = choices,
    )
}

/**
 * Guards asynchronous reads and writes in Host Settings against stale completions after the user
 * switches computers or triggers a newer reload.
 */
internal class HostSettingsRequestGuard(initialHostId: String) {
    /** Token bound to one host epoch and one reload attempt. */
    data class LoadTicket(
        val hostId: String,
        val epoch: Long,
        val loadSeq: Long,
    )

    /** Token bound to one host epoch for a settings mutation or action. */
    data class SaveTicket(
        val hostId: String,
        val epoch: Long,
    )

    var activeHostId: String = initialHostId
        private set

    var epoch: Long = 1L
        private set

    private var latestLoadSeq: Long = 0L

    /**
     * Switches the active computer to [nextHostId], invalidating every in-flight read and write
     * started for any previous computer epoch.
     */
    fun switchTo(nextHostId: String): Boolean {
        if (nextHostId == activeHostId) return false
        activeHostId = nextHostId
        epoch += 1L
        latestLoadSeq = 0L
        return true
    }

    /** Begins a reload for the current computer, superseding earlier loads on the same epoch. */
    fun beginLoad(): LoadTicket {
        latestLoadSeq += 1L
        return LoadTicket(hostId = activeHostId, epoch = epoch, loadSeq = latestLoadSeq)
    }

    /** Returns true only while [ticket] still represents the active computer and latest reload. */
    fun isCurrentLoad(ticket: LoadTicket): Boolean =
        ticket.hostId == activeHostId &&
            ticket.epoch == epoch &&
            ticket.loadSeq == latestLoadSeq

    /** Captures the active computer epoch before launching a settings mutation RPC. */
    fun beginSave(): SaveTicket = SaveTicket(hostId = activeHostId, epoch = epoch)

    /** Returns true only while [ticket] still belongs to the currently displayed computer epoch. */
    fun isCurrentHost(ticket: SaveTicket): Boolean =
        ticket.hostId == activeHostId && ticket.epoch == epoch

    /** Returns true only while [hostId] is still the currently displayed computer. */
    fun isCurrentHost(hostId: String): Boolean = hostId == activeHostId
}

internal class UsageReimport(
    val ticket: HostSettingsRequestGuard.SaveTicket,
    val epoch: Long,
    val log: UsageLogStatus,
) {
    fun matches(guard: HostSettingsRequestGuard, onlineEpoch: Long?, status: UsageStatus?): Boolean =
        guard.isCurrentHost(ticket) && onlineEpoch == epoch && status?.fromComputer == true &&
            !status.unavailable && status.scanning == null && log.agentId.isNotBlank() && log.found == true &&
            status.logs.singleOrNull { it.agentId == log.agentId }?.let { latest ->
                latest.found == true && latest.locations.sorted() == log.locations.sorted() &&
                    latest.rows == log.rows && latest.first == log.first && latest.last == log.last
            } == true
}

/** Draft state for Settings -> General -> Light model -> Pinned model. */
internal data class PinnedLightModelDraft(
    val agentId: String = "",
    val savedAgentId: String = "",
    val savedModel: String = "",
    val modelDraft: String = "",
    val hostPinned: Boolean = false,
    val agentAutoSelected: Boolean = false,
) {
    /** Saved model only applies while the chip for the saved agent is selected. */
    val savedModelForSelectedAgent: String
        get() = if (agentId.isNotBlank() && agentId == savedAgentId) savedModel.trim() else ""

    /** Effective model ID to save: typed draft wins, falling back to saved model only for the same agent. */
    val effectiveModelToSave: String
        get() = modelDraft.trim().ifEmpty { savedModelForSelectedAgent }

    val canSave: Boolean
        get() = agentId.isNotBlank() && effectiveModelToSave.isNotEmpty() &&
            (!hostPinned || effectiveModelToSave != savedModelForSelectedAgent)

    private val isUntouched: Boolean
        get() {
            val trimmedDraft = modelDraft.trim()
            if (agentId == savedAgentId && trimmedDraft == draftForSavedModel(savedModel).trim()) {
                return true
            }
            return agentAutoSelected && trimmedDraft.isEmpty()
        }

    fun onSettingsChanged(lightModel: HostSettings.LightModel?, saving: Boolean = false): PinnedLightModelDraft {
        if (lightModel !is HostSettings.LightModel.Pinned) return copy(hostPinned = false)
        // A save can be broadcast before its reply, after the user has resumed editing.
        return if (isUntouched && !saving) {
            withSaved(lightModel.agentId, lightModel.model)
        } else {
            committed(lightModel.agentId, lightModel.model)
        }
    }

    /** Updates draft state from a full host settings read while keeping the last pinned values when unpinned. */
    fun withHostLightModel(lightModel: HostSettings.LightModel?): PinnedLightModelDraft =
        if (lightModel is HostSettings.LightModel.Pinned) {
            withSaved(lightModel.agentId, lightModel.model)
        } else {
            copy(hostPinned = false)
        }

    fun withSaved(agentId: String, model: String): PinnedLightModelDraft = PinnedLightModelDraft(
        agentId = agentId,
        savedAgentId = agentId,
        savedModel = model,
        modelDraft = draftForSavedModel(model),
        hostPinned = true,
        agentAutoSelected = false,
    )

    /** Applies the default chip when opening Pinned mode with no agent chosen yet. */
    fun selectDefaultAgent(defaultAgentId: String): PinnedLightModelDraft {
        if (agentId.isNotBlank() || defaultAgentId.isBlank()) return this
        val nextDraft = if (defaultAgentId == savedAgentId) draftForSavedModel(savedModel) else ""
        return copy(
            agentId = defaultAgentId,
            modelDraft = nextDraft,
            agentAutoSelected = true,
        )
    }

    fun selectAgent(nextAgentId: String): PinnedLightModelDraft {
        if (nextAgentId == agentId) {
            return if (agentAutoSelected) copy(agentAutoSelected = false) else this
        }
        val nextDraft = if (nextAgentId == savedAgentId) draftForSavedModel(savedModel) else ""
        return copy(agentId = nextAgentId, modelDraft = nextDraft, agentAutoSelected = false)
    }

    fun withDraft(nextDraft: String): PinnedLightModelDraft = copy(
        modelDraft = nextDraft,
        agentAutoSelected = agentAutoSelected && nextDraft.isBlank(),
    )

    /** Records a confirmed save without clobbering any newer chip selection or draft edits. */
    fun committed(agentId: String, model: String): PinnedLightModelDraft = copy(
        savedAgentId = agentId,
        savedModel = model,
        hostPinned = true,
        agentAutoSelected = if (this.agentId == agentId) false else agentAutoSelected,
    )

    /** Records a confirmed light-model save, clearing [hostPinned] when the host leaves Pinned mode. */
    fun committed(lightModel: HostSettings.LightModel?): PinnedLightModelDraft =
        if (lightModel is HostSettings.LightModel.Pinned) {
            committed(lightModel.agentId, lightModel.model)
        } else {
            copy(hostPinned = false)
        }

    companion object {
        internal fun draftForSavedModel(model: String): String =
            if (AgentProviderRouting.decodeProviderModelChoice(model.trim()) != null) "" else model
    }
}
