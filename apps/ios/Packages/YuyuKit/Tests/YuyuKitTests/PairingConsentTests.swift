import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@MainActor @Suite struct PairingConsentTests {
  private let cloud = HandoffService()
  private let key = NoiseKeyPair().publicKey
  private let week: TimeInterval = 7 * 24 * 60 * 60

  private var code: PairingCode {
    PairingCode(hostKey: key, secret: Data(repeating: 8, count: 32), addresses: [.init(host: "127.0.0.1", port: 44101)])
  }

  private func request(_ account: YuyuAccount, approval: DaemonApproval? = nil) async throws {
    var info = DaemonClientInfo(name: "Test", os: "Linux", arch: "arm64", version: "1")
    info.verifiedHostId = KnownHost.deviceId(key)
    _ = try await account.delegateDaemon(
      clientInfo: info, mode: .existing, owner: account.pairingAccount, approval: approval
    ) { true }
  }

  @Test(arguments: [false, true])
  func previewAlwaysIdentifiesTheKeyAndEffectiveRelay(direct: Bool) throws {
    let links = PairingLinks(isLocked: { false })
    let relay = HostRelay(id: Relay.hostId(publicKey: key), urls: [])
    let mixed = PairingCode(hostKey: key, secret: code.secret, addresses: direct ? code.addresses : [], relay: relay)
    let request = try #require(links.open(URL(string: mixed.link!)!))
    guard case .review(.addresses(_, let relays, let fingerprint)) = request.action else {
      Issue.record("Missing review")
      return
    }
    #expect(relays.contains(Relay.main))
    #expect(fingerprint == KeyFingerprint.of(key))
    #expect(links.confirm(request) != nil)
  }

  @Test func invalidatedLoginCannotConfirmAnOldTarget() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    let owner = account.pairingAccount
    let links = PairingLinks(isLocked: { false })
    let start = try #require(links.open(URL(string: code.link!)!))
    await account.signOut()
    #expect(links.confirm(start, owner: owner) == nil)
  }

  @Test(arguments: [0, 1, 31])
  func retiredRequestNeverReplaysOnRestart(days: Int) async throws {
    let clock = Mutex(Date())
    let now: @Sendable () -> Date = { clock.withLock { $0 } }
    let account = cloud.account(now: now)
    try await cloud.signIn(account)
    try await request(account)
    clock.withLock { $0.addTimeInterval(week - 1) }
    try await request(account)
    #expect(Set(cloud.ids).count == 1)
    clock.withLock { $0.addTimeInterval(1 + Double(days * 86400)) }
    let reopened = cloud.account(now: now)
    await #expect(throws: (any Error).self) { try await request(reopened) }
    let retry = PairingStart().bound(to: reopened.pairingAccount, retrying: code)
    await #expect(throws: (any Error).self) { try await request(reopened, approval: retry.approval) }
    #expect(cloud.ids.count == 2)
  }

  @Test func clockRollbackCannotRenewARequest() async throws {
    let clock = Mutex(Date())
    let account = cloud.account(now: { clock.withLock { $0 } })
    try await cloud.signIn(account)
    try await request(account)
    clock.withLock { $0.addTimeInterval(-60) }
    await #expect(throws: (any Error).self) { try await request(account) }
    #expect(cloud.ids.count == 1)
  }

  @Test func rejectedDeliveryCancelledDuringRefreshDiscardsOnlyTheReservation() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    cloud.state.withLock { state in
      state.failure = "deliver-retry"
      state.hook = { phase in
        if phase == "refresh" { throw CancellationError() }
      }
    }
    await #expect(throws: (any Error).self) { try await request(account) }
    try await waitFor { [cloud] in cloud.steps.contains("discard") }
    #expect(cloud.steps == ["prepare", "deliver", "discard"])
  }

  @Test(arguments: ["decline", "drift", "allow", "duplicate", "interrupt"])
  func renewalNeedsANewLiveDecision(choice: String) async throws {
    let clock = Mutex(Date())
    let account = cloud.account(now: { clock.withLock { $0 } })
    try await cloud.signIn(account)
    try await request(account)
    clock.withLock { $0.addTimeInterval(week) }
    let links = PairingLinks(isLocked: { false }, account: { account.pairingAccount })
    let active = Mutex(true)
    let start = links.review(.code(code))
    let owner = account.pairingAccount
    let prompts = Mutex(0)
    let approved = links.confirm(
      start, owner: owner,
      confirmReplacement: { [cloud] reason in
        prompts.withLock { $0 += 1 }
        #expect(reason == .expired)
        #expect(cloud.steps == ["prepare", "deliver"])
        if choice == "interrupt" { active.withLock { $0 = false } }
        if choice == "drift" {
          cloud.secrets.secrets.withLock { items in
            if let key = items.keys.first(where: { $0.hasPrefix("yuyu-daemon-retry-") }) {
              items[key] = Data(repeating: 2, count: 32)
            }
          }
        }
        return choice != "decline"
      })
    let proof = try #require(approved?.attempt.approval)
    var info = DaemonClientInfo(name: "Test", os: "Linux", arch: "arm64", version: "1")
    info.verifiedHostId = KnownHost.deviceId(key)
    let result = try? await account.delegateDaemon(clientInfo: info, mode: .new, owner: owner, approval: proof) {
      active.withLock { $0 }
    }
    let succeeded = result != nil
    #expect(succeeded == (choice == "allow" || choice == "duplicate"))
    await #expect(throws: CancellationError.self) { try await request(account, approval: proof) }
    #expect(prompts.withLock { $0 } == 1)
    #expect(cloud.ids.count == (succeeded ? 2 : 1))
    #expect(Set(cloud.ids).count == cloud.ids.count)
  }

  @Test func interruptedPreviewCannotResumeOrBeConfirmedByANewLogin() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    let links = PairingLinks(isLocked: { false }, account: { account.pairingAccount })
    let short = links.review(.shortCode("K7M9-P4X2"))
    _ = links.confirm(short)
    links.interrupt()
    #expect(links.resolved(code, for: short) == nil)
    let target = links.review(.code(code))
    await account.signOut()
    try await cloud.signIn(account)
    let stale = links.confirm(target, owner: account.pairingAccount)
    #expect(stale == nil)
    links.accountChanged()
    #expect(!links.hasTarget)
    #expect(cloud.ids.isEmpty)
  }

  @Test func discoveryCannotCommitBeforeConfirmationOrAfterInterruption() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    let links = PairingLinks(isLocked: { false }, account: { account.pairingAccount })
    let store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
    let first = AccountHost(
      relayId: Relay.hostId(publicKey: key), publicKey: key, name: "Untrusted", platform: "linux", relays: [Relay.main])
    let host = KnownHost(name: "Test", publicKey: key, addresses: [])
    let prompt = try #require(links.computers([first]))
    #expect(try !prompt.accept(host, store: store))
    #expect(!prompt.begin())
    prompt.confirm()
    #expect(prompt.begin())
    prompt.confirm()
    #expect(!prompt.begin())
    let other = KnownHost(name: "Test", publicKey: NoiseKeyPair().publicKey, addresses: [])
    #expect(try !prompt.accept(other, store: store))
    links.interrupt()
    #expect(try !prompt.accept(host, store: store))
    #expect(store.hosts.isEmpty)
    let fresh = try #require(links.computers([first]))
    fresh.confirm()
    #expect(try !fresh.accept(host, store: store))
    #expect(fresh.begin())
    #expect(try fresh.accept(host, store: store))
    #expect(try !fresh.accept(host, store: store))
    #expect(store.hosts == [host])
  }

  @Test(arguments: [false, true])
  func groupReviewTracksOnlyUnresolvedConfirmations(secondConfirmed: Bool) throws {
    let account = cloud.account()
    let links = PairingLinks(isLocked: { false }, account: { account.pairingAccount })
    let other = NoiseKeyPair().publicKey
    let hosts = [key, other].map {
      AccountHost(
        relayId: Relay.hostId(publicKey: $0), publicKey: $0, name: "Test", platform: "linux", relays: [Relay.main])
    }
    let review = try #require(links.computers(hosts))
    review.confirm()
    #expect(review.begin())
    try review.sendConfirmation(for: key) {}
    if secondConfirmed { try review.sendConfirmation(for: other) {} }
    review.resolve(key)
    #expect(review.current)
    links.interrupt()
    #expect(links.needsDeviceReview == secondConfirmed)
  }

  @Test func interruptionBeforeCodesMatchNeedsNoReview() throws {
    let account = cloud.account()
    let suite = "test-pairing-" + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func launch() -> PairingLinks {
      PairingLinks(isLocked: { false }, account: { account.pairingAccount }, defaults: defaults)
    }
    let links = launch()
    let target = AccountHost(
      relayId: Relay.hostId(publicKey: key), publicKey: key, name: "Test", platform: "linux", relays: [Relay.main])
    let prompt = try #require(links.computers([target]))
    #expect(!launch().needsDeviceReview)
    prompt.cancel()
    #expect(defaults.persistentDomain(forName: suite)?.isEmpty != false)
    let next = try #require(links.computers([target]))
    next.confirm()
    #expect(next.begin())
    #expect(!launch().needsDeviceReview)
    links.interrupt()
    #expect(!links.needsDeviceReview)
    #expect(!launch().needsDeviceReview)
    #expect(cloud.steps.isEmpty)
  }

  @Test(arguments: [false, true])
  func backgroundCannotReuseOrRewriteAnExistingRequest(expired: Bool) async throws {
    let clock = Mutex(Date())
    let account = cloud.account(now: { clock.withLock { $0 } })
    try await cloud.signIn(account)
    try await request(account)
    let records = cloud.secrets.secrets.withLock { $0 }
    if expired { clock.withLock { $0.addTimeInterval(week) } }
    var info = DaemonClientInfo(name: "Changed", os: "Linux", arch: "arm64", version: "1")
    info.verifiedHostId = KnownHost.deviceId(key)
    await #expect(throws: CancellationError.self) {
      _ = try await account.delegateDaemon(
        clientInfo: info, mode: .existing, owner: account.pairingAccount, backfill: true
      ) { true }
    }
    #expect(cloud.secrets.secrets.withLock { $0 == records })
    #expect(cloud.steps == ["prepare", "deliver"])
  }
}
