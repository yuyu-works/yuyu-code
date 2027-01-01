import SwiftUI
import YuyuKit

// The accounts under Plan quota: each account's card, the sources beside the agents, and what the
// tile says of them all.

/// One card under Plan limits: an account's plan windows, an OpenCode provider's, or the money an
/// account or a provider holds when that is all it reports.
struct PlanCard: Identifiable, Equatable {
  enum State: Equatable { case ready, reading, notYet, failed }

  /// Why the last read of its limits failed, as the card words it.
  enum Failure: Hashable {
    /// Signed out, with the agent whose page signs in again.
    case signIn(hostId: String, agentId: String)
    case network
    case verify
    case other
  }

  /// A computer the card's account is used on, and what its agent there is called.
  struct Place: Hashable {
    var hostId: String
    var hostName: String
    var agentId: String
    var agentName: String
    var subscription: AgentStatus.Subscription?
    var expired = false
  }

  /// `accountPrefix` and the account's key; for what is one computer's own, the agent's id with an
  /// OpenCode provider's after a colon.
  var id: String
  /// The computer the card opens on: the first shown that it is on.
  var hostId: String
  var agentId: String
  var name: String
  /// The whole plan, such as Claude Max, or an OpenCode provider's name; nil when unknown.
  var plan: String?
  /// The plan without the brand the agent's mark shows, such as Max or Plus; nil when unknown.
  var tier: String? = nil
  var email: String?
  var signInLabel: String?
  var namesHidden = false
  /// The account it stands for, to tell workspaces of one email apart.
  var identity: AccountIdentity? = nil
  var limits: [PlanLimit]
  /// What it holds beyond its windows, each wallet in its own currency.
  var balances: [ProviderBalance] = []
  /// Its rate-limit reset credits, as read last on any of its computers; nil when it holds none.
  var resets: AccountResets?
  var state: State
  /// When its windows were last read; nil when they never were.
  var readAt: Double?
  /// The computer that read them, which may be one not shown.
  var readOn: String?
  /// The computers shown that it is on, in their order.
  var places: [Place]
  /// An OpenCode provider's, which a computer reports without an account to go by.
  var provider = false
  var failure: Failure?

  var subscription: AgentStatus.Subscription? {
    AgentStatus.Subscription.acrossComputers(places.compactMap(\.subscription))
  }

  var expired: Place? { places.first(where: \.expired) }

  static let accountPrefix = "account:"

  /// The account's key when the card is an account's, which is one on every computer.
  var accountKey: String? {
    id.hasPrefix(Self.accountPrefix) ? String(id.dropFirst(Self.accountPrefix.count)) : nil
  }

  /// Unique across computers.
  var key: String { accountKey == nil ? "\(hostId)/\(id)" : id }

  /// It reports money and no windows, so it shows the amount alone and opens no page.
  var balanceOnly: Bool {
    limits.isEmpty && !balances.isEmpty && state != .failed && subscription == nil && expired == nil
  }

  /// How a read of an agent's limits on a host is keyed; an account's read goes by its card's id.
  static func readKey(_ hostId: String, _ agentId: String) -> String { "\(hostId)/\(agentId)" }

