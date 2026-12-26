extension AgentStatus {
  public func sameRegistration(as status: AgentStatus) -> Bool {
    id == status.id && name == status.name && account == status.account && configDir == status.configDir
      && signIn == status.signIn && status.registered != false
  }

  public var eligibleForDefault: Bool {
    registered != false && disabled != true && hidden != true && uninstalled != true && canStart
      && (state == "ready" || state == "available") && cli?.installed?.problem?.kind != "too-old"
      && signIn != "required" && signIn != "expired" && credentialExpired != true && subscription?.stopped == nil
  }
}

extension HostSettings {
  public func sessionDefault(in agents: [AgentStatus]) -> String? {
    guard general.supportsDefaultAgent, let id = general.defaultAgent, !disabledAgents.contains(id),
      agents.contains(where: { $0.id == id && $0.eligibleForDefault })
    else { return nil }
    return id
  }
}

/// Resolve once for both preparation and the first send. An explicit choice belongs to this draft.
public struct NewSessionAccount: Sendable, Equatable {
  public let id: String

  public init?(agents: [AgentStatus], settings: HostSettings?, last: String?, explicit: String? = nil,
               waiting: Bool = false) {
    guard explicit != nil || !waiting else { return nil }
    let menu = agents.menuAgents.filter { settings?.disabledAgents.contains($0.id) != true }
    guard let first = menu.first else { return nil }
    id = menu.first { $0.id == explicit }?.id ?? settings?.sessionDefault(in: menu)
      ?? menu.first { $0.id == last }?.id ?? first.id
  }

  public func prepare(on client: HostClient, project: String?, options: [String: ConfigValue],
                      provider: SessionProviderArg?) async throws -> SessionSummary {
    try await client.prepareSession(agentId: id, projectPath: project, options: options, provider: provider)
  }

  public func preparedID(_ held: SessionSummary?) -> String? {
    held?.agentId == id ? held?.id : nil
  }
}

public enum AccountChange: Sendable {
  case use(String?)
  case disabled(String, Bool)
  case remove(String)
  case disableGroup([String])

  public func matches(_ settings: HostSettings) -> Bool {
    switch self {
    case .disableGroup(let ids): ids.allSatisfy(settings.disabledAgents.contains)
    case .use(let id): settings.general.supportsDefaultAgent && settings.general.defaultAgent == id
    case .disabled(let id, let off): settings.disabledAgents.contains(id) == off
    case .remove(let id): settings.general.defaultAgent != id && !settings.disabledAgents.contains(id)
    }
  }
}

extension HostClient {
  public func changeAccount(_ change: AccountChange, from current: HostSettings) async throws -> HostSettings {
    let next: HostSettings
    switch change {
    case .use(let id):
      guard current.general.supportsDefaultAgent else {
        throw HostRequestError(code: "unknown_method", message: ShownLanguage.localized("Update on your computer.", table: "Yuyu"))
      }
      next = try await updateHostSettings(HostSettingsPatch().defaultAgent(id))
    case .disableGroup(let ids):
      let extra = ids.filter { !current.disabledAgents.contains($0) }
      next = try await updateHostSettings(HostSettingsPatch().disabledAgents(current.disabledAgents + extra))
    case .disabled(let id, let off):
      var disabled = current.disabledAgents.filter { $0 != id }
      if off { disabled.append(id) }
      next = try await updateHostSettings(HostSettingsPatch().disabledAgents(disabled))
    case .remove(let id):
      try await removeAgent(id, trash: false)
      next = try await hostSettings()
    }
    guard change.matches(next) else {
      throw HostRequestError(code: "invalid_response", message: ShownLanguage.localized("Try again"))
    }
    return next
  }
}
