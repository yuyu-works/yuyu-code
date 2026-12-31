import Foundation
import Observation

/// A locally validated input. Redeeming a short code is a separate, networked operation.
public enum PairingInput: Equatable, Sendable {
  case code(PairingCode)
  case shortCode(String)

  public init?(_ text: String) {
    if let code = PairingCode(link: text) {
      self = .code(code)
    } else if let short = ShortPairingCode.normalize(text) {
      self = .shortCode(short)
    } else {
      return nil
    }
  }
}

/// Only a deliberate paste can start with a read. A link carries just a preview and an opaque id.
public struct PairingStart: Identifiable, Sendable {
  public enum Preview: Equatable, Sendable {
    case addresses(direct: [String], relays: [String], fingerprint: String? = nil)
    case shortCode(String)

    public var canConfirm: Bool {
      switch self {
      case .shortCode: true
      case .addresses(let direct, let relays, _): !direct.isEmpty || !relays.isEmpty
      }
    }
  }

  public enum Action: Equatable, Sendable {
    case scan
    case invalid
    case read(PairingInput)
    case review(Preview)
  }

  public let id = UUID()
  public let action: Action
  private(set) var account: PairingAccount?
  fileprivate(set) var approval: DaemonApproval?

  /// Try Again can recheck the same request, but never replace it.
  public func bound(to account: PairingAccount, retrying code: PairingCode? = nil) -> Self {
    var attempt = self
    attempt.account = account
    attempt.approval = code.map {
      DaemonApproval(owner: account, host: KnownHost.deviceId($0.hostKey), reviewed: false)
    }
    return attempt
  }

  fileprivate init(_ action: Action) { self.action = action }

  public init(pasting text: String? = nil) {
    guard let text else {
      action = .scan
      return
    }
    action = PairingInput(text).map(Action.read) ?? .invalid
  }
}

/// One outstanding scan, paste or external link, including while the app is locked or replacing a cover.
/// Never pass the original URL or the secret-bearing fragment to the pairing page.
@MainActor @Observable
public final class PairingLinks {
  private struct Target {
    let id: UUID
    let input: PairingInput
    let owner: PairingAccount?
    // Installing the cancellation handler consumes the prompt and authorizes this exact input.
    var onCancel: (() -> Void)?
    var channel: RemoteChannel?
  }

  private var target: Target?
  private var discovery: ComputerReview?
  public private(set) var interruption = 0
  public var suspended = false
  private static let reviewKey = "pairing.needsDeviceReview"
  private let defaults: UserDefaults?
  private var pending = Set<ObjectIdentifier>()
  private var discarding = Set<ObjectIdentifier>()
  public var needsDeviceReview = false {
    didSet { saveReviewState() }
  }

  // No code, endpoint or credential survives process death. An unfinished
  // session requires manual verification next launch, never an automatic dial.
  private func saveReviewState() {
    let value = needsDeviceReview || !pending.isEmpty || discovery?.hasPendingConfirmation == true
    guard let defaults, defaults.bool(forKey: Self.reviewKey) != value else { return }
    defaults.set(value, forKey: Self.reviewKey)
  }

  /// Invalidation must also reach a channel waiting for an account reply, even if its
  /// pairing page has already gone away.
  public func track(_ channel: RemoteChannel, for request: PairingStart) {
    guard current(request), target?.onCancel != nil, target?.channel == nil else { return }
    target?.channel = channel
    pending.insert(ObjectIdentifier(channel))
    saveReviewState()
  }

  public func isPending(_ channel: RemoteChannel) -> Bool {
    target?.channel === channel
  }

  /// This can finish after the original page closes or another link replaces it.
  public func discard(_ channel: RemoteChannel) async {
    let id = ObjectIdentifier(channel)
    guard discarding.insert(id).inserted else { return }
    defer { discarding.remove(id) }
    if isPending(channel) { target?.channel = nil }
    if await channel.abandonPairing() { needsDeviceReview = true }
    pending.remove(ObjectIdentifier(channel))
    saveReviewState()
  }

  private let isLocked: () -> Bool

  private let account: () -> PairingAccount?
  private let mainRelay: String

  public init(
    isLocked: @escaping () -> Bool, account: @escaping () -> PairingAccount? = { nil },
    mainRelay: String = Relay.main, defaults: UserDefaults? = nil
  ) {
    self.isLocked = isLocked
    self.account = account
    self.mainRelay = mainRelay
    self.defaults = defaults
    needsDeviceReview = defaults?.bool(forKey: Self.reviewKey) ?? false
  }

  private func current(_ request: PairingStart) -> Bool {
    guard !suspended, !isLocked(), let target, target.id == request.id else { return false }
    return target.owner === account() && target.owner?.isCurrent != false
  }

  public func accountChanged() {
    if let target, target.owner !== account() || target.owner?.isCurrent == false { interrupt() }
    if let discovery, !discovery.owner.isCurrent { interrupt() }
    discovery?.recheckRelays()
  }

