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
  @Test func changedServerKeepsTheCommandDraftButRequiresReview() throws {
    let opened = McpSpec(json: ["type": "stdio", "command": "old"])
    let latest = McpSpec(json: ["type": "stdio", "command": "other", "cwd": "/new"])
    let draft = McpCommandDraft(base: opened, text: "local --run")
    let pending = try #require(draft.receiving(latest))
    #expect(pending.text == "local --run")
    #expect(pending.needsReview(latest))
    #expect(pending.specToSave(latest) == nil)
    let checked = pending.checked(latest)
    #expect(!checked.needsReview(latest))
    let saved = try #require(checked.specToSave(latest))
    #expect(saved.commandLine == "local --run")
    #expect(saved.json["cwd"] == "/new")
  }

  @Test(arguments: [
    "plugins.checkUpdates", "market.skillFiles", "market.reloadSkill", "market.addSkill", "settings.get",
    "settings.update",
  ])
  func accountChangesWhileWaiting(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    if method == "plugins.checkUpdates" {
      model.kettuPlugins.keep(try installed().decode())
    } else {
      try model.installSkill(
        method == "market.addSkill" ? "kettu:abcdefghij" : "ordinary",
        source: method == "market.reloadSkill" ? "local" : "catalog")
    }
    host.channel.pause = method
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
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
    model.kettuPlugins.keep(try installed().decode())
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

  @Test(arguments: ["plugins.checkUpdates", "market.skillFiles"])
  func installedShelfExpiresWhenReopened(_ method: String) async throws {
    let host = HostModel("First")
    let other = HostModel("Second")
    let model = host.model
    if method == "plugins.checkUpdates" {
      model.kettuPlugins.keep(try installed().decode())
    } else {
      try model.installSkill("one")
      try model.installSkill("two")
    }
    host.channel.pause = method
    var shelf = MarketFleet([host])
    #expect(shelf.updates.count == (method == "plugins.checkUpdates" ? 1 : 2))
    let page = MarketFleet.UpdatePage()
    page.updateAll(shelf)
    try await waitFor { host.channel.waiting != nil }
    page.invalidate()
    shelf = MarketFleet([other])
    #expect(!shelf.updating)
    page.invalidate()
    shelf = MarketFleet([host])
    host.channel.release()
    try await waitFor { !shelf.updating }
    #expect(host.channel.sent == [method])
    #expect(other.channel.sent.isEmpty)
    #expect(model.toast == nil && model.busy.isEmpty)
    #expect(host.channel.saved == nil)
  }

  @Test func latePluginSwitchKeepsTheNewerList() async throws {
    let host = HostModel("First")
    let plugins = host.model.kettuPlugins
    var reply: InstalledYuyuPlugin = try installed(extra: ["enabled": false, "updatedAt": 10]).decode()
    host.channel.plugins = [installed(extra: ["enabled": true, "updatedAt": 11])]
    await plugins.load()
    plugins.keep(reply)
    #expect(plugins.plugin(reply.id)?.enabled == true)
    reply.updatedAt = 12
    plugins.keep(reply)
    #expect(plugins.plugin(reply.id)?.enabled == false)
  }

  @Test(arguments: ["list", "keep", "drop"])
  func latePluginListRespectsNewerChanges(_ change: String) async throws {
    let host = HostModel("First")
    let plugins = host.model.kettuPlugins
    let initial = installed()
    let item: InstalledYuyuPlugin = try initial.decode()
    let held = installed(extra: [
      "held": ["version": "2", "revision": "new", "script": false, "permissions": [], "foundAt": 1]
    ])
    plugins.keep(item)
    let fleet = MarketFleet([host])
    if change == "list" {
      host.channel.pause = "plugins.checkUpdates"
      MarketFleet.UpdatePage().updateAll(fleet)
      try await waitFor { host.channel.waiting != nil }
    }
    host.channel.plugins = [initial, installed(extra: ["id": "other"])]
    host.channel.pauseRoles = true
    let old = Task { await plugins.load() }
    try await waitFor { host.channel.rolesWaiting != nil && host.channel.sent.contains("plugins.list") }
    switch change {
    case "list":
      host.channel.plugins = [held]
      await plugins.load()
      #expect(plugins.plugin(item.id)?.held?.revision == "new")
    case "keep": plugins.keep(try held.decode())
    default: plugins.drop(item.id)
    }
    host.channel.rolesWaiting?.resume()
    await old.value
    if change == "drop" {
      #expect(plugins.plugin(item.id) == nil)
    } else {
      #expect(plugins.plugin(item.id)?.held?.revision == "new")
    }
    #expect((plugins.plugin("other") != nil) == (change != "list"))
    if change == "list" {
      host.channel.release()
      try await waitFor { !fleet.updating }
      #expect(!host.channel.sent.contains("plugins.applyUpdate"))
      #expect(plugins.plugin(item.id)?.held?.revision == "new")
    }
    // A fresh list can clear a hold after rejection or report the approved revision.
    host.channel.plugins = [initial]
    await plugins.load()
    #expect(plugins.plugin(item.id) == item)
    plugins.keep(try held.decode())
    host.channel.plugins = [installed(extra: ["revision": "2"])]
    let batch = MarketFleet.Batch(model: host.model, expectedAccountRevision: host.model.accountRevision) { true }
    await plugins.load(batch: batch)
    #expect(plugins.plugin(item.id)?.revision == "2")
    #expect(plugins.plugin(item.id)?.held == nil)
    host.channel.plugins = []
    await plugins.load()
    #expect(plugins.installed.isEmpty)
  }

  @Test func checkingOnePluginDoesNotMaskAnotherPluginsPendingHold() async throws {
    let host = HostModel("First")
    let plugins = host.model.kettuPlugins
    let first: InstalledYuyuPlugin = try installed().decode()
    let other = installed(extra: ["id": "other"])
    plugins.keep(first)
    plugins.keep(try other.decode())
    host.channel.otherPlugin = other
    host.channel.pause = "plugins.checkUpdates"
    let check = Task { await host.model.checkPluginUpdate(first, announce: false) }
    try await waitFor { host.channel.waiting != nil }

    // The newer list has arrived but cannot publish until the roles request finishes.
    let held = installed(extra: [
      "id": "other", "held": ["version": "2", "revision": "new", "script": false, "permissions": [], "foundAt": 1],
    ])
    host.channel.plugins = [installed(), held]
    host.channel.pauseRoles = true
    let refresh = Task { await plugins.load() }
    try await waitFor { host.channel.rolesWaiting != nil && host.channel.sent.contains("plugins.list") }
    host.channel.release()
    _ = await check.value
    host.channel.rolesWaiting?.resume()
    await refresh.value
    #expect(plugins.plugin(first.id)?.revision == "2")
    #expect(plugins.plugin("other")?.held?.revision == "new")
  }

  @Test(arguments: [false, true])
  func ordinarySkillWithSameVersionCountsOnlyChangedFiles(_ changed: Bool) async throws {
    let host = HostModel("First")
    try host.model.installSkill("one", source: "github")
    host.channel.changeFiles = changed
    let before = await host.model.loadSkillFiles(id: "one", kind: "installed")
    #expect(before?.skillMd == "old")
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { !fleet.updating }
    let after = await host.model.loadSkillFiles(id: "one", kind: "installed")
    #expect(after?.skillMd == (changed ? "new" : "old"))
    if changed {
      let done = MarketUpdateBatchSummary(updated: 1, needsConfirmation: 0, failed: 0)
      #expect(host.model.toast?.text == "First · \(host.model.updateAllMessage(for: done))")
    } else {
      #expect(host.model.toast == nil)
    }
    #expect(host.channel.sent.contains("market.addSkill"))
    #expect(!host.channel.sent.contains("market.reloadSkill"))
  }

  @Test(arguments: [false, true])
  func subscribedSkillWaitsForFreshSettingsBeforeSaving(readFails: Bool) async throws {
    let host = HostModel("First")
    let model = host.model
    try model.installSkill("one", source: "github")
    let cached = model.kept
    host.channel.pause = "market.checkSkillUpdates"
    let subscription = Task { await model.followSettings() }
    defer {
      host.channel.release()
      host.events.continuation.finish()
    }
    try await waitFor { host.channel.waiting != nil }
    let latest = try host.channel.changedSkill()
    host.channel.skill = .object(latest)
    let expected: MarketSkill = try host.channel.skill.decode()
    host.channel.failSettingsRead = readFails
    host.events.continuation.yield(.event(settingsChanged([host.channel.skill])))
    #expect(model.isFollowingKept && model.kept == cached)

    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { !fleet.updating }
    #expect(model.busy.isEmpty)
    let requests = host.channel.sent.filter { ["settings.get", "market.addSkill", "settings.update"].contains($0) }
    let reads = ["settings.get", "market.addSkill", "settings.get"]
    #expect(requests == (readFails ? reads : reads + ["settings.update"]))
    if readFails {
      #expect(host.channel.saved == nil)
      #expect(model.kept == cached)
      let failure = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 0, failed: 1)
      #expect(model.toast?.text == "First · \(model.updateAllMessage(for: failure))")
      #expect(model.toast?.ok == false)
    } else {
      let saved = try #require(host.channel.saved)
      for key in ["on", "agents", "projects", "displayName"] {
        #expect(saved[key] == latest[key])
      }
      #expect(model.keptSkill("one") == expected)
    }
    host.channel.release()
    host.events.continuation.finish()
    await subscription.value
    #expect(model.keptSkill("one") == expected)
  }

  @Test(arguments: ["preferences", "notification", "removed", "replaced", "source", "upgraded", "account", "page"])
  func ordinarySkillUsesTheRegistrationAtSaveTime(_ change: String) async throws {
    let host = HostModel("First")
    let model = host.model
    try model.installSkill("one")
    model.isFollowingKept = change != "preferences"
    host.channel.pause = "settings.get"
    let fleet = MarketFleet([host])
    let page = MarketFleet.UpdatePage()
    page.updateAll(fleet)
    try await waitFor { host.channel.waiting != nil || !fleet.updating }
    try #require(host.channel.waiting != nil)
    var latest = try host.channel.changedSkill()
    if change == "replaced" { latest["origin"] = "different" }
    if change == "source" { latest["source"] = "github" }
    if change == "upgraded" { latest["version"] = "3" }
    switch change {
    case "preferences": host.channel.skill = .object(latest)
    case "account": model.clearAccountData()
    case "page": page.invalidate()
    default:
      await model.take(settingsChanged(change == "removed" ? [] : [.object(latest)]))
    }
    let before = model.kept
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(model.busy.isEmpty)
    if change == "preferences" || change == "notification" {
      let saved = try #require(host.channel.saved)
      for key in ["on", "agents", "projects", "displayName"] {
        #expect(saved[key] == latest[key])
      }
      latest["version"] = "2"
      let expected: MarketSkill = try JSONValue.object(latest).decode()
      #expect(model.keptSkill("one") == expected)
    } else {
      #expect(!host.channel.sent.contains("settings.update"))
      #expect(model.kept == before)
      if change == "account" || change == "page" { #expect(model.toast == nil) }
    }
  }

  @Test func loginChangesWhilePluginWaitsItsTurn() async throws {
    let host = HostModel("First")
    let model = host.model
    let plugin: InstalledYuyuPlugin = try installed().decode()
    model.kettuPlugins.keep(plugin)
    let gate = AsyncStream.makeStream(of: Void.self)
    model.pluginTurns[plugin.id] = Task { for await _ in gate.stream {} }
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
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
    b.channel.pause = "market.addSkill"
    MarketFleet.UpdatePage().updateAll(fleet)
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
    model.kettuPlugins.keep(try installed().decode())
    host.channel.pause = method
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.keep(
      try installed(extra: [
        "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1]
      ]).decode())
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
    model.kettuPlugins.keep(try installed().decode())
    model.kettuPlugins.keep(try installed(extra: other).decode())
    host.channel.pause = "plugins.checkUpdates"
    host.channel.safeUpdate = false
    host.channel.otherPlugin = installed(extra: other)
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.keep(
      try installed(extra: [
        "id": "other", "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1],
      ]).decode())
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(host.channel.sent.filter { $0 == "plugins.checkUpdates" }.count == 1)
    #expect(!host.channel.sent.contains("plugins.applyUpdate"))
    #expect(model.kettuPlugins.plugin("other")?.held != nil)
    let held = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 1, failed: 0)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: held))")
  }

  @Test(arguments: ["plugins.checkUpdates", "plugins.applyUpdate"])
  func holdArrivingBeforeTimeoutCountsAsNeedsConfirmation(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    model.kettuPlugins.keep(try installed().decode())
    host.channel.pause = method
    host.channel.pluginError[method] = HostRequestError(code: "timeout", message: "The session request timed out.")
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.keep(
      try installed(extra: [
        "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1]
      ]).decode())
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(model.kettuPlugins.installed.first?.held != nil)
    let held = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 1, failed: 0)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: held))")
    #expect(model.toast?.ok == true)
  }

  @Test(arguments: ["plugins.checkUpdates", "plugins.applyUpdate"])
  func updateArrivingBeforeDisconnectCountsAsUpdated(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    model.kettuPlugins.keep(try installed().decode())
    host.channel.pause = method
    host.channel.pluginError[method] = HostRequestError(
      code: "host_restarted", message: "The connection to the host dropped.")
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.keep(try installed(extra: ["revision": "2"]).decode())
    host.channel.release()
    try await waitFor { !fleet.updating }
    #expect(model.kettuPlugins.installed.first?.revision == "2")
    let updated = MarketUpdateBatchSummary(updated: 1, needsConfirmation: 0, failed: 0)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: updated))")
    #expect(model.toast?.ok == true)
  }

  @Test(arguments: ["plugins.checkUpdates", "plugins.applyUpdate"])
  func timeoutWithoutStateChangeStillFails(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    model.kettuPlugins.keep(try installed().decode())
    host.channel.pluginError[method] = HostRequestError(code: "timeout", message: "The session request timed out.")
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { !fleet.updating }
    let failure = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 0, failed: 1)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: failure))")
    #expect(model.toast?.ok == false)
  }

  @Test(arguments: ["plugins.checkUpdates", "plugins.applyUpdate"])
  func explicitPluginRefusalStillFails(_ method: String) async throws {
    let host = HostModel("First")
    let model = host.model
    model.kettuPlugins.keep(try installed().decode())
    host.channel.pause = method
    host.channel.pluginError[method] = HostRequestError(code: "forbidden", message: "Forbidden")
    let fleet = MarketFleet([host])
    MarketFleet.UpdatePage().updateAll(fleet)
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.keep(
      try installed(extra: [
        "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1]
      ]).decode())
    host.channel.release()
    try await waitFor { !fleet.updating }
    let failure = MarketUpdateBatchSummary(updated: 0, needsConfirmation: 0, failed: 1)
    #expect(model.toast?.text == "First · \(model.updateAllMessage(for: failure))")
    #expect(model.toast?.ok == false)
  }

  @Test func singlePluginCheckResolvesUncertainErrorFromLatestState() async throws {
    let host = HostModel("First")
    let model = host.model
    let initial: InstalledYuyuPlugin = try installed().decode()
    model.kettuPlugins.keep(initial)
    host.channel.pause = "plugins.checkUpdates"
    host.channel.pluginError["plugins.checkUpdates"] = HostRequestError(
      code: "timeout", message: "The session request timed out.")
    let heldTask = Task { await model.checkPluginUpdate(initial) }
    try await waitFor { host.channel.waiting != nil }
    model.kettuPlugins.keep(
      try installed(extra: [
        "held": ["version": "2", "revision": "2", "script": false, "permissions": [], "foundAt": 1]
      ]).decode())
    host.channel.release()
    let heldOutcome = await heldTask.value
    #expect(heldOutcome == .needsConfirmation)
    #expect(model.toast?.ok == true)
    #expect(
      model.toast?.text == String(localized: "Release kit has an update that asks for more. Review it to update."))

    let host2 = HostModel("Second")
    let model2 = host2.model
    model2.kettuPlugins.keep(initial)
    host2.channel.pause = "plugins.applyUpdate"
    host2.channel.pluginError["plugins.applyUpdate"] = HostRequestError(
      code: "host_restarted", message: "The connection to the host dropped.")
    let updateTask = Task { await model2.checkPluginUpdate(initial) }
    try await waitFor { host2.channel.waiting != nil }
    var nextContents = try #require(contents.objectValue)
    nextContents["version"] = "2.0.0"
    model2.kettuPlugins.keep(try installed(extra: ["revision": "2", "contents": .object(nextContents)]).decode())
    host2.channel.release()
    let updateOutcome = await updateTask.value
    #expect(updateOutcome == .updated)
    #expect(model2.toast?.ok == true)
    #expect(model2.toast?.text == String(localized: "Release kit updated to 2.0.0."))

    let host3 = HostModel("Third")
    let model3 = host3.model
    model3.kettuPlugins.keep(initial)
    host3.channel.pluginError["plugins.checkUpdates"] = HostRequestError(code: "forbidden", message: "Forbidden")
    let refusedOutcome = await model3.checkPluginUpdate(initial)
    #expect(refusedOutcome == .failed)
    #expect(model3.toast?.ok == false)
  }
}

