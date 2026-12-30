import SwiftUI
import YuyuKit

extension EnvironmentValues {
  @Entry var usageScrollProxy: ScrollViewProxy?
}

/// An external link must reopen its page even if the user switched tabs after the last visit.
struct UsageRequest: Hashable {
  let part: UsagePart
  let id = UUID()
}

/// Usage of all computers or just one, optionally opened on an account.
struct UsageView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var phase
  @AppStorage("usageHideAccountNames") private var hidden = false
  @AppStorage("usageAccountNumbers") private var recorded = Data()
  @AppStorage("quotaSort") private var storedSort = QuotaSort.risk
  private var sort: QuotaSort {
    !YuyuBrand.SUBSCRIPTION_DATES && storedSort == .expiry ? .risk : storedSort
  }
  /// The accounts' own order, a key a line.
  @AppStorage("quotaOrder") private var savedOrder = ""
  @State private var model = UsagePageModel()
  private static let lastQuotaKey = "usageShowsQuota"
  @State private var part: UsagePart
  @State private var hostId: String?
  @State private var now = Date.now
  /// The window whose details show.
  @State private var opened: String?
  @State private var spending: QuotaCard?
  @State private var datesShown = false
  @State private var toast: String?
  @State private var position = ScrollPosition(edge: .top)
  /// The agent the page was opened for, until its account was found.
  @State private var wanted: String?

  init(hostId: String? = nil, agent: String? = nil, initialPart: UsagePart? = nil) {
    let last: UsagePart = UserDefaults.standard.bool(forKey: Self.lastQuotaKey) ? .quota : .stats
    _part = State(initialValue: initialPart ?? (hostId != nil || agent != nil ? .quota : last))
    _hostId = State(initialValue: hostId)
    _wanted = State(initialValue: agent)
  }

  private var hosts: [HostModel] {
    hostId.flatMap(app.host).map { [$0] } ?? app.hosts
  }

  private var order: [String] {
    guard !savedOrder.isEmpty else { return [] }
    return app.planReadings.accounts.current(
      savedOrder.components(separatedBy: "\t"), prefix: PlanCard.accountPrefix)
  }

  private func currencySymbols(_ quota: QuotaBoard) -> UsageCurrencySymbols {
    var codes = part == .quota ? quota.currencies(for: part) : []
    if part == .stats, let board = model.board, !board.empty {
      codes += board.allParts.pricedCurrencies.map(\.currency)
      if board.kind != .cost {
        codes += board.rows[model.group, default: []].flatMap { $0.currencyCosts.map(\.currency) }
      }
    }
    return UsageCurrencySymbols(codes)
  }

  var body: some View {
    let hosts = hosts
    let readings = app.planReadings
    var numbers = (try? JSONDecoder().decode(UsageAccountNumbers.self, from: recorded)) ?? UsageAccountNumbers()
    let aliases = numbers.labels(
      hosts: app.hosts.map { ($0.id, $0.agents.listedAgents) }, accounts: readings.accounts,
      history: model.used.values.flatMap(\.self).sorted())
    let names = UsageNames(hosts: hosts, aliases: hidden ? aliases : nil, keys: readings.accounts, focus: model.focus)
    let quota = QuotaBoard(
      hosts: hosts, readings: readings, aliases: names.aliases, used: model.used, reads: model.limitReads, sort: sort,
      saved: order,
      now: now.timeIntervalSince1970 * 1000)
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
          if app.hosts.isEmpty {
            UsageNothing(
              icon: .computer, title: Text("No computer yet"), note: Text("Usage shows here once a computer is added.")
            )
            .padding(.top, 40)
          } else {
            UsageScopeLine(model: model, hosts: hosts, hostId: $hostId, now: now)
              .frame(maxWidth: .infinity, minHeight: 20)
              .padding(.top, 6)
              .padding(.bottom, part == .quota ? 16 : 0)
            switch part {
            case .stats: stats(hosts, quota, names)
            case .quota:
              QuotaView(
                board: quota, hosts: hosts, oneHost: hosts.count == 1,
                sort: Binding(get: { sort }, set: { storedSort = $0 }), opened: $opened,
                open: { card in open(card) }, retry: { card in Task { await model.retry(card.card) } },
                spend: { spending = $0 }, reorder: { savedOrder = $0.joined(separator: "\t") })
            }
          }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: 900)
        .frame(maxWidth: .infinity)
      }
      .contentMargins(.bottom, 32, for: .scrollContent)
      .scrollPosition($position)
      .environment(\.usageScrollProxy, proxy)
    }
    .environment(\.quotaCurrencySymbols, currencySymbols(quota))
    .deskGround()
    .modifier(UsageBar(model: model, hosts: hosts, part: Binding(get: { part }, set: show), hidden: $hidden))
    .onChange(of: part, initial: true) { _, next in
      #if DEBUG
        if UsageGallery.isOn { return }
      #endif
      UserDefaults.standard.set(next == .quota, forKey: Self.lastQuotaKey)
    }
    .onChange(of: numbers, initial: true) { _, next in
      if let data = try? JSONEncoder().encode(next) { recorded = data }
    }
    .onChange(of: hidden) { toast = nil }
    .overlay(alignment: .bottom) { toastView }
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .task(id: visits) {
      guard !Task.isCancelled else { return }
      if phase == .active { await model.open(hosts) } else { model.pause() }
    }
    .task(id: hosts.filter { $0.state.isConnected && $0.known.contains(.agents) }.map(\.id)) {
      await model.openLimits(hosts)
    }
    .task { await tick() }
    .task(id: ExpiredRead(foreground: app.foreground, cards: expired(quota))) {
      guard app.foreground else { return }
      let (cards, board) = (expired(quota), quota.cards)
      // Its own task: the answer changes the id, which would cancel the read that brought it.
      Task { await model.readExpired(cards, of: board) }
    }
    .onDisappear { model.leftPage() }
    #if DEBUG
      .frame(maxWidth: UsageGallery.width ?? .infinity)
      .task { await stage() }
    #endif
    .onChange(of: app.foreground) { _, front in
      if front { now = .now }
    }
    .onChange(of: quota.cards.map(\.id), initial: true) { find(quota) }
    .onChange(of: hostId) { old, _ in
      opened = nil
      if old != nil { wanted = nil }
      model.resetFiltersForHostChange()
    }
    .onChange(of: sort) { old, new in
      // The own order starts as the one that showed.
      guard new == .custom, order.isEmpty else { return }
      savedOrder = quota.cards.map(\.id).joined(separator: "\t")
    }
    .onChange(of: model.refusal) { _, text in
      guard let text else { return }
      say(names.failure(text))
      model.refusal = nil
    }
    .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
      // Today, and the activity that ends on it, move on.
      now = .now
      model.load()
    }
    .drawer(isPresented: $datesShown) { dates }
    .drawer(item: $spending) { card in UsageResetDrawer(card: card) { say($0) } }
  }

  private struct Visit: Equatable {
    let host: ObjectIdentifier
    let connected: Bool
    let account: ObjectIdentifier
    let active: Bool
    let revision: Int
  }

  private var visits: [Visit] {
    let account = ObjectIdentifier(app.account.pairingAccount)
    return hosts.map {
      Visit(
        host: ObjectIdentifier($0), connected: $0.state.isConnected, account: account,
        active: phase == .active, revision: $0.usageRevision)
    }
  }

  // MARK: Statistics

  @ViewBuilder private func stats(_ hosts: [HostModel], _ quota: QuotaBoard, _ names: UsageNames) -> some View {
    if !model.neverCounted, model.board != nil || model.error != nil || !hosts.contains(where: \.state.isConnected) {
      Section {
        UsageTools(
          model: model, hosts: hosts, names: names, accountName: account(quota)?.name,
          windows: windows(quota)
        ) { export($0, names) }
        StatsView(model: model, hosts: hosts, names: names)
      } header: {
        UsageRangeBar(model: model) { datesShown = true }
          .padding(.horizontal, 16)
          .background(Palette.app)
          .padding(.horizontal, -16)
      }
    } else {
      StatsView(model: model, hosts: hosts, names: names)
    }
  }

  private var dates: some View {
    let calendar = UsageCalendar()
    let today = calendar.day(of: Date.now.timeIntervalSince1970 * 1000)
    let first = model.board?.first
    let selection =
      model.behind
      ? model.window?.span ?? calendar.range(model.range, today: today, first: first)
      : model.board?.range
    return UsageDatesDrawer(calendar: calendar, today: today, first: first, range: selection) {
      model.choose(range: .custom(from: $0.from, to: $0.to))
    }
  }

  /// The windows under way of the account the statistics keep to.
  private func windows(_ quota: QuotaBoard) -> [UsageWindow] {
    guard let card = account(quota) else { return [] }
    return card.groups.flatMap { group in
      group.windows.compactMap { window in
        guard let span = window.limit.span(now: quota.now) else { return nil }
        let name = Self.windowName(window.limit)
        let full = if case .models(let models) = group.kind { "\(models) · \(name)" } else { name }
        return UsageWindow(id: window.id, name: full, span: span)
      }
    }
  }

  private static func windowName(_ limit: PlanLimit) -> String {
    switch limit.length.map({ Int($0 / 3_600_000) }) {
    case 24: String(localized: "Daily window")
    case 7 * 24: String(localized: "Weekly window")
    case 30 * 24: String(localized: "Monthly window")
    case 365 * 24: String(localized: "Annual window")
    case let hours? where hours > 0 && hours < 24: String(localized: "\(hours)h window")
    default: String(localized: "\(limit.lengthName) window")
    }
  }

  private func account(_ quota: QuotaBoard) -> QuotaCard? {
    guard let focus = model.focus else { return nil }
    if let key = focus.card { return quota.cards.first { $0.id == key } }
    let found = quota.cards.filter { card in
      card.card.places.contains { focus.places[$0.hostId]?.contains($0.agentId) == true }
    }
    return found.count == 1 ? found[0] : nil
  }

  private func export(_ format: UsageExport.Format, _ names: UsageNames) {
    guard model.canExport, let page = model.page, let board = model.board else { return }
    let place = hosts.count == 1 ? hosts[0].displayName : String(localized: "All computers")
    let file = UsageExport(
      page: page, board: board, window: model.window, focus: model.focus, metric: model.metric, place: place,
      names: names)
    do { UsageExport.share(try file.write(format)) } catch { say(names.failure(error.localizedDescription)) }
  }

  // MARK: Moves

  private func show(_ next: UsagePart) {
    guard next != part else { return }
    opened = nil
    wanted = nil
    part = next
    position.scrollTo(edge: .top)
  }

  /// An account's card opens its statistics.
  private func open(_ card: QuotaCard) {
    model.choose(focus: .account(card.card))
    show(.stats)
  }

  /// Opens the page on the account it was opened for: its fullest window shows its details, and
  /// the statistics keep to it.
  private func find(_ quota: QuotaBoard) {
    guard let agent = wanted, let hostId,
      let card = quota.cards.first(where: { card in
        card.card.places.contains { $0.hostId == hostId && $0.agentId == agent }
      })
    else { return }
    wanted = nil
    model.choose(focus: .account(card.card))
    if YuyuBrand.SUBSCRIPTION_DATES {
      opened = card.id
      return
    }
    let first = card.windows.filter { $0.tone != .idle }.max { a, b in
      a.reached == b.reached ? a.percent < b.percent : !a.reached
    }
    if let first { opened = "\(card.id)/\(first.id)" }
  }

  private struct ExpiredRead: Hashable {
    var foreground: Bool
    var cards: [ExpiredPlanReads.Card]
  }

  private func expired(_ quota: QuotaBoard) -> [ExpiredPlanReads.Card] {
    quota.cards.compactMap { card in
      ExpiredPlanReads.Card(
        key: card.id, limits: card.card.limits,
        reachable: card.card.places.contains { place in
          app.host(place.hostId).map { $0.state.isConnected && $0.known.contains(.agents) } == true
        }, now: quota.now)
    }
  }

  /// The times left move on while the page shows.
  private func tick() async {
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(30))
      now = .now
    }
  }

  // MARK: Toast

  private func say(_ text: String) {
    withAnimation(.snappy) { toast = text }
  }

  @ViewBuilder private var toastView: some View {
    if let toast {
      ToastPill(icon: .checkCircle, text: Text(verbatim: toast))
        .padding(.bottom, 26)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .task(id: toast) {
          AccessibilityNotification.Announcement(toast).post()
          try? await Task.sleep(for: .seconds(4))
          guard !Task.isCancelled else { return }
          withAnimation(.snappy) { self.toast = nil }
        }
    }
  }

  #if DEBUG
    /// Sets the gallery's page up as a frame shows it, once its computers have answered.
    private func stage() async {
      guard let stage = UsageGallery.stage else {
        if UsageGallery.isOn { part = .quota }
        return
      }
      part = stage.hasPrefix("stats") ? .stats : .quota
      try? await Task.sleep(for: .seconds(2))
      switch stage {
      case "stats-dates": datesShown = true
      case "estimated", "stopped", "stats-account", "agent-date", "agent-stopped":
        guard UsageGallery.page == "usage-dates", let mac = app.host("gallery-macbook") else { return }
        let id = stage == "stopped" || stage == "agent-stopped" ? "claude-code~work" : "claude-code"
        if stage.hasPrefix("agent-") {
          app.open(.manage(mac.id, .agent(id)))
        } else if let card = PlanCard.cards(hosts, readings: app.planReadings, aliases: nil).cards.first(where: {
          $0.agentId == id
        }) {
          if stage == "stats-account" { model.choose(focus: .account(card)) } else { opened = card.key }
        }
      case "limit":
        hostId = "gallery-macbook"
        wanted = "codex"
      default: break
      }
    }
  #endif
}
