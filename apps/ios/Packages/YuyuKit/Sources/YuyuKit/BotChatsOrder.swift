/// Keeps an older state of a Bot from undoing the chats already shown, by the same rule as the
/// desktop app's `stores/bots.ts` and the Android app's `BotChatsOrder`.
///
/// A short answer overtakes the `bot.changed` events queued before it, and a list is read a while
/// before it comes. Such an older state gives everything but its chats. Its host's clock tells which
/// is newer, unless the order does: a host sends its events in order and that of a change before its
/// answer, so once that event is here later ones are newer whatever their times, as with a clock set
/// back. So is a list asked for since, but it overtakes the queued events too, which still come after
/// it. What was queued for a connection never comes over a new one.
struct BotChatsOrder: Sendable {
  /// Where the shown chats of a Bot come from.
  private struct Source: Sendable {
    let bot: BotView
    /// `taken` once they were, so a list can tell whether that was after it was asked for.
    let seq: Int
    /// The `bot.changed` of an answer is still to come, so others may come before it that are older.
    var ahead: Bool
  }

  private var sources: [String: Source] = [:]
  /// How often chats were taken from a state.
  private(set) var taken = 0

  /// What to show of a Bot from the answer to a call.
  mutating func answered(_ bot: BotView) -> BotView {
    guard let shown = sources[bot.id] else { return take(bot, ahead: true) }
    // Answers can overtake each other too.
    if shown.ahead, Self.changedAt(bot) < Self.changedAt(shown.bot) { return withHostChats(bot) }
    return take(bot, ahead: shown.ahead || !Self.sameChats(bot, shown.bot))
  }

  /// What to show of a Bot from its host's own `bot.changed`.
  mutating func pushed(_ bot: BotView) -> BotView {
    if let shown = sources[bot.id], shown.ahead, Self.hasOlderChats(bot, than: shown.bot) {
      return withHostChats(bot)
    }
    return take(bot, ahead: false)
  }

  /// What to show of a Bot from a list; `askedAt` is what `taken` was when it was asked for.
  mutating func listed(_ bot: BotView, askedAt: Int) -> BotView {
    let shown = sources[bot.id]
    if let shown, shown.seq > askedAt, Self.hasOlderChats(bot, than: shown.bot) { return withHostChats(bot) }
    return take(bot, ahead: shown?.ahead == true)
  }

  /// The Bot with the newest chats its host has given.
  func withHostChats(_ bot: BotView) -> BotView {
    guard let newest = sources[bot.id]?.bot else { return bot }
    var bot = bot
    bot.chats = newest.chats
    bot.mainSessionId = newest.mainSessionId
    bot.defaultChatId = newest.defaultChatId
    return bot
  }

  /// The host is on a new connection.
  mutating func reconnected() {
    for id in sources.keys { sources[id]?.ahead = false }
  }

  /// Forgets every Bot that is not among `botIds`.
  mutating func keepOnly(_ botIds: Set<String>) {
    sources = sources.filter { botIds.contains($0.key) }
  }

  private mutating func take(_ bot: BotView, ahead: Bool) -> BotView {
    taken += 1
    sources[bot.id] = Source(bot: bot, seq: taken, ahead: ahead)
    return bot
  }

  /// When a Bot or one of its chats last changed, by its host's clock.
  private static func changedAt(_ bot: BotView) -> Double {
    (bot.chats ?? []).reduce(bot.updatedAt) { max($0, $1.updatedAt) }
  }

  private static func sameChats(_ a: BotView, _ b: BotView) -> Bool {
    changedAt(a) == changedAt(b) && a.mainSessionId == b.mainSessionId && a.defaultChatId == b.defaultChatId
      && (a.chats ?? []) == (b.chats ?? [])
  }

  /// Two changes can share a millisecond, so other chats at the same time are not newer.
  private static func hasOlderChats(_ bot: BotView, than shown: BotView) -> Bool {
    changedAt(bot) <= changedAt(shown) && !sameChats(bot, shown)
  }
}
