import SwiftUI
import YuyuKit

// What the Marketplace does with a computer's Kettu plugins: installing what the user confirmed
// and changing an installed one. Each says how it went in the page's toast.

extension MarketplaceModel {
  /// The key a plugin's busy state is kept under.
  static func pluginBusy(_ id: String) -> String { "plugin:\(id)" }

  func pluginName(_ plugin: InstalledYuyuPlugin) -> String {
    plugin.contents.shownTitle(locale: WorkflowLocale.code)
  }

  /// Uninstall confirmation copy, appending active memory layer fallback notice when applicable.
  static func uninstallMessage(for plugin: InstalledYuyuPlugin?) -> Text {
    let base = String(
      localized:
        "It leaves with everything it brought: its skills, MCP servers, commands, roles and Workflows."
    )
    guard let activeLayers = plugin?.activeMemoryLayers, !activeLayers.isEmpty else {
      return Text(verbatim: base)
    }
    let layers = MemoryText.formattedLayers(activeLayers)
    let notice = String(
      localized:
        "Currently providing \(layers) memory. Uninstalling will automatically switch those layers back to Kettu built-in (Markdown) without deleting your local files or remote data."
    )
    return Text(verbatim: "\(base)\n\n\(notice)")
  }

  /// Installs the package a plan held. Throws why it could not, which the consent shows.
  @discardableResult
  func installPlan(_ plan: PluginPlan, verified: Bool = false) async throws -> Bool {
    if !verified, !(await AppLock.mayAllow()) { return false }
    let plugin = try await host.client.installPlugin(token: plan.token)
    kettuPlugins.keep(plugin)
    await loadKept()
    await loadCommunityInstalled(refresh: true)
    show(String(localized: "\(pluginName(plugin)) is installed."))
    return true
  }

  /// Serializes mutations for the same plugin so responses never overwrite each other.
  private func runPluginSerial<T: Sendable>(_ id: String, _ work: @escaping @MainActor () async -> T) async -> T {
    let prior = pluginTurns[id]
    let task = Task { @MainActor () -> T in
      if let prior { await prior.value }
      return await work()
    }
    let marker = Task { _ = await task.value }
    pluginTurns[id] = marker
    let result = await task.value
    if pluginTurns[id] == marker { pluginTurns[id] = nil }
    return result
  }

  /// Runs one change of an installed plugin; a failure shows as a toast. Answers whether it held.
  @discardableResult
  private func changePlugin(
    _ plugin: InstalledYuyuPlugin, failure: (String, String) -> String,
    run: @escaping @MainActor () async throws -> InstalledYuyuPlugin
  ) async -> InstalledYuyuPlugin? {
    let key = Self.pluginBusy(plugin.id)
    guard !busy.contains(key) else { return nil }
    busy.insert(key)
    defer { busy.remove(key) }
    let name = pluginName(plugin)
    let outcome: Result<InstalledYuyuPlugin, Error> = await runPluginSerial(plugin.id) {
      do {
        let next = try await run()
        self.kettuPlugins.keep(next)
        return .success(next)
      } catch {
        return .failure(error)
      }
    }
    switch outcome {
    case .success(let next):
      return next
    case .failure(let error):
      show(failure(name, error.localizedDescription), ok: false)
      return nil
    }
  }

  func setPluginOn(_ plugin: InstalledYuyuPlugin, _ on: Bool) async {
    let client = host.client
    let next = await changePlugin(
      plugin,
      failure: { String(localized: "Couldn't change \($0): \($1)") },
      run: { try await client.setPluginEnabled(id: plugin.id, enabled: on) })
    if next != nil {
      await loadKept()
      if plugin.contents.memoryBackend != nil { Task { await HostMemory.of(host).load() } }
    }
  }

  /// 更新插件单个非敏感设置项，失败时抛出错误由表单提示。
  func setPluginSetting(_ plugin: InstalledYuyuPlugin, key: String, value: PluginSettingValue) async throws {
    let next = try await host.client.setPluginSetting(id: plugin.id, key: key, value: value)
    kettuPlugins.keep(next)
    if next.contents.memoryBackend != nil { Task { await HostMemory.of(host).load() } }
  }

  /// 更新或清空插件敏感密钥设置，原值仅加密传给宿主钥匙串存储。
  func setPluginSecret(_ plugin: InstalledYuyuPlugin, key: String, value: String?) async throws {
    let next = try await host.client.setPluginSecret(id: plugin.id, key: key, value: value)
    kettuPlugins.keep(next)
    if next.contents.memoryBackend != nil { Task { await HostMemory.of(host).load() } }
  }

