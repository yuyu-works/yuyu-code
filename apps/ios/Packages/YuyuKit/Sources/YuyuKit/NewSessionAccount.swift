import CryptoKit
import Foundation

extension AgentStatus {
  public var registrationLabel: String { "\(name) · \(id)" }
  public var subscriptionLabel: String { "\(account?.email ?? name) · \(id)" }

  /// Keep older logins comparable without putting an email in the draft or share inbox.
  public var sessionLoginID: String? {
    if let id = account?.id, !id.isEmpty { return id }
    let email = account?.email?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let label = account?.label.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let fallback = label.isEmpty ? name : label
    guard !email.isEmpty || !fallback.isEmpty else { return nil }
    let login = email.isEmpty ? "name:" + fallback : "email:" + email
    return "legacy:" + Data(SHA256.hash(data: Data((id + "\n" + login).utf8))).base64EncodedString()
  }

  /// Removing an added Codex registration requires a login or an explicit signed-out state.
  public var removalLoginID: String? {
    guard id.hasPrefix("codex~") else { return sessionLoginID }
    guard let account else { return nil }
    if account.kind == "none" {
      guard signIn == "required", account.id == nil, account.email == nil else { return nil }
      return "signed-out:\(id)"
    }
    guard account.kind == "account", signIn != "unknown", signIn != "required" else { return nil }
    if let login = account.id, !login.isEmpty {
      guard !login.hasPrefix("signed-out:"), !login.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
      return login
    }
    guard let email = account.email, !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return sessionLoginID
  }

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

/// A saved pick must match the registration and its login, even after a restart.
public struct NewSessionChoice: Sendable, Equatable {
  public let id: String
  public let accountID: String?
  private let picked: AgentStatus?

  public init(_ status: AgentStatus) {
    id = status.id
    accountID = status.sessionLoginID
    picked = status
  }

  public init(id: String, accountID: String?) {
    self.id = id
    self.accountID = accountID
    picked = nil
  }

