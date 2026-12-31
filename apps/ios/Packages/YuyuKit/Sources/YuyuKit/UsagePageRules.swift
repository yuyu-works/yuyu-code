import Foundation

/// Presentation decisions consume the plan reader's results. They never infer limits from a percentage.
public enum UsagePageRules {
  public struct Window: Decodable, Hashable, Sendable {
    public let name: String
    public let minutes: Double?
    public let percent: Int
    public let reached, covered, money: Bool
    public let resetsAt, runsOutAt: Double?

    public init(
      name: String, minutes: Double?, percent: Int, reached: Bool, covered: Bool, money: Bool,
      resetsAt: Double?, runsOutAt: Double?
    ) {
      self.name = name
      self.minutes = minutes
      self.percent = percent
      self.reached = reached
      self.covered = covered
      self.money = money
      self.resetsAt = resetsAt
      self.runsOutAt = runsOutAt
    }

    var used: Bool { reached && !covered }
    var reset: Double { resetsAt ?? .infinity }
    func fuller(than other: Self) -> Bool {
      percent == other.percent ? reset < other.reset : percent > other.percent
    }
  }

  public struct Group: Decodable, Hashable, Sendable {
    public let kind: String
    public let name: String?
    public let windows: [Window]
    public init(kind: String, name: String?, windows: [Window]) {
      self.kind = kind
      self.name = name
      self.windows = windows
    }
    var plain: [Window] { kind == "extra" ? [] : windows.filter { !$0.money } }
  }

  public struct Ring: Decodable, Equatable, Sendable {
    public let window, label: String
    public let percent: Int
  }

  public struct Rings: Decodable, Equatable, Sendable {
    public let show: [Ring]
    public let more: Int
  }

  public struct Line: Decodable, Equatable, Sendable {
    public let kind: String
    public let window: String?
    public let at: Double?
  }

  public struct Account: Decodable, Hashable, Sendable {
    public let id, agent, state: String
    public let attention: String?
    public let days: Int?
    public let groups: [Group]

    public init(id: String, agent: String, state: String, attention: String?, days: Int?, groups: [Group]) {
      self.id = id
      self.agent = agent
      self.state = state
      self.attention = attention
      self.days = days
      self.groups = groups
    }

    var lead: [Window] { groups.first { !$0.plain.isEmpty }?.plain ?? [] }
    public var fullest: Window? { lead.min { $0.fuller(than: $1) } }
    private var blocked: Window? { lead.filter(\.used).min { $0.reset > $1.reset } }
    public var back: Double? { kind == "used" ? blocked?.resetsAt : nil }
    var out: Double? { lead.compactMap(\.runsOutAt).min() }
    var covered: Window? { lead.first { $0.reached && $0.covered } }

    public var kind: String {
      if attention != nil { return "need" }
      let windows = lead
      if windows.contains(where: \.used) { return "used" }
      if windows.contains(where: { ($0.reached && $0.covered) || $0.runsOutAt != nil || $0.percent >= 90 }) {
        return "early"
      }
      if (state == "reading" || state == "failed") && groups.allSatisfy({ $0.windows.isEmpty }) { return "blank" }
      return "ok"
    }

    public var shade: Int { step(fullest?.percent) }

    var rank: (Int, Double, Int) {
      switch kind {
      case "need":
        let priority = attention == "stopped" ? 0.0 : attention == "login" ? 1.0 : 2.0
        return (0, priority, attention == "soon" ? days ?? .max : 0)
      case "used": return (1, back ?? .infinity, 0)
      case "early": return (2, covered != nil ? -.infinity : out ?? .infinity, -(fullest?.percent ?? -1))
      case "ok": return (3, -Double(fullest?.percent ?? -1), 0)
      default: return (4, state == "failed" ? 0 : 1, 0)
      }
    }

    /// Keep the source indices as well as the display labels. Two groups may have identical windows.
    public var ringPositions: [(group: Int, index: Int, ring: Ring)] {
      var result: [(Int, Int, Ring)] = []
      for (g, group) in groups.enumerated() where group.kind != "extra" {
        let main = result.isEmpty
        let sorted = group.windows.enumerated().filter { !$0.element.money }
          .sorted { ($0.element.minutes ?? 0) > ($1.element.minutes ?? 0) }
        for (offset, pair) in sorted.enumerated() {
          let w = pair.element
          var label = w.name
          if !main, let name = group.name, !name.isEmpty { label = offset == 0 ? name : name + " " + w.name }
          result.append((g, pair.offset, Ring(window: w.name, label: label, percent: w.percent)))
        }
      }
      return result
    }

    public var rings: Rings {
      let all = ringPositions
      return Rings(show: all.prefix(3).map(\.ring), more: max(0, all.count - 3))
    }

    /// The number alongside the status must describe the same window, even with duplicate labels.
    public var lineWindow: Window? { status.window }

