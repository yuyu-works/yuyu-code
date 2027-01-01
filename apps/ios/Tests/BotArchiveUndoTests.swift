import Foundation
import Testing
import YuyuKit

@main struct ArchiveTests {
  static func main() async { exit(await Testing.__swiftPMEntryPoint() as CInt) }
}

struct HostBot {
  let host: HostModel
  let bot: BotView
}

enum BotDisplay {
  static func chatTitle(_ chat: BotChat, bot: BotView, on host: HostModel) -> String { chat.title }
}

final class AppModel {
  let draftStore = DraftStore(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
  let computer = HostModel()
  var toast: Toast?
  var botChatGone: BotChatGone?
  var account: AppModel { self }
  var signedInId: AppModel { self }
  var value: String?
  var lock: AppModel { self }
  var locked = false

  init() { computer.app = self }
  func sharesCore(with other: AppModel?) -> Bool { self === other }
  func host(_ id: String) -> HostModel? { id == computer.id ? computer : nil }
}

/// Only the Bot mutations used by the tests. A view with no open chats gets a main
/// placeholder. Restoring a personal session promotes it and drops that placeholder.
final class HostModel {
  weak var app: AppModel?
  let id = "host"
  var wasRemoved = false
  var welcomeGeneration = 1
  var botsLoadedLive = true
  var removingEmptyMainChats = Set<String>()
  var view = BotView(
    id: "bot", name: "Bot", handle: "bot", defaultChatId: "main",
    chats: [
      BotChat(id: "main", kind: .main, createdAt: 1, updatedAt: 1),
      BotChat(id: "B", kind: .user, sessionId: "sB", createdAt: 12, updatedAt: 12),
    ], createdAt: 1, updatedAt: 20)
  var latest: BotView?
  var page: BotChatsResult?
  var pageReads = 0
  var omitted: BotChat?
  var calls: [String] = []
  var failing: Set<String> = []
  var after: ((String) -> Void)?
  var item: HostBot { HostBot(host: self, bot: view) }
  var client: Client { Client(host: self) }

  struct Client {
    let host: HostModel
    func markUnread(_ id: String, unread: Bool) async throws { fatalError() }
    func bot(_ id: String) async throws -> BotView { host.latest ?? host.view }

    func botChats(_ id: String, archived: Bool, before: BotChatPage.Cursor) async throws -> BotChatsResult {
      let window = host.latest ?? host.view
      #expect(id == window.id)
      #expect(!archived)
      #expect(before == window.chatCursor(archived: false))
      host.pageReads += 1
      guard let page = host.page else { throw URLError(.timedOut) }
      host.after?("page")
      return page
    }
  }

  func bot(_ id: String) -> BotView? { id == view.id ? view : nil }
  func words(for error: any Error) -> String { "error" }
  func removeAttachments(_ ids: [String]) { Issue.record("Removed attachments") }
  func deleteBotChat(botId: String, chatId: String) async throws -> BotView { fatalError() }

  private func record(_ call: String) throws {
    calls.append(call)
    if failing.contains(call) { throw URLError(.timedOut) }
    view.updatedAt += 1
  }

  func archiveBotChat(botId: String, chatId: String) async throws -> BotView {
    try record("archive " + chatId)
    var chats = view.allChats
    let index = try #require(chats.firstIndex { $0.id == chatId })
    if chats[index].sessionId == nil {
      if chats.count(where: { !$0.archived }) <= 1 { return view }
      chats.remove(at: index)
    } else {
      chats[index].archived = true
      chats[index].updatedAt = view.updatedAt
    }
    view.chats = chats
    view.mainSessionId = nil
    view.defaultChatId = chats.first { $0.isDefaultCandidate }?.id
    view.mainSessionId = view.defaultChat?.sessionId
    if !chats.contains(where: { !$0.archived }) {
      view.chats?.insert(BotChat(id: "main", kind: .main, createdAt: 1, updatedAt: 1), at: 0)
    }
    return view
  }

