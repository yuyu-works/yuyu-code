import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite @MainActor struct DaemonReapprovalTests {
  let cloud = HandoffService()
  let host = TestHost()
  let phone = NoiseKeyPair()

  private var code: PairingCode {
    PairingCode(
      hostKey: host.key.publicKey, secret: Data(repeating: 53, count: 32),
      addresses: [DirectAddress(host: "127.0.0.1", port: 49120)])
  }

  private func review(_ account: YuyuAccount) throws -> DaemonApproval {
    let links = PairingLinks(isLocked: { false })
    let start = try #require(links.open(URL(string: code.link!)!))
    let confirmed = links.confirm(start, owner: account.pairingAccount, confirmReplacement: { _ in true })
    let decision = try #require(confirmed)
    return try #require(decision.attempt.approval)
  }

  private func request(
    _ account: YuyuAccount, _ approval: DaemonApproval? = nil, target: String? = nil,
    allowed: @Sendable () async -> Bool = { true }
  ) async throws {
    var info = DaemonClientInfo(name: "same name", os: "Linux", arch: "arm64", version: "1")
    info.verifiedHostId = target ?? KnownHost.deviceId(code.hostKey)
    _ = try await account.delegateDaemon(
      clientInfo: info, mode: .existing, owner: account.pairingAccount, approval: approval, isAuthorized: allowed)
  }

  private func fail(_ account: YuyuAccount, _ reason: String, _ approval: DaemonApproval? = nil) async {
    cloud.state.withLock { $0.failure = reason }
    await #expect(throws: (any Error).self) { try await request(account, approval) }
    cloud.state.withLock { $0.failure = "" }
  }

  private func pair(
    _ account: YuyuAccount, _ mode: DaemonDelegationMode, answer: TestHost.Answer = .add
  ) async throws {
    let owner = account.pairingAccount
    let links = PairingLinks(isLocked: { false })
    let start = try #require(links.open(URL(string: code.link!)!))
    let confirmed = links.confirm(start, owner: owner, confirmReplacement: { _ in true })
    let decision = try #require(confirmed)
    try #require(decision.input == .code(code))
    let attempt = decision.attempt
    let channel = RemoteChannel(
      pairing: code, device: PairingDevice(name: "Phone", model: "Phone"),
      client: ClientInfo(version: "1", platform: "ios"), deviceKey: { [phone] in phone }, link: attempt,
      timing: fastTiming, connect: { [host] _ in await host.connect() })
    links.track(channel, for: start)
    await host.offer(features: [accountAttachFeature, "pairing-rollback-v2"], daemon: HandoffService.metadata)
    await host.open(code: code.secret, answer: answer)
    do {
      _ = try await channel.pair()
      let snapshot = try #require(await channel.latestAttachSnapshot)
      let result = try await channel.attachDaemonAccount(
        using: account, owner: owner, snapshot: snapshot, mode: mode,
        isAuthorized: { links.allows(.code(code), for: start) && links.isPending(channel) },
        commit: { try links.accept(channel, for: start) != nil })
      #expect(result.status == .attached)
      #expect(channel.pendingHost?.pairingApproval == nil)
      await channel.stop()
    } catch {
      await links.discard(channel)
      throw error
    }
  }

  @Test(arguments: ["conflict", "revoked", "limit"])
  func freshReviewCanReapply(reason: String) async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    cloud.state.withLock { $0.failure = "prepare-" + reason }
    await #expect(throws: AccountServiceError.self) { try await pair(account, .new) }
    #expect(cloud.steps == ["prepare"])
    cloud.state.withLock { $0.failure = "" }
    try await pair(account, .existing)
    #expect(cloud.steps == ["prepare", "prepare", "deliver"])
    #expect(Set(cloud.ids).count == (reason == "revoked" ? 2 : 1))
  }

  @Test(arguments: ["prepare-conflict", "prepare-revoked"])
  func reopenedAfterLostPrepareRequiresFreshConsent(failure: String) async throws {
    let first = cloud.account()
    try await cloud.signIn(first)
    await fail(first, "prepare-lost")
    #expect(cloud.steps == ["prepare"])
    let second = cloud.account()
    await fail(second, failure, try review(second))
    #expect(cloud.steps == ["prepare", "prepare"])
    #expect(Set(cloud.ids).count == 1)
    let reopened = cloud.account()
    await #expect(throws: AccountServiceError.self) { try await request(reopened) }
    #expect(cloud.steps == ["prepare", "prepare"])
    // Only the issuer decides whether the undelivered reservation is available again.
    try await pair(reopened, .existing)
    #expect(cloud.steps == ["prepare", "prepare", "prepare", "deliver"])
    // The process-local proof did not survive the restart.
    #expect(Set(cloud.ids).count == 1)
  }

  @Test func reopenedAfterDeliveryLossNeverAssumesExpiry() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "deliver-lost")
    for _ in 0..<2 {
      let reopened = cloud.account()
      await fail(reopened, "prepare-conflict", try review(reopened))
    }
    #expect(cloud.steps == ["prepare", "deliver", "prepare", "prepare"])
    #expect(Set(cloud.ids).count == 1)
  }

  @Test func retryReusesTheRequestEvenWhenRevoked() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-conflict")
    let retry = PairingStart().bound(to: account.pairingAccount, retrying: code)
    await fail(account, "prepare-revoked", retry.approval)
    let next = PairingStart().bound(to: account.pairingAccount, retrying: code)
    await fail(account, "prepare-revoked", next.approval)
    #expect(cloud.steps == ["prepare", "prepare", "prepare"])
    #expect(Set(cloud.ids).count == 1)
    let approved = try review(account)
    try await request(account, approved)
    await #expect(throws: CancellationError.self) { try await request(account, approved) }
    #expect(Set(cloud.ids).count == 2)
    #expect(cloud.steps.suffix(2) == ["prepare", "deliver"])
    #expect(cloud.ids.count == 4)
  }

  @Test(arguments: ["prepare-conflict", "prepare-limit", "prepare-lost", "deliver-lost", "deliver-revoked"])
  func replacementSurvivesAnUncertainAnswer(failure: String) async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-revoked")
    let queued = try review(account)
    await fail(account, failure, try review(account))
    #expect(cloud.ids.count == 2)
    #expect(Set(cloud.ids).count == 2)
    await #expect(throws: CancellationError.self) { try await request(account, queued) }
    let restarted = cloud.account()
    await #expect(throws: AccountServiceError.self) { try await request(restarted) }
    #expect(cloud.ids.count == 2)
    try await request(restarted, review(restarted))
    #expect(cloud.ids.count == 3)
    #expect(Set(cloud.ids.suffix(2)).count == 1)
    #expect(!cloud.steps.contains("logout") && !cloud.steps.contains("discard"))
  }

  @Test func earlierAndConcurrentReviewsCannotUseALaterRevocation() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    let earlier = try review(account)
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    cloud.state.withLock {
      $0.failure = "prepare-revoked"
      $0.hook = { _ in for await _ in gate {} }
    }
    let inFlight = Task { try await request(account) }
    try await waitFor { [cloud] in cloud.steps == ["prepare"] }
    let queued = try review(account)
    await #expect(throws: CancellationError.self) { try await request(account, review(account)) }
    release.finish()
    await #expect(throws: AccountServiceError.self) { try await inFlight.value }
    cloud.state.withLock {
      $0.hook = nil; $0.failure = ""
    }
    for stale in [earlier, queued] {
      await #expect(throws: CancellationError.self) { try await request(account, stale) }
    }
    #expect(cloud.steps == ["prepare"])
    try await request(account, review(account))
    #expect(Set(cloud.ids).count == 2)
  }

  @Test func lookupReadingAndCancelledPromptsGrantNothing() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    let owner = account.pairingAccount
    let links = PairingLinks(isLocked: { false })
    let short = try #require(links.open(URL(string: "https://\(YuyuBrand.host)/pair#K7M9-P4X2")!))
    let lookup = try #require(links.confirm(short, owner: owner))
    #expect(lookup.attempt.approval == nil)
    let resolved = try #require(links.resolved(code, for: short))
    #expect(resolved.bound(to: owner).approval == nil)
    let decision = try #require(links.confirm(resolved, owner: owner))
    #expect(decision.attempt.approval?.reviewed == true)
    #expect(links.confirm(resolved, owner: owner) == nil)
    let replacement = try #require(links.open(URL(string: code.link!)!))
    links.cancel(replacement)
    #expect(links.confirm(replacement, owner: owner) == nil)
    #expect(PairingStart(pasting: code.link).bound(to: owner).approval == nil)
    #expect(PairingStart().bound(to: owner).approval == nil)
    #expect(cloud.steps.isEmpty)
  }

  @Test(arguments: [UInt8(0), UInt8(1)])
  func undatedLegacyMarkersRequireSeparateReplacementConsent(marker: UInt8) async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-lost")
    let key = try #require(cloud.secrets.secrets.withLock { $0.keys.first { $0.hasPrefix("yuyu-daemon-retry-") } })
    let data = try #require(try cloud.secrets.read(account: key))
    let stored = try JSONDecoder().decode(JSONValue.self, from: data)
    let nonce = try #require(stored["nonce"]?.stringValue.flatMap { Data(base64Encoded: $0) })
    try cloud.secrets.write(nonce, account: key)
    try cloud.secrets.write(Data([marker]), account: key + "-conflict")
    let restarted = cloud.account()
    await #expect(throws: AccountServiceError.self) { try await request(restarted) }
    #expect(cloud.ids.count == 1)
    let links = PairingLinks(isLocked: { false })
    let prompt = try #require(links.open(URL(string: code.link!)!))
    let initial = links.confirm(prompt, owner: restarted.pairingAccount)
    await #expect(throws: CancellationError.self) { try await request(restarted, initial?.attempt.approval) }
    #expect(cloud.ids.count == 1)
    try await request(restarted, review(restarted))
    #expect(Set(cloud.ids).count == 2)
  }

  @Test func malformedCreationDateRequiresANewDecision() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-lost")
    let key = try #require(cloud.secrets.secrets.withLock { $0.keys.first { $0.hasPrefix("yuyu-daemon-retry-") } })
    let data = try #require(try cloud.secrets.read(account: key))
    var stored = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    stored["created"] = "invalid"
    try cloud.secrets.write(JSONSerialization.data(withJSONObject: stored), account: key)
    let restarted = cloud.account()
    await #expect(throws: AccountServiceError.self) { try await request(restarted) }
    #expect(cloud.ids.count == 1)
    try await request(restarted, review(restarted))
    #expect(Set(cloud.ids).count == 2)
  }

  @Test func rejectedOrCancelledPairingCannotConsumeAReplacement() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-revoked")
    await #expect(throws: PairingError.self) { try await pair(account, .existing, answer: .reject) }
    let cancelled = try review(account)
    let checks = Mutex(0)
    await #expect(throws: CancellationError.self) {
      try await request(account, cancelled) {
        checks.withLock {
          $0 += 1; return $0 == 1
        }
      }
    }
    await #expect(throws: CancellationError.self) { try await request(account, cancelled) }
    #expect(cloud.steps == ["prepare"])
    let fresh = try review(account)
    await #expect(throws: AccountServiceError.self) { try await request(account) }
    try await request(account, fresh)
    #expect(Set(cloud.ids).count == 2)
    #expect(cloud.steps == ["prepare", "prepare", "deliver"])
  }

  @Test func approvalIsBoundToTheTargetServiceAndLogin() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-revoked")
    let approved = try review(account)
    let other = cloud.account(base: URL(string: "https://other.invalid"))
    await #expect(throws: CancellationError.self) { try await request(other, approved) }
    await #expect(throws: CancellationError.self) { try await request(account, approved, target: "other") }
    for id in ["account-b", "account-a"] {
      await account.signOut()
      try await cloud.signIn(account, as: id)
      await #expect(throws: CancellationError.self) { try await request(account, approved) }
    }
    await #expect(throws: AccountServiceError.self) { try await request(account) }
    #expect(cloud.steps == ["prepare", "logout", "logout"])
    // Returning to the same account cannot revive a previous login's proof.
    try await request(account, review(account))
    #expect(Set(cloud.ids).count == 1)
  }

  @Test func refreshCannotProveARevokedPrepare() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-conflict")
    let restarted = cloud.account()
    cloud.state.withLock { $0.failure = "refresh-revoked" }
    await #expect(throws: AccountServiceError.self) { try await request(restarted, review(restarted)) }
    cloud.state.withLock { $0.failure = "" }
    #expect(cloud.steps == ["prepare"])
    try await request(restarted, review(restarted))
    #expect(Set(cloud.ids).count == 1)
  }

  @Test func aBearerRetryNeverRotatesTwice() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    await fail(account, "prepare-revoked")
    cloud.state.withLock {
      $0.failure = "prepare-twice"
      $0.hook = { [cloud] phase in
        if phase == "prepare" { cloud.state.withLock { $0.failure = "" } }
      }
    }
    try await request(account, review(account))
    cloud.state.withLock { $0.hook = nil }
    #expect(cloud.steps == ["prepare", "prepare", "prepare", "deliver"])
    #expect(Set(cloud.ids).count == 2)
    #expect(Set(cloud.ids.suffix(2)).count == 1)
  }

  @Test func lateRevocationAfterConnectionChangeNeedsRechecking() async throws {
    let account = cloud.account()
    try await cloud.signIn(account)
    let connected = Mutex(true)
    cloud.state.withLock {
      $0.failure = "prepare-revoked"
      $0.hook = { _ in connected.withLock { $0 = false } }
    }
    await #expect(throws: AccountServiceError.self) {
      try await request(account) { connected.withLock { $0 } }
    }
    cloud.state.withLock {
      $0.failure = ""; $0.hook = nil
    }
    try await request(account, review(account))
    #expect(Set(cloud.ids).count == 1)
  }

  private struct BrokenStore: SecretStore {
    let base: MemorySecrets
    var writeFirst = false

    func read(account: String) throws -> Data? { try base.read(account: account) }
    func add(_ secret: Data, account: String) throws -> Data { try base.add(secret, account: account) }
    func delete(account: String) throws { try base.delete(account: account) }
    func write(_ secret: Data, account: String) throws {
      if account.hasPrefix("yuyu-daemon-retry-") {
        if writeFirst { try base.write(secret, account: account) }
        throw CancellationError()
      }
      try base.write(secret, account: account)
    }
  }

  @Test func uncertainWriteCannotProveRevocation() async throws {
    let broken = cloud.account(store: BrokenStore(base: cloud.secrets, writeFirst: true))
    try await cloud.signIn(broken)
    await fail(broken, "prepare-revoked")
    let restored = cloud.account()
    try await request(restored, review(restored))
    #expect(cloud.steps == ["prepare", "prepare", "deliver"])
    #expect(Set(cloud.ids).count == 1)
  }

  @Test func failedConflictAndRotationWritesStayClosed() async throws {
    let broken = cloud.account(store: BrokenStore(base: cloud.secrets))
    try await cloud.signIn(broken)
    await fail(broken, "prepare-revoked")
    let restored = cloud.account()
    await #expect(throws: CancellationError.self) { try await request(restored) }
    #expect(cloud.steps == ["prepare"])
    await fail(restored, "prepare-revoked", try review(restored))
    #expect(Set(cloud.ids).count == 1)
    await #expect(throws: CancellationError.self) { try await request(broken, review(broken)) }
    #expect(cloud.steps == ["prepare", "prepare"])
    try await request(restored, review(restored))
    #expect(Set(cloud.ids).count == 2)
  }
}
