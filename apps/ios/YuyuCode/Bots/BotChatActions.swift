import SwiftUI
import YuyuKit

extension BotFirstMessageTarget {
  var draftKey: String { "bot-chat/\(botId)/\(chatId)" }
}

extension Notification.Name {
  /// A confirmed change, unlike the optimistic archive in the host cache.
  static let botChatRemoved = Notification.Name("botChatRemoved")
}

/// A menu or confirmation refers to the chat it opened for, even after a switch in the other column.
struct BotChatTarget {
  let item: HostBot
  let chat: BotChat

  var host: HostModel { item.host }
  var bot: BotView { item.bot }
  var title: String { BotDisplay.chatTitle(chat, bot: bot, on: host) }
  var canRemove: Bool {
    chat.archived || chat.sessionId?.isEmpty == false || bot.allChats.count { !$0.archived } > 1
  }

  var current: BotChatTarget? {
    guard host.state.isConnected, let bot = host.bot(self.bot.id), let live = bot.chat(id: chat.id),
      live.archived == chat.archived, live.sessionId == chat.sessionId
    else { return nil }
    return BotChatTarget(item: HostBot(host: host, bot: bot), chat: live)
  }

  /// Recheck the last empty slot after every preceding change, including a change of main chat.
  func remove(permanently: Bool, in app: AppModel) async throws -> BotView? {
    guard let live = current, live.canRemove, permanently || !live.chat.archived else { return nil }
    let target = BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: chat.id)
    let updated: BotView
    if permanently {
      updated = try await host.deleteBotChat(botId: bot.id, chatId: chat.id)
      dropFirstDraft(for: target, in: app)
    } else {
      updated = try await host.archiveBotChat(botId: bot.id, chatId: chat.id)
    }
    NotificationCenter.default.post(name: .botChatRemoved, object: target)
    return updated
  }

  private func dropFirstDraft(for target: BotFirstMessageTarget, in app: AppModel) {
    let records = app.draftStore.draft(target.draftKey, on: host.id)?.items.map(\.attachment.id) ?? []
    app.draftStore.remove(target.draftKey, on: host.id)
    if !records.isEmpty { host.removeAttachments(records) }
  }
}

/// One set of commands and prompts for Home, the drawer and the chat on screen.
@Observable final class BotChatActions {
  var renaming: BotChatTarget?
  var name = ""
  var deleting: BotChatTarget?
  var failure: String?
  var busy = false

  var prompting: Bool { renaming != nil || deleting != nil || failure != nil }

  func items(for target: BotChatTarget, in app: AppModel) -> [PopItem] {
    let host = target.host
    let chat = target.chat
    let offline = !host.state.isConnected || busy
    var items: [PopItem] = []
    if !chat.archived && target.canRemove {
      items.append(
        .row(String(localized: "Rename"), icon: .rename, disabled: offline) {
          self.name = target.title
          self.renaming = target
        })
      if chat.isDefaultCandidate, !target.bot.isDefaultChat(chat) {
        items.append(
          .row(String(localized: "Make it the main chat"), icon: .home, disabled: offline) {
            self.makeMain(target, in: app)
          })
      }
    }
    if let id = chat.sessionId, !id.isEmpty {
      let unread = host.summary(id)?.attention == .unread
      items.append(
        .row(
          unread ? String(localized: "Mark as read") : String(localized: "Mark as unread"),
          icon: unread ? .checkDouble : .inbox, disabled: offline
        ) {
          guard target.current?.chat.sessionId == id else { return }
          host.markUnread(id, !unread)
        })
    }
    if target.canRemove {
      if !items.isEmpty { items.append(.line) }
      if !chat.archived {
        items.append(
          .row(String(localized: "Archive"), icon: .archiveBox, disabled: offline) {
            self.remove(target, permanently: false, in: app)
          })
      }
      items.append(
        .row(String(localized: "Delete…"), icon: .trash, danger: true, disabled: offline) {
          self.deleting = target
        })
    }
    return items
  }

  func rename(_ target: BotChatTarget) {
    let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, let live = target.current else { return }
    run(on: live.host) {
      _ = try await live.host.renameBotChat(botId: live.bot.id, chatId: live.chat.id, title: title)
    }
  }

  private func makeMain(_ target: BotChatTarget, in app: AppModel) {
    guard let live = target.current, live.chat.isDefaultCandidate, !live.bot.isDefaultChat(live.chat) else { return }
    run(on: live.host) {
      _ = try await live.host.setBotDefaultChat(botId: live.bot.id, chatId: live.chat.id)
      app.toast = Toast(
        message: String(localized: "“\(live.title)” is now the main chat"), action: String(localized: "OK")
      ) {}
    }
  }

  func restore(_ target: BotChatTarget) {
    guard let live = target.current, live.chat.archived else { return }
    run(on: live.host) {
      _ = try await live.host.restoreBotChat(botId: live.bot.id, chatId: live.chat.id)
    }
  }

