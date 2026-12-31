import Foundation

// Bot v2 领域模型：统一资源授权（项目/文件夹/整机/SSH）、多对话、代码交付、协作与通知、
// 一对一外部渠道与群准入、Webhook、Bot 空间与待确认记忆提议，以及 8 种新增对话内条目。

// MARK: - 资源授权与 SSH 服务器

/// Bot 对项目、文件夹或整台电脑的授权级别，从低到高排列。
public enum BotGrantLevel: String, Codable, Hashable, Sendable, CaseIterable {
  case read
  case write
  case commands
  case full

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotGrantLevel(rawValue: raw) ?? .read
  }

  /// 权限等级序号（0 = 只读，1 = 读写，2 = 读写+命令，3 = 完全访问）。
  public var rank: Int {
    switch self {
    case .read: 0
    case .write: 1
    case .commands: 2
    case .full: 3
    }
  }

  /// 返回不高于给定上限的级别列表（如渠道/Webhook 最高到 commands）。
  public static func upTo(_ ceiling: BotGrantLevel) -> [BotGrantLevel] {
    allCases.filter { $0.rank <= ceiling.rank }
  }

  public static func minLevel(_ a: BotGrantLevel, _ b: BotGrantLevel) -> BotGrantLevel {
    a.rank <= b.rank ? a : b
  }

  public static func maxLevel(_ a: BotGrantLevel, _ b: BotGrantLevel) -> BotGrantLevel {
    a.rank >= b.rank ? a : b
  }
}

/// Bot 对 Kettu 托管 SSH 服务器的授权级别。
public enum BotSshGrantLevel: String, Codable, Hashable, Sendable, CaseIterable {
  case read
  case exec

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotSshGrantLevel(rawValue: raw) ?? .read
  }

  public var rank: Int { self == .exec ? 1 : 0 }
}

/// 额外文件夹的访问级别（兼容旧 authorizedHosts.extraFolders 字段）。
public enum BotFolderAccess: String, Codable, Hashable, Sendable {
  case read
  case write

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotFolderAccess(rawValue: raw) ?? .read
  }
}

/// Bot 额外授权的非项目普通文件夹记录。
public struct BotAuthorizedFolder: Codable, Hashable, Sendable {
  public var path: String
  public var name: String?
  public var access: BotFolderAccess

  public init(path: String, name: String? = nil, access: BotFolderAccess = .read) {
    self.path = path
    self.name = name
    self.access = access
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    path = try c.decode(String.self, forKey: .path)
    name = try c.decodeIfPresent(String.self, forKey: .name)
    access = try c.decodeIfPresent(BotFolderAccess.self, forKey: .access) ?? .read
  }
}

/// `bots.checkFolder` 校验本地或远端普通文件夹路径的结果。
public enum BotCheckFolderResult: Decodable, Hashable, Sendable {
  case ok(path: String, name: String)
  case denied(code: String, reason: String)

  private enum CodingKeys: String, CodingKey {
    case ok, path, name, code, reason
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    if (try c.decodeIfPresent(Bool.self, forKey: .ok)) == true {
      self = .ok(
        path: try c.decodeIfPresent(String.self, forKey: .path) ?? "",
        name: try c.decodeIfPresent(String.self, forKey: .name) ?? ""
      )
    } else {
      self = .denied(
        code: try c.decodeIfPresent(String.self, forKey: .code) ?? "check_failed",
        reason: try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
      )
    }
  }
}

/// Unified resource grant for a Bot: project, plain folder, entire computer, managed SSH server, or persistent MCP tool.
public enum BotGrant: Codable, Hashable, Sendable, Identifiable {
  case project(hostId: String?, hostName: String?, path: String, name: String?, level: BotGrantLevel)
  case folder(hostId: String?, hostName: String?, path: String, name: String?, level: BotGrantLevel)
  case computer(hostId: String?, hostName: String?, level: BotGrantLevel)
  case ssh(serverId: String, name: String?, level: BotSshGrantLevel)
  /// Persistent Bot-scoped authorization for one concrete MCP tool (`server` + exact `tool` name).
  case mcpTool(server: String, tool: String, grantedAt: Int64? = nil)
  /// A grant this version of the app does not fully recognize (unknown kind, unrecognized level,
  /// unknown non-null extra fields, or malformed required fields). Preserved verbatim on round-trip
  /// and shown read-only on phone so editing other grants never drops or relaxes it.
  case unsupported(raw: JSONValue)

  public var id: String {
    switch self {
    case .project(let hostId, _, let path, _, _): "project:\(hostId ?? "__self__"):\(path)"
    case .folder(let hostId, _, let path, _, _): "folder:\(hostId ?? "__self__"):\(path)"
    case .computer(let hostId, _, _): "computer:\(hostId ?? "__self__")"
    case .ssh(let serverId, _, _): "ssh:\(serverId)"
    case .mcpTool(let server, let tool, _): "mcp_tool:\(server)\u{0000}\(tool)"
    case .unsupported(let raw): "unsupported:\(Self.canonicalJSONString(raw))"
    }
  }

  /// Resource identity key shared by recognized grants and unrecognized grants targeting a known
  /// resource kind, used to prevent phone-side additions from overwriting unrecognized grants.
  public var resourceKey: String? {
    switch self {
    case .project(let hostId, _, let path, _, _): return "project:\(hostId ?? "__self__"):\(path)"
    case .folder(let hostId, _, let path, _, _): return "folder:\(hostId ?? "__self__"):\(path)"
    case .computer(let hostId, _, _): return "computer:\(hostId ?? "__self__")"
    case .ssh(let serverId, _, _): return "ssh:\(serverId)"
    case .mcpTool(let server, let tool, _): return "mcp_tool:\(server)\u{0000}\(tool)"
    case .unsupported(let raw):
      guard case .object(let obj) = raw, case .string(let kind) = obj["kind"] else { return nil }
      switch kind {
      case "project":
        guard case .string(let path) = obj["path"], !path.isEmpty else { return nil }
        return "project:\(obj["hostId"]?.stringValue ?? "__self__"):\(path)"
      case "folder":
        guard case .string(let path) = obj["path"], !path.isEmpty else { return nil }
        return "folder:\(obj["hostId"]?.stringValue ?? "__self__"):\(path)"
      case "computer":
        return "computer:\(obj["hostId"]?.stringValue ?? "__self__")"
      case "ssh":
        guard case .string(let serverId) = obj["serverId"], !serverId.isEmpty else { return nil }
        return "ssh:\(serverId)"
      case "mcp_tool":
        guard case .string(let server) = obj["server"], !server.isEmpty,
          case .string(let tool) = obj["tool"], !tool.isEmpty
        else { return nil }
        return "mcp_tool:\(server)\u{0000}\(tool)"
      default:
        return nil
      }
    }
  }

  /// True when both grants refer to the same underlying resource (including an unrecognized grant
  /// on the same path, computer, SSH server, or MCP tool).
  public func matchesResource(of other: BotGrant) -> Bool {
    if id == other.id { return true }
    guard let a = resourceKey, let b = other.resourceKey else { return false }
    return a == b
  }

  /// True when this grant is not fully understood by this version of the app and must stay read-only.
  public var isUnsupported: Bool {
    if case .unsupported = self { return true }
    return false
  }

  /// True when this grant targets an SSH server (either recognized or an unrecognized SSH grant).
  public var isSshGrant: Bool {
    switch self {
    case .ssh: return true
    case .unsupported(let raw): return raw["kind"]?.stringValue == "ssh"
    default: return false
    }
  }

  /// True when this grant targets a computer, registered project, or plain folder (not SSH or MCP tool).
  public var isPlaceGrant: Bool {
    switch self {
    case .project, .folder, .computer: true
    case .ssh, .mcpTool, .unsupported: false
    }
  }

  /// True when this grant persistently authorizes one concrete MCP tool for the Bot.
  public var isMcpToolGrant: Bool {
    if case .mcpTool = self { return true }
    return false
  }

  /// Primary human-readable label for this granted resource.
  public var displayName: String {
    switch self {
    case .project(_, _, let path, let name, _), .folder(_, _, let path, let name, _):
      if let name, !name.isEmpty { return name }
      return (path as NSString).lastPathComponent.isEmpty ? path : (path as NSString).lastPathComponent
    case .computer(let hostId, let hostName, _):
      if let hostName, !hostName.isEmpty { return hostName }
      return hostId ?? ""
    case .ssh(let serverId, let name, _):
      if let name, !name.isEmpty { return name }
      return serverId
    case .mcpTool(let server, let tool, _):
      if server == "kettu" { return YuyuBrand.builtinToolTitle(tool) }
      return server.isEmpty ? tool : "\(server) / \(tool)"
    case .unsupported:
      return ty("Unrecognized grant")
    }
  }

  public var isFullAccess: Bool {
    switch self {
    case .project(_, _, _, _, let level), .folder(_, _, _, _, let level), .computer(_, _, let level):
      level == .full
    case .ssh(_, _, let level):
      level == .exec
    case .mcpTool, .unsupported:
      false
    }
  }

  public func withLevel(_ level: BotGrantLevel) -> BotGrant {
    switch self {
    case .project(let hostId, let hostName, let path, let name, _):
      .project(hostId: hostId, hostName: hostName, path: path, name: name, level: level)
    case .folder(let hostId, let hostName, let path, let name, _):
      .folder(hostId: hostId, hostName: hostName, path: path, name: name, level: level)
    case .computer(let hostId, let hostName, _):
      .computer(hostId: hostId, hostName: hostName, level: level)
    case .ssh, .mcpTool, .unsupported:
      self
    }
  }

  public func withSshLevel(_ level: BotSshGrantLevel) -> BotGrant {
    if case .ssh(let serverId, let name, _) = self {
      return .ssh(serverId: serverId, name: name, level: level)
    }
    return self
  }

  private enum CodingKeys: String, CodingKey {
    case kind, hostId, hostName, path, name, level, serverId, server, tool, grantedAt
  }

  public init(from decoder: any Decoder) throws {
    let raw = try JSONValue(from: decoder)
    self = Self.decodePreservingUnknown(raw)
  }

  /// Decodes a single JSON grant item, preserving any unrecognized kind, unrecognized level,
  /// extra unknown non-null field, or malformed required field verbatim as `.unsupported(raw:)`.
  public static func decodePreservingUnknown(_ raw: JSONValue) -> BotGrant {
    guard !hasUnreadableGrants(in: .array([raw])),
      case .object(let obj) = raw,
      case .string(let kind) = obj["kind"]
    else {
      return .unsupported(raw: raw)
    }
    switch kind {
    case "project":
      guard case .string(let path) = obj["path"],
        case .string(let rawLevel) = obj["level"],
        let level = BotGrantLevel(rawValue: rawLevel)
      else { return .unsupported(raw: raw) }
      return .project(
        hostId: obj["hostId"]?.stringValue,
        hostName: obj["hostName"]?.stringValue,
        path: path,
        name: obj["name"]?.stringValue,
        level: level
      )
    case "folder":
      guard case .string(let path) = obj["path"],
        case .string(let rawLevel) = obj["level"],
        let level = BotGrantLevel(rawValue: rawLevel)
      else { return .unsupported(raw: raw) }
      return .folder(
        hostId: obj["hostId"]?.stringValue,
        hostName: obj["hostName"]?.stringValue,
        path: path,
        name: obj["name"]?.stringValue,
        level: level
      )
    case "computer":
      guard case .string(let rawLevel) = obj["level"],
        let level = BotGrantLevel(rawValue: rawLevel)
      else { return .unsupported(raw: raw) }
      return .computer(
        hostId: obj["hostId"]?.stringValue,
        hostName: obj["hostName"]?.stringValue,
        level: level
      )
    case "ssh":
      guard case .string(let serverId) = obj["serverId"],
        case .string(let rawLevel) = obj["level"],
        let level = BotSshGrantLevel(rawValue: rawLevel)
      else { return .unsupported(raw: raw) }
      return .ssh(
        serverId: serverId,
        name: obj["name"]?.stringValue,
        level: level
      )
    case "mcp_tool":
      guard case .string(let server) = obj["server"],
        case .string(let tool) = obj["tool"]
      else { return .unsupported(raw: raw) }
      let grantedAt: Int64?
      switch obj["grantedAt"] {
      case .int(let intVal)?: grantedAt = Int64(intVal)
      case .double(let doubleVal)?: grantedAt = GeometrySafety.finiteInt64(doubleVal, rounding: .toNearestOrAwayFromZero)
      default: grantedAt = nil
      }
      return .mcpTool(server: server, tool: tool, grantedAt: grantedAt)
    default:
      return .unsupported(raw: raw)
    }
  }

  /// Decodes an optional grant array item-by-item, preserving unrecognized items verbatim as
  /// `.unsupported(raw:)` so editing other grants never drops or alters them.
  static func decodeLenientArray<Key: CodingKey>(
    from container: KeyedDecodingContainer<Key>, forKey key: Key
  ) -> [BotGrant]? {
    guard let raw = try? container.decodeIfPresent([JSONValue].self, forKey: key) else { return nil }
    return raw.map(decodePreservingUnknown)
  }