  /// The cards of `hosts`, in their order and their agents', and the agents with usage that report
  /// no plan limits, for the line under the cards; an agent turned off has neither, as on the
  /// desktop. An account is one card however many computers and agents it is signed in on, with its
  /// newest reading in `readings`; what cannot be told to be one account stays each computer's own.
  /// An API key or a gateway pays per request, so with nothing read it gets none. `used` gives each
  /// host's agents with usage, by the host's id.
  static func cards(
    _ hosts: [HostModel], readings: PlanReadings, aliases: [String: String]?, used: [String: [String]] = [:],
    reads: [String: UsagePageModel.LimitRead] = [:]
  ) -> (cards: [PlanCard], unreported: [String]) {
    var indices: [String: Int] = [:]
    var cards: [PlanCard] = []
    var unreported: [String] = []
    for host in hosts {
      let used = Set(used[host.id] ?? [])
      for agent in host.agents.listedAgents {
        let key = readings.accountKey(of: agent)
        let identifier = key.map { accountPrefix + $0 } ?? readKey(host.id, agent.id)
        let label = aliases.map { $0[identifier] ?? String(localized: "Agent") } ?? agent.name
        var place = Place(hostId: host.id, hostName: host.displayName, agentId: agent.id, agentName: label)
        if let providers = agent.providers, (agent.harnessId ?? AgentMark.harness(agent.id)) == "opencode" {
          let found = providerCards(agent, providers, place: place)
          cards += found
          if found.isEmpty, used.contains(agent.id) { unreported.append(label) }
          continue
        }
        if YuyuBrand.SUBSCRIPTION_DATES {
          place.subscription = agent.subscription
          place.expired = agent.subscriptionLoginExpired
        }
        let hasStatus = place.subscription != nil || place.expired
        let reading = key.flatMap(readings.reading)
        let limits = reading?.limits ?? agent.limits
        let balances = agent.balances ?? []
        let perRequest = agent.account?.kind == "api_key" || agent.account?.kind == "gateway"
        // A signed-in account that never reported shows too, so it is not taken for a missing one.
        let signedIn = key != nil && agent.capabilities?.reports == true
        guard hasStatus || !limits.isEmpty || !balances.isEmpty || signedIn || used.contains(agent.id) else {
          continue
        }
        if !hasStatus && limits.isEmpty && balances.isEmpty && (perRequest || agent.capabilities?.reports != true) {
          unreported.append(label)
          continue
        }
        let id = key.map { accountPrefix + $0 } ?? agent.id
        if key != nil, let index = indices[id] {
          cards[index].places.append(place)
          // An older computer reports no id, so the card takes it from the next one.
          if cards[index].identity != agent.accountIdentity, agent.account?.id?.isEmpty == false {
            cards[index].identity = agent.accountIdentity
          }
          cards[index].resets = AccountResets.newer(cards[index].resets, AccountResets(agent, hostId: host.id))
          continue
        }
        if key != nil { indices[id] = cards.count }
        let read = reads[key == nil ? readKey(host.id, agent.id) : id]
        let failure = agent.limitsError.map { Failure($0, hostId: host.id, agentId: agent.id) }
        let state: State =
          read == .failed || failure != nil && read != .reading
          ? .failed : !limits.isEmpty || !balances.isEmpty ? .ready : read == .reading ? .reading : .notYet
        cards.append(
          PlanCard(
            id: id, hostId: host.id, agentId: agent.id, name: label,
            plan: agent.account?.planName, tier: agent.account?.planTier,
            email: aliases == nil ? agent.account?.email : nil,
            signInLabel: agent.quotaSignInLabel(namesHidden: aliases != nil), namesHidden: aliases != nil,
            identity: agent.accountIdentity, limits: limits, balances: balances,
            resets: AccountResets(agent, hostId: host.id), state: state,
            readAt: limits.map(\.observedAt).max(),
            readOn: reading?.hostId ?? host.id, places: [place],
            failure: state == .failed ? failure ?? (host.state.isConnected ? .other : .network) : nil))
      }
    }
    return (cards, unreported)
  }

  /// An OpenCode agent's providers, each a card: its plan windows with its balances on the last
  /// line, or the money alone for a provider that reports only that.
  private static func providerCards(_ agent: AgentStatus, _ providers: [AgentProvider], place: Place) -> [PlanCard] {
    providers.compactMap { provider in
      guard let usage = provider.usage,
        !usage.limits.isEmpty || !usage.balances.isEmpty || usage.state == "error"
      else { return nil }
      return PlanCard(
        id: "\(agent.id):\(provider.id)", hostId: place.hostId, agentId: agent.id, name: provider.name,
        plan: provider.name, limits: usage.limits, balances: usage.balances,
        state: usage.state == "error" ? .failed : .ready,
        readAt: usage.limits.map(\.observedAt).max() ?? usage.observedAt, readOn: place.hostId, places: [place],
        provider: true, failure: usage.error.map { Failure($0, hostId: place.hostId, agentId: agent.id) })
    }
  }

  /// The computers it is on, each once.
  var hostNames: [String] {
    var seen: Set<String> = []
    return places.map(\.hostName).filter { seen.insert($0).inserted }
  }
}