  func restoreBotChat(botId: String, chatId: String) async throws -> BotView {
    try record("restore " + chatId)
    var chats = view.allChats
    let index = try #require(chats.firstIndex { $0.id == chatId })
    chats[index].archived = false
    chats[index].updatedAt = view.updatedAt
    if view.mainSessionId == nil, chats[index].isDefaultCandidate {
      view.defaultChatId = chatId
      view.mainSessionId = chats[index].sessionId
      chats.removeAll { $0.kind == .main && $0.sessionId == nil && !$0.archived }
    }
    view.chats = chats
    let reply = view
    after?("restore")
    return reply
  }

  func newBotChat(_ botId: String) async throws -> BotNewChatResult {
    if let omitted { view.chats?.append(omitted) }
    if let slot = view.allChats.first(where: { $0.kind == .user && !$0.archived && $0.sessionId == nil }) {
      calls.append("reuse " + slot.id)
      return BotNewChatResult(chatId: slot.id, bot: view)
    }
    try record("new")
    let slot = BotChat(id: "new", kind: .user, createdAt: view.updatedAt, updatedAt: view.updatedAt)
    view.chats = view.allChats + [slot]
    let reply = BotNewChatResult(chatId: slot.id, bot: view)
    after?("new")
    return reply
  }

  func renameBotChat(botId: String, chatId: String, title: String) async throws -> BotView {
    try record("rename " + chatId)
    let index = try #require(view.chats?.firstIndex { $0.id == chatId })
    view.chats?[index].title = title
    view.chats?[index].titleManuallySet = true
    let now = view.updatedAt
    view.chats?[index].updatedAt = now
    let reply = view
    after?("rename")
    return reply
  }
}

@Suite(.serialized) struct BotArchiveUndoTests {
  let app = AppModel()
  let actions = BotChatActions()
  var host: HostModel { app.computer }
  var store: DraftStore { app.draftStore }
  let original = SessionDraft(
    text: "unsent",
    items: [
      .init(
        attachment: YuyuKit.Attachment(id: "upload", type: "file", name: "notes"), mention: "@notes",
        shareKey: "share/0", shareDestination: .bot(hostId: "host", botId: "bot"))
    ], appliedShares: [UUID()])

  func save(_ draft: SessionDraft, in chat: String) async {
    let saved = await store.saveAndFlush(draft, for: "bot-chat/bot/" + chat, on: host.id)
    #expect(saved)
  }

  func cold(_ chat: String) -> SessionDraft? {
    DraftStore(folder: store.folder).draft("bot-chat/bot/" + chat, on: host.id)
  }

  func archive() async -> Set<String> {
    await withCheckedContinuation { done in
      actions.perform(.archive, on: host.view.allChats, of: host.item, in: app) { done.resume(returning: $0) }
    }
  }

  func waitFor(_ finished: () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(3)
    while !finished(), ContinuousClock.now < end { await Task.yield() }
    try #require(finished())
  }

  func archiveMain() async throws {
    let main = try #require(host.view.chat(id: "main"))
    actions.remove(BotChatTarget(item: host.item, chat: main), permanently: false, in: app)
    try await waitFor { !actions.busy }
  }

  func undo() async throws {
    let note = try #require(app.toast)
    note.undo()
    app.toast = nil
    try await waitFor {
      app.toast != nil
        || host.view.allChats.contains { chat in
          chat.kind == .user && store.draft("bot-chat/bot/" + chat.id, on: host.id) == original
        }
    }
  }

  @Test func restoresRecordsBeforeReopeningTheDraft() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    await save(original, in: "main")
    #expect(await archive().isEmpty)
    #expect(host.view.allChats.filter { !$0.archived }.map(\.id) == ["main"])
    #expect(cold("main") == nil)
    try await undo()
    #expect(host.calls == ["archive main", "archive B", "restore B", "new"])
    #expect(host.view.chat(id: "main") == nil)
    #expect(host.view.chat(id: "B")?.sessionId == "sB")
    #expect(cold("new") == original)
    #expect(app.toast == nil)
  }