  public func interrupt() {
    invalidate()
    interruption += 1
  }

  /// The welcome page normally has no lock cover. A link needs one there, too.
  public var hasTarget: Bool { target != nil || discovery != nil }

  public func open(_ url: URL) -> PairingStart? {
    let scheme = url.scheme == YuyuBrand.urlScheme && url.host() == "pairing"
    let universal =
      url.scheme == "https" && url.host() == YuyuBrand.host
      && (url.path() == "/pair" || url.path().hasPrefix("/pair/"))
    guard scheme || universal else { return nil }
    invalidate()
    guard let fragment = url.fragment(), !fragment.isEmpty else { return PairingStart(.scan) }
    guard let input = PairingInput(fragment) else { return PairingStart(.invalid) }
    return review(input)
  }

  public func review(_ input: PairingInput) -> PairingStart {
    invalidate()
    let preview: PairingStart.Preview
    switch input {
    case .shortCode(let short):
      preview = .shortCode(short)
    case .code(let code):
      // The wire decoder limits hosts to ASCII and validates relay origins without credentials.
      let direct = code.addresses.map {
        let host = $0.host.contains(":") ? "[\($0.host)]" : $0.host
        return "\(host):\($0.port)"
      }
      var relays = code.relay?.urls ?? []
      if let relay = code.relay, relay.mayUseOfficial(main: mainRelay) {
        for url in Relay.relays(for: relay, main: mainRelay, last: nil) where !relays.contains(url) {
          relays.append(url)
        }
      }
      if let own = code.relay?.own { relays.append(own.url) }
      for endpoint in code.relay?.owns ?? [] where !relays.contains(endpoint.url) {
        relays.append(endpoint.url)
      }
      // Different computers can share a relay. Never use its supplied name or id as identity.
      let fingerprint = KeyFingerprint.of(code.hostKey)
      preview = .addresses(direct: direct, relays: relays, fingerprint: fingerprint)
    }
    let request = PairingStart(.review(preview))
    target = preview.canConfirm ? Target(id: request.id, input: input, owner: account()) : nil
    return request
  }

  private func invalidate() {
    discovery?.cancel()
    let previous = target
    target = nil
    previous?.onCancel?()
    if let channel = previous?.channel {
      channel.pendingHost?.stop()
      Task { await discard(channel) }
    }
  }

  /// Only an unsuccessful lookup or dial can reuse its input. By the time
  /// delegation fails, the computer has already consumed the pairing code.
  public func retry(_ request: PairingStart, after error: PairingError) -> PairingStart? {
    guard current(request), let target, target.onCancel != nil, target.channel == nil else { return nil }
    switch error {
    case .unreachable, .dropped: return review(target.input)
    default:
      cancel(request)
      return nil
    }
  }

  public func cancel(_ request: PairingStart) {
    guard target?.id == request.id else { return }
    invalidate()
  }

  /// Consume this button once, synchronously, before starting any work.
  public func confirm(_ request: PairingStart, onCancel: @escaping () -> Void = {}) -> PairingInput? {
    guard current(request), target?.onCancel == nil else { return nil }
    target?.onCancel = onCancel
    return target?.input
  }

  /// Only the button on a concrete target authorizes a replacement. A short
  /// code button approves lookup alone, even if the lookup eventually succeeds.
  public func confirm(
    _ request: PairingStart, owner: PairingAccount, onCancel: @escaping () -> Void = {},
    confirmReplacement: (@MainActor @Sendable (DaemonRenewal) async -> Bool)? = nil
  )
    -> (input: PairingInput, attempt: PairingStart)?
  {
    guard owner.isCurrent, target?.owner == nil || target?.owner === owner,
      let input = confirm(request, onCancel: onCancel)
    else { return nil }
    var attempt = request.bound(to: owner)
    if case .code(let code) = input {
      attempt.approval = DaemonApproval(
        owner: owner, host: KnownHost.deviceId(code.hostKey), reviewed: true, confirmReplacement: confirmReplacement)
    }
    return (input, attempt)
  }

  /// Lookup permits only the exchange. The returned computer needs its own decision and button id.
  public func resolved(_ code: PairingCode, for request: PairingStart) -> PairingStart? {
    guard current(request), let target, target.onCancel != nil, case .shortCode = target.input
    else {
      return nil
    }
    self.target = nil
    return review(.code(code))
  }

  public func allows(_ input: PairingInput, for request: PairingStart) -> Bool {
    guard current(request), let target else { return false }
    return target.id == request.id && target.onCancel != nil && target.input == input
  }