extension PlanCard.Failure {
  /// What the host's own error comes down to.
  init(_ error: String, hostId: String, agentId: String) {
    let text = error.lowercased()
    func has(_ words: [String]) -> Bool { words.contains(where: text.contains) }
    self =
      if has(["verify", "verification"]) {
        .verify
      } else if has([
        "econn", "enotfound", "etimedout", "eai_again", "network", "proxy", "socket", "timed out", "timeout",
        "fetch failed", "getaddrinfo", "tls", "certificate",
      ]) {
        .network
      } else if has([
        "401", "403", "unauthorized", "unauthenticated", "sign in", "sign-in", "signed out", "log in", "login",
        "expired", "invalid_grant", "credential",
      ]) {
        .signIn(hostId: hostId, agentId: agentId)
      } else {
        .other
      }
  }

  var text: LocalizedStringKey {
    switch self {
    case .signIn: "Sign-in expired; sign in again"
    case .network: "Network or proxy error"
    case .verify: "Account verification required"
    case .other: "Couldn’t read plan usage"
    }
  }
}

// MARK: Other sources

/// The plan windows and balances the computers read outside their agents, and which of them count
/// in Plan quota's rings, a choice of this device.
@Observable
final class QuotaSources {
  static let shared = QuotaSources()
  private static let ringKey = "quotaRingSources"

  private(set) var byHost: [String: ExternalQuotas] = [:]
  private(set) var ring: Set<String>
  @ObservationIgnored private var readTracker = PlanLimitReadTracker()

  private init() {
    ring = Set(UserDefaults.standard.stringArray(forKey: Self.ringKey) ?? [])
  }

  func read(_ hosts: [HostModel], again: Bool = false, bypassCooldown: Bool = false) async {
    var uniqueHosts: [HostModel] = []
    var seen: Set<String> = []
    for host in hosts where seen.insert(host.id).inserted { uniqueHosts.append(host) }
    let started = Set(
      readTracker.start(uniqueHosts.map(\.id), force: again, quiet: true, bypassCooldown: bypassCooldown))
    let targets = uniqueHosts.filter { started.contains($0.id) }
    guard !targets.isEmpty else { return }
    await withTaskGroup(of: (String, ExternalQuotas?, Bool).self) { group in
      for host in targets {
        let (id, client) = (host.id, host.client)
        group.addTask {
          do {
            let quotas = try await (again ? client.refreshExternalQuotas() : client.externalQuotas())
            return (id, quotas, true)
          } catch {
            return (id, nil, false)
          }
        }
      }
      for await (id, quotas, ok) in group {
        readTracker.finish(id, ok: ok, quiet: true, cancelled: Task.isCancelled)
        if let quotas, byHost[id] != quotas { byHost[id] = quotas }
      }
    }
  }

  static func key(_ hostId: String, _ sourceKey: String) -> String { "\(hostId)\n\(sourceKey)" }

  func setRing(_ key: String, _ on: Bool) {
    if on { ring.insert(key) } else { ring.remove(key) }
    UserDefaults.standard.set(ring.sorted(), forKey: Self.ringKey)
  }
}

/// A source's card: its windows, or the money left with it.
struct QuotaSource: Identifiable {
  var hostId: String
  var hostName: String
  var card: ExternalQuotas.Card
  /// Its key among the sources that count in the ring; nil for all but a source's first card with
  /// windows.
  var ringKey: String?
  /// The page that manages it.
  var route: AppRoute?
  /// Another source has the same name.
  var twin = false

  var id: String { "\(hostId)/\(card.key)" }

  /// The computers' cards, without an account an agent already shows.
  static func list(_ hosts: [HostModel], _ sources: QuotaSources) -> [QuotaSource] {
    let known = Set(
      hosts.flatMap(\.agents).compactMap { agent -> String? in
        guard let email = agent.account?.email, email.contains("@") else { return nil }
        let harness = agent.harnessId ?? AgentMark.harness(agent.id)
        return ExternalQuotas.identity(brand: harness == "claude-code" ? "claude" : harness, email: email)
      })
    var seen: Set<String> = []
    var list: [QuotaSource] = []
    for host in hosts {
      guard let quotas = sources.byHost[host.id] else { continue }
      for card in quotas.cards where !card.limits.isEmpty || !card.balances.isEmpty || card.state == "error" {
        if let hash = card.accountIdentityHash, known.contains(hash) || !seen.insert(hash).inserted { continue }
        let key = QuotaSources.key(host.id, card.sourceKey)
        let source = quotas.sources.first { $0.sourceKey == card.sourceKey }
        if card.sourceKind == "provider", card.limits.isEmpty,
          let id = source?.providerId,
          host.providers.contains(where: {
            $0.id == id && !$0.isLocal && $0.balanceSpec != nil && $0.balance != nil
          })
        {
          continue
        }
        let route: AppRoute? =
          if let plugin = source?.pluginId {
            .plugin(hostId: host.id, pluginId: plugin)
          } else if card.sourceKind == "provider" {
            .manage(host.id, .providers)
          } else {
            nil
          }
        let first = !card.limits.isEmpty && !list.contains { $0.ringKey == key }
        list.append(
          QuotaSource(
            hostId: host.id, hostName: host.displayName, card: card, ringKey: first ? key : nil, route: route))
      }
    }
    for index in list.indices {
      list[index].twin = list.count { $0.card.title == list[index].card.title } > 1
    }
    return list
  }
}

