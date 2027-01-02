import Foundation

/// Per-device manual order of a Bot's chats, matching `src/shared/bot-chat-order.ts`.
public struct BotChatOrder: Codable, Equatable, Hashable, Sendable {
  public var ids: [String]
  /// When the newest chat known at drag time was created: chats created later appear after main.
  public var newest: Double

  public init(ids: [String], newest: Double) {
    self.ids = ids
    self.newest = newest
  }
}

public enum BotChatOrdering {
  /// Orders a Bot's chats: main chat first, then either by activity (when `order == nil`) or by
  /// the user's saved order with newer chats right after main and older unloaded chats last.
  public static func order<T>(
    _ chats: [T],
    mainId: String?,
    order: BotChatOrder?,
    id: (T) -> String,
    createdAt: (T) -> Double,
    activityAt: (T) -> Double
  ) -> [T] {
    let indexed = chats.enumerated().map { (offset: $0.offset, value: $0.element) }
    let lead = indexed.filter { id($0.value) == mainId }.map(\.value)
    let others = indexed.filter { id($0.value) != mainId }
    let byActivity: ((offset: Int, value: T), (offset: Int, value: T)) -> Bool = { a, b in
      let atA = activityAt(a.value)
      let atB = activityAt(b.value)
      if atA != atB { return atA > atB }
      return a.offset < b.offset
    }
    guard let order else {
      return lead + others.sorted(by: byActivity).map(\.value)
    }
    var places: [String: Int] = [:]
    for (index, chatId) in order.ids.enumerated() {
      places[chatId] = index
    }
    let placed = others.filter { places[id($0.value)] != nil }
    let unplaced = others.filter { places[id($0.value)] == nil }

    let newer =
      unplaced
      .filter { createdAt($0.value) > order.newest }
      .sorted { a, b in
        let ca = createdAt(a.value)
        let cb = createdAt(b.value)
        if ca != cb { return ca > cb }
        let cmp = id(a.value).localizedCompare(id(b.value))
        if cmp != .orderedSame { return cmp == .orderedAscending }
        return a.offset < b.offset
      }
      .map(\.value)

    let kept =
      placed
      .sorted { a, b in
        let pa = places[id(a.value)] ?? Int.max
        let pb = places[id(b.value)] ?? Int.max
        if pa != pb { return pa < pb }
        return a.offset < b.offset
      }
      .map(\.value)

    let older =
      unplaced
      .filter { createdAt($0.value) <= order.newest }
      .sorted(by: byActivity)
      .map(\.value)

    return lead + newer + kept + older
  }

  /// Returns the updated order after `id` is dropped onto `target`'s place in `listed`.
  /// Archived or unlisted IDs from `before` stay behind the chat they previously followed.
  public static func move<T>(
    listed: [T],
    id: String,
    target: String,
    before: BotChatOrder?,
    chatId: (T) -> String,
    createdAt: (T) -> Double
  ) -> BotChatOrder? {
    var ids = listed.map(chatId)
    guard let from = ids.firstIndex(of: id), let to = ids.firstIndex(of: target), from != to else {
      return before
    }
    let moved = ids.remove(at: from)
    ids.insert(moved, at: to)

    var here = Set(ids)
    if let prior = before?.ids {
      for (index, gone) in prior.enumerated() where !here.contains(gone) {
        let insertAt: Int
        if index == 0 {
          insertAt = 0
        } else {
          let after = prior[index - 1]
          insertAt = (ids.firstIndex(of: after) ?? -1) + 1
        }
        ids.insert(gone, at: insertAt)
        here.insert(gone)
      }
    }
    let newest = listed.reduce(before?.newest ?? 0) { Swift.max($0, createdAt($1)) }
    return BotChatOrder(ids: ids, newest: newest)
  }

  /// Resolves the `target` ID in `listed` when `moved` is dropped after `prev` (or before `next`),
  /// refusing to move the main chat or place another chat before it.
  public static func targetForDrop<T>(
    listed: [T],
    mainId: String?,
    moved: String,
    prev: String?,
    next: String?,
    chatId: (T) -> String
  ) -> String? {
    guard moved != mainId else { return nil }
    let ids = listed.map(chatId)
    guard ids.contains(moved) else { return nil }
    let rest = ids.filter { $0 != moved }
    let insertAt: Int
    if let prev {
      guard let prevIndex = rest.firstIndex(of: prev) else { return nil }
      insertAt = prevIndex + 1
    } else if let next {
      guard next != mainId, let nextIndex = rest.firstIndex(of: next) else { return nil }
      insertAt = nextIndex
    } else {
      return nil
    }
    let minIndex = (mainId != nil && ids.first == mainId) ? 1 : 0
    guard insertAt >= minIndex, insertAt < ids.count else { return nil }
    let target = ids[insertAt]
    return target == moved ? nil : target
  }

  /// Resolves the base chat list before applying a drag move. On the first drag (`before == nil`),
  /// keeps the on-screen order (`screenOrder`) so peers whose timestamps shifted never swap
  /// unexpectedly, while dropping removed chats and retaining newly arrived ones.
  public static func baseChatsForMove<T>(
    latest: [T],
    screenOrder: [String],
    mainId: String?,
    before: BotChatOrder?,
    id: (T) -> String,
    createdAt: (T) -> Double,
    activityAt: (T) -> Double
  ) -> [T] {
    if let before {
      return order(latest, mainId: mainId, order: before, id: id, createdAt: createdAt, activityAt: activityAt)
    }
    var rank: [String: Int] = [:]
    for (index, chatId) in screenOrder.enumerated() where rank[chatId] == nil {
      rank[chatId] = index
    }
    let indexed = latest.enumerated().map { (offset: $0.offset, value: $0.element) }
    let lead = indexed.filter { id($0.value) == mainId }.map(\.value)
    let others =
      indexed
      .filter { id($0.value) != mainId }
      .sorted { a, b in
        switch (rank[id(a.value)], rank[id(b.value)]) {
        case (let x?, let y?): return x < y
        case (_?, nil): return true
        case (nil, _?): return false
        case (nil, nil): return a.offset < b.offset
        }
      }
      .map(\.value)
    return lead + others
  }

  /// Only signing into a different account clears per-device Bot chat orders.
  /// Cold start, signing out, token expiry (`next == nil`), or signing back into the same account
  /// keeps saved orders until a different non-nil account signs in.
  public static func shouldClearForAccountChange(lastSignedIn: String?, next: String?) -> Bool {
    guard let lastSignedIn, let next else { return false }
    return lastSignedIn != next
  }

  /// Keeps the last signed-in account ID remembered across sign-out so signing back into the same
  /// account preserves per-device Bot chat orders while signing into another clears them.
  public static func rememberedAccountId(previous: String?, next: String?) -> String? {
    next ?? previous
  }

  /// Drops entries whose keys satisfy `gone`, keeping the rest untouched.
  public static func prune(
    _ orders: [String: BotChatOrder],
    gone: (String) -> Bool
  ) -> [String: BotChatOrder] {
    guard orders.keys.contains(where: gone) else { return orders }
    return orders.filter { !gone($0.key) }
  }
}
