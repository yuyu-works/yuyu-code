import Foundation
import Testing

@testable import YuyuKit

private actor LiveStatusLog {
  private(set) var statuses: [ComputerLiveStatus] = []
  private(set) var finished = false

  func collect(_ stream: AsyncStream<ComputerLiveStatus>) async {
    for await status in stream { statuses.append(status) }
    finished = true
  }
}

@Suite struct ComputerLiveSubscriptionTests {
  @Test(arguments: [[String](), ["data-lane"], ["computer-live-v1"]])
  func requiresBothHostFeatures(_ features: [String]) async throws {
    let setup = await Setup()
    await setup.host.offer(features: features)
    let channel = setup.channel()
    let messages = Recorder(channel.messages())
    try await messages.until { $0.states.last == .connected }
    do {
      _ = try await channel.subscribeComputerLive(requestId: "req", sessionId: "s")
      Issue.record("A missing host capability must prevent a subscription")
    } catch let error as HostRequestError {
      #expect(error.reason == "update_host")
    }
    await channel.stop()
  }

  enum End: Equatable, Sendable { case unsubscribe, background, disconnect }

  @Test(arguments: [End.unsubscribe, .background, .disconnect])
  func bindsStatusAndRenewalToOneConnection(_ end: End) async throws {
    let setup = await Setup()
    let host = setup.host
    await host.offer(features: ["data-lane", "computer-live-v1"])
    let channel = setup.channel()
    let messages = Recorder(channel.messages())
    try await messages.until { $0.states.last == .connected }
    // Retain outgoing messages in TestHost without answering them as RPCs.
    await host.deafen(true)
    let stream = try await channel.subscribeComputerLive(requestId: "req", sessionId: "s")
    let log = LiveStatusLog()
    let reader = Task { await log.collect(stream) }
    defer { reader.cancel() }
    let subscribe: JSONValue = ["type": "computer.live.subscribe", "requestId": "req", "sessionId": "s"]
    try await waitFor { await host.unheard.contains(subscribe) }
    let viewer = UUID().uuidString.lowercased()
    let unknown: JSONValue = [
      "type": "computer.live.status", "requestId": "unknown", "viewerId": .string(UUID().uuidString.lowercased()),
      "state": "ready", "rev": 1, "retryable": true,
    ]
    let ready: JSONValue = [
      "type": "computer.live.status", "requestId": "req", "viewerId": .string(viewer),
      "state": "ready", "rev": 1, "retryable": true,
    ]
    try await host.send(unknown)
    try await host.send(ready)
    try await waitFor { await log.statuses.last?.viewerId == viewer }
    #expect(await log.statuses.map(\.requestId) == ["req"])
    #expect(await channel.renewComputerLive("req"))
    let renew: JSONValue = ["type": "computer.live.renew", "viewerId": .string(viewer)]
    try await waitFor { await host.unheard.contains(renew) }
    switch end {
    case .unsubscribe: await channel.unsubscribeComputerLive("req")
    case .background: await channel.setForeground(false)
    case .disconnect: await host.drop()
    }
    try await waitFor { await log.finished }
    #expect(await channel.renewComputerLive("req") == false)
    if end != .disconnect {
      let unsubscribe: JSONValue = ["type": "computer.live.unsubscribe", "viewerId": .string(viewer)]
      try await waitFor { await host.unheard.contains(unsubscribe) }
    }
    await channel.stop()
  }

  @Test func releasesTheLeaseEvenIfThePageLeftBeforeTheFirstReply() async throws {
    let setup = await Setup()
    let host = setup.host
    await host.offer(features: [dataLaneFeature, computerLiveFeature])
    let channel = setup.channel()
    let messages = Recorder(channel.messages())
    try await messages.until { $0.states.last == .connected }
    await host.deafen(true)
    let stream = try await channel.subscribeComputerLive(requestId: "leaving", sessionId: "s")
    await channel.unsubscribeComputerLive("leaving")
    let viewer = UUID().uuidString.lowercased()
    try await host.send([
      "type": "computer.live.status", "requestId": "leaving", "viewerId": .string(viewer),
      "state": "ready", "rev": 1, "retryable": true,
    ])
    try await waitFor {
      await host.unheard.contains(["type": "computer.live.unsubscribe", "viewerId": .string(viewer)])
    }
    for await _ in stream { Issue.record("A hidden page received a status") }
    await channel.stop()
  }
}
