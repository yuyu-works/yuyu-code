/// Presentation of already ordered accounts. Keep the original windows with the numbers so the
/// bar, reset time and accessibility description always refer to the same reading.
public struct QuotaBoardPlan: Sendable {
  public struct Account: Sendable {
    public let id: String
    public let risk: SubscriptionRisk
    let groups: [QuotaGroup]

    public init(id: String, risk: SubscriptionRisk, groups: [QuotaGroup]) {
      self.id = id
      self.risk = risk
      self.groups = groups
    }

    var primary: QuotaGroup? { groups.primaryQuotaGroup }
    var tightest: QuotaWindow? {
      primary?.windows.filter { $0.limit.amount == nil }.max { $0.percent < $1.percent }
    }
    var blocking: [QuotaWindow] { primary?.windows.filter { $0.reached && !$0.covered } ?? [] }
    var used: Bool { risk == .other && !blocking.isEmpty }
    var last: QuotaWindow? {
      blocking.max { ($0.resetsAt ?? .infinity) < ($1.resetsAt ?? .infinity) }
    }
    var early: Double? { primary?.windows.compactMap(\.runsOutAt).min() }
  }

  public enum Title: Sendable {
    case none, need(Int), usable(Int), allUsed, fine
  }

  public enum Detail: Sendable {
    case need(stopped: Int, login: Int, soon: Int)
    case back(count: Int, at: Double?)
    case early(count: Int, at: Double)
    case tightest(percent: Int, at: Double?)
  }

  public struct Section: Sendable, Identifiable {
    public enum Kind: String, Sendable { case need, used, usable, all }
    public let id: Kind
    public let ids: [String]
  }

  public struct Reading: Sendable {
    public let window: QuotaWindow
    public let percent: Int
    public let group: QuotaGroup.Kind?
  }

  public struct Column: Sendable, Identifiable {
    public let id: String
    public let blocked: Bool
    public let reading: Reading?
  }

  public struct Panel: Sendable {
    public let main: Reading
    public let others: [Reading]
  }

  public enum Card: Sendable {
    case row(last: Reading, others: [Reading])
    case wide([Panel])
    case compact(main: Reading?, others: [Reading], more: Int)
  }

  public let title: Title
  public let detail: Detail?
  public let sections: [Section]
  public let columns: [Column]
  public let cards: [String: Card]

  public init(
    accounts: [Account], sort: QuotaSort, left: Bool,
    sources: [(id: String, groups: [QuotaGroup])] = []
  ) {
    func reading(_ window: QuotaWindow, group: QuotaGroup.Kind? = nil) -> Reading {
      Reading(window: window, percent: left ? 100 - window.percent : window.percent, group: group)
    }
    let need = accounts.filter { $0.risk != .other }
    let used = accounts.filter(\.used).sorted {
      ($0.last?.resetsAt ?? .infinity) < ($1.last?.resetsAt ?? .infinity)
    }
    let rest = accounts.filter { $0.risk == .other && !$0.used }
    let early = rest.compactMap(\.early)
    if accounts.isEmpty {
      title = .none
      detail = nil
    } else if !need.isEmpty {
      title = .need(need.count)
      detail = .need(
        stopped: need.count { $0.risk == .stopped }, login: need.count { $0.risk == .login },
        soon: need.count { $0.risk == .soon })
    } else if !used.isEmpty {
      title = rest.isEmpty ? .allUsed : .usable(rest.count)
      detail = .back(count: rest.isEmpty ? 0 : used.count, at: used.first?.last?.resetsAt)
    } else if let first = early.min() {
      title = .usable(rest.count)
      detail = .early(count: early.count, at: first)
    } else {
      title = .fine
      detail = accounts.compactMap(\.tightest).max { $0.percent < $1.percent }.map {
        .tightest(percent: reading($0).percent, at: $0.resetsAt)
      }
    }
    let grouped = sort == .risk
    sections =
      grouped
      ? [
        Section(id: .need, ids: need.map(\.id)), Section(id: .used, ids: used.map(\.id)),
        Section(id: .usable, ids: rest.map(\.id)),
      ].filter { !$0.ids.isEmpty }
      : [Section(id: .all, ids: accounts.map(\.id))]
    // Providers explicitly included on this device follow the accounts, as in the list.
    // Some report only a monetary budget with a percentage, never an account window.
    let included = sources.map { source in
      let account = Account(id: source.id, risk: .other, groups: source.groups)
      let window = account.tightest ?? source.groups.flatMap(\.windows).max { $0.percent < $1.percent }
      return Column(id: source.id, blocked: false, reading: window.map { reading($0) })
    }
    columns =
      (grouped ? need + used + rest : accounts).map { account in
        let blocked = account.risk == .stopped || account.risk == .login
        return Column(
          id: account.id, blocked: blocked,
          reading: blocked ? nil : account.tightest.map { reading($0) })
      } + included

    func card(_ account: Account) -> Card {
      let plans = account.groups.filter { $0.kind != .extraUsage }
      let primary = account.primary
      let otherGroups = plans.filter { $0 != primary && $0.windows.contains { $0.limit.amount == nil } }
      let extras = otherGroups.compactMap { group in
        group.windows.max { $0.percent < $1.percent }.map { reading($0, group: group.kind) }
      }
      if grouped, account.used, let last = account.last {
        return .row(last: reading(last, group: account.groups.count > 1 ? primary?.kind : nil), others: extras)
      }
      if plans.count(where: { $0.windows.count > 1 }) > 1 {
        return .wide(
          plans.compactMap { group in
            guard let big = group.windows.max(by: { $0.percent < $1.percent }) else { return nil }
            let others = group.windows.filter { $0.id != big.id }.map { reading($0) }
            return Panel(main: reading(big, group: group.kind), others: others)
          })
      }
      guard let big = account.tightest else { return .compact(main: nil, others: [], more: 0) }
      let siblings = primary?.windows.filter { $0.id != big.id && $0.limit.amount == nil } ?? []
      let others = siblings.map { reading($0) } + extras
      return .compact(main: reading(big), others: Array(others.prefix(2)), more: max(0, others.count - 2))
    }
    cards = Dictionary(accounts.map { ($0.id, card($0)) }, uniquingKeysWith: { first, _ in first })
  }
}
