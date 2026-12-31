import Foundation

extension UsagePageRules {
  /// The balance sparkline and the monthly figure must share one currency and all 30 days.
  public static func dailyCosts(_ days: [DayTotal], totals: [UsageCurrencyParts]) -> [Double] {
    guard days.count == 30, totals.count == 1, let code = totals.first?.currency else { return [] }
    return days.map { GeometrySafety.nonNegativeFinite($0.parts.selectingCost(code).cost ?? 0) }
  }

  public struct Provider: Decodable, Sendable {
    public let id: String
    public let local: Bool
    public let reader: String?
    public let balance: HostProviderBalance?

    public init(id: String, local: Bool, reader: String?, balance: HostProviderBalance?) {
      self.id = id
      self.local = local
      self.reader = reader
      self.balance = balance
    }
  }

  public struct Money: Decodable, Equatable, Sendable {
    public let kind: String
    public var amount, old, at, left, limit: Double?
    public var percent: Int?
    public var tone, currency: String?

    var blind: Bool { kind == "unsupported" || kind == "unknown" }
    public var out: Bool { kind == "out" || (kind == "quota" && tone == "bad") }
    var rank: Int {
      if out { return 0 }
      if kind == "key" { return 1 }
      if kind == "failed" { return 2 }
      if tone == "warn" { return 3 }
      return 4
    }
  }

  public static func money(_ provider: Provider) -> Money {
    if provider.local { return Money(kind: "local") }
    guard let reader = provider.reader, !reader.isEmpty else { return Money(kind: "unsupported") }
    guard let balance = provider.balance else { return Money(kind: "unread") }
    let amount = balance.total.flatMap { $0.isFinite ? $0 : nil }
    if let error = balance.error, !error.isEmpty {
      if reader == "auto" && error == "No supported balance endpoint was detected." {
        return Money(kind: "unsupported")
      }
      if reader != "auto" && reader != "custom" && error.contains("(HTTP 401)") { return Money(kind: "key") }
      return Money(kind: "failed", old: amount, at: balance.fetchedAt, currency: balance.currency)
    }
    if balance.unlimited == true { return Money(kind: "unlimited") }
    guard let amount else { return Money(kind: "unknown") }
    if let limit = balance.limit, limit.isFinite, limit > 0 {
      let percent = Int((min(max(limit - amount, 0), limit) / limit * 100).rounded())
      return Money(
        kind: "quota", left: amount, limit: limit, percent: percent,
        tone: amount <= 0 ? "bad" : percent >= 80 ? "warn" : "ok", currency: balance.currency)
    }
    return Money(kind: amount <= 0 ? "out" : "amount", amount: amount, currency: balance.currency)
  }

  public struct Sum: Decodable, Equatable, Sendable {
    public let currency: String
    public let amount: Double
  }

  public struct BalanceTitle: Decodable, Equatable, Sendable {
    public let kind: String
    public var count, out, key: Int?
    public var sums: [Sum]?
    public let failed: Int
  }

  public struct BalanceOrder: Decodable, Equatable, Sendable {
    public let cards, none: [String]
  }

  public struct BalancePage: Decodable, Equatable, Sendable {
    public let title: BalanceTitle
    public let needs: Int
    public let order: BalanceOrder
  }

  public static func balancePage(_ list: [Provider]) -> BalancePage {
    let pairs = list.filter { !$0.local }.map { (id: $0.id, value: money($0)) }
    return balancePage(cards: pairs, totals: pairs.map(\.value))
  }

  /// Action counts describe the visible cards. Monetary totals count each account once.
  static func balancePage(cards pairs: [(id: String, value: Money)], totals: [Money]) -> BalancePage {
    let values = pairs.map(\.value)
    let cards = pairs.filter { !$0.value.blind }.sorted { $0.value.rank < $1.value.rank }.map(\.id)
    let order = BalanceOrder(cards: cards, none: pairs.filter { $0.value.blind }.map(\.id))
    let out = values.count { $0.out }
    let keys = values.count { $0.kind == "key" }
    let failed = values.count { $0.kind == "failed" }
    func sums(_ value: (Money) -> Double?) -> [Sum] {
      var amounts: [String: Double] = [:]
      var codes: [String] = []
      for item in totals {
        guard let code = item.currency, let amount = value(item), amount > 0 else { continue }
        if amounts[code] == nil { codes.append(code) }
        amounts[code, default: 0] += amount
      }
      func rank(_ currency: String) -> Int { currency == "CNY" ? 0 : currency == "USD" ? 1 : 2 }
      return codes.sorted { rank($0) < rank($1) }.map {
        Sum(currency: $0, amount: (amounts[$0, default: 0] * 100).rounded() / 100)
      }
    }
    func title() -> BalanceTitle {
      if out + keys > 0 { return BalanceTitle(kind: "need", count: out + keys, out: out, key: keys, failed: failed) }
      let balances = sums { $0.kind == "amount" ? $0.amount : $0.old }
      if !balances.isEmpty { return BalanceTitle(kind: "sum", sums: balances, failed: failed) }
      let limits = sums { $0.left }
      if !limits.isEmpty { return BalanceTitle(kind: "keys", sums: limits, failed: failed) }
      let kinds = Set(values.map(\.kind))
      let kind =
        kinds.contains("unlimited")
        ? "unlimited"
        : failed > 0 ? "failed" : kinds.contains("unread") ? "reading" : kinds.isEmpty ? "none" : "metered"
      return BalanceTitle(kind: kind, failed: failed)
    }
    return BalancePage(title: title(), needs: out + keys, order: order)
  }

  public static func second(plans: Int?, providers: Int, last: String = "quota") -> String {
    guard let plans else { return last }
    return plans > 0 || providers == 0 ? "quota" : "balance"
  }

  public struct Series: Decodable, Equatable, Sendable {
    public let key: String
    public let color: Int
    public var agents: [String]
  }

  public static func series(_ seen: [String]) -> [Series] {
    let home = [
      "codex": ("codex", 1), "claude-code": ("claude", 2), "gemini": ("google", 3), "antigravity": ("google", 3),
    ]
    let taken = Set(seen.compactMap { home[$0]?.1 })
    var free = [3, 4].filter { !taken.contains($0) }
    var rows: [Series] = []
    for id in seen {
      let (key, color) = home[id] ?? (free.isEmpty ? ("other", 0) : (id, free.removeFirst()))
      if let index = rows.firstIndex(where: { $0.key == key }) {
        rows[index].agents.append(id)
      } else {
        rows.append(Series(key: key, color: color, agents: [id]))
      }
    }
    return rows.filter { $0.color != 0 } + rows.filter { $0.color == 0 }
  }
}
