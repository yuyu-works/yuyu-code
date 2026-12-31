import Foundation

// The MCP library's calls: discovery and import, adding by text, checks, each server's tools,
// instances, calls and logs, and the terminal takeover. The computer carries every one out.

extension HostClient {
  // MARK: Discovery and import

  /// The servers set up in the agents' and apps' files on the computer; it starts nothing.
  public func discoverMcp() async throws -> McpDiscovery { try await call("market.discoverMcp") }

  public func dismissMcpNotice(_ id: String) async throws {
    try await send("market.dismissMcpNotice", ["id": .string(id)])
  }

  /// Imports the chosen servers into the library; answers with their ids.
  public func importMcp(_ choices: [McpImportChoice]) async throws -> [String] {
    try await call("market.importMcp", ["choices": try JSONValue(encoding: choices)])
  }

  /// What a pasted URL, command, `mcpServers` block or `claude mcp add` line would add. The text,
  /// keys included, goes to the computer over the channel and is read there.
  public func previewMcp(_ text: String) async throws -> [McpDiscoveryRow] {
    try await call("market.previewMcp", ["text": .string(text)])
  }

  /// Adds what `previewMcp` read from `text`; the computer reads the same text again.
  public func addMcp(_ choices: [McpImportChoice]) async throws -> [String] {
    try await call("market.addMcp", ["choices": try JSONValue(encoding: choices)])
  }

  // MARK: Checks and insight

  /// Checks a server as an agent would connect; `market.mcpCheckChanged` says how it went.
  public func checkMcp(_ serverId: String) async throws {
    try await send("market.checkMcp", ["serverId": .string(serverId)])
  }

  /// The last check of each library server since the host started, by server id.
  public func mcpChecks() async throws -> [String: McpCheck] { try await call("market.mcpChecks") }

  /// Every library server's tools and per-agent context, or one server's.
  public func mcpInsight(serverId: String? = nil) async throws -> [McpServerInsight] {
    try await call("market.mcpInsight", serverId.map { ["serverId": .string($0)] } ?? .null)
  }

  public func mcpInstances(_ serverId: String) async throws -> [McpInstanceInfo] {
    try await call("market.mcpInstances", ["serverId": .string(serverId)])
  }

  /// A server's calls, newest first; optional filters scope by failure, start time, query and count.
  public func mcpCalls(
    serverId: String, failed: Bool? = nil, since: Double? = nil, query: String? = nil, limit: Int? = nil
  ) async throws -> [McpCallRecord] {
    // Whole milliseconds: the host rejects fractional timestamps.
    var params: JSONObject = ["serverId": .string(serverId)]
    if let failed { params["failed"] = .bool(failed) }
    if let since { params["since"] = .int(Int(since)) }
    if let query, !query.isEmpty { params["query"] = .string(query) }
    if let limit { params["limit"] = .int(limit) }
    let answer = try await channel.request("market.mcpCalls", .object(params))
    return try (answer["calls"] ?? .array([])).decode()
  }

  public func mcpLogs(_ serverId: String) async throws -> [McpServerLog] {
    try await call("market.mcpLogs", ["serverId": .string(serverId)])
  }

  /// Stops one instance; its sessions start it again on their next call.
  public func stopMcp(serverId: String, instance: String) async throws {
    try await send("market.mcpStop", ["serverId": .string(serverId), "instance": .string(instance)])
  }

  /// Local installs use the legacy install marker. Saved settings and user edits stay manual.
  public func registerLocalBundle(
    _ entry: MarketServer, in current: MarketSettings, canWrite: @MainActor @Sendable () -> Bool = { true }
  ) async throws -> MarketSettings {
    if current.mcp.contains(entry) { return current }
    var wire = entry
    wire.source = "registry"
    return try await editMarketServers(put: [wire], canWrite: canWrite)
  }

  /// Changes only the named servers on the computer.
  public func editMarketServers(
    put: [MarketServer] = [], remove: [String] = [], canWrite: @MainActor @Sendable () -> Bool = { true }
  ) async throws -> MarketSettings {
    try await editMarketplace("mcp", put: put, remove: remove, canWrite: canWrite)
  }

  // MARK: Terminal and apps

  public func mcpTerminal() async throws -> [McpTerminalRow] { try await call("market.mcpTerminal") }

  public func mcpTerminalPlan(_ target: String) async throws -> McpTerminalPlan {
    try await call("market.mcpTerminalPlan", ["target": .string(target)])
  }

  /// Turns the takeover on as planned; the computer refuses once the file changed since.
  public func mcpTerminalOn(_ target: String, planId: String) async throws {
    try await send("market.mcpTerminalOn", ["target": .string(target), "planId": .string(planId)])
  }

  public func mcpTerminalOffPlan(_ target: String) async throws -> McpTerminalOffPlan {
    try await call("market.mcpTerminalOffPlan", ["target": .string(target)])
  }

  public func mcpTerminalOff(_ target: String) async throws {
    try await send("market.mcpTerminalOff", ["target": .string(target)])
  }

  public func mcpTerminalDrift(_ target: String) async throws -> [McpTerminalDrift] {
    try await call("market.mcpTerminalDrift", ["target": .string(target)])
  }

  /// For each drifted entry by name: `file` keeps the file's version, `kettu` puts Kettu's back.
  public func mcpTerminalResolve(_ target: String, choices: [String: String]) async throws {
    try await send(
      "market.mcpTerminalResolve",
      ["target": .string(target), "choices": .object(choices.mapValues(JSONValue.string))])
  }

  public func mcpTerminalBackups(_ target: String) async throws -> [McpTerminalBackup] {
    try await call("market.mcpTerminalBackups", ["target": .string(target)])
  }

  public func mcpTerminalRestore(_ target: String, backupId: String) async throws {
    try await send("market.mcpTerminalRestore", ["target": .string(target), "backupId": .string(backupId)])
  }
}
