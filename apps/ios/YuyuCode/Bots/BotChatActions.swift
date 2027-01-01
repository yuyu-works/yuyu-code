import SwiftUI
import YuyuKit

/// The cache shows an archive optimistically. Keep the original chat on screen until the
/// computer confirms it and prevent a simultaneous first send from racing the removal.
@Observable final class BotChatChanges {
  static let shared = BotChatChanges()
  let recordings = BotVoiceDrafts()
  var removing: [BotFirstMessageTarget: HostBot] = [:]
  var sending: [BotFirstMessageTarget: PendingSend] = [:]
  var creating: Set<BotNewChatTarget> = []
}

/// A menu or confirmation keeps the chat it opened for, including its first session if
/// the send completed before the computer updated the list.
struct BotChatTarget {
  let item: HostBot
  let chat: BotChat
  let sessionId: String?
  let context: BotChatContext

  init(item: HostBot, chat: BotChat, sessionId: String? = nil) {
    self.item = item
    self.chat = chat
    self.sessionId = sessionId ?? chat.sessionId
    context = BotChatContext(item)
  }

  var host: HostModel { item.host }
  var bot: BotView { item.bot }
  var title: String { BotDisplay.chatTitle(chat, bot: bot, on: host) }
  var key: BotFirstMessageTarget { BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: chat.id) }
  var choices: BotChatChoices { bot.choices(for: chat, sessionId: sessionId) }
  var canRemove: Bool { choices.delete }

  var current: BotChatTarget? {
    guard let bot = context.live, let live = bot.chat(id: chat.id), live == chat else { return nil }
    return BotChatTarget(item: HostBot(host: host, bot: bot), chat: live, sessionId: sessionId)
  }

  // Without a default session the host promotes a restored personal chat and removes
  // the empty main. Keep both selection rows for retry if that would strand a draft.
  private func needsDefaultSession(toProtect main: BotFirstMessageTarget?) -> Bool {
    guard let main, chat.kind == .user, sessionId != nil, main.hostId == host.id, main.botId == bot.id else {
      return false
    }
    return host.app?.draftStore.canReceiveDraft(main.draftKey, on: host.id) != true
  }

  func restore(protecting main: BotFirstMessageTarget? = nil) async throws -> Bool {
    guard chat.archived, let live = current else { return false }
    if live.needsDefaultSession(toProtect: main) {
      // A change of default can precede its event, including between Undo attempts.
      guard live.bot.mainSessionId != nil, let latest = try await confirmedBot(),
        latest.mainSessionId != nil, current?.bot.mainSessionId != nil
      else { return false }
    }
    let reply = try await host.restoreBotChat(botId: bot.id, chatId: chat.id)
    guard context.accepts(reply), let restored = reply.chat(id: chat.id), !restored.archived,
      restored.createdAt == chat.createdAt, restored.sessionId == chat.sessionId,
      context.live?.chat(id: chat.id) == restored
    else { return false }
    return true
  }

  /// Read through the host before acting on an empty slot. The displayed list can
  /// already include an optimistic edit or still be waiting for an event.
  func confirmedBot(includingOpenChats: Bool = false) async throws -> BotView? {
    guard let shown = context.live else { return nil }
    let latest = try await host.client.bot(bot.id)
    guard context.accepts(latest), latest.chats != nil else { return nil }
    guard includingOpenChats else { return latest }
    guard shown.chatPage == nil || (latest.chatPage != nil && latest.updatedAt >= shown.updatedAt) else { return nil }

    // newChat can reuse a slot outside bots.get. Read the open pages without
    // publishing them or treating a page as the answer to a pending archive.
    let complete = try await latest.withAllOpenChats { before in
      guard context.live != nil else { throw CancellationError() }
      return try await host.client.botChats(bot.id, archived: false, before: before)
    }
    guard let complete, context.live != nil, !Task.isCancelled else { return nil }
    if latest.chatCursor(archived: false) != nil {
      // Pages have no revision. Reject a window that changed during the read.
      let checked = try await host.client.bot(bot.id)
      guard context.accepts(checked), sameWindow(latest, checked) else { return nil }
    }
    guard let live = context.live, sameWindow(shown, live), !Task.isCancelled else { return nil }
    return complete
  }

  private func sameWindow(_ a: BotView, _ b: BotView) -> Bool {
    a.updatedAt == b.updatedAt && a.chatPage == b.chatPage && a.chats == b.chats
      && a.defaultChatId == b.defaultChatId && a.mainSessionId == b.mainSessionId
  }

  func hasOtherEmptyUserChat(in bot: BotView) -> Bool {
    bot.allChats.contains { $0.id != chat.id && $0.kind == .user && !$0.archived && $0.sessionId == nil }
  }

  /// Both snapshots must agree. In particular, a successful RPC can still have kept the
  /// last empty slot after another device closed its sibling.
  func remove(
    permanently: Bool, in app: AppModel, protecting main: BotFirstMessageTarget? = nil
  ) async throws -> (BotView, UndoArchive?)? {
    guard app.sharesCore(with: host.app), let live = current,
      live.bot.mainSessionId != nil || !live.needsDefaultSession(toProtect: main),
      permanently ? live.choices.delete : live.choices.archive
    else { return nil }
    let changes = BotChatChanges.shared
    guard changes.removing[key] == nil, changes.sending[key] == nil else { return nil }
    let empty = sessionId?.isEmpty != false
    // Batch actions also come here. Once removing is set, the draft writer must refuse edits.
    if empty && !permanently { changes.recordings.beforeArchive(key) }
    let removingMain = empty && chat.id == "main"
    if removingMain, !host.removingEmptyMainChats.insert(bot.id).inserted { return nil }
    changes.removing[key] = live.item
    defer {
      changes.removing[key] = nil
      if removingMain { host.removingEmptyMainChats.remove(bot.id) }
    }

    let store = app.draftStore
    let source = key.draftKey
    let original = store.draft(source, on: host.id)
    if empty {
      guard original?.pending == nil, original?.held.isEmpty != false else { return nil }
      // newChat would reuse another open user chat. Keep this draft reachable.
      if !permanently, original != nil {
        guard chat.kind != .channel, !hasOtherEmptyUserChat(in: live.bot),
          let latest = try await confirmedBot(includingOpenChats: true), latest.chat(id: chat.id) == chat,
          latest.choices(for: chat, sessionId: sessionId).archive, !hasOtherEmptyUserChat(in: latest)
        else { return nil }
      }
      guard await store.flushAndWait(), let checked = current,
        permanently || original == nil || (!Task.isCancelled && sameWindow(live.bot, checked.bot)),
        permanently ? checked.choices.delete : checked.choices.archive,
        store.draft(source, on: host.id) == original,
        original != nil || store.canReceiveDraft(source, on: host.id)
      else { return nil }
    }

    let reply: BotView
    if permanently {
      reply = try await host.deleteBotChat(botId: bot.id, chatId: chat.id)
    } else {
      reply = try await host.archiveBotChat(botId: bot.id, chatId: chat.id)
    }
    guard context.accepts(reply), reply.chats != nil, let updated = context.live,
      updated.chats != nil, updated.chat(id: chat.id) == reply.chat(id: chat.id)
    else { return nil }

    var undo: UndoArchive?
    // Deleting the last populated main chat can synthesize a new blank with the same ID.
    // It is a valid navigation destination, but never evidence that the draft key is free.
    let remaining = updated.chat(id: chat.id)
    let newBlank =
      !empty && remaining?.kind == .main && remaining?.archived == false
      && remaining?.sessionId == nil && updated.defaultChat?.id == chat.id
    if let archived = remaining, !newBlank {
      guard !permanently, archived.archived, archived.createdAt == chat.createdAt,
        archived.sessionId == sessionId
      else { return nil }
      undo = .restore(BotChatTarget(item: HostBot(host: host, bot: updated), chat: archived), protecting: main)
    } else if permanently {
      if let original, original.pending == nil, original.held.isEmpty,
        await store.flushAndWait(), let latest = context.live, latest.chats != nil,
        latest.chat(id: chat.id) == nil, store.draft(source, on: host.id) == original
      {
        let records = original.items.map(\.attachment.id)
        store.remove(source, on: host.id)
        if !records.isEmpty { host.removeAttachments(records) }
      }
    } else if empty && chat.kind != .channel {
      // Only a literal main key can be picked up by a later default. Reserve it for Undo.
      var draftKey = source
      if removingMain, let original {
        let reserved = source + "/undo/\(UUID().uuidString)"
        if store.moveDraft(from: source, to: reserved, on: host.id, matching: original) {
          draftKey = reserved
        }
      }
      undo = .reopen(self, draftKey, original)
    }
    guard let latest = context.live, latest.chat(id: chat.id) == updated.chat(id: chat.id) else { return nil }
    app.botChatGone = BotChatGone(chat: key, next: latest.defaultChat?.id ?? "main")
    return (latest, undo)
  }
}

