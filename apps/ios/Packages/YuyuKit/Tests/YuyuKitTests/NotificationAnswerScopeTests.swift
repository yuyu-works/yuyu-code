import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct NotificationAnswerScopeTests {
  @Test(arguments: [true, false])
  func answersOnlyLiveRequestsAfterDetailsArrive(cancelled: Bool) async throws {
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
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      account: { "account-a" }, timing: fastTiming, connect: { _ in await host.connect() })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let client = HostClient(channel: AskingChannel(channel))
    let pending = Task {
      try await NotificationAnswerScope.$current.withValue(scope) {
        let details = try await client.requests("s")
        #expect(details.entries.first?["id"] == "r")
        try await client.respondToPermission("s", requestId: "r", optionId: "once")
      }
    }
    try await waitFor { await host.requests.contains { $0["method"] == "sessions.requests" } }
    let requests = await host.requests
    let request = try #require(requests.first { $0["method"] == "sessions.requests" })
    if cancelled { pending.cancel() }
    try await host.send(["type": "response", "id": request["id"] ?? .null, "result": ["entries": [["id": "r"]]]])
    if cancelled {
      await #expect(throws: CancellationError.self) { try await pending.value }
    } else {
      try await pending.value
    }
    try await client.respondToPermission("s", requestId: "in-app", optionId: "deny")
    let answers = await host.requests.filter { $0["method"] == "permissions.respond" }
    let ids = answers.compactMap { $0["params"]?["requestId"]?.stringValue }
    #expect(ids == (cancelled ? ["in-app"] : ["r", "in-app"]))
    await channel.stop()
  }

  enum Change: CaseIterable, Sendable {
    case unchanged, signedOut, switched, locked, approvalLock, instance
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
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      store: setup.store, account: { signedIn.withLock { $0 } }, timing: fastTiming,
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
      try await NotificationAnswerScope.$current.withValue(scope) {
        try await client.respondToPermission("s", requestId: "r", optionId: "once")
      }
    }
    try await waitFor { await host.unheard.contains { $0["method"] == "permissions.respond" } }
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

  @Test func relockingDuringConnectionBlocksOnlyTheExternalAnswer() async throws {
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
    let scope = NotificationAnswerScope(
      owner: account.pairingAccount, host: known, store: setup.store, action: .choice,
      isActive: { true }, locks: { (locked.withLock { $0 }, false) })
    #expect(scope.isCurrent(signedIn: "account-a"))
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.2.3", platform: "ios"), deviceKey: { device },
      account: { "account-a" }, timing: fastTiming,
      connect: { _ in
        locked.withLock { $0 = true }
        return await host.connect()
      })
    let recorder = Recorder(channel.messages())
    let client = HostClient(channel: channel)
    await #expect(throws: CancellationError.self) {
      try await NotificationAnswerScope.$current.withValue(scope) {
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
