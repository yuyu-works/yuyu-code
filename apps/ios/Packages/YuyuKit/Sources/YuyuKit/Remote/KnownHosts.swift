import CryptoKit
import Foundation
import Observation
import Synchronization
import os

/// Per-host relay route override controlling how this device routes to a host across
/// self-hosted relays, paid Official Relay (Pro), and Community Sponsored Pool tiers.
public enum RelayRoutePreference: Hashable, Sendable, Codable {
  /// Follow the host's configured routing mode and priority order (default).
  case follow
  /// Automatically pick the fastest healthy relay on this device regardless of host order.
  case auto
  /// Prefer the paid Official Relay (Pro) cloud tier.
  case preferOfficial
  /// Prefer the Community Sponsored Pool cloud tier.
  case preferCommunity
  /// Prefer a specific self-hosted relay identified by its normalized origin.
  case preferOwn(origin: String)
  /// Legacy value: prefer the host's primary self-hosted relay.
  case own
  /// Legacy value: prefer official/cloud Kettu relays.
  case official

  public init?(rawValue: String) {
    let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
    switch trimmed {
    case "follow": self = .follow
    case "auto": self = .auto
    case "prefer:official": self = .preferOfficial
    case "prefer:community": self = .preferCommunity
    case "own": self = .own
    case "official": self = .official
    default:
      if trimmed.hasPrefix("prefer:own:") {
        let rest = String(trimmed.dropFirst("prefer:own:".count))
        guard let origin = Relay.origin(of: rest) else { return nil }
        self = .preferOwn(origin: origin)
      } else {
        return nil
      }
    }
  }

  public var rawValue: String {
    switch self {
    case .follow: "follow"
    case .auto: "auto"
    case .preferOfficial: "prefer:official"
    case .preferCommunity: "prefer:community"
    case .preferOwn(let origin): "prefer:own:\(origin)"
    case .own: "own"
    case .official: "official"
    }
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    let raw = try container.decode(String.self)
    guard let parsed = Self(rawValue: raw) else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid RelayRoutePreference: \(raw)")
    }
    self = parsed
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(rawValue)
  }

  /// Whether this override forces a specific preferred tier or relay rather than `follow` or `auto`.
  public var isPrefer: Bool {
    switch self {
    case .follow, .auto: false
    case .preferOfficial, .preferCommunity, .preferOwn, .own, .official: true
    }
  }

  /// Canonical policy slot targeted when preferring an explicit tier (`"official"`, `"community"`, or `"own:<origin>"`).
  public var preferredSlot: String? {
    switch self {
    case .preferOfficial: "official"
    case .preferCommunity: "community"
    case .preferOwn(let origin): "own:\(origin)"
    case .follow, .auto, .own, .official: nil
    }
  }
}

/// A host this device can connect to: its name, the public key the handshake checks, and where it
/// was last reachable.
public struct KnownHost: Codable, Hashable, Sendable, Identifiable {
  public var name: String
  /// The host's X25519 public key, 32 bytes.
  public var publicKey: Data
  /// The host's direct addresses, as its last welcome listed them, tried all at once.
  public var addresses: [DirectAddress]
  /// The host's `process.platform`, such as `darwin`, and its Kettu version, as it last said.
  public var platform: String?
  public var version: String?
  /// What the host calls this device, as its welcome or its last rename said.
  public var deviceName: String?
  /// The host said it removed this device, so it is not dialed again; pairing again replaces it.
  public var wasRemoved = false
  /// The host's id on the Kettu relay and its relays, from its pairing code or its last welcome;
  /// nil for a host reached directly alone.
  public var relay: HostRelay?
  /// The relay that last joined the host, asked first next time.
  public var lastRelay: String?
  /// The host's Ed25519 public key, which signs its notifications, as the host said over the
  /// channel; nil until it first did.
  public var signingKey: Data?
  /// The id of the Kettu account the host is signed in to, as its last welcome said; nil for a
  /// host signed in to none, or not heard from since accounts were named.
  public var account: String?
  /// The account this device was signed in to when the host closed it as another account's; the
  /// next welcome clears it.
  public var refusedAccount: String?
  /// Per-host relay route override (`follow`, `auto`, `prefer:*`, or legacy `own`/`official`); defaults to `follow`.
  public var relayRoutePreference: RelayRoutePreference = .follow