    private var status: (kind: String, window: Window?) {
      if let blocked { return ("back", blocked) }
      if let covered { return ("covered", covered) }
      if let out, let w = lead.first(where: { $0.runsOutAt == out }) { return ("early", w) }
      if let fullest { return ("reset", fullest) }
      return ("none", nil)
    }

    public var line: Line {
      let (kind, window) = status
      return Line(kind: kind, window: window?.name, at: kind == "early" ? window?.runsOutAt : window?.resetsAt)
    }
  }

  public static func step(_ percent: Int?) -> Int {
    [12, 30, 50, 70].count { (percent ?? 0) >= $0 }
  }

  public static func count(_ list: [Account]) -> [String: Int] {
    list.reduce(into: ["need": 0, "used": 0, "early": 0, "ok": 0, "blank": 0]) { $0[$1.kind, default: 0] += 1 }
  }

  public static func order(_ list: [Account]) -> [Account] {
    list.map { ($0, $0.rank) }.sorted { $0.1 < $1.1 }.map { $0.0 }
  }

  public struct Agent: Decodable, Equatable, Sendable {
    public let agent: String?
    public let count: Int
    public let average: Int?
    public let ids: [String]
    public let kinds: Int?
  }

  public static func agents(_ list: [Account], max: Int = 4) -> [Agent] {
    let groups = Dictionary(grouping: list, by: \.agent)
    var seen = Set<String>()
    let keys = list.map(\.agent).filter { seen.insert($0).inserted }
      .sorted { groups[$0, default: []].count > groups[$1, default: []].count }
    func row(_ key: String?, _ accounts: [Account], kinds: Int? = nil) -> Agent {
      let values = accounts.filter { $0.attention != "stopped" && $0.attention != "login" }.compactMap {
        $0.fullest?.percent
      }
      let average = values.isEmpty ? nil : Int((Double(values.reduce(0, +)) / Double(values.count)).rounded())
      return Agent(agent: key, count: accounts.count, average: average, ids: order(accounts).map(\.id), kinds: kinds)
    }
    let keep = keys.count > max ? Swift.max(0, max - 1) : keys.count
    var result = keys.prefix(keep).map { row($0, groups[$0, default: []]) }
    let rest = Set(keys.dropFirst(keep))
    if !rest.isEmpty { result.append(row(nil, list.filter { rest.contains($0.agent) }, kinds: rest.count)) }
    return result
  }

  public struct Fit: Decodable, Equatable, Sendable {
    public let size, gap, columns: Int
    public func height(_ count: Int) -> Int { ((count + columns - 1) / columns) * (size + gap) - gap }
  }

  public static func fit(_ counts: [Int], width: Int, height: Int, from: Int, min: Int = 0, between: Int = 0) -> Fit? {
    for size in stride(from: from, through: 5, by: -1) {
      let gap = size >= 14 ? 4 : size >= 10 ? 3 : 2
      let fit = Fit(size: size, gap: gap, columns: max(1, (width + gap) / (size + gap)))
      let total = counts.reduce(0) { $0 + max(min, fit.height($1)) } + between * (counts.count - 1)
      if total <= height { return fit }
    }
    return nil
  }

  public static func attention(_ accounts: [Account]) -> (stopped: Int, login: Int, soon: Int) {
    var stopped = 0
    var login = 0
    var soon = 0
    for account in accounts {
      switch account.attention {
      case "stopped": stopped += 1
      case "login": login += 1
      case "soon": soon += 1
      default: break
      }
    }
    return (stopped, login, soon)
  }

  public static func resetSlot(_ at: Double?, now: Double, calendar: Calendar) -> Int {
    guard let at, at.isFinite else { return 5 }
    if at - now <= 3_600_000 { return 0 }
    if at - now <= 10_800_000 { return 1 }
    func day(_ ms: Double) -> Date { calendar.startOfDay(for: Date(timeIntervalSince1970: ms / 1000)) }
    let days = calendar.dateComponents([.day], from: day(now), to: day(at)).day ?? 3
    return min(5, max(2, days + 2))
  }

  public struct ResetRow: Decodable, Equatable, Sendable {
    public var total = 0
    public var by: [String: Int] = [:]
  }

  public static func resetRows(_ list: [Account], now: Double, calendar: Calendar) -> [ResetRow] {
    var result = Array(repeating: ResetRow(), count: 6)
    for account in list where account.kind == "used" {
      let index = resetSlot(account.back, now: now, calendar: calendar)
      result[index].total += 1
      result[index].by[account.agent, default: 0] += 1
    }
    return result
  }

  public static func dueSlot(attention: String?, days: Int?) -> Int {
    if attention == "stopped" || (days ?? 0) < 0 { return 0 }
    guard let days else { return 5 }
    return days <= 3 ? 1 : days <= 7 ? 2 : days <= 30 ? 3 : 4
  }

  public static func dueRows(_ list: [Account]) -> [Int] {
    list.reduce(into: Array(repeating: 0, count: 6)) { $0[dueSlot(attention: $1.attention, days: $1.days)] += 1 }
  }
}
