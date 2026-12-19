/// A Marketplace install or switch. A device answer can precede the final install result.
public struct ExtensionChangeEntry: Decodable, Hashable, Sendable {
  public enum Action: String, Decodable, Sendable { case install, `switch` }
  public enum Decision: String, Sendable { case confirm, decline }
  public enum Kind: String, Decodable, Sendable { case plugin, skill, theme }

  public struct Install: Decodable, Hashable, Sendable {
    public struct Server: Decodable, Hashable, Sendable {
      public let name: String
      public let runs: String
    }

    public struct Permission: Decodable, Hashable, Sendable {
      public let permission: String
      public let risk: String
    }

    public let kind: Kind
    public let title: String
    public let version: String?
    public let sourceLabel: String
    public let trust: String
    public let risk: String
    public let activate: Bool?
    public let agents: MarketAgents?
    public let allowedTools: [String]?
    public let runtimeTier: Int?
    public let servers: [Server]?
    public let permissions: [Permission]?
    public let hasHooks: Bool?
    public let hasScript: Bool?
    public let counts: [String: Int]?
  }

  public struct Switch: Decodable, Hashable, Sendable {
    public enum Field: String, Decodable, Sendable { case enabled, agents, theme }
    public enum Value: Decodable, Hashable, Sendable {
      case flag(Bool)
      case text(String)

      public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let flag = try? c.decode(Bool.self) { self = .flag(flag) } else { self = .text(try c.decode(String.self)) }
      }
    }
    public let kind: Kind
    public let title: String
    public let field: Field
    public let from: Value
    public let to: Value
  }

  public struct Outcome: Decodable, Hashable, Sendable {
    public enum Kind: String, Decodable, Sendable { case done, declined, expired, ended, failed }
    public let kind: Kind
    public let undone: Bool?
    public let stale: Bool?
    public let needsSetup: [String]?
    public let message: String?
  }

  public let id: String
  public let action: Action
  public let install: Install?
  public let items: [Switch]
  public let expiresAt: Double
  public let outcome: Outcome?
  public let device: FromDevice?

  public var waits: Bool { outcome == nil && device == nil }
}

extension HostClient {
  public func answerExtensionChange(_ sessionId: String, entryId: String, decision: ExtensionChangeEntry.Decision)
    async throws
  {
    try await send(
      "market.answerExtensionChange",
      ["sessionId": .string(sessionId), "entryId": .string(entryId), "decision": .string(decision.rawValue)])
  }
}