  private static func canonicalJSONString(_ value: JSONValue) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let data = try? encoder.encode(value), let text = String(data: data, encoding: .utf8) {
      return text
    }
    return String(describing: value)
  }

  /// Strictly inspects a raw JSON `grants` payload for `BotChangeEntry` confirmation cards.
  /// Returns true when the payload is not an array or any grant has a missing/non-string/unknown
  /// level, unknown non-null field, empty required path/serverId/server/tool, unknown kind, or
  /// malformed optional field type. Used only by confirmation cards so `BotView.grants` stays
  /// forward-compatible with newer hosts.
  public static func hasUnreadableGrants(in rawValue: JSONValue) -> Bool {
    guard case .array(let items) = rawValue else { return true }
    for item in items {
      guard case .object(let obj) = item,
        case .string(let kind) = obj["kind"]
      else {
        return true
      }

      func hasUnknownNonNullKey(allowed: Set<String>) -> Bool {
        obj.contains { key, value in !allowed.contains(key) && value != .null }
      }

      func hasInvalidOptionalString(_ key: String) -> Bool {
        guard let value = obj[key], value != .null else { return false }
        if case .string = value { return false }
        return true
      }

      func hasEmptyRequiredString(_ key: String) -> Bool {
        guard case .string(let value) = obj[key] else { return true }
        return value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      }

      switch kind {
      case "project", "folder":
        if hasUnknownNonNullKey(allowed: ["kind", "hostId", "hostName", "path", "name", "level"]) {
          return true
        }
        if hasInvalidOptionalString("hostId") || hasInvalidOptionalString("hostName")
          || hasInvalidOptionalString("name")
        {
          return true
        }
        if hasEmptyRequiredString("path") { return true }
        guard case .string(let rawLevel) = obj["level"], BotGrantLevel(rawValue: rawLevel) != nil else {
          return true
        }
      case "computer":
        if hasUnknownNonNullKey(allowed: ["kind", "hostId", "hostName", "level"]) {
          return true
        }
        if hasInvalidOptionalString("hostId") || hasInvalidOptionalString("hostName") {
          return true
        }
        guard case .string(let rawLevel) = obj["level"], BotGrantLevel(rawValue: rawLevel) != nil else {
          return true
        }
      case "ssh":
        if hasUnknownNonNullKey(allowed: ["kind", "serverId", "name", "level"]) {
          return true
        }
        if hasInvalidOptionalString("name") { return true }
        if hasEmptyRequiredString("serverId") { return true }
        guard case .string(let rawLevel) = obj["level"], BotSshGrantLevel(rawValue: rawLevel) != nil else {
          return true
        }
      case "mcp_tool":
        if hasUnknownNonNullKey(allowed: ["kind", "server", "tool", "grantedAt"]) {
          return true
        }
        if hasEmptyRequiredString("server") || hasEmptyRequiredString("tool") { return true }
        if let grantedAt = obj["grantedAt"], grantedAt != .null {
          switch grantedAt {
          case .int, .double: break
          default: return true
          }
        }
      default:
        return true
      }
    }
    return false
  }

  public func encode(to encoder: any Encoder) throws {
    if case .unsupported(let raw) = self {
      try raw.encode(to: encoder)
      return
    }
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .project(let hostId, let hostName, let path, let name, let level):
      try c.encode("project", forKey: .kind)
      if let hostId { try c.encode(hostId, forKey: .hostId) } else { try c.encodeNil(forKey: .hostId) }
      try c.encodeIfPresent(hostName, forKey: .hostName)
      try c.encode(path, forKey: .path)
      try c.encodeIfPresent(name, forKey: .name)
      try c.encode(level, forKey: .level)
    case .folder(let hostId, let hostName, let path, let name, let level):
      try c.encode("folder", forKey: .kind)
      if let hostId { try c.encode(hostId, forKey: .hostId) } else { try c.encodeNil(forKey: .hostId) }
      try c.encodeIfPresent(hostName, forKey: .hostName)
      try c.encode(path, forKey: .path)
      try c.encodeIfPresent(name, forKey: .name)
      try c.encode(level, forKey: .level)
    case .computer(let hostId, let hostName, let level):
      try c.encode("computer", forKey: .kind)
      if let hostId { try c.encode(hostId, forKey: .hostId) } else { try c.encodeNil(forKey: .hostId) }
      try c.encodeIfPresent(hostName, forKey: .hostName)
      try c.encode(level, forKey: .level)
    case .ssh(let serverId, let name, let level):
      try c.encode("ssh", forKey: .kind)
      try c.encode(serverId, forKey: .serverId)
      try c.encodeIfPresent(name, forKey: .name)
      try c.encode(level, forKey: .level)
    case .mcpTool(let server, let tool, let grantedAt):
      try c.encode("mcp_tool", forKey: .kind)
      try c.encode(server, forKey: .server)
      try c.encode(tool, forKey: .tool)
      try c.encodeIfPresent(grantedAt, forKey: .grantedAt)
    case .unsupported:
      break
    }
  }

  /// Merges grant lists, keeping the latest entry per resource id (matching host `normalizeBotGrants`)
  /// while preserving all unrecognized `.unsupported` grants verbatim and never letting a phone-side
  /// edit overwrite an unrecognized grant on the same resource.
  public static func merging(_ current: [BotGrant], with added: [BotGrant]) -> [BotGrant] {
    var result: [BotGrant] = []
    var indexById: [String: Int] = [:]
    var unsupportedResourceKeys: Set<String> = []
    for grant in current {
      if grant.isUnsupported {
        if let key = grant.resourceKey { unsupportedResourceKeys.insert(key) }
        result.append(grant)
      } else if let idx = indexById[grant.id] {
        result[idx] = grant
      } else {
        indexById[grant.id] = result.count
        result.append(grant)
      }
    }
    for grant in added {
      if grant.isUnsupported {
        if let key = grant.resourceKey { unsupportedResourceKeys.insert(key) }
        result.append(grant)
      } else if let key = grant.resourceKey, unsupportedResourceKeys.contains(key) {
        continue
      } else if let idx = indexById[grant.id] {
        result[idx] = grant
      } else {
        indexById[grant.id] = result.count
        result.append(grant)
      }
    }
    return result
  }

  /// Removes a recognized grant while leaving unrecognized `.unsupported` grants untouched.
  public static func removing(_ target: BotGrant, from current: [BotGrant]) -> [BotGrant] {
    guard !target.isUnsupported else { return current }
    return current.filter { $0.isUnsupported || $0.id != target.id }
  }

  /// Replaces only place grants (project/folder/computer) while preserving all existing SSH and MCP tool grants.
  public static func replacingPlaceGrants(_ current: [BotGrant], with nextPlaces: [BotGrant]) -> [BotGrant] {
    let preserved = current.filter { !$0.isPlaceGrant }
    let places = nextPlaces.filter(\.isPlaceGrant)
    return merging(places, with: preserved)
  }

  /// Ensures all existing MCP tool grants from `existing` remain present in `updated` unless explicitly removed.
  public static func preservingMcpTools(in updated: [BotGrant], from existing: [BotGrant]) -> [BotGrant] {
    let existingMcp = existing.filter(\.isMcpToolGrant)
    guard !existingMcp.isEmpty else { return updated }
    return merging(updated, with: existingMcp)
  }
}

/// 宿主机上由 Kettu 托管的 SSH 服务器摘要（只读快照，不含任何密钥或密码）。
public struct ManagedSshServer: Codable, Hashable, Sendable, Identifiable {
  public enum Tier: String, Codable, Hashable, Sendable {
    case standard
    case production

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = Tier(rawValue: raw) ?? .standard
    }
  }

  public var id: String
  public var alias: String
  public var name: String?
  public var host: String
  public var port: Int
  public var username: String
  public var groups: [String]
  public var tier: Tier
  public var note: String
  public var deletedAt: Double?

  public var endpoint: String {
    port == 22 ? "\(username)@\(host)" : "\(username)@\(host):\(port)"
  }

  public init(
    id: String, alias: String, name: String? = nil, host: String, port: Int = 22, username: String = "",
    groups: [String] = [], tier: Tier = .standard, note: String = "", deletedAt: Double? = nil
  ) {
    self.id = id
    self.alias = alias
    self.name = name
    self.host = host
    self.port = port
    self.username = username
    self.groups = groups
    self.tier = tier
    self.note = note
    self.deletedAt = deletedAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    alias = try c.decodeIfPresent(String.self, forKey: .alias) ?? ""
    name = try c.decodeIfPresent(String.self, forKey: .name)
    host = try c.decodeIfPresent(String.self, forKey: .host) ?? ""
    port = try c.decodeIfPresent(Int.self, forKey: .port) ?? 22
    username = try c.decodeIfPresent(String.self, forKey: .username) ?? ""
    groups = try c.decodeIfPresent([String].self, forKey: .groups) ?? []
    tier = try c.decodeIfPresent(Tier.self, forKey: .tier) ?? .standard
    note = try c.decodeIfPresent(String.self, forKey: .note) ?? ""
    deletedAt = try c.decodeIfPresent(Double.self, forKey: .deletedAt)
  }
}

/// 宿主机 SSH 服务器托管库的安全客户端快照（来自 `sshVault.get`）。
public struct SshVaultSnapshot: Codable, Hashable, Sendable {
  public var enabled: Bool
  public var servers: [ManagedSshServer]

  public static let empty = SshVaultSnapshot(enabled: false, servers: [])

  public init(enabled: Bool = false, servers: [ManagedSshServer] = []) {
    self.enabled = enabled
    self.servers = servers
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
    servers = try c.decodeIfPresent([ManagedSshServer].self, forKey: .servers) ?? []
  }

  /// 未被软删除的有效托管服务器列表。
  public var activeServers: [ManagedSshServer] {
    servers.filter { $0.deletedAt == nil }
  }
}

// MARK: - Bot 多对话

/// Bot 对话类型：主对话、用户并行对话或外部渠道私聊/群对话。
public enum BotChatKind: String, Codable, Hashable, Sendable {
  case main
  case user
  case channel

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotChatKind(rawValue: raw) ?? .user
  }
}

/// 渠道对话对应的外部聊天元数据。
public struct BotChatChannel: Codable, Hashable, Sendable {
  public var channelKey: String
  public var connectionId: String?
  public var chatId: String
  public var topicId: String?
  public var chatTitle: String?
  /// 为 true 表示主人与该 Bot 专属机器人的私聊；否则为外部群聊。
  public var direct: Bool?

  public init(
    channelKey: String, connectionId: String? = nil, chatId: String,
    topicId: String? = nil, chatTitle: String? = nil, direct: Bool? = nil
  ) {
    self.channelKey = channelKey
    self.connectionId = connectionId
    self.chatId = chatId
    self.topicId = topicId
    self.chatTitle = chatTitle
    self.direct = direct
  }
}

/// Bot 下的一条持久对话（主对话、用户并行对话或渠道群/私聊对话）。
public struct BotChat: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var kind: BotChatKind
  /// 对应会话 ID；新建空白对话尚未发首条消息时为 nil。
  public var sessionId: String?
  public var title: String
  /// True when the user manually renamed this chat; absent/nil when auto-titled or untitled.
  public var titleManuallySet: Bool?
  public var archived: Bool
  public var createdAt: Double
  public var updatedAt: Double
  /// 单条对话覆盖的权限级别；为空时沿用 Bot 的 `chatLevel` 或群上限。
  public var level: BotGrantLevel?
  public var channel: BotChatChannel?

  /// 是否可作为 Bot 默认对话候选（未归档且非外部渠道对话）。
  public var isDefaultCandidate: Bool {
    !archived && (kind == .main || kind == .user)
  }

  /// 是否为外部群聊（其他人可见/可说话，受渠道上限约束，不向其他 Bot 交活，记忆写需审批）。
  public var isOutsideGroup: Bool {
    kind == .channel && channel?.direct != true
  }

  /// Resolves the chat's display title, honoring `titleManuallySet`:
  /// - Default (main) chats return a title only when manually renamed; otherwise `nil` so callers
  ///   show the localized "Main chat" label even if an auto-title is present.
  /// - Channel chats prefer `channel.chatTitle` unless manually renamed, in which case `title`
  ///   and `summaryTitle` win.
  /// - Non-default personal chats (and archived chats) prefer `title`, then `summaryTitle`, then
  ///   `channel.chatTitle`.
  public func resolvedTitle(summaryTitle: String? = nil, isDefault: Bool = false) -> String? {
    let manual = titleManuallySet == true
    if isDefault {
      guard manual else { return nil }
      return Self.firstNonEmpty([title, summaryTitle])
    }
    if kind == .channel && !manual {
      return Self.firstNonEmpty([channel?.chatTitle, title, summaryTitle])
    }
    return Self.firstNonEmpty([title, summaryTitle, channel?.chatTitle])
  }

  private static func firstNonEmpty(_ candidates: [String?]) -> String? {
    for candidate in candidates {
      guard let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
        continue
      }
      return trimmed
    }
    return nil
  }

  public init(
    id: String, kind: BotChatKind, sessionId: String? = nil, title: String = "",
    titleManuallySet: Bool? = nil,
    archived: Bool = false, createdAt: Double = 0, updatedAt: Double = 0,
    level: BotGrantLevel? = nil, channel: BotChatChannel? = nil
  ) {
    self.id = id
    self.kind = kind
    self.sessionId = sessionId
    self.title = title
    self.titleManuallySet = titleManuallySet
    self.archived = archived
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.level = level
    self.channel = channel
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    kind = try c.decodeIfPresent(BotChatKind.self, forKey: .kind) ?? .user
    sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    titleManuallySet = try c.decodeIfPresent(Bool.self, forKey: .titleManuallySet)
    archived = try c.decodeIfPresent(Bool.self, forKey: .archived) ?? false
    createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
    updatedAt = try c.decodeIfPresent(Double.self, forKey: .updatedAt) ?? 0
    level = try c.decodeIfPresent(BotGrantLevel.self, forKey: .level)
    channel = try c.decodeIfPresent(BotChatChannel.self, forKey: .channel)
  }
}

/// What the menus offer for one of a Bot's chats.
public struct BotChatChoices: Equatable, Sendable {
  public var rename: Bool
  /// Make it the Bot's main chat.
  public var makeMain: Bool
  public var archive: Bool
  public var delete: Bool

  public init(rename: Bool = false, makeMain: Bool = false, archive: Bool = false, delete: Bool = false) {
    self.rename = rename
    self.makeMain = makeMain
    self.archive = archive
    self.delete = delete
  }
}

/// 新对话或外部入口启动时指定的 Agent、模型、推理强度与原生权限模式。
public struct BotChatStart: Codable, Hashable, Sendable {
  public var agentId: String?
  public var model: String?
  public var effort: String?
  /// 首条消息显式选定的原生权限模式（例如 `auto`、`accept-edits`、`full-access`）。
  public var mode: String?

  public init(
    agentId: String? = nil, model: String? = nil, effort: String? = nil, mode: String? = nil
  ) {
    self.agentId = agentId
    self.model = model
    self.effort = effort
    self.mode = mode
  }
}

/// Bot 原生权限模式上限校验与默认模式映射（与桌面端 `permission-modes.ts` 保持一致）。
public enum BotPermissionMode {
  private static let fullAccessModes: Set<String> = [
    "bypassPermissions",
    "fullAccess",
    "agent-full-access",
    "danger-full-access",
    "dangerously-skip-permissions",
    "yolo",
    "full-access",
    "bypass_permissions",
  ]

  private static let unrestrictedSandboxModes: Set<String> = [
    "danger-full-access-ask",
  ]

  private static let unrankedFullAccessAliases: Set<String> = Set(
    fullAccessModes.map { $0.lowercased() }
  ).union([
    "full_access",
    "fullaccess",
    "full access",
    "always-approve",
    "always_approve",
    "bypass",
  ])

  private static let safeUnrankedModes: Set<String> = [
    "default",
    "ask",
    "read-only",
    "read_only",
    "readonly",
    "plan",
  ]

  private static let botGatedHarnesses: Set<String> = [
    "claude-code",
    "codex",
    "pi",
  ]

  private static let qoderRanks: [String: Int] = [
    "default": 1,
    "dontAsk": 1,
    "acceptEdits": 2,
    "auto": 3,
    "yolo": 4,
  ]

  private static let qoderModeOrder: [String] = [
    "default", "acceptEdits", "auto", "yolo",
  ]

  private static let rankedModes: [String: [String: Int]] = [
    "claude-code": [
      "plan": 1,
      "default": 1,
      "dontAsk": 1,
      "acceptEdits": 2,
      "auto": 3,
      "bypassPermissions": 4,
    ],
    "codex": [
      "read-only": 1,
      "workspace-write": 2,
      "agent": 3,
      "danger-full-access-ask": 3,
      "agent-full-access": 4,
    ],
    "deepseek": [
      "plan": 1,
      "read-only": 1,
      "workspace-write": 2,
      "danger-full-access": 4,
    ],
    "qoder": qoderRanks,
    "qoder-cn": qoderRanks,
    "codebuddy": [
      "plan": 1,
      "default": 1,
      "dontAsk": 1,
      "acceptEdits": 2,
      "auto": 3,
      "bypassPermissions": 4,
      "fullAccess": 4,
    ],
    "antigravity": [
      "default": 1,
      "plan": 1,
      "accept-edits": 2,
      "auto": 3,
      "dangerously-skip-permissions": 4,
    ],
    "grok": [
      "plan": 1,
      "default": 1,
      "auto": 3,
      "bypassPermissions": 4,
    ],
    "pi": [
      "default": 1,
      "accept-edits": 2,
      "auto": 3,
      "plan": 1,
      "full-access": 4,
    ],
    "omp": [
      "default": 1,
      "auto": 3,
      "plan": 1,
      "full-access": 4,
    ],
    "droid": [
      "spec": 1,
      "normal": 1,
      "auto-low": 2,
      "auto-medium": 2,
      "auto-high": 3,
    ],
  ]

  private static let rankedModeOrder: [String: [String]] = [
    "claude-code": ["default", "acceptEdits", "plan", "auto", "bypassPermissions"],
    "codex": ["read-only", "workspace-write", "agent", "agent-full-access"],
    "deepseek": ["plan", "read-only", "workspace-write", "danger-full-access"],
    "qoder": qoderModeOrder,
    "qoder-cn": qoderModeOrder,
    "codebuddy": ["default", "acceptEdits", "plan", "auto", "bypassPermissions"],
    "antigravity": ["default", "accept-edits", "auto", "plan", "dangerously-skip-permissions"],
    "grok": ["default", "auto", "plan", "bypassPermissions"],
    "pi": ["default", "accept-edits", "auto", "plan", "full-access"],
    "omp": ["default", "auto", "plan", "full-access"],
    "droid": ["normal", "auto-low", "auto-medium", "spec", "auto-high"],
  ]

