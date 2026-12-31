import Foundation

// The Marketplace's calls: the agent host's `mcp.*` and `market.*` requests, the servers and
// skills Kettu keeps in the host settings' `marketplace`, and their keys through the host's parent.

extension HostClient {
  // MARK: Reads

  /// Kettu's own server and where each agent keeps its own; starts no agent.
  public func mcpStatus() async throws -> McpStatus { try await call("mcp.status") }

  /// The registry's catalog, cached on the host for a day; `refresh` skips the cache.
  public func marketCatalog(refresh: Bool = false) async throws -> MarketCatalog {
    try await call("market.catalog", refresh ? ["refresh": true] : [:])
  }

  /// The registry's servers whose name has `query` in it, 3 to 100 characters.
  public func marketSearch(_ query: String) async throws -> MarketSearch {
    try await call("market.search", ["query": .string(query)])
  }

  /// Which inputs of the kept servers have a value, by server id; never the values.
  public func marketKeys() async throws -> [String: [String]] { try await call("market.keys") }

  /// The names of the saved keys that wait to be confirmed on the host, by server id. An older host
  /// throws `unknown_method`.
  public func marketHeldKeys() async throws -> [String: [String]] {
    struct Held: Decodable, Sendable { var names: [String] }
    let held: [String: Held] = try await call("market.heldKeys")
    return held.mapValues(\.names)
  }

  public func marketConnections() async throws -> [String: MarketConnection] {
    try await call("market.connections")
  }

  public func marketSkills(refresh: Bool = false) async throws -> MarketSkills {
    try await call("market.skills", refresh ? ["refresh": true] : [:])
  }

  /// One repository of the skills catalog, `<owner>/<repo>`, read as `marketSkills` reads each.
  /// Hosts before 0.1.1 throw `unknown_method`.
  public func skillRepository(_ id: String, refresh: Bool = false) async throws -> MarketSkillRepository {
    var params: JSONObject = ["id": .string(id)]
    if refresh { params["refresh"] = .bool(true) }
    return try await call("market.skillRepository", .object(params))
  }

  /// The servers and skills Kettu keeps, from the host's settings.
  public func marketplace() async throws -> MarketSettings {
    try await MarketSettings(hostSettings: channel.request("settings.get", .null))
  }

  // MARK: Changes

  /// Changes only the named skills on the computer.
  public func editMarketSkills(
    put: [MarketSkill] = [], remove: [String] = [], canWrite: @MainActor @Sendable () -> Bool = { true }
  ) async throws -> MarketSettings {
    try await editMarketplace("skills", put: put, remove: remove, canWrite: canWrite)
  }

  func editMarketplace<Item: Identifiable & Encodable & Sendable>(
    _ list: String, put: [Item], remove: [String], canWrite: @MainActor @Sendable () -> Bool
  ) async throws -> MarketSettings where Item.ID == String {
    let field = list + "Edit"
    var edit: JSONObject = [:]
    if !put.isEmpty { edit["put"] = try JSONValue(encoding: put) }
    if !remove.isEmpty { edit["remove"] = .array(remove.map(JSONValue.string)) }
    guard !Task.isCancelled, await canWrite() else { throw CancellationError() }
    do {
      return try await updateMarketplace([field: .object(edit)])
    } catch let error as HostRequestError
      where error.code == "invalid_params" && error.message == "Unknown setting \"marketplace.\(field)\""
    {
      if list == "skills" {
        guard !Task.isCancelled, await canWrite() else { throw CancellationError() }
      }
      // yuyu: Never use a cached list for an old host. Validate the fresh reply but keep
      // unedited entries verbatim, including fields this phone does not understand.
      let current = try await channel.request("settings.get", .null)["marketplace"] ?? .null
      _ = try current.decode(as: MarketSettings.self)
      guard case .array(var next)? = current[list] else { throw error }
      next.removeAll { item in remove.contains { item["id"] == .string($0) } }
      for item in put {
        let value = try JSONValue(encoding: item)
        if let index = next.firstIndex(where: { $0["id"] == .string(item.id) }) {
          next[index] = value
        } else {
          next.append(value)
        }
      }
      guard !Task.isCancelled, await canWrite() else { throw CancellationError() }
      return try await updateMarketplace([list: .array(next)])
    }
  }

