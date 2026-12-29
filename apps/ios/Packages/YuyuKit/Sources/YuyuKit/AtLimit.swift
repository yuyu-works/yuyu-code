/// How an agent's sessions respond when its quota runs out.
/// Unknown modes from a newer host decode into `.other` so they are kept without crashing or
/// being overwritten.
public enum AtLimitMode: Hashable, Sendable {
  case wait
  case stop
  case other(String)

  public init(rawValue: String) {
    switch rawValue {
    case "wait": self = .wait
    case "stop": self = .stop
    default: self = .other(rawValue)
    }
  }

  public var rawValue: String {
    switch self {
    case .wait: "wait"
    case .stop: "stop"
    case .other(let raw): raw
    }
  }

  public var isKnown: Bool {
    switch self {
    case .wait, .stop: true
    case .other: false
    }
  }
}

extension AtLimitMode: Codable {
  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self.init(rawValue: raw)
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(rawValue)
  }
}

/// Stored per-agent rule for what a session does when its quota runs out.
/// Unknown modes and extra fields from a newer host are preserved.
public struct AtLimitRule: Hashable, Sendable {
  public var mode: AtLimitMode
  /// Unknown fields sent by a newer host, preserved on re-encoding.
  public var extras: JSONObject

  public init(mode: AtLimitMode, extras: JSONObject = [:]) {
    self.mode = mode
    self.extras = extras
  }
}

extension AtLimitRule: Codable {
  public init(from decoder: any Decoder) throws {
    let raw = try JSONValue(from: decoder)
    guard case .object(var object) = raw, let modeRaw = object.removeValue(forKey: "mode")?.stringValue else {
      throw DecodingError.dataCorrupted(
        DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "AtLimitRule requires a mode"))
    }
    self.mode = AtLimitMode(rawValue: modeRaw)
    self.extras = object
  }

  var json: JSONValue {
    var object = extras
    object["mode"] = .string(mode.rawValue)
    return .object(object)
  }

  public func encode(to encoder: any Encoder) throws {
    try json.encode(to: encoder)
  }
}

extension KeyedDecodingContainer {
  /// HostSettings uses synthesized decoding. Ignore an unreadable override independently
  /// while preserving the distinction between an absent map and an empty one.
  func decodeIfPresent(_ type: [String: AtLimitRule].Type, forKey key: Key) throws -> [String: AtLimitRule]? {
    guard let rules = try? decode(JSONObject.self, forKey: key) else { return nil }
    return rules.compactMapValues { try? $0.decode(as: AtLimitRule.self) }
  }
}

/// The original agent and options reported by a host in session summaries.
public struct SessionHome: Codable, Hashable, Sendable {
  public var agentId: String
  public var model: String?
  public var effort: String?
  public var mode: String?

  public init(agentId: String, model: String? = nil, effort: String? = nil, mode: String? = nil) {
    self.agentId = agentId
    self.model = model
    self.effort = effort
    self.mode = mode
  }
}

/// Metadata on existing takeover entries, for reading threads from other hosts.
public struct AtLimitTakeoverDetails: Codable, Hashable, Sendable {
  /// `limit`, `disabled`, `revoked`, or a newer host's reason.
  public var reason: String
  /// True when triggered before sending a prompt rather than after a turn hit the limit.
  public var preSend: Bool?
  /// Epoch ms when the switch happened.
  public var at: Double
  public var fromAgentId: String
  public var fromAgentName: String
  public var fromModel: String?
  public var fromModelName: String?
  public var fromEffort: String?
  public var toModel: String?
  public var toModelName: String?
  public var toEffort: String?
  public var fromMode: String?
  public var toMode: String?
  /// Number of running subagents dropped because a cross-harness takeover cannot carry them.
  public var droppedSubagents: Int?
  public var crossHarness: Bool

  private enum CodingKeys: String, CodingKey {
    case reason, preSend, at, fromAgentId, fromAgentName
    case fromModel, fromModelName, fromEffort
    case toModel, toModelName, toEffort
    case fromMode, toMode, droppedSubagents, crossHarness
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    reason = try c.decode(String.self, forKey: .reason)
    preSend = try c.decodeIfPresent(Bool.self, forKey: .preSend)
    at = try c.decode(Double.self, forKey: .at)
    fromAgentId = try c.decode(String.self, forKey: .fromAgentId)
    fromAgentName = try c.decode(String.self, forKey: .fromAgentName)
    fromModel = try c.decodeIfPresent(String.self, forKey: .fromModel)
    fromModelName = try c.decodeIfPresent(String.self, forKey: .fromModelName)
    fromEffort = try c.decodeIfPresent(String.self, forKey: .fromEffort)
    toModel = try c.decodeIfPresent(String.self, forKey: .toModel)
    toModelName = try c.decodeIfPresent(String.self, forKey: .toModelName)
    toEffort = try c.decodeIfPresent(String.self, forKey: .toEffort)
    fromMode = try c.decodeIfPresent(String.self, forKey: .fromMode)
    toMode = try c.decodeIfPresent(String.self, forKey: .toMode)
    droppedSubagents = try c.decodeIfPresent(Int.self, forKey: .droppedSubagents)
    crossHarness = try c.decodeIfPresent(Bool.self, forKey: .crossHarness) ?? false
  }
}