@MainActor final class MarketChannel: HostChannel {
  var pause: String?
  var waiting: CheckedContinuation<Void, Never>?
  var sent: [String] = []
  var skill: JSONValue = .null
  var saved: JSONValue?
  var changeFiles = false
  var failReload = false
  var pluginError: [String: HostRequestError] = [:]
  var failSettingsRead = false
  var safeUpdate = true
  var otherPlugin: JSONValue?
  var themeInstalls = 0
  var plugins: [JSONValue] = []
  var pauseRoles = false
  var rolesWaiting: CheckedContinuation<Void, Never>?

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func changedSkill() throws -> JSONObject {
    var latest = try #require(skill.objectValue)
    latest["on"] = false
    latest["agents"] = ["codex"]
    latest["projects"] = ["mode": "only", "paths": ["/new"]]
    latest["displayName"] = "Personal"
    return latest
  }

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
    if let error = pluginError[method] { throw error }
    switch method {
    case "plugins.list": return ["plugins": .array(plugins)]
    case "plugins.refs": return ["plugins": []]
    case "commands.list": return ["commands": []]
    case "roles.list":
      if pauseRoles {
        pauseRoles = false
        await withCheckedContinuation { rolesWaiting = $0 }
      }
      return ["roles": []]
    case "plugins.checkUpdates":
      let safe: JSONObject = ["availableUpdate": ["version": "2", "revision": "2", "sends": [], "foundAt": 1]]
      var list = [installed(extra: safeUpdate ? safe : [:])]
      if let otherPlugin { list.append(otherPlugin) }
      return ["plugins": .array(list)]
    case "plugins.applyUpdate": return installed(extra: ["revision": "2"])
    case "settings.get":
      if failSettingsRead { throw HostRequestError(code: "internal", message: "Offline") }
      return ["marketplace": ["mcp": [], "skills": [skill]]]
    case "settings.update":
      if case .array(let put)? = params["patch"]?["marketplace"]?["skillsEdit"]?["put"] { saved = put.first }
      return ["marketplace": ["mcp": [], "skills": [saved ?? .null]]]
    case "market.skillFiles":
      let text = changeFiles && sent.contains("market.addSkill") ? "new" : "old"
      return ["name": "same", "description": "", "skillMd": .string(text), "files": []]
    case "market.addSkill", "market.reloadSkill":
      if failReload { throw HostRequestError(code: "internal", message: "Offline") }
      if skill["source"] == "github" { return skill }
      var next = try #require(skill.objectValue)
      if params["source"]?["kind"] == "catalog" { next["id"] = params["source"]?["id"] }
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
  let events = AsyncStream.makeStream(of: HostUpdate.self)
  func updates() -> AsyncStream<HostUpdate> { events.stream }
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
  var skillFilesCache: [String: [String: SkillFilesResult]] = [:]
  var accountRevision = 0
  let canEditMarketplace = true
  var isFollowingKept = false
  var kettuPlugins: HostPlugins { HostPlugins.of(host) }
  var communityInstalled: CommunityInstalled? = CommunityInstalled(standings: [
    "abcdefghij": .listed(current: "2.0.0", versions: ["1.2.0", "2.0.0"], unlisted: false)
  ])
  init(host: HostModel) { self.host = host }
  static func of(_ host: HostModel) -> MarketplaceModel { host.model }
  func clearAccountData() { accountRevision += 1; communityInstalled = nil }
  func pluginName(_ plugin: InstalledYuyuPlugin) -> String { plugin.contents.title }
  func keptSkill(_ id: String) -> MarketSkill? { kept?.skills.first { $0.id == id } }

  func followSettings() async {
    isFollowingKept = true
    defer { isFollowingKept = false }
    await runKept()
  }

  func readKept() async {
    await loadKept()
    await checkSkillUpdates()
  }

  func take(_ event: JSONValue) async {
    if event["type"]?.stringValue == "settings.changed", let settings = event["settings"] {
      kept = try? MarketSettings(hostSettings: settings)
    }
  }

  func installSkill(_ id: String, source: String = "catalog") throws {
    let item: JSONValue = [
      "id": .string(id), "name": "same", "description": "", "source": .string(source), "origin": "origin",
      "version": "1.2.0", "on": true, "agents": "all", "displayName": "Custom",
      "projects": ["mode": "only", "paths": ["/work"]],
    ]
    host.channel.skill = item
    kept = MarketSettings(skills: (kept?.skills ?? []) + [try item.decode()])
    skillUpdates[id] = try JSONValue.object(["id": .string(id), "hasUpdate": true]).decode()
  }
}

extension WorkflowLocale { static var code: String { "en" } }
private func settingsChanged(_ skills: [JSONValue]) -> JSONValue {
  ["type": "settings.changed", "settings": ["marketplace": ["mcp": [], "skills": .array(skills)]]]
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
