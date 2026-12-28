import YuyuKit
import SwiftUI

extension HostBot {
  /// The Bots of these computers nothing has asked for in 30 days, which can be cleaned up.
  @MainActor static func idle(on hosts: [HostModel]) -> [HostBot] {
    let now = Date.now.timeIntervalSince1970 * 1000
    return hosts.filter(\.state.isConnected).flatMap { host in
      host.bots.filter { bot in
        let serves = host.botChannels.contains {
          $0.config.defaultBotId == bot.id || $0.connection(for: bot.id) != nil
        }
        return bot.isIdleEligible(now: now, hasRoutine: false, isChannelDefault: serves)
      }
      .map { HostBot(host: host, bot: $0) }
    }
  }
}

/// The Bots nobody has used for a month: delete some, or keep them all.
struct IdleBotsSheet: View {
  let items: [HostBot]
  @Environment(\.dismiss) private var dismiss
  @State private var selectedIds: Set<String> = []
  @State private var working = false
  @State private var confirm: Confirmation?
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ForEach(items) { item in
            let picked = selectedIds.contains(item.id)
            Button {
              if picked { selectedIds.remove(item.id) } else { selectedIds.insert(item.id) }
            } label: {
              HStack(spacing: 12) {
                Image(icon: picked ? .checkCircle : .circle)
                  .font(Typography.icon(19))
                  .foregroundStyle(picked ? Palette.danger : Palette.ink3)
                BotAvatarView(
                  avatar: item.bot.avatar,
                  size: 36,
                  isPrivate: item.bot.isPrivate,
                  host: item.host,
                  botId: item.bot.id,
                  fallbackName: item.bot.name
                )
                VStack(alignment: .leading, spacing: 2) {
                  Text(verbatim: item.bot.name)
                    .font(Typography.scaled(15, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                  Text(verbatim: "\(item.host.displayName) · \(lastActiveLabel(item.bot))")
                    .font(Typography.facts)
                    .foregroundStyle(Palette.ink3)
                }
                Spacer(minLength: 6)
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          }
        } header: {
          Text("Idle for 30+ days")
        } footer: {
          Text("Deleting removes the Bot and its workspace files while keeping historical work sessions.")
        }

        Section {
          Button(role: .destructive) {
            askDeleteSelected()
          } label: {
            HStack {
              Spacer()
              if working {
                DotMatrix(phase: .chase, size: 14, tint: Palette.ink3)
              } else {
                Text("Delete ^[\(selectedIds.count) selected Bot](inflect: true)")
                  .fontWeight(.semibold)
              }
              Spacer()
            }
          }
          .disabled(selectedIds.isEmpty || working)

          Button {
            dismissAll()
          } label: {
            HStack {
              Spacer()
              Text("Keep all & dismiss reminder")
              Spacer()
            }
          }
          .disabled(working)
        }
      }
      .navigationTitle("Clean up idle Bots")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") { dismiss() }
        }
      }
      .confirmation($confirm)
      .failureAlert($failure, title: "Couldn't clean up Bots")
    }
    .onAppear {
      selectedIds = Set(items.map(\.id))
    }
  }

  private func lastActiveLabel(_ bot: BotView) -> String {
    if let ts = bot.lastWorkTimestamp {
      return String(localized: "Last active \(BotV2Labels.relativeTime(ts))")
    }
    return String(localized: "Never active")
  }

  private func askDeleteSelected() {
    let targets = items.filter { selectedIds.contains($0.id) }
    guard !targets.isEmpty else { return }
    let count = targets.count
    confirm = Confirmation(
      title: count == 1
        ? String(localized: "Delete 1 Bot?")
        : String(localized: "Delete \(count) Bots?"),
      message: count == 1
        ? String(
          localized:
            "This permanently deletes 1 Bot along with its chats, memory, and workspace files. Past work sessions stay.")
        : String(
          localized:
            "This permanently deletes \(count) Bots along with their chats, memory, and workspace files. Past work sessions stay."),
      action: String(localized: "Delete")
    ) {
      deleteSelected(targets)
    }
  }

  private func deleteSelected(_ targets: [HostBot]) {
    guard !targets.isEmpty else { return }
    working = true
    Task {
      defer { working = false }
      for item in targets {
        do {
          try await item.host.deleteBot(item.bot.id, keepSessions: true)
        } catch {
          failure = error.localizedDescription
          return
        }
      }
      dismiss()
    }
  }

  private func dismissAll() {
    working = true
    Task {
      defer { working = false }
      let grouped = Dictionary(grouping: items, by: \.host.id)
      for (_, group) in grouped {
        guard let host = group.first?.host else { continue }
        await host.dismissIdleBots(group.map(\.bot.id))
      }
      dismiss()
    }
  }
}
