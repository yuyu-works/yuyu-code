import Foundation

/// Resolves trusted display strings for `BotGrant` items strictly by ID from known host, target,
/// project, and SSH catalogs rather than trusting agent-supplied `hostName` or `name` fields.
/// Every component is passed through `VisibleText.singleLine(_:)` individually before joining.
public enum BotGrantDisplay {
  /// Minimal snapshot of a paired computer known to the phone.
  public struct KnownHost: Hashable, Sendable {
    public var id: String
    public var name: String
    public var projects: [BotHostProject]

    public init(id: String, name: String, projects: [BotHostProject] = []) {
      self.id = id
      self.name = name
      self.projects = projects
    }
  }

  /// Trusted catalogs available on the phone for resolving Bot grant names.
  public struct Context: Hashable, Sendable {
    public var homeHostId: String
    public var homeHostName: String
    public var homeProjects: [BotHostProject]
    public var botTargets: [BotHostTarget]
    public var pairedHosts: [KnownHost]
    public var sshServers: [ManagedSshServer]

    public init(
      homeHostId: String,
      homeHostName: String,
      homeProjects: [BotHostProject] = [],
      botTargets: [BotHostTarget] = [],
      pairedHosts: [KnownHost] = [],
      sshServers: [ManagedSshServer] = []
    ) {
      self.homeHostId = homeHostId
      self.homeHostName = homeHostName
      self.homeProjects = homeProjects
      self.botTargets = botTargets
      self.pairedHosts = pairedHosts
      self.sshServers = sshServers
    }
  }

  /// Resolved single-line display pieces for one `BotGrant`.
  public struct Resolved: Hashable, Sendable {
    /// Primary display name (computer name for `.computer`, registered project name or path
    /// basename for `.project`/`.folder`, SSH server alias/host or ID, or MCP tool label).
    public var name: String
    /// Resolved computer name for `.computer`, `.project`, and `.folder`; nil for `.ssh`/`.mcpTool`.
    public var hostName: String?
    /// Sanitized path for `.project` and `.folder`; nil otherwise.
    public var path: String?
    /// Sanitized SSH endpoint when the server exists in `sshServers`; nil otherwise.
    public var sshEndpoint: String?

    public init(name: String, hostName: String? = nil, path: String? = nil, sshEndpoint: String? = nil) {
      self.name = name
      self.hostName = hostName
      self.path = path
      self.sshEndpoint = sshEndpoint
    }
  }

  /// True when `hostId` refers to the Bot's home computer (`nil`, empty, or matching `homeHostId`).
  public static func isHomeHost(_ hostId: String?, in context: Context) -> Bool {
    guard let hostId, !hostId.isEmpty else { return true }
    if !context.homeHostId.isEmpty, hostId == context.homeHostId { return true }
    if context.botTargets.contains(where: { $0.isSelf && $0.hostId == hostId }) { return true }
    return false
  }

  /// Resolves a computer's trusted display name from `hostId` alone (ignoring agent-supplied
  /// `hostName`). Unmatched remote IDs always fall back to the ID itself, never to `homeHostName`.
  public static func hostName(for hostId: String?, in context: Context) -> String {
    if isHomeHost(hostId, in: context) {
      if let home = nonEmpty(context.homeHostName) {
        return VisibleText.singleLine(home)
      }
      if let selfTarget = context.botTargets.first(where: { $0.isSelf || $0.hostId == nil }),
        let targetName = nonEmpty(selfTarget.name)
      {
        return VisibleText.singleLine(targetName)
      }
      if let homeId = nonEmpty(context.homeHostId) {
        return VisibleText.singleLine(homeId)
      }
      return ""
    }

    let remoteId = hostId ?? ""
    if let target = context.botTargets.first(where: { !$0.isSelf && $0.hostId == remoteId }),
      let targetName = nonEmpty(target.name)
    {
      return VisibleText.singleLine(targetName)
    }
    if let peer = context.pairedHosts.first(where: { $0.id == remoteId }),
      let peerName = nonEmpty(peer.name)
    {
      return VisibleText.singleLine(peerName)
    }
    return VisibleText.singleLine(remoteId)
  }

