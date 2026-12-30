package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/** Restart timing policy chosen for a multi-host fleet update batch. */
enum class FleetUpdateStrategy(val rawValue: String) {
    /** Restart idle computers immediately and wait for running sessions to finish on busy ones. */
    WhenIdle("whenIdle"),

    /** Restart every ready computer immediately, except those with unsaved files. */
    Now("now"),

    /** Download installers in parallel across all hosts without restarting any host automatically. */
    DownloadOnly("downloadOnly"),
}

/** Reason a paired computer is listed under the collapsed skipped section. */
enum class FleetHostSkipReason {
    Offline,
    UpToDate,
    Development,
    PackageManager,
    LinkOnly,
    ManualDaemon,
}

/** Normalized per-host update phase shown in the fleet update sheet. */
sealed class FleetHostPhase {
    data object Checking : FleetHostPhase()
    data object Available : FleetHostPhase()
    data class Downloading(val percent: Int) : FleetHostPhase()
    data object Ready : FleetHostPhase()
    data object WaitingForIdle : FleetHostPhase()
    data object AwaitingHostConfirmation : FleetHostPhase()
    data object AwaitingConfirmation : FleetHostPhase()
    data object Restarting : FleetHostPhase()
    data object Updated : FleetHostPhase()
    data object Failed : FleetHostPhase()
    data object Skipped : FleetHostPhase()
}

/** Aggregate phase of the fleet update console and banner. */
enum class FleetOverallPhase {
    Idle,
    Checking,
    Available,
    Running,
    Attention,
    Done,
}

/** Raw snapshot of a paired computer fed into [FleetUpdateCoordinator]. */
data class FleetHostInput(
    val id: String,
    val name: String,
    val platform: String?,
    val currentVersion: String?,
    val isConnected: Boolean,
    val supportsUpdates: Boolean?,
    val supportsDownloadOnly: Boolean = false,
    val tracker: HostUpdateTracker,
    val runningSessions: Int,
    val localError: String? = null,
    val inBatch: Boolean = false,
    val batchSkipped: Boolean = false,
)

/** Derived per-host view model for the fleet update sheet. */
data class FleetHostSnapshot(
    val id: String,
    val name: String,
    val platform: String?,
    val currentVersion: String,
    val targetVersion: String?,
    val phase: FleetHostPhase,
    val skipReason: FleetHostSkipReason?,
    val manualCommand: String?,
    val busySessions: Int,
    val busyTerminals: Int,
    val unsavedFiles: Int,
    val confirmation: HostUpdateStatus.ConfirmationRequest?,
    val hostConfirmation: HostUpdateStatus.HostConfirmation?,
    val error: String?,
    val restartTimedOut: Boolean,
    val canTrigger: Boolean,
    val downloadOnlyUnsupported: Boolean = false,
) {
    /** Whether this host should appear in the primary fleet list instead of the skipped section. */
    val isPrimary: Boolean
        get() = phase != FleetHostPhase.Skipped
}

/** Fleet-wide update summary across all paired computers. */
data class FleetUpdateSummary(
    val overallPhase: FleetOverallPhase,
    val highestTargetVersion: String?,
    val primaryHosts: List<FleetHostSnapshot>,
    val skippedHosts: List<FleetHostSnapshot>,
    val triggerableCount: Int,
    val activeCount: Int,
    val attentionCount: Int,
    val updatedCount: Int,
    val failedCount: Int,
) {
    /** Normalized completion fraction in [0, 1] for progress indicators. */
    val progress: Float
        get() {
            if (primaryHosts.isEmpty()) return 0f
            var units = 0f
            for (host in primaryHosts) {
                units += when (val p = host.phase) {
                    is FleetHostPhase.Updated -> 1f
                    is FleetHostPhase.Restarting -> 0.85f
                    is FleetHostPhase.Ready,
                    is FleetHostPhase.WaitingForIdle,
                    is FleetHostPhase.AwaitingConfirmation,
                    is FleetHostPhase.AwaitingHostConfirmation,
                    -> 0.65f
                    is FleetHostPhase.Downloading -> 0.1f + (p.percent.coerceIn(0, 100) / 100f) * 0.5f
                    else -> 0f
                }
            }
            return (units / primaryHosts.size).coerceIn(0f, 1f)
        }
}

/** Pure multi-host fleet update coordinator shared across Android components and unit tests. */
object FleetUpdateCoordinator {
    private const val MANUAL_COMMAND = "${YuyuBrand.CLI} update"

    /** Seconds elapsed in restarting before surfacing a gentle reconnect hint. */
    const val RESTART_TIMEOUT_MS: Long = 90_000L