enum UndoArchive {
  case restore(BotChatTarget, protecting: BotFirstMessageTarget?)
  case reopen(BotChatTarget, String, SessionDraft?, created: BotChat? = nil)

  mutating func apply(in app: AppModel) async throws -> Bool {
    switch self {
    case .restore(let target, let main):
      return try await target.restore(protecting: main)
    case .reopen(let target, let source, let draft, let created):
      let host = target.host
      let store = app.draftStore
      let changes = BotChatChanges.shared
      let botId = target.bot.id
      let creating = BotNewChatTarget(hostId: host.id, botId: botId)
      guard app.sharesCore(with: host.app), target.context.live != nil, draft?.pending == nil, draft?.held.isEmpty != false,
        changes.creating.insert(creating).inserted
      else { return false }
      defer { changes.creating.remove(creating) }

      func hasOriginal() -> Bool {
        app.sharesCore(with: host.app) && store.draft(source, on: host.id) == draft
      }
      guard hasOriginal(), let before = try await target.confirmedBot(includingOpenChats: draft != nil),
        let live = target.context.live, hasOriginal()
      else { return false }

      func renamed(_ chat: BotChat, from slot: BotChat) -> Bool {
        guard !target.chat.title.isEmpty else { return false }
        var expected = slot
        expected.title = target.chat.title
        expected.titleManuallySet = true
        expected.updatedAt = chat.updatedAt
        return chat == expected
      }

      let slot: BotChat
      if let created, let existing = before.chat(id: created.id) {
        // A rename can have succeeded even if its answer did not arrive.
        guard existing == created || renamed(existing, from: created) else { return false }
        slot = existing
      } else {
        // Restoring a session can remove the placeholder main. If it remains, newChat
        // still creates a separate user slot. Never write to the placeholder itself.
        for bot in [before, live] {
          guard !target.hasOtherEmptyUserChat(in: bot) else { return false }
          if let old = bot.chat(id: target.chat.id) {
            guard old.kind == .main, !old.archived, old.sessionId == nil, old.title.isEmpty,
              old.createdAt == bot.createdAt, draft == nil || source != target.key.draftKey
            else { return false }
          }
        }
        let result = try await host.newBotChat(botId)
        // A reused slot can have been outside the visible window. On creation the
        // host stamps the new slot and the Bot with the same new timestamp.
        guard target.context.accepts(result.bot), !result.chatId.isEmpty,
          before.chat(id: result.chatId) == nil, live.chat(id: result.chatId) == nil,
          let fresh = result.bot.chat(id: result.chatId), fresh.kind == .user,
          fresh.sessionId == nil, !fresh.archived, fresh.title.isEmpty, fresh.titleManuallySet != true,
          fresh.createdAt == fresh.updatedAt, fresh.createdAt == result.bot.updatedAt,
          result.bot.updatedAt != before.updatedAt, target.context.live?.chat(id: fresh.id) == fresh
        else { return false }
        slot = fresh
        self = .reopen(target, source, draft, created: slot)
      }

      let next = BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: slot.id)
      func available(_ expected: BotChat) async throws -> Bool {
        guard let latest = try await target.confirmedBot(), latest.chat(id: next.chatId) == expected,
          target.context.live?.chat(id: next.chatId) == expected, hasOriginal(),
          changes.sending[next] == nil, changes.removing[next] == nil
        else { return false }
        return store.canReceiveDraft(next.draftKey, on: host.id)
      }

      guard await store.flushAndWait(), try await available(slot) else { return false }
      if !target.chat.title.isEmpty, slot.title.isEmpty {
        let reply = try await host.renameBotChat(botId: botId, chatId: slot.id, title: target.chat.title)
        guard target.context.accepts(reply), let updated = reply.chat(id: slot.id),
          renamed(updated, from: slot), try await available(updated)
        else { return false }
      }
      guard let draft else { return true }
      return store.moveDraft(from: source, to: next.draftKey, on: host.id, matching: draft)
    }
  }
}