  private static let rankedFullAccessIds: [String: String] = [
    "claude-code": "bypassPermissions",
    "codex": "agent-full-access",
    "deepseek": "danger-full-access",
    "qoder": "yolo",
    "qoder-cn": "yolo",
    "codebuddy": "bypassPermissions",
    "antigravity": "dangerously-skip-permissions",
    "grok": "bypassPermissions",
    "pi": "full-access",
    "omp": "full-access",
  ]

  private static let modeTierAliases: [String: Int] = [
    "ask": 1,
    "default": 1,
    "read-only": 1,
    "read_only": 1,
    "readonly": 1,
    "accept-edits": 2,
    "accept_edits": 2,
    "accept edits": 2,
    "acceptedits": 2,
    "workspace-write": 2,
    "workspace_write": 2,
    "auto": 3,
    "agent": 3,
    "full-access": 4,
    "full_access": 4,
    "full access": 4,
    "fullaccess": 4,
    "bypasspermissions": 4,
    "bypass-permissions": 4,
    "bypass_permissions": 4,
    "always-approve": 4,
    "always_approve": 4,
    "agent-full-access": 4,
    "danger-full-access": 4,
  ]

  private static let harnessModeRulesSince: [String: String] = [
    "droid": "0.2.19",
    "doubao": "0.2.19",
  ]

  private static func usesModeRules(harness: String, hostVersion: String?) -> Bool {
    guard let floor = harnessModeRulesSince[harness] else { return true }
    return !ModelPickerNoModelsNotice.isKnownOlderThan(hostVersion, floor)
  }

  private static let scopeAskingModes: [String: [String: String]] = [
    "claude-code": ["read": "default", "edit": "default", "commands": "default"],
    "codex": ["read": "read-only", "edit": "workspace-write", "commands": "workspace-write"],
    "qoder": ["read": "default", "edit": "default", "commands": "default"],
    "qoder-cn": ["read": "default", "edit": "default", "commands": "default"],
    "codebuddy": ["read": "default", "edit": "default", "commands": "default"],
    "antigravity": ["read": "default", "edit": "default", "commands": "default"],
    "grok": ["read": "default", "edit": "default", "commands": "default"],
    "pi": ["read": "default", "edit": "default", "commands": "default"],
    "omp": ["read": "plan", "edit": "default", "commands": "default"],
    "deepseek": ["read": "read-only", "edit": "workspace-write", "commands": "workspace-write"],
    "opencode": ["read": "plan", "edit": "build", "commands": "build"],
    "zcode": ["read": "plan", "edit": "edit", "commands": "build"],
    "trae": ["read": "plan", "edit": "default", "commands": "default"],
    "doubao": ["read": "plan", "edit": "default", "commands": "default"],
    "gitlab-duo": ["read": "plan", "edit": "build", "commands": "build"],
    "cline": ["read": "plan"],
    "fake-agent": ["read": "ask", "edit": "ask", "commands": "ask"],
  ]

  /// Strips any account suffix (e.g. `claude-code~work` -> `claude-code`).
  public static func harness(of agentId: String) -> String {
    let base = agentId.split(separator: "~", maxSplits: 1).first.map(String.init) ?? agentId
    return base.lowercased()
  }

  /// Kimi's auto also runs without confirmation. Keep yolo on the shared full access path.
  public static func isKimiAuto(agentId: String, mode: String) -> Bool {
    mode.lowercased() == "auto" && harness(of: agentId) == "kimi"
  }

  /// Whether the mode runs without confirmation, using its native ID before any display name.
  public static func isFullAccess(_ mode: String, agentId: String = "", name: String = "") -> Bool {
    if isKimiAuto(agentId: agentId, mode: mode) { return true }
    let text = "\(mode) \(name)".lowercased()
    return ["bypass", "full", "yolo", "danger"].contains { text.contains($0) }
  }

  /// Exact host full-access check matching `src/shared/agents.ts:isFullAccessMode` (no substring guesses).
  static func isExactFullAccess(_ mode: String, agentId: String = "") -> Bool {
    if mode == "auto" && harness(of: agentId) == "kimi" { return true }
    return fullAccessModes.contains(mode)
  }

  private static func isUnrestrictedSandbox(_ mode: String) -> Bool {
    unrestrictedSandboxModes.contains(mode)
  }

  private static func isUnrankedFullAccess(_ mode: String, agentId: String) -> Bool {
    let lower = mode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return isExactFullAccess(lower, agentId: agentId) || unrankedFullAccessAliases.contains(lower)
  }

  private static func isSafeUnranked(_ mode: String) -> Bool {
    safeUnrankedModes.contains(mode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }

  private static func widestAllowedRankedMode(
    harness: String,
    ceiling: Int,
    allowFullAccess: Bool,
    choices: Set<String>?
  ) -> String? {
    guard let ordered = rankedModeOrder[harness], let ranks = rankedModes[harness] else { return nil }
    var best: String?
    for mode in ordered {
      if mode == "plan" || (harness == "droid" && mode == "spec") { continue }
      guard let rank = ranks[mode], rank <= ceiling else { continue }
      if !allowFullAccess && rank == 4 { continue }
      if let choices, !choices.contains(mode) { continue }
      best = mode
    }
    return best
  }

  /// Normalizes cross-harness aliases on ranked harnesses to the harness's native mode ID.
  public static func normalizeModeAlias(harness: String, value: String) -> String {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let ranks = rankedModes[harness] else { return trimmed }
    if ranks[trimmed] != nil { return trimmed }
    guard let tier = modeTierAliases[trimmed.lowercased()] else { return trimmed }
    if tier == 4 { return rankedFullAccessIds[harness] ?? trimmed }
    return widestAllowedRankedMode(harness: harness, ceiling: tier, allowFullAccess: false, choices: nil) ?? trimmed
  }

  static func normalizedPick(agentId: String, mode: String, hostVersion: String?) -> String {
    let id = harness(of: agentId)
    return usesModeRules(harness: id, hostVersion: hostVersion)
      ? normalizeModeAlias(harness: id, value: mode) : mode.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Checks whether native permission `mode` is within `ceiling`, matching `botModeAllowedByCeiling`.
  public static func isAllowed(
    agentId: String, mode: String, ceiling: BotGrantLevel, hostVersion: String? = nil
  ) -> Bool {
    if ceiling == .full { return true }
    let harnessId = harness(of: agentId)
    if harnessId == "kimi" {
      if isUnrankedFullAccess(mode, agentId: agentId) { return false }
      return isSafeUnranked(mode)
    }
    if isExactFullAccess(mode, agentId: agentId) || isUnrestrictedSandbox(mode) { return false }
    let unrankedAllowed =
      ceiling != .read || mode == "plan" || mode == "read-only" || mode == "ask" || mode == "default"
    if let table = rankedModes[harnessId], usesModeRules(harness: harnessId, hostVersion: hostVersion) {
      let maxRank: Int =
        switch ceiling {
        case .read: 1
        case .write: 2
        case .commands: 3
        case .full: 4
        }
      return table[mode].map { $0 <= maxRank } ?? (ceiling != .read)
    }
    return unrankedAllowed
  }

  /// Picks the host-consistent fallback native permission mode for an unstarted Bot chat at `level`,
  /// matching Step 3 of `src/shared/bots.ts:resolveBotEmptyPermissionMode`.
  public static func defaultMode(
    choices: [ConfigOption.Choice], level: BotGrantLevel, agentId: String = "", hostVersion: String? = nil
  ) -> String? {
    let harnessId = harness(of: agentId)
    guard harnessId != "kimi" else { return nil }
    let choiceSet = Set(choices.map(\.value))
    let usesRules = usesModeRules(harness: harnessId, hostVersion: hostVersion)
    let ranked = usesRules && rankedModes[harnessId] != nil
    let offersFullAccess = choices.contains { isExactFullAccess($0.value, agentId: agentId) }
    func firstMatching(_ predicate: (String) -> Bool) -> String? {
      choices.first(where: { predicate($0.value) })?.value
    }

    if level == .full {
      if let full = firstMatching({ isExactFullAccess($0, agentId: agentId) }) { return full }
      if ranked,
        let clamped = widestAllowedRankedMode(
          harness: harnessId, ceiling: 4, allowFullAccess: false, choices: choiceSet
        ),
        choiceSet.contains(clamped)
      {
        return clamped
      }
      return nil
    }

    let scopeKey = level == .read ? "read" : (level == .write ? "edit" : "commands")
    if botGatedHarnesses.contains(harnessId) {
      if let asking = scopeAskingModes[harnessId]?[scopeKey], choiceSet.contains(asking) {
        return asking
      }
      return nil
    }

    if ranked {
      let rank = level == .read ? 1 : (level == .write ? 2 : 3)
      if let mapped = widestAllowedRankedMode(
        harness: harnessId, ceiling: rank, allowFullAccess: offersFullAccess, choices: choiceSet
      ), choiceSet.contains(mapped) {
        return mapped
      }
      return nil
    }

    if usesRules, let asking = scopeAskingModes[harnessId]?[scopeKey], choiceSet.contains(asking) {
      return asking
    }
    switch level {
    case .commands:
      return firstMatching { $0 == "auto" || $0 == "agent" || $0 == "workspace-write" || $0 == "build" }
    case .write:
      return firstMatching {
        $0 == "accept-edits" || $0 == "acceptEdits" || $0 == "workspace-write" || $0 == "edit" || $0 == "build"
      }
    case .read:
      return firstMatching { $0 == "default" || $0 == "read-only" || $0 == "ask" || $0 == "plan" }
    case .full:
      return nil
    }
  }

  /// Whether a Bot chat inherits the selected agent's configured default `startMode`.
  /// Applies only to personal chats (not channel DMs or outside groups) when neither the chat nor
  /// the Bot pins an explicit permission level.
  public static func shouldInheritAgentStartMode(bot: BotView, chat: BotChat?) -> Bool {
    if let chat, chat.kind == .channel || chat.isOutsideGroup { return false }
    return chat?.level == nil && bot.chatLevel == nil
  }

  /// Resolves the displayed permission mode value before a Bot chat's first message, matching
  /// `src/shared/bots.ts:resolveBotEmptyPermissionMode`.
  public static func resolveEmptyMode(
    agentId: String,
    bot: BotView,
    chat: BotChat?,
    choices: [ConfigOption.Choice],
    explicitMode: String?,
    agentStartMode: String?,
    fallbackValue: String?,
    hostVersion: String? = nil
  ) -> String? {
    let harnessId = harness(of: agentId)
    let ranked = usesModeRules(harness: harnessId, hostVersion: hostVersion) && rankedModes[harnessId] != nil
    let outside = chat?.isOutsideGroup == true
    let ceiling = bot.chatCeiling(for: chat)
    let choiceSet = Set(choices.map(\.value))
    let offersFullAccess = choices.contains { isExactFullAccess($0.value, agentId: agentId) }

    // 1. Explicit composer pick (outside groups remain capped at their entry ceiling).
    if let rawExplicit = explicitMode?.trimmingCharacters(in: .whitespacesAndNewlines), !rawExplicit.isEmpty {
      let normalized = normalizedPick(agentId: agentId, mode: rawExplicit, hostVersion: hostVersion)
      if choiceSet.contains(normalized),
        !outside || isAllowed(agentId: agentId, mode: normalized, ceiling: ceiling, hostVersion: hostVersion)
      {
        return normalized
      }
    }

    // 2. Personal chat with no pinned Bot/chat level inherits the selected agent's startMode.
    if shouldInheritAgentStartMode(bot: bot, chat: chat),
      let rawStart = agentStartMode?.trimmingCharacters(in: .whitespacesAndNewlines), !rawStart.isEmpty
    {
      let normalized = ranked ? normalizeModeAlias(harness: harnessId, value: rawStart) : rawStart
      if choiceSet.contains(normalized) {
        return normalized
      }
      if ranked, isExactFullAccess(normalized, agentId: agentId), !offersFullAccess,
        let clamped = widestAllowedRankedMode(
          harness: harnessId, ceiling: 4, allowFullAccess: false, choices: choiceSet
        ), choiceSet.contains(clamped)
      {
        return clamped
      }
    }

    // 3. Kimi preserves the host-reported value until the user explicitly chooses another mode.
    if harnessId == "kimi" {
      return fallbackValue
    }

    // 4. Fall back to chat level -> Bot level -> commands, capped at entry ceiling.
    return defaultMode(
      choices: choices, level: bot.effectiveChatLevel(for: chat), agentId: agentId, hostVersion: hostVersion
    ) ?? fallbackValue
  }

  /// Whether following the agent's default permission mode runs with (or could run with) Full access.
  /// Unlisted and unrecognized defaults are treated conservatively as possibly Full access.
  public static func isAgentDefaultFullAccess(
    agentId: String,
    agentOptions: AgentOptions?
  ) -> Bool {
    guard let entry = agentOptions else { return false }
    let harnessId = harness(of: agentId)
    let ranked = rankedModes[harnessId] != nil
    let modeOption = entry.config.first { $0.category == .mode && !$0.isBoolean }
    let choices = modeOption?.choices ?? []
    let choiceSet = Set(choices.map(\.value))
    let offersFullAccess = choices.contains { isExactFullAccess($0.value, agentId: agentId) }
    let fallback = modeOption?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

    func isDangerousMode(_ value: String) -> Bool {
      isExactFullAccess(value, agentId: agentId)
        || isUnrestrictedSandbox(value)
        || (!ranked && isUnrankedFullAccess(value, agentId: agentId))
    }

    if let rawStart = entry.startMode?.trimmingCharacters(in: .whitespacesAndNewlines), !rawStart.isEmpty {
      let normalized = ranked ? normalizeModeAlias(harness: harnessId, value: rawStart) : rawStart
      if choiceSet.contains(normalized) {
        return isDangerousMode(normalized)
      }
      if ranked, let rank = rankedModes[harnessId]?[normalized] {
        if choices.isEmpty { return isDangerousMode(normalized) }
        if isExactFullAccess(normalized, agentId: agentId) && !offersFullAccess {
          return false
        }
        if isDangerousMode(normalized) { return true }
        if rank < 4 {
          let resolved = defaultMode(choices: choices, level: .commands, agentId: agentId) ?? fallback
          return !resolved.isEmpty && isDangerousMode(resolved)
        }
      }
      return true
    }

    guard !fallback.isEmpty else { return false }
    if harnessId == "kimi" {
      if choiceSet.contains(fallback) { return isExactFullAccess(fallback, agentId: agentId) }
      return !isSafeUnranked(fallback)
    }
    let resolved = defaultMode(choices: choices, level: .commands, agentId: agentId) ?? fallback
    guard !resolved.isEmpty else { return false }
    if choiceSet.contains(resolved) { return isDangerousMode(resolved) }
    if ranked, let rank = rankedModes[harnessId]?[resolved] {
      return rank == 4 || isUnrestrictedSandbox(resolved)
    }
    return !isSafeUnranked(resolved)
  }

  /// Action taken when choosing a Bot's chat level in settings (`nil` = Follow agent default).
  public static func chatLevelSelectionAction(
    current: BotGrantLevel?,
    target: BotGrantLevel?,
    agentId: String,
    agentOptions: AgentOptions?
  ) -> BotChatLevelSelectionAction {
    if target == current { return .ignore }
    guard let target else {
      guard agentOptions != nil else { return .ignore }
      let changes = BotChanges(clearChatLevel: true)
      if current != .full && isAgentDefaultFullAccess(agentId: agentId, agentOptions: agentOptions) {
        return .confirmFullAccess(changes)
      }
      return .apply(changes)
    }
    let changes = BotChanges(chatLevel: target)
    if target == .full {
      return .confirmFullAccess(changes)
    }
    return .apply(changes)
  }
}

/// Decision for a chat-level selection in Bot settings.
public enum BotChatLevelSelectionAction: Equatable, Sendable {
  case ignore
  case apply(BotChanges)
  case confirmFullAccess(BotChanges)
}

/// `bots.newChat` 返回的新对话 ID 与刷新后的 Bot 快照。
public struct BotNewChatResult: Codable, Hashable, Sendable {
  public var chatId: String
  public var bot: BotView

  public init(chatId: String, bot: BotView) {
    self.chatId = chatId
    self.bot = bot
  }
}

// MARK: - 协作、通知、来源、工单与待办

/// Bot 通知开关。
public struct BotNotify: Codable, Hashable, Sendable {
  public var waiting: Bool
  public var done: Bool
  public var failed: Bool

  public static let standard = BotNotify(waiting: true, done: true, failed: true)

  public init(waiting: Bool = true, done: Bool = true, failed: Bool = true) {
    self.waiting = waiting
    self.done = done
    self.failed = failed
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    waiting = try c.decodeIfPresent(Bool.self, forKey: .waiting) ?? true
    done = try c.decodeIfPresent(Bool.self, forKey: .done) ?? true
    failed = try c.decodeIfPresent(Bool.self, forKey: .failed) ?? true
  }
}

/// Bot 协作与私密设置。
public struct BotCollab: Codable, Hashable, Sendable {
  /// 允许其他 Bot 向本 Bot 转交活儿。
  public var acceptHandoffs: Bool
  /// 私密 Bot：对其他 Bot 不可见，只接私聊（不接群聊、Webhook 或外部评论）。
  public var isPrivate: Bool
  /// 私密 Bot 仍允许向其转交活儿的例外 Bot ID 列表。
  public var exceptions: [String]

  public static let standard = BotCollab(acceptHandoffs: true, isPrivate: false, exceptions: [])

  private enum CodingKeys: String, CodingKey {
    case acceptHandoffs
    case isPrivate = "private"
    case exceptions
  }

  public init(acceptHandoffs: Bool = true, isPrivate: Bool = false, exceptions: [String] = []) {
    self.acceptHandoffs = acceptHandoffs
    self.isPrivate = isPrivate
    self.exceptions = exceptions
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    acceptHandoffs = try c.decodeIfPresent(Bool.self, forKey: .acceptHandoffs) ?? true
    isPrivate = try c.decodeIfPresent(Bool.self, forKey: .isPrivate) ?? false
    exceptions = try c.decodeIfPresent([String].self, forKey: .exceptions) ?? []
  }
}

/// Bot 的创建来源记录（由用户手动、另一个 Bot 提议或普通会话提议）。
public struct BotCreatedBy: Codable, Hashable, Sendable {
  public enum Kind: String, Codable, Hashable, Sendable {
    case user
    case bot
    case session

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = Kind(rawValue: raw) ?? .user
    }
  }

  public var kind: Kind
  public var at: Double
  public var botId: String?
  public var botName: String?
  public var sessionId: String?
  public var sessionTitle: String?
  public var request: String?

  public init(
    kind: Kind, at: Double = 0, botId: String? = nil, botName: String? = nil,
    sessionId: String? = nil, sessionTitle: String? = nil, request: String? = nil
  ) {
    self.kind = kind
    self.at = at
    self.botId = botId
    self.botName = botName
    self.sessionId = sessionId
    self.sessionTitle = sessionTitle
    self.request = request
  }
}

/// Bot 变更确认卡上的提议者信息，包含超出提议者自身权限的授权索引。
public struct BotProposerInfo: Codable, Hashable, Sendable {
  public var botId: String?
  public var botName: String?
  public var avatar: BotAvatar?
  public var widerGrantIndices: [Int]?
  public var createdBy: BotCreatedBy?