// MARK: The board

/// An account as Plan quota shows it.
struct QuotaCard: Identifiable {
  let stamp = UUID()
  var card: PlanCard
  var name: String
  var groups: [QuotaGroup]
  var rings: [QuotaWindow]
  let account: UsagePageRules.Account
  var risk: SubscriptionRisk
  var blocked: Bool { risk == .stopped || risk == .login }

  var id: String { card.key }
  var heading: String {
    guard let label = card.signInLabel, label != name else { return name }
    return "\(name) · \(label)"
  }
  var windows: [QuotaWindow] { groups.flatMap(\.windows) }
  var credits: ProviderBalance? { card.balances.first { $0.amount > 0 } }
  /// All positive balances held by this account, kept separate per currency.
  var positiveBalances: [ProviderBalance] { card.balances.filter { $0.amount > 0 } }

  /// Balances to display under the account's windows, including zero-amount wallets that carry an
  /// expiry date (such as expired add-on packs).
  func shownBalances(now: Double) -> [ProviderBalance] {
    card.balances.filter { $0.amount > 0 || $0.expiryNote(now: now) != nil }
  }

  init(_ card: PlanCard, heading: String, workspaces: [String: String], now: Double) {
    self.card = card
    risk =
      YuyuBrand.SUBSCRIPTION_DATES
      ? SubscriptionRisk(
        card.subscription, expired: card.expired != nil, today: SubscriptionDay.string(UsageFormat.date(now)))
      : .other
    name = heading
    if let workspace = workspaces[card.key] {
      name += " · \(workspace)"
      // The name says it now.
      self.card.tier = nil
    }
    let credits = card.balances.contains { $0.amount > 0 }
    rings = card.limits.quotaRings(now: now)
    groups = card.limits.quotaGroups(credits: credits, now: now)
    let attention: String? =
      switch risk {
      case .login: "login"
      case .soon: "soon"
      case .stopped: "stopped"
      case .other: nil
      }
    let days = card.subscription.map { SubscriptionWords($0, now: UsageFormat.date(now)) }?.left
    account = UsagePageRules.Account(
      id: card.key, agent: AgentMark.harness(card.agentId),
      state: String(describing: card.state), attention: attention, days: days, groups: Self.pageGroups(groups))
  }

  static func pageGroups(_ groups: [QuotaGroup]) -> [UsagePageRules.Group] {
    groups.map { group in
      UsagePageRules.Group(
        kind: group.kind == .extraUsage ? "extra" : "plan",
        name: QuotaCardView.name(group.kind),
        windows: group.windows.map { window in
          UsagePageRules.Window(
            name: QuotaWindowRow.name(window.limit), minutes: window.limit.length.map { $0 / 60_000 },
            percent: window.percent, reached: window.reached, covered: window.covered,
            money: window.limit.amount != nil,
            resetsAt: window.resetsAt, runsOutAt: window.runsOutAt)
        })
    }
  }
}

/// Reuse unchanged account projections between status updates within the same clock tick.
final class QuotaCardCache {
  struct Entry {
    let input: PlanCard
    let heading: String
    let workspace: String?
    let output: QuotaCard
  }
  var time: Double = 0
  var entries: [String: Entry] = [:]
}

struct QuotaBoard {
  /// What the tile says of every account.
  enum Summary: Hashable {
    case attention(stopped: Int, login: Int, soon: Int)
    case none, reading
    /// The agents could not be read, so which accounts there are is not known.
    case unread
    case used(Int, early: Int, next: Double?)
    case early(Int, next: Double?)
    case fine(tightest: Int?)
  }

