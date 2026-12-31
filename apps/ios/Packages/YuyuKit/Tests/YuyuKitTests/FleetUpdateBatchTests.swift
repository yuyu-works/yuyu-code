import Foundation
import Testing

@testable import YuyuKit

private func hostInput(
  id: String,
  status: HostUpdateStatus,
  inBatch: Bool,
  batchSkipped: Bool = false
) -> FleetHostInput {
  var tracker = HostUpdateTracker()
  tracker.apply(status: status)
  return FleetHostInput(
    id: id,
    name: id.uppercased(),
    currentVersion: status.current,
    isConnected: true,
    supportsUpdates: true,
    tracker: tracker,
    inBatch: inBatch,
    batchSkipped: batchSkipped
  )
}

private func availableStatus(_ version: String = "0.2.0") -> HostUpdateStatus {
  HostUpdateStatus(
    state: .available(version: version, mode: "install", downloadURL: nil),
    current: "0.1.0",
    mode: "install",
    phase: .available
  )
}

private func downloadingStatus(_ version: String = "0.2.0", percent: Double = 40) -> HostUpdateStatus {
  HostUpdateStatus(
    state: .downloading(version: version, percent: percent),
    current: "0.1.0",
    mode: "install",
    phase: .downloading,
    progress: percent
  )
}

private func readyStatus(_ version: String = "0.2.0") -> HostUpdateStatus {
  HostUpdateStatus(
    state: .ready(version: version, notes: [:]),
    current: "0.1.0",
    mode: "install",
    phase: .ready
  )
}

private func waitingIdleStatus(_ version: String = "0.2.0") -> HostUpdateStatus {
  HostUpdateStatus(
    state: .ready(version: version, notes: [:]),
    current: "0.1.0",
    mode: "install",
    restartWhenIdle: HostUpdateStatus.RestartWhenIdle(sessions: 1, terminals: 0),
    phase: .waitingForIdle
  )
}

@Test func cancelledBatchDoesNotRestartPreviousHostWhenNewBatchStarts() throws {
  var batch = FleetUpdateBatchState()

  // Batch 1 includes host A.
  let initialSummary = FleetUpdateCoordinator.summarize(
    [hostInput(id: "a", status: availableStatus(), inBatch: false)],
    checkingAll: false
  )
  let started1 = batch.startBatch(targetIds: ["a"], in: initialSummary)
  let gen1 = try #require(started1)
  #expect(batch.contains("a", generation: gen1))

  // Cancel Batch 1 while A is downloading.
  let downloadingSummary = FleetUpdateCoordinator.summarize(
    [hostInput(id: "a", status: downloadingStatus(), inBatch: batch.contains("a"))],
    checkingAll: false
  )
  let cancelled = batch.cancel(in: downloadingSummary)
  #expect(cancelled == ["a"])
  #expect(!batch.active)
  #expect(batch.hostIds.isEmpty)
  #expect(!batch.contains("a", generation: gen1))

  // Batch 2 triggers only B and C.
  let batch2Summary = FleetUpdateCoordinator.summarize(
    [
      hostInput(id: "a", status: downloadingStatus(), inBatch: batch.contains("a")),
      hostInput(id: "b", status: availableStatus(), inBatch: batch.contains("b")),
      hostInput(id: "c", status: availableStatus(), inBatch: batch.contains("c")),
    ],
    checkingAll: false
  )
  let started2 = batch.startBatch(targetIds: ["b", "c"], in: batch2Summary)
  let gen2 = try #require(started2)
  #expect(gen2 != gen1)
  #expect(batch.hostIds == ["b", "c"])
  #expect(!batch.contains("a"))

  // A's own download finishes and reports ready: Batch 2 must NOT auto-restart A.
  #expect(batch.shouldAutoRestart(hostId: "a", status: readyStatus(), strategy: .whenIdle) == nil)
  #expect(batch.shouldAutoRestart(hostId: "a", status: readyStatus(), strategy: .now) == nil)

  // B and C belong to Batch 2 and DO auto-restart under non-download-only strategy.
  #expect(batch.shouldAutoRestart(hostId: "b", status: readyStatus(), strategy: .whenIdle) == gen2)
  #expect(batch.shouldAutoRestart(hostId: "c", status: readyStatus(), strategy: .whenIdle) == gen2)
}

