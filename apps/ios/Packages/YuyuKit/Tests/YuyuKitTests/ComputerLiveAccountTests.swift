import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct ComputerLiveAccountTests {
  enum Change: Sendable { case signOut, signIn, switchAccount, renewBeforeNotice, statusBeforeNotice }

  @Test(arguments: [Change.signOut, .signIn, .switchAccount, .renewBeforeNotice, .statusBeforeNotice])
  func directWindowLeasesBelongToTheSubscribingAccount(_ change: Change) async throws {
    let setup = await Setup()
    let host = setup.host
    let device = setup.device
    let account = Mutex<String?>(change == .signIn ? nil : "acct-a")
    await host.offer(features: [dataLaneFeature, computerLiveFeature])
    let channel = RemoteChannel(
      host: setup.known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      store: setup.store, account: { account.withLock { $0 } }, timing: fastTiming,
      connect: { _ in await host.connect() })
    let messages = Recorder(channel.messages())
    try await messages.until { $0.states.last == .connected }
    await host.deafen(true)

    let old = try await channel.subscribeComputerLive(requestId: "old", sessionId: "s")
    let viewer = UUID().uuidString.lowercased()
    let received = Mutex<[String]>([])
    let reader = Task {
      for await status in old { received.withLock { $0.append(status.requestId) } }
      received.withLock { $0.append("finished") }
    }
    defer { reader.cancel() }
    try await host.send([
      "type": "computer.live.status", "requestId": "old", "viewerId": .string(viewer),
      "state": "ready", "rev": 1, "retryable": true,
    ])
    try await waitFor { received.withLock { $0 == ["old"] } }
    // A credential refresh does not change the owner.
    await channel.accountChanged()
    #expect(await channel.renewComputerLive("old"))

    account.withLock { $0 = change == .signOut ? nil : "acct-b" }
    if change == .renewBeforeNotice {
      #expect(await channel.renewComputerLive("old") == false)
    } else if change == .statusBeforeNotice {
      try await host.send([
        "type": "computer.live.status", "requestId": "old", "viewerId": .string(viewer),
        "state": "streaming", "rev": 2, "retryable": true,
      ])
      try await waitFor { received.withLock { $0.count >= 2 } }
      #expect(received.withLock { $0.last } == "finished")
    } else if change == .signOut {
      await channel.accountChanged()
      #expect(await channel.renewComputerLive("old") == false)
    }
    // Data lane lookups and a new page can precede the account notification.
    _ = await channel.dataLaneContext()
    let replacement = try await channel.subscribeComputerLive(requestId: "new", sessionId: "s")
    await channel.accountChanged()
    #expect(await channel.renewComputerLive("old") == false)
    try await waitFor {
      await host.unheard.contains(["type": "computer.live.unsubscribe", "viewerId": .string(viewer)])
        && received.withLock { $0 == ["old", "finished"] }
    }

    let next = UUID().uuidString.lowercased()
    try await host.send([
      "type": "computer.live.status", "requestId": "new", "viewerId": .string(next),
      "state": "ready", "rev": 1, "retryable": true,
    ])
    var iterator = replacement.makeAsyncIterator()
    let status = await iterator.next()
    #expect(status?.viewerId == next)
    #expect(await channel.renewComputerLive("new"))
    #expect(await host.connections == 1)
    await channel.stop()
  }
}
