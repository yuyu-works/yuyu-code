import SwiftUI
import YuyuKit

/// Unified rate-limit card shown above the composer when the session's active agent/model window
/// is exhausted (`g3-session/limit.html` and `limit-reset.html`): red ring, window & account reset
/// time, scheduled auto-continue line with `Don't continue` (`sessions.cancelContinue`), `Use a reset…`
/// with confirmation alert (`agents.spendReset`), `Retry with` a same-model account that has quota
/// left, `Switch agent`, and `View usage`.
struct RateLimitCard: View {
  let model: SessionModel
  let session: SessionView
  let resolved: SessionLimitNotice

  @Environment(AppModel.self) private var app
  @State private var continuesAt: Double?
  @State private var updatingContinue = false
  @State private var confirmingReset = false
  @State private var spendingReset = false
  @State private var spendRequestId = UUID()
  @State private var spendError: String?

  /// The used-up plan window holding back this session's current model, unless a custom provider
  /// runs it or another agent is about to take over.
  @MainActor
  static func resolve(_ model: SessionModel, _ session: SessionView) -> SessionLimitNotice? {
    guard model.switchingTo == nil, model.effectiveProvider == nil else { return nil }
    let agent = model.host.agents.first { $0.id == session.agentId }
    let now = Date.now.timeIntervalSince1970 * 1000
    let agentName = model.host.agentName(session.agentId)
    var turn = model.summary?.lastTurn
    if model.host.supportsQuotaPolicy, turn?.isQuotaLimit == true { turn?.reason = .limit }
    if let notice = SessionLimitNotice.resolve(
      status: session.status, waitingBackground: session.isWaitingBackground, origin: session.origin,
      model: model.config.first { $0.category == .model && !$0.isBoolean }
        ?? ConfigOption.modelOption(nil, value: model.summary?.model),
      limits: agent.map(model.host.planLimits) ?? [], lastTurn: turn,
      accountLabel: agent?.account?.label, agentName: agentName, now: now)
    {
      return notice
    }
    guard model.host.supportsQuotaPolicy, session.origin != .subagent, session.origin != .botWork,
      session.status == .ready || session.status == .closed || session.isWaitingBackground,
      let turn, turn.isQuotaLimit,
      turn.continueSchedule == .stopped || (turn.continuesAt.map(model.host.clock.local) ?? 0) > now
    else { return nil }
    return turn.scheduledLimitNotice(account: agent?.account?.label ?? agentName, now: now)
  }

  private var quotaTurn: LastTurn? {
    guard let turn = model.summary?.lastTurn, turn.isQuotaLimit else { return nil }
    return turn
  }

