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
    public let running: Int
    public let waiting: Int
    public let fresh: Int
    public let marks: [String]
    public let names: [String]

    fileprivate init?(_ items: [Item], excluding shown: [String]) {
      guard items.count > shown.count else { return nil }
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

  public init(kind: Kind, items: [Item], max: Int = defaultMax, short: Int = defaultShort) {
    let activeOnly = kind == .bot && items.count > max
    let active = items.contains { $0.state != .read || $0.running > 0 }
    opensByItself = !activeOnly || active
    let candidates =
      activeOnly && active
      ? items.filter { $0.id == items.first?.id || $0.state != .read || $0.running > 0 }
      : items

    func take(_ count: Int) -> [String] {
      let rows = candidates.prefix(Swift.max(1, count))
      var ids = rows.map(\.id)
      if !rows.contains(where: { $0.state == .wait }), let waiting = candidates.first(where: { $0.state == .wait }) {
        ids.append(waiting.id)
      }
      return ids
    }

    var expanded = take(max)
    if items.count - expanded.count == 1, let last = items.first(where: { !expanded.contains($0.id) }) {
      expanded.append(last.id)
    }
    full = expanded
    fullStack = Stack(items, excluding: expanded)
    let fewer = take(short)
    let canShorten = expanded.count > fewer.count && items.count - fewer.count > 1
    self.short = canShorten ? fewer : nil
    shortStack = canShorten ? Stack(items, excluding: fewer) : nil
  }
}
