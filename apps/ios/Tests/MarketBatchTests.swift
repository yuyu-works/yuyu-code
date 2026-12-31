import Foundation
import Testing
import YuyuKit

@main struct MarketBatchTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

private func waitFor(_ condition: () -> Bool, at location: SourceLocation = #_sourceLocation) async throws {
  let end = ContinuousClock.now + .seconds(3)
  while !condition(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(5)) }
  try #require(condition(), sourceLocation: location)
}

@Suite struct MarketBatches {
  @Test(arguments: ["plugins.checkUpdates", "market.reloadSkill", "market.addSkill", "settings.get", "settings.update"])
  func accountChangesWhileWaiting(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    if method == "plugins.checkUpdates" {
      model.kettuPlugins.installed = [try installed().decode()]
    } else {
      try model.installSkill(method == "market.addSkill" ? "kettu:abcdefghij" : "ordinary")
    }
    host.channel.pause = method
    let fleet = MarketFleet([host])
    fleet.updateAll()
    try await waitFor { host.channel.waiting != nil }
    let sent = host.channel.sent
    model.clearAccountData()
    host.channel.release()
    try await waitFor { model.busy.isEmpty }
    #expect(host.channel.sent == sent)
    #expect(model.kettuPlugins.installed.first?.availableUpdate == nil)
    #expect(model.kept?.skills.first?.version != "2")
    #expect(model.toast == nil)
  }

  @Test func switchingComputersAndBackInvalidatesTheOriginalCheck() async throws {
    let host = HostModel("First")
    let model = host.model
    model.kettuPlugins.installed = [try installed().decode()]
    host.channel.pause = "plugins.checkUpdates"
    final class Selection { var id = "First"; var revision = 0 }
    let selection = Selection()
    let fleet = MarketFleet([host])
    fleet.updateAll { [original = selection.revision] in selection.id == host.id && selection.revision == original }
    try await waitFor { host.channel.waiting != nil }
    selection.id = "Second"
    selection.revision += 1
    selection.id = "First"
    selection.revision += 1
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(host.channel.sent == ["plugins.checkUpdates"])
    #expect(model.toast == nil && model.busy.isEmpty)
  }

  @Test func loginChangesWhilePluginWaitsItsTurn() async throws {
    let host = HostModel("First")
    let model = host.model
    let plugin: InstalledYuyuPlugin = try installed().decode()
    model.kettuPlugins.installed = [plugin]
    let gate = AsyncStream.makeStream(of: Void.self)
    model.pluginTurns[plugin.id] = Task { for await _ in gate.stream {} }
    let fleet = MarketFleet([host])
    fleet.updateAll()
    try await waitFor { model.busy.contains(MarketplaceModel.pluginBusy(plugin.id)) }
    model.clearAccountData()
    gate.continuation.finish()
    try await waitFor { model.busy.isEmpty }
    #expect(host.channel.sent.isEmpty)
    #expect(model.toast == nil)
  }

  @Test func sameNameOnTwoComputersWithOneSharedTheme() async throws {
    let a = HostModel("First")
    let b = HostModel("Second")
    try a.model.installSkill("one")
    try b.model.installSkill("two")
    b.channel.failReload = true
    ThemeStore.shared.installed = [
      InstalledTheme(
        id: "shared", theme: YuyuThemeDefinition(name: "Blue"),
        marketplace: ThemeMarketplaceSource(listingId: "abcdefghij", version: "1.2.0"))
    ]
    defer { ThemeStore.shared.installed = [] }
    let fleet = MarketFleet([a, b])
    #expect(fleet.updates.count == 3)
    b.channel.pause = "market.reloadSkill"
    fleet.updateAll()
    try await waitFor { b.channel.waiting != nil && a.channel.themeInstalls == 1 }
    #expect(a.model.toast == nil)
    b.channel.release()
    try await waitFor { !fleet.updating }
    #expect(a.channel.themeInstalls + b.channel.themeInstalls == 1)
    let toasts = [a.model.toast, b.model.toast].compactMap { $0 }
    #expect(toasts.count == 1)
    let toast = try #require(toasts.first)
    let success = MarketUpdateBatchSummary(updated: 2, needsConfirmation: 0, failed: 0)
    let failure = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 0, failed: 1)
    #expect(
      toast.text
        == "First · \(a.model.updateAllMessage(for: success))\nSecond · \(b.model.updateAllMessage(for: failure))")
    #expect(!toast.ok)
    let saved = try #require(a.channel.saved)
    #expect(saved["projects"] == ["mode": "only", "paths": ["/work"]])
    #expect(saved["displayName"] == "Custom")
  }

  @Test(arguments: ["plugins.checkUpdates", "plugins.applyUpdate"])
  func holdArrivingDuringAPluginRequestWins(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    model.kettuPlugins.installed = [try installed().decode()]
    host.channel.pause = method
    let fleet = MarketFleet([host])
    fleet.updateAll()
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.installed[0] = try installed(extra: [
      "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1]
    ]).decode()
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(host.channel.sent.contains("plugins.applyUpdate") == (method == "plugins.applyUpdate"))
    #expect(model.kettuPlugins.installed.first?.held != nil)
    let held = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 1, failed: 0)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: held))")
  }

  @Test func pluginHeldWhileAnotherIsChecked() async throws {
    let host = HostModel("First")
    let model = host.model
    let other: JSONObject = ["id": "other"]
    model.kettuPlugins.installed = [try installed().decode(), try installed(extra: other).decode()]
    host.channel.pause = "plugins.checkUpdates"
    host.channel.safeUpdate = false
    host.channel.otherPlugin = installed(extra: other)
    let fleet = MarketFleet([host])
    fleet.updateAll()
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.installed[1] = try installed(extra: [
      "id": "other", "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1],
    ]).decode()
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(host.channel.sent.filter { $0 == "plugins.checkUpdates" }.count == 1)
    #expect(!host.channel.sent.contains("plugins.applyUpdate"))
    #expect(model.kettuPlugins.plugin("other")?.held != nil)
    let held = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 1, failed: 0)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: held))")
  }
}

