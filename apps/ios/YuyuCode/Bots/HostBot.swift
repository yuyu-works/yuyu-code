import YuyuKit
import SwiftUI
import UniformTypeIdentifiers

/// 跨主机场景下将 Bot 与其归属 Home Host 配对的轻量引用模型。
struct HostBot: Identifiable, Equatable {
  let host: HostModel
  let bot: BotView

  var id: String { "\(host.id)/\(bot.id)" }

  /// True when this Bot is designated as its host's Personal Agent and `personal-agent-v1` is supported.
  @MainActor var isPersonal: Bool { host.isPersonalBot(bot.id) }

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.host === rhs.host && lhs.bot == rhs.bot
  }

  /// 按优先级排序：待审批 > 正在运行 > 近期活跃 > 暂停。
  @MainActor static func ordered(from hosts: [HostModel]) -> [HostBot] {
    let all = hosts.flatMap { host in host.bots.map { HostBot(host: host, bot: $0) } }
    return all.sorted { a, b in
      if a.bot.homePriority != b.bot.homePriority { return a.bot.homePriority < b.bot.homePriority }
      if a.bot.needsYouCount != b.bot.needsYouCount { return a.bot.needsYouCount > b.bot.needsYouCount }
      if a.bot.sortTimestamp != b.bot.sortTimestamp { return a.bot.sortTimestamp > b.bot.sortTimestamp }
      return a.bot.name.localizedStandardCompare(b.bot.name) == .orderedAscending
    }
  }
}

/// Where each Bot sits in Home's row: each computer's in the order it keeps for every device, mixed
/// with the other computers' as the user moved them on this iPhone, then those in no order, the
/// oldest first. Saved as one `hostId/botId` a line, which is also all the order there is for a
/// computer from before it kept one.
enum HomeBotOrder {
  static let key = "homeBotOrder"
  /// The computers that have not taken the last move made here, by ID.
  private static let unsentKey = "homeBotOrderUnsent"

  static func isUnsent(for hostId: String) -> Bool {
    (UserDefaults.standard.stringArray(forKey: unsentKey) ?? []).contains(hostId)
  }

  static func setUnsent(_ unsent: Bool, for hostId: String) {
    let others = (UserDefaults.standard.stringArray(forKey: unsentKey) ?? []).filter { $0 != hostId }
    UserDefaults.standard.set(unsent ? others + [hostId] : others, forKey: unsentKey)
  }

  @MainActor static func personalIds(in bots: [HostBot]) -> Set<String> {
    Set(bots.filter(\.isPersonal).map(\.id))
  }

  @MainActor static func ordered(_ bots: [HostBot], saved: String) -> [HostBot] {
    var kept: [String: [String]] = [:]
    for host in bots.map(\.host) where kept[host.id] == nil {
      kept[host.id] = (host.botOrder ?? []).map { "\(host.id)/\($0)" }
    }
    let base = BotOrder.ordered(
      bots, id: \.id, createdAt: \.bot.createdAt, saved: saved, hostId: \.host.id, kept: kept)
    return PersonalAgentHelpers.orderedFirst(base, id: \.id, personalIds: personalIds(in: base))
  }

  /// A computer's Bots in the order Home shows them.
  @MainActor static func bots(
    on host: HostModel, saved: String = UserDefaults.standard.string(forKey: key) ?? ""
  ) -> [BotView] {
    ordered(host.bots.map { HostBot(host: host, bot: $0) }, saved: saved).map(\.bot)
  }

  /// A computer's Bots by ID in this iPhone's own order.
  @MainActor static func own(
    _ host: HostModel, saved: String = UserDefaults.standard.string(forKey: key) ?? ""
  ) -> [String] {
    let bots = host.bots.map { HostBot(host: host, bot: $0) }
    let base = BotOrder.ordered(bots, id: \.id, createdAt: \.bot.createdAt, saved: saved)
    let personal = personalIds(in: base)
    return PersonalAgentHelpers.orderedFirst(base, id: \.id, personalIds: personal).map(\.bot.id)
  }

  /// Tells the computer whose Bots `saved` puts in another order than the one `shown`.
  @MainActor static func send(_ saved: String, shown: [HostBot]) {
    for (_, bots) in Dictionary(grouping: shown, by: \.host.id) {
      guard let host = bots.first?.host else { continue }
      let ids = own(host, saved: saved)
      if ids != bots.map(\.bot.id) { host.setBotOrder(ids) }
    }
  }

  /// What to save once `moving` takes `target`'s place among those `shown`: the Bots of other
  /// computers, not shown while one is chosen, keep their places, and Personal Agents stay first.
  @MainActor static func move(_ moving: String, to target: String, shown: [HostBot], saved: String) -> String? {
    let personal = personalIds(in: shown)
    if personal.isEmpty {
      return BotOrder.move(moving, to: target, shownIds: shown.map(\.id), saved: saved)
    }
    return PersonalAgentHelpers.moveKeepingPersonalFirst(
      moving, to: target, shownIds: shown.map(\.id), personalIds: personal, saved: saved)
  }

  /// Puts a Bot before every other movable one of its computer and the computers after it,
  /// keeping Personal Agents first.
  @MainActor static func lead(_ item: HostBot, among hosts: [HostModel]) {
    let saved = UserDefaults.standard.string(forKey: key) ?? ""
    let shown = ordered(hosts.flatMap { host in host.bots.map { HostBot(host: host, bot: $0) } }, saved: saved)
    let personal = personalIds(in: shown)
    guard !personal.contains(item.id),
      let first = shown.first(where: { !personal.contains($0.id) }),
      first.id != item.id,
      let next = move(item.id, to: first.id, shown: shown, saved: saved)
    else { return }
    UserDefaults.standard.set(next, forKey: key)
    send(next, shown: shown)
  }

  /// What to save once the Bot at `sourceIndex` moves to `destinationIndex` among those `shown`.
  @MainActor static func move(from sourceIndex: Int, to destinationIndex: Int, shown: [HostBot], saved: String) -> String? {
    let personal = personalIds(in: shown)
    if personal.isEmpty {
      return BotOrder.move(from: sourceIndex, to: destinationIndex, shownIds: shown.map(\.id), saved: saved)
    }
    return PersonalAgentHelpers.moveKeepingPersonalFirst(
      from: sourceIndex, to: destinationIndex, shownIds: shown.map(\.id), personalIds: personal, saved: saved)
  }

  /// What to save once `botId` shifts by `delta` (`-1` previous, `+1` next) among those `shown`.
  @MainActor static func shift(_ botId: String, by delta: Int, shown: [HostBot], saved: String) -> String? {
    let shownIds = shown.map(\.id)
    guard let from = shownIds.firstIndex(of: botId) else { return nil }
    let to = from + delta
    guard shownIds.indices.contains(to) else { return nil }
    return move(from: from, to: to, shown: shown, saved: saved)
  }
}

extension HostBot {
  /// Opens a new chat with it, or its main chat where the computer cannot start one.
  @MainActor func startNewChat(in app: AppModel) async {
    if let chat = try? await host.newBotChat(bot.id) {
      app.open(.botChat(BotChatRoute(hostId: host.id, botId: bot.id, chatId: chat.chatId)))
    } else {
      app.open(BotRef(hostId: host.id, botId: bot.id))
    }
  }
}
