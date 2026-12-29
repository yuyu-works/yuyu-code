import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite(.timeLimit(.minutes(1))) struct CompanyRelayPairingTests {
  private let company = ServerInstance(
    id: "company", instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab",
    origin: "https://company.example.com", mode: .selfHosted, name: "Company",
    egress: .internalOnly, recovery: .companyOptional, minimumClientVersion: "1.0.0",
    modules: ["account"], identityProviders: [], endpoints: InstanceEndpoints(account: "https://company.example.com"))

  private final class PairingSocket: RelaySocket {
    let host = DiscoveringHost()
    let phone: MemoryTransport
    let computer: MemoryTransport
    let origin: String
    private let connected = Mutex(false)

    init(_ origin: String = ownRelay) {
      self.origin = origin
      (phone, computer) = MemoryTransport.pair()
    }

    var target: AccountHost {
      AccountHost(
        relayId: Relay.hostId(publicKey: host.key.publicKey), publicKey: host.key.publicKey, name: "Desk",
        platform: "darwin", relays: [origin],
        relayEndpoints: [RelayEndpoint(origin: origin, pin: ownPin, sendsToken: false)])
    }

    func pairing(
      owner: PairingAccount, store: KnownHostStore, group: PairGroup? = nil,
      check: @escaping @Sendable (URL) throws -> Void
    ) -> AccountPairing {
      let access = RemoteChannel.RelayAccess(
        token: { _ in nil }, account: { owner.id }, allowed: { false }, recheckOwnRelay: check,
        open: { [self] url, _ in
          try check(url)
          return self
        })
      let key = NoiseKeyPair()
      return AccountPairing(
        host: target, group: group, device: PairingDevice(name: "Phone", model: "iPhone"),
        client: ClientInfo(version: "1.0.0", platform: "ios", account: owner.id), deviceKey: { key },
        store: store, relay: access, timeout: .seconds(3))
    }

    func open() async throws {}
    func drained(below limit: Int) async {}
    func close() { phone.close() }

    func send(_ message: RelaySocketMessage) {
      switch message {
      case .text: connected.withLock { $0 = true }
      case .data(let frame): try? phone.send(frame)
      }
    }

    func receive() async throws -> RelaySocketMessage {
      let join = connected.withLock { pending in
        defer { pending = false }
        return pending
      }
      if join { return .text(#"{"type":"joined"}"#) }
      return .data(try await phone.receive())
    }
  }

  @Test func savedComputerRequiresACompanyListEvenBeforeSignIn() async throws {
    let owner = AccountSetup().account().pairingAccount
    let policy = InstancePolicy.evaluate(instance: company, appVersion: "1.0.0")
    let check = InstanceEgressGuard.relayCheck(instance: company, policy: { policy }, account: { owner })
    let socket = PairingSocket()
    defer { socket.close() }
    let file = FileManager.default.temporaryDirectory.appending(path: "pairing-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let store = KnownHostStore(file: file)
    let pairing = socket.pairing(owner: owner, store: store, check: check)
    var steps: [AccountPairing.Step] = []
    for await step in pairing.steps() { steps.append(step) }
    #expect(steps.last == .failed(.companyBlocked))
    #expect(store.hosts.isEmpty)
  }

  enum Scenario: CaseIterable, Sendable {
    case revokedWhileComparing, notifiedWhileComparing, revokedBeforeSaving, personal, signedOut
  }

  @MainActor @Test(arguments: Scenario.allCases)
  func rechecksTheJoinedRelayWhenConfirmingAndSaving(_ scenario: Scenario) async throws {
    let instance: ServerInstance = scenario == .personal ? .official() : company
    let owner: PairingAccount
    if scenario == .signedOut {
      owner = AccountSetup().account().pairingAccount
    } else {
      owner = await AccountSetup().signedIn().pairingAccount
    }
    try #require((owner.id == nil) == (scenario == .signedOut))
    let revokedBeforeMatch = scenario == .revokedWhileComparing || scenario == .notifiedWhileComparing
    let revoked = revokedBeforeMatch || scenario == .revokedBeforeSaving
    var listed = instance
    if revoked || scenario == .signedOut {
      listed.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [ownRelay])
    }
    let policy = Mutex(InstancePolicy.evaluate(instance: listed, appVersion: "1.0.0"))
    let check = InstanceEgressGuard.relayCheck(
      instance: instance, policy: { policy.withLock { $0 } }, account: { owner })
    let socket = PairingSocket()
    let links = PairingLinks(isLocked: { false }, account: { owner })
    let review = try #require(links.computers([socket.target]))
    review.confirm()
    try #require(review.begin())
    let file = FileManager.default.temporaryDirectory.appending(path: "pairing-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let store = KnownHostStore(file: file)
    let pairing = socket.pairing(owner: owner, store: store, check: check)
    let serving = Task { try await socket.host.serve(socket.computer, owner: .add) }
    defer { socket.close() }
    var compared = false
    var handedOff = false
    var saved = false
    for await step in pairing.steps(review: review) {
      switch step {
      case .compare(_, false):
        compared = true
        if revokedBeforeMatch {
          policy.withLock { $0 = InstancePolicy.evaluate(instance: instance, appVersion: "1.0.0") }
        }
        if scenario == .notifiedWhileComparing {
          links.accountChanged()
          #expect(socket.phone.isClosed)
        }
        await pairing.match(true)
      case .added(let known):
        handedOff = true
        if scenario == .revokedBeforeSaving {
          policy.withLock { $0 = InstancePolicy.evaluate(instance: instance, appVersion: "1.0.0") }
          #expect(throws: TransportError.closed) { _ = try review.accept(known, store: store) }
        } else {
          saved = try review.accept(known, store: store)
        }
      default: break
      }
    }
    #expect(compared)
    #expect(socket.phone.isClosed)
    socket.close()
    do {
      try await serving.value
    } catch TransportError.closed where revokedBeforeMatch {}
    let confirmed = socket.host.received.withLock { $0.contains(Discovery.confirmMessage) }
    #expect(confirmed == !revokedBeforeMatch)
    #expect(handedOff == !revokedBeforeMatch)
    #expect(saved == !revoked)
    #expect(KnownHostStore(file: file).hosts.isEmpty == revoked)
  }

  @MainActor @Test func groupKeepsTheComputerOnTheOtherRelay() async throws {
    let owner = await AccountSetup().signedIn().pairingAccount
    let first = PairingSocket()
    let second = PairingSocket("https://203.0.113.8:7443")
    var listed = company
    listed.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [first.origin, second.origin])
    let policy = Mutex(InstancePolicy.evaluate(instance: listed, appVersion: "1.0.0"))
    let check = InstanceEgressGuard.relayCheck(
      instance: company, policy: { policy.withLock { $0 } }, account: { owner })
    let targets = [first.target, second.target]
    let group = try #require(PairGroup(hosts: targets.map(\.relayId)))
    let links = PairingLinks(isLocked: { false }, account: { owner })
    let review = try #require(links.computers(targets))
    review.confirm()
    try #require(review.begin())
    let file = FileManager.default.temporaryDirectory.appending(path: "pairing-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let store = KnownHostStore(file: file)
    let withdrawn = first.pairing(owner: owner, store: store, group: group, check: check)
    let kept = second.pairing(owner: owner, store: store, group: group, check: check)
    let servingFirst = Task { try await first.host.serve(first.computer, owner: .add) }
    let servingSecond = Task { try await second.host.serve(second.computer, owner: .add) }
    defer {
      first.close()
      second.close()
    }
    for await step in withdrawn.steps(review: review) {
      guard case .compare(_, false) = step else { continue }
      for await other in kept.steps(review: review) {
        if case .compare(_, false) = other {
          listed.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [second.origin])
          policy.withLock { $0 = InstancePolicy.evaluate(instance: listed, appVersion: "1.0.0") }
          links.accountChanged()
          #expect(first.phone.isClosed)
          #expect(!second.phone.isClosed)
          await withdrawn.match(true)
          await kept.match(true)
        }
        if case .added(let known) = other { #expect(try review.accept(known, store: store)) }
      }
      await withdrawn.cancel()
    }
    first.close()
    second.close()
    do {
      try await servingFirst.value
    } catch TransportError.closed {}
    try await servingSecond.value
    #expect(!first.host.received.withLock { $0.contains(Discovery.confirmMessage) })
    #expect(KnownHostStore(file: file).hosts.map(\.publicKey) == [second.target.publicKey])
  }
}
