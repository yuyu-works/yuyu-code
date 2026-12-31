import Foundation

/// Hosts that send a window of chats include a separate cursor for each list.
public struct BotChatPage: Codable, Hashable, Sendable {
  public struct Cursor: Codable, Hashable, Sendable {
    let at: Double
    let id: String

    func isOlder(than other: Self) -> Bool {
      at < other.at || (at == other.at && id.utf16.lexicographicallyPrecedes(other.id.utf16))
    }
  }

  struct Mark: Codable, Hashable, Sendable {
    var total: Int
    var before: Cursor?
  }

  var open: Mark
  var archived: Mark
  var removed: [String]

  subscript(archived isArchived: Bool) -> Mark {
    get { isArchived ? archived : open }
    set {
      if isArchived { archived = newValue } else { open = newValue }
    }
  }
}

public struct BotChatsResult: Decodable, Sendable {
  static let limit = 50
  let chats: [BotChat]
  let before: BotChatPage.Cursor?
}

extension BotChat {
  fileprivate var cursor: BotChatPage.Cursor { .init(at: updatedAt, id: id) }
}

extension BotView {
  public var openChatCount: Int {
    if let mark = chatPage?.open, mark.before != nil { return mark.total }
    return allChats.count { !$0.archived }
  }

  public var archivedChatCount: Int {
    if let mark = chatPage?.archived, mark.before != nil { return mark.total }
    return chats?.count { $0.archived } ?? 0
  }

  public func chatCursor(archived: Bool) -> BotChatPage.Cursor? {
    guard let mark = chatPage?[archived: archived], let before = mark.before, !before.id.isEmpty,
      let chats, chats.count(where: { $0.archived == archived }) < mark.total
    else { return nil }
    return before
  }

  /// Check a fresh host window in isolation. The drawer can retain older rows and show
  /// optimistic changes. Neither can prove that an open chat is absent.
  public func withAllOpenChats(
    isolation: isolated (any Actor)? = #isolation,
    load: (BotChatPage.Cursor) async throws -> BotChatsResult
  ) async throws -> BotView? {
    guard let page = chatPage else { return self }
    var result = self
    // Use the drawer's per-operation limit, but never accept an unfinished list.
    for _ in 0..<10 {
      guard let before = result.chatCursor(archived: false) else { break }
      try Task.checkCancellation()
      let next = try await load(before)
      // A pinned chat can appear twice. Never ignore a conflicting copy.
      guard result.appendChats(next, archived: false, before: before),
        Set(next.chats).isSubset(of: result.chats ?? [])
      else { return nil }
    }
    guard let chats = result.chats, chats.count(where: { !$0.archived }) == page.open.total,
      Set(chats.map(\.id)).count == chats.count
    else { return nil }
    return result
  }

  /// A fresh window may omit older chats by age. Keep only those outside it, never a removal
  /// or an older copy of a chat that moved between lists. See shared/bot-paging.ts.
  func keepingPages(from previous: BotView?) -> BotView {
    guard let previous, previous.createdAt == createdAt, let known = previous.chats,
      let loaded = previous.chatPage, var page = chatPage, let chats
    else { return self }
    var result = self
    let excluded = Set(chats.map(\.id)).union(page.removed)
    for archived in [false, true] {
      guard let start = page[archived: archived].before else { continue }
      let prior = known.filter { $0.archived == archived }
      let older = prior.filter { !excluded.contains($0.id) && $0.cursor.isOlder(than: start) }
      let count = chats.count { $0.archived == archived } + older.count
      guard count <= page[archived: archived].total else { continue }
      result.chats?.append(contentsOf: older)
      // A disjoint new window leaves a gap. Start at its edge instead of skipping that gap.
      if count == page[archived: archived].total {
        page[archived: archived].before = nil
      } else if let end = loaded[archived: archived].before, end.isOlder(than: start),
        prior.contains(where: { !$0.cursor.isOlder(than: start) })
      {
        page[archived: archived].before = end
      }
    }
    result.chatPage = page
    return result
  }

  mutating func appendChats(_ result: BotChatsResult, archived: Bool, before: BotChatPage.Cursor) -> Bool {
    guard chatCursor(archived: archived) == before, var page = chatPage, var chats,
      !result.chats.isEmpty, result.chats.count <= BotChatsResult.limit,
      result.chats.allSatisfy({ !$0.id.isEmpty && $0.archived == archived && $0.cursor.isOlder(than: before) })
    else { return false }
    if let next = result.before, next != result.chats.last?.cursor { return false }
    var seen = Set(chats.map(\.id)).union(page.removed)
    chats.append(contentsOf: result.chats.filter { seen.insert($0.id).inserted })
    let count = chats.count { $0.archived == archived }
    let total = page[archived: archived].total
    guard count <= total, result.before != nil || count == total else { return false }
    page[archived: archived].before = count == total ? nil : result.before
    self.chats = chats
    chatPage = page
    return true
  }
}

public enum BotChatPageLoader {
  public static let maxPages = 10

  /// Limit a single opening to a bounded run of pages, even with a moving or broken host.
  /// When the host updates the Bot while a page is in flight, `taken()` advances; discard that
  /// stale page and retry from the fresh cursor within the same `maxPages` budget.
  public static func load(
    isolation: isolated (any Actor)? = #isolation,
    maxPages: Int = maxPages,
    archived: Bool,
    liveBot: () -> BotView?,
    taken: () -> Int,
    fetch: (String, BotChatPage.Cursor) async throws -> BotChatsResult,
    append: (BotChatsResult, String, BotChatPage.Cursor, Int) -> Bool
  ) async throws {
    for _ in 0..<maxPages {
      try Task.checkCancellation()
      guard let bot = liveBot() else { throw CancellationError() }
      guard let before = bot.chatCursor(archived: archived) else { return }
      let askedAt = taken()
      let result = try await fetch(bot.id, before)
      try Task.checkCancellation()
      guard liveBot() != nil else { throw CancellationError() }
      if !append(result, bot.id, before, askedAt) {
        if taken() == askedAt { throw CocoaError(.coderReadCorrupt) }
      }
    }
  }
}