/// One writer per restored composer. Replacing it invalidates late upload and disk callbacks.
@MainActor final class FirstDraftWriter {
  let target: BotFirstMessageTarget
  private weak var host: HostModel?
  private weak var app: AppModel?
  private weak var store: DraftStore?
  private let accountId: String?
  private let botCreated: Double?
  private let chatCreated: Double?
  private(set) var draft: SessionDraft
  private(set) var showingFirst = false
  var active = true

  var editor: SessionDraft {
    if showingFirst, let message = draft.firstMessage { return message }
    return SessionDraft(
      text: draft.text, items: draft.items, surfaces: draft.surfaces, appliedShares: draft.appliedShares,
      sharedFiles: draft.sharedFiles, firstStart: draft.firstStart)
  }

  init(
    target: BotFirstMessageTarget, attachments: DraftAttachments, initial: SessionDraft?, app: AppModel, host: HostModel
  ) {
    self.target = target
    self.host = host
    self.app = app
    store = app.draftStore
    accountId = app.account.signedInId.value
    botCreated = host.bot(target.botId)?.createdAt
    chatCreated = host.bot(target.botId)?.chat(id: target.chatId)?.createdAt
    draft = initial ?? SessionDraft(text: "")
    if BotChatChanges.shared.sending[target] == nil { showUnansweredIfEmpty() }
    attachments.persistSharedDraft = { [weak self, weak attachments] in
      guard let self, let attachments else { return false }
      return await self.persist(attachments)
    }
  }