  /// Resolves a project's trusted display name: registered project name on the matching host, or
  /// the last path component. Never copies agent-supplied `grant.name`.
  public static func projectName(hostId: String?, path: String, in context: Context) -> String {
    let lookupKey = normalizedPathForLookup(path)
    if !lookupKey.isEmpty {
      let candidates: [BotHostProject]
      if isHomeHost(hostId, in: context) {
        let selfTargetProjects = context.botTargets
          .filter { $0.isSelf || $0.hostId == nil || (!context.homeHostId.isEmpty && $0.hostId == context.homeHostId) }
          .flatMap(\.projects)
        candidates = context.homeProjects + selfTargetProjects
      } else {
        let remoteId = hostId ?? ""
        let targetProjects = context.botTargets
          .filter { !$0.isSelf && $0.hostId == remoteId }
          .flatMap(\.projects)
        let peerProjects = context.pairedHosts
          .filter { $0.id == remoteId }
          .flatMap(\.projects)
        candidates = targetProjects + peerProjects
      }
      if let registered = candidates.first(where: { normalizedPathForLookup($0.path) == lookupKey }),
        let registeredName = nonEmpty(registered.name)
      {
        return VisibleText.singleLine(registeredName)
      }
    }
    return VisibleText.singleLine(lastPathComponent(path))
  }

  /// Resolves granted projects for channel and webhook pickers strictly by `(hostId, path)`
  /// lookup in `context`, never copying agent-supplied `grant.name`.
  public static func grantedProjects(
    from grants: [BotGrant], in context: Context
  ) -> [BotChannelProject] {
    grants.compactMap { grant in
      guard case .project(let hostId, _, let path, _, _) = grant else { return nil }
      return BotChannelProject(
        hostId: hostId,
        path: path,
        name: projectName(hostId: hostId, path: path, in: context)
      )
    }
  }

  /// Resolves a plain folder's trusted display name from the last component of its path.
  public static func folderName(path: String) -> String {
    VisibleText.singleLine(lastPathComponent(path))
  }

