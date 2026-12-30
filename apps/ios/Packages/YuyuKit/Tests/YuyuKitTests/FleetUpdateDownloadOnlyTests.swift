import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class RecordingUpdateChannel: HostChannel {
  private let asked = Mutex<[String]>([])
  private let responses: [String: JSONValue]

  init(_ responses: [String: JSONValue] = [:]) {
    self.responses = responses
  }

  var methods: [String] { asked.withLock { $0 } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append(method) }
    return responses[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

@Suite struct FleetUpdateDownloadOnlyTests {
  private func decodeStatus(_ raw: JSONObject) throws -> HostUpdateStatus {
    try JSONValue.object(raw).decode(as: HostUpdateStatus.self)
  }

  private func availableStatus(version: String = "0.2.19") throws -> HostUpdateStatus {
    try decodeStatus([
      "current": "0.2.17",
      "mode": "install",
      "phase": "available",
      "state": ["kind": "available", "version": .string(version), "mode": "install"],
    ])
  }

  private func readyStatus(version: String = "0.2.19") throws -> HostUpdateStatus {
    try decodeStatus([
      "current": "0.2.17",
      "mode": "install",
      "phase": "ready",
      "state": ["kind": "ready", "version": .string(version)],
    ])
  }

  private func downloadingStatus(version: String = "0.2.19") throws -> HostUpdateStatus {
    try decodeStatus([
      "current": "0.2.17",
      "mode": "install",
      "phase": "downloading",
      "state": ["kind": "downloading", "version": .string(version), "percent": 40],
    ])
  }

  @Test func decodesRemoteDownloadOnlyAndCallsDownloadOnlyRpc() async throws {
    let channel = RecordingUpdateChannel([
      "host.info": [
        "name": "Mac Studio",
        "version": "0.2.17",
        "system": "macOS 15.0 (arm64)",
        "sharing": true,
        "updates": true,
        "remoteDownloadOnly": true,
        "remoteSwitch": true,
        "remoteReset": true,
      ],
      "updates.downloadOnly": [
        "current": "0.2.17",
        "mode": "install",
        "phase": "downloading",
        "state": ["kind": "downloading", "version": "0.2.19", "percent": 15],
      ],
      "updates.download": [
        "current": "0.2.17",
        "mode": "install",
        "phase": "downloading",
        "state": ["kind": "downloading", "version": "0.2.19", "percent": 10],
      ],
    ])

    let client = HostClient(channel: channel)
    let details = try await client.hostDetails()
    #expect(details.remoteDownloadOnly == true)

    let staged = try await client.downloadUpdateOnly()
    #expect(staged?.effectivePhase == .downloading)

    let normal = try await client.downloadUpdate()
    #expect(normal?.effectivePhase == .downloading)
    #expect(channel.methods == ["host.info", "updates.downloadOnly", "updates.download"])

    let legacyDetails: HostDetails = try JSONValue.object([
      "name": "Old Mac",
      "version": "0.2.14",
      "system": "macOS 14.0 (arm64)",
      "updates": true,
    ]).decode(as: HostDetails.self)
    #expect(legacyDetails.remoteDownloadOnly == nil)
  }

  @Test func downloadOnlyStrategyTargetsOnlySupportedAvailableHostsAndFlagsLegacyOnes() throws {
    let available = try availableStatus()
    let ready = try readyStatus()
    let downloading = try downloadingStatus()

    let inputs = [
      FleetHostInput(
        id: "new", name: "New Mac", currentVersion: "0.2.17", isConnected: true,
        supportsUpdates: true, supportsDownloadOnly: true,
        tracker: HostUpdateTracker(status: available)),
      FleetHostInput(
        id: "old", name: "Old Mac", currentVersion: "0.2.14", isConnected: true,
        supportsUpdates: true, supportsDownloadOnly: false,
        tracker: HostUpdateTracker(status: available)),
      FleetHostInput(
        id: "ready", name: "Ready Mac", currentVersion: "0.2.17", isConnected: true,
        supportsUpdates: true, supportsDownloadOnly: true,
        tracker: HostUpdateTracker(status: ready)),
      FleetHostInput(
        id: "busy", name: "Busy Mac", currentVersion: "0.2.17", isConnected: true,
        supportsUpdates: true, supportsDownloadOnly: true,
        tracker: HostUpdateTracker(status: downloading)),
    ]

    let downloadOnly = FleetUpdateCoordinator.summarize(inputs, checkingAll: false, strategy: .downloadOnly)
    let byId = Dictionary(uniqueKeysWithValues: downloadOnly.primaryHosts.map { ($0.id, $0) })

    #expect(byId["new"]?.canTrigger == true)
    #expect(byId["new"]?.downloadOnlyUnsupported == false)
    #expect(byId["old"]?.canTrigger == false)
    #expect(byId["old"]?.downloadOnlyUnsupported == true)
    #expect(byId["ready"]?.canTrigger == false)
    #expect(byId["ready"]?.downloadOnlyUnsupported == false)
    #expect(byId["busy"]?.canTrigger == false)
    #expect(byId["busy"]?.downloadOnlyUnsupported == false)
    #expect(downloadOnly.triggerableCount == 1)

    #expect(
      FleetUpdateCoordinator.triggerAction(
        for: available, supportsDownloadOnly: true, strategy: .downloadOnly, joinBatch: true) == .downloadOnly)
    #expect(
      FleetUpdateCoordinator.triggerAction(
        for: available, supportsDownloadOnly: false, strategy: .downloadOnly, joinBatch: true) == .skip)
    #expect(
      FleetUpdateCoordinator.triggerAction(
        for: ready, supportsDownloadOnly: true, strategy: .downloadOnly, joinBatch: true) == .skip)
    #expect(
      FleetUpdateCoordinator.triggerAction(
        for: downloading, supportsDownloadOnly: true, strategy: .downloadOnly, joinBatch: true) == .skip)

    // Standalone single-host trigger (not batch strategy) still downloads and installs.
    #expect(
      FleetUpdateCoordinator.triggerAction(
        for: available, supportsDownloadOnly: false, strategy: .downloadOnly, joinBatch: false) == .download)
    #expect(
      FleetUpdateCoordinator.triggerAction(
        for: ready, supportsDownloadOnly: true, strategy: .downloadOnly, joinBatch: false) == .restart)

    // WhenIdle and Now keep existing behavior untouched for both old and new hosts.
    for strategy in [FleetUpdateStrategy.whenIdle, .now] {
      let summary = FleetUpdateCoordinator.summarize(inputs, checkingAll: false, strategy: strategy)
      #expect(summary.primaryHosts.allSatisfy { !$0.downloadOnlyUnsupported })
      #expect(summary.triggerableCount == 3)
      #expect(
        FleetUpdateCoordinator.triggerAction(
          for: available, supportsDownloadOnly: false, strategy: strategy, joinBatch: true) == .download)
      #expect(
        FleetUpdateCoordinator.triggerAction(
          for: available, supportsDownloadOnly: true, strategy: strategy, joinBatch: true) == .download)
      #expect(
        FleetUpdateCoordinator.triggerAction(
          for: ready, supportsDownloadOnly: true, strategy: strategy, joinBatch: true) == .restart)
    }
  }
}