  /// 更新被关闭的 Kettu 内置 Skills 列表（对应桌面端 `marketplace.disabledBuiltinSkills`）。
  public func setDisabledBuiltinSkills(_ names: [String]) async throws -> MarketSettings {
    try await updateMarketplace(["disabledBuiltinSkills": .array(names.map(JSONValue.string))])
  }

  private func updateMarketplace(_ section: JSONObject) async throws -> MarketSettings {
    let answer = try await channel.request("settings.update", ["patch": ["marketplace": .object(section)]])
    return try MarketSettings(hostSettings: answer)
  }

  /// Fills a kept server's inputs, or clears them with nil; the values stay on the host.
  public func setMarketKeys(
    serverId: String, values: [String: String?], expectedTargetVersion: String? = nil
  ) async throws -> [String: [String]] {
    let values = JSONObject(uniqueKeysWithValues: values.map { ($0.key, $0.value.map(JSONValue.string) ?? .null) })
    var params: JSONObject = ["patch": ["serverId": .string(serverId), "values": .object(values)]]
    if let expectedTargetVersion { params["expectedTargetVersion"] = .string(expectedTargetVersion) }
    return try await call("marketplace.setKeys", .object(params))
  }

  /// 向宿主发起 OAuth 登录；`openOnHost: true` 时宿主会尝试直接在宿主机浏览器中打开授权页。
  public func marketConnect(serverId: String, openOnHost: Bool = false) async throws -> ConnectStart {
    var params: JSONObject = ["serverId": .string(serverId)]
    if openOnHost { params["openOnHost"] = .bool(true) }
    return try await call("market.connect", .object(params))
  }

  /// 在宿主机浏览器中重新打开进行中的 OAuth 授权链接；旧版宿主抛 `unknown_method`，登录已结束抛 `not_found`。
  public func marketOpenConnect(loginId: String) async throws -> MarketOpenConnectResult {
    try await call("market.openConnect", ["loginId": .string(loginId)])
  }

  /// 兼容旧签名调用，转发至 `marketConnect(serverId:openOnHost:)`。
  public func connectServer(_ serverId: String, openOnHost: Bool = false) async throws -> ConnectStart {
    try await marketConnect(serverId: serverId, openOnHost: openOnHost)
  }

  public func cancelConnect(_ loginId: String) async throws {
    try await send("market.cancelConnect", ["loginId": .string(loginId)])
  }

  /// Clears a server's tokens and keeps the server.
  public func disconnectServer(_ serverId: String) async throws {
    try await send("market.disconnect", ["serverId": .string(serverId)])
  }

  /// Copies a skill's files onto the host and returns the entry for `editMarketSkills`.
  public func addSkill(_ source: SkillSource) async throws -> MarketSkill {
    try await call("market.addSkill", ["source": source.json])
  }

  /// Reads a skill's `SKILL.md` and file list from the host.
  public func skillFiles(id: String, kind: String? = nil, path: String? = nil) async throws -> SkillFilesResult {
    var params: JSONObject = ["id": .string(id)]
    if let kind { params["kind"] = .string(kind) }
    if let path { params["path"] = .string(path) }
    return try await call("market.skillFiles", .object(params))
  }

  /// Reloads an installed skill from its local folder or stored copy.
  public func reloadSkill(_ id: String) async throws -> MarketSkill {
    try await call("market.reloadSkill", ["id": .string(id)])
  }

  /// Checks installed skills against their upstream catalog or GitHub sources.
  public func checkSkillUpdates(ids: [String]? = nil) async throws -> SkillUpdatesResult {
    var params: JSONObject = [:]
    if let ids, !ids.isEmpty { params["ids"] = .array(ids.map(JSONValue.string)) }
    return try await call("market.checkSkillUpdates", .object(params))
  }