  public init(
    botId: String? = nil, botName: String? = nil, avatar: BotAvatar? = nil,
    widerGrantIndices: [Int]? = nil, createdBy: BotCreatedBy? = nil
  ) {
    self.botId = botId
    self.botName = botName
    self.avatar = avatar
    self.widerGrantIndices = widerGrantIndices
    self.createdBy = createdBy
  }
}

/// Bot 间交活工单的执行状态。
public enum BotHandoffStatus: String, Codable, Hashable, Sendable {
  case running
  case completed
  case failed

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotHandoffStatus(rawValue: raw) ?? .running
  }
}

/// Bot 间转交工单视图（用于任务页与协作设置页展示最近交活）。
public struct BotHandoffView: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var fromBotId: String?
  public var toBotId: String
  public var fromSessionId: String
  public var title: String
  public var chain: [String]
  public var status: BotHandoffStatus
  public var createdAt: Double
  public var endedAt: Double?
  public var summary: String?
  public var error: String?
  public var reassignedTo: BotReassignRef?
  public var reassignedFrom: BotReassignRef?
  public var deliverables: [BotDeliverable]?
  public var routingReason: String?
  public var targetHostId: String?
  public var targetHostName: String?
  public var projectPath: String?
  public var projectName: String?
  public var workspace: Bool?
  /// The host lost the job's instructions in a restart, so a reassignment has to bring new ones.
  public var originalPromptUnavailable: Bool?

  public init(
    id: String, fromBotId: String? = nil, toBotId: String, fromSessionId: String = "",
    title: String = "", chain: [String] = [], status: BotHandoffStatus = .running,
    createdAt: Double = 0, endedAt: Double? = nil, summary: String? = nil, error: String? = nil,
    reassignedTo: BotReassignRef? = nil, reassignedFrom: BotReassignRef? = nil,
    deliverables: [BotDeliverable]? = nil, routingReason: String? = nil,
    targetHostId: String? = nil, targetHostName: String? = nil,
    projectPath: String? = nil, projectName: String? = nil, workspace: Bool? = nil,
    originalPromptUnavailable: Bool? = nil
  ) {
    self.id = id
    self.fromBotId = fromBotId
    self.toBotId = toBotId
    self.fromSessionId = fromSessionId
    self.title = title
    self.chain = chain
    self.status = status
    self.createdAt = createdAt
    self.endedAt = endedAt
    self.summary = summary
    self.error = error
    self.reassignedTo = reassignedTo
    self.reassignedFrom = reassignedFrom
    self.deliverables = deliverables
    self.routingReason = routingReason
    self.targetHostId = targetHostId
    self.targetHostName = targetHostName
    self.projectPath = projectPath
    self.projectName = projectName
    self.workspace = workspace
    self.originalPromptUnavailable = originalPromptUnavailable
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    fromBotId = try c.decodeIfPresent(String.self, forKey: .fromBotId)
    toBotId = try c.decodeIfPresent(String.self, forKey: .toBotId) ?? ""
    fromSessionId = try c.decodeIfPresent(String.self, forKey: .fromSessionId) ?? ""
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    chain = try c.decodeIfPresent([String].self, forKey: .chain) ?? []
    status = try c.decodeIfPresent(BotHandoffStatus.self, forKey: .status) ?? .running
    createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
    endedAt = try c.decodeIfPresent(Double.self, forKey: .endedAt)
    summary = try c.decodeIfPresent(String.self, forKey: .summary)
    error = try c.decodeIfPresent(String.self, forKey: .error)
    reassignedTo = try? c.decodeIfPresent(BotReassignRef.self, forKey: .reassignedTo)
    reassignedFrom = try? c.decodeIfPresent(BotReassignRef.self, forKey: .reassignedFrom)
    deliverables = BotDeliverable.decodeLenientArray(from: c, forKey: .deliverables)
    routingReason = try c.decodeIfPresent(String.self, forKey: .routingReason)
    targetHostId = try c.decodeIfPresent(String.self, forKey: .targetHostId)
    targetHostName = try c.decodeIfPresent(String.self, forKey: .targetHostName)
    projectPath = try c.decodeIfPresent(String.self, forKey: .projectPath)
    projectName = try c.decodeIfPresent(String.self, forKey: .projectName)
    workspace = try c.decodeIfPresent(Bool.self, forKey: .workspace)
    originalPromptUnavailable = try c.decodeIfPresent(Bool.self, forKey: .originalPromptUnavailable)
  }
}

/// 会话里正在等待主人审批的就地资源/SSH 授权申请摘要。
public struct BotGrantAsk: Codable, Hashable, Sendable, Identifiable {
  public struct SshAsk: Codable, Hashable, Sendable {
    public var alias: String
    public var level: BotSshGrantLevel

    public init(alias: String, level: BotSshGrantLevel) {
      self.alias = alias
      self.level = level
    }
  }

  public var sessionId: String
  public var entryId: String
  public var projectName: String?
  public var hostName: String
  public var level: BotGrantLevel
  public var expiresAt: Double
  /// True when this ask only requests registering an unregistered local folder as a sidebar project.
  public var registerProjectOnly: Bool
  /// Sidebar removal can only be confirmed on a computer.
  public var unregisterProjectOnly: Bool = false
  public var unregisterProjectCount: Int?
  public var ssh: SshAsk?
  public var handoff: BotTargetAccessEntry.Handoff?

  public var id: String { "\(sessionId):\(entryId)" }

  public init(
    sessionId: String, entryId: String, projectName: String? = nil, hostName: String = "",
    level: BotGrantLevel = .read, expiresAt: Double = 0, registerProjectOnly: Bool = false,
    ssh: SshAsk? = nil, handoff: BotTargetAccessEntry.Handoff? = nil
  ) {
    self.sessionId = sessionId
    self.entryId = entryId
    self.projectName = projectName
    self.hostName = hostName
    self.level = level
    self.expiresAt = expiresAt
    self.registerProjectOnly = registerProjectOnly
    self.ssh = ssh
    self.handoff = handoff
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    sessionId = try c.decode(String.self, forKey: .sessionId)
    entryId = try c.decode(String.self, forKey: .entryId)
    projectName = try c.decodeIfPresent(String.self, forKey: .projectName)
    hostName = try c.decodeIfPresent(String.self, forKey: .hostName) ?? ""
    level = try c.decodeIfPresent(BotGrantLevel.self, forKey: .level) ?? .read
    expiresAt = try c.decodeIfPresent(Double.self, forKey: .expiresAt) ?? 0
    registerProjectOnly = try c.decodeIfPresent(Bool.self, forKey: .registerProjectOnly) ?? false
    unregisterProjectOnly = try c.decodeIfPresent(Bool.self, forKey: .unregisterProjectOnly) ?? false
    unregisterProjectCount = try? c.decode(Int.self, forKey: .unregisterProjectCount)
    ssh = try c.decodeIfPresent(SshAsk.self, forKey: .ssh)
    handoff = try c.decodeIfPresent(BotTargetAccessEntry.Handoff.self, forKey: .handoff)
  }
}

/// 群聊里等待主人审核发送的回复条目摘要。
public struct BotChannelReplyWait: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var chatId: String
  public var sessionId: String
  public var entryId: String
  public var channelKey: String
  public var chatTitle: String
  public var createdAt: Double

  public init(
    id: String, chatId: String, sessionId: String, entryId: String,
    channelKey: String, chatTitle: String = "", createdAt: Double = 0
  ) {
    self.id = id
    self.chatId = chatId
    self.sessionId = sessionId
    self.entryId = entryId
    self.channelKey = channelKey
    self.chatTitle = chatTitle
    self.createdAt = createdAt
  }
}

/// Bot 处于暂停态时被拦下的外部渠道或 Webhook 来电记录。
public struct BotPausedCall: Codable, Hashable, Sendable, Identifiable {
  public enum Source: String, Codable, Hashable, Sendable {
    case channel
    case webhook

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = Source(rawValue: raw) ?? .channel
    }
  }

  public var id: String
  public var at: Double
  public var source: Source
  public var channelKey: String?
  public var title: String
  public var chatTitle: String?
  public var text: String

  public init(
    id: String, at: Double, source: Source, channelKey: String? = nil,
    title: String = "", chatTitle: String? = nil, text: String = ""
  ) {
    self.id = id
    self.at = at
    self.source = source
    self.channelKey = channelKey
    self.title = title
    self.chatTitle = chatTitle
    self.text = text
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    at = try c.decodeIfPresent(Double.self, forKey: .at) ?? 0
    source = try c.decodeIfPresent(Source.self, forKey: .source) ?? .channel
    channelKey = try c.decodeIfPresent(String.self, forKey: .channelKey)
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    chatTitle = try c.decodeIfPresent(String.self, forKey: .chatTitle)
    text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
  }
}

// MARK: - 代码交付

/// ROLE.md 中交付规则可声明的交付步骤。
public enum BotDeliveryStepKind: String, Codable, Hashable, Sendable, CaseIterable {
  case push
  case pr
  case ci
  case merge
  case cleanup

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotDeliveryStepKind(rawValue: raw) ?? .push
  }
}

/// 单个交付步骤的状态。
public enum BotDeliveryStepState: String, Codable, Hashable, Sendable {
  case todo
  case running
  case done
  case failed

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotDeliveryStepState(rawValue: raw) ?? .todo
  }
}

/// 单个代码交付步骤的实时状态与进度细节。
public struct BotDeliveryStep: Codable, Hashable, Sendable {
  public var kind: BotDeliveryStepKind
  public var state: BotDeliveryStepState
  public var pr: Int?
  public var passed: Int?
  public var total: Int?
  public var into: String?

  public init(
    kind: BotDeliveryStepKind, state: BotDeliveryStepState,
    pr: Int? = nil, passed: Int? = nil, total: Int? = nil, into: String? = nil
  ) {
    self.kind = kind
    self.state = state
    self.pr = pr
    self.passed = passed
    self.total = total
    self.into = into
  }
}

/// 交付前执行的一项自检结果（如 typecheck、单元测试等）。
public struct BotDeliveryCheck: Codable, Hashable, Sendable {
  public var name: String
  public var ok: Bool
  public var count: Int?

  public init(name: String, ok: Bool, count: Int? = nil) {
    self.name = name
    self.ok = ok
    self.count = count
  }
}

/// ROLE.md 未约定交付方式时用户做出的选择。
public enum BotDeliveryChoice: String, Codable, Hashable, Sendable {
  case discard
  case pushPr = "push_pr"
  case merge

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotDeliveryChoice(rawValue: raw) ?? .pushPr
  }
}

/// 用户在交付卡片上可执行的操作（`bots.deliveryAction`）。
public enum BotDeliveryAction: String, Codable, Hashable, Sendable {
  case discard
  case pushPr = "push_pr"
  case merge
  case hold
  case `continue`
}

/// 工作会话向主对话回报的代码交付状态（含自动推进、没交代三选一、没交付完三态）。
public struct BotDelivery: Codable, Hashable, Sendable {
  public var summary: String
  public var checks: [BotDeliveryCheck]
  public var checksMs: Double?
  public var rule: String?
  public var steps: [BotDeliveryStep]
  public var base: String?
  public var added: Int?
  public var removed: Int?
  public var files: Int?
  public var held: Bool?
  public var choice: BotDeliveryChoice?
  public var cleanedAt: Double?
  public var empty: Bool?
  public var stoppedAt: Double?
  /// When a stuck rule-based delivery is being triaged by the Bot's owning chat via its work report.
  public var triaging: Bool?
  /// When its result was handed on or the user moved on in chat instead of picking an action on the
  /// card; nil on older hosts.
  public var passedAt: Double?
  public var passedInChat: Bool?
  public var reportedAt: Double

  /// Whether the delivery's change has already been merged according to its `merge` step.
  public var isMerged: Bool {
    steps.contains { $0.kind == .merge && $0.state == .done }
  }

  /// Whether it records any delivery step: push, pull request, checks or merge.
  public var hasSteps: Bool {
    steps.contains { $0.kind != .cleanup }
  }