  public init(
    name: String, publicKey: Data, addresses: [DirectAddress], platform: String? = nil, version: String? = nil,
    deviceName: String? = nil, relay: HostRelay? = nil, relayRoutePreference: RelayRoutePreference = .follow
  ) {
    self.name = name
    self.publicKey = publicKey
    self.addresses = addresses
    self.platform = platform
    self.version = version
    self.deviceName = deviceName
    self.relay = relay
    self.relayRoutePreference = relayRoutePreference
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    name = try container.decode(String.self, forKey: .name)
    publicKey = try container.decode(Data.self, forKey: .publicKey)
    addresses = try container.decode([DirectAddress].self, forKey: .addresses)
    platform = try container.decodeIfPresent(String.self, forKey: .platform)
    version = try container.decodeIfPresent(String.self, forKey: .version)
    deviceName = try container.decodeIfPresent(String.self, forKey: .deviceName)
    // Files written before these were kept have none.
    wasRemoved = try container.decodeIfPresent(Bool.self, forKey: .wasRemoved) ?? false
    relay = try container.decodeIfPresent(HostRelay.self, forKey: .relay)
    lastRelay = try container.decodeIfPresent(String.self, forKey: .lastRelay)
    signingKey = try container.decodeIfPresent(Data.self, forKey: .signingKey)
    account = try container.decodeIfPresent(String.self, forKey: .account)
    refusedAccount = try container.decodeIfPresent(String.self, forKey: .refusedAccount)
    relayRoutePreference =
      try container.decodeIfPresent(RelayRoutePreference.self, forKey: .relayRoutePreference) ?? .follow
  }

  static func knowsField(_ name: String) -> Bool { CodingKeys(stringValue: name) != nil }

  /// Whether the host belongs to another Kettu account than `signedIn`, the one this device is
  /// signed in to now, so it is folded away rather than listed or dialed. A device signed in to
  /// none lists every host, since a host takes a device of no account on its own network.
  public func belongsElsewhere(signedIn: String?) -> Bool {
    guard let signedIn else { return false }
    if refusedAccount == signedIn { return true }
    guard let account else { return false }
    return account != signedIn
  }

  /// Whether the host is folded only for turning `signedIn` away, its last welcome naming that
  /// account or none: it may have signed back in to it since.
  public func onlyRefused(signedIn: String?) -> Bool {
    guard let signedIn, refusedAccount == signedIn else { return false }
    return account == nil || account == signedIn
  }

  /// The first 16 bytes of the public key's SHA-256 in hex, as the hosts derive a device's id.
  public var id: String { Self.deviceId(publicKey) }

  /// The id the hosts give a key: a host's, or this device's in a host's device list.
  public static func deviceId(_ publicKey: Data) -> String {
    SHA256.hash(data: publicKey).prefix(16).map { String(format: "%02x", $0) }.joined()
  }

  /// The id the host's notifications name it by, which is its id on the relay.
  public var signingId: String? { signingKey.map(Relay.hostId(publicKey:)) }
}

/// Only a readable list may be edited. A protected file is unavailable until unlock.
public enum PairingsReadout: Equatable, Sendable {
  case unavailable
  case opened(damaged: Int)
  case damagedFile(copy: URL?)

  public var opened: Bool {
    if case .opened = self { return true }
    return false
  }

  public var needsAttention: Bool {
    switch self {
    case .unavailable: false
    case .opened(let count): count > 0
    case .damagedFile: true
    }
  }
}

/// The hosts this device knows, kept in a file in the app's container that the system protects
/// until the device is first unlocked.
@Observable public final class KnownHostStore: Sendable {
  private struct State: Sendable {
    var readout: PairingsReadout = .unavailable
    var document = PairingFile()
    var revision = UUID()
    var needsSpace = false

    // Match the first valid pairing used by pairingID, without rewriting duplicate records.
    var activeHosts: [KnownHost] {
      var seen = Set<Data>()
      return document.entries.compactMap { entry in
        guard let host = entry.host, seen.insert(host.publicKey).inserted else { return nil }
        return host
      }
    }
    var source: Data? {
      didSet { if oldValue != source { revision = UUID() } }
    }

    mutating func show(_ file: PairingFile, source: Data?) {
      self.source = source
      document = file
      needsSpace = false
      readout = .opened(damaged: file.entries.count { $0.host == nil })
    }
  }

