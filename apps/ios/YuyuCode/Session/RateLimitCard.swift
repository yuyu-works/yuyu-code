import SwiftUI
import YuyuKit

/// Unified rate-limit card shown above the composer when the session's active agent/model window
/// is exhausted (`g3-session/limit.html` and `limit-reset.html`): red ring, window & account reset
/// time, scheduled auto-continue line with `Don't continue` (`sessions.cancelContinue`), `Use a reset…`
/// with confirmation alert (`agents.spendReset`), `Switch agent`, and `View usage`.
struct RateLimitCard: View {
  struct Resolved: Equatable {
    let window: String
    let label: String
    let account: String
    let resetsAt: Double?
  }

  let model: SessionModel
  let session: SessionView
  let resolved: Resolved

  @Environment(AppModel.self) private var app
  @State private var continuesAt: Double?
  @State private var cancellingContinue = false
  @State private var confirmingReset = false
  @State private var spendingReset = false
  @State private var spendRequestId = UUID()
  @State private var spendError: String?

  /// Resolves the exhausted plan window holding back this session's current model, checking live
  /// `PlanLimit` readings first (excluding extra-usage overflow) and falling back to
  /// `summary.lastTurn.limit` unless a fresher live reading or extra-usage window cleared it.
  @MainActor
  static func resolve(_ model: SessionModel, _ session: SessionView) -> Resolved? {
    let now = Date.now.timeIntervalSince1970 * 1000
    let agent = model.host.agents.first { $0.id == session.agentId }
    let limits = agent.map(model.host.planLimits) ?? []
    let config = model.config.isEmpty ? session.config : model.config
    let lastTurn = model.summary?.agentId == session.agentId ? model.summary?.lastTurn : nil
    guard
      let notice = resolveSessionLimitNotice(
        status: session.status,
        waitingBackground: session.isWaitingBackground,
        origin: session.origin,
        config: config,
        summaryModel: model.summary?.model,
        limits: limits,
        lastTurn: lastTurn,
        accountLabel: agent?.account?.label,
        agentName: model.host.agentName(session.agentId),
        hasPendingSwitch: model.switchingTo != nil,
        hasEffectiveProvider: model.effectiveProvider != nil,
        archived: model.host.isArchived(model.id) || model.summary?.archivedAt != nil,
        heldOutside: session.heldOutside == true,
        worktree: model.summary?.worktree,
        now: now
      )
    else { return nil }
    return Resolved(
      window: notice.window,
      label: notice.label,
      account: notice.account,
      resetsAt: notice.resetsAt)
  }

  private var agent: AgentStatus? {
    model.host.agents.first { $0.id == session.agentId }
  }

  private var resets: AccountResets? {
    agent.flatMap { AccountResets($0, hostId: model.host.id) }
  }

  private var soonestCredit: PlanResets.Credit? {
    resets?.each?.first
  }

  private var windowTitle: String {
    switch resolved.window {
    case "five_hour", "5h": String(localized: "5-hour")
    case "seven_day", "7d", "weekly": String(localized: "Weekly")
    case "monthly": String(localized: "Monthly")
    case "quota": String(localized: "Usage")
    default: resolved.label
    }
  }