  @Test(arguments: [false, true])
  func protectsDraftWhenOnlyAnExistingEmptyUserChatRemains(hasDraft: Bool) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[1].sessionId = nil
    await save(original, in: "main")
    let other = SessionDraft(text: "B's draft")
    if hasDraft { await save(other, in: "B") }
    let main = try #require(host.view.chat(id: "main"))
    try await archiveMain()
    #expect(host.calls.isEmpty)
    #expect(actions.failure != nil)
    #expect(host.view.chat(id: "main") == main)
    #expect(cold("main") == original)
    #expect(cold("B") == (hasDraft ? other : nil))
  }

  @Test func retryKeepsTheOriginalAndDoesNotRepeatSuccessfulRestores() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    await save(original, in: "main")
    #expect(await archive().isEmpty)
    host.failing = ["new"]
    try await undo()
    #expect(host.calls == ["archive main", "archive B", "restore B", "new"])
    try #require(app.toast?.action == String(localized: "Try again"))
    host.failing = []
    try await undo()
    #expect(host.calls == ["archive main", "archive B", "restore B", "new", "new"])
    #expect(cold("new") == original)
  }

  @Test func aPlaceholderIsNotAUserSlotEvenWhenRestoreFails() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    await save(original, in: "main")
    #expect(await archive().isEmpty)
    host.failing = ["restore B"]
    try await undo()
    try await waitFor { app.toast != nil }
    #expect(host.calls == ["archive main", "archive B", "restore B", "new"])
    #expect(cold("main") == nil)
    #expect(cold("new") == original)
    host.failing = []
    let retry = try #require(app.toast)
    try #require(retry.action == String(localized: "Try again"))
    retry.undo()
    app.toast = nil
    try await waitFor { host.view.chat(id: "B")?.archived == false || app.toast != nil }
    #expect(host.calls == ["archive main", "archive B", "restore B", "new", "restore B"])
    #expect(cold("new") == original)
  }

  @Test func retriesJustTheRenameOfItsOwnSlot() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[0].title = "Original"
    await save(original, in: "main")
    try await archiveMain()
    host.failing = ["rename new"]
    try await undo()
    #expect(cold("new") == nil)
    try #require(app.toast?.action == String(localized: "Try again"))
    host.failing = []
    try await undo()
    #expect(host.calls == ["archive main", "new", "rename new", "rename new"])
    #expect(host.view.chat(id: "new")?.title == "Original")
    #expect(cold("new") == original)
  }

  @Test(arguments: ["new", "rename", "connection", "occupied", "remote"])
  func lateRepliesNeverMoveTheOriginalIntoAnotherChat(_ change: String) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[0].title = "Original"
    await save(original, in: "main")
    try await archiveMain()
    let other = SessionDraft(text: "different")
    host.after = { step in
      if change == step { host.view.chats?[1].createdAt = 999 }
      if step == "new", change == "connection" { host.welcomeGeneration += 1 }
      if step == "new", change == "occupied" { store.save(other, for: "bot-chat/bot/new", on: host.id) }
      if step == "rename", change == "remote" {
        host.latest = host.view
        host.latest?.chats?[1].title = "Later"
      }
    }
    defer { host.after = nil }
    try await undo()
    #expect(await store.flushAndWait())
    #expect(cold("new") == (change == "occupied" ? other : nil))
    if change != "connection" { #expect(app.toast?.action == String(localized: "Try again")) }
    if change == "occupied" { #expect(host.calls == ["archive main", "new"]) }
  }

  @Test func avoidsAReusedSlotEvenIfTheListMissedIt() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[0].title = "Original"
    await save(original, in: "main")
    try await archiveMain()
    let initial = host.view
    let other = SessionDraft(text: "other chat")
    await save(other, in: "existing")
    host.latest = initial
    host.latest?.chats?.append(BotChat(id: "existing", kind: .user, createdAt: 10, updatedAt: 10))
    try await undo()
    #expect(host.calls == ["archive main"])
    #expect(cold("existing") == other)
    try #require(app.toast?.action == String(localized: "Try again"))
    host.latest = nil
    try await undo()
    #expect(host.calls == ["archive main", "new", "rename new"])
    #expect(cold("existing") == other)
    #expect(cold("new") == original)
  }

  @Test func retriesAnUnconfirmedRenameWithoutRenamingAgain() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[0].title = "Original"
    await save(original, in: "main")
    try await archiveMain()
    host.after = { step in
      if step == "rename" {
        host.latest = host.view
        host.latest?.chats?[1].createdAt = 1000
      }
    }
    defer { host.after = nil }
    try await undo()
    #expect(cold("new") == nil)
    try #require(app.toast?.action == String(localized: "Try again"))
    host.latest = nil
    try await undo()
    #expect(host.calls == ["archive main", "new", "rename new"])
    #expect(cold("new") == original)
  }

  @Test func keepsOtherDraftOnTheOnlyOpenMain() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[1].sessionId = nil
    await save(original, in: "B")
    let other = SessionDraft(text: "main chat")
    await save(other, in: "main")
    let b = try #require(host.view.chat(id: "B"))
    actions.remove(BotChatTarget(item: host.item, chat: b), permanently: false, in: app)
    try await waitFor { !actions.busy }
    try await undo()
    #expect(host.calls == ["archive B", "new"])
    #expect(cold("main") == other)
    #expect(cold("B") == nil)
    #expect(cold("new") == original)
  }

  @Test func refusesAnOldSlotFirstSeenInTheNewChatReply() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    host.view.chats?[0].title = "Original"
    await save(original, in: "main")
    try await archiveMain()
    let before = host.view
    host.omitted = BotChat(id: "existing", kind: .user, createdAt: 10, updatedAt: 10)
    try await undo()
    #expect(host.calls == ["archive main", "reuse existing"])
    #expect(host.view.chat(id: "existing") == host.omitted)
    #expect(cold("existing") == nil)
    try #require(app.toast?.action == String(localized: "Try again"))
    host.omitted = nil
    host.view = before
    try await undo()
    #expect(host.calls == ["archive main", "reuse existing", "new", "rename new"])
    #expect(cold("new") == original)
  }
}