  /// Imports a skill discovered in an external agent directory into Kettu's managed library.
  public func importExternalSkill(
    path: String, agents: MarketAgents? = nil, conflict: ExternalSkillConflictStrategy? = nil, newName: String? = nil
  ) async throws -> ExternalSkillImportResult {
    var params: JSONObject = ["path": .string(path)]
    if let agents { params["agents"] = try JSONValue(encoding: agents) }
    if let conflict { params["conflict"] = .string(conflict.rawValue) }
    if let newName { params["newName"] = .string(newName) }
    return try await call("market.importExternalSkill", .object(params))
  }

  /// Returns all built-in `kettu-*` skills with their `SKILL.md` contents and file lists.
  public func builtinSkills() async throws -> BuiltinSkillsResult {
    try await call("market.builtinSkills")
  }

  // MARK: Adding by hand

  /// How a URL being added by hand signs in, asked with the headers typed: `browser` or `device`,
  /// or nil when it needs no sign-in Kettu can do.
  public func detectSignIn(url: String, headers: [(name: String, value: String)]) async throws -> String? {
    let answer = try await channel.request(
      "market.detectSignIn",
      [
        "url": .string(url),
        "headers": .array(headers.map { ["name": .string($0.name), "value": .string($0.value)] }),
      ])
    return answer["oauth"]?["flow"]?.stringValue
  }

  // MARK: The Kettu Marketplace

  /// 拉取一页 Kettu Marketplace 目录；支持按品类、分类、发布者、排序与关键词筛选。
  public func marketCommunity(
    query: String? = nil, kind: String? = nil, category: String? = nil, publisher: String? = nil,
    sort: MarketDirectorySort? = nil, cursor: String? = nil, refresh: Bool = false
  ) async throws -> CommunityDirectory {
    var params: JSONObject = [:]
    if let query, !query.isEmpty { params["q"] = .string(query) }
    if let kind, !kind.isEmpty { params["kind"] = .string(kind) }
    if let category, !category.isEmpty { params["category"] = .string(category) }
    if let publisher, !publisher.isEmpty { params["publisher"] = .string(publisher) }
    if let sort { params["sort"] = .string(sort.rawValue) }
    if let cursor, !cursor.isEmpty { params["cursor"] = .string(cursor) }
    if refresh { params["refresh"] = true }
    return try await call("market.community", .object(params))
  }

  public func communityListing(_ id: String) async throws -> CommunityListing {
    try await call("market.communityListing", ["id": .string(id)])
  }

  /// A workflow listing's flow for its page, before it is added: only its current version's
  /// workflow file is read and checked; nothing is kept on the host. Hosts before 0.1.13 throw
  /// `unknown_method`.
  public func communityWorkflow(_ id: String) async throws -> CommunityWorkflow {
    try await call("market.communityWorkflow", ["id": .string(id)])
  }

  /// The plugins installed from the Kettu Marketplace, and where every installed item stands.
  public func communityInstalled(refresh: Bool = false) async throws -> CommunityInstalled {
    try await call("market.communityInstalled", refresh ? ["refresh": true] : [:])
  }

  /// 将社区 Workflow 条目的当前版本写入本机 Workflow 库；传 `approve: true` 时一步安装并批准。
  public func addCommunityWorkflow(_ id: String, approve: Bool? = nil) async throws -> WorkflowEntry {
    var params: JSONObject = ["id": .string(id)]
    if let approve { params["approve"] = .bool(approve) }
    return try await call("market.addCommunityWorkflow", .object(params))
  }

  /// Sends the user's words on a listing, with the host's account.
  public func reportCommunity(_ id: String, message: String) async throws {
    try await send("market.reportCommunity", ["id": .string(id), "message": .string(message)])
  }

