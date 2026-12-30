import CryptoKit
import Foundation

/// Where this phone keeps one team of one account.
struct TeamPlace: Hashable, Sendable {
  /// The server, as `InstanceStorageScope.instanceKey` names it.
  var server: String
  var account: String
  var team: String

  /// Names the place without telling whose it is.
  var name: String {
    let digest = SHA256.hash(data: Data("\(account)\0\(team)".utf8))
    return digest.prefix(16).map { String(format: "%02x", $0) }.joined()
  }
}

/// A `SecretStore` that can tell what it holds, so that nothing is left behind.
protocol TeamSecretStore: SecretStore {
  func accounts() throws -> [String]
}

extension KeychainStore: TeamSecretStore {}

/// This phone's keys for its teams, each of them for one team only. They stay in this phone's Keychain, out of
/// backups and out of iCloud.
struct TeamVault: Sendable {
  /// The device's own keys once it is approved.
  struct Device: Codable, Equatable, Sendable {
    var sign: TeamSecret
    var kem: TeamSecret
    var keys: PublicKeys

    struct PublicKeys: Codable, Equatable, Sendable {
      var sign: Data
      var kem: Data
    }

    init(_ device: TeamGeneratedDevice) {
      sign = TeamSecret(device.signSeed)
      kem = TeamSecret(device.kemSecret)
      keys = PublicKeys(sign: device.signPublicKey, kem: device.kemPublicKey)
    }

    var publicKeys: TeamKeys { TeamKeys(sign: keys.sign, kem: keys.kem) }
    var id: Data { TeamSuite.deviceID(publicKeys) }
  }

  /// The keys of a team by epoch, and those of its projects.
  struct Keys: Codable, Equatable, Sendable {
    var team: [UInt64: TeamSecret] = [:]
    var projects: [String: [UInt64: TeamSecret]] = [:]

    subscript(project: String?) -> [UInt64: TeamSecret] {
      get { project.map { projects[$0] ?? [:] } ?? team }
      set {
        if let project { projects[project] = newValue.isEmpty ? nil : newValue } else { team = newValue }
      }
    }
  }

  /// A request of this phone to be let into a team. Its keys stay here from before it is sent until the phone
  /// verifies the approval or learns that the request is over.
  struct Request: Codable, Equatable, Sendable {
    /// The one device that digits are compared with. The digits are only good if there never is a second.
    struct Check: Codable, Equatable, Sendable {
      var device: String
      var account: String
      var kind: TeamDeviceKind
      var keys: Device.PublicKeys
      var nonce: Data
      var expiresAt: Date
      /// Whether the server has this phone's part of the digits.
      var isRevealed = false
      /// Whether the user said that the other device has the same digits.
      var isConfirmed = false
    }

    var id: String
    /// Whether it shows whoever sent the invite that it comes from the one the invite was for.
    var isByInvite = false
    /// The phone's own keys once it is approved.
    var device: Device
    /// This phone's part of the digits, which nobody gets before the device to compare them with was picked.
    var nonce: TeamSecret
    /// Part of the code that another phone of the account scans, and never told to the server. Nil when only digits
    /// will do.
    var scan: TeamSecret?
    /// Kept with this request so a restart shows why there is no code to scan.
    var previousDecline: TeamJoining.End?
    /// A confirmed decline awaiting a successful write of the team's state.
    var pendingDecline: TeamJoining.End?
    /// The server reported approval before the phone could verify it. Older requests have no such marker.
    enum Approval: String, Codable, Sendable { case unsaved, saved }
    var approval: Approval?
    var body: Data
    var signature: Data
    var model: String?
    /// Nil until the server said that it has the request.
    var expiresAt: Date?
    var check: Check?
    /// What the user said yes to, when they had to look at what team this is.
    var reviewed: TeamFacts?
  }

  /// The invite that the account came by, until this phone is in the team.
  struct Invite: Codable, Equatable, Sendable {
    /// An entry that the team's record has to have.
    struct Anchor: Codable, Equatable, Sendable {
      var seq: UInt64
      var hash: Data
    }

    /// Whether the server took it. It is kept before that is known.
    var isTaken = false
    /// As a request names it. Nil when the server did not say, and once it does not take that any more.
    var id: String?
    /// Only whoever sent the invite has it as well, so it shows them whose request this is.
    var secret: TeamSecret?
    var anchor: Anchor?
    /// What the user was told before they joined, when nothing of it could be checked.
    var preview: TeamRecovery?
    /// The account that sent it.
    var inviter: String?
    /// Until when somebody can let the account in. Nil for an invite to nobody else, which is as good as being in.
    var expiresAt: Date?
  }

  /// Comparing digits with another device that asks to be let in. Each device gets to do that once for a request, so
  /// its part of the digits is kept before anybody is told.
  struct Check: Codable, Equatable, Sendable {
    /// The request as the user saw it.
    var body: Data
    var signature: Data
    /// This phone's part of the digits.
    var nonce: Data
    /// Nil until the server said that it has it.
    var expiresAt: Date?
    /// The other device's part, once it is the one that the request spoke of.
    var revealed: Data?
    /// Nothing can come of it any more.
    var isOver = false
  }

  enum Item: String, CaseIterable, Sendable {
    case device, keys, request, invite
    /// By request.
    case checks
    /// Opens what is saved of the team on this phone's disk.
    case cache
  }

  /// A service of its own, whose items are all of teams.
  static let service = "\(YuyuBrand.bundleId).teams"

  let store: any TeamSecretStore

  init(store: any TeamSecretStore = KeychainStore(service: Self.service)) { self.store = store }

  private func account(_ item: Item, _ place: TeamPlace) -> String {
    "\(place.server).\(place.name).\(item.rawValue)"
  }

  /// Nil only when there is none. A Keychain that cannot be read says nothing of what is in it, so that throws.
  func read<Value: Decodable>(_ item: Item, of place: TeamPlace, as _: Value.Type = Value.self) throws -> Value? {
    try store.read(account: account(item, place)).map { try JSONDecoder().decode(Value.self, from: $0) }
  }

  func write(_ value: some Encodable, as item: Item, of place: TeamPlace) throws {
    try store.write(JSONEncoder().encode(value), account: account(item, place))
  }

  func delete(_ item: Item, of place: TeamPlace) throws { try store.delete(account: account(item, place)) }

  /// The key for the team's files, made on first use.
  func cacheKey(of place: TeamPlace) throws -> SymmetricKey {
    if let kept: TeamSecret = try read(.cache, of: place) { return SymmetricKey(data: kept.bytes) }
    let made = SymmetricKey(size: .bits256)
    try write(TeamSecret(made.withUnsafeBytes { Data($0) }), as: .cache, of: place)
    return made
  }

  /// Forgets all keys of a team, and with them all that they open.
  func forget(_ place: TeamPlace) throws {
    for item in Item.allCases { try delete(item, of: place) }
  }

  /// Forgets the keys of all teams on a server, whatever account they belong to.
  func forget(server: String) throws {
    // One item can be unavailable while the other teams' keys can already go.
    var failure: (any Error)?
    for account in try store.accounts() where account.hasPrefix("\(server).") {
      do { try store.delete(account: account) } catch { failure = error }
    }
    if let failure { throw failure }
  }

  func forgetAll() throws {
    for account in try store.accounts() { try store.delete(account: account) }
  }
}