extension BotArchiveUndoTests {
  private func mark(open: Int, more: Bool, offset: Int = 0) throws -> BotChatPage {
    try JSONValue.object([
      "open": ["total": .int(open), "before": more ? ["at": .int(100 + offset), "id": .string("p\(offset)")] : .null],
      "archived": ["total": 0, "before": .null], "removed": [],
    ]).decode()
  }

  private func page(_ rows: [BotChat]) throws -> BotChatsResult {
    try JSONValue.object(["chats": JSONValue(encoding: rows), "before": .null]).decode()
  }

  // bots.get always returns its own window, even after the drawer loaded the rest.
  // A default outside the newest 50 also occurs in the next page.
  private func window(
    empty: Bool, loaded: Bool = false, olderMain: Bool = false, otherId: String = "B"
  ) throws -> BotChat {
    let other = BotChat(id: otherId, kind: .user, sessionId: empty ? nil : "s" + otherId, createdAt: 12, updatedAt: 12)
    let main = BotChat(id: "main", kind: .main, createdAt: 1, updatedAt: olderMain ? 1 : 180)
    let recent = (0..<(olderMain ? 50 : 49)).map {
      BotChat(id: "p\($0)", kind: .user, sessionId: "s\($0)", createdAt: 2, updatedAt: Double(100 + $0))
    }
    var bot = host.view
    bot.chats = [main] + recent
    bot.updatedAt = 180
    bot.chatPage = try mark(open: recent.count + 2, more: true)
    host.latest = bot
    if loaded {
      bot.chats?.append(other)
      bot.chatPage = try mark(open: recent.count + 2, more: false)
    }
    host.view = bot
    host.page = try page(olderMain ? [other, main] : [other])
    return other
  }

