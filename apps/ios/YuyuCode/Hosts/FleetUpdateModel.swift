import Foundation
import YuyuKit
import Observation

/// Coordinates one-click client updates across all paired computers from iOS.
/// Reuses each host's `HostAdminModel` and `HostUpdateTracker` while applying the selected
/// timing strategy, auto-answering safe confirmations (never with unsaved files), and isolating
/// per-host failures.
@MainActor
@Observable
final class FleetUpdateModel {
  /// What a computer with running sessions does, kept across launches.
  var strategy: FleetUpdateStrategy =
    UserDefaults.standard.string(forKey: "updates.whileRunning")
    .flatMap(FleetUpdateStrategy.init(rawValue:)) ?? .whenIdle
  {
    didSet { UserDefaults.standard.set(strategy.rawValue, forKey: "updates.whileRunning") }
  }
  private(set) var checkingAll = false
  private(set) var batch = FleetUpdateBatchState()
  private(set) var localErrors: [String: String] = [:]

  var batchActive: Bool { batch.active }
  var batchHostIds: Set<String> { batch.hostIds }
  var skippedHostIds: Set<String> { batch.skippedHostIds }

  /// Attaches status listeners on all owner hosts so batch policy reacts immediately to events.
  func bind(hosts: [HostModel]) {
    for host in hosts where host.info.sharedBy == nil {
      host.admin.start()
      host.admin.onUpdateStatusChanged = { [weak self, weak host] status in
        guard let self, let host else { return }
        self.handleStatusUpdate(host: host, status: status)
      }
    }
  }

  /// Derives the current fleet-wide summary across all owner computers.
  func summary(for hosts: [HostModel], now: Date = .now) -> FleetUpdateSummary {
    let inputs =
      hosts
      .filter { $0.info.sharedBy == nil }
      .map { host -> FleetHostInput in
        let running = host.visibleSessions.count(where: { $0.status.isRunning })
        return FleetHostInput(
          id: host.id,
          name: host.displayName,
          currentVersion: host.admin.details?.version ?? host.info.version ?? "—",
          isConnected: host.state.isConnected,
          supportsUpdates: host.admin.details?.updates,
          supportsDownloadOnly: host.admin.supportsRemoteDownloadOnly,
          tracker: host.admin.updateTracker,
          runningSessions: running,
          localError: localErrors[host.id],
          inBatch: batch.contains(host.id),
          batchSkipped: batch.skippedHostIds.contains(host.id))
      }
    return FleetUpdateCoordinator.summarize(inputs, checkingAll: checkingAll, strategy: strategy, now: now)
  }

  /// Checks every online computer for updates in parallel.
  func checkAll(hosts: [HostModel]) async {
    guard !checkingAll else { return }
    checkingAll = true
    defer { checkingAll = false }
    bind(hosts: hosts)

    let targets = hosts.filter { $0.info.sharedBy == nil && $0.state.isConnected }
    let tasks = targets.map { host in
      Task { [weak self] in
        guard let self else { return }
        if host.admin.details?.updates == false { return }
        do {
          self.localErrors[host.id] = nil
          _ = try await host.admin.checkForUpdate()
        } catch {
          self.localErrors[host.id] = error.localizedDescription
        }
      }
    }
    for task in tasks {
      await task.value
    }
  }

  /// Starts a coordinated batch update across every currently triggerable online computer.
  func startUpdateAll(hosts: [HostModel]) async {
    bind(hosts: hosts)
    let snap = summary(for: hosts)
    let targetIds = Set(snap.primaryHosts.filter(\.canTrigger).map(\.id))
    guard let generation = batch.startBatch(targetIds: targetIds, in: snap) else { return }

    let targets = hosts.filter { targetIds.contains($0.id) }
    let tasks = targets.map { host in
      Task { [weak self] in
        await self?.runUpdateOne(host: host, batchGeneration: generation)
      }
    }
    for task in tasks {
      await task.value
    }
  }

  /// Triggers download or restart on a single computer.
  func updateOne(host: HostModel, joinBatch: Bool = false) async {
    let generation: UInt64? = joinBatch ? batch.join(hostId: host.id) : nil
    await runUpdateOne(host: host, batchGeneration: generation)
  }