  struct Ring: Identifiable {
    var id: String
    var agentId: String?
    var name: String
    var rings: [QuotaWindow]
    var group: QuotaGroup.Kind? = nil
    var state: PlanCard.State
    var risk: SubscriptionRisk = .other
  }

  var now: Double
  var cards: [QuotaCard]
  /// The accounts and providers that only hold money, listed with the other sources.
  var money: [QuotaCard]
  var sources: [QuotaSource]
  var summary: Summary
  let balances: UsageBalances
  var fleet: QuotaFleet?
  var rings: [Ring]
  var included: [QuotaSource]
  /// The agents with usage that report no quota.
  var silent: [String]

  func currencies(for part: UsagePart) -> [String] {
    let plans = cards + money
    let limits = plans.flatMap(\.card.limits) + sources.flatMap(\.card.limits)
    let balances = plans.flatMap(\.card.balances) + sources.flatMap(\.card.balances)
    let units = limits.compactMap { $0.amount?.unit } + balances.map(\.currency) + self.balances.codes
    let tile = rings.compactMap { $0.rings.max { $0.percent < $1.percent }?.limit.amount?.unit }
    return (part == .quota ? units : tile + (showsProviders ? self.balances.codes : [])).map {
      $0.trimmingCharacters(in: .whitespaces).uppercased()
    }
    .filter { Locale.commonISOCurrencyCodes.contains($0) }
  }

  var balanceOnly: Bool {
    UsagePageRules.second(plans: cards.count + included.count, providers: balances.walletCount) == "balance"
  }

  var showsProviders: Bool {
    balanceOnly || (summary == .none && !balances.entries.isEmpty)
  }

  var empty: Bool { cards.isEmpty && money.isEmpty && sources.isEmpty && balances.entries.isEmpty }