  @Test(arguments: [false, true], [false, true])
  func keepsBothDraftsWhenAnotherEmptyChatIsOnTheNextPage(loaded: Bool, olderMain: Bool) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    _ = try window(empty: true, loaded: loaded, olderMain: olderMain)
    let other = SessionDraft(text: "independent draft")
    await save(original, in: "main")
    await save(other, in: "B")
    for _ in 0..<2 {
      try await archiveMain()
      #expect(host.calls.isEmpty)
      #expect(host.view.chat(id: "main")?.archived == false)
      #expect(app.toast == nil)
      #expect(cold("main") == original)
      #expect(cold("B") == other)
    }
  }

  @Test(arguments: [false, true])
  func reopensOnlyInANewSlotWhenTheNextPageHasNoEmptyChat(loaded: Bool) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    let other = try window(empty: false, loaded: loaded)
    await save(original, in: "main")
    try await archiveMain()
    #expect(host.calls == ["archive main"])
    #expect(cold("main") == nil)
    // The remaining 50 now fit in the first window.
    if !loaded { host.view.chats?.append(other) }
    host.view.chatPage = try mark(open: 50, more: false)
    host.latest = nil
    host.failing = ["new"]
    try await undo()
    try #require(app.toast?.action == String(localized: "Try again"))
    host.failing = []
    try await undo()
    #expect(host.calls == ["archive main", "new", "new"])
    #expect(cold("new") == original)
    #expect(cold("B") == nil)
  }

  @Test func checksTheNextPageAgainBeforeUndoAndRetry() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    let other = try window(empty: false, olderMain: true)
    await save(original, in: "main")
    try await archiveMain()
    try #require(host.calls == ["archive main"])
    host.latest = nil
    host.view.chatPage = try mark(open: 51, more: true)
    // An empty slot appeared after the archive. newChat would reuse it.
    let independent = SessionDraft(text: "another draft")
    await save(independent, in: "C")
    let slot = BotChat(id: "C", kind: .user, createdAt: 12, updatedAt: 12)
    host.page = try page([slot])
    host.omitted = slot
    try await undo()
    #expect(host.calls == ["archive main"])
    #expect(cold("C") == independent)
    try #require(app.toast?.action == String(localized: "Try again"))
    host.page = try page([other])
    host.omitted = nil
    try await undo()
    #expect(host.calls == ["archive main", "new"])
    #expect(cold("new") == original)
    #expect(cold("C") == independent)
  }

  @Test func confirmsAnEmptyUserChatThatOnlyTheDrawerHasLoaded() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    let other = try window(empty: true, loaded: true)
    await save(original, in: "B")
    actions.remove(BotChatTarget(item: host.item, chat: other), permanently: false, in: app)
    try await waitFor { !actions.busy }
    try #require(host.calls == ["archive B"])
    host.latest = nil
    host.view.chatPage = try mark(open: 50, more: false)
    try await undo()
    #expect(host.calls == ["archive B", "new"])
    #expect(cold("new") == original)
    #expect(cold("B") == nil)
  }

  @Test(arguments: [
    "timeout", "short", "repeated", "missing cursor", "changed target", "conflict", "connection", "late window",
    "older window",
  ])
  func refusesUnconfirmedPages(_ reason: String) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    let other = try window(empty: false, olderMain: reason == "conflict")
    await save(original, in: "main")
    switch reason {
    case "timeout": host.page = nil
    case "short": host.page = try page([])
    case "missing cursor": host.latest?.chatPage = try mark(open: 51, more: false)
    case "older window": host.latest?.updatedAt -= 1
    case "conflict":
      var main = try #require(host.view.chat(id: "main"))
      main.sessionId = "changed"
      host.page = try page([other, main])
    case "repeated":
      host.page = try JSONValue.object([
        "chats": [["id": "B", "sessionId": "sB", "updatedAt": 12]], "before": ["at": 100, "id": "p0"],
      ]).decode()
    case "changed target": host.after = { _ in host.view.chats?[0].createdAt += 1 }
    case "connection": host.after = { _ in host.welcomeGeneration += 1 }
    default: host.after = { _ in host.latest?.updatedAt += 1 }
    }
    defer { host.after = nil }
    try await archiveMain()
    #expect(host.calls.isEmpty)
    #expect(cold("main") == original)
    #expect(BotChatChanges.shared.removing.isEmpty)
    #expect(host.removingEmptyMainChats.isEmpty)
  }

  @Test func aBlockedDraftDoesNotCancelOtherArchivesOrTheirUndo() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    _ = try window(empty: true)
    // Restoring p0 leaves the draft's chat in place while p1 is the populated default.
    host.view.defaultChatId = "p1"
    host.view.mainSessionId = "s1"
    host.latest = host.view
    await save(original, in: "main")
    let selected = host.view.allChats.filter { $0.id == "main" || $0.id == "p0" }
    let failed = await withCheckedContinuation { done in
      actions.perform(.archive, on: selected, of: host.item, in: app) { done.resume(returning: $0) }
    }
    #expect(failed == ["main"])
    #expect(host.calls == ["archive p0"])
    let note = try #require(app.toast)
    note.undo()
    app.toast = nil
    try await waitFor { host.view.chat(id: "p0")?.archived == false }
    #expect(host.calls == ["archive p0", "restore p0"])
    #expect(host.view.chat(id: "main")?.archived == false)
    #expect(cold("main") == original)
  }

  @Test func anEmptyChatWithoutADraftNeedsNoPages() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    _ = try window(empty: true)
    host.page = nil
    try await archiveMain()
    #expect(host.calls == ["archive main"])
    #expect(host.pageReads == 0)
  }
}