  private var supportsPlanContinue: Bool {
    quotaTurn != nil && model.host.supportsQuotaPolicy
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
    default: PlanLimit.localizedLengthWindowName(window: resolved.window, label: resolved.label) ?? resolved.label
    }
  }

  private var windowLower: String {
    switch resolved.window {
    case "five_hour", "5h": String(localized: "5-hour limit")
    case "seven_day", "7d", "weekly": String(localized: "Weekly limit")
    case "monthly": String(localized: "Monthly limit")
    case "quota": String(localized: "Usage limit")
    default:
      String(
        localized:
          "\(PlanLimit.localizedLengthWindowName(window: resolved.window, label: resolved.label) ?? resolved.label) limit"
      )
    }
  }

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      let now = context.date.timeIntervalSince1970 * 1000
      let activeContinue = continuesAt.flatMap { $0 > now ? $0 : nil }
      let backup = model.limitBackup
      let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
      // What does not fit above the composer scrolls, so that large text or the keyboard never
      // pushes the composer off the screen.
      MenuAdaptiveScroll {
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
                  .fixedSize(horizontal: false, vertical: true)
              }
              .padding(.top, 7)
            }

            guidanceText(backup)
              .font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.ink2)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, 6)

            actionRows(hasAutoContinue: activeContinue != nil, backup: backup)
              .padding(.top, 10)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(14)
      }
      .background(Palette.raised, in: shape)
      .clipShape(shape)
      .overlay(shape.strokeBorder(Palette.line, lineWidth: 0.5))
      .padding(.horizontal, 10)
      .padding(.bottom, 8)
    }
    .task(id: model.summary?.lastTurn) {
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

  /// Whether another agent on the computer can take the session over.
  private var hasOtherAgent: Bool {
    model.host.agents.menuAgents.contains { $0.id != session.agentId }
  }

  /// What the buttons do and when: "Retry with" runs the stopped turn now, while an agent chosen with
  /// Switch agent waits for the next message.
  private func guidanceText(_ backup: LimitBackupAccount?) -> Text {
    if let backup {
      if let left = backup.remainingPercent {
        return Text(
          "Same-model account \(backup.name) is ready (\(left)% left) and can retry now. Another agent takes over from your next message.",
          tableName: "Yuyu")
      }
      return Text(
        "Same-model account \(backup.name) is ready and can retry now. Another agent takes over from your next message.",
        tableName: "Yuyu")
    }
    if !hasOtherAgent {
      return Text("Wait for the limit to reset, or view usage across your accounts.", tableName: "Yuyu")
    }
    if let resets, resets.spendable {
      if resets.count == 1 {
        return Text(
          "You hold 1 reset, or another agent can carry on in this session from your next message.", tableName: "Yuyu")
      }
      return Text(
        "You hold \(resets.count) resets, or another agent can carry on in this session from your next message.",
        tableName: "Yuyu")
    }
    return Text("Another agent can carry on in this session from your next message.", tableName: "Yuyu")
  }

  @ViewBuilder
  private func actionRows(hasAutoContinue: Bool, backup: LimitBackupAccount?) -> some View {
    let canReset = resets?.spendable == true && soonestCredit != nil
    let connected = model.host.state.isConnected
    VStack(alignment: .leading, spacing: 6) {
      WrapLayout(spacing: 8, lineSpacing: 8) {
        if supportsPlanContinue && !hasAutoContinue {
          if quotaTurn?.continueSchedule == .stopped, let reset = resolved.resetsAt,
            reset <= Date.now.timeIntervalSince1970 * 1000
          {
            let failure = model.retryTarget
            Button("Continue now") { model.retry(failure) }
              .buttonStyle(YuyuButtonStyle(kind: .primary, size: .small))
              .disabled(model.retrying || !connected)
          } else {
            Button("Continue at reset") { setAutoContinue(true) }
              .buttonStyle(YuyuButtonStyle(kind: .secondary, size: .small))
              .disabled(updatingContinue || !connected)
          }
        }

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
              .wrapsLargeText()
            }
          }
          .buttonStyle(YuyuButtonStyle(kind: .primary, size: .small))
          .disabled(spendingReset || !connected)
        }

        if let backup {
          let failure = model.retryTarget
          Button {
            guard failure == model.retryTarget else {
              model.resync()
              return
            }
            model.retry(failure, switchingTo: backup.agentId, options: backup.options, official: true)
          } label: {
            Label {
              Text("Retry with \(backup.name)")
            } icon: {
              Image(icon: .refresh)
            }
            .wrapsLargeText()
          }
          .buttonStyle(.asking(YuyuButtonStyle(kind: canReset ? .secondary : .primary, size: .small)))
          .disabled(model.retrying || !connected)
        }

        Button {
          model.choosingAgent = true
        } label: {
          Label {
            Text("Switch agent")
          } icon: {
            Image(icon: .swap)
          }
          .wrapsLargeText()
        }
        .buttonStyle(YuyuButtonStyle(kind: canReset || backup != nil ? .secondary : .primary, size: .small))
        .disabled(model.retrying || !connected || !hasOtherAgent)

        if !canReset && !hasAutoContinue {
          Button {
            app.open(.usage(hostId: model.host.id, agent: session.agentId))
          } label: {
            Label {
              Text("View usage")
            } icon: {
              Image(icon: .usage)
            }
            .wrapsLargeText()
          }
          .buttonStyle(YuyuButtonStyle(kind: .secondary, size: .small))
        }
      }

      if canReset || hasAutoContinue {
        WrapLayout(spacing: 8, lineSpacing: 8) {
          if hasAutoContinue {
            Button {
              setAutoContinue(false)
            } label: {
              if updatingContinue {
                ProgressView().controlSize(.mini)
              } else {
                Text("Don’t continue").wrapsLargeText()
              }
            }
            .buttonStyle(YuyuButtonStyle(kind: .ghost, size: .small))
            .disabled(updatingContinue || !connected)
          }

          Button {
            app.open(.usage(hostId: model.host.id, agent: session.agentId))
          } label: {
            Text("View usage").wrapsLargeText()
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
    continuesAt = quotaTurn?.continuesAt.map(model.host.clock.local)
    guard quotaTurn?.continueSchedule == nil, model.host.state.isConnected else { return }
    if let at = try? await model.host.client.sessionContinuesAt(model.id), !Task.isCancelled {
      continuesAt = model.host.clock.local(at)
    }
  }

  private func setAutoContinue(_ on: Bool) {
    updatingContinue = true
    Task {
      defer { updatingContinue = false }
      do {
        if on {
          try await model.host.client.planContinue(model.id)
        } else {
          try await model.host.client.cancelContinue(model.id)
          continuesAt = nil
        }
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

extension View {
  /// For a button's label. The shared style keeps to one line, which at the accessibility text
  /// sizes cuts the words, such as the name of the account to retry with.
  func wrapsLargeText() -> some View { modifier(WrapsLargeText()) }
}

private struct WrapsLargeText: ViewModifier {
  @Environment(\.dynamicTypeSize) private var typeSize

  func body(content: Content) -> some View {
    content
      .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
      .multilineTextAlignment(.leading)
  }
}