  /// Whether the delivery already opened a pull request (by completed `pr` step or recorded number).
  public var hasPr: Bool {
    steps.contains { $0.kind == .pr && ($0.state == .done || $0.pr != nil) }
  }

  /// Whether something may still be decided on it: the user has not gone on in the chat, the Bot
  /// chat is not triaging it, and it is not merged, discarded or cleaned up.
  private var isOpen: Bool {
    empty != true && choice != .discard && cleanedAt == nil && passedAt == nil && passedInChat != true
      && triaging != true && !isMerged
  }

  /// The delivery is no longer waiting for the user.
  public var isPassed: Bool {
    (passedAt != nil || passedInChat == true) && choice != .discard && cleanedAt == nil && !isMerged
  }

  /// Only an explicit chat handoff leaves the card actionable without restoring the reminder.
  public var canActAfterChat: Bool {
    isPassed && passedInChat == true && empty != true && triaging != true
      && (stoppedAt != nil || !steps.contains { $0.state == .running })
  }

  /// A recorded PR may be closed. The work session checks it when the user chooses Push & PR.
  public func canAct(workActive: Bool) -> Bool {
    !workActive && (waits || canActAfterChat)
  }

  /// First non-cleanup step that failed, or (after `stoppedAt`) remains unfinished while not held.
  public var stuckStep: (step: BotDeliveryStep, failed: Bool)? {
    guard isOpen else { return nil }
    let nonCleanup = steps.filter { $0.kind != .cleanup }
    if let failed = nonCleanup.first(where: { $0.state == .failed }) {
      return (failed, true)
    }
    guard stoppedAt != nil else { return nil }
    if let left = nonCleanup.first(where: { $0.state != .done && !(held == true && $0.kind == .merge) }) {
      return (left, false)
    }
    return nil
  }

  /// Whether the delivery stopped short or failed on a non-cleanup step (and still needs user action).
  public var isUnfinished: Bool {
    stuckStep != nil
  }

  /// Whether no step delivers the change by itself and the user has not picked what happens to it.
  public var awaitsChoice: Bool {
    isOpen && choice == nil && !hasSteps
  }

  /// Whether the delivery waits for the user, as the desktop's `botDeliveryWaits` says. The cards,
  /// the tasks, the counts and the marks of references all go by this.
  public var waits: Bool {
    awaitsChoice || isUnfinished
  }

  public var waitsForUser: Bool { waits }

  /// Whether the user holds it before its merge.
  public var isHeld: Bool {
    isOpen && held == true
  }

  /// Whether the delivery is auto-advancing and can still be held before merging.
  public var canHold: Bool {
    isOpen && rule != nil && held != true && stoppedAt == nil
      && steps.contains { $0.state == .todo || $0.state == .running }
  }

  public init(
    summary: String, checks: [BotDeliveryCheck] = [], checksMs: Double? = nil, rule: String? = nil,
    steps: [BotDeliveryStep] = [], base: String? = nil, added: Int? = nil, removed: Int? = nil,
    files: Int? = nil, held: Bool? = nil, choice: BotDeliveryChoice? = nil, cleanedAt: Double? = nil,
    empty: Bool? = nil, stoppedAt: Double? = nil, triaging: Bool? = nil, passedAt: Double? = nil,
    passedInChat: Bool? = nil, reportedAt: Double = 0
  ) {
    self.summary = summary
    self.checks = checks
    self.checksMs = checksMs
    self.rule = rule
    self.steps = steps
    self.base = base
    self.added = added
    self.removed = removed
    self.files = files
    self.held = held
    self.choice = choice
    self.cleanedAt = cleanedAt
    self.empty = empty
    self.stoppedAt = stoppedAt
    self.triaging = triaging
    self.passedAt = passedAt
    self.passedInChat = passedInChat
    self.reportedAt = reportedAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
    checks = try c.decodeIfPresent([BotDeliveryCheck].self, forKey: .checks) ?? []
    checksMs = try c.decodeIfPresent(Double.self, forKey: .checksMs)
    rule = try c.decodeIfPresent(String.self, forKey: .rule)
    steps = try c.decodeIfPresent([BotDeliveryStep].self, forKey: .steps) ?? []
    base = try c.decodeIfPresent(String.self, forKey: .base)
    added = try c.decodeIfPresent(Int.self, forKey: .added)
    removed = try c.decodeIfPresent(Int.self, forKey: .removed)
    files = try c.decodeIfPresent(Int.self, forKey: .files)
    held = try c.decodeIfPresent(Bool.self, forKey: .held)
    choice = try c.decodeIfPresent(BotDeliveryChoice.self, forKey: .choice)
    cleanedAt = try c.decodeIfPresent(Double.self, forKey: .cleanedAt)
    empty = try c.decodeIfPresent(Bool.self, forKey: .empty)
    stoppedAt = try c.decodeIfPresent(Double.self, forKey: .stoppedAt)
    triaging = try c.decodeIfPresent(Bool.self, forKey: .triaging)
    passedAt = try c.decodeIfPresent(Double.self, forKey: .passedAt)
    passedInChat = try c.decodeIfPresent(Bool.self, forKey: .passedInChat)
    reportedAt = try c.decodeIfPresent(Double.self, forKey: .reportedAt) ?? 0
  }
}

// MARK: - 一对一外部渠道与群准入

/// 渠道运行模式：每只 Bot 独立连接、共享应用路由（如 GitHub）或旧版未迁移插件。
public enum BotChannelMode: String, Codable, Hashable, Sendable {
  case connections
  case shared
  case legacy

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotChannelMode(rawValue: raw) ?? .shared
  }
}

/// 渠道主人身份作用域：同平台所有 Bot 共享配对（如 Telegram）或按连接独立配对（如飞书）。
public enum BotChannelOwnerIdentity: String, Codable, Hashable, Sendable {
  case platform
  case connection

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotChannelOwnerIdentity(rawValue: raw) ?? .connection
  }
}

/// 外部渠道（或 Webhook）绑定的目标代码项目。
public struct BotChannelProject: Codable, Hashable, Sendable, Identifiable {
  public struct ID: Hashable, Sendable {
    public let hostId: String?
    public let path: String
  }

  public var id: ID { ID(hostId: hostId, path: path) }

  public var hostId: String?
  public var path: String
  public var name: String

  public init(hostId: String? = nil, path: String, name: String) {
    self.hostId = hostId
    self.path = path
    self.name = name
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    if let hostId { try c.encode(hostId, forKey: .hostId) } else { try c.encodeNil(forKey: .hostId) }
    try c.encode(path, forKey: .path)
    try c.encode(name, forKey: .name)
  }
}

/// 一对一外部渠道连接的平台身份（如 `@dev_kettu_bot` 或飞书应用名）。
public struct BotChannelIdentity: Codable, Hashable, Sendable {
  public var id: String
  public var label: String

  public init(id: String, label: String) {
    self.id = id
    self.label = label
  }
}

/// 已配对的主人账号记录。
public struct BotChannelOwner: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var label: String
  public var pairedAt: Double

  public init(id: String, label: String, pairedAt: Double = 0) {
    self.id = id
    self.label = label
    self.pairedAt = pairedAt
  }
}

/// 外部群聊的准入状态。
public enum BotChannelGroupState: String, Codable, Hashable, Sendable {
  case joined
  case declined
  case asking

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotChannelGroupState(rawValue: raw) ?? .asking
  }
}

/// 曾 @ 过该 Bot 的单个群聊视图。
public struct BotChannelGroupView: Codable, Hashable, Sendable, Identifiable {
  public struct Ask: Codable, Hashable, Sendable {
    public var senderLabel: String
    public var text: String
    public var at: Double

    public init(senderLabel: String, text: String, at: Double) {
      self.senderLabel = senderLabel
      self.text = text
      self.at = at
    }
  }

  public var chatId: String
  public var title: String
  public var state: BotChannelGroupState
  public var at: Double
  public var lastAt: Double?
  public var ask: Ask?

  public var id: String { chatId }

  public init(
    chatId: String, title: String, state: BotChannelGroupState,
    at: Double = 0, lastAt: Double? = nil, ask: Ask? = nil
  ) {
    self.chatId = chatId
    self.title = title
    self.state = state
    self.at = at
    self.lastAt = lastAt
    self.ask = ask
  }
}

/// 渠道声明的一对一连接凭据规范（由插件 manifest 定义）。
public struct BotChannelConnectionSpec: Codable, Hashable, Sendable {
  public var noun: [String: String]?
  public var help: [String: String]?
  public var fields: [PluginSetting]
  public var ownerIdentity: BotChannelOwnerIdentity

  public init(
    noun: [String: String]? = nil, help: [String: String]? = nil,
    fields: [PluginSetting] = [], ownerIdentity: BotChannelOwnerIdentity = .connection
  ) {
    self.noun = noun
    self.help = help
    self.fields = fields
    self.ownerIdentity = ownerIdentity
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    noun = try c.decodeIfPresent([String: String].self, forKey: .noun)
    help = try c.decodeIfPresent([String: String].self, forKey: .help)
    fields = try c.decodeIfPresent([PluginSetting].self, forKey: .fields) ?? []
    ownerIdentity = try c.decodeIfPresent(BotChannelOwnerIdentity.self, forKey: .ownerIdentity) ?? .connection
  }

  public func shownNoun(locale: String) -> String? {
    guard let noun, !noun.isEmpty else { return nil }
    let picked = PluginText.pick(noun, own: "", locale: locale)
    return picked.isEmpty ? nil : picked
  }

  public func shownHelp(locale: String) -> String? {
    guard let help, !help.isEmpty else { return nil }
    let picked = PluginText.pick(help, own: "", locale: locale)
    return picked.isEmpty ? nil : picked
  }
}

/// 单个 Bot 在一对一外部渠道上的独立连接实时快照（绝不含明文密钥）。
public struct BotChannelConnectionView: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var botId: String
  public var identity: BotChannelIdentity?
  /// 非密钥展示字段（如 App ID、Endpoint）。
  public var fields: [String: String]
  /// 已配置的字段键名列表（含已保存的密钥字段名，不含值）。
  public var set: [String]
  public var active: Bool
  public var state: BotChannelConnectionState
  public var detail: String?
  public var conflict: Bool
  public var connectedAt: Double?
  public var owners: [BotChannelOwner]
  public var pairingCode: BotPairingCode?
  public var groups: [BotChannelGroupView]?

  public init(
    id: String, botId: String, identity: BotChannelIdentity? = nil,
    fields: [String: String] = [:], set: [String] = [], active: Bool = false,
    state: BotChannelConnectionState = .off, detail: String? = nil, conflict: Bool = false,
    connectedAt: Double? = nil, owners: [BotChannelOwner] = [],
    pairingCode: BotPairingCode? = nil, groups: [BotChannelGroupView]? = nil
  ) {
    self.id = id
    self.botId = botId
    self.identity = identity
    self.fields = fields
    self.set = set
    self.active = active
    self.state = state
    self.detail = detail
    self.conflict = conflict
    self.connectedAt = connectedAt
    self.owners = owners
    self.pairingCode = pairingCode
    self.groups = groups
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decode(String.self, forKey: .botId)
    identity = try c.decodeIfPresent(BotChannelIdentity.self, forKey: .identity)
    fields = try c.decodeIfPresent([String: String].self, forKey: .fields) ?? [:]
    set = try c.decodeIfPresent([String].self, forKey: .set) ?? []
    active = try c.decodeIfPresent(Bool.self, forKey: .active) ?? false
    state = try c.decodeIfPresent(BotChannelConnectionState.self, forKey: .state) ?? .off
    detail = try c.decodeIfPresent(String.self, forKey: .detail)
    conflict = try c.decodeIfPresent(Bool.self, forKey: .conflict) ?? false
    connectedAt = try c.decodeIfPresent(Double.self, forKey: .connectedAt)
    owners = try c.decodeIfPresent([BotChannelOwner].self, forKey: .owners) ?? []
    pairingCode = try c.decodeIfPresent(BotPairingCode.self, forKey: .pairingCode)
    groups = try c.decodeIfPresent([BotChannelGroupView].self, forKey: .groups)
  }
}

// MARK: - Webhook Entries

/// How a webhook entry verifies incoming HTTP calls.
public enum BotWebhookAuthMode: String, Codable, Hashable, Sendable, CaseIterable {
  case signature
  case token
  case none

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotWebhookAuthMode(rawValue: raw) ?? .signature
  }
}

/// Maximum character length for a custom webhook static-token HTTP header name.
public let botWebhookAuthHeaderMaxChars = 64

/// Returns the trimmed, lower-cased custom webhook auth header name, or nil when empty or invalid.
/// Matches the host contract (`^[A-Za-z0-9-]+$`, max 64 chars).
public func cleanBotWebhookAuthHeader(_ value: String?) -> String? {
  guard let value else { return nil }
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  guard !trimmed.isEmpty, trimmed.count <= botWebhookAuthHeaderMaxChars else { return nil }
  let valid = trimmed.unicodeScalars.allSatisfy { scalar in
    (scalar.value >= 0x30 && scalar.value <= 0x39)
      || (scalar.value >= 0x61 && scalar.value <= 0x7A)
      || scalar.value == 0x2D
  }
  return valid ? trimmed : nil
}

/// Validates an optional user-typed custom webhook auth header: blank is valid (clears to auto-detect),
/// otherwise must match `^[A-Za-z0-9-]+$` and fit within `botWebhookAuthHeaderMaxChars`.
public func isValidBotWebhookAuthHeaderInput(_ value: String) -> Bool {
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty || cleanBotWebhookAuthHeader(trimmed) != nil
}

/// Single webhook entry definition for a Bot (secrets stay in the Home Host key store and are never returned).
public struct BotWebhook: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var name: String
  public var instruction: String
  public var maxLevel: BotGrantLevel
  public var callbackUrl: String?
  public var enabled: Bool
  /// How incoming calls are verified; defaults to `.signature` when omitted by older hosts.
  public var authMode: BotWebhookAuthMode
  /// Optional custom HTTP header name checked in `.token` mode (lower-cased).
  public var authHeader: String?
  public var project: BotChannelProject?
  public var createdAt: Double
  public var secretAt: Double

  public init(
    id: String, name: String, instruction: String, maxLevel: BotGrantLevel = .read,
    callbackUrl: String? = nil, enabled: Bool = true, authMode: BotWebhookAuthMode = .signature,
    authHeader: String? = nil, project: BotChannelProject? = nil,
    createdAt: Double = 0, secretAt: Double = 0
  ) {
    self.id = id
    self.name = name
    self.instruction = instruction
    self.maxLevel = maxLevel
    self.callbackUrl = callbackUrl
    self.enabled = enabled
    self.authMode = authMode
    self.authHeader = cleanBotWebhookAuthHeader(authHeader)
    self.project = project
    self.createdAt = createdAt
    self.secretAt = secretAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
    instruction = try c.decodeIfPresent(String.self, forKey: .instruction) ?? ""
    maxLevel = try c.decodeIfPresent(BotGrantLevel.self, forKey: .maxLevel) ?? .read
    callbackUrl = try c.decodeIfPresent(String.self, forKey: .callbackUrl)
    enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    authMode = try c.decodeIfPresent(BotWebhookAuthMode.self, forKey: .authMode) ?? .signature
    authHeader = cleanBotWebhookAuthHeader(try c.decodeIfPresent(String.self, forKey: .authHeader))
    project = try c.decodeIfPresent(BotChannelProject.self, forKey: .project)
    createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
    secretAt = try c.decodeIfPresent(Double.self, forKey: .secretAt) ?? createdAt
  }
}

