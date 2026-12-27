import SwiftUI
import YuyuKit

/// The agents that can run the failed turn now. Picking one retries it there at once, so there is
/// no message to send first.
struct RetryAgentMenu: View {
  let model: SessionModel
  let retry: (String) -> Void
  let close: () -> Void
  var work: BotWorkSelection? = nil
  @AppStorage(PlanLimitDisplayMode.storageKey) private var planLimitDisplayMode = PlanLimitDisplayMode.used

  var labels = BotWorkLabels()

  private var agents: [AgentStatus] {
    guard let work else { return model.host.agents.menuAgents }
    guard work.retry.matches(model.botWorkRetry) else { return [] }
    let live = model.botWorkTargets
    return model.host.agents.menuAgents.filter { agent in
      work.targets.contains { $0.id == agent.id && live.contains($0) }
    }
  }

  var body: some View {
    let available = agents
    let accounts = work.map { labels.names(on: model.host, targets: $0.targets) } ?? [:]
    return VStack(alignment: .leading, spacing: 0) {
      DrawerHead(
        title: Text("Switch agent"),
        note: work == nil ? Text("Retries the failed turn immediately", tableName: "Yuyu") : nil)
      DrawerScroll {
        VStack(spacing: 2) {
          if let work {
            VStack(alignment: .leading, spacing: 6) {
              if !work.retry.matches(model.botWorkRetry) {
                Text("This session changed. Check its latest status before trying again.", tableName: "Yuyu")
              } else if available.isEmpty {
                Text("No other agent is available on this computer.", tableName: "Yuyu")
              } else {
                BotWorkReason(model: model, retry: work.retry)
                if work.retry.recreatesWorktree {
                  Text(
                    "This session's worktree and its branch were removed. Retry runs the request again in a new worktree.",
                    tableName: "Yuyu")
                } else {
                  Text(
                    "Choose an account or agent on \(model.host.displayName) to continue here immediately.",
                    tableName: "Yuyu")
                }
              }
            }
            .font(.footnote)
            .foregroundStyle(Palette.ink2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.bottom, 10)
          }
          ForEach(available) { item in
            let account = accounts[item.id]
            let current = item.id == model.agentId
            let disabled = model.retrying || (work == nil && model.botWorkProvider(for: item) == nil)
            let tag = work == nil ? AgentStatus.tag(item, host: model.host, displayMode: planLimitDisplayMode) : nil
            Button {
              retry(item.id)
              close()
            } label: {
              HStack(spacing: 10) {
                AgentMark(item.id, size: 18)
                VStack(alignment: .leading, spacing: 2) {
                  Text(verbatim: account?.name ?? item.name)
                    .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                  if let detail = account?.detail, !detail.isEmpty {
                    Text(verbatim: detail)
                      .font(.caption).foregroundStyle(Palette.ink2)
                      .multilineTextAlignment(.leading)
                      .fixedSize(horizontal: false, vertical: true)
                  }
                }
                Spacer(minLength: 8)
                if let tag {
                  Text(tag.text)
                    .font(Typography.scaled(12.5, relativeTo: .caption))
                    .foregroundStyle(tag.bad ? Palette.dangerStrong : Palette.ink3)
                }
                if current {
                  Image(icon: .check)
                    .font(Typography.icon(15, .semibold))
                    .foregroundStyle(Palette.control)
                }
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 10)
              .frame(minHeight: 44)
              .background(current ? Palette.hover : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(disabled)
            .opacity(disabled && !current ? 0.45 : 1)
            .accessibilityLabel(Text(verbatim: account?.full ?? ""), isEnabled: account != nil)
            .accessibilityAddTraits(current ? .isSelected : [])
          }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 16)
      }
    }
    .drawerHeight(.half(420, tall: 640), fill: Palette.card)
  }
}

struct BotWorkSelection: Identifiable {
  let id = UUID()
  let retry: BotWorkRetry
  let targets: [BotWorkRetry.Target]
}

struct BotWorkReason: View {
  let model: SessionModel
  let retry: BotWorkRetry
  @AppStorage("usageHideAccountNames") private var hidden = false

  var body: some View {
    if model.status == .authRequired {
      Text("Sign-in required", tableName: "Yuyu")
    } else if model.summary?.lastTurn?.reason == .limit {
      Text("Paused · plan limit reached")
    } else if !hidden, let message = model.session?.error?.message ?? model.summary?.lastTurn?.shownError,
      !message.isEmpty
    {
      Text(verbatim: message)
    } else if !hidden, case .notice(let id) = retry.failure, case .notice(let entry) = model.thread?.byId[id] {
      Text(verbatim: entry.shownTitle)
    } else if retry.failure == .startup {
      Text("Failed to start work")
    } else {
      Text("The turn failed", tableName: "Yuyu")
    }
  }
}

/// Both placements capture the same turn and the accounts offered when the drawer opened.
struct BotWorkSwitchButton: View {
  let model: SessionModel
  let retry: BotWorkRetry
  var prominent = true
  @State private var choosing: BotWorkSelection?

  var body: some View {
    let targets = model.botWorkTargets
    Group {
      if targets.isEmpty {
        if prominent {
          Text("No other agent is available on this computer.", tableName: "Yuyu")
            .font(.footnote).foregroundStyle(Palette.ink2)
        }
      } else {
        Button {
          choosing = BotWorkSelection(retry: retry, targets: targets)
        } label: {
          if prominent {
            Label {
              if retry.recreatesWorktree {
                Text("Switch agent")
              } else {
                Text("Switch agent and continue", tableName: "Yuyu")
              }
            } icon: {
              Image(icon: .swap)
            }
            .lineLimit(nil)
            .fixedSize(horizontal: false, vertical: true)
          } else {
            Label("Switch agent", image: .swap).wrapsLargeText()
          }
        }
        .buttonStyle(prominent ? YuyuButtonStyle.primary(.large, fill: true) : .secondary(.small))
        .disabled(model.retrying)
      }
    }
    .drawer(item: $choosing) { selection in
      RetryAgentMenu(
        model: model,
        retry: { id in
          guard let target = selection.targets.first(where: { $0.id == id }) else { return }
          model.retryBotWork(selection.retry, with: target)
        },
        close: { choosing = nil }, work: selection)
    }
  }
}

extension BotWorkRetry {
  var actionTitle: String {
    recreatesWorktree ? String(localized: "Retry in a new worktree", table: "Yuyu") : String(localized: "Retry")
  }
}

struct BotWorkRetryActions: View {
  let model: SessionModel
  let failure: ThreadState.BotWorkFailure
  var allowsRetry = true
  var labels = BotWorkLabels()

  var body: some View {
    if let retry = model.botWorkRetry, retry.failure == failure {
      VStack(alignment: .leading, spacing: 6) {
        WrapLayout(spacing: 8, lineSpacing: 6) {
          if allowsRetry {
            Button {
              model.retryBotWork(retry)
            } label: {
              Label(retry.actionTitle, image: .refresh).wrapsLargeText()
            }
            .buttonStyle(.asking(.secondary(.small)))
          }
          BotWorkSwitchButton(model: model, retry: retry, prominent: false)
        }
        let targets = model.botWorkTargets
        if let backup = targets.first(where: { $0.backup != nil }),
          let label = labels.names(on: model.host, targets: targets)[backup.id]
        {
          Button {
            model.retryBotWork(retry, with: backup)
          } label: {
            if retry.recreatesWorktree {
              Text("Retry with \(label.full) in a new worktree", tableName: "Yuyu").wrapsLargeText()
            } else {
              Text("Retry with \(label.full)").wrapsLargeText()
            }
          }
          .buttonStyle(.asking(.primary(.small)))
        }
      }
      .disabled(model.retrying)
    }
  }
}

/// Use the same account numbers and workspace marks as Usage, scoped to the executing host.
struct BotWorkLabels: DynamicProperty {
  @Environment(AppModel.self) private var app
  @AppStorage("usageHideAccountNames") private var hidden = false
  @AppStorage("usageAccountNumbers") private var recorded = Data()

  struct Name {
    var name: String
    let detail: String
    var full: String { detail.isEmpty ? name : "\(name) · \(detail)" }
  }

  func names(on host: HostModel, targets: [BotWorkRetry.Target]) -> [String: Name] {
    let keys = app.planReadings.accounts
    var numbers = (try? JSONDecoder().decode(UsageAccountNumbers.self, from: recorded)) ?? UsageAccountNumbers()
    let aliases = numbers.labels(hosts: app.hosts.map { ($0.id, $0.agents.listedAgents) }, accounts: keys)
    let privateNames = UsageNames(hosts: [host], aliases: aliases, keys: keys)
    let agents = host.agents.listedAgents
    let marks = WorkspaceEntry.marks(
      agents.map { agent in
        WorkspaceEntry(
          key: agent.id, identity: agent.accountIdentity, name: agent.name, plan: agent.account?.planTier)
      })
    var result: [String: Name] = [:]
    for target in targets {
      let alias = privateNames.agentName(target.id)
      guard !hidden else {
        result[target.id] = Name(name: alias, detail: "")
        continue
      }
      let name = target.name == target.id && target.name.contains("~") ? alias : target.name
      var parts: [String?]
      if let route = target.provider.view {
        parts = [host.provider(id: route.providerId)?.name, route.model]
      } else {
        parts = [target.account?.email ?? target.account?.label, marks[target.id]]
      }
      var seen = Set([name.lowercased()])
      let detail = parts.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
        .joined(separator: " · ")
      result[target.id] = Name(name: name, detail: detail)
    }
    guard !hidden else { return result }
    let ordinals = BotWorkRetry.Target.accountNumbers(for: result.mapValues { ($0.name, $0.detail) })
    for (id, number) in ordinals {
      let account = String(localized: "Account \(number)", table: "Yuyu")
      result[id]?.name += " · \(account)"
    }
    return result
  }
}