  /// What of the file could not be read.
  public enum Issue: Hashable, Sendable {
    /// This many records; the others are listed.
    case records(Int)
    /// The whole file, and whether a copy of it was kept beside it.
    case file(copyKept: Bool)
  }

  /// A change was not written because the file has not been read. A failed pairing must be retried.
  public struct Unread: Error {}

  /// Starting over was refused because no copy of the file is kept.
  public struct NoCopy: Error {}

  public let file: URL
  private let state = Mutex(State())
  // A background responder can open a second store for the same file.
  private static let fileAccess = Mutex(())

  public static var defaultFile: URL {
    URL.applicationSupportDirectory.appending(path: "known-hosts.json")
  }

  public init(file: URL = KnownHostStore.defaultFile) {
    self.file = file
    open()
  }

  public var readout: PairingsReadout {
    access(keyPath: \.readout)
    return state.withLock { $0.readout }
  }

  public var hosts: [KnownHost] { state.withLock { $0.activeHosts } }

  /// An unreadable file is not an empty list of notification keys.
  public var notificationHosts: [KnownHost]? {
    state.withLock { $0.readout.opened ? $0.activeHosts : nil }
  }

  /// The revision changes whenever the source bytes change, even for the same damaged count.
  public struct Recovery: Identifiable, Sendable {
    public let id: UUID
    public let readout: PairingsReadout
    fileprivate let file: URL
  }

  public enum RecoveryError: Error, Equatable { case changed }

  public var recovery: Recovery {
    access(keyPath: \.readout)
    return state.withLock { Recovery(id: $0.revision, readout: $0.readout, file: file) }
  }

  public var needsSpace: Bool {
    access(keyPath: \.readout)
    return state.withLock { $0.needsSpace }
  }

  public static func isOutOfSpace(_ error: any Error) -> Bool {
    if (error as? CocoaError)?.code == .fileWriteOutOfSpace { return true }
    return (error as? POSIXError)?.code == .ENOSPC
  }

  func pairingID(for key: Data) -> UUID? {
    state.withLock { $0.document.entries.first { $0.host?.publicKey == key }?.pairing }
  }

  @discardableResult
  public func open() -> Bool {
    withFile { read(&$0) }
  }

  /// A completed pairing is the only operation that can add a host.
  public func save(_ host: KnownHost) throws {
    try save(host, pairing: UUID())
  }

  func save(_ host: KnownHost, pairing: UUID) throws {
    try change { entries in
      let entry = try PairingFile.Entry(host, pairing: pairing)
      let index = entries.firstIndex { $0.publicKey == host.publicKey } ?? entries.endIndex
      entries.removeAll { $0.publicKey == host.publicKey }
      entries.insert(entry, at: index)
      return true
    }
  }

  func update(_ host: KnownHost, pairing: UUID) throws {
    try change { entries in
      guard let index = entries.firstIndex(where: { $0.pairing == pairing && $0.host?.publicKey == host.publicKey })
      else { return false }
      entries[index] = try PairingFile.Entry(host, pairing: pairing, updating: entries[index])
      return true
    }
  }

  public var issue: Issue? {
    switch readout {
    case .unavailable: .file(copyKept: false)
    case .damagedFile(let copy): .file(copyKept: copy != nil)
    case .opened(let count): count == 0 ? nil : .records(count)
    }
  }

  public func reload() { open() }

  func removeUnreadable() throws { try discardDamaged() }

  public func remove(_ id: String) throws {
    try change { entries in
      entries.removeAll { $0.host?.id == id }
      return true
    }
  }

  public var recoveryRevision: UUID { state.withLock { $0.revision } }

  func discardDamaged(confirmed revision: UUID? = nil) throws {
    let snapshot = recovery
    guard revision == nil || revision == snapshot.id else { throw RecoveryError.changed }
    try discardDamaged(confirmed: snapshot)
  }

  public func discardDamaged(confirmed snapshot: Recovery) throws {
    try withFile { state in
      guard read(&state) else { throw Unread() }
      guard case .opened(let count) = snapshot.readout, count > 0,
        snapshot.file == file, snapshot.id == state.revision, snapshot.readout == state.readout
      else { throw RecoveryError.changed }
      var changed = state.document
      changed.entries.removeAll { $0.host == nil }
      try write(changed, to: &state)
    }
  }