    /** Compares dotted numeric release versions (returning >0 when [a] > [b]). */
    fun compareVersions(a: String, b: String): Int {
        val partsA = a.removePrefix("v").split(".", "-").map { it.toIntOrNull() ?: 0 }
        val partsB = b.removePrefix("v").split(".", "-").map { it.toIntOrNull() ?: 0 }
        val count = maxOf(partsA.size, partsB.size)
        for (i in 0 until count) {
            val va = partsA.getOrElse(i) { 0 }
            val vb = partsB.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }

    /**
     * Determines whether the batch coordinator can automatically answer a host's timing
     * confirmation request. Hosts with unsaved files are hard-blocked and always return `null`.
     */
    fun autoConfirmAction(
        confirmation: HostUpdateStatus.ConfirmationRequest,
        strategy: FleetUpdateStrategy,
        inBatch: Boolean,
    ): UpdateConfirmationAction? {
        if (!inBatch) return null
        if (confirmation.busy.unsavedFiles > 0) return null
        return when (strategy) {
            FleetUpdateStrategy.WhenIdle ->
                if (confirmation.allowsWhenIdle) UpdateConfirmationAction.WHEN_IDLE else null
            FleetUpdateStrategy.Now ->
                if (confirmation.allowsNow) UpdateConfirmationAction.NOW else null
            FleetUpdateStrategy.DownloadOnly -> null
        }
    }

    /** Derives the normalized snapshot for a single paired computer. */
    fun deriveHost(
        input: FleetHostInput,
        strategy: FleetUpdateStrategy = FleetUpdateStrategy.WhenIdle,
        nowMs: Long = System.currentTimeMillis(),
    ): FleetHostSnapshot {
        val downloadOnly = strategy == FleetUpdateStrategy.DownloadOnly
        val status = input.tracker.status
        val currentVersion = status?.current?.takeIf { it.isNotBlank() }
            ?: input.currentVersion?.takeIf { it.isNotBlank() }
            ?: "—"

        // Preserve cross-disconnect restarting state even while the socket drops for installation.
        val restartSession = input.tracker.restartSession
        if (restartSession != null || status?.effectivePhase == HostUpdateStatus.Phase.Restarting) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = restartSession?.targetVersion ?: status?.targetVersion,
                phase = FleetHostPhase.Restarting,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = restartSession != null && (nowMs - restartSession.startedAtMs) >= RESTART_TIMEOUT_MS,
                canTrigger = false,
            )
        }