  private static func channelQueueKey(_ pluginId: String, _ channel: String) -> String {
    "\(pluginId)\0\(channel)"
  }

  /// Effective notice kinds for a channel: the queued value while saving, else the stored list.
  func effectiveChannelKinds(for plugin: InstalledYuyuPlugin, channel: String) -> [String] {
    let stored = PluginSwitchQueue<[String]>.normalizeChannelKinds(
      kettuPlugins.plugin(plugin.id)?.channelKinds?[channel] ?? plugin.channelKinds?[channel] ?? [])
    return pluginChannelQueues[Self.channelQueueKey(plugin.id, channel)]?.effective(stored) ?? stored
  }

  /// Effective tool-agent assignment: the queued value while saving, else the stored choice.
  func effectiveToolAgents(for plugin: InstalledYuyuPlugin) -> MarketAgents {
    let stored = kettuPlugins.plugin(plugin.id)?.toolAgents ?? plugin.toolAgents ?? .all
    return pluginToolAgentQueues[plugin.id]?.effective(stored) ?? stored
  }

  func channelError(for pluginId: String, channel: String) -> String? {
    let queue = pluginChannelQueues[Self.channelQueueKey(pluginId, channel)]
    return queue?.uncertain == true ? queue?.error : nil
  }

  func toolAgentsError(for pluginId: String) -> String? {
    pluginToolAgentQueues[pluginId]?.error
  }

  func clearToolAgentsError(for pluginId: String) {
    if let queue = pluginToolAgentQueues[pluginId], !queue.running, !queue.uncertain {
      pluginToolAgentQueues[pluginId] = nil
    }
  }

  func toolAgentsDrawerOpened(for pluginId: String) {
    openToolAgentsDrawers.insert(pluginId)
    clearToolAgentsError(for: pluginId)
  }

  func toolAgentsDrawerClosed(for pluginId: String) {
    openToolAgentsDrawers.remove(pluginId)
    clearToolAgentsError(for: pluginId)
  }

  private func readPluginAfterFailure(_ id: String) async -> InstalledYuyuPlugin? {
    await runPluginSerial(id) {
      guard let plugin = try? await self.host.client.plugins().first(where: { $0.id == id }),
        self.kettuPlugins.plugin(id) != nil
      else { return nil }
      self.kettuPlugins.keep(plugin)
      return plugin
    }
  }

  private func missingPluginReceipt(_ error: Error) -> Bool {
    guard let request = error as? HostRequestError else { return true }
    return request.code == "offline" || PendingSend.mayHaveArrived(request)
  }

  /// 更新插件某个通知渠道订阅的系统事件种类列表；连续点击时按顺序合并提交，失败时退回已确认状态。
  func setPluginChannelKinds(_ plugin: InstalledYuyuPlugin, channel: String, kinds: [String]) async {
    let queueKey = Self.channelQueueKey(plugin.id, channel)
    let pluginId = plugin.id
    let name = pluginName(plugin)
    let stored = PluginSwitchQueue<[String]>.normalizeChannelKinds(
      kettuPlugins.plugin(pluginId)?.channelKinds?[channel] ?? plugin.channelKinds?[channel] ?? [])
    let normalized = PluginSwitchQueue<[String]>.normalizeChannelKinds(kinds)
    var queue = pluginChannelQueues[queueKey] ?? PluginSwitchQueue<[String]>()
    let shouldStart = queue.enqueue(stored: stored, next: normalized)
    pluginChannelQueues[queueKey] = queue
    guard shouldStart else { return }

    let client = host.client
    var failure: String?
    while true {
      let step = pluginChannelQueues[queueKey]?.nextStep() ?? .done
      switch step {
      case .settled:
        failure = nil
        pluginChannelQueues[queueKey]?.finish(error: nil)
        pluginChannelQueues[queueKey] = nil
        return
      case .done:
        pluginChannelQueues[queueKey]?.finish(error: failure)
        if let failure {
          show(failure, ok: false)
        } else {
          pluginChannelQueues[queueKey] = nil
        }
        return
      case .send(let target):
        let outcome: Result<InstalledYuyuPlugin?, Error> = await runPluginSerial(pluginId) {
          guard self.kettuPlugins.plugin(pluginId) != nil else { return .success(nil) }
          do {
            let updated = try await client.setPluginChannelKinds(id: pluginId, channel: channel, kinds: target)
            self.kettuPlugins.keep(updated)
            return .success(updated)
          } catch {
            return .failure(error)
          }
        }
        switch outcome {
        case .success(.some):
          pluginChannelQueues[queueKey]?.markSaved(target)
          failure = nil
        case .success(nil):
          pluginChannelQueues[queueKey]?.finish(error: nil)
          pluginChannelQueues[queueKey] = nil
          return
        case .failure(let error):
          let message = String(localized: "Couldn't update notifications for \(name): \(error.localizedDescription)")
          failure = message
          if missingPluginReceipt(error) { pluginChannelQueues[queueKey]?.markUncertain(message) }
          if pluginChannelQueues[queueKey]?.needsReadBack == true, let plugin = await readPluginAfterFailure(pluginId) {
            pluginChannelQueues[queueKey]?.readBack(
              PluginSwitchQueue<[String]>.normalizeChannelKinds(plugin.channelKinds?[channel] ?? []))
            failure = pluginChannelQueues[queueKey]?.error
          }
        }
      }
    }
  }

