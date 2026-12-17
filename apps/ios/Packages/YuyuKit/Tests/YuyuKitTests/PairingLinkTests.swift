import Foundation
import Testing

@testable import YuyuKit

@Suite @MainActor struct PairingLinkTests {
  private final class Lock {
    var state = AppLockState(isEnabled: true, locked: false)
    func leave() {
      _ = state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 0)
    }
  }

  private let lock: Lock
  private let links: PairingLinks

  init() {
    let lock = Lock()
    self.lock = lock
    links = PairingLinks(isLocked: { lock.state.locked })
  }

  private let code = PairingCode(
    hostKey: Data(repeating: 0x11, count: 32), secret: Data(repeating: 0x22, count: 32),
    addresses: [.init(host: "127.0.0.1", port: 48123), .init(host: "::1", port: 4040)])

  @Test(arguments: [PairingError.requestRevoked, .conflict, .checkDevices])
  func accountFailureRetiresThePairedCodeUntilAFreshReview(error: PairingError) throws {
    let used = links.review(.code(code))
    try #require(links.confirm(used) == .code(code))
    #expect(links.retry(used, after: error) == nil)
    #expect(!links.hasTarget)
    #expect(!links.allows(.code(code), for: used))

    let fresh = PairingCode(hostKey: code.hostKey, secret: Data(repeating: 19, count: 32), addresses: code.addresses)
    let next = links.review(.code(fresh))
    #expect(links.confirm(used) == nil)
    #expect(!links.allows(.code(fresh), for: next))
    #expect(links.confirm(next) == .code(fresh))
    #expect(links.confirm(next) == nil)
  }

  @Test func lookupOrDialFailureStillNeedsAnotherDecision() throws {
    for input in [PairingInput.shortCode("K7M9P4X2"), .code(code)] {
      let original = links.review(input)
      try #require(links.confirm(original) == input)
      let retry = try #require(links.retry(original, after: .unreachable))
      #expect(retry.id != original.id)
      #expect(!links.allows(input, for: retry))
      #expect(links.confirm(retry) == input)
    }
  }

  @Test(arguments: ["yuyu://pairing", PairingCode.page, PairingCode.page + "/ios"])
  func openingNeverHandsTheCodeToTheReader(base: String) throws {
    let fragment = try #require(code.encode())
    let url = try #require(URL(string: "\(base)?name=Forged&token=hidden#\(fragment)"))
    let request = try #require(links.open(url))
    #expect(
      request.action
        == .review(
          .addresses(
            direct: ["127.0.0.1:48123", "[::1]:4040"], relays: [],
            fingerprint: KeyFingerprint.of(code.hostKey))))
    #expect(links.confirm(request) == .code(code))
    #expect(links.confirm(request) == nil)
  }

  @Test(arguments: ["yuyu://pairing", PairingCode.page])
  func onlyConsentReleasesAShortCodeForRedemption(base: String) throws {
    let request = try #require(links.open(URL(string: "\(base)#k7m9p4x2")!))
    #expect(request.action == .review(.shortCode("K7M9-P4X2")))
    #expect(links.confirm(request) == .shortCode("K7M9-P4X2"))
    #expect(links.confirm(request) == nil)
  }

  @Test func replacingTheLinkRevokesTheOldButtonsEvenForTheSameAddress() throws {
    let other = PairingCode(hostKey: code.hostKey, secret: Data(repeating: 0x33, count: 32), addresses: code.addresses)
    let firstLink = try #require(code.link)
    let secondLink = try #require(other.link)
    let first = try #require(links.open(URL(string: firstLink)!))
    let second = try #require(links.open(URL(string: secondLink)!))
    #expect(first.action == second.action)
    #expect(links.confirm(first) == nil)
    links.cancel(first)
    #expect(links.confirm(second) == .code(other))
  }

  @Test func cancellationAndReopeningNeverReuseConsent() throws {
    let url = URL(string: "yuyu://pairing#K7M9-P4X2")!
    let dismissed = try #require(links.open(url))
    links.cancel(dismissed)
    #expect(links.confirm(dismissed) == nil)
    let first = try #require(links.open(url))
    let repeated = try #require(links.open(url))
    #expect(links.confirm(first) == nil)
    #expect(links.confirm(repeated) == .shortCode("K7M9-P4X2"))
    let next = try #require(links.open(url))
    #expect(links.confirm(repeated) == nil)
    links.cancel(next)
    #expect(links.confirm(next) == nil)
  }

  @Test func relayPreviewUsesOnlyOriginsAndPublicKeyFingerprint() throws {
    let relay = HostRelay(
      id: Relay.hostId(publicKey: code.hostKey), urls: ["https://relay.test"],
      own: OwnRelayEndpoint(url: "https://other.test:444", pin: Data(repeating: 1, count: 32).base64URL))
    let target = PairingCode(hostKey: code.hostKey, secret: code.secret, addresses: [], relay: relay)
    let fragment = try #require(target.encode())
    let url = try #require(URL(string: "yuyu://user:password@pairing?name=Fake&token=hidden#\(fragment)"))
    let request = try #require(links.open(url))
    #expect(
      request.action
        == .review(
          .addresses(
            direct: [], relays: ["https://relay.test", "https://other.test:444"],
            fingerprint: KeyFingerprint.of(code.hostKey))))
    links.cancel(request)
    #expect(links.confirm(request) == nil)
  }

  @Test func computersOnTheSameRelayHaveDistinctPreviews() throws {
    func preview(key: Data, secret: Data) throws -> PairingStart.Action {
      let relay = HostRelay(id: Relay.hostId(publicKey: key), urls: ["https://relay.test"])
      let target = PairingCode(hostKey: key, secret: secret, addresses: [], relay: relay)
      let link = try #require(target.link)
      return try #require(links.open(URL(string: link)!)).action
    }
    let first = try preview(key: code.hostKey, secret: code.secret)
    let other = Data(repeating: 0x33, count: 32)
    #expect(try preview(key: other, secret: code.secret) != first)
    #expect(try preview(key: code.hostKey, secret: other) == first)
  }

  @Test(arguments: ["", "#", "?code=K7M9-P4X2", "#malformed", "#K7M9-P4X0", "#abcd?token=private"])
  func scannerFallbackRevokesPendingConsent(suffix: String) throws {
    let first = try #require(links.open(URL(string: "yuyu://pairing#K7M9-P4X2")!))
    let request = try #require(links.open(URL(string: PairingCode.page + suffix)!))
    #expect(request.action == (suffix.hasPrefix("#") && suffix.count > 1 ? .invalid : .scan))
    #expect(links.confirm(first) == nil)
    #expect(links.confirm(request) == nil)
  }

  @Test(arguments: [
    "http://code.anzhiyu.com/pair", "https://code.anzhiyu.com.evil.test/pair",
    "https://code.anzhiyu.com/paired", "yuyu://home", "other://pairing",
  ])
  func unrelatedLinksCannotStartPairing(base: String) {
    #expect(links.open(URL(string: base + "#K7M9-P4X2")!) == nil)
  }

  @Test func neverAuthorizesAnAddresslessResult() throws {
    let empty = PairingCode(hostKey: code.hostKey, secret: code.secret, addresses: [])
    let link = try #require(empty.link)
    let request = try #require(links.open(URL(string: link)!))
    #expect(links.confirm(request) == nil)
    let lookup = try #require(links.open(URL(string: "yuyu://pairing#K7M9-P4X2")!))
    _ = links.confirm(lookup)
    let target = try #require(links.resolved(empty, for: lookup))
    #expect(links.confirm(target) == nil)
    #expect(!links.allows(.code(empty), for: target))
  }

  @Test func explicitPasteStillReadsImmediately() throws {
    let link = try #require(code.link)
    #expect(PairingStart(pasting: link).action == .read(.code(code)))
    #expect(PairingStart(pasting: "k7m9p4x2").action == .read(.shortCode("K7M9-P4X2")))
    #expect(PairingStart().action == .scan)
    #expect(PairingStart(pasting: "bad").action == .invalid)
  }

  @Test func shortCodeApprovalCannotApproveTheResolvedComputer() throws {
    let lookup = try #require(links.open(URL(string: "yuyu://pairing#K7M9-P4X2")!))
    #expect(links.resolved(code, for: lookup) == nil)
    lock.leave()
    #expect(links.confirm(lookup) == nil)
    lock.state.didUnlock()
    #expect(links.confirm(lookup) == .shortCode("K7M9-P4X2"))
    #expect(!links.allows(.code(code), for: lookup))
    let target = try #require(links.resolved(code, for: lookup))
    #expect(
      target.action
        == .review(
          .addresses(
            direct: ["127.0.0.1:48123", "[::1]:4040"], relays: [],
            fingerprint: KeyFingerprint.of(code.hostKey))))
    #expect(links.resolved(code, for: lookup) == nil)
    #expect(links.confirm(lookup) == nil)
    #expect(!links.allows(.code(code), for: target))
    lock.leave()
    #expect(links.confirm(target) == nil)
    links.cancel(target)
    #expect(links.confirm(target) == nil)
  }

  @Test func staleRedemptionIsDiscardedAfterCancellationOrReplacement() throws {
    let url = URL(string: "yuyu://pairing#K7M9-P4X2")!
    let a = try #require(links.open(url))
    var cancellations = 0
    _ = links.confirm(a) { cancellations += 1 }
    let b = try #require(links.open(url))
    #expect(cancellations == 1)
    #expect(links.resolved(code, for: a) == nil)
    _ = links.confirm(b) { cancellations += 1 }
    links.cancel(b)
    #expect(cancellations == 2)
    #expect(links.resolved(code, for: b) == nil)
  }

  @Test func approvalIsNeededAtEachBoundaryAndNeverMovesBetweenRequests() throws {
    var effects: [String] = []
    let url = URL(string: "yuyu://pairing#K7M9-P4X2")!
    let lookup = try #require(links.open(url))
    func begin(_ request: PairingStart) {
      switch links.confirm(request) {
      case .shortCode: effects.append("redeem")
      case .code: effects.append("connect")
      case nil: break
      }
    }
    func resume(_ request: PairingStart, _ operation: String) {
      if links.allows(.code(code), for: request) { effects.append(operation) }
    }
    lock.leave()
    begin(lookup)
    lock.state.didUnlock()
    resume(lookup, "connect")
    #expect(effects.isEmpty)
    begin(lookup)
    begin(lookup)
    let target = try #require(links.resolved(code, for: lookup))
    for operation in ["connect", "request", "attach"] { resume(target, operation) }
    #expect(effects == ["redeem"])
    begin(target)
    begin(target)
    resume(target, "request")
    resume(target, "attach")
    #expect(effects == ["redeem", "connect", "request", "attach"])
    let other = PairingCode(hostKey: code.hostKey, secret: Data(repeating: 9, count: 32), addresses: code.addresses)
    #expect(!links.allows(.code(other), for: target))
    _ = links.open(url)
    for operation in ["retry", "login", "localNetwork", "request", "attach"] { resume(target, operation) }
    #expect(effects == ["redeem", "connect", "request", "attach"])
  }

  @Test(arguments: [false, true])
  func lockingRevokesAuthorityEvenAcrossUnlock(main: Bool) throws {
    lock.state.setGuardsMain(main)
    let first = try #require(links.open(URL(string: code.link!)!))
    var cancellations = 0
    let input = try #require(links.confirm(first) { cancellations += 1 })
    lock.leave()
    #expect(!links.allows(input, for: first))
    links.interrupt()
    #expect(cancellations == 1)
    lock.state.didUnlock()
    #expect(!links.hasTarget)
    let next = try #require(links.open(URL(string: code.link!)!))
    #expect(!links.allows(input, for: first))
    #expect(links.confirm(first) == nil)
    #expect(!links.allows(input, for: next))
    #expect(links.confirm(next) == input)
    #expect(links.allows(input, for: next))
  }

  @Test func lateShortCodeCannotAdvanceAfterLock() throws {
    let lookup = try #require(links.open(URL(string: "yuyu://pairing#K7M9-P4X2")!))
    let input = try #require(links.confirm(lookup))
    lock.leave()
    #expect(!links.allows(input, for: lookup))
    #expect(links.resolved(code, for: lookup) == nil)
    links.interrupt()
    lock.state.didUnlock()
    #expect(!links.hasTarget)
    let next = try #require(links.open(URL(string: "yuyu://pairing#K7M9-P4X2")!))
    #expect(links.resolved(code, for: lookup) == nil)
    #expect(links.resolved(code, for: next) == nil)
    #expect(links.confirm(next) == input)
    #expect(links.resolved(code, for: next) != nil)
  }
}
