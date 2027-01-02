extension HomeDisplayStorageKeys {
  public static let listMax = "homeListMax"
  public static let listShort = "homeListShort"
}

/// Rows come in display order, with a Bot's main chat first. IDs also identify the marks
/// and titles to use in each stack, so no presentation data is needed here.
public struct HomeListPlan: Equatable, Sendable {
  public static let defaultMax = 5
  public static let defaultShort = 1
  public static let maxChoices = [1, 2, 3, 5, 8, 10]
  public static let shortChoices = [1, 2, 3]

  public enum Kind: String, Decodable, Sendable { case bot, project }
  public enum State: String, Decodable, Sendable { case wait, run, new, read }

  public struct Item: Decodable, Sendable {
    public let id: String
    public let state: State
    public let running: Int

    public init(id: String, state: State, running: Int? = nil) {
      self.id = id
      self.state = state
      self.running = running ?? (state == .run ? 1 : 0)
    }
  }

  public struct Stack: Equatable, Decodable, Sendable {
    public let more: Int
    public let running: Int
    public let waiting: Int
    public let fresh: Int
    public let marks: [String]
    public let names: [String]

    fileprivate init?(_ items: [Item], excluding shown: [String], total all: Int) {
      let more = all - shown.count
      guard more > 0 else { return nil }
      self.more = more
      let visible = Set(shown)
      let hidden = items.filter { !visible.contains($0.id) }
      running = hidden.reduce(0) { $0 + $1.running }
      waiting = hidden.count { $0.state == .wait }
      fresh = hidden.count { $0.state == .new }
      marks = hidden.prefix(4).map(\.id)
      names = running == 0 && waiting == 0 && fresh == 0 ? Array(marks.prefix(3)) : []
    }
  }

  /// Only Bots use this default. Projects retain their existing initial fold policy.
  public let opensByItself: Bool
  public let full: [String]
  public let fullStack: Stack?
  public let short: [String]?
  public let shortStack: Stack?
  public var canShorten: Bool { short != nil }

  public init(
    kind: Kind,
    items: [Item],
    max: Int = defaultMax,
    short: Int = defaultShort,
    total: Int? = nil,
    keeping: String? = nil
  ) {
    let limit = Swift.max(1, max)
    let all = Swift.max(total ?? items.count, items.count)
    let active = items.contains { $0.state != .read || $0.running > 0 }
    opensByItself = kind != .bot || all <= limit || active

    func take(_ count: Int) -> [Item] {
      let prefixCount = Swift.min(items.count, Swift.max(1, count))
      var picked = Set(0..<prefixCount)
      if !items.prefix(prefixCount).contains(where: { $0.state == .wait }),
        let waitingIndex = items.firstIndex(where: { $0.state == .wait })
      {
        picked.insert(waitingIndex)
      }
      if let keeping, let keptIndex = items.firstIndex(where: { $0.id == keeping }) {
        picked.insert(keptIndex)
      }
      return items.enumerated().compactMap { picked.contains($0.offset) ? $0.element : nil }
    }

    var expanded = take(limit)
    if all == items.count && items.count - expanded.count == 1 {
      expanded = items
    }
    let fullIds = expanded.map(\.id)
    full = fullIds
    fullStack = Stack(items, excluding: fullIds, total: all)
    let fewer = take(short)
    let canShorten = expanded.count > fewer.count && all - fewer.count > 1
    let shortIds = fewer.map(\.id)
    self.short = canShorten ? shortIds : nil
    shortStack = canShorten ? Stack(items, excluding: shortIds, total: all) : nil
  }
}

/// Action taken when tapping "Show X more" under a Bot on Home.
public enum HomeBotExpandAction: Equatable, Sendable {
  /// Show already-loaded chats in place without requesting more pages.
  case showLoadedOnly
  /// Show already-loaded chats in place and fetch remaining pages from the host.
  case showLoadedAndFetch
  /// Already showing every loaded chat; fetch remaining pages from the host.
  case fetchMore
  /// Already showing every loaded chat, but the host is offline so show the offline notice.
  case showOfflineNotice

  public static func resolve(
    showingAll: Bool,
    shownCount: Int,
    loadedCount: Int,
    hasUnloaded: Bool,
    connected: Bool
  ) -> HomeBotExpandAction {
    let hasHiddenLoaded = !showingAll && shownCount < loadedCount
    if hasHiddenLoaded {
      return (connected && hasUnloaded) ? .showLoadedAndFetch : .showLoadedOnly
    }
    if hasUnloaded {
      return connected ? .fetchMore : .showOfflineNotice
    }
    return .showLoadedOnly
  }
}