/// Payload for creating or updating a Bot webhook entry.
public struct BotWebhookInput: Hashable, Sendable {
  public var name: String?
  public var instruction: String?
  public var maxLevel: BotGrantLevel?
  /// Outer nil omits the field; `.some(nil)` explicitly clears the callback URL on the host.
  public var callbackUrl: String??
  public var enabled: Bool?
  public var authMode: BotWebhookAuthMode?
  /// Outer nil omits the field; `.some(nil)` or `.some("")` explicitly encodes JSON `null` to clear it.
  public var authHeader: String??
  /// Outer nil omits the field; `.some(nil)` explicitly clears the project to run in the Bot's workspace.
  public var project: BotChannelProject??

  public init(
    name: String? = nil, instruction: String? = nil, maxLevel: BotGrantLevel? = nil,
    callbackUrl: String?? = nil, enabled: Bool? = nil, authMode: BotWebhookAuthMode? = nil,
    authHeader: String?? = nil, project: BotChannelProject?? = nil
  ) {
    self.name = name
    self.instruction = instruction
    self.maxLevel = maxLevel
    self.callbackUrl = callbackUrl
    self.enabled = enabled
    self.authMode = authMode
    self.authHeader = authHeader
    self.project = project
  }

  public var json: JSONValue {
    var obj: JSONObject = [:]
    if let name { obj["name"] = .string(name) }
    if let instruction { obj["instruction"] = .string(instruction) }
    if let maxLevel {
      obj["maxLevel"] = .string(maxLevel.rawValue)
    }
    if let callbackUrl {
      obj["callbackUrl"] = callbackUrl.map(JSONValue.string) ?? .null
    }
    if let enabled { obj["enabled"] = .bool(enabled) }
    if let authMode { obj["authMode"] = .string(authMode.rawValue) }
    if let authHeader {
      obj["authHeader"] = cleanBotWebhookAuthHeader(authHeader).map(JSONValue.string) ?? .null
    }
    if let project {
      if let proj = project {
        obj["project"] = .object([
          "hostId": proj.hostId.map(JSONValue.string) ?? .null,
          "path": .string(proj.path),
          "name": .string(proj.name),
        ])
      } else {
        obj["project"] = .null
      }
    }
    return .object(obj)
  }

  /// Builds an update payload from the webhook detail form, omitting `project` whenever the user
  /// has not changed the project picker so a webhook bound to an unrecognized grant keeps its
  /// existing binding instead of clearing it to the Bot workspace.
  public static func makeUpdate(
    existing: BotWebhook,
    name: String,
    instruction: String,
    maxLevel: BotGrantLevel,
    callbackUrl: String,
    authMode: BotWebhookAuthMode,
    authHeader: String,
    selectedProjectId: BotChannelProject.ID?,
    projectChanged: Bool,
    grantedProjects: [BotChannelProject]
  ) -> BotWebhookInput {
    let cb = callbackUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    let nextAuthHeader: String?? =
      if authMode == .token {
        .some(cleanBotWebhookAuthHeader(authHeader))
      } else if existing.authHeader != nil {
        .some(nil)
      } else {
        nil
      }
    let nextProject: BotChannelProject?? =
      if !projectChanged {
        nil
      } else if selectedProjectId == nil {
        existing.project == nil ? nil : .some(nil)
      } else if let matched = grantedProjects.first(where: { $0.id == selectedProjectId }) {
        existing.project?.id == matched.id
          ? nil : .some(matched)
      } else {
        nil
      }
    return BotWebhookInput(
      name: name.trimmingCharacters(in: .whitespacesAndNewlines),
      instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines),
      maxLevel: maxLevel,
      callbackUrl: .some(cb.isEmpty ? nil : cb),
      authMode: authMode,
      authHeader: nextAuthHeader,
      project: nextProject
    )
  }
}

/// Webhook 单次调用的应答状态。
public enum BotWebhookAnswerStatus: String, Codable, Hashable, Sendable {
  case accepted
  case invalidSignature = "invalid_signature"
  case rateLimited = "rate_limited"
  case rejected

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotWebhookAnswerStatus(rawValue: raw) ?? .rejected
  }
}

/// Webhook 被拒时的结构化原因码。
public enum BotWebhookCause: String, Codable, Hashable, Sendable {
  case noSecret = "no_secret"
  case off
  case paused
  case isPrivate = "private"
  case grantGone = "grant_gone"
  case startFailed = "start_failed"
  case queueFull = "queue_full"
  case other

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotWebhookCause(rawValue: raw) ?? .other
  }
}

/// Webhook 最近收到的一次调用日志。
public struct BotWebhookDelivery: Codable, Hashable, Sendable, Identifiable {
  public enum Outcome: String, Codable, Hashable, Sendable {
    case opened, joined, `repeat`
  }

  public enum CallbackState: String, Codable, Hashable, Sendable {
    case sent, failed
  }

  public var id: String
  public var webhookId: String
  public var at: Double
  public var status: BotWebhookAnswerStatus
  public var cause: BotWebhookCause?
  public var reason: String?
  public var outcome: Outcome?
  public var requestId: String?
  public var callback: CallbackState?

  public init(
    id: String, webhookId: String, at: Double, status: BotWebhookAnswerStatus,
    cause: BotWebhookCause? = nil, reason: String? = nil, outcome: Outcome? = nil,
    requestId: String? = nil, callback: CallbackState? = nil
  ) {
    self.id = id
    self.webhookId = webhookId
    self.at = at
    self.status = status
    self.cause = cause
    self.reason = reason
    self.outcome = outcome
    self.requestId = requestId
    self.callback = callback
  }
}

/// 创建或轮换 Webhook 密钥后返回的一次性密钥结果（仅展示这一次）。
public struct BotWebhookSecretResult: Codable, Hashable, Sendable, Identifiable {
  public var bot: BotView
  public var webhookId: String?
  public var url: String
  public var secret: String

  public var id: String { "\(url)#\(secret.prefix(8))" }

  public init(bot: BotView, webhookId: String? = nil, url: String, secret: String) {
    self.bot = bot
    self.webhookId = webhookId
    self.url = url
    self.secret = secret
  }
}

// MARK: - Bot 空间、外部记忆提议与导出

/// Bot 空间三分区列表（`bots.spaceList`）。
public struct BotSpaceList: Codable, Hashable, Sendable {
  public var botId: String
  public var displayPath: String
  public var totalBytes: Int64
  public var notes: [BotWorkspaceEntry]
  public var inbox: [BotWorkspaceEntry]
  public var temp: [BotWorkspaceEntry]

  public static func empty(botId: String) -> BotSpaceList {
    BotSpaceList(botId: botId, displayPath: "", totalBytes: 0, notes: [], inbox: [], temp: [])
  }

  public var totalFileCount: Int { notes.count + inbox.count + temp.count }

  public init(
    botId: String, displayPath: String = "", totalBytes: Int64 = 0,
    notes: [BotWorkspaceEntry] = [], inbox: [BotWorkspaceEntry] = [], temp: [BotWorkspaceEntry] = []
  ) {
    self.botId = botId
    self.displayPath = displayPath
    self.totalBytes = totalBytes
    self.notes = notes
    self.inbox = inbox
    self.temp = temp
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    displayPath = try c.decodeIfPresent(String.self, forKey: .displayPath) ?? ""
    totalBytes = try c.decodeIfPresent(Int64.self, forKey: .totalBytes) ?? 0
    notes = try c.decodeIfPresent([BotWorkspaceEntry].self, forKey: .notes) ?? []
    inbox = try c.decodeIfPresent([BotWorkspaceEntry].self, forKey: .inbox) ?? []
    temp = try c.decodeIfPresent([BotWorkspaceEntry].self, forKey: .temp) ?? []
  }
}

/// 外部渠道或群聊工作会话提出的 Bot 记忆写入提议（等待主人确认）。
public struct BotMemoryProposal: Codable, Hashable, Sendable, Identifiable {
  public var sessionId: String
  public var entryId: String
  public var title: String
  public var description: String
  public var body: String?
  public var bodyIncomplete: Bool?
  public var action: String?
  public var targetTitle: String?
  public var digest: String?
  public var createdAt: Double

  public var id: String { "\(sessionId):\(entryId)" }

  public var reviewBody: String? {
    let hasTarget = targetTitle?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    guard action == "remember" || (action == "update" && hasTarget),
      digest?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false,
      bodyIncomplete != true, let body, !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else {
      return nil
    }
    return body
  }

  public init(sessionId: String, entryId: String, title: String, description: String = "", createdAt: Double = 0) {
    self.sessionId = sessionId
    self.entryId = entryId
    self.title = title
    self.description = description
    self.createdAt = createdAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    sessionId = try c.decode(String.self, forKey: .sessionId)
    entryId = try c.decode(String.self, forKey: .entryId)
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    body = try c.decodeIfPresent(String.self, forKey: .body)
    bodyIncomplete = try c.decodeIfPresent(Bool.self, forKey: .bodyIncomplete)
    action = try c.decodeIfPresent(String.self, forKey: .action)
    targetTitle = try c.decodeIfPresent(String.self, forKey: .targetTitle)
    digest = try c.decodeIfPresent(String.self, forKey: .digest)
    createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
  }
}

/// `bots.export` 导出的 Bot 压缩包结果（包含定义、ROLE.md、对话、记忆与空间）。
public struct BotExportResult: Hashable, Sendable {
  public var fileName: String
  public var data: Data

  public init(fileName: String, data: Data) {
    self.fileName = fileName
    self.data = data
  }
}

/// `bots.copyAsMySession` 返回的新用户会话摘要及目标宿主机 ID。
public struct BotCopiedSessionResult: Codable, Hashable, Sendable {
  public var session: SessionSummary
  public var hostId: String?

  public init(session: SessionSummary, hostId: String?) {
    self.session = session
    self.hostId = hostId
  }
}

// MARK: - 内置 3 个 Bot 示例模板

/// 新建 Bot 页面“从示例开始”的内置模板规格。
public struct BotExampleSpec: Hashable, Sendable, Identifiable {
  public var id: String
  public var defaultHandle: String
  public var avatar: BotAvatar
  public var defaultChatLevel: BotGrantLevel
  public var limits: BotLimits

  public static let all: [BotExampleSpec] = [
    BotExampleSpec(
      id: "dev-manager",
      defaultHandle: "dev",
      avatar: .preset(preset: .fox, palette: .fox),
      defaultChatLevel: .commands,
      limits: .standard
    ),
    BotExampleSpec(
      id: "pr-reviewer",
      defaultHandle: "reviewer",
      avatar: .preset(preset: .owl, palette: .indigo),
      defaultChatLevel: .read,
      limits: .standard
    ),
    BotExampleSpec(
      id: "ci-oncall",
      defaultHandle: "oncall",
      avatar: .preset(preset: .penguin, palette: .amber),
      defaultChatLevel: .commands,
      limits: .standard
    ),
  ]
}

// MARK: - Bot v2 新增对话内条目（ThreadEntry）

/// Bot 工单交活里关联的子派发摘要。
public struct BotHandoffDispatchRef: Codable, Hashable, Sendable {
  public var requestId: String
  public var title: String
  public var status: BotRequestStatus
  public var sessionId: String?
  public var targetHostId: String?
  public var targetHostName: String?
  public var projectPath: String
  public var projectName: String

  public init(
    requestId: String, title: String, status: BotRequestStatus,
    sessionId: String? = nil, targetHostId: String? = nil, targetHostName: String? = nil,
    projectPath: String = "", projectName: String = ""
  ) {
    self.requestId = requestId
    self.title = title
    self.status = status
    self.sessionId = sessionId
    self.targetHostId = targetHostId
    self.targetHostName = targetHostName
    self.projectPath = projectPath
    self.projectName = projectName
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    requestId = try c.decode(String.self, forKey: .requestId)
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    status = try c.decodeIfPresent(BotRequestStatus.self, forKey: .status) ?? .queued
    sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
    targetHostId = try c.decodeIfPresent(String.self, forKey: .targetHostId)
    targetHostName = try c.decodeIfPresent(String.self, forKey: .targetHostName)
    projectPath = try c.decodeIfPresent(String.self, forKey: .projectPath) ?? ""
    projectName = try c.decodeIfPresent(String.self, forKey: .projectName) ?? ""
  }
}

/// 就地放行项目/文件夹/整台电脑的决策枚举。
public enum BotTargetAccessDecision: String, Codable, Hashable, Sendable {
  case decline
  case allowOnce = "allow_once"
  case allowPermanent = "allow_permanent"
}

/// Permanent access checked after an incomplete registration, independent of the saved level.
public struct BotRegistrationStatus: Hashable, Sendable {
  public var availableLevel: BotGrantLevel?
  public var archived: Bool

  public init(availableLevel: BotGrantLevel? = nil, archived: Bool = false) {
    self.availableLevel = availableLevel
    self.archived = archived
  }
}

/// Unconfirmed project-registration state attached to an allowed `bot_target_access` outcome.
public struct BotIncompleteRegistration: Hashable, Sendable {
  public var status: BotRegistrationStatus?

  public init(status: BotRegistrationStatus? = nil) {
    self.status = status
  }
}

/// Settled outcome recorded on a `bot_target_access` thread entry.
public enum BotTargetAccessOutcome: Hashable, Sendable {
  case allowed(
    permanent: Bool, projectMode: BotHostProjectMode, projectPaths: [String], level: BotGrantLevel?,
    promotedProject: Bool = false, incompleteRegistration: BotIncompleteRegistration? = nil)
  case declined
  case expired
  case ended

  init?(json: JSONValue) {
    guard let decision = json["decision"]?.stringValue else { return nil }
    switch decision {
    case "allow_once", "allow_permanent":
      let mode = (json["projectMode"]?.stringValue).flatMap(BotHostProjectMode.init(rawValue:)) ?? .selectedProjects
      let paths: [String] = (try? (json["projectPaths"] ?? .array([])).decode()) ?? []
      let level = (json["level"]?.stringValue).flatMap(BotGrantLevel.init(rawValue:))
      let promotedProject = json["promotedProject"]?.boolValue == true
      let incompleteRegistration: BotIncompleteRegistration? =
        json["registrationIncomplete"]?.boolValue == true
        ? BotIncompleteRegistration(status: Self.parseRegistrationStatus(json["registrationStatus"]))
        : nil
      self = .allowed(
        permanent: decision == "allow_permanent", projectMode: mode, projectPaths: paths, level: level,
        promotedProject: promotedProject, incompleteRegistration: incompleteRegistration)
    case "decline": self = .declined
    case "expired": self = .expired
    case "ended": self = .ended
    default: return nil
    }
  }

  private static func parseRegistrationStatus(_ value: JSONValue?) -> BotRegistrationStatus? {
    guard let obj = value?.objectValue, let levelVal = obj["availableLevel"] else { return nil }
    let availableLevel: BotGrantLevel?
    switch levelVal {
    case .null:
      availableLevel = nil
    case .string(let raw):
      guard let parsed = BotGrantLevel(rawValue: raw) else { return nil }
      availableLevel = parsed
    default:
      return nil
    }
    let archived: Bool
    if let archivedVal = obj["archived"] {
      guard case .bool(let flag) = archivedVal else { return nil }
      archived = flag
    } else {
      archived = false
    }
    return BotRegistrationStatus(availableLevel: availableLevel, archived: archived)
  }
}

public struct BotTargetGrantPreview: Equatable, Sendable {
  let entry: BotTargetAccessEntry
  let selected: BotGrantLevel
  public let level: BotGrantLevel
  public let computer: Bool
  public var pathGrant: Bool { !computer && entry.existingFolderGrantLevel == level }

  func confirms(_ card: BotTargetAccessEntry, level choice: BotGrantLevel, register: Bool) -> Bool {
    card == entry && choice == selected && level.rank > selected.rank &&
      register == (card.registerProjectOnly || card.requestedFolder == true)
  }
}

/// Just-in-time target authorization card (`kind: "bot_target_access"`).
public struct BotTargetAccessEntry: Decodable, Hashable, Sendable {
  public struct ProjectItem: Codable, Hashable, Sendable, Identifiable {
    public var path: String
    public var name: String
    public var id: String { path }