  var isCurrent: Bool { active && sameOwner }

  var sameOwner: Bool {
    guard let app, let host, app.host(target.hostId) === host, !host.wasRemoved,
      app.draftStore === store, app.account.signedInId.value == accountId
    else { return false }
    guard let bot = host.bot(target.botId), let chat = bot.chat(id: target.chatId) else {
      return !host.botsLoadedLive
    }
    return (botCreated == nil || bot.createdAt == botCreated) && (chatCreated == nil || chat.createdAt == chatCreated)
  }

  /// Offer the original for a manual retry only when there is no later edit.
  func showUnansweredIfEmpty() {
    showingFirst = draft.firstMessage != nil && editor.isEmpty
  }

  /// Register the request before clearing the editor. Even an edit before the send task
  /// starts now writes the same outgoing snapshot.
  func beginSend(_ send: PendingSend, message: SessionDraft, replacing pending: PendingSend? = nil) -> Bool {
    if let pending {
      guard isCurrent,
        let next = store?.retryFirstSend(
          send, message: message, for: target, replacing: pending, in: draft)
      else { return false }
      update(next)
      return true
    }
    let next = draft.editingFirst(message).sendingFirst(send)
    guard isCurrent, store?.saveFirstDraft(next, for: target, replacing: draft) == true else { return false }
    update(next)
    return true
  }

  func stillAwaiting(_ send: PendingSend) -> Bool {
    guard let saved = store?.draft(target.draftKey, on: target.hostId) else { return false }
    return saved.pending == send.awaitingReply && saved.firstMessage == draft.firstMessage
  }

  func update(_ saved: SessionDraft) {
    draft = saved
    showingFirst = false
  }

  func save(_ value: SessionDraft) {
    guard isCurrent, BotChatChanges.shared.removing[target] == nil else { return }
    var value = value
    let current = editor
    if Set(current.appliedShares ?? []) == Set(value.appliedShares ?? []) {
      value.appliedShares = current.appliedShares
    }
    guard current != value else { return }
    let next = draft.editingFirst(value)
    guard store?.saveFirstDraft(next, for: target, replacing: draft) == true else { return }
    update(next)
  }

  func persist(_ attachments: DraftAttachments) async -> Bool {
    guard isCurrent, draft.pending == nil, let app, app.lock.canProcessShares, let host, host.botsLoadedLive,
      BotChatChanges.shared.sending[target] == nil, BotChatChanges.shared.removing[target] == nil,
      let store, attachments.host === host, let chat = host.bot(target.botId)?.defaultChat,
      chat.id == target.chatId, chat.sessionId?.isEmpty != false
    else { return false }
    let connection = host.welcomeGeneration
    let saved = attachments.saved
    var expected = draft
    expected.items = saved.items
    expected.surfaces = saved.surfaces
    expected.sharedFiles = attachments.sharedFiles
    guard !expected.isEmpty, store.saveFirstDraft(expected, for: target, replacing: draft) else { return false }
    draft = expected
    guard await store.flushFirstDraft(expected, for: target),
      !Task.isCancelled, isCurrent, app.lock.canProcessShares, host.botsLoadedLive,
      host.welcomeGeneration == connection, BotChatChanges.shared.sending[target] == nil,
      BotChatChanges.shared.removing[target] == nil,
      host.bot(target.botId)?.defaultChat?.id == target.chatId,
      host.bot(target.botId)?.defaultChat?.sessionId?.isEmpty != false, draft == expected,
      attachments.saved.items == expected.items, attachments.saved.surfaces == expected.surfaces,
      attachments.sharedFiles == expected.sharedFiles,
      store.draft(target.draftKey, on: target.hostId) == expected
    else { return false }
    return true
  }
}