  private func runUpdateOne(host: HostModel, batchGeneration: UInt64?) async {
    if let batchGeneration, !batch.contains(host.id, generation: batchGeneration) { return }
    let action = FleetUpdateCoordinator.triggerAction(
      for: host.admin.updates,
      supportsDownloadOnly: host.admin.supportsRemoteDownloadOnly,
      strategy: strategy,
      joinBatch: batchGeneration != nil)
    if action == .skip {
      if batchGeneration != nil { batch.remove(hostId: host.id) }
      return
    }
    localErrors[host.id] = nil

    do {
      switch action {
      case .restart:
        try await host.admin.restartToUpdate()
      case .downloadOnly:
        try await host.admin.downloadUpdateOnly()
      case .download:
        try await host.admin.downloadUpdate()
      case .skip:
        return
      }
      if let batchGeneration, !batch.contains(host.id, generation: batchGeneration) { return }
      if let latest = host.admin.updates {
        handleStatusUpdate(host: host, status: latest)
      }
    } catch {
      if let batchGeneration, !batch.contains(host.id, generation: batchGeneration) { return }
      localErrors[host.id] = error.localizedDescription
    }
  }

  /// Answers a host's pending timing confirmation in place.
  func confirm(host: HostModel, requestId: String, action: UpdateConfirmationAction) async {
    localErrors[host.id] = nil
    do {
      try await host.admin.confirmUpdate(requestId: requestId, action: action)
    } catch {
      localErrors[host.id] = error.localizedDescription
    }
  }

  /// Forces an immediate restart on a host that is waiting for idle or ready.
  func restartNow(host: HostModel) async {
    localErrors[host.id] = nil
    do {
      try await host.admin.restartToUpdate()
    } catch {
      localErrors[host.id] = error.localizedDescription
    }
  }

  /// Skips a single computer (for example, when unsaved files block automatic restart).
  func skip(host: HostModel) async {
    // Cancellation can be announced before its reply, allowing a new batch to start.
    batch.skip(hostId: host.id)
    if let conf = host.admin.updates?.confirmation {
      _ = try? await host.admin.confirmUpdate(requestId: conf.requestId, action: .cancel)
    }
  }

  /// Cancels every non-restarting computer that belongs to the active batch.
  /// Computers updating independently outside this batch are left untouched.
  func cancelRemaining(hosts: [HostModel]) async {
    let snap = summary(for: hosts)
    let activeMembers = batch.active ? batch.hostIds : []
    let pendingDownloadIds = Set(
      hosts.filter { activeMembers.contains($0.id) && $0.admin.pendingUpdateAction == .downloading }.map(\.id))
    let cancellableIds = batch.cancel(in: snap).union(pendingDownloadIds)
    for host in hosts where cancellableIds.contains(host.id) {
      _ = try? await host.admin.cancelUpdate()
    }
  }

  /// Clears completed banners and resets batch tracking.
  func dismissCompleted(hosts: [HostModel]) {
    for host in hosts {
      host.admin.dismissCompletedUpdate()
    }
    batch.reset()
    localErrors.removeAll()
  }

  private func handleStatusUpdate(host: HostModel, status: HostUpdateStatus) {
    if status.effectivePhase == .cancelled {
      batch.remove(hostId: host.id)
      return
    }

    if let next = batch.nextAutoConfirmAction(hostId: host.id, status: status, strategy: strategy) {
      Task { [weak self] in
        guard let self, self.batch.contains(host.id, generation: next.generation) else { return }
        await self.confirm(host: host, requestId: next.requestId, action: next.action)
      }
      return
    }

    if strategy == .downloadOnly {
      if case .ready = status.state { batch.remove(hostId: host.id) }
      return
    }

    if let generation = batch.shouldAutoRestart(hostId: host.id, status: status, strategy: strategy) {
      Task { [weak self] in
        guard let self, self.batch.contains(host.id, generation: generation) else { return }
        await self.restartNow(host: host)
      }
    }
  }
}