  func startOver(confirmed revision: UUID? = nil) throws {
    let snapshot = recovery
    guard revision == nil || revision == snapshot.id else { throw RecoveryError.changed }
    try startOver(confirmed: snapshot)
  }

  public func startOver(confirmed snapshot: Recovery) throws {
    try withFile { state in
      guard !read(&state) else { return }
      guard case .damagedFile(.some) = state.readout else { throw NoCopy() }
      guard snapshot.file == file, snapshot.id == state.revision, snapshot.readout == state.readout
      else { throw RecoveryError.changed }
      try write(PairingFile(), to: &state)
    }
  }

  private func change(_ edit: (inout [PairingFile.Entry]) throws -> Bool) throws {
    try withFile { state in
      guard read(&state) else { throw Unread() }
      var changed = state.document
      guard try edit(&changed.entries) else { return }
      try write(changed, to: &state)
    }
  }

  private func withFile<T>(_ body: (inout State) throws -> T) rethrows -> T {
    try withMutation(keyPath: \.readout) {
      try Self.fileAccess.withLock { _ in try state.withLock { try body(&$0) } }
    }
  }

  private func read(_ state: inout State) -> Bool {
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch CocoaError.fileReadNoSuchFile {
      state.show(PairingFile(), source: nil)
      return true
    } catch {
      state.readout = .unavailable
      state.needsSpace = false
      return false
    }
    if case .opened = state.readout, data == state.source { return true }
    guard let document = PairingFile(data, previous: state.document.entries) else {
      state.source = data
      state.document = PairingFile()
      do {
        state.readout = .damagedFile(copy: try PairingFile.backup(data, beside: file))
        state.needsSpace = false
      } catch {
        state.readout = .damagedFile(copy: nil)
        state.needsSpace = Self.isOutOfSpace(error)
      }
      return false
    }
    state.show(document, source: data)
    return true
  }

  private func write(_ document: PairingFile, to state: inout State) throws {
    let data = document.data
    do {
      try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      state.show(document, source: data)
    } catch {
      state.needsSpace = Self.isOutOfSpace(error)
      throw error
    }
  }
}

/// An external link's channel can receive more updates while the app checks the daemon account.
/// Serialize the handoff with those updates so the first durable snapshot is always the latest.
final class PendingHost: Sendable {
  private enum State {
    case pending(KnownHost?)
    case accepted
    case stopped
  }

  private let id: UUID
  private let owner: PairingAccount?
  private let approval: DaemonApproval?
  private let store: KnownHostStore?
  private let state = Mutex<State>(.pending(nil))

  init(_ attempt: PairingStart, store: KnownHostStore?) {
    id = attempt.id
    owner = attempt.account
    approval = attempt.approval
    self.store = store
  }

  func save(_ host: KnownHost) throws {
    try state.withLock { state in
      switch state {
      case .pending: state = .pending(host)
      case .accepted: try store?.update(host, pairing: id)
      case .stopped: break
      }
    }
  }

  var isPending: Bool {
    state.withLock { state in
      if case .pending = state { return true }
      return false
    }
  }

  /// A channel kept after pairing must never lend its tap to automatic backfill.
  var pairingApproval: DaemonApproval? {
    state.withLock { state in
      guard case .pending = state else { return nil }
      return approval
    }
  }

  func allowsDelegation(to id: String? = nil) -> Bool {
    state.withLock { state in
      switch state {
      case .stopped: false
      case .accepted: true
      case .pending(let host):
        host != nil && (owner.map { $0.isCurrent && $0.id != nil && (id == nil || $0.id == id) } ?? true)
      }
    }
  }

  func accept(id: UUID, key: Data) throws -> KnownHost? {
    try state.withLock { state in
      guard id == self.id, case .pending(let host?) = state, host.publicKey == key else { return nil }
      // A failed write consumes this channel. Only a fresh retry can own a new credential.
      state = .stopped
      if let owner {
        guard try owner.commit({ try store?.save(host, pairing: id) }) else { return nil }
      } else {
        try store?.save(host, pairing: id)
      }
      state = .accepted
      return host
    }
  }

  /// A late cancellation must never close a channel already handed to the app.
  @discardableResult
  func stop() -> Bool {
    state.withLock { state in
      if case .accepted = state { return false }
      state = .stopped
      return true
    }
  }

}

extension Logger {
  static let remote = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "remote")
}