  private var windowLower: String {
    switch resolved.window {
    case "five_hour", "5h": String(localized: "5-hour limit")
    case "seven_day", "7d", "weekly": String(localized: "Weekly limit")
    case "monthly": String(localized: "Monthly limit")
    case "quota": String(localized: "Usage limit")
    default: String(localized: "\(resolved.label) limit")
    }
  }

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      let now = context.date.timeIntervalSince1970 * 1000
      let activeContinue = continuesAt.flatMap { $0 > now ? $0 : nil }
      let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
      HStack(alignment: .top, spacing: 11) {
        Circle()
          .strokeBorder(Palette.limitBad, lineWidth: 3)
          .frame(width: 22, height: 22)
          .padding(.top, 2)
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 0) {
          Text("\(windowTitle) limit reached")
            .font(Typography.scaled(15, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.ink)

          Text(verbatim: subtitle(now: now))
            .font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .padding(.top, 1)

          if let activeContinue {
            HStack(spacing: 5) {
              Image(icon: .clock)
                .font(Typography.icon(13))
                .foregroundStyle(Palette.ink2)
              Text("Continues \(UsageFormat.reset(activeContinue)) · \(windowLower)")
                .font(Typography.scaled(13, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
            }
            .padding(.top, 7)
          }

          guidanceText
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 6)

          actionRows(hasAutoContinue: activeContinue != nil)
            .padding(.top, 10)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(14)
      .background(Palette.raised, in: shape)
      .overlay(shape.strokeBorder(Palette.line, lineWidth: 0.5))
      .padding(.horizontal, 10)
      .padding(.bottom, 8)
    }
    .task(id: "\(model.id):\(model.summary?.lastTurn?.endedAt ?? 0)") {
      await loadContinueSchedule()
    }
    .alert("Use a rate-limit reset?", isPresented: $confirmingReset) {
      Button("Cancel", role: .cancel) {}
      Button("Use reset") { spendSoonestReset() }
    } message: {
      Text(verbatim: resetConfirmMessage)
    }
    .alert(
      "Couldn't use reset",
      isPresented: Binding(get: { spendError != nil }, set: { if !$0 { spendError = nil } })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(verbatim: spendError ?? "")
    }
  }

  private func subtitle(now: Double) -> String {
    var parts = [resolved.account]
    if let resetsAt = resolved.resetsAt, resetsAt > now {
      parts.append(String(localized: "resets \(UsageFormat.reset(resetsAt))"))
    }
    return parts.joined(separator: " · ")
  }

  private var backupAccount: SelectedLimitBackupAccount? {
    guard model.hasRetryableFailureForAgentSwitch else { return nil }
    return model.limitBackupAccount
  }

  private var guidanceText: Text {
    if let backup = backupAccount {
      if let percent = backup.remainingPercent {
        return Text("Same-model account \(backup.name) is ready (\(percent)% left).", tableName: "Yuyu")
      }
      return Text("Same-model account \(backup.name) is ready.", tableName: "Yuyu")
    }
    if let resets, resets.spendable {
      if resets.count == 1 {
        return Text("You hold 1 reset, or another agent can carry on in this session.")
      }
      return Text("You hold \(resets.count) resets, or another agent can carry on in this session.")
    }
    return Text("Another agent can carry on in this session.")
  }

  @ViewBuilder
  private func actionRows(hasAutoContinue: Bool) -> some View {
    let canReset = resets?.spendable == true && soonestCredit != nil
    let backup = backupAccount
    let connected = model.host.state.isConnected
    let canSwitch = connected && model.hasAlternativeSwitchAgent
    let hasPrimary = canReset || backup != nil
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        if canReset {
          Button {
            spendRequestId = UUID()
            confirmingReset = true
          } label: {
            if spendingReset {
              ProgressView().controlSize(.mini)
            } else {
              Label {
                Text("Use a reset…")
              } icon: {
                Image(icon: .refresh)
              }
            }
          }
          .buttonStyle(YuyuButtonStyle(kind: .primary, size: .small))
          .disabled(spendingReset || !connected)
        } else if let backup {
          Button {
            model.retrySwitching(to: backup.agentId, options: backup.options, provider: .official)
          } label: {
            if model.retrying {
              ProgressView().controlSize(.mini)
            } else {
              Label {
                Text("Retry with \(backup.name)")
              } icon: {
                Image(icon: .refresh)
              }
            }
          }
          .buttonStyle(YuyuButtonStyle(kind: .primary, size: .small))
          .disabled(model.retrying || !connected)
        }

        Button {
          if model.hasRetryableFailureForAgentSwitch {
            model.choosingAgentForRetry = true
          } else {
            model.choosingAgent = true
          }
        } label: {
          Label {
            Text("Switch agent")
          } icon: {
            Image(icon: .swap)
          }
        }
        .buttonStyle(YuyuButtonStyle(kind: hasPrimary ? .secondary : .primary, size: .small))
        .disabled(!canSwitch || model.retrying)

        if !hasPrimary && !hasAutoContinue {
          Button {
            app.open(.usage(hostId: model.host.id))
          } label: {
            Label {
              Text("View usage")
            } icon: {
              Image(icon: .usage)
            }
          }
          .buttonStyle(YuyuButtonStyle(kind: .secondary, size: .small))
        }
      }

      if canReset, let backup {
        Button {
          model.retrySwitching(to: backup.agentId, options: backup.options, provider: .official)
        } label: {
          Label {
            Text("Retry with \(backup.name)")
          } icon: {
            Image(icon: .refresh)
          }
        }
        .buttonStyle(YuyuButtonStyle(kind: .secondary, size: .small))
        .disabled(model.retrying || !connected)
      }

      if hasPrimary || hasAutoContinue {
        HStack(spacing: 8) {
          if hasAutoContinue {
            Button {
              cancelAutoContinue()
            } label: {
              if cancellingContinue {
                ProgressView().controlSize(.mini)
              } else {
                Text("Don’t continue")
              }
            }
            .buttonStyle(YuyuButtonStyle(kind: .ghost, size: .small))
            .disabled(cancellingContinue || !connected)
          }

          Button {
            app.open(.usage(hostId: model.host.id))
          } label: {
            Text("View usage")
          }
          .buttonStyle(YuyuButtonStyle(kind: .ghost, size: .small))
        }
      }
    }
  }

  private var resetConfirmMessage: String {
    let target = agent?.account?.email ?? resolved.account
    if let until = soonestCredit?.until {
      return String(
        localized:
          "This restarts the usage windows of \(target) now. It can’t be undone. It uses the reset that runs out \(UsageFormat.monthDayTime(until))."
      )
    }
    return String(
      localized: "This restarts the usage windows of \(target) now. It can’t be undone."
    )
  }

  private func loadContinueSchedule() async {
    guard model.host.state.isConnected else { return }
    if let at = try? await model.host.client.sessionContinuesAt(model.id) {
      continuesAt = at
    }
  }

  private func cancelAutoContinue() {
    cancellingContinue = true
    Task {
      defer { cancellingContinue = false }
      do {
        try await model.host.client.cancelContinue(model.id)
        continuesAt = nil
      } catch {
        model.fail(error)
      }
    }
  }

  private func spendSoonestReset() {
    guard let credit = soonestCredit else { return }
    spendingReset = true
    let requestId = spendRequestId
    Task {
      defer { spendingReset = false }
      do {
        let code = try await model.host.client.spendReset(session.agentId, creditId: credit.id, requestId: requestId)
        switch code {
        case .reset, .alreadyRedeemed:
          try? await model.host.client.refreshAccount(session.agentId)
        case .noCredit:
          spendError = String(localized: "No reset credits are left on this account.")
        case .nothingToReset:
          spendError = String(localized: "This plan window is no longer at its limit.")
        case .other:
          spendError = String(localized: "The reset couldn't be applied right now. Try again in a moment.")
        }
      } catch {
        spendError = model.host.words(for: error)
      }
    }
  }
}