  fileprivate func matches(_ status: AgentStatus) -> Bool {
    guard status.id == id, status.registered != false else { return false }
    if let picked {
      if picked.sameRegistration(as: status) { return true }
      guard picked.account?.id == nil, status.account?.id == nil, picked.signIn == status.signIn,
        picked.configDir == status.configDir
      else { return false }
    }
    guard let accountID, !accountID.isEmpty else { return false }
    return status.sessionLoginID == accountID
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

  public init?(
    agents: [AgentStatus], settings: HostSettings?, last: String?, explicit: NewSessionChoice? = nil,
    waiting: Bool = false, requiresChoice: Bool = false, previousAutomatic: NewSessionChoice? = nil
  ) {
    guard !waiting else { return nil }
    let menu = agents.menuAgents.filter { settings?.disabledAgents.contains($0.id) != true }
    if let explicit {
      guard menu.contains(where: explicit.matches) else { return nil }
      id = explicit.id
      return
    }
    guard let first = menu.first else { return nil }
    if requiresChoice {
      guard menu.count == 1, first.registered == true, first.eligibleForDefault,
        previousAutomatic?.matches(first) != false
      else { return nil }
    }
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
  case useLast
  case disabled(String, Bool)
  case remove(String)
  case disableGroup([String])

  public func accepts(_ targets: [AgentStatus], in agents: [AgentStatus]) -> Bool {
    if case .remove(let id) = self, id.hasPrefix("codex~") {
      guard targets.count == 1, targets.first?.id == id, targets.first?.removalLoginID != nil,
        agents.first(where: { $0.id == id })?.canVerifyLogin == true else { return false }
    }
    if case .use(let id) = self, let id {
      guard targets.count == 1, targets.first?.id == id,
        agents.contains(where: { $0.id == id && $0.eligibleForDefault }) else { return false }
    }
    return targets.allSatisfy { target in agents.contains { target.sameRegistration(as: $0) } }
  }

  public func matches(_ settings: HostSettings) -> Bool {
    switch self {
    case .disableGroup(let ids): ids.allSatisfy(settings.disabledAgents.contains)
    case .use(let id):
      settings.general.supportsDefaultAgent && settings.general.defaultAgent == id
        && (id != nil || settings.general.defaultAgentUnset != "last")
    case .useLast:
      settings.general.supportsDefaultAgent && settings.general.defaultAgent == nil
        && settings.general.defaultAgentUnset == "last"
    case .disabled(let id, let off): settings.disabledAgents.contains(id) == off
    case .remove(let id): settings.general.defaultAgent != id && !settings.disabledAgents.contains(id)
    }
  }
}

extension HostClient {
  public func sessionSettingsRead() async -> (
    snapshot: (cloudEnabled: Bool, agentOrder: [String], settings: HostSettings?)?, unsupported: Bool
  ) {
    do {
      return (try await cloudAndAgentOrder(), false)
    } catch {
      return (nil, (error as? HostRequestError)?.isUnsupportedMethod == true)
    }
  }

  public func changeAccount(
    _ change: AccountChange, stillCurrent: @MainActor @Sendable () -> Bool = { true },
    from current: HostSettings, expectedLoginId: String? = nil,
    onRemoved: @MainActor @Sendable (String) -> Void = { _ in }
  ) async throws -> HostSettings {
    let next: HostSettings
    switch change {
    case .use(let id):
      guard current.general.supportsDefaultAgent else {
        throw HostRequestError(code: "unknown_method", message: ShownLanguage.localized("Update on your computer.", table: "Yuyu"))
      }
      let unset = (id == nil && current.general.supportsLastUsedDefaultAgent) ? "ask" : nil
      next = try await updateHostSettings(HostSettingsPatch().defaultAgent(id, unset: unset))
    case .useLast:
      guard current.general.supportsDefaultAgent, current.general.supportsLastUsedDefaultAgent else {
        throw HostRequestError(code: "unknown_method", message: ShownLanguage.localized("Update on your computer.", table: "Yuyu"))
      }
      next = try await updateHostSettings(HostSettingsPatch().defaultAgent(nil, unset: "last"))
    case .disableGroup, .disabled:
      var disabled = try await hostSettings().disabledAgents
      guard await stillCurrent() else {
        throw HostRequestError(code: "stale", message: ShownLanguage.localized("Try again"))
      }
      var targets: [String] = []
      if case .disabled(let id, let off) = change {
        targets = [id]
        disabled.removeAll { $0 == id }
        if off { disabled.append(id) }
      } else if case .disableGroup(let ids) = change {
        targets = ids
        for id in ids where !disabled.contains(id) { disabled.append(id) }
      }
      next = try await updateHostSettings(HostSettingsPatch().disabledAgents(disabled), disabledAgentIds: targets)
    case .remove(let id):
      try await removeAgent(id, trash: false, expectedLoginId: expectedLoginId)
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
  public private(set) var requiresChoice = false
  public private(set) var value: HostSettings?

  public init() {}

  public mutating func disconnected() {
    revision += 1
    value = nil
    waiting = true
    requiresChoice = false
  }

  @discardableResult
  public mutating func accept(_ settings: HostSettings?, askedAt: Int? = nil, unsupported: Bool = false) -> Bool {
    guard askedAt == nil || revision == askedAt else { return false }
    waiting = false
    requiresChoice = settings == nil && value == nil && !unsupported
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
    fileprivate let unsupported: Bool
  }

  public func readAfterResume(on client: HostClient, connection: Int) async -> Resume? {
    guard waiting || requiresChoice else { return nil }
    do {
      let settings = try await client.hostSettings()
      return Resume(revision: revision, connection: connection, settings: settings, unsupported: false)
    } catch {
      return Resume(
        revision: revision, connection: connection, settings: nil,
        unsupported: (error as? HostRequestError)?.isUnsupportedMethod == true)
    }
  }

  public mutating func finish(_ read: Resume, connection: Int) -> Bool {
    guard connection == read.connection else { return false }
    return accept(read.settings, askedAt: read.revision, unsupported: read.unsupported)
  }
}
