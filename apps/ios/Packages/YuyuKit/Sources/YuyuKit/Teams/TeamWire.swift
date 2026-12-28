import Foundation

/// The kinds of encrypted objects a team keeps on its server, by the number that says so in their headers.
public enum TeamObjectKind: UInt64, Codable, Hashable, Sendable {
  /// A project's name and description.
  case project = 1
  case repository = 2
  /// A version of a skill or a prompt.
  case resource = 3
  /// Which versions a project uses.
  case activations = 4
  /// Which versions are not to be used any more.
  case withdrawals = 5
}

/// The answers of the team API as they come. Ids are lowercase UUIDs and bytes are in padded base64, and nothing in
/// here has been checked.
enum TeamWire {
  struct Team: Decodable, Sendable {
    var id: String
    var name: String
    var recovery: String?
    var role: String
    var restoreReplayMode: Bool?
  }

  struct Teams: Decodable, Sendable {
    var teams: [Team]
    enum CodingKeys: CodingKey { case teams }
    init(from decoder: any Decoder) throws {
      teams = try decoder.container(keyedBy: CodingKeys.self).list(.teams)
    }
  }

  struct Member: Decodable, Sendable {
    var accountId: String
    var displayName: String?
    var role: String
    var status: String
    var accountStatus: String?
  }

  struct Members: Decodable, Sendable {
    var members: [Member]
    enum CodingKeys: CodingKey { case members }
    init(from decoder: any Decoder) throws {
      members = try decoder.container(keyedBy: CodingKeys.self).list(.members)
    }
  }

  struct Project: Decodable, Sendable {
    var id: String
    var role: String?
    var code: String?
  }

  struct Projects: Decodable, Sendable {
    var projects: [Project]
    enum CodingKeys: CodingKey { case projects }
    init(from decoder: any Decoder) throws {
      projects = try decoder.container(keyedBy: CodingKeys.self).list(.projects)
    }
  }

  struct Device: Decodable, Sendable {
    var deviceId: String
    var accountId: String?
    var kind: Int
    var revokedSeq: Int?
    var revokedAt: String?
    var deviceName: String?
    var deviceModel: String?
  }

  struct Devices: Decodable, Sendable {
    var devices: [Device]
    enum CodingKeys: CodingKey { case devices }
    init(from decoder: any Decoder) throws {
      devices = try decoder.container(keyedBy: CodingKeys.self).list(.devices)
    }
  }

  struct Request: Decodable, Sendable {
    var requestId: String
    var accountId: String
    var deviceId: String
    var kind: Int
    var body: String
    var signature: String
    var inviteId: String?
    var displayName: String?
    var deviceName: String?
    var deviceModel: String?
    var expiresAt: String
  }

  struct Requests: Decodable, Sendable {
    var requests: [Request]
    enum CodingKeys: CodingKey { case requests }
    init(from decoder: any Decoder) throws {
      requests = try decoder.container(keyedBy: CodingKeys.self).list(.requests)
    }
  }

  /// What the server answers to a new request.
  struct Receipt: Decodable, Sendable {
    var requestId: String
    var expiresAt: String
  }

  /// A device's part of the digits for a request, or its answer to the code of one.
  struct Challenge: Decodable, Sendable {
    var approverAccountId: String
    var approverDeviceId: String
    var signPk: String
    var kemPk: String
    var nonce: String
    var expiresAt: String
    /// Missing from servers that leave out what has run out.
    var expired: Bool?
    var approverDisplayName: String?
  }

  /// One request, and what became of it.
  struct Asked: Decodable, Sendable {
    var request: Request
    var status: String
    var revealedNonce: String?
    var challenges: [Challenge]
    var declinedBy: String?
    var declinedByDisplayName: String?
    enum CodingKeys: CodingKey { case status, revealedNonce, challenges, declinedBy, declinedByDisplayName }
    init(from decoder: any Decoder) throws {
      request = try Request(from: decoder)
      let answer = try decoder.container(keyedBy: CodingKeys.self)
      status = try answer.decode(String.self, forKey: .status)
      revealedNonce = try answer.decodeIfPresent(String.self, forKey: .revealedNonce)
      challenges = try answer.list(.challenges)
      declinedBy = try answer.decodeIfPresent(String.self, forKey: .declinedBy)
      declinedByDisplayName = try answer.decodeIfPresent(String.self, forKey: .declinedByDisplayName)
    }
  }

  /// Until when a device can let another one in by the digits that they compare.
  struct Checking: Decodable, Sendable {
    var expiresAt: String
  }

  /// An invite that nobody confirmed yet.
  struct Invite: Decodable, Sendable {
    var id: String
    var inviterId: String
    var inviterDisplayName: String?
    /// Whom it is for. Nil for one that the first to come may take.
    var accountId: String?
    /// The project that comes with it, which only people in that project are told.
    var projectId: String?
    var claimedBy: String?
  }