extension BotArchiveUndoTests {
  private func archiveSelection(_ ids: Set<String>) async -> Set<String> {
    let selected = BotChatList(host.view) { _ in nil }.chats.filter { ids.contains($0.id) }
    #expect(Set(selected.map(\.id)) == ids)
    return await withCheckedContinuation { done in
      actions.perform(.archive, on: selected, of: host.item, in: app) { done.resume(returning: $0) }
    }
  }

  private func undoRestore(_ id: String) async throws {
    let note = try #require(app.toast)
    note.undo()
    app.toast = nil
    try await waitFor { host.view.chat(id: id)?.archived == false || app.toast != nil }
  }

  // Follow a real drawer row through the same resolution and keys as BotChatView.
  private func openedDraft(_ id: String) throws -> SessionDraft? {
    let bot = host.view
    let rows = BotChatList(bot) { _ in nil }.chats
    let row = try #require(rows.first { $0.id == id })
    let target = BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: row.id)
    let route = BotChatResolution.resolve(
      bot: bot, hostId: host.id, requestedChatId: row.id, allowDefaultFallback: row.sessionId != nil,
      firstSendState: BotFirstMessageState(target: target))
    #expect(route.chat == row)
    #expect(route.effectiveChatId == id)
    #expect(route.sessionId == row.sessionId)
    let resolved = BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: route.effectiveChatId)
    return DraftStore(folder: store.folder).draft(route.sessionId ?? resolved.draftKey, on: host.id)
  }

  @Test(arguments: [false, true], [false, true])
  func keepsTheDraftAccessibleWhenUndoWouldDropMain(loaded: Bool, olderMain: Bool) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    _ = try window(empty: true, loaded: loaded, olderMain: olderMain)
    await save(original, in: "main")
    let other = SessionDraft(text: "B's draft")
    await save(other, in: "B")
    let session = SessionDraft(text: "p0's draft")
    #expect(await store.saveAndFlush(session, for: "s0", on: host.id))
    let failed = await archiveSelection(["main", "p0"])
    // On the affected build only p0 succeeds. Exercise its Undo before checking reachability.
    if app.toast != nil { try await undoRestore("p0") }
    #expect(try openedDraft("main") == original)
    #expect(try openedDraft("p0") == session)
    #expect(cold("p0") == nil)
    #expect(cold("B") == other)
    #expect(host.pageReads == (loaded ? 0 : 1))
    #expect(failed == ["main", "p0"])
    #expect(actions.failure != nil)
    #expect(host.calls.isEmpty)
  }

  @Test(arguments: [false, true])
  func retriesTheSelectionAfterOnlyTheOpenPageTimedOut(olderMain: Bool) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    let last = try window(empty: false, loaded: true, olderMain: olderMain, otherId: "Z")
    await save(original, in: "main")
    let tail = host.page
    host.page = nil
    let failed = await archiveSelection(["main", "p0"])
    if app.toast != nil { try await undoRestore("p0") }
    #expect(host.pageReads == 1)
    #expect(try openedDraft("main") == original)
    try #require(failed == ["main", "p0"])
    #expect(actions.failure != nil)
    #expect(host.calls.isEmpty)
    actions.failure = nil
    host.page = tail
    #expect(await archiveSelection(failed).isEmpty)
    #expect(host.pageReads == 2)
    #expect(host.calls == ["archive main", "archive p0"])
    // Restored p0 is now recent. With 51 open rows only Z falls outside the first window.
    host.latest = nil
    host.page = try page([last])
    let restored = try mark(open: olderMain ? 51 : 50, more: false)
    let first = try mark(open: 51, more: true, offset: 1)
    host.after = { step in
      if step == "restore" {
        host.view.chatPage = restored
        if olderMain {
          host.latest = host.view
          host.latest?.chats?.removeAll { $0.id == "Z" }
          host.latest?.chatPage = first
        }
      } else if step == "new" {
        host.latest = nil
      }
    }
    defer { host.after = nil }
    try await undo()
    #expect(host.pageReads == (olderMain ? 3 : 2))
    #expect(host.calls == ["archive main", "archive p0", "restore p0", "new"])
    #expect(try openedDraft("new") == original)
    #expect(try openedDraft("p0") == nil)
    #expect(try openedDraft("Z") == nil)
    #expect(cold("main") == nil)
  }

  @Test(arguments: [false, true])
  func undoRechecksTheDefaultAndTheCurrentDraftOnRetry(eventArrived: Bool) async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    _ = try window(empty: true, loaded: true)
    host.view.defaultChatId = "p1"
    host.view.mainSessionId = "s1"
    host.latest = nil
    await save(original, in: "main")
    #expect(await archiveSelection(["main", "p0"]) == ["main"])
    host.failing = ["restore p0"]
    try await undoRestore("p0")
    try #require(app.toast?.action == String(localized: "Try again"))
    host.failing = []
    var changed = host.view
    changed.defaultChatId = "main"
    changed.mainSessionId = nil
    host.latest = changed
    if eventArrived { host.view = changed }
    let edit = SessionDraft(text: "later", items: original.items)
    await save(edit, in: "main")
    try await undoRestore("p0")
    #expect(host.calls == ["archive p0", "restore p0"])
    #expect(try openedDraft("main") == edit)
    try #require(app.toast?.action == String(localized: "Try again"))
    host.latest = nil
    host.view.defaultChatId = "p1"
    host.view.mainSessionId = "s1"
    try await undoRestore("p0")
    #expect(host.calls == ["archive p0", "restore p0", "restore p0"])
    #expect(try openedDraft("main") == edit)
    #expect(try openedDraft("p0") == nil)
  }

  @Test func aChannelCanStillBeArchivedAndRestoredBesideABlockedMain() async throws {
    defer { try? FileManager.default.removeItem(at: store.folder) }
    _ = try window(empty: true, loaded: true)
    host.view.chats?[2].kind = .channel
    host.latest = nil
    await save(original, in: "main")
    #expect(await archiveSelection(["main", "p0", "p1"]) == ["main", "p0"])
    try await undoRestore("p1")
    #expect(host.calls == ["archive p1", "restore p1"])
    #expect(try openedDraft("main") == original)
    #expect(try openedDraft("p1") == nil)
  }
}
