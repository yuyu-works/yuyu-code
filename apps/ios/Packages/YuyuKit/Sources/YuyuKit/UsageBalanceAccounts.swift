import Foundation

/// Synced copies share a balance. Different display names still have their own cards.
public struct UsageBalanceAccounts: Sendable {
  public struct Source: Sendable {
    public let hostId: String
    public let provider: HostModelProvider
    let online: Bool
    let agents: [String]
    /// What its own reading or settings name, or else what its key is known by on another computer.
    fileprivate var currency: String

    public init(hostId: String, provider: HostModelProvider, online: Bool, agents: [String]) {
      self.hostId = hostId
      self.provider = provider
      self.online = online
      self.agents = agents
      // A failed read may carry no currency; the provider's own setting still names one.
      currency =
        [provider.balance?.currency, provider.currency]
        .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() }
        .first { !$0.isEmpty } ?? ""
    }

    fileprivate var id: String { hostId + "\n" + provider.id }

    fileprivate var input: UsagePageRules.Provider {
      .init(id: id, local: provider.isLocal, reader: provider.balanceSpec?.reader, balance: provider.balance)
    }

    /// The services its money may sit with: the preset, then the host of every address.
    fileprivate var services: [Service] {
      let hosts = provider.endpoints.hosts.map { host -> Service in
        let name = host.lowercased()
        return .custom(name.hasSuffix(".") ? String(name.dropLast()) : name, currency)
      }
      guard let preset = provider.presetId, !preset.isEmpty else { return hosts.filter(\.isKnown) }
      return [Service.preset(preset, currency)] + hosts.filter(\.isKnown)
    }

    fileprivate var service: Service { services.first ?? .custom("", "") }

    fileprivate var walletID: String? {
      guard let value = provider.balance?.accountId?.trimmingCharacters(in: .whitespacesAndNewlines),
        !value.isEmpty
      else { return nil }
      return value
    }

    fileprivate var copy: Identity {
      if !service.isKnown { return .separate(id) }
      guard let suffix = provider.key.last4?.trimmingCharacters(in: .whitespacesAndNewlines), !suffix.isEmpty
      else { return .separate(id) }
      return .copy(service, suffix)
    }

    /// The copy without its currency.
    fileprivate var key: Identity {
      var source = self
      source.currency = ""
      return source.copy
    }

    private var failed: Bool { !(provider.balance?.error?.isEmpty ?? true) }

    /// A failed refresh keeps the last amount and its time; without one nothing was ever read.
    private var everRead: Bool {
      guard let balance = provider.balance else { return false }
      return !failed || balance.total != nil || balance.unlimited == true
    }

    fileprivate func isNewer(than other: Source) -> Bool {
      if everRead != other.everRead { return everRead }
      guard let next = provider.balance else { return false }
      guard let previous = other.provider.balance else { return true }
      if next.fetchedAt != previous.fetchedAt { return next.fetchedAt > previous.fetchedAt }
      return !failed && other.failed
    }
  }

  fileprivate enum Service: Hashable {
    case preset(String, String)
    case custom(String, String)

    var isKnown: Bool {
      if case .custom("", _) = self { return false }
      return true
    }
  }

  fileprivate enum Identity: Hashable {
    case wallet(Service, String)
    case copy(Service, String)
    case separate(String)
  }

  private struct Account: Hashable {
    let identity: Identity
    let scope: UsagePageRules.BalanceScope
  }

  private struct Copies {
    var scopes: Set<UsagePageRules.BalanceScope> = []
    var walletIDs: Set<String> = []

    func account(for source: Source) -> Account {
      let scope = source.input.scope(among: scopes)
      if scope == .account, source.service.isKnown,
        let id = source.walletID ?? (walletIDs.count == 1 ? walletIDs.first : nil)
      {
        return Account(identity: .wallet(source.service, id), scope: scope)
      }
      return Account(identity: source.copy, scope: scope)
    }
  }

  private struct CardKey: Hashable {
    let account: Account
    let name: String
  }

  public struct Card: Sendable {
    public let id: String
    public let source: Source
    public let target: Source
    public let scope: UsagePageRules.BalanceScope
    public let reading: UsagePageRules.Money
    public let agents: [String]
    public let showHost: Bool
    public var labelHostId: String? { showHost ? target.hostId : nil }
  }

  public let cards: [Card]
  public let page: UsagePageRules.BalancePage
  public let hasSeparateBalances: Bool
  public let walletCount: Int
  public let accountCount: Int
  public let keyTile: UsagePageRules.Money?

  public init(_ sources: [Source]) {
    var shown = sources.filter { !$0.provider.isLocal && !$0.provider.disabled }
    var currencies: [Identity: Set<String>] = [:]
    for source in shown where !source.currency.isEmpty {
      currencies[source.key, default: []].insert(source.currency)
    }
    // A copy that names no currency takes the one its key is known by, never one of two.
    for index in shown.indices where shown[index].currency.isEmpty {
      if let known = currencies[shown[index].key], known.count == 1, let currency = known.first {
        shown[index].currency = currency
      }
    }
    // Scope belongs to the copies, even if the newest successful reading came from an older host.
    var copies: [Identity: Copies] = [:]
    for source in shown {
      let scope = source.input.knownScope
      if let scope { copies[source.copy, default: Copies()].scopes.insert(scope) }
      if scope != .key, let id = source.walletID {
        copies[source.copy, default: Copies()].walletIDs.insert(id)
      }
    }
    var groups: [CardKey: [Source]] = [:]
    var keys: [CardKey] = []
    var accounts: [Account: Source] = [:]
    var order: [Account] = []
    var services: [Account: Set<Service>] = [:]
    for source in shown {
      let account = copies[source.copy, default: Copies()].account(for: source)
      let key = CardKey(account: account, name: source.provider.name)
      if groups[key] == nil { keys.append(key) }
      groups[key, default: []].append(source)
      services[account, default: []].formUnion(source.services)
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
        id: first.id, source: source, target: target, scope: key.account.scope,
        reading: UsagePageRules.money(source.input, scope: key.account.scope), agents: agents,
        showHost: (names[key.name]?.count ?? 0) > 1)
    }
    var wallets: [Service: [Identity]] = [:]
    let readings = order.compactMap { account -> (Set<Service>, UsagePageRules.Money)? in
      guard let source = accounts[account] else { return nil }
      let reading = UsagePageRules.money(source.input, scope: account.scope)
      let known = services[account] ?? []
      if reading.amount != nil {
        for service in known { wallets[service, default: []].append(account.identity) }
      }
      return (known, reading)
    }
    let ambiguous = Set(
      wallets.compactMap { service, group -> Service? in
        guard group.count > 1 else { return nil }
        for identity in group {
          if case .wallet = identity { continue }
          return service
        }
        return nil
      })
    hasSeparateBalances = !ambiguous.isEmpty
    let totals = readings.compactMap { known, reading in
      reading.amount != nil && !ambiguous.isDisjoint(with: known) ? nil : reading
    }
    let page = UsagePageRules.balancePage(
      cards: cards.map { (id: $0.id, scope: $0.scope, value: $0.reading) }, totals: totals)
    walletCount = cards.count { $0.scope == .account }
    // Never pair the sum of several keys with a single key's ring.
    keyTile = walletCount == 0 && totals.count == 1 ? totals.first : nil
    self.cards = cards
    self.page = page
    accountCount = totals.count { reading in
      if page.title.kind == "keys" { return (reading.left ?? 0) > 0 }
      return (reading.amount ?? 0) > 0
    }
  }
}