        val completed = input.tracker.completedUpdate
        if (completed != null) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = completed.toVersion,
                targetVersion = completed.toVersion,
                phase = FleetHostPhase.Updated,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (!input.isConnected) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = null,
                phase = FleetHostPhase.Skipped,
                skipReason = FleetHostSkipReason.Offline,
                manualCommand = null,
                busySessions = 0,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (input.supportsUpdates == false) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = null,
                phase = FleetHostPhase.Skipped,
                skipReason = FleetHostSkipReason.ManualDaemon,
                manualCommand = MANUAL_COMMAND,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (!input.localError.isNullOrBlank()) {
            val supportsStage = input.supportsDownloadOnly && status?.readOnly != true
            val unsupportedDownloadOnly = downloadOnly && !supportsStage &&
                status?.state !is HostUpdateStatus.State.Ready
            val canRetry = when {
                !downloadOnly -> true
                status?.state is HostUpdateStatus.State.Ready -> false
                else -> supportsStage
            }
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = status?.targetVersion,
                phase = FleetHostPhase.Failed,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = input.localError,
                restartTimedOut = false,
                canTrigger = canRetry,
                downloadOnlyUnsupported = unsupportedDownloadOnly,
            )
        }

        if (status == null) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = null,
                phase = FleetHostPhase.Skipped,
                skipReason = FleetHostSkipReason.UpToDate,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (status.state is HostUpdateStatus.State.Off) {
            val reason = when (status.state.reason) {
                "dev" -> FleetHostSkipReason.Development
                "package-manager" -> FleetHostSkipReason.PackageManager
                else -> FleetHostSkipReason.ManualDaemon
            }
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = null,
                phase = FleetHostPhase.Skipped,
                skipReason = reason,
                manualCommand = if (reason == FleetHostSkipReason.ManualDaemon) MANUAL_COMMAND else null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        val stateAvailable = status.state as? HostUpdateStatus.State.Available
        if (stateAvailable != null && stateAvailable.mode == "link") {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = stateAvailable.version,
                phase = FleetHostPhase.Skipped,
                skipReason = FleetHostSkipReason.LinkOnly,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        val effectivePhase = status.effectivePhase
        val targetVersion = status.targetVersion

        if (effectivePhase == HostUpdateStatus.Phase.AwaitingHostConfirmation && status.hostConfirmation != null) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = targetVersion,
                phase = FleetHostPhase.AwaitingHostConfirmation,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = status.hostConfirmation,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (effectivePhase == HostUpdateStatus.Phase.AwaitingConfirmation && status.confirmation != null) {
            val conf = status.confirmation
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = targetVersion,
                phase = FleetHostPhase.AwaitingConfirmation,
                skipReason = null,
                manualCommand = null,
                busySessions = maxOf(conf.busy.sessions, input.runningSessions),
                busyTerminals = conf.busy.terminals,
                unsavedFiles = conf.busy.unsavedFiles,
                confirmation = conf,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (effectivePhase == HostUpdateStatus.Phase.WaitingForIdle) {
            val idle = status.restartWhenIdle
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = targetVersion,
                phase = FleetHostPhase.WaitingForIdle,
                skipReason = null,
                manualCommand = null,
                busySessions = maxOf(idle?.sessions ?: 0, input.runningSessions),
                busyTerminals = idle?.terminals ?: 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (effectivePhase == HostUpdateStatus.Phase.Downloading ||
            effectivePhase == HostUpdateStatus.Phase.Moving ||
            effectivePhase == HostUpdateStatus.Phase.Accepted
        ) {
            val pct = (status.downloadPercent ?: 0.0).toInt().coerceIn(0, 100)
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = targetVersion,
                phase = FleetHostPhase.Downloading(pct),
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (effectivePhase == HostUpdateStatus.Phase.Checking) {
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = null,
                phase = FleetHostPhase.Checking,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = false,
            )
        }

        if (effectivePhase == HostUpdateStatus.Phase.Failed || status.state is HostUpdateStatus.State.Error) {
            val message = status.outcome?.message
                ?: (status.state as? HostUpdateStatus.State.Error)?.message
                ?: "Update failed"
            val supportsStage = input.supportsDownloadOnly && !status.readOnly
            val unsupportedDownloadOnly = downloadOnly && !supportsStage
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = targetVersion,
                phase = FleetHostPhase.Failed,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = message,
                restartTimedOut = false,
                canTrigger = !downloadOnly || supportsStage,
                downloadOnlyUnsupported = unsupportedDownloadOnly,
            )
        }

        if (status.state is HostUpdateStatus.State.Ready) {
            val version = status.state.version
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = version,
                phase = FleetHostPhase.Ready,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = !input.batchSkipped && !downloadOnly,
            )
        }

        if (stateAvailable != null) {
            val unsupportedDownloadOnly = downloadOnly && (!input.supportsDownloadOnly || status.readOnly)
            return FleetHostSnapshot(
                id = input.id,
                name = input.name,
                platform = input.platform,
                currentVersion = currentVersion,
                targetVersion = stateAvailable.version,
                phase = FleetHostPhase.Available,
                skipReason = null,
                manualCommand = null,
                busySessions = input.runningSessions,
                busyTerminals = 0,
                unsavedFiles = 0,
                confirmation = null,
                hostConfirmation = null,
                error = null,
                restartTimedOut = false,
                canTrigger = !input.batchSkipped && !unsupportedDownloadOnly,
                downloadOnlyUnsupported = unsupportedDownloadOnly,
            )
        }

        return FleetHostSnapshot(
            id = input.id,
            name = input.name,
            platform = input.platform,
            currentVersion = currentVersion,
            targetVersion = null,
            phase = FleetHostPhase.Skipped,
            skipReason = FleetHostSkipReason.UpToDate,
            manualCommand = null,
            busySessions = input.runningSessions,
            busyTerminals = 0,
            unsavedFiles = 0,
            confirmation = null,
            hostConfirmation = null,
            error = null,
            restartTimedOut = false,
            canTrigger = false,
        )
    }

    /** Aggregates per-host snapshots into a fleet-wide summary. */
    fun summarize(
        inputs: List<FleetHostInput>,
        checkingAll: Boolean = false,
        strategy: FleetUpdateStrategy = FleetUpdateStrategy.WhenIdle,
        nowMs: Long = System.currentTimeMillis(),
    ): FleetUpdateSummary {
        val snapshots = inputs.map { deriveHost(it, strategy = strategy, nowMs = nowMs) }
        val primary = snapshots.filter { it.isPrimary }
        val skipped = snapshots.filter { !it.isPrimary }

        val targetVersions = snapshots.mapNotNull { it.targetVersion }.filter { it.isNotBlank() }
        val highestTarget = targetVersions.maxWithOrNull { a, b -> compareVersions(a, b) }

        var triggerable = 0
        var active = 0
        var attention = 0
        var updated = 0
        var failed = 0

        for (item in primary) {
            if (item.canTrigger) triggerable++
            when (item.phase) {
                is FleetHostPhase.Checking,
                is FleetHostPhase.Downloading,
                is FleetHostPhase.WaitingForIdle,
                -> active++
                is FleetHostPhase.Restarting -> {
                    if (item.restartTimedOut) attention++ else active++
                }
                is FleetHostPhase.AwaitingConfirmation,
                is FleetHostPhase.AwaitingHostConfirmation,
                -> attention++
                is FleetHostPhase.Updated -> updated++
                is FleetHostPhase.Failed -> failed++
                else -> Unit
            }
        }

        val overall = when {
            checkingAll || primary.any { it.phase == FleetHostPhase.Checking } -> FleetOverallPhase.Checking
            attention > 0 || failed > 0 -> FleetOverallPhase.Attention
            active > 0 -> FleetOverallPhase.Running
            triggerable > 0 -> FleetOverallPhase.Available
            updated > 0 -> FleetOverallPhase.Done
            else -> FleetOverallPhase.Idle
        }

        return FleetUpdateSummary(
            overallPhase = overall,
            highestTargetVersion = highestTarget,
            primaryHosts = primary,
            skippedHosts = skipped,
            triggerableCount = triggerable,
            activeCount = active,
            attentionCount = attention,
            updatedCount = updated,
            failedCount = failed,
        )
    }
}
