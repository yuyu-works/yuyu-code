import Foundation
import YuyuKit

extension SessionModel {
  func canResumeBotWork(_ summary: SessionSummary) -> Bool {
    guard !host.isArchived(id), host.closing == nil, host.gaps[.sessions] != .whole,
      host.appIssue == nil, requests.isEmpty, waitingDecision == nil, dockRequest == nil
    else { return false }
    if let project = host.project(summary.projectPath), project.archivedAt != nil || project.missing { return false }
    // The Bot's computer can veto a stale work request, but only the execution host
    // advertises retry support and supplies the list of agents.
    if let app = host.app, let request = BotWorkApprovalContext.resolve(model: self, app: app).workRequest {
      guard request.sessionId == id, request.archivedAt == nil, request.supersededBy == nil,
        request.reassignedTo == nil, request.status == .failed
      else { return false }
    }
    return true
  }

  var botWorkTargets: [BotWorkRetry.Target] {
    guard let agentId, host.gaps[.agents] != .whole else { return [] }
    let now = Date.now.timeIntervalSince1970 * 1000
    let backup = summary?.lastTurn?.reason == .limit ? summary?.botWorkBackup : nil
    return host.agents.menuAgents.compactMap { agent in
      let model = host.agentOptions.first { $0.agentId == agent.id }?.config.first { $0.category == .model }
      let limits = host.planLimits(of: agent)
      let disabled = host.isOfficialDisabled(for: agent.id)
      if let backup, backup.agentId == agent.id,
        let target = BotWorkRetry.Target(
          agent: agent, current: agentId, custom: nil, officialDisabled: disabled,
          model: model, limits: limits, now: now, backup: backup)
      {
        return target
      }
      return BotWorkRetry.Target(
        agent: agent, current: agentId, custom: host.defaultProviderView(for: agent.id), officialDisabled: disabled,
        model: model, limits: limits, now: now)
    }
  }

  func showBotWorkRetryError(_ error: any Error) {
    switch error {
    case BotWorkRetry.Failure.changed:
      fail(String(localized: "This session changed. Check its latest status before trying again.", table: "Yuyu"))
      if host.state.isConnected { resync() }
    case BotWorkRetry.Failure.unavailable:
      fail(String(localized: "That account or agent is no longer available. Choose another one.", table: "Yuyu"))
    case BotWorkRetry.Failure.unconfirmed:
      fail(
        String(
          localized: "Couldn’t confirm whether work resumed. Check the session before trying again.", table: "Yuyu"))
      if host.state.isConnected { resync() }
    default:
      fail(
        host.words(for: error)
          ?? String(
            localized: "Couldn’t confirm whether work resumed. Check the session before trying again.", table: "Yuyu"))
    }
  }
}