@MainActor final class MarketChannel: HostChannel {
  var pause: String?
  var waiting: CheckedContinuation<Void, Never>?
  var sent: [String] = []
  var skill: JSONValue = .null
  var saved: JSONValue?
  var failReload = false
  var safeUpdate = true
  var otherPlugin: JSONValue?
  var themeInstalls = 0

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func release() {
    waiting?.resume()
    waiting = nil
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    sent.append(method)
    if pause == method {
      pause = nil
      await withCheckedContinuation { waiting = $0 }
    }
    switch method {
    case "plugins.checkUpdates":
      let safe: JSONObject = ["availableUpdate": ["version": "2", "revision": "2", "sends": [], "foundAt": 1]]
      var list = [installed(extra: safeUpdate ? safe : [:])]
      if let otherPlugin { list.append(otherPlugin) }
      return ["plugins": .array(list)]
    case "plugins.applyUpdate": return installed(extra: ["revision": "2"])
    case "settings.get": return ["marketplace": ["mcp": [], "skills": [skill]]]
    case "settings.update":
      if case .array(let put)? = params["patch"]?["marketplace"]?["skillsEdit"]?["put"] { saved = put.first }
      return ["marketplace": ["mcp": [], "skills": [saved ?? .null]]]
    case "market.addSkill", "market.reloadSkill":
      if failReload { throw HostRequestError(code: "internal", message: "Offline") }
      var next = try #require(skill.objectValue)
      next["displayName"] = nil
      next["projects"] = nil
      next["version"] = "2"
      return .object(next)
    case "market.checkSkillUpdates": return ["updates": [:]]
    case "market.communityInstalled": return ["standings": [:]]
    default: throw HostRequestError(code: "unknown_method", message: method)
    }
  }
}

// App dependencies outside the batch, such as the screen's caches and the theme renderer.
final class HostModel {
  let id: String
  var displayName: String { id }
  var app: HostModel? { self }
  func host(_ id: String) -> HostModel? { self }
  let channel = MarketChannel()
  lazy var model = MarketplaceModel(host: self)
  lazy var client = HostClient(channel: channel)
  let saves = SaveQueue()
  let state = ConnectionState.connected
  let wasRemoved = false
  init(_ id: String) { self.id = id }
}

final class MarketplaceModel {
  let host: HostModel
  var busy = Set<String>()
  var pluginTurns: [String: Task<Void, Never>] = [:]
  var toast: MarketToast?
  var kept: MarketSettings?
  var skillUpdates: [String: SkillUpdateInfo] = [:]
  var accountRevision = 0
  let canEditMarketplace = true, isFollowingKept = false
  let kettuPlugins = Plugins()
  var communityInstalled: CommunityInstalled? = CommunityInstalled(standings: [
    "abcdefghij": .listed(current: "2.0.0", versions: ["1.2.0", "2.0.0"], unlisted: false)
  ])
  init(host: HostModel) { self.host = host }
  static func of(_ host: HostModel) -> MarketplaceModel { host.model }
  func clearAccountData() { accountRevision += 1; communityInstalled = nil }
  func pluginName(_ plugin: InstalledYuyuPlugin) -> String { plugin.contents.title }
  func keptSkill(_ id: String) -> MarketSkill? { kept?.skills.first { $0.id == id } }

  func installSkill(_ id: String) throws {
    let item: JSONValue = [
      "id": .string(id), "name": "same", "description": "", "source": "catalog", "origin": "origin",
      "version": "1.2.0", "on": true, "agents": "all", "displayName": "Custom",
      "projects": ["mode": "only", "paths": ["/work"]],
    ]
    host.channel.skill = item
    kept = MarketSettings(skills: [try item.decode()])
    skillUpdates[id] = try JSONValue.object(["id": .string(id), "hasUpdate": true]).decode()
  }
}

final class Plugins {
  var installed: [InstalledYuyuPlugin] = []
  func plugin(_ id: String) -> InstalledYuyuPlugin? { installed.first { $0.id == id } }
  func keep(_ item: InstalledYuyuPlugin) {
    if let index = installed.firstIndex(where: { $0.id == item.id }) { installed[index] = item }
  }
  func load(batch: MarketFleet.Batch? = nil) async {}
}

final class WorkflowLibrary {
  static func of(_ host: HostModel) -> WorkflowLibrary { WorkflowLibrary() }
  var entries: [WorkflowEntry] = []
  func entry(_ id: String) -> WorkflowEntry? { nil }
  func keep(_ entry: WorkflowEntry) {}
}

final class ThemeStore {
  static let shared = ThemeStore()
  var installed: [InstalledTheme] = []
  var installingListingId: String?
  var selectedId = ""
  func installMarketplace(
    listingId: String, on host: HostModel, update: Bool, use: Bool, isCurrent: () -> Bool = { true }
  ) async throws -> ThemeInstallResponse {
    host.channel.themeInstalls += 1
    return ThemeInstallResponse(status: "installed")
  }
}

extension ConnectionState { var isConnected: Bool { self == .connected } }
extension String { var cjkSpaced: String { self } }
enum MarketText { static func title(_ name: String) -> String { name } }
func yuyuText(_ text: String) -> String { text }
extension WorkflowEntry { var shownName: String { name } }