  /// 更新插件提供的工具分配给哪些 Agent；连续点击时按顺序合并提交，失败时退回已确认状态并在抽屉内显示原因。
  func setPluginToolAgents(_ plugin: InstalledYuyuPlugin, agents: MarketAgents) async {
    let pluginId = plugin.id
    let name = pluginName(plugin)
    let stored = kettuPlugins.plugin(pluginId)?.toolAgents ?? plugin.toolAgents ?? .all
    var queue = pluginToolAgentQueues[pluginId] ?? PluginSwitchQueue<MarketAgents>()
    let shouldStart = queue.enqueue(stored: stored, next: agents)
    pluginToolAgentQueues[pluginId] = queue
    guard shouldStart else { return }

    let client = host.client
    var failure: String?
    while true {
      let step = pluginToolAgentQueues[pluginId]?.nextStep() ?? .done
      switch step {
      case .settled:
        failure = nil
        pluginToolAgentQueues[pluginId]?.finish(error: nil)
        pluginToolAgentQueues[pluginId] = nil
        return
      case .done:
        let keepingError = openToolAgentsDrawers.contains(pluginId)
        let toastFailure = pluginToolAgentQueues[pluginId]?.finish(error: failure, keepingErrorInQueue: keepingError)
        if (!keepingError || failure == nil) && pluginToolAgentQueues[pluginId]?.uncertain != true {
          pluginToolAgentQueues[pluginId] = nil
        }
        if let toastFailure { show(toastFailure, ok: false) }
        return
      case .send(let target):
        let outcome: Result<InstalledYuyuPlugin?, Error> = await runPluginSerial(pluginId) {
          guard self.kettuPlugins.plugin(pluginId) != nil else { return .success(nil) }
          do {
            let updated = try await client.setPluginToolAgents(id: pluginId, agents: target)
            self.kettuPlugins.keep(updated)
            return .success(updated)
          } catch {
            return .failure(error)
          }
        }
        switch outcome {
        case .success(.some):
          pluginToolAgentQueues[pluginId]?.markSaved(target)
          failure = nil
        case .success(nil):
          pluginToolAgentQueues[pluginId]?.finish(error: nil)
          pluginToolAgentQueues[pluginId] = nil
          return
        case .failure(let error):
          let message = String(localized: "Couldn't update tool agents for \(name): \(error.localizedDescription)")
          failure = message
          if missingPluginReceipt(error) { pluginToolAgentQueues[pluginId]?.markUncertain(message) }
          if pluginToolAgentQueues[pluginId]?.needsReadBack == true, let plugin = await readPluginAfterFailure(pluginId)
          {
            pluginToolAgentQueues[pluginId]?.readBack(plugin.toolAgents ?? .all)
            failure = pluginToolAgentQueues[pluginId]?.error
          }
        }
      }
    }
  }

  /// 重新加载本地开发插件目录。
  func reloadPlugin(_ plugin: InstalledYuyuPlugin) async {
    let client = host.client
    let next = await changePlugin(
      plugin,
      failure: { String(localized: "Couldn't reload \($0): \($1)") },
      run: { try await client.reloadPlugin(id: plugin.id) })
    if let next {
      await loadKept()
      show(String(localized: "Reloaded \(pluginName(next))."))
    }
  }