  struct Invites: Decodable, Sendable {
    var invites: [Invite]
    enum CodingKeys: CodingKey { case invites }
    init(from decoder: any Decoder) throws {
      invites = try decoder.container(keyedBy: CodingKeys.self).list(.invites)
    }
  }

  /// What an invite is for, as the server tells whoever has it.
  struct Preview: Decodable, Sendable {
    var teamId: String
    var name: String
    var inviterId: String
    var inviterDisplayName: String?
    /// How the server calls the project that comes with it, whose name it does not know.
    var projectCode: String?
    /// Whether the first to come may take it, and somebody still has to say yes to them.
    var requiresConfirmation: Bool
    var expiresAt: String
  }

  struct Claim: Decodable, Sendable { var inviteId: String }

  /// A new key that the server waits for.
  struct Rekey: Decodable, Sendable {
    var id: String
    /// Nil for the team itself.
    var projectId: String?
    var reason: String
    /// Whom or what it is about. Both are there when a device was revoked.
    var targetAccountId: String?
    var targetDeviceId: String?
    /// The projects that whoever is out has signed something in.
    var projectAnchors: [Anchor]?
    var createdAt: String
  }

  /// Where the record of a project stands.
  struct Anchor: Decodable, Sendable {
    var projectId: String
    var seq: Int
    var hash: String
  }

  struct Anchors: Decodable, Sendable {
    var anchors: [Anchor]
    enum CodingKeys: CodingKey { case anchors }
    init(from decoder: any Decoder) throws {
      anchors = try decoder.container(keyedBy: CodingKeys.self).list(.anchors)
    }
  }

  struct Rekeys: Decodable, Sendable {
    var tasks: [Rekey]
    enum CodingKeys: CodingKey { case tasks }
    init(from decoder: any Decoder) throws {
      tasks = try decoder.container(keyedBy: CodingKeys.self).list(.tasks)
    }
  }

  struct Commit: Codable, Equatable, Sendable {
    var seq: Int
    var hash: String
    var body: String
    var signature: String
    var receipt: String
  }

  struct Head: Decodable, Equatable, Sendable {
    var seq: Int
    var hash: String
  }

  struct Chain: Decodable, Sendable {
    var commits: [Commit]
    /// The last commit the server has.
    var head: Head?
    var hasMore: Bool
    enum CodingKeys: CodingKey { case commits, head, hasMore }
    init(from decoder: any Decoder) throws {
      let answer = try decoder.container(keyedBy: CodingKeys.self)
      commits = try answer.list(.commits)
      head = try answer.decodeIfPresent(Head.self, forKey: .head)
      hasMore = try answer.decodeIfPresent(Bool.self, forKey: .hasMore) ?? false
    }
  }

  struct Envelope: Decodable, Sendable {
    var epoch: Int
    var senderDeviceId: String?
    var envelope: String
  }

  struct Envelopes: Decodable, Sendable {
    var envelopes: [Envelope]
    var nextEpoch: Int?
    enum CodingKeys: CodingKey { case envelopes, nextEpoch }
    init(from decoder: any Decoder) throws {
      let answer = try decoder.container(keyedBy: CodingKeys.self)
      envelopes = try answer.list(.envelopes)
      nextEpoch = try answer.decodeIfPresent(Int.self, forKey: .nextEpoch)
    }
  }

  struct Resource: Decodable, Sendable {
    var id: String
    var kind: Int
    var version: Int
  }

  struct Resources: Decodable, Sendable {
    var resources: [Resource]
    enum CodingKeys: CodingKey { case resources }
    init(from decoder: any Decoder) throws {
      resources = try decoder.container(keyedBy: CodingKeys.self).list(.resources)
    }
  }

  /// A version of an object, sealed.
  struct Object: Decodable, Sendable {
    struct Wrap: Decodable, Sendable {
      var record: String
      var signature: String
    }

    var version: Int
    var header: String
    var ciphertext: String
    var signature: String
    /// The object's key, sealed again for newer team keys.
    var wraps: [Wrap]?
  }

  /// Bytes as the API writes them; nil for anything else.
  static func bytes(_ text: String) -> Data? {
    guard let data = Data(base64Encoded: text), data.base64EncodedString() == text else { return nil }
    return data
  }

  /// A time as the API writes it, with up to nine digits after the second, which the system's own readers do not
  /// all take.
  static func date(_ text: String) -> Date? {
    guard let parts = text.wholeMatch(of: /(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,9})?(Z|[+-]\d\d:\d\d)/),
      let whole = try? Date(String(parts.1) + String(parts.3), strategy: .iso8601)
    else { return nil }
    return whole.addingTimeInterval(parts.2.flatMap { Double("0" + $0) } ?? 0)
  }
}

extension KeyedDecodingContainer {
  /// A list that has to be there. The server may write an empty one as null.
  fileprivate func list<Item: Decodable>(_ key: Key) throws -> [Item] {
    try decodeNil(forKey: key) ? [] : decode([Item].self, forKey: key)
  }
}