  /// Resolves a managed SSH server's trusted name and endpoint strictly from `sshServers` by
  /// `serverId`. Falls back to `serverId` when absent; never copies agent-supplied `grant.name`.
  public static func sshServer(for serverId: String, in context: Context) -> (name: String, endpoint: String?) {
    if let server = context.sshServers.first(where: { $0.id == serverId }) {
      let rawEndpoint: String
      if server.host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        rawEndpoint = ""
      } else if server.username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        rawEndpoint = server.port == 22 ? server.host : "\(server.host):\(server.port)"
      } else {
        rawEndpoint = server.endpoint
      }
      let shownEndpoint = nonEmpty(rawEndpoint).map(VisibleText.singleLine)
      if let name = nonEmpty(server.name), let shownEndpoint {
        let label = BotTargetAccessCopy.sshServerLabel(name: name, alias: server.alias, endpoint: rawEndpoint)
        return (label, shownEndpoint)
      }
      if let alias = nonEmpty(server.alias) {
        return (VisibleText.singleLine(alias), shownEndpoint)
      }
      if let shownEndpoint {
        return (shownEndpoint, shownEndpoint)
      }
      return (VisibleText.singleLine(serverId), nil)
    }
    return (VisibleText.singleLine(serverId), nil)
  }

  /// Resolves the display name of an MCP server on a Bot grant row.
  public static func mcpServerName(_ server: String) -> String {
    VisibleText.singleLine(YuyuBrand.serverName(server))
  }

  /// Resolves the display name of a tool on a Bot MCP grant row where the server is shown separately.
  public static func mcpToolLabel(server: String, tool: String) -> String {
    VisibleText.singleLine(server == "kettu" ? YuyuBrand.builtinToolName(tool) : tool)
  }

  /// Resolves a persistent MCP tool grant title, sanitizing each segment individually.
  public static func mcpToolName(server: String, tool: String) -> String {
    if server == "kettu" {
      return VisibleText.singleLine(YuyuBrand.builtinToolTitle(tool))
    }
    let cleanServer = VisibleText.singleLine(server)
    let cleanTool = VisibleText.singleLine(tool)
    return cleanServer.isEmpty ? cleanTool : "\(cleanServer) / \(cleanTool)"
  }

  /// Resolves all display components for `grant` using `context`.
  public static func resolve(_ grant: BotGrant, in context: Context) -> Resolved {
    switch grant {
    case .computer(let hostId, _, _):
      let computer = hostName(for: hostId, in: context)
      return Resolved(name: computer, hostName: computer)
    case .project(let hostId, _, let path, _, _):
      let computer = hostName(for: hostId, in: context)
      let name = projectName(hostId: hostId, path: path, in: context)
      let shownPath = VisibleText.singleLine(path)
      return Resolved(name: name, hostName: computer, path: shownPath.isEmpty ? nil : shownPath)
    case .folder(let hostId, _, let path, _, _):
      let computer = hostName(for: hostId, in: context)
      let name = folderName(path: path)
      let shownPath = VisibleText.singleLine(path)
      return Resolved(name: name, hostName: computer, path: shownPath.isEmpty ? nil : shownPath)
    case .ssh(let serverId, _, _):
      let server = sshServer(for: serverId, in: context)
      return Resolved(name: server.name, sshEndpoint: server.endpoint)
    case .mcpTool(let server, let tool, _):
      return Resolved(name: mcpToolName(server: server, tool: tool))
    case .unsupported(let raw):
      return resolveUnsupported(raw, in: context)
    }
  }

  /// Resolves whatever trusted identity an unrecognized grant carries by ID/path without ever
  /// copying agent-supplied names or guessing an unrecognized level.
  public static func resolveUnsupported(
    _ raw: JSONValue,
    in context: Context,
    unrecognizedLabel: String? = nil
  ) -> Resolved {
    let fallback = unrecognizedLabel ?? ty("Unrecognized grant")
    guard case .object(let obj) = raw, case .string(let kind) = obj["kind"] else {
      return Resolved(name: fallback)
    }
    switch kind {
    case "project":
      guard case .string(let path) = obj["path"], !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return Resolved(name: fallback)
      }
      let hostId = obj["hostId"]?.stringValue
      let computer = hostName(for: hostId, in: context)
      let name = projectName(hostId: hostId, path: path, in: context)
      let shownPath = VisibleText.singleLine(path)
      return Resolved(
        name: name.isEmpty ? fallback : name, hostName: computer, path: shownPath.isEmpty ? nil : shownPath)
    case "folder":
      guard case .string(let path) = obj["path"], !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return Resolved(name: fallback)
      }
      let hostId = obj["hostId"]?.stringValue
      let computer = hostName(for: hostId, in: context)
      let name = folderName(path: path)
      let shownPath = VisibleText.singleLine(path)
      return Resolved(
        name: name.isEmpty ? fallback : name, hostName: computer, path: shownPath.isEmpty ? nil : shownPath)
    case "computer":
      let computer = hostName(for: obj["hostId"]?.stringValue, in: context)
      return Resolved(name: computer.isEmpty ? fallback : computer, hostName: computer.isEmpty ? nil : computer)
    case "ssh":
      guard case .string(let serverId) = obj["serverId"],
        !serverId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else {
        return Resolved(name: fallback)
      }
      let server = sshServer(for: serverId, in: context)
      return Resolved(name: server.name.isEmpty ? fallback : server.name, sshEndpoint: server.endpoint)
    case "mcp_tool":
      guard case .string(let server) = obj["server"], !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        case .string(let tool) = obj["tool"], !tool.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else {
        return Resolved(name: fallback)
      }
      return Resolved(name: mcpToolName(server: server, tool: tool))
    default:
      return Resolved(name: fallback)
    }
  }

  /// Title and note shown on Bot settings pages for an unrecognized grant, always explaining that
  /// this phone cannot edit it and changes must be made on the computer.
  public static func unsupportedSettingsRow(
    for raw: JSONValue,
    in context: Context,
    unrecognizedLabel: String? = nil,
    entireComputerLabel: String? = nil,
    editOnComputerNote: String? = nil
  ) -> (title: String, note: String) {
    let noteText = editOnComputerNote ?? ty("This phone doesn’t recognize this grant. Edit it on your computer.")
    let resolved = resolveUnsupported(raw, in: context, unrecognizedLabel: unrecognizedLabel)
    let kind = raw["kind"]?.stringValue
    let title: String
    if kind == "computer" {
      let computerLabel = entireComputerLabel ?? t("Entire computer")
      title = resolved.hostName.map { $0.isEmpty ? computerLabel : "\($0) · \(computerLabel)" } ?? resolved.name
    } else {
      title = resolved.name
    }
    var detailParts: [String] = []
    if kind == "project" || kind == "folder" {
      switch (resolved.hostName, resolved.path) {
      case (let host?, let path?) where !host.isEmpty && !path.isEmpty:
        detailParts.append("\(host) · \(path)")
      case (_, let path?) where !path.isEmpty:
        detailParts.append(path)
      case (let host?, _) where !host.isEmpty:
        detailParts.append(host)
      default:
        break
      }
    } else if kind == "ssh", let endpoint = resolved.sshEndpoint, !endpoint.isEmpty, endpoint != title {
      detailParts.append(endpoint)
    }
    detailParts.append(noteText)
    return (title, detailParts.joined(separator: "\n"))
  }

  /// Single-line title for approval cards (`<host> · Entire computer` for `.computer`).
  public static func cardTitle(
    for grant: BotGrant,
    in context: Context,
    entireComputerLabel: String? = nil
  ) -> String {
    let label = entireComputerLabel ?? t("Entire computer")
    let resolved = resolve(grant, in: context)
    switch grant {
    case .computer:
      return resolved.name.isEmpty ? label : "\(resolved.name) · \(label)"
    case .project, .folder, .ssh, .mcpTool, .unsupported:
      return resolved.name
    }
  }

  /// Secondary line for approval cards and settings rows: `<host> · <path>` for projects and
  /// folders (always including the path), SSH endpoint when distinct from the title, nil otherwise.
  public static func detail(for grant: BotGrant, in context: Context) -> String? {
    let resolved = resolve(grant, in: context)
    switch grant {
    case .project, .folder:
      switch (resolved.hostName, resolved.path) {
      case (let host?, let path?) where !host.isEmpty && !path.isEmpty:
        return "\(host) · \(path)"
      case (_, let path?) where !path.isEmpty:
        return path
      case (let host?, _) where !host.isEmpty:
        return host
      default:
        return nil
      }
    case .ssh:
      if let endpoint = resolved.sshEndpoint, !endpoint.isEmpty, endpoint != resolved.name {
        return endpoint
      }
      return nil
    case .computer, .mcpTool:
      return nil
    case .unsupported(let raw):
      let kind = raw["kind"]?.stringValue
      if kind == "project" || kind == "folder" {
        switch (resolved.hostName, resolved.path) {
        case (let host?, let path?) where !host.isEmpty && !path.isEmpty:
          return "\(host) · \(path)"
        case (_, let path?) where !path.isEmpty:
          return path
        case (let host?, _) where !host.isEmpty:
          return host
        default:
          return nil
        }
      }
      if kind == "ssh", let endpoint = resolved.sshEndpoint, !endpoint.isEmpty, endpoint != resolved.name {
        return endpoint
      }
      return nil
    }
  }

  /// Single-line target label for full-access confirmation alerts that always includes the
  /// resolved computer name alongside project or folder paths.
  public static func dialogTarget(
    for grant: BotGrant,
    in context: Context,
    entireComputerLabel: String? = nil
  ) -> String {
    let resolved = resolve(grant, in: context)
    switch grant {
    case .computer:
      return cardTitle(for: grant, in: context, entireComputerLabel: entireComputerLabel)
    case .project, .folder:
      if let detail = detail(for: grant, in: context), !detail.isEmpty {
        return "\(resolved.name) (\(detail))"
      }
      return resolved.name
    case .ssh, .mcpTool, .unsupported:
      return resolved.name
    }
  }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return value
  }

  private static func normalizedPathForLookup(_ path: String) -> String {
    var trimmed = path
    while trimmed.count > 1 && (trimmed.hasSuffix("/") || trimmed.hasSuffix("\\")) {
      if trimmed.count == 3, trimmed[trimmed.index(trimmed.startIndex, offsetBy: 1)] == ":" {
        break
      }
      trimmed.removeLast()
    }
    return trimmed
  }

  private static func lastPathComponent(_ path: String) -> String {
    let normalized = normalizedPathForLookup(path)
    guard !normalized.isEmpty else { return "" }
    let parts = normalized.split(whereSeparator: { $0 == "/" || $0 == "\\" })
    if let last = parts.last, !last.isEmpty {
      return String(last)
    }
    return normalized
  }
}