  /// Looks for a newer version of one plugin, and applies a recorded safe update when host auto-update is off.
  @discardableResult
  func checkPluginUpdate(
    _ plugin: InstalledYuyuPlugin, announce: Bool = true, batch: MarketFleet.Batch? = nil
  ) async -> MarketUpdateOutcome {
    let key = Self.pluginBusy(plugin.id)
    guard !busy.contains(key) else { return .noUpdate }
    busy.insert(key)
    defer { busy.remove(key) }
    let name = pluginName(plugin)
    let client = host.client
    struct CheckResult: Sendable {
      let plugin: InstalledYuyuPlugin?
      let outcome: MarketUpdateOutcome
    }
    let outcome: Result<CheckResult, Error> =
      await runPluginSerial(plugin.id) {
        @MainActor func resolveUncertain(_ error: Error) -> Result<CheckResult, Error> {
          guard batch?.current != false, PendingSend.mayHaveArrived(error) else { return .failure(error) }
          let latest = self.kettuPlugins.plugin(plugin.id)
          let resolved = MarketUpdateOutcome.forPluginUpdate(before: plugin, after: latest)
          if resolved == .needsConfirmation || resolved == .updated {
            return .success(CheckResult(plugin: latest, outcome: resolved))
          }
          return .failure(error)
        }
        do {
          guard batch?.current != false else { throw CancellationError() }
          if batch != nil, let latest = self.kettuPlugins.plugin(plugin.id), latest.held != nil {
            return .success(CheckResult(plugin: latest, outcome: .needsConfirmation))
          }
          let found = try await client.checkPluginUpdates(id: plugin.id)
          guard batch?.current != false else { throw CancellationError() }
          if batch != nil, let latest = self.kettuPlugins.plugin(plugin.id), latest.held != nil {
            return .success(CheckResult(plugin: latest, outcome: .needsConfirmation))
          }
          // A single-ID check returns a full list. Other rows may predate a pending refresh.
          let checked = found.first { $0.id == plugin.id }
          if let checked { self.kettuPlugins.keep(checked) }
          let first = MarketUpdateOutcome.forPluginUpdate(before: plugin, after: checked)
          guard first == .noUpdate, checked?.availableUpdate != nil else {
            return .success(CheckResult(plugin: checked, outcome: first))
          }
          do {
            // Apply only a safe update recorded by checkUpdates; never pass an approval token here.
            guard batch?.current != false else { throw CancellationError() }
            let applied = try await client.applyPluginUpdate(id: plugin.id)
            guard batch?.current != false else { throw CancellationError() }
            if batch != nil, let latest = self.kettuPlugins.plugin(plugin.id), latest.held != nil {
              return .success(CheckResult(plugin: latest, outcome: .needsConfirmation))
            }
            self.kettuPlugins.keep(applied)
            return .success(
              CheckResult(plugin: applied, outcome: MarketUpdateOutcome.forPluginUpdate(before: plugin, after: applied))
            )
          } catch let error as HostRequestError where error.code == "conflict" || error.code == "restricted" {
            guard batch?.current != false else { throw CancellationError() }
            await self.kettuPlugins.load(batch: batch)
            guard batch?.current != false else { throw CancellationError() }
            let latest = self.kettuPlugins.plugin(plugin.id)
            let resolved = MarketUpdateOutcome.forPluginUpdate(before: plugin, after: latest)
            if resolved == .needsConfirmation || resolved == .updated {
              return .success(CheckResult(plugin: latest, outcome: resolved))
            }
            return .failure(error)
          } catch {
            return resolveUncertain(error)
          }
        } catch {
          return resolveUncertain(error)
        }
      }
    do {
      guard batch?.current != false else { return .failed }
      let checkedResult = try outcome.get()
      let now = checkedResult.plugin
      let result = checkedResult.outcome
      if let error = now?.updateError {
        if announce { show(String(localized: "Couldn't check \(name) for an update: \(error)"), ok: false) }
      } else if now?.held?.requiresDesktopUpdate == true {
        if announce { show(yuyuText("Update on your computer.")) }
      } else if now?.held != nil {
        if announce { show(String(localized: "\(name) has an update that asks for more. Review it to update.")) }
      } else if result == .updated, let now {
        if announce { show(String(localized: "\(name) updated to \(now.contents.version ?? "").")) }
        await loadKept(batch: batch)
      } else {
        if announce { show(String(localized: "\(name) is up to date.")) }
      }
      await loadCommunityInstalled(refresh: true, batch: batch)
      return result
    } catch {
      if announce {
        show(String(localized: "Couldn't check \(name) for an update: \(error.localizedDescription)"), ok: false)
      }
      return .failed
    }
  }