  /// No suspension between the last authorization check, the file write and app handoff.
  public func accept(_ channel: RemoteChannel, for request: PairingStart) throws -> KnownHost? {
    guard !Task.isCancelled, current(request), let target, target.onCancel != nil,
      target.channel == nil || target.channel === channel,
      case .code(let code) = target.input,
      let host = try channel.pendingHost?.accept(id: request.id, key: code.hostKey)
    else { return nil }
    self.target = nil
    pending.remove(ObjectIdentifier(channel))
    saveReviewState()
    return host
  }
}

extension PairingLinks {
  /// Discovery has a different handshake. Stage its welcome until the same
  /// foreground, account and target checks as a code pairing have passed.
  @MainActor @Observable public final class ComputerReview: Identifiable {
    public let id = UUID()
    public let preview: PairingStart.Preview
    public private(set) var active = true
    public private(set) var approved = false
    fileprivate let owner: PairingAccount
    private weak var links: PairingLinks?
    private var started = false
    private var remaining: Set<Data>
    private var confirmed = Set<Data>()
    @ObservationIgnored private var relays: [Data: AccountPairing.JoinedRelay] = [:]
    fileprivate var hasPendingConfirmation: Bool { !confirmed.isEmpty }
    public var completed: Bool { remaining.isEmpty }

    fileprivate init?(_ hosts: [AccountHost], links: PairingLinks, owner: PairingAccount) {
      var origins: [String] = []
      var fingerprints: [String] = []
      guard !hosts.isEmpty else { return nil }
      for host in hosts {
        let routes = host.relayEndpoints.isEmpty ? host.relays : host.relayEndpoints.map(\.origin)
        guard host.publicKey.count == 32, !routes.isEmpty,
          routes.allSatisfy({ Relay.origin(of: $0) == $0 })
        else { return nil }
        for route in routes where !origins.contains(route) { origins.append(route) }
        fingerprints.append(KeyFingerprint.of(host.publicKey))
      }
      self.links = links
      self.owner = owner
      remaining = Set(hosts.map(\.publicKey))
      preview = .addresses(direct: [], relays: origins, fingerprint: fingerprints.joined(separator: "\n"))
    }

    public var current: Bool {
      guard active, let links, links.discovery === self, !links.suspended, !links.isLocked() else { return false }
      return owner.isCurrent && owner === links.account()
    }

    public func confirm() {
      guard current, !approved else { return }
      approved = true
    }

    /// SwiftUI may recreate a task as the review cover disappears.
    public func begin() -> Bool {
      guard approved, current, !started else { return false }
      started = true
      return true
    }

    func track(_ relay: AccountPairing.JoinedRelay, for key: Data) -> Bool {
      guard started, current, remaining.contains(key), relays[key] == nil, relay.permitted else { return false }
      relays[key] = relay
      return true
    }

    /// A group can be using a different relay for each computer. A withdrawn
    /// connection must not become valid again if the list changes a second time.
    fileprivate func recheckRelays() {
      for (key, relay) in relays where !relay.withdrawn && !relay.permitted {
        relays[key]?.withdrawn = true
        relay.transport.close()
      }
    }

    /// Queue pair-confirm and record it without an interruption between the two.
    func sendConfirmation(for key: Data, _ send: @Sendable () throws -> Void) throws {
      guard started, current, remaining.contains(key), relays[key]?.permitted != false else {
        throw CancellationError()
      }
      try send()
      confirmed.insert(key)
      links?.saveReviewState()
    }

    func resolve(_ key: Data) {
      if confirmed.remove(key) != nil { links?.saveReviewState() }
    }

    public func accept(_ host: KnownHost, store: KnownHostStore) throws -> Bool {
      guard !Task.isCancelled, started, current, remaining.contains(host.publicKey) else { return false }
      // A withdrawn member fails on its own. Returning false would cancel the whole group.
      guard relays[host.publicKey]?.permitted != false else { throw TransportError.closed }
      guard try owner.commit({ try store.save(host) }) else { return false }
      remaining.remove(host.publicKey)
      relays[host.publicKey] = nil
      resolve(host.publicKey)
      if remaining.isEmpty { finish() }
      return true
    }

    /// A single computer gets either a failure alert or a device review.
    public func failed(_ failure: AccountPairingFailure) -> AccountPairingFailure? {
      cancel()
      return hasPendingConfirmation ? nil : failure
    }

    public func cancel() {
      guard active else { return }
      if hasPendingConfirmation { links?.needsDeviceReview = true }
      finish()
    }

    private func finish() {
      active = false
      for relay in relays.values where !relay.withdrawn { relay.transport.close() }
      relays.removeAll()
      guard let links, links.discovery === self else { return }
      links.discovery = nil
      links.saveReviewState()
    }
  }

  public func computers(_ hosts: [AccountHost]) -> ComputerReview? {
    guard !suspended, !isLocked(), let owner = account(), owner.isCurrent,
      let review = ComputerReview(hosts, links: self, owner: owner)
    else { return nil }
    invalidate()
    discovery = review
    return review
  }
}
