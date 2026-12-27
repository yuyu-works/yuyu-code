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

  /// Runs one change of an installed plugin; a failure shows as a toast. Answers whether it held.
  @discardableResult
  private func changePlugin(
    _ plugin: InstalledYuyuPlugin, failure: (String, String) -> String,
    run: () async throws -> InstalledYuyuPlugin
  ) async -> InstalledYuyuPlugin? {
    let key = Self.pluginBusy(plugin.id)
    guard !busy.contains(key) else { return nil }
    busy.insert(key)
    defer { busy.remove(key) }
    do {
      let next = try await run()
      kettuPlugins.keep(next)
      return next
    } catch {
      show(failure(pluginName(plugin), error.localizedDescription), ok: false)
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

  /// 更新插件某个通知渠道订阅的系统事件种类列表。
  func setPluginChannelKinds(_ plugin: InstalledYuyuPlugin, channel: String, kinds: [String]) async {
    let client = host.client
    _ = await changePlugin(
      plugin,
      failure: { String(localized: "Couldn't update notifications for \($0): \($1)") },
      run: { try await client.setPluginChannelKinds(id: plugin.id, channel: channel, kinds: kinds) })
  }

  /// 更新插件提供的工具分配给哪些 Agent。
  func setPluginToolAgents(_ plugin: InstalledYuyuPlugin, agents: MarketAgents) async {
    let client = host.client
    _ = await changePlugin(
      plugin,
      failure: { String(localized: "Couldn't update tool agents for \($0): \($1)") },
      run: { try await client.setPluginToolAgents(id: plugin.id, agents: agents) })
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

  /// Looks for a newer version of one plugin and says what it found.
  func checkPluginUpdate(_ plugin: InstalledYuyuPlugin) async {
    let key = Self.pluginBusy(plugin.id)
    guard !busy.contains(key) else { return }
    busy.insert(key)
    defer { busy.remove(key) }
    let name = pluginName(plugin)
    do {
      let found = try await host.client.checkPluginUpdates(id: plugin.id)
      for item in found { kettuPlugins.keep(item) }
      let now = found.first { $0.id == plugin.id }
      if let error = now?.updateError {
        show(String(localized: "Couldn't check \(name) for an update: \(error)"), ok: false)
      } else if now?.held?.requiresDesktopUpdate == true {
        show(yuyuText("Update on your computer."))
      } else if now?.held != nil {
        show(String(localized: "\(name) has an update that asks for more. Review it to update."))
      } else if let now, now.revision != plugin.revision {
        show(String(localized: "\(name) updated to \(now.contents.version ?? "")."))
        await loadKept()
      } else {
        show(String(localized: "\(name) is up to date."))
      }
      await loadCommunityInstalled(refresh: true)
    } catch {
      show(String(localized: "Couldn't check \(name) for an update: \(error.localizedDescription)"), ok: false)
    }
  }

  /// Installs the update the user agreed to. Throws why it could not, which the card shows.
  @discardableResult
  func applyHeldUpdate(_ plugin: InstalledYuyuPlugin, verified: Bool = false) async throws -> Bool {
    guard let held = plugin.held, !held.requiresDesktopUpdate else { return false }
    if !verified, !(await AppLock.mayAllow()) { return false }
    guard plugin.matchesReviewedUpdate(kettuPlugins.plugin(plugin.id)) else { return false }
    do {
      let next = try await host.client.applyPluginUpdate(id: plugin.id, updateToken: held.updateToken)
      kettuPlugins.keep(next)
      await loadKept()
      await loadCommunityInstalled(refresh: true)
      show(String(localized: "\(pluginName(next)) updated to \(next.contents.version ?? "")."))
      return true
    } catch {
      // The update may have grown since it was shown; read again so the card says so.
      await kettuPlugins.load()
      throw error
    }
  }

  func declineHeldUpdate(_ plugin: InstalledYuyuPlugin) async {
    let client = host.client
    await changePlugin(
      plugin,
      failure: { String(localized: "Couldn't change \($0): \($1)") },
      run: { try await client.declinePluginUpdate(id: plugin.id) })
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
    do {
      try await host.client.uninstallPlugin(id: plugin.id)
      kettuPlugins.drop(plugin.id)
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