  /// Downloads, checks and stages a server listing's bundle; nothing of it runs.
  public func bundlePrepare(_ id: String) async throws -> BundlePlan {
    try await call("market.bundlePrepare", ["id": .string(id)])
  }

  /// Older hosts can stage a file but cannot register the resulting server.
  public func bundlePrepareLocal(path: String, hostVersion: String?) async throws -> BundlePlan? {
    guard !ModelPickerNoModelsNotice.isKnownOlderThan(hostVersion, "0.2.20") else { return nil }
    return try await bundlePrepareLocal(path: path)
  }

  /// Unpacks, checks and stages a local `.mcpb` file on the host; nothing of it runs.
  public func bundlePrepareLocal(path: String) async throws -> BundlePlan {
    var plan: BundlePlan = try await call("market.bundlePrepareLocal", ["path": .string(path)])
    plan.localFile = true
    return plan
  }

  /// Moves a staged bundle into place with its arguments' values; answers with the server to keep.
  public func bundleCommit(token: String, values: [String: String]) async throws -> CatalogServer {
    try await call(
      "market.bundleCommit",
      ["token": .string(token), "values": .object(values.mapValues(JSONValue.string))])
  }

  public func bundleCancel(_ token: String) async throws {
    try await send("market.bundleCancel", ["token": .string(token)])
  }

  // MARK: Published

  /// The host's Kettu account while it is signed in with Kettu's services on, which alone shows
  /// the Published tab.
  public func marketAccount() async throws -> MarketAccount? {
    try await (channel.request("market.account", .null)["account"] ?? .null).decode()
  }

  /// The host publishes with its own account. Never fall back to the phone's sign-in.
  public func marketPublishingAccount() async -> MarketAccount? {
    guard let account = try? await marketAccount(), account.publishing == true else { return nil }
    return account
  }

  public func marketPublished() async throws -> MarketPublished { try await call("market.published") }

  public func setPublisher(_ handle: String) async throws -> MarketPublisher {
    try await call("market.setPublisher", ["handle": .string(handle)])
  }

  public func updateListing(_ id: String, change: ListingChange) async throws -> MineListing {
    try await call("market.updateListing", ["id": .string(id), "change": change.json])
  }

  public func withdrawVersion(_ id: String, version: String) async throws -> MineListing {
    try await call("market.withdrawVersion", ["id": .string(id), "version": .string(version)])
  }

  public func deleteListing(_ id: String) async throws {
    try await send("market.deleteListing", ["id": .string(id)])
  }

  public func versionFiles(_ id: String, version: String) async throws -> MarketVersionFiles {
    try await call("market.versionFiles", ["id": .string(id), "version": .string(version)])
  }

  public func discardPublishDraft(_ id: String) async throws {
    try await send("market.discardPublishDraft", ["id": .string(id)])
  }

  /// Checks a folder on the host as an agent's publish is checked; a draft's own notes, visibility
  /// and session go with it.
  public func checkFolder(_ path: String, draftId: String? = nil) async throws -> PublishPlan {
    var params: JSONObject = ["path": .string(path)]
    if let draftId { params["draftId"] = .string(draftId) }
    return try await call("market.checkFolder", .object(params))
  }

  /// Publishes a checked folder once the user confirmed it: a new listing takes who sees it, a new
  /// version its notes, a first publish the publisher name. The answer names the version the
  /// service holds for review when it is not listed yet.
  public func publishFolder(
    _ path: String, draftId: String? = nil, visibility: ListingVisibility? = nil, notes: String? = nil,
    handle: String? = nil
  ) async throws -> PublishResult {
    var params: JSONObject = ["path": .string(path)]
    if let draftId { params["draftId"] = .string(draftId) }
    if let visibility { params["visibility"] = .string(visibility.rawValue) }
    if let notes { params["notes"] = .string(notes) }
    if let handle { params["handle"] = .string(handle) }
    return try await call("market.publishFolder", .object(params))
  }
}
