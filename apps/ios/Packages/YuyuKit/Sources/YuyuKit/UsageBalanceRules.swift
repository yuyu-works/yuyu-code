import Foundation

extension UsagePageRules {
  /// The balance sparkline and the monthly figure must share one currency and all 30 days.
  public static func dailyCosts(_ days: [DayTotal], totals: [UsageCurrencyParts]) -> [Double] {
    guard days.count == 30, totals.count == 1, let code = totals.first?.currency else { return [] }
    return days.map { GeometrySafety.nonNegativeFinite($0.parts.selectingCost(code).cost ?? 0) }
  }

  public enum BalanceScope: String, Sendable {
    case account, key
  }

  public struct Provider: Decodable, Sendable {
    public let id: String
    public let local: Bool
    public let reader: String?
    public let balance: HostProviderBalance?

    // Older hosts may report a key limit without sending scope.
    var knownScope: BalanceScope? {
      if let scope = balance?.scope.flatMap(BalanceScope.init(rawValue:)) { return scope }
      if balance?.unlimited == true { return .key }
      if let limit = balance?.limit, limit.isFinite, limit > 0 { return .key }
      return nil
    }

    func scope(among known: Set<BalanceScope> = []) -> BalanceScope {
      if let knownScope { return knownScope }
      if known.count == 1, let only = known.first { return only }
      return reader == "new-api" || reader == "sub2api" ? .key : .account
    }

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
    public var out: Bool { kind == "out" || ((kind == "quota" || kind == "keyQuota") && tone == "bad") }
    var rank: Int {
      if out { return 0 }
      if kind == "key" { return 1 }
      if kind == "failed" { return 2 }
      if tone == "warn" { return 3 }
      return 4
    }
  }

  public static func money(_ provider: Provider) -> Money {
    money(provider, scope: provider.scope())
  }

  static func money(_ provider: Provider, scope: BalanceScope) -> Money {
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
    if scope == .key, balance.unlimited == true { return Money(kind: "unlimited") }
    guard let amount else { return Money(kind: "unknown") }
    if scope == .key, let limit = balance.limit, limit.isFinite, limit > 0 {
      let percent = Int((min(max(limit - amount, 0), limit) / limit * 100).rounded())
      return Money(
        kind: "quota", left: amount, limit: limit, percent: percent,
        tone: amount <= 0 ? "bad" : percent >= 80 ? "warn" : "ok", currency: balance.currency)
    }
    if scope == .key {
      return Money(kind: "keyQuota", left: amount, tone: amount <= 0 ? "bad" : "ok", currency: balance.currency)
    }
    return Money(kind: amount <= 0 ? "out" : "amount", amount: amount, currency: balance.currency)
  }

  /// A failed RPC leaves the previous amount and its original timestamp together.
  public static func refreshedBalance(
    _ answer: HostProviderBalance?, previous: HostProviderBalance?
  ) -> HostProviderBalance {
    if let answer, answer.error?.isEmpty != false,
      answer.total?.isFinite == true || answer.unlimited == true
    {
      return answer
    }
    var failed = (answer?.total != nil ? answer : previous ?? answer) ?? HostProviderBalance(total: nil, currency: "")
    failed.error = answer?.error.flatMap { $0.isEmpty ? nil : $0 } ?? "unavailable"
    return failed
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
    let pairs = list.filter { !$0.local }.map { provider in
      let scope = provider.scope()
      return (id: provider.id, scope: scope, value: money(provider, scope: scope))
    }
    return balancePage(cards: pairs, totals: pairs.map(\.value))
  }

  /// Action counts describe the visible cards. Monetary totals count each account once.
  static func balancePage(
    cards pairs: [(id: String, scope: BalanceScope, value: Money)], totals: [Money]
  ) -> BalancePage {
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
        guard let code = item.currency, let amount = value(item), amount >= 0 else { continue }
        if amounts[code] == nil { codes.append(code) }
        amounts[code, default: 0] += amount
      }
      func rank(_ currency: String) -> Int { currency == "CNY" ? 0 : currency == "USD" ? 1 : 2 }
      return codes.sorted { rank($0) < rank($1) }.map {
        Sum(currency: $0, amount: (amounts[$0, default: 0] * 100).rounded() / 100)
      }
    }
    func title() -> BalanceTitle {
      let balances = sums { $0.amount }
      let hasWallet = pairs.contains { $0.scope == .account }
      let limits = hasWallet ? [] : sums { $0.kind == "quota" ? $0.left : nil }
      if out + keys > 0 {
        let amounts = balances.isEmpty ? limits : balances
        return BalanceTitle(
          kind: "need", count: out + keys, out: out, key: keys, sums: amounts, failed: failed)
      }
      if !balances.isEmpty { return BalanceTitle(kind: "sum", sums: balances, failed: failed) }
      if !limits.isEmpty { return BalanceTitle(kind: "keys", sums: limits, failed: failed) }
      let kinds = Set(pairs.filter { !hasWallet || $0.scope == .account }.map(\.value.kind))
      if !hasWallet, kinds.contains("keyQuota") { return BalanceTitle(kind: "keys", failed: failed) }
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
}

/// A failed phone request can leave the computer's last successful reading unchanged.
public struct UsageBalanceFailures: Sendable {
  private var failedAt: [String: Double] = [:]

  public init() {}

  public mutating func record(_ reading: HostProviderBalance, for id: String) {
    failedAt[id] = reading.error?.isEmpty == false ? reading.fetchedAt : nil
  }

  public mutating func applying(
    to loaded: [HostModelProvider], replacing previous: [HostModelProvider]
  ) -> [HostModelProvider] {
    guard !failedAt.isEmpty else { return loaded }
    var retained: [String: Double] = [:]
    let result = loaded.map { provider in
      guard let at = failedAt[provider.id], provider.balance?.fetchedAt == at,
        var old = previous.first(where: { $0.id == provider.id })
      else { return provider }
      let error = old.balance?.error
      // A connection check can change status without editing the provider.
      old.status = provider.status
      old.balance = provider.balance
      guard old == provider else { return provider }
      retained[provider.id] = at
      if provider.balance?.error?.isEmpty != false { old.balance?.error = error }
      return old
    }
    failedAt = retained
    return result
  }
}