  /// Installs the update the user agreed to. Throws why it could not, which the card shows.
  @discardableResult
  func applyHeldUpdate(
    _ plugin: InstalledYuyuPlugin, confirm: (@MainActor () async -> Bool)? = nil,
    stillPresented: @escaping @MainActor () -> Bool = { true }
  ) async throws -> Bool {
    guard let held = plugin.held, !held.requiresDesktopUpdate else { return false }
    let authorize: @MainActor () async -> Bool = confirm ?? { await AppLock.mayAllow() }
    guard let next = try await resolveHeldUpdate(plugin, authorize: authorize, stillPresented: stillPresented)
    else { return false }
    await loadKept()
    await loadCommunityInstalled(refresh: true)
    show(String(localized: "\(pluginName(next)) updated to \(next.contents.version ?? "")."))
    return true
  }

  /// Both toolbar buttons refer to the package on screen, even after waiting behind another mutation.
  private func resolveHeldUpdate(
    _ plugin: InstalledYuyuPlugin, authorize: (@MainActor () async -> Bool)?,
    stillPresented: @escaping @MainActor () -> Bool
  ) async throws -> InstalledYuyuPlugin? {
    guard let app = host.app, plugin.held != nil else { return nil }
    let owner = app.account.signedInId.value
    let connection = host.welcomeGeneration
    let client = host.client
    let outcome: Result<InstalledYuyuPlugin?, Error> = await runPluginSerial(plugin.id) {
      @MainActor func current() -> Bool {
        !Task.isCancelled && stillPresented() && !app.lock.locked && app.host(self.host.id) === self.host
          && app.account.signedInId.value == owner && self.host.state.isConnected && !self.host.wasRemoved
          && self.host.welcomeGeneration == connection
          && plugin.matchesReviewedUpdate(self.kettuPlugins.plugin(plugin.id))
      }
      guard current() else { return .success(nil) }
      if let authorize {
        guard plugin.held?.requiresDesktopUpdate == false else { return .success(nil) }
        let allowed = await authorize()
        guard allowed, current() else { return .success(nil) }
      }
      do {
        let installed = try await client.plugins().filter { $0.id == plugin.id }
        guard current() else { return .success(nil) }
        guard installed.count == 1, installed[0].matchesReviewedUpdate(plugin) else {
          await self.kettuPlugins.load()
          return .success(nil)
        }
        let next: InstalledYuyuPlugin
        if authorize != nil {
          next = try await client.applyPluginUpdate(id: plugin.id, updateToken: plugin.held?.updateToken)
        } else {
          next = try await client.declinePluginUpdate(id: plugin.id)
        }
        // A newer host event can arrive before the reply.
        if current() { self.kettuPlugins.keep(next) }
        return .success(next)
      } catch {
        if current() { await self.kettuPlugins.load() }
        return .failure(error)
      }
    }
    guard app.host(host.id) === host, app.account.signedInId.value == owner, !host.wasRemoved,
      host.welcomeGeneration == connection
    else { return nil }
    return try outcome.get()
  }

  func declineHeldUpdate(
    _ plugin: InstalledYuyuPlugin, stillPresented: @escaping @MainActor () -> Bool
  ) async throws -> Bool {
    try await resolveHeldUpdate(plugin, authorize: nil, stillPresented: stillPresented) != nil
  }

  func rollBackPlugin(_ plugin: InstalledYuyuPlugin) async {
    let client = host.client
    let next = await changePlugin(
      plugin,
      failure: { String(localized: "Couldn't roll \($0) back: \($1)") },
      run: { try await client.rollBackPlugin(id: plugin.id) })
    if let next {
      await loadKept()
      show(String(localized: "\(pluginName(next)) rolled back to \(next.contents.version ?? "")."))
    }
  }

  /// Removes a plugin with everything it brought.
  func uninstallPlugin(_ plugin: InstalledYuyuPlugin) async {
    let key = Self.pluginBusy(plugin.id)
    guard !busy.contains(key) else { return }
    busy.insert(key)
    defer { busy.remove(key) }
    let client = host.client
    let outcome: Result<Void, Error> = await runPluginSerial(plugin.id) {
      do {
        try await client.uninstallPlugin(id: plugin.id)
        self.kettuPlugins.drop(plugin.id)
        return .success(())
      } catch {
        return .failure(error)
      }
    }
    do {
      try outcome.get()
      await loadKept()
      await loadCommunityInstalled(refresh: true)
      if plugin.contents.memoryBackend != nil || plugin.activeMemoryLayers?.isEmpty == false {
        Task { await HostMemory.of(host).load() }
      }
      show(String(localized: "\(pluginName(plugin)) is uninstalled."))
    } catch {
      show(String(localized: "Couldn't uninstall \(pluginName(plugin)): \(error.localizedDescription)"), ok: false)
    }
  }
}
