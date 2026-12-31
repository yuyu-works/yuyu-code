import Foundation

/// Synced copies share a balance. Different display names still have their own cards.
public struct UsageBalanceAccounts: Sendable {
  public struct Source: Sendable {
    public let hostId: String
    public let provider: HostModelProvider
    let online: Bool
    let agents: [String]

    public init(hostId: String, provider: HostModelProvider, online: Bool, agents: [String]) {
      self.hostId = hostId
      self.provider = provider
      self.online = online
      self.agents = agents
    }

    fileprivate var id: String { hostId + "\n" + provider.id }

    fileprivate var reading: UsagePageRules.Money {
      UsagePageRules.money(
        .init(
          id: id, local: provider.isLocal, reader: provider.balanceSpec?.reader, balance: provider.balance))
    }

    fileprivate var service: Service {
      let currency = (provider.balance?.currency ?? provider.currency ?? "")
        .trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
      if let preset = provider.presetId, !preset.isEmpty { return .preset(preset, currency) }
      return .custom(provider.endpoints.primaryHost?.lowercased() ?? "", currency)
    }

    fileprivate var walletID: String? {
      guard let value = provider.balance?.accountId?.trimmingCharacters(in: .whitespacesAndNewlines),
        !value.isEmpty
      else { return nil }
      return value
    }

    fileprivate var account: Account {
      if case .custom("", _) = service { return .separate(id) }
      let keyQuota = provider.balance?.scope == "key"
      if !keyQuota, let walletID { return .wallet(service, walletID) }
      guard let suffix = provider.key.last4?.trimmingCharacters(in: .whitespacesAndNewlines), !suffix.isEmpty
      else { return .separate(id) }
      return keyQuota ? .key(service, suffix) : .copy(service, suffix)
    }

    /// A failed refresh may still carry a stale amount. Prefer any successful reading.
    fileprivate func isNewer(than other: Source) -> Bool {
      guard let next = provider.balance else { return false }
      guard let previous = other.provider.balance else { return true }
      let success = next.error?.isEmpty ?? true
      if success != (previous.error?.isEmpty ?? true) { return success }
      return next.fetchedAt > previous.fetchedAt
    }
  }

  fileprivate enum Service: Hashable {
    case preset(String, String)
    case custom(String, String)
  }

  fileprivate enum Account: Hashable {
    case wallet(Service, String)
    case key(Service, String)
    case copy(Service, String)
    case separate(String)
  }

  private struct CardKey: Hashable {
    let account: Account
    let name: String
  }

  public struct Card: Sendable {
    public let id: String
    public let source: Source
    public let target: Source
    public let reading: UsagePageRules.Money
    public let agents: [String]
    public let showHost: Bool
  }

  public let cards: [Card]
  public let page: UsagePageRules.BalancePage
  public let hasSeparateBalances: Bool
  public let accountCount: Int

  public init(_ sources: [Source]) {
    var groups: [CardKey: [Source]] = [:]
    var keys: [CardKey] = []
    var accounts: [Account: Source] = [:]
    var order: [Account] = []
    for source in sources where !source.provider.isLocal {
      let account = source.account
      let key = CardKey(account: account, name: source.provider.name)
      if groups[key] == nil { keys.append(key) }
      groups[key, default: []].append(source)
      if let previous = accounts[account] {
        if source.isNewer(than: previous) { accounts[account] = source }
      } else {
        accounts[account] = source
        order.append(account)
      }
    }

    let names = Dictionary(grouping: keys, by: \.name)
    let cards: [Card] = keys.compactMap { key in
      guard let copies = groups[key], let first = copies.first else { return nil }
      let source = copies.dropFirst().reduce(first) { $1.isNewer(than: $0) ? $1 : $0 }
      let target = source.online ? source : copies.first(where: \.online) ?? source
      var seen = Set<String>()
      let agents = copies.flatMap(\.agents).filter { seen.insert($0).inserted }
      return Card(
        id: first.id, source: source, target: target, reading: source.reading, agents: agents,
        showHost: (names[key.name]?.count ?? 0) > 1)
    }
    let unique = order.compactMap { accounts[$0] }
    let wallets = unique.filter { $0.reading.amount != nil || $0.reading.old != nil }
    let groupsByService = Dictionary(grouping: wallets, by: \.service)
    let ambiguous = Set(
      groupsByService.compactMap { service, group in
        group.count > 1 && group.contains { $0.walletID == nil } ? service : nil
      })
    hasSeparateBalances = !ambiguous.isEmpty
    let totals = unique.compactMap { source -> UsagePageRules.Money? in
      let value = source.reading
      if ambiguous.contains(source.service), value.amount != nil || value.old != nil { return nil }
      return value
    }
    let page = UsagePageRules.balancePage(cards: cards.map { (id: $0.id, value: $0.reading) }, totals: totals)
    self.cards = cards
    self.page = page
    accountCount = totals.count { reading in
      if page.title.kind == "keys" { return (reading.left ?? 0) > 0 }
      return (reading.amount ?? reading.old ?? 0) > 0
    }
  }
}
