import Foundation

/// What trailing status card to show when a regular session could not start or signed out,
/// and which recovery buttons are currently offered.
public enum SessionStartFailure: Equatable, Sendable {
  case none
  case signedOut
  case failed(Failed)

  public struct Failed: Equatable, Sendable {
    public var message: String?
    public var detail: String?
    public var showRetry: Bool
    public var showStartOver: Bool

    public var usesFallbackMessage: Bool { message == nil }

    public init(message: String?, detail: String?, showRetry: Bool, showStartOver: Bool) {
      self.message = message
      self.detail = detail
      self.showRetry = showRetry
      self.showStartOver = showStartOver
    }
  }

  public static func resolve(
    status: SessionStatus,
    origin: SessionOrigin?,
    isBotWork: Bool,
    error: SessionError?,
    isOnline: Bool,
    isArchived: Bool,
    isProjectArchived: Bool = false,
    worktreeUnreadable: Bool,
    agentRemoved: Bool,
    hideAccountNames: Bool = false
  ) -> SessionStartFailure {
    if status == .authRequired {
      return .signedOut
    }
    guard status == .failed, origin != .subagent, origin != .botWork, !isBotWork else {
      return .none
    }
    let trimmedMessage = error?.message.trimmingCharacters(in: .whitespacesAndNewlines)
    let message = hideAccountNames ? nil : trimmedMessage.flatMap { $0.isEmpty ? nil : $0 }
    let trimmedDetail = error?.detail?.trimmingCharacters(in: .whitespacesAndNewlines)
    let detail = hideAccountNames ? nil : trimmedDetail.flatMap { $0.isEmpty ? nil : $0 }
    let canAct = isOnline && !isArchived && !isProjectArchived && !worktreeUnreadable && !agentRemoved
    return .failed(
      Failed(
        message: message,
        detail: detail,
        showRetry: canAct,
        showStartOver: canAct && error?.canStartOver == true
      ))
  }

  /// Resolves the agent name shown on a session start failure card:
  /// hides custom account labels behind the canonical harness name only when `hideAccountNames`
  /// is enabled; otherwise shows the registered agent's own name.
  public static func displayAgentName(
    agentId: String?,
    agents: [AgentStatus],
    hideAccountNames: Bool,
    fallbackAgentName: (String?) -> String
  ) -> String {
    if hideAccountNames {
      return AgentHarnessNaming.resolve(
        agentId: agentId, agents: agents, fallbackAgentName: fallbackAgentName)
    }
    return agents.first(where: { $0.id == agentId })?.name ?? fallbackAgentName(agentId)
  }
}
