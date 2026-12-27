import SwiftUI
import YuyuKit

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
  func remove(permanently: Bool, in app: AppModel) async throws -> (BotView, String)? {
    guard let live = current, live.canRemove, permanently || !live.chat.archived else { return nil }
    let target = BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: chat.id)
    // While the host is deciding, the switcher and Home must not mistake this draft for a
    // share received before the first snapshot. Both use the same "main" key.
    let removingMain = chat.id == "main" && chat.sessionId == nil
    if removingMain, !host.removingEmptyMainChats.insert(bot.id).inserted { return nil }
    defer { if removingMain { host.removingEmptyMainChats.remove(bot.id) } }
    var draftKey = target.draftKey
    let updated: BotView
    if permanently {
      updated = try await host.deleteBotChat(botId: bot.id, chatId: chat.id)
      // The computer can keep the last empty chat if another device just closed its sibling.
      if updated.chats?.contains(where: { $0.id == chat.id && $0.sessionId == chat.sessionId }) == true { return nil }
      dropFirstDraft(for: target, in: app)
    } else {
      updated = try await host.archiveBotChat(botId: bot.id, chatId: chat.id)
      if updated.chats?.contains(where: { $0.id == chat.id && !$0.archived && $0.sessionId == chat.sessionId }) == true
      {
        return nil
      }
      if removingMain, updated.chat(id: chat.id) == nil {
        // Reserve the old draft for Undo even if a new default appears before the user taps it.
        draftKey += "/undo/\(UUID().uuidString)"
        if let draft = app.draftStore.draft(target.draftKey, on: host.id) {
          app.draftStore.save(draft, for: draftKey, on: host.id, immediate: true)
          app.draftStore.removeMovedDraft(target.draftKey, on: host.id)
        }
      }
    }
    NotificationCenter.default.post(name: .botChatRemoved, object: target)
    return (updated, draftKey)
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
    if target.canRemove {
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
      guard let (updated, draftKey) = try await live.remove(permanently: permanently, in: app) else { return }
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
      if !permanently {
        let undo = UndoArchive(live.chat, after: updated, draftKey: draftKey)
        Self.archived([undo], of: live.item, message: message, in: app)
      } else {
        app.toast = Toast(message: message, action: String(localized: "OK")) {}
      }
    }
  }

  private enum UndoArchive {
    case restore(String)
    case reopen(BotChat, draftKey: String)

    init(_ chat: BotChat, after reply: BotView, draftKey: String) {
      // The computer removes unused slots instead of keeping them in the archive.
      if chat.sessionId == nil, chat.kind != .channel, reply.chat(id: chat.id) == nil {
        self = .reopen(chat, draftKey: draftKey)
      } else {
        self = .restore(chat.id)
      }
    }

    func apply(to item: HostBot, drafts: DraftStore) async throws -> Bool {
      let host = item.host
      let botId = item.bot.id
      guard host.state.isConnected, let before = host.bot(botId) else { return false }
      switch self {
      case .restore(let id):
        _ = try await host.restoreBotChat(botId: botId, chatId: id)
      case .reopen(let chat, let draftKey):
        let result = try await host.newBotChat(botId)
        // A new chat request can return somebody else's existing empty chat. Never write over it.
        guard before.chat(id: result.chatId) == nil, let slot = host.bot(botId)?.chat(id: result.chatId),
          slot.sessionId == nil, !slot.archived, slot.title.isEmpty
        else { return false }
        let next = BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: slot.id)
        if draftKey != next.draftKey, let draft = drafts.draft(draftKey, on: host.id) {
          guard drafts.draft(next.draftKey, on: host.id) == nil else { return false }
          await drafts.saveAndFlush(draft, for: next.draftKey, on: host.id)
          guard drafts.draft(next.draftKey, on: host.id) == draft else { return false }
          if drafts.draft(draftKey, on: host.id) == draft {
            drafts.removeMovedDraft(draftKey, on: host.id)
          }
        }
        if !chat.title.isEmpty, host.bot(botId)?.chat(id: slot.id) == slot {
          _ = try await host.renameBotChat(botId: botId, chatId: slot.id, title: chat.title)
        }
      }
      return true
    }
  }

  private static func archived(_ changes: [UndoArchive], of item: HostBot, message: String, in app: AppModel) {
    let drafts = app.draftStore
    app.toast = Toast(message: message) { [weak app] in
      Task {
        var failed = 0
        for change in changes {
          if (try? await change.apply(to: item, drafts: drafts)) != true { failed += 1 }
        }
        if failed > 0 {
          app?.toast = Toast(message: String(localized: "\(failed) failed"), action: String(localized: "OK")) {}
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
      var undo: [UndoArchive] = []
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
            guard let (updated, draftKey) = try await target.remove(permanently: operation == .delete, in: app) else {
              failed.insert(chat.id)
              continue
            }
            if target.bot.isDefaultChat(chat) { movedMain = true }
            if operation == .archive { undo.append(UndoArchive(chat, after: updated, draftKey: draftKey)) }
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
