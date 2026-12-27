import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct NotificationAnswerScopeTests {
  private final class AnswerClock: Sendable {
    private let start = ContinuousClock.now
    var deadline: ContinuousClock.Instant { start + .milliseconds(40) }
    private let elapsed = Mutex((time: Duration.zero, next: Duration?.none))

    func advance(to time: Duration, then next: Duration? = nil) {
      elapsed.withLock { $0 = (time, next) }
    }

    var timing: RemoteChannel.Timing {
      var timing = fastTiming
      timing.now = { [self] in
        elapsed.withLock { step in
          let now = start + step.time
          if let next = step.next { step = (next, nil) }
          return now
        }
      }
      return timing
    }
  }

  enum Details: CaseIterable, Sendable {
    case justInTime, atDeadline, late, duringFraming, cancelled
  }

  @Test(arguments: Details.allCases)
  func answersOnlyLiveRequestsAfterDetailsArrive(details: Details) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let account = await AccountSetup().signedIn()
    let host = setup.host
    let device = setup.device
    var known = setup.known
    known.signingKey = Data(repeating: 1, count: 32)
    known.account = "account-a"
    try setup.store.save(known)
    await host.signIn("account-a")
    await host.onRequest { method, params, _ in method == "sessions.requests" ? nil : .success(params) }
    let scope = NotificationAnswerScope(
      owner: account.pairingAccount, host: known, store: setup.store, action: .permission(allow: true),
      isActive: { true }, locks: { (false, false) })
    let clock = AnswerClock()
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      account: { "account-a" }, timing: clock.timing, connect: { _ in await host.connect() })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let client = HostClient(channel: AskingChannel(channel))
    let pending = Task {
      try await NotificationAnswerScope.$current.withValue((scope, clock.deadline)) {
        let open = try await client.requests("s")
        #expect(open.entries.first?["id"] == "r")
        if details != .cancelled { #expect(!Task.isCancelled) }
        try await client.respondToPermission("s", requestId: "r", optionId: "once")
      }
    }
    try await waitFor { await host.requests.contains { $0["method"] == "sessions.requests" } }
    let requests = await host.requests
    let request = try #require(requests.first { $0["method"] == "sessions.requests" })
    // The parent may still be waiting to run cancelAll when the refresh completes.
    switch details {
    case .justInTime: clock.advance(to: .milliseconds(40) - .nanoseconds(1))
    case .atDeadline: clock.advance(to: .milliseconds(40))
    case .late: clock.advance(to: .milliseconds(65))
    case .duringFraming: clock.advance(to: .milliseconds(39), then: .milliseconds(40))
    case .cancelled: pending.cancel()
    }
    try await host.send(["type": "response", "id": request["id"] ?? .null, "result": ["entries": [["id": "r"]]]])
    if details == .justInTime {
      try await pending.value
    } else {
      await #expect(throws: CancellationError.self) { try await pending.value }
    }
    try await client.respondToPermission("s", requestId: "in-app", optionId: "deny")
    let answers = await host.requests.filter { $0["method"] == "permissions.respond" }
    let ids = answers.compactMap { $0["params"]?["requestId"]?.stringValue }
    #expect(ids == (details == .justInTime ? ["r", "in-app"] : ["in-app"]))
    await channel.stop()
  }

  enum Change: CaseIterable, Sendable {
    case unchanged, expired, signedOut, switched, locked, approvalLock, instance
  }

  @Test(arguments: Change.allCases)
  func rechecksUnreadAnswerOnResume(change: Change) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let account = await AccountSetup().signedIn()
    let host = setup.host
    let device = setup.device
    var known = setup.known
    known.signingKey = Data(repeating: 1, count: 32)
    known.account = "account-a"
    try setup.store.save(known)
    await host.speak(2)
    await host.signIn("account-a")
    await host.advertise(known.addresses)
    await host.onRequest { _, params, _ in .success(params) }
    let signedIn = Mutex<String?>("account-a")
    let clock = AnswerClock()
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      store: setup.store, account: { signedIn.withLock { $0 } }, timing: clock.timing,
      connect: { _ in await host.connect() })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let changed = Mutex(false)
    let scope = NotificationAnswerScope(
      owner: account.pairingAccount, host: known, store: setup.store, action: .permission(allow: true),
      isActive: { changed.withLock { !$0 || change != .instance } },
      locks: { changed.withLock { ($0 && change == .locked, $0 && change == .approvalLock) } })
    let client = HostClient(channel: AskingChannel(channel))
    await host.deafen(true)
    let pending = Task {
      try await NotificationAnswerScope.$current.withValue((scope, clock.deadline)) {
        try await client.respondToPermission("s", requestId: "r", optionId: "once")
      }
    }
    try await waitFor { await host.unheard.contains { $0["method"] == "permissions.respond" } }
    clock.advance(to: .milliseconds(change == .expired ? 40 : 39))
    changed.withLock { $0 = true }
    if change == .signedOut { await account.signOut() }
    if change == .switched {
      // Direct connections accept a signed-out phone even after the computer changes accounts.
      signedIn.withLock { $0 = nil }
      await host.signIn("account-b")
    }
    await host.deafen(false)
    await host.drop()
    try await recorder.until { $0.resumes == 1 }
    #expect(try await channel.request("echo", "live") == "live")
    if change == .unchanged {
      try await pending.value
    } else {
      await #expect(throws: CancellationError.self) { try await pending.value }
    }
    let requests = await host.requests.filter { $0["method"] == "permissions.respond" }
    #expect(requests.count == (change == .unchanged ? 1 : 0))
    await channel.stop()
  }

  @Test(arguments: [true, false])
  func relockingOrExpiringDuringConnectionBlocksOnlyTheExternalAnswer(relock: Bool) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let account = await AccountSetup().signedIn()
    var known = setup.known
    known.signingKey = Data(repeating: 1, count: 32)
    known.account = "account-a"
    try setup.store.save(known)
    let host = setup.host
    let device = setup.device
    await host.signIn("account-a")
    await host.onRequest { _, params, _ in .success(params) }
    let locked = Mutex(false)
    let clock = AnswerClock()
    let scope = NotificationAnswerScope(
      owner: account.pairingAccount, host: known, store: setup.store, action: .choice,
      isActive: { true }, locks: { (locked.withLock { $0 }, false) })
    #expect(scope.isCurrent(signedIn: "account-a"))
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      account: { "account-a" }, timing: clock.timing,
      connect: { _ in
        if relock {
          locked.withLock { $0 = true }
        } else {
          clock.advance(to: .milliseconds(40))
        }
        return await host.connect()
      })
    let recorder = Recorder(channel.messages())
    let client = HostClient(channel: channel)
    await #expect(throws: CancellationError.self) {
      try await NotificationAnswerScope.$current.withValue((scope, clock.deadline)) {
        try await client.respondToQuestions(
          "s", requestId: "external", answers: [QuestionAnswer(question: 0, choices: [1])])
      }
    }
    try await recorder.until { $0.states.last == .connected }
    try await client.respondToPermission("s", requestId: "in-app", optionId: "deny")
    #expect(await host.requests.compactMap { $0["params"]?["requestId"]?.stringValue } == ["in-app"])
    await channel.stop()
  }

  @Test func checksTheConnectionAndPairingEvenForDenials() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.storeFile) }
    let account = await AccountSetup().signedIn()
    var known = setup.known
    known.signingKey = Data(repeating: 1, count: 32)
    known.account = "account-a"
    try setup.store.save(known)
    let scope = NotificationAnswerScope(
      owner: account.pairingAccount, host: known, store: setup.store, action: .permission(allow: false),
      isActive: { true }, locks: { (true, true) })
    #expect(scope.permits(host: known, signedIn: "account-a", connectionAccount: "account-a"))
    #expect(!scope.permits(host: known, signedIn: "account-a", connectionAccount: "account-b"))
    #expect(!scope.permits(host: known, signedIn: "account-b", connectionAccount: "account-a"))
    #expect(!scope.permits(host: known, signedIn: nil, connectionAccount: "account-a"))
    var changed = known
    changed.account = "account-b"
    #expect(!scope.permits(host: changed, signedIn: "account-a", connectionAccount: "account-a"))
    changed.account = nil
    #expect(!scope.permits(host: changed, signedIn: "account-a", connectionAccount: "account-a"))
    changed = known
    changed.signingKey = Data(repeating: 2, count: 32)
    #expect(!scope.permits(host: changed, signedIn: "account-a", connectionAccount: "account-a"))
    changed = known
    changed.publicKey = Data(repeating: 3, count: 32)
    #expect(!scope.permits(host: changed, signedIn: "account-a", connectionAccount: "account-a"))
    try setup.store.save(known)
    #expect(!scope.permits(host: known, signedIn: "account-a", connectionAccount: "account-a"))
  }

  @Test func keepsTheQuestionLockRules() {
    typealias Action = NotificationAnswerScope.Action
    #expect(Action.choice.blocked(appLock: true, approvalLock: false))
    #expect(!Action.choice.blocked(appLock: false, approvalLock: true))
    #expect(Action.text.blocked(appLock: false, approvalLock: true))
    #expect(Action.text.blocked(appLock: true, approvalLock: false))
  }
}
