extension AgentStatus {
  public func sameRegistration(as status: AgentStatus) -> Bool {
    id == status.id && name == status.name && account == status.account && configDir == status.configDir
      && signIn == status.signIn && status.registered != false
  }

  public var eligibleForDefault: Bool {
    registered != false && disabled != true && hidden != true && uninstalled != true && canStart
      && (state == "ready" || state == "available" || state == "starting") && cli?.installed?.problem?.kind != "too-old"
      && (officialDisabled != true || hasUsableProvider == true)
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

/// A registration can be reused. A fresh pick can also use the live status on older hosts,
/// but a saved draft needs a comparable workspace ID before it can resume.
public struct NewSessionChoice: Sendable, Equatable {
  public let id: String
  public let accountID: String?
  private let picked: AgentStatus?

  public init(_ status: AgentStatus) {
    id = status.id
    accountID = status.account?.id
    picked = status
  }

  public init(id: String, accountID: String?) {
    self.id = id
    self.accountID = accountID
    picked = nil
  }

  fileprivate func matches(_ status: AgentStatus) -> Bool {
    guard status.id == id, status.registered != false else { return false }
    if let picked { return picked.sameRegistration(as: status) }
    guard let accountID, !accountID.isEmpty else { return false }
    return status.account?.id == accountID
  }
}

extension SessionDraft {
  public var newSessionChoice: NewSessionChoice? {
    newSessionAgent.map { NewSessionChoice(id: $0, accountID: newSessionAccountID) }
  }
}

/// Resolve once for both preparation and the first send. An explicit choice belongs to this draft.
public struct NewSessionAccount: Sendable, Equatable {
  public let id: String

  public init?(agents: [AgentStatus], settings: HostSettings?, last: String?, explicit: NewSessionChoice? = nil,
               waiting: Bool = false) {
    guard !waiting else { return nil }
    let menu = agents.menuAgents.filter { settings?.disabledAgents.contains($0.id) != true }
    if let explicit {
      guard menu.contains(where: explicit.matches) else { return nil }
      id = explicit.id
      return
    }
    guard let first = menu.first else { return nil }
    id = settings?.sessionDefault(in: menu)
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

  public func accepts(_ targets: [AgentStatus], in agents: [AgentStatus]) -> Bool {
    if case .use(let id) = self, let id {
      guard targets.count == 1, targets.first?.id == id,
        agents.contains(where: { $0.id == id && $0.eligibleForDefault }) else { return false }
    }
    return targets.allSatisfy { target in agents.contains { target.sameRegistration(as: $0) } }
  }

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
  public func changeAccount(
    _ change: AccountChange, from current: HostSettings, onRemoved: @MainActor @Sendable (String) -> Void = { _ in }
  ) async throws -> HostSettings {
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
      // The removal stands even when the next read fails.
      await onRemoved(id)
      next = try await hostSettings()
    }
    guard change.matches(next) else {
      throw HostRequestError(code: "invalid_response", message: ShownLanguage.localized("Try again"))
    }
    return next
  }
}

/// A clean resume skips the full list reload. Its settings read must yield to pushes and newer connections.
public struct SessionAccountSettings: Sendable {
  public private(set) var revision = 0
  public private(set) var waiting = true
  public private(set) var value: HostSettings?

  public init() {}

  public mutating func disconnected() {
    revision += 1
    value = nil
    waiting = true
  }

  @discardableResult
  public mutating func accept(_ settings: HostSettings?, askedAt: Int? = nil) -> Bool {
    guard askedAt == nil || revision == askedAt else { return false }
    waiting = false
    if let settings {
      revision += 1
      value = settings
    }
    return true
  }

  public struct Resume: Sendable {
    fileprivate let revision: Int
    fileprivate let connection: Int
    fileprivate let settings: HostSettings?
  }

  public func readAfterResume(on client: HostClient, connection: Int) async -> Resume? {
    guard waiting else { return nil }
    return Resume(revision: revision, connection: connection, settings: try? await client.hostSettings())
  }

  public mutating func finish(_ read: Resume, connection: Int) -> Bool {
    guard connection == read.connection else { return false }
    return accept(read.settings, askedAt: read.revision)
  }
}