/// When the computer is asked about a first message without an answer: once there is one, and again
/// each time the computer is back.
struct FirstSendCheck: Hashable {
  let pending: PendingSend?
  let connected: Bool
  let round: Int
}

/// Keeps an empty chat's draft as it changes, and asks the computer whether it still holds the
/// attachments of one put back.
struct FirstDraftKeeper: ViewModifier {
  let text: String
  let attachments: DraftAttachments?
  let keep: () -> Void

  func body(content: Content) -> some View {
    content
      .onChange(of: text) { keep() }
      .onChange(of: attachments?.saved.items) { keep() }
      .onChange(of: attachments?.saved.surfaces) { keep() }
      .onChange(of: attachments?.sharedFiles) { keep() }
      .task(id: attachments.map(ObjectIdentifier.init)) { await attachments?.confirmRestored() }
  }
}

/// A Bot chat archived or deleted outside its own page, and the chat to show in its place. The same
/// chat can go again after an Undo, so each has an identity.
struct BotChatGone: Equatable {
  let id = UUID()
  let chat: BotFirstMessageTarget
  let next: String
}

/// A chat of a Bot asked for from the list beside its page. The page stays when the route names it
/// already, or names another chat of the same Bot, so it has to be told.
struct BotChatAsked: Equatable {
  let id = UUID()
  let chat: BotFirstMessageTarget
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
    let offline = target.current == nil || busy
    let choices = target.choices
    var items: [PopItem] = []
    if choices.rename {
      items.append(
        .row(String(localized: "Rename"), icon: .rename, disabled: offline) {
          self.name = target.title
          self.renaming = target
        })
      if choices.makeMain {
        items.append(
          .row(String(localized: "Make it the main chat"), icon: .home, disabled: offline) {
            self.makeMain(target, in: app)
          })
      }
    }
    if let id = target.sessionId, !id.isEmpty {
      let unread = host.summary(id)?.attention == .unread
      items.append(
        .row(
          unread ? String(localized: "Mark as read") : String(localized: "Mark as unread"),
          icon: unread ? .checkDouble : .inbox, disabled: offline
        ) {
          self.run(target) { live in
            guard live.sessionId == id else { return }
            try await host.client.markUnread(id, unread: !unread)
          }
        })
    }
    if choices.delete {
      if !items.isEmpty { items.append(.line) }
      if choices.archive {
        items.append(
          .row(String(localized: "Archive"), icon: .archiveBox, disabled: offline) {
            self.remove(target, permanently: false, in: app)
          })
      } else if chat.archived {
        items.append(
          .row(String(localized: "Restore"), icon: .undo, disabled: offline) { self.restore(target) })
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
    guard !title.isEmpty else { return }
    run(target) { live in
      guard live.choices.rename else { return }
      _ = try await live.host.renameBotChat(botId: live.bot.id, chatId: live.chat.id, title: title)
    }
  }

  private func makeMain(_ target: BotChatTarget, in app: AppModel) {
    run(target) { live in
      guard live.choices.makeMain else { return }
      let reply = try await live.host.setBotDefaultChat(botId: live.bot.id, chatId: live.chat.id)
      guard live.context.accepts(reply), reply.defaultChat?.id == live.chat.id,
        live.context.live?.defaultChat?.id == live.chat.id
      else { return }
      app.toast = Toast(
        message: String(localized: "“\(live.title)” is now the main chat"), action: String(localized: "OK")
      ) {}
    }
  }

  func restore(_ target: BotChatTarget) {
    run(target) { live in
      if try await live.restore() == false { self.failure = String(localized: "\(1) failed") }
    }
  }

  func remove(_ target: BotChatTarget, permanently: Bool, in app: AppModel) {
    // Retire a pending Send tap synchronously, before run schedules the request.
    if !permanently, !busy, target.sessionId?.isEmpty != false, target.current != nil {
      BotChatChanges.shared.recordings.beforeArchive(target.key)
    }
    run(target) { live in
      let wasMain = live.bot.isDefaultChat(live.chat)
      let title = live.title
      guard let (updated, undo) = try await live.remove(permanently: permanently, in: app) else {
        if live.context.snapshot != nil { self.failure = String(localized: "\(1) failed") }
        return
      }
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
      Self.report(message, undo: undo.map { [$0] } ?? [], in: app)
    }
  }

  private static func report(_ message: String, undo: [UndoArchive], in app: AppModel, retry: Bool = false) {
    guard !undo.isEmpty else {
      app.toast = Toast(message: message, action: String(localized: "OK")) {}
      return
    }
    var used = false
    app.toast = Toast(
      message: message, action: retry ? String(localized: "Try again") : nil, seconds: retry ? 8 : 5
    ) { [weak app] in
      guard let app, !used else { return }
      used = true
      Task {
        let ordered = undo.sorted { first, second in
          if case .restore = first, case .reopen = second { return true }
          return false
        }
        var failed: [UndoArchive] = []
        for var change in ordered {
          if (try? await change.apply(in: app)) != true { failed.append(change) }
        }
        if !failed.isEmpty {
          report(String(localized: "\(failed.count) failed"), undo: failed, in: app, retry: true)
        }
      }
    }
  }

  private func run(_ target: BotChatTarget, _ operation: @escaping @MainActor (BotChatTarget) async throws -> Void) {
    guard !busy, target.current != nil else { return }
    busy = true
    Task {
      defer { busy = false }
      guard let live = target.current else { return }
      do {
        try await operation(live)
      } catch {
        if target.context.snapshot != nil { failure = target.host.words(for: error) }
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
          .disabled(actions.busy || target.current?.choices.rename != true)
      }
      .alert(
        actions.deleting.map { String(localized: "Delete “\($0.title)”?") } ?? "",
        isPresented: Binding(get: { actions.deleting != nil }, set: { if !$0 { actions.deleting = nil } }),
        presenting: actions.deleting
      ) { target in
        Button("Delete permanently", role: .destructive) {
          actions.remove(target, permanently: true, in: app)
        }
        .disabled(actions.busy || target.current?.canRemove != true)
        if target.choices.archive {
          Button("Archive instead") { actions.remove(target, permanently: false, in: app) }
            .disabled(actions.busy || target.current?.canRemove != true)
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
    let targets = chats.compactMap { chat -> BotChatTarget? in
      if operation == .read, chat.sessionId?.isEmpty != false { return nil }
      return BotChatTarget(item: item, chat: chat)
    }
    perform(operation, targets: targets, in: app, finished: finished)
  }

  func perform(
    _ operation: Batch, targets: [BotChatTarget], in app: AppModel, finished: @escaping (Set<String>) -> Void
  ) {
    guard !busy, let first = targets.first, app.sharesCore(with: first.host.app), first.context.live != nil else { return }
    busy = true
    Task {
      defer { busy = false }
      var failed = Set<String>()
      var undo: [UndoArchive] = []
      var movedMain = false
      var count = 0
      let main = operation == .archive ? targets.first { $0.chat.kind == .main && $0.sessionId == nil }?.key : nil
      for original in targets {
        let chat = original.chat
        guard original.host === first.host, original.bot.id == first.bot.id,
          chat.archived == first.chat.archived, let target = original.current
        else {
          failed.insert(chat.id)
          continue
        }
        do {
          switch operation {
          case .read:
            guard !chat.archived, let id = target.sessionId, !id.isEmpty else {
              failed.insert(chat.id)
              continue
            }
            try await target.host.client.markUnread(id, unread: false)
          case .restore:
            guard try await target.restore() else {
              failed.insert(chat.id)
              continue
            }
          case .archive, .delete:
            guard
              let (_, change) = try await target.remove(
                permanently: operation == .delete, in: app, protecting: main)
            else {
              failed.insert(chat.id)
              continue
            }
            if target.bot.isDefaultChat(chat) { movedMain = true }
            if let change { undo.append(change) }
          }
          count += 1
        } catch {
          failed.insert(chat.id)
        }
      }
      guard let bot = first.context.snapshot else {
        finished([])
        return
      }
      finished(failed)
      let failures = String(localized: "\(failed.count) failed")
      guard count > 0, operation == .archive || operation == .delete else {
        if !failed.isEmpty { failure = failures }
        return
      }
      var message =
        operation == .archive
        ? String(localized: "Archived \(count) chats", table: "Yuyu")
        : String(localized: "Deleted \(count) chats", table: "Yuyu")
      if movedMain, let next = bot.defaultChat, next.sessionId != nil {
        let name = BotDisplay.chatTitle(next, bot: bot, on: first.host)
        message += " · " + String(localized: "“\(name)” is now the main chat")
      }
      if !failed.isEmpty { message += " · " + failures }
      Self.report(message, undo: undo, in: app)
    }
  }
}