  func remove(_ target: BotChatTarget, permanently: Bool, in app: AppModel) {
    guard let live = target.current else { return }
    let wasMain = live.bot.isDefaultChat(live.chat)
    let title = live.title
    run(on: live.host) {
      guard let updated = try await live.remove(permanently: permanently, in: app) else { return }
      let message: String
      if wasMain, let next = updated.defaultChat, next.sessionId != nil {
        let name = BotDisplay.chatTitle(next, bot: updated, on: live.host)
        message =
          permanently
          ? String(localized: "Deleted “\(title)”; “\(name)” is now the main chat")
          : String(localized: "Archived “\(title)”; “\(name)” is now the main chat")
      } else {
        message = permanently ? String(localized: "Deleted “\(title)”") : String(localized: "Archived “\(title)”")
      }
      // The computer drops empty slots instead of putting them in the archive.
      if !permanently, updated.chat(id: live.chat.id)?.archived == true {
        Self.archived([live.chat.id], of: live.item, message: message, in: app)
      } else {
        app.toast = Toast(message: message, action: String(localized: "OK")) {}
      }
    }
  }

  static func archived(_ ids: [String], of item: HostBot, message: String, in app: AppModel) {
    guard !ids.isEmpty else {
      app.toast = Toast(message: message, action: String(localized: "OK")) {}
      return
    }
    app.toast = Toast(message: message) {
      Task {
        for id in ids {
          do {
            _ = try await item.host.restoreBotChat(botId: item.bot.id, chatId: id)
          } catch {
            item.host.actionError = item.host.words(for: error)
          }
        }
      }
    }
  }

  private func run(on host: HostModel, _ operation: @escaping @MainActor () async throws -> Void) {
    guard !busy, host.state.isConnected else { return }
    busy = true
    Task {
      defer { busy = false }
      do {
        try await operation()
      } catch {
        failure = host.words(for: error)
      }
    }
  }
}

struct BotChatAlerts: ViewModifier {
  @Bindable var actions: BotChatActions
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    content
      .alert(
        "Rename chat",
        isPresented: Binding(get: { actions.renaming != nil }, set: { if !$0 { actions.renaming = nil } }),
        presenting: actions.renaming
      ) { target in
        TextField("Chat title", text: $actions.name)
        Button("Cancel", role: .cancel) {}
        Button("Save") { actions.rename(target) }
          .disabled(!target.host.state.isConnected)
      }
      .alert(
        actions.deleting.map { String(localized: "Delete “\($0.title)”?") } ?? "",
        isPresented: Binding(get: { actions.deleting != nil }, set: { if !$0 { actions.deleting = nil } }),
        presenting: actions.deleting
      ) { target in
        Button("Delete permanently", role: .destructive) {
          actions.remove(target, permanently: true, in: app)
        }
        .disabled(target.current?.canRemove != true)
        if !target.chat.archived {
          Button("Archive instead") { actions.remove(target, permanently: false, in: app) }
            .disabled(target.current?.canRemove != true)
        }
        Button("Cancel", role: .cancel) {}
      } message: { target in
        Text(
          "This permanently deletes all messages in this chat and cannot be undone. \(target.bot.name)'s memory, workspace, grants and running work sessions are not affected."
        )
      }
      .failureAlert($actions.failure)
  }
}

extension BotChatActions {
  enum Batch {
    case read, archive, restore, delete
  }

  /// Work through the original selection in order. A successful archive or delete can change
  /// which chat is main before the next request, and a failed archive can put its row back.
  func perform(
    _ operation: Batch, on chats: [BotChat], of item: HostBot, in app: AppModel,
    finished: @escaping (Set<String>) -> Void
  ) {
    guard !busy, !chats.isEmpty else { return }
    busy = true
    Task {
      defer { busy = false }
      var failed = Set<String>()
      var undo: [String] = []
      var movedMain = false
      for chat in chats {
        guard let target = BotChatTarget(item: item, chat: chat).current else {
          failed.insert(chat.id)
          continue
        }
        do {
          switch operation {
          case .read:
            // Wait for the reply here. The single-row shortcut starts a separate task.
            if let id = chat.sessionId, !id.isEmpty {
              try await item.host.client.markUnread(id, unread: false)
            }
          case .restore:
            _ = try await item.host.restoreBotChat(botId: item.bot.id, chatId: chat.id)
          case .archive, .delete:
            guard let updated = try await target.remove(permanently: operation == .delete, in: app) else {
              failed.insert(chat.id)
              continue
            }
            if target.bot.isDefaultChat(chat) { movedMain = true }
            if operation == .archive, updated.chat(id: chat.id)?.archived == true { undo.append(chat.id) }
          }
        } catch {
          failed.insert(chat.id)
        }
      }
      finished(failed)
      let count = chats.count - failed.count
      let failures = String(localized: "\(failed.count) failed")
      guard count > 0, operation == .archive || operation == .delete else {
        if !failed.isEmpty { failure = failures }
        return
      }
      var message =
        operation == .archive
        ? String(localized: "Archived \(count) chats", table: "Yuyu")
        : String(localized: "Deleted \(count) chats", table: "Yuyu")
      if movedMain, let bot = item.host.bot(item.bot.id), let next = bot.defaultChat, next.sessionId != nil {
        let name = BotDisplay.chatTitle(next, bot: bot, on: item.host)
        message += " · " + String(localized: "“\(name)” is now the main chat")
      }
      if !failed.isEmpty { message += " · " + failures }
      if operation == .archive {
        Self.archived(undo, of: item, message: message, in: app)
      } else {
        app.toast = Toast(message: message, action: String(localized: "OK")) {}
      }
    }
  }
}