@Test func cancellingBatchLeavesIndependentHostDownloadUntouched() throws {
  var batch = FleetUpdateBatchState()

  // Host A is already downloading on its own (not triggerable), while B and C can trigger.
  let preSummary = FleetUpdateCoordinator.summarize(
    [
      hostInput(id: "a", status: downloadingStatus(percent: 55), inBatch: false),
      hostInput(id: "b", status: availableStatus(), inBatch: false),
      hostInput(id: "c", status: availableStatus(), inBatch: false),
    ],
    checkingAll: false
  )
  let triggerable = Set(preSummary.primaryHosts.filter(\.canTrigger).map(\.id))
  #expect(triggerable == ["b", "c"])

  let started = batch.startBatch(targetIds: triggerable, in: preSummary)
  _ = try #require(started)

  // Now A is still downloading on its own, B is downloading in the batch, and C is waiting for idle.
  let runningSummary = FleetUpdateCoordinator.summarize(
    [
      hostInput(id: "a", status: downloadingStatus(percent: 70), inBatch: batch.contains("a")),
      hostInput(id: "b", status: downloadingStatus(percent: 20), inBatch: batch.contains("b")),
      hostInput(id: "c", status: waitingIdleStatus(), inBatch: batch.contains("c")),
    ],
    checkingAll: false
  )

  // Only B and C are cancellable members of the batch; A's independent download is excluded.
  #expect(FleetUpdateCoordinator.cancellableBatchHostIds(in: runningSummary) == ["b", "c"])
  let toCancel = batch.cancel(in: runningSummary)
  #expect(toCancel == ["b", "c"])
  #expect(!toCancel.contains("a"))
}

@Test func externalCancelAndSkipRemoveHostFromActiveBatch() throws {
  var batch = FleetUpdateBatchState()

  let startSummary = FleetUpdateCoordinator.summarize(
    [
      hostInput(id: "a", status: availableStatus(), inBatch: false),
      hostInput(id: "b", status: availableStatus(), inBatch: false),
    ],
    checkingAll: false
  )
  let started = batch.startBatch(targetIds: ["a", "b"], in: startSummary)
  let gen = try #require(started)
  #expect(batch.hostIds == ["a", "b"])

  // A is cancelled externally on the computer: removed from batch, B remains.
  batch.remove(hostId: "a")
  #expect(batch.active)
  #expect(batch.hostIds == ["b"])
  #expect(batch.shouldAutoRestart(hostId: "a", status: readyStatus(), strategy: .whenIdle) == nil)
  #expect(batch.contains("b", generation: gen))

  // Skipping the last remaining member ends the batch and bumps generation.
  batch.skip(hostId: "b")
  #expect(!batch.active)
  #expect(batch.hostIds.isEmpty)
  #expect(batch.skippedHostIds == ["b"])
  #expect(!batch.contains("b", generation: gen))
}

@Test func pendingBatchDownloadsCanBeCancelledBeforeTheFirstProgressEvent() {
  var batch = FleetUpdateBatchState()
  batch.join(hostId: "b")
  var member = hostInput(id: "b", status: availableStatus(), inBatch: true)
  member.tracker.beginAction(.downloading)
  let external = hostInput(id: "c", status: downloadingStatus(), inBatch: false)
  let summary = FleetUpdateCoordinator.summarize([member, external], checkingAll: false)
  #expect(summary.triggerableCount == 0)
  #expect(FleetUpdateCoordinator.cancellableBatchHostIds(in: summary) == ["b"])
  let cancelled = batch.cancel(in: summary)
  #expect(cancelled == ["b"])
}

@Test func cancellableBatchHostIdsIsEmptyWhenOnlyIndependentHostIsDownloading() throws {
  var batch = FleetUpdateBatchState()
  _ = batch.join(hostId: "b")

  let restartingStatus = HostUpdateStatus(
    state: .ready(version: "0.2.0", notes: [:]),
    current: "0.1.0",
    mode: "install",
    phase: .restarting
  )
  let summary = FleetUpdateCoordinator.summarize(
    [
      hostInput(id: "a", status: downloadingStatus(percent: 60), inBatch: batch.contains("a")),
      hostInput(id: "b", status: restartingStatus, inBatch: batch.contains("b")),
    ],
    checkingAll: false
  )

  #expect(FleetUpdateCoordinator.cancellableBatchHostIds(in: summary).isEmpty)
}