  init(
    hosts: [HostModel], readings: PlanReadings, aliases: [String: String]?, used: [String: [String]],
    reads: [String: UsagePageModel.LimitRead],
    sort: QuotaSort, saved: [String], now: Double, cache: QuotaCardCache
  ) {
    let found = PlanCard.cards(hosts, readings: readings, aliases: aliases, used: used, reads: reads)
    let peers = Dictionary(grouping: found.cards.filter { !$0.provider }, by: \.name)
    func heading(_ card: PlanCard) -> String {
      if card.provider { return card.plan ?? card.name }
      guard let same = peers[card.name], same.count > 1 else { return card.name }
      if let host = card.hostNames.first, same.first?.hostId != same.last?.hostId {
        return card.name + " · " + host
      }
      return card.email.flatMap { $0.isEmpty ? nil : $0 } ?? card.name
    }
    let workspaces =
      aliases == nil
      ? WorkspaceEntry.marks(
        found.cards.compactMap { card in
          card.identity.map {
            WorkspaceEntry(
              key: card.key, identity: $0, name: heading(card), plan: card.tier)
          }
        }) : [:]
    var updated: [String: QuotaCardCache.Entry] = [:]
    let all = found.cards.map { card -> QuotaCard in
      let title = heading(card)
      let workspace = workspaces[card.key]
      if cache.time == now, let entry = cache.entries[card.key], entry.input == card,
        entry.heading == title, entry.workspace == workspace
      {
        updated[card.key] = entry
        return entry.output
      }
      let output = QuotaCard(card, heading: title, workspaces: workspaces, now: now)
      updated[card.key] = .init(input: card, heading: title, workspace: workspace, output: output)
      return output
    }
    cache.entries = updated
    cache.time = now
    let plans = all.filter { !$0.card.balanceOnly }
    let shared = QuotaSources.shared
    self.now = now
    let accounts = plans.map(\.account)
    let fleet = plans.count >= 17 ? QuotaFleet(accounts: accounts, cards: plans, now: now) : nil
    self.fleet = fleet
    if sort == .risk, let fleet {
      cards = fleet.ordered
    } else {
      let order = sort.order(
        plans.map { card in
          QuotaSort.Card(
            key: card.id, name: card.name, tier: card.card.tier ?? "", windows: card.groups.sortWindows,
            emptyRank: card.card.state == .failed ? 0 : card.card.state == .notYet ? 1 : 2,
            risk: card.risk, day: card.card.subscription?.date?.day)
        }, saved: saved, now: now)
      let byKey = Dictionary(plans.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
      cards = order.compactMap { byKey[$0] }
    }
    money = all.filter(\.card.balanceOnly)
    balances = UsageBalances(hosts)
    sources = QuotaSource.list(hosts, shared)
    if aliases != nil {
      for index in sources.indices where sources[index].card.sourceKind != "provider" {
        let card = sources[index].card
        if card.accountIdentityHash != nil || card.title.contains("@") {
          sources[index].card.title = card.sourceTitle.contains("@") ? String(localized: "Agent") : card.sourceTitle
        }
      }
    }
    var names: Set<String> = []
    silent = found.unreported.filter { names.insert($0).inserted }

    included = sources.filter {
      !$0.card.limits.isEmpty && shared.ring.contains(QuotaSources.key($0.hostId, $0.card.sourceKey))
    }
    rings =
      cards.map {
        Ring(
          id: $0.id, agentId: $0.card.agentId, name: $0.name, rings: $0.blocked ? [] : $0.rings,
          group: $0.groups.count > 1 ? $0.groups.primaryQuotaGroup?.kind : nil,
          state: $0.card.state, risk: $0.risk)
      }
      + included.map { source in
        let limits = source.card.limits
        let own = limits.quotaRings(now: now)
        let groups = limits.quotaGroups(now: now)
        return Ring(
          id: source.id, agentId: nil, name: source.card.title,
          rings: own.isEmpty ? limits.filter { $0.usedPercent != nil }.map { QuotaWindow($0, now: now) } : own,
          group: groups.count > 1 ? groups.primaryQuotaGroup?.kind : nil,
          state: .ready)
      }
    let windows = cards.flatMap(\.windows) + included.flatMap { $0.card.limits.map { QuotaWindow($0, now: now) } }
    let out = windows.count { $0.reached }
    let early = windows.count { $0.runsOutAt != nil }
    let next = windows.nextSummaryReset(now: now)
    let (stopped, login, soon) = UsagePageRules.attention(accounts)
    summary =
      if stopped + login + soon > 0 {
        .attention(stopped: stopped, login: login, soon: soon)
      } else if cards.isEmpty && included.isEmpty {
        if hosts.contains(where: { $0.mayAnswer && !$0.known.contains(.agents) && $0.gaps[.agents] == nil }) {
          .reading
        } else {
          hosts.contains { $0.gaps[.agents] != nil } ? .unread : .none
        }
      } else if out > 0 {
        .used(out, early: early, next: next)
      } else if early > 0 {
        .early(early, next: next)
      } else if windows.isEmpty {
        cards.contains { $0.card.state == .reading } ? .reading : .fine(tightest: nil)
      } else {
        .fine(tightest: windows.filter { !$0.limit.isExtraUsage && $0.limit.amount == nil }.map(\.percent).max())
      }
  }
}

// MARK: Shared parts

/// A window's bar, filled to its share in its level's color, or in a color of its own.
struct LimitBar: View {
  let share: Double
  let fill: Color
  var height: CGFloat = 4

  init(share: Double, level: PlanLimit.Level, height: CGFloat = 4) {
    self.init(share: share, fill: Palette.limit(level), height: height)
  }

  init(share: Double, fill: Color, height: CGFloat = 4) {
    self.share = share
    self.fill = fill
    self.height = height
  }

  var body: some View {
    GeometryReader { proxy in
      let width = GeometrySafety.nonNegativeFinite(proxy.size.width)
      let clampedShare = GeometrySafety.clamped(share, min: 0, max: 1)
      Capsule().fill(Palette.ringTrack)
        .overlay(alignment: .leading) {
          Capsule().fill(fill).frame(width: width * CGFloat(clampedShare))
        }
    }
    .frame(height: height)
    .accessibilityHidden(true)
  }
}

extension HostModel {
  /// Whether the computer is there or still being reached.
  var mayAnswer: Bool {
    switch state {
    case .connected, .connecting, .reconnecting: true
    case .hostOffline, .unreachable: false
    }
  }

  /// The agent's plan limits as last read of its account on any computer.
  func planLimits(of agent: AgentStatus) -> [PlanLimit] {
    app?.planReadings.limits(of: agent) ?? agent.limits
  }
}

extension AppModel {
  /// The newest reading of every account on any computer.
  var planReadings: PlanReadings { PlanReadings(hosts: hosts.map { ($0.id, $0.agents) }) }
}