    public init(path: String, name: String) {
      self.path = path
      self.name = name
    }
  }

  /// Another Bot this job would be handed off to, with all of what it would be given.
  public struct Handoff: Codable, Hashable, Sendable {
    public var botId: String
    public var name: String
    public var handle: String
    public var text: String

    public init(botId: String, name: String, handle: String, text: String) {
      self.botId = botId
      self.name = name
      self.handle = handle
      self.text = text
    }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
      name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
      handle = try c.decodeIfPresent(String.self, forKey: .handle) ?? ""
      text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
    }
  }

  public var id: String
  public var botId: String
  public var botName: String
  public var botHandle: String
  public var hostId: String?
  public var hostName: String
  public var platform: String
  public var online: Bool
  public var alreadyAuthorizedHost: Bool
  public var requestedProjectPath: String?
  public var requestedProjectName: String?
  public var requestedFolder: Bool?
  public var grantRevision: Int?
  /// True when the host checked both path and computer grants for this receipt.
  public var grantsChecked: Bool = false
  /// True when this card asks only to register an unregistered local folder as a sidebar project.
  public var registerProjectOnly: Bool
  /// Sidebar removal can only be confirmed on a computer.
  public var unregisterProjectOnly: Bool = false
  /// Existing exact same-path permanent folder grant level recorded on the card.
  public var existingFolderGrantLevel: BotGrantLevel?
  /// Existing local whole-computer grant level recorded on the card.
  public var existingComputerGrantLevel: BotGrantLevel?
  public var availableProjects: [ProjectItem]
  public var existingProjects: [String]
  public var reason: String
  public var level: BotGrantLevel?
  public var handoff: Handoff?
  public var expiresAt: Double
  public var outcome: BotTargetAccessOutcome?
  public var device: FromDevice?
  public var after: String?

  public var requestedLevel: BotGrantLevel { level ?? .read }
  public var isHandoff: Bool { handoff != nil }

  public func projectGrantPreview(at choice: BotGrantLevel) -> BotTargetGrantPreview? {
    guard !unregisterProjectOnly, handoff == nil, outcome == nil, requestedProjectPath?.isEmpty == false else {
      return nil
    }
    if requestedFolder == true || registerProjectOnly {
      guard grantsChecked, hostId == nil else { return nil }
    } else if existingFolderGrantLevel == nil && existingComputerGrantLevel == nil {
      return nil
    }
    let selected = BotGrantLevel.minLevel(choice, requestedLevel)
    let path = BotGrantLevel.maxLevel(selected, existingFolderGrantLevel ?? selected)
    let computer = existingComputerGrantLevel.map { $0.rank >= path.rank } ?? false
    return BotTargetGrantPreview(
      entry: self, selected: selected, level: BotGrantLevel.maxLevel(path, existingComputerGrantLevel ?? path),
      computer: computer)
  }

  /// True when this card represents an unregistered local folder eligible for "Add as project & allow".
  public var canPromoteLocalFolderToProject: Bool {
    requestedFolder == true && hostId == nil && !registerProjectOnly && !unregisterProjectOnly && handoff == nil
  }

  private enum CodingKeys: String, CodingKey {
    case id, botId, botName, botHandle, hostId, hostName, platform, online
    case alreadyAuthorizedHost, requestedProjectPath, requestedProjectName, requestedFolder, grantsChecked, grantRevision,
      registerProjectOnly, unregisterProjectOnly, existingFolderGrantLevel, existingComputerGrantLevel
    case availableProjects, existingProjects, reason, level, handoff, expiresAt, outcome, device, after
  }

  public init(
    id: String, botId: String, botName: String, botHandle: String, hostId: String? = nil,
    hostName: String = "", platform: String = "darwin", online: Bool = true,
    alreadyAuthorizedHost: Bool = false, requestedProjectPath: String? = nil,
    requestedProjectName: String? = nil, requestedFolder: Bool? = nil,
    registerProjectOnly: Bool = false, availableProjects: [ProjectItem] = [],
    existingProjects: [String] = [], reason: String = "", level: BotGrantLevel? = nil,
    handoff: Handoff? = nil, expiresAt: Double = 0, outcome: BotTargetAccessOutcome? = nil,
    device: FromDevice? = nil, after: String? = nil, grantsChecked: Bool = false,
    existingFolderGrantLevel: BotGrantLevel? = nil, existingComputerGrantLevel: BotGrantLevel? = nil
  ) {
    self.id = id
    self.botId = botId
    self.botName = botName
    self.botHandle = botHandle
    self.hostId = hostId
    self.hostName = hostName
    self.platform = platform
    self.online = online
    self.alreadyAuthorizedHost = alreadyAuthorizedHost
    self.requestedProjectPath = requestedProjectPath
    self.requestedProjectName = requestedProjectName
    self.requestedFolder = requestedFolder
    self.registerProjectOnly = registerProjectOnly
    self.availableProjects = availableProjects
    self.existingProjects = existingProjects
    self.reason = reason
    self.level = level
    self.handoff = handoff
    self.expiresAt = expiresAt
    self.outcome = outcome
    self.device = device
    self.after = after
    self.grantsChecked = grantsChecked
    self.existingFolderGrantLevel = existingFolderGrantLevel
    self.existingComputerGrantLevel = existingComputerGrantLevel
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    botName = try c.decodeIfPresent(String.self, forKey: .botName) ?? ""
    botHandle = try c.decodeIfPresent(String.self, forKey: .botHandle) ?? ""
    hostId = try c.decodeIfPresent(String.self, forKey: .hostId)
    hostName = try c.decodeIfPresent(String.self, forKey: .hostName) ?? ""
    platform = try c.decodeIfPresent(String.self, forKey: .platform) ?? "darwin"
    online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? true
    alreadyAuthorizedHost = try c.decodeIfPresent(Bool.self, forKey: .alreadyAuthorizedHost) ?? false
    requestedProjectPath = try c.decodeIfPresent(String.self, forKey: .requestedProjectPath)
    requestedProjectName = try c.decodeIfPresent(String.self, forKey: .requestedProjectName)
    requestedFolder = try c.decodeIfPresent(Bool.self, forKey: .requestedFolder)
    grantRevision = (try? c.decode(Int.self, forKey: .grantRevision)).flatMap {
      (1...9_007_199_254_740_991).contains($0) ? $0 : nil
    }
    grantsChecked = (try? c.decode(Bool.self, forKey: .grantsChecked)) == true
    registerProjectOnly = try c.decodeIfPresent(Bool.self, forKey: .registerProjectOnly) ?? false
    unregisterProjectOnly = try c.decodeIfPresent(Bool.self, forKey: .unregisterProjectOnly) ?? false
    existingFolderGrantLevel = (try? c.decode(String.self, forKey: .existingFolderGrantLevel))
      .flatMap(BotGrantLevel.init(rawValue:))
    existingComputerGrantLevel = (try? c.decode(String.self, forKey: .existingComputerGrantLevel))
      .flatMap(BotGrantLevel.init(rawValue:))
    availableProjects = try c.decodeIfPresent([ProjectItem].self, forKey: .availableProjects) ?? []
    existingProjects = try c.decodeIfPresent([String].self, forKey: .existingProjects) ?? []
    reason = try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
    level = try c.decodeIfPresent(BotGrantLevel.self, forKey: .level)
    handoff = try c.decodeIfPresent(Handoff.self, forKey: .handoff)
    expiresAt = try c.decodeIfPresent(Double.self, forKey: .expiresAt) ?? 0
    if let raw = try c.decodeIfPresent(JSONValue.self, forKey: .outcome), raw != .null {
      outcome = BotTargetAccessOutcome(json: raw)
    }
    device = try c.decodeIfPresent(FromDevice.self, forKey: .device)
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// 就地放行 SSH 服务器的决策枚举。
public enum BotSshAccessDecision: String, Codable, Hashable, Sendable {
  case decline
  case allowOnce = "allow_once"
  case allowPermanent = "allow_permanent"
}

/// 就地放行 SSH 服务器卡片的已决结果。
public enum BotSshAccessOutcome: Hashable, Sendable {
  case allowed(permanent: Bool, level: BotSshGrantLevel)
  case declined
  case expired
  case ended

  init?(json: JSONValue) {
    guard let decision = json["decision"]?.stringValue else { return nil }
    switch decision {
    case "allow_once", "allow_permanent":
      let level = (json["level"]?.stringValue).flatMap(BotSshGrantLevel.init(rawValue:)) ?? .read
      self = .allowed(permanent: decision == "allow_permanent", level: level)
    case "decline": self = .declined
    case "expired": self = .expired
    case "ended": self = .ended
    default: return nil
    }
  }
}

/// 会话内的就地放行 SSH 卡片（`kind: "bot_ssh_access"`）。
public struct BotSshAccessEntry: Decodable, Hashable, Sendable {
  public enum CurrentAccess: String, Codable, Hashable, Sendable {
    case none
    case read

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = CurrentAccess(rawValue: raw) ?? .none
    }
  }

  public var id: String
  public var botId: String
  public var botName: String
  public var serverId: String
  public var alias: String
  public var name: String?
  public var endpoint: String
  public var production: Bool
  public var current: CurrentAccess
  public var level: BotSshGrantLevel
  public var reason: String
  public var expiresAt: Double
  public var outcome: BotSshAccessOutcome?
  public var device: FromDevice?
  public var after: String?

  private enum CodingKeys: String, CodingKey {
    case id, botId, botName, serverId, alias, name, endpoint, production, current, level, reason, expiresAt
    case outcome, device, after
  }

  public init(
    id: String, botId: String, botName: String, serverId: String, alias: String, name: String? = nil, endpoint: String,
    production: Bool = false, current: CurrentAccess = .none, level: BotSshGrantLevel = .read,
    reason: String = "", expiresAt: Double = 0, outcome: BotSshAccessOutcome? = nil,
    device: FromDevice? = nil, after: String? = nil
  ) {
    self.id = id
    self.botId = botId
    self.botName = botName
    self.serverId = serverId
    self.alias = alias
    self.name = name
    self.endpoint = endpoint
    self.production = production
    self.current = current
    self.level = level
    self.reason = reason
    self.expiresAt = expiresAt
    self.outcome = outcome
    self.device = device
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    botName = try c.decodeIfPresent(String.self, forKey: .botName) ?? ""
    serverId = try c.decodeIfPresent(String.self, forKey: .serverId) ?? ""
    alias = try c.decodeIfPresent(String.self, forKey: .alias) ?? ""
    name = try c.decodeIfPresent(String.self, forKey: .name)
    endpoint = try c.decodeIfPresent(String.self, forKey: .endpoint) ?? ""
    production = try c.decodeIfPresent(Bool.self, forKey: .production) ?? false
    current = try c.decodeIfPresent(CurrentAccess.self, forKey: .current) ?? .none
    level = try c.decodeIfPresent(BotSshGrantLevel.self, forKey: .level) ?? .read
    reason = try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
    expiresAt = try c.decodeIfPresent(Double.self, forKey: .expiresAt) ?? 0
    if let raw = try c.decodeIfPresent(JSONValue.self, forKey: .outcome), raw != .null {
      outcome = BotSshAccessOutcome(json: raw)
    }
    device = try c.decodeIfPresent(FromDevice.self, forKey: .device)
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }

  public var serverLabel: String {
    BotTargetAccessCopy.sshServerLabel(name: name, alias: alias, endpoint: endpoint)
  }
}

/// 工作会话向 Bot 对话上报的待审批权限卡片（`kind: "bot_work_request"`）。
public struct BotWorkRequestEntry: Codable, Hashable, Sendable {
  /// The Bot whose job asks, by its name as it asked.
  public struct AskingBot: Codable, Hashable, Sendable {
    public var botId: String
    public var botName: String

    public init(botId: String, botName: String) {
      self.botId = botId
      self.botName = botName
    }
  }

  public var id: String
  public var workSessionId: String
  public var workSessionTitle: String
  public var workAgentId: String
  public var workHostId: String?
  public var workHostName: String?
  public var toolTitle: String
  /// For a title that Kettu wrote, for `shownToolTitle` to say.
  public var toolTitleTemplate: HostMessage?
  public var toolKind: ToolEntry.Kind
  public var locations: [ToolEntry.Location]
  public var rawInput: String?
  public var commandInput: String?
  /// The lists of the access it asks for; empty where it asks for none or its computer sent no list.
  public var content: [ToolContent]
  public var permission: PendingPermission?
  public var permissionResult: PermissionResult?
  public var reason: String?
  /// Set in the assistant's chat, where the jobs it handed out ask; nil for the chat's own Bot.
  public var askedBy: AskingBot?
  public var after: String?

  public var waits: Bool { permission != nil && permissionResult == nil }

  /// Only a missing host ID denotes work on the conversation's computer.
  public func workSessionHost<Host>(local: Host, paired: (String) -> Host?) -> Host? {
    guard !workSessionId.isEmpty else { return nil }
    guard let workHostId else { return local }
    return paired(workHostId)
  }

  /// True when this escalated Bot work request is an `.edit` carrying neither `.diff` content nor
  /// any `rawInput` beyond the target file path, so the phone cannot tell what will change.
  public var lacksEditChanges: Bool {
    guard toolKind == .edit else { return false }
    let hasDiff = content.contains { if case .diff = $0 { true } else { false } }
    if hasDiff { return false }
    return !AskedSubject.hasFileChangeDetails(
      rawInput: rawInput, paths: locations.map(\.path), folder: nil)
  }

  /// 将工作会话上报请求映射为标准 `ToolEntry`，以便直接复用原生权限、提问、计划与 MCP 表单组件。
  public var syntheticToolEntry: ToolEntry {
    let askedElicitation: AskedElicitation? =
      switch permission?.elicitation {
      case .form(let server, _, _): AskedElicitation(server: server, kind: "form", url: nil)
      case .url(let server, _, let url): AskedElicitation(server: server, kind: "url", url: url)
      default: nil
      }
    // Why the request came to this chat is not the work session's agent speaking.
    var asked = permission
    let reasons = [permission?.reason, reason]
      .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    var uniqueReasons: [String] = []
    for item in reasons where !uniqueReasons.contains(item) { uniqueReasons.append(item) }
    asked?.reason = uniqueReasons.isEmpty ? nil : uniqueReasons.joined(separator: "\n")
    return ToolEntry(
      id: id,
      title: toolTitle,
      toolKind: toolKind,
      status: permission != nil ? .pending : .completed,
      content: content,
      locations: locations,
      permission: asked,
      permissionResult: permissionResult,
      rawInput: rawInput,
      commandInput: commandInput,
      rawInputDigest: nil,
      description: nil,
      label: nil,
      question: nil,
      planVersion: permission?.plan != nil ? 1 : nil,
      structured: nil,
      elicitation: askedElicitation,
      titleTemplate: toolTitleTemplate
    )
  }

  public init(
    id: String, workSessionId: String, workSessionTitle: String = "", workAgentId: String = "claude-code",
    workHostId: String? = nil, workHostName: String? = nil, toolTitle: String = "",
    toolKind: ToolEntry.Kind = .other, locations: [ToolEntry.Location] = [], rawInput: String? = nil,
    content: [ToolContent] = [], permission: PendingPermission? = nil, permissionResult: PermissionResult? = nil,
    reason: String? = nil, askedBy: AskingBot? = nil, after: String? = nil
  ) {
    self.id = id
    self.workSessionId = workSessionId
    self.workSessionTitle = workSessionTitle
    self.workAgentId = workAgentId
    self.workHostId = workHostId
    self.workHostName = workHostName
    self.toolTitle = toolTitle
    self.toolKind = toolKind
    self.locations = locations
    self.rawInput = rawInput
    self.content = content
    self.permission = permission
    self.permissionResult = permissionResult
    self.reason = reason
    self.askedBy = askedBy
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    workSessionId = try c.decodeIfPresent(String.self, forKey: .workSessionId) ?? ""
    workSessionTitle = try c.decodeIfPresent(String.self, forKey: .workSessionTitle) ?? ""
    workAgentId = try c.decodeIfPresent(String.self, forKey: .workAgentId) ?? "claude-code"
    workHostId = try c.decodeIfPresent(String.self, forKey: .workHostId)
    workHostName = try c.decodeIfPresent(String.self, forKey: .workHostName)
    toolTitle = try c.decodeIfPresent(String.self, forKey: .toolTitle) ?? ""
    toolTitleTemplate = try c.decodeIfPresent(HostMessage.self, forKey: .toolTitleTemplate)
    toolKind = try c.decodeIfPresent(ToolEntry.Kind.self, forKey: .toolKind) ?? .other
    locations = try c.decodeIfPresent([ToolEntry.Location].self, forKey: .locations) ?? []
    rawInput = try c.decodeIfPresent(String.self, forKey: .rawInput)
    commandInput = try c.decodeIfPresent(String.self, forKey: .commandInput)
    content = try c.decodeIfPresent([ToolContent].self, forKey: .content) ?? []
    permission = try c.decodeIfPresent(PendingPermission.self, forKey: .permission)
    permissionResult = try c.decodeIfPresent(PermissionResult.self, forKey: .permissionResult)
    reason = try c.decodeIfPresent(String.self, forKey: .reason)
    askedBy = try? c.decodeIfPresent(AskingBot.self, forKey: .askedBy)
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// 群聊回帖审核卡片或已发/已留事件行（`kind: "bot_channel_reply"`）。
public struct BotChannelReplyEntry: Codable, Hashable, Sendable {
  public struct Ask: Codable, Hashable, Sendable {
    public var senderLabel: String?
    public var text: String

    public init(senderLabel: String? = nil, text: String) {
      self.senderLabel = senderLabel
      self.text = text
    }
  }

  public enum State: String, Codable, Hashable, Sendable {
    case waiting
    case sent
    case kept
    case failed

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = State(rawValue: raw) ?? .waiting
    }
  }

  public enum SentBy: String, Codable, Hashable, Sendable {
    case auto
    case owner
  }

  /// A file attached to a Bot's channel reply, and why it cannot go when blocked.
  public struct ReplyFile: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Hashable, Sendable {
      case image
      case file

      public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Kind(rawValue: raw) ?? .file
      }
    }

    public enum Problem: String, Codable, Hashable, Sendable {
      case unsupported
      case missing
      case changed
      case unknown

      public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Problem(rawValue: raw) ?? .unknown
      }
    }

    public var name: String
    public var size: Int
    public var kind: Kind
    public var problem: Problem?

    public init(name: String, size: Int, kind: Kind = .file, problem: Problem? = nil) {
      self.name = name
      self.size = size
      self.kind = kind
      self.problem = problem
    }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
      size = try c.decodeIfPresent(Int.self, forKey: .size) ?? 0
      kind = try c.decodeIfPresent(Kind.self, forKey: .kind) ?? .file
      problem = try c.decodeIfPresent(Problem.self, forKey: .problem)
    }
  }

  public var id: String
  public var botId: String
  public var replyId: String
  public var channelKey: String
  public var channelTitle: String
  public var chatTitle: String?
  public var sendAs: String?
  public var ask: Ask?
  public var body: String
  public var files: [ReplyFile]?
  public var state: State
  public var report: Bool?
  public var by: SentBy?
  public var tookMs: Double?
  public var at: Double?
  public var edited: Bool?
  public var error: String?
  public var after: String?

  public var replyFiles: [ReplyFile] { files ?? [] }

  /// Files that actually went (or can go) with the reply.
  public var sentFileCount: Int { replyFiles.filter { $0.problem == nil }.count }

  public init(
    id: String, botId: String, replyId: String, channelKey: String, channelTitle: String = "",
    chatTitle: String? = nil, sendAs: String? = nil, ask: Ask? = nil, body: String = "",
    files: [ReplyFile]? = nil, state: State = .waiting, report: Bool? = nil, by: SentBy? = nil,
    tookMs: Double? = nil, at: Double? = nil, edited: Bool? = nil, error: String? = nil,
    after: String? = nil
  ) {
    self.id = id
    self.botId = botId
    self.replyId = replyId
    self.channelKey = channelKey
    self.channelTitle = channelTitle
    self.chatTitle = chatTitle
    self.sendAs = sendAs
    self.ask = ask
    self.body = body
    self.files = files
    self.state = state
    self.report = report
    self.by = by
    self.tookMs = tookMs
    self.at = at
    self.edited = edited
    self.error = error
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    replyId = try c.decodeIfPresent(String.self, forKey: .replyId) ?? ""
    channelKey = try c.decodeIfPresent(String.self, forKey: .channelKey) ?? ""
    channelTitle = try c.decodeIfPresent(String.self, forKey: .channelTitle) ?? ""
    chatTitle = try c.decodeIfPresent(String.self, forKey: .chatTitle)
    sendAs = try c.decodeIfPresent(String.self, forKey: .sendAs)
    ask = try c.decodeIfPresent(Ask.self, forKey: .ask)
    body = try c.decodeIfPresent(String.self, forKey: .body) ?? ""
    files = try c.decodeIfPresent([ReplyFile].self, forKey: .files)
    state = try c.decodeIfPresent(State.self, forKey: .state) ?? .waiting
    report = try c.decodeIfPresent(Bool.self, forKey: .report)
    by = try c.decodeIfPresent(SentBy.self, forKey: .by)
    tookMs = try c.decodeIfPresent(Double.self, forKey: .tookMs)
    at = try c.decodeIfPresent(Double.self, forKey: .at)
    edited = try c.decodeIfPresent(Bool.self, forKey: .edited)
    error = try c.decodeIfPresent(String.self, forKey: .error)
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// 派发回执条目中的单个任务快照。
public struct BotReceiptJob: Codable, Hashable, Sendable, Identifiable {
  public var requestId: String
  public var title: String
  public var agentId: String
  public var targetHostId: String?
  public var targetHostName: String
  public var projectPath: String
  public var projectName: String
  public var workspace: Bool?
  public var branch: String?
  public var level: BotGrantLevel?
  public var sessionId: String?
  public var status: BotRequestStatus
  public var waitsFor: String?
  public var handoffId: String?
  public var toBotId: String?
  public var toBotName: String?
  public var routingReason: String?
  public var reassignedTo: BotReassignRef?
  public var reassignedFrom: BotReassignRef?
  public var deliverables: [BotDeliverable]?
  public var error: String?
  public var waitingExpiresAt: Double?

  public var id: String { requestId.isEmpty ? (handoffId ?? title) : requestId }

  public init(
    requestId: String, title: String, agentId: String = "claude-code",
    targetHostId: String? = nil, targetHostName: String = "",
    projectPath: String = "", projectName: String = "", workspace: Bool? = nil,
    branch: String? = nil, level: BotGrantLevel? = nil, sessionId: String? = nil,
    status: BotRequestStatus = .running, waitsFor: String? = nil,
    handoffId: String? = nil, toBotId: String? = nil, toBotName: String? = nil,
    routingReason: String? = nil, reassignedTo: BotReassignRef? = nil,
    reassignedFrom: BotReassignRef? = nil, deliverables: [BotDeliverable]? = nil,
    error: String? = nil, waitingExpiresAt: Double? = nil
  ) {
    self.requestId = requestId
    self.title = title
    self.agentId = agentId
    self.targetHostId = targetHostId
    self.targetHostName = targetHostName
    self.projectPath = projectPath
    self.projectName = projectName
    self.workspace = workspace
    self.branch = branch
    self.level = level
    self.sessionId = sessionId
    self.status = status
    self.waitsFor = waitsFor
    self.handoffId = handoffId
    self.toBotId = toBotId
    self.toBotName = toBotName
    self.routingReason = routingReason
    self.reassignedTo = reassignedTo
    self.reassignedFrom = reassignedFrom
    self.deliverables = deliverables
    self.error = error
    self.waitingExpiresAt = waitingExpiresAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    requestId = try c.decodeIfPresent(String.self, forKey: .requestId) ?? ""
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    agentId = try c.decodeIfPresent(String.self, forKey: .agentId) ?? "claude-code"
    targetHostId = try c.decodeIfPresent(String.self, forKey: .targetHostId)
    targetHostName = try c.decodeIfPresent(String.self, forKey: .targetHostName) ?? ""
    projectPath = try c.decodeIfPresent(String.self, forKey: .projectPath) ?? ""
    projectName = try c.decodeIfPresent(String.self, forKey: .projectName) ?? ""
    workspace = try c.decodeIfPresent(Bool.self, forKey: .workspace)
    branch = try c.decodeIfPresent(String.self, forKey: .branch)
    level = try c.decodeIfPresent(BotGrantLevel.self, forKey: .level)
    sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
    status = try c.decodeIfPresent(BotRequestStatus.self, forKey: .status) ?? .queued
    waitsFor = try c.decodeIfPresent(String.self, forKey: .waitsFor)
    handoffId = try c.decodeIfPresent(String.self, forKey: .handoffId)
    toBotId = try c.decodeIfPresent(String.self, forKey: .toBotId)
    toBotName = try c.decodeIfPresent(String.self, forKey: .toBotName)
    routingReason = try c.decodeIfPresent(String.self, forKey: .routingReason)
    reassignedTo = try? c.decodeIfPresent(BotReassignRef.self, forKey: .reassignedTo)
    reassignedFrom = try? c.decodeIfPresent(BotReassignRef.self, forKey: .reassignedFrom)
    deliverables = BotDeliverable.decodeLenientArray(from: c, forKey: .deliverables)
    error = try c.decodeIfPresent(String.self, forKey: .error)
    waitingExpiresAt = try c.decodeIfPresent(Double.self, forKey: .waitingExpiresAt)
  }
}

/// 轻回执卡片：Bot 派出一项或多项后台任务时显示在对话流中（`kind: "bot_receipt"`）。
public struct BotReceiptEntry: Codable, Hashable, Sendable {
  public var id: String
  public var botId: String
  public var jobs: [BotReceiptJob]
  public var after: String?

  public init(id: String, botId: String, jobs: [BotReceiptJob], after: String? = nil) {
    self.id = id
    self.botId = botId
    self.jobs = jobs
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    jobs = try c.decodeIfPresent([BotReceiptJob].self, forKey: .jobs) ?? []
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// 主对话仅主人可见的外部触发通知条目（`kind: "bot_notice"`）。
public struct BotNoticeEntry: Codable, Hashable, Sendable {
  public var id: String
  public var botId: String
  public var requestId: String
  public var sourceKind: BotRequestSourceKind
  public var sourceLabel: String
  public var channelKey: String?
  public var senderLabel: String?
  public var asked: String
  public var externalUrl: String?
  public var job: BotReceiptJob
  public var after: String?

  public init(
    id: String, botId: String, requestId: String, sourceKind: BotRequestSourceKind,
    sourceLabel: String, channelKey: String? = nil, senderLabel: String? = nil,
    asked: String = "", externalUrl: String? = nil, job: BotReceiptJob, after: String? = nil
  ) {
    self.id = id
    self.botId = botId
    self.requestId = requestId
    self.sourceKind = sourceKind
    self.sourceLabel = sourceLabel
    self.channelKey = channelKey
    self.senderLabel = senderLabel
    self.asked = asked
    self.externalUrl = externalUrl
    self.job = job
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    requestId = try c.decodeIfPresent(String.self, forKey: .requestId) ?? ""
    sourceKind = try c.decodeIfPresent(BotRequestSourceKind.self, forKey: .sourceKind) ?? .channel
    sourceLabel = try c.decodeIfPresent(String.self, forKey: .sourceLabel) ?? ""
    channelKey = try c.decodeIfPresent(String.self, forKey: .channelKey)
    senderLabel = try c.decodeIfPresent(String.self, forKey: .senderLabel)
    asked = try c.decodeIfPresent(String.self, forKey: .asked) ?? ""
    externalUrl = try c.decodeIfPresent(String.self, forKey: .externalUrl)
    job = try c.decode(BotReceiptJob.self, forKey: .job)
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// 暂停/恢复状态事件行（`kind: "bot_event"`）。
public struct BotEventEntry: Codable, Hashable, Sendable {
  public enum EventKind: String, Codable, Hashable, Sendable {
    case paused
    case resumed

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = EventKind(rawValue: raw) ?? .paused
    }
  }

  public var id: String
  public var botId: String
  public var botName: String
  public var event: EventKind
  public var at: Double
  public var after: String?

  public init(id: String, botId: String, botName: String, event: EventKind, at: Double = 0, after: String? = nil) {
    self.id = id
    self.botId = botId
    self.botName = botName
    self.event = event
    self.at = at
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    botName = try c.decodeIfPresent(String.self, forKey: .botName) ?? ""
    event = try c.decodeIfPresent(EventKind.self, forKey: .event) ?? .paused
    at = try c.decodeIfPresent(Double.self, forKey: .at) ?? 0
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// Delivery card thread entry (`kind: "bot_delivery"`), supporting code deliveries and deliverables.
public struct BotDeliveryEntry: Codable, Hashable, Sendable {
  public var id: String
  public var botId: String
  public var requestId: String
  public var title: String
  public var projectName: String
  public var projectPath: String
  public var targetHostId: String?
  public var branch: String?
  public var sessionId: String?
  public var delivery: BotDelivery
  public var deliverables: [BotDeliverable]?
  public var fromBotId: String?
  public var fromBotName: String?
  public var tookMs: Double?
  public var replySuggestion: BotReplySuggestion?
  public var error: String?
  public var after: String?

  public init(
    id: String, botId: String, requestId: String, title: String, projectName: String,
    projectPath: String = "", targetHostId: String? = nil, branch: String? = nil,
    sessionId: String? = nil, delivery: BotDelivery, deliverables: [BotDeliverable]? = nil,
    fromBotId: String? = nil, fromBotName: String? = nil, tookMs: Double? = nil,
    replySuggestion: BotReplySuggestion? = nil, error: String? = nil, after: String? = nil
  ) {
    self.id = id
    self.botId = botId
    self.requestId = requestId
    self.title = title
    self.projectName = projectName
    self.projectPath = projectPath
    self.targetHostId = targetHostId
    self.branch = branch
    self.sessionId = sessionId
    self.delivery = delivery
    self.deliverables = deliverables
    self.fromBotId = fromBotId
    self.fromBotName = fromBotName
    self.tookMs = tookMs
    self.replySuggestion = replySuggestion
    self.error = error
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    requestId = try c.decodeIfPresent(String.self, forKey: .requestId) ?? ""
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    projectName = try c.decodeIfPresent(String.self, forKey: .projectName) ?? ""
    projectPath = try c.decodeIfPresent(String.self, forKey: .projectPath) ?? ""
    targetHostId = try c.decodeIfPresent(String.self, forKey: .targetHostId)
    branch = try c.decodeIfPresent(String.self, forKey: .branch)
    sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
    deliverables = BotDeliverable.decodeLenientArray(from: c, forKey: .deliverables)
    if let parsedDelivery = try c.decodeIfPresent(BotDelivery.self, forKey: .delivery) {
      delivery = parsedDelivery
    } else if deliverables != nil {
      delivery = BotDelivery(summary: "", empty: true)
    } else {
      delivery = try c.decode(BotDelivery.self, forKey: .delivery)
    }
    fromBotId = try c.decodeIfPresent(String.self, forKey: .fromBotId)
    fromBotName = try c.decodeIfPresent(String.self, forKey: .fromBotName)
    tookMs = try c.decodeIfPresent(Double.self, forKey: .tookMs)
    replySuggestion = try? c.decodeIfPresent(BotReplySuggestion.self, forKey: .replySuggestion)
    error = try c.decodeIfPresent(String.self, forKey: .error)
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}
