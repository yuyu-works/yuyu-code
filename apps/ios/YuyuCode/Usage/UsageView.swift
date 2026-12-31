import SwiftUI
import YuyuKit

/// Usage of every computer, or of the one chosen in the title: the statistics and the plan quota,
/// switched by the two tabs on top. It opens on the quota from Home's ring; a limit's notice
/// opens it on its computer and account.
struct UsageView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var phase
  @Environment(\.inSplitLayout) private var inSplitLayout
  @AppStorage("usageHideAccountNames") private var hidden = false
  @AppStorage("usageAccountNumbers") private var recorded = Data()
  @AppStorage("quotaSort") private var storedSort = QuotaSort.risk
  private var sort: QuotaSort {
    !YuyuBrand.SUBSCRIPTION_DATES && storedSort == .expiry ? .risk : storedSort
  }
  /// The accounts' own order, a key a line.
  @AppStorage("quotaOrder") private var savedOrder = ""
  @State private var model = UsagePageModel()
  @State private var part: UsagePart
  @State private var scrolled = false
  @State private var tabsHeight: CGFloat = 54
  @State private var pickingWindow = false
  @State private var pickingAccount = false
  @State private var hostId: String?
  @State private var now = Date.now
  /// The window whose details show.
  @State private var opened: String?
  @State private var selected: UsageBalances.Entry?
  @State private var lastTab = "quota"
  @State private var snapshots = UsageSnapshots()
  @State private var filter = FleetFilter()
  @AppStorage(PlanLimitDisplayMode.storageKey) private var mode = PlanLimitDisplayMode.used
  @State private var cardCache = QuotaCardCache()
  @State private var datesShown = false
  @State private var toast: String?
  @State private var position = ScrollPosition(edge: .top)
  /// The agent the page was opened for, until its account was found.
  @State private var wanted: String?

  init(hostId: String? = nil, agent: String? = nil, initial: UsagePart? = nil) {
    let quota = hostId != nil || agent != nil || UserDefaults.standard.bool(forKey: "usageShowsQuota")
    _part = State(initialValue: initial ?? (quota ? .quota : .stats))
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
    var codes = quota.currencies(for: part)
    if let costs = model.spending {
      codes += (costs.week + costs.month).map(\.currency)
    }
    if part == .stats, let board = model.board, !board.empty {
      codes += board.allParts.pricedCurrencies.map(\.currency)
      if board.kind != .cost {
        codes += board.rows[model.group, default: []].flatMap { $0.currencyCosts.map(\.currency) }
      }
    }
    return UsageCurrencySymbols(codes)
  }

  var body: some View {
    let hosts: [HostModel] = self.hosts
    let snapshot = pageSnapshot(hosts)
    let quota = snapshot.quota
    let names = snapshot.names
    let plans: Int? = quota.summary == .reading && quota.cards.isEmpty ? nil : quota.cards.count
    let second: String = UsagePageRules.second(plans: plans, providers: quota.balances.entries.count, last: lastTab)
    let balance = second == "balance"
    let quotaTitle: String = balance ? String(localized: "Balance") : String(localized: "Plan quota")
    let pageTitle: String = part == .stats ? String(localized: "Usage statistics") : quotaTitle
    let title: String = scrolled ? pageTitle : String(localized: "Usage")

    let scroll = scrollContent(hosts, quota, names, quotaTitle: quotaTitle, balance: balance)
    let styled = pageLayout(scroll, quota: quota, second: second)
    let headed = titleBar(styled, hosts, quota, names, title: title, balance: balance)
    let drawers = accountDrawers(headed, quota, names)
    let saved = pagePreferences(drawers, numbers: snapshot.numbers)
    let reading = readingTasks(saved, hosts, quota)
    #if DEBUG
      let page = gallery(reading)
    #else
      let page = reading
    #endif
    return pageEvents(page, quota, names)
  }

  private func pageSnapshot(_ hosts: [HostModel]) -> UsageSnapshots.Value {
    snapshots.read(
      .init(
        hosts: hosts.map(ObjectIdentifier.init), hidden: hidden, sort: sort, order: savedOrder, now: now,
        focus: model.focus, owner: ObjectIdentifier(app.account.pairingAccount))
    ) {
      let readings = app.planReadings
      var numbers = (try? JSONDecoder().decode(UsageAccountNumbers.self, from: recorded)) ?? UsageAccountNumbers()
      let aliases = numbers.labels(
        hosts: app.hosts.map { ($0.id, $0.agents.listedAgents) }, accounts: readings.accounts,
        history: model.used.values.flatMap(\.self).sorted())
      let names = UsageNames(hosts: hosts, aliases: hidden ? aliases : nil, keys: readings.accounts, focus: model.focus)
      let quota = QuotaBoard(
        hosts: hosts, readings: readings, aliases: names.aliases, used: model.used, reads: model.limitReads, sort: sort,
        saved: order,
        now: now.timeIntervalSince1970 * 1000, cache: cardCache)
      return UsageSnapshots.Value(numbers: numbers, names: names, quota: quota)
    }
  }

  @ViewBuilder private func scrollContent(
    _ hosts: [HostModel], _ quota: QuotaBoard, _ names: UsageNames, quotaTitle: String, balance: Bool
  ) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
        if app.hosts.isEmpty {
          UsageNothing(
            icon: .computer, title: Text("No computer yet"), note: Text("Usage shows here once a computer is added.")
          )
          .padding(.top, 40)
        } else {
          if !filter.searching {
            tabs(quota, title: quotaTitle, balance: balance)
          }
          switch part {
          case .stats: stats(hosts, quota, names)
          case .quota:
            if let fleet = quota.fleet { large(fleet, quota, names) }
            if !filter.searching { quotaPage(hosts, quota) }
          }
        }
      }
      .padding(.horizontal, 16)
      .frame(maxWidth: 900)
      .frame(maxWidth: .infinity)
    }
  }

  private func tabs(_ quota: QuotaBoard, title: String, balance: Bool) -> some View {
    let selection: Binding<UsagePart> = Binding(get: { part }, set: show)
    let count: Int = balance ? quota.balances.page.needs : quota.cards.filter { $0.risk != .other }.count
    return UsageTabs(part: selection, title: title, count: count)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        tabsHeight = $0
      }
  }

  private func quotaPage(_ hosts: [HostModel], _ quota: QuotaBoard) -> some View {
    let selection: Binding<QuotaSort> = Binding(get: { sort }, set: { storedSort = $0 })
    return QuotaView(
      board: quota, spending: model.spending, selected: $selected,
      statistics: {
        model.showRecentCost()
        show(.stats)
      }, hosts: hosts, oneHost: hosts.count == 1,
      sort: selection, opened: $opened,
      visible: model.markVisible, retry: { card in Task { await model.retry(card.card) } },
      reorder: { savedOrder = $0.joined(separator: "\t") })
  }

  private func pageLayout(_ content: some View, quota: QuotaBoard, second: String) -> some View {
    return
      content
      .contentMargins(.bottom, 32, for: .scrollContent)
      .scrollPosition($position)
      .modifier(BalanceDestination(selected: $selected))
      .onChange(of: second, initial: true) { _, name in lastTab = name }
      .environment(\.quotaCurrencySymbols, currencySymbols(quota))
      .background(UsageStyle.ground.ignoresSafeArea())
  }

  private func titleBar(
    _ content: some View, _ hosts: [HostModel], _ quota: QuotaBoard, _ names: UsageNames,
    title: String, balance: Bool
  ) -> some View {
    return
      content
      .onScrollGeometryChange(for: Bool.self) {
        $0.contentOffset.y + $0.contentInsets.top > tabsHeight
      } action: { _, value in
        scrolled = value
      }
      .modifier(
        UsageBar(
          model: model, hosts: hosts, hostId: $hostId, hidden: $hidden, now: now,
          part: part, balance: balance, filter: $filter, count: quota.cards.count,
          title: title,
          tools: tools(hosts, quota, names), top: { position.scrollTo(edge: .top) })
      )
  }

  private func accountDrawers(_ content: some View, _ quota: QuotaBoard, _ names: UsageNames) -> some View {
    let detail = quota.cards.first { $0.id == opened }
    let showingDetail: Binding<Bool> = Binding(get: { detail != nil }, set: { if !$0 { opened = nil } })
    return
      content
      .drawer(isPresented: showingDetail) {
        if let detail {
          QuotaAccountDrawer(
            card: detail, now: quota.now, displayMode: $mode, retry: { Task { await model.retry(detail.card) } },
            statistics: {
              opened = nil; open(detail)
            },
            settings: { host, agent in
              opened = nil; app.open(.manage(host, .agent(agent)))
            }
          ).id(detail.id)
        }
      }
      .onChange(of: detail?.id) { previous, id in
        if let previous, id == nil, opened == previous { opened = nil }
      }
      .onChange(of: quota.fleet == nil) { if quota.fleet == nil { filter = FleetFilter() } }
      .drawer(isPresented: $pickingAccount) {
        UsageAccountPicker(
          cards: quota.cards, model: model, names: names, pickingWindow: pickingWindow,
          windows: { Self.windows($0, now: quota.now) })
      }
  }

  private func pagePreferences(_ content: some View, numbers: UsageAccountNumbers) -> some View {
    return
      content
      .onChange(of: part, initial: true) { _, value in
        #if DEBUG
          if UsageGallery.isOn { return }
        #endif
        UserDefaults.standard.set(value == .quota, forKey: "usageShowsQuota")
      }
      .onChange(of: numbers, initial: true) { _, next in
        if let data = try? JSONEncoder().encode(next) { recorded = data }
      }
      .onChange(of: hidden) { toast = nil }
      .overlay(alignment: .bottom) { toastView }
      .ignoresSafeArea(.keyboard, edges: .bottom)
  }

  private func readingTasks(_ content: some View, _ hosts: [HostModel], _ quota: QuotaBoard) -> some View {
    let connected = hosts.filter { $0.state.isConnected && $0.known.contains(.agents) }.map(\.id)
    let expiredRead = ExpiredRead(foreground: app.foreground, cards: expired(quota))
    return
      content
      .task(id: visits) {
        guard !Task.isCancelled else { return }
        model.catalog = UsageNames(hosts: app.hosts).order
        if phase == .active { await model.open(hosts) } else { model.pause() }
      }
      .task(id: connected) {
        await model.openLimits(hosts)
      }
      .task { await tick() }
      .task(id: expiredRead) {
        guard app.foreground else { return }
        let (cards, board) = (expired(quota), quota.cards)
        // Its own task: the answer changes the id, which would cancel the read that brought it.
        Task { await model.readExpired(cards, of: board) }
      }
      .onDisappear { model.leftPage() }
  }

  #if DEBUG
    private func gallery(_ content: some View) -> some View {
      content
        .frame(maxWidth: UsageGallery.width ?? .infinity)
        .task { await stage() }
    }
  #endif

  private func pageEvents(_ content: some View, _ quota: QuotaBoard, _ names: UsageNames) -> some View {
    return
      content
      .onChange(of: app.foreground) { _, front in
        if front { now = .now }
      }
      .onChange(of: quota.cards.map(\.id), initial: true) { find(quota) }
      .onChange(of: hostId) { old, _ in
        opened = nil
        if old != nil { wanted = nil }
        filter = FleetFilter()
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
  }

  @ViewBuilder private func large(_ fleet: QuotaFleet, _ quota: QuotaBoard, _ names: UsageNames) -> some View {
    if !filter.searching {
      Button {
        filter = FleetFilter(searching: true)
        position.scrollTo(edge: .top)
      } label: {
        HStack {
          Image(icon: .search)
          Text("Search \(quota.cards.count) accounts", tableName: "Yuyu")
          Spacer()
        }.padding(.horizontal, 12).frame(minHeight: 38).background(
          UsageStyle.track(large: true), in: RoundedRectangle(cornerRadius: 13))
      }.buttonStyle(.plain).foregroundStyle(Palette.ink3).padding(.bottom, 10)
      FleetSummary(fleet: fleet, names: names, filter: filter, now: quota.now, show: { opened = $0 })
    }
    Section {
      let selection: Binding<QuotaSort> = Binding(get: { sort }, set: { storedSort = $0 })
      FleetList(
        fleet: fleet, names: names, now: quota.now, filter: $filter, sort: selection,
        sorted: quota.cards, show: { opened = $0 }, retry: { card in Task { await model.retry(card.card) } },
        reorder: { savedOrder = $0.joined(separator: "\t") }, visible: model.markVisible)
    } header: {
      if !filter.searching { FleetTabs(fleet: fleet, filter: $filter) }
    }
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

  private func tools(_ hosts: [HostModel], _ quota: QuotaBoard, _ names: UsageNames) -> UsageTools {
    UsageTools(
      model: model, hosts: hosts, names: names, cards: quota.cards, windows: windows(quota),
      hidden: $hidden,
      accounts: { chooseWindow in
        pickingWindow = chooseWindow
        pickingAccount = true
      }
    ) { export($0, names) }
  }

  private func stats(_ hosts: [HostModel], _ quota: QuotaBoard, _ names: UsageNames) -> some View {
    Section {
      tools(hosts, quota, names).chips
      StatsView(model: model, hosts: hosts, names: names)
    } header: {
      UsageRangeBar(model: model) { datesShown = true }
        .padding(.horizontal, 16)
        .background(UsageStyle.ground)
        .padding(.horizontal, -16)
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
    return Self.windows(card, now: quota.now)
  }

  private static func windows(_ card: QuotaCard, now: Double) -> [UsageWindow] {
    card.groups.flatMap { group in
      group.windows.compactMap { window in
        guard let span = window.limit.span(now: now) else { return nil }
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
      page: page, board: board, window: model.window, focus: model.focus, metric: model.metric,
      cacheSelected: model.cacheSelected, place: place,
      names: names)
    do { UsageExport.share(try file.write(format)) } catch { say(names.failure(error.localizedDescription)) }
  }

  // MARK: Moves

  private func show(_ next: UsagePart) {
    guard next != part else { return }
    opened = nil
    filter = FleetFilter()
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
    opened = card.id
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
      guard UsageGallery.isOn else { return }
      let stage = UsageGallery.stage ?? (UsageGallery.scene == "two-currencies" ? "stats-cost" : "quota")
      part = stage.hasPrefix("stats") || stage == "two-currencies" ? .stats : .quota
      try? await Task.sleep(for: .seconds(2))
      switch stage {
      case "stats-dates": datesShown = true
      case "stats-cache": model.measure = .cache
      case "stats-cost", "two-currencies": model.measure = .cost
      case "stats-accounts": pickingAccount = true
      case "find": filter = FleetFilter(searching: true)
      case "used": filter.kind = "used"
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

/// The page's bar: its name over the computer shown, which opens the computers' menu where there
/// are several, and when the figures were read; the button reads them again.
private struct UsageBar: ViewModifier {
  let model: UsagePageModel
  let hosts: [HostModel]
  @Binding var hostId: String?
  @Binding var hidden: Bool
  let now: Date
  let part: UsagePart
  let balance: Bool
  @Binding var filter: FleetFilter
  let count: Int
  @FocusState private var focused: Bool
  let title: String
  let tools: UsageTools
  let top: () -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var still

  func body(content: Content) -> some View {
    content
      .navigationBarTitleDisplayMode(.inline)
      .navigationTitle(Text("Usage"))
      .toolbar(filter.searching ? .hidden : .automatic, for: .navigationBar)
      .toolbar {
        ToolbarItem(placement: .principal) { if !filter.searching { principal } }
        ToolbarItem(placement: .topBarTrailing) { if !filter.searching { actions } }
          .yuyuSharedBackgroundHidden()
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        if filter.searching { search }
      }
  }

  private var search: some View {
    HStack(spacing: 12) {
      HStack(spacing: 8) {
        Image(icon: .search).font(Typography.icon(18)).foregroundStyle(Palette.ink3)
        TextField(String(localized: "Search \(count) accounts", table: "Yuyu"), text: $filter.query)
          .textInputAutocapitalization(.never).autocorrectionDisabled().focused($focused)
          .onAppear { focused = true }
        if !filter.query.isEmpty {
          Button {
            filter.query = ""
            focused = true
          } label: {
            Image(icon: .xCircle).font(Typography.icon(19)).foregroundStyle(Palette.ink3)
              .frame(minHeight: 42)
          }.accessibilityLabel("Clear")
        }
      }
      .padding(.horizontal, 14).frame(minHeight: 42)
      .background(UsageStyle.track(large: true), in: RoundedRectangle(cornerRadius: 21))
      Button("Cancel") {
        focused = false
        filter = FleetFilter()
        top()
      }.foregroundStyle(UsageStyle.blue).layoutPriority(1)
    }
    .font(Typography.scaled(16, relativeTo: .body)).buttonStyle(.plain)
    .padding(.horizontal, 16).padding(.vertical, 6).background(UsageStyle.ground)
  }

  private var principal: some View {
    VStack(spacing: 1) {
      Button(action: top) { Text(verbatim: title) }.buttonStyle(.plain).font(
        Typography.scaled(15, .semibold, relativeTo: .headline, largest: 1.15)
      )
      .lineLimit(1).accessibilityAddTraits(.isHeader)
      subtitle
    }
  }

  private var actions: some View {
    GlassGroup {
      if part == .stats {
        tools
      } else if !balance {
        Button {
          withAnimation(still ? nil : .easeInOut(duration: 0.2)) { hidden.toggle() }
        } label: {
          GlassGroupIcon(hidden ? .eyeOff : .eye, size: 20)
        }
        .accessibilityLabel(Text(hidden ? "Show account names" : "Hide account names", tableName: "Yuyu"))
        .accessibilityIdentifier("usage-privacy")
      }
      Button {
        Task { await model.refresh() }
      } label: {
        GlassGroupIcon(.refresh, size: 20).modifier(UsageSpin(on: model.busy && !still))
      }
      .disabled(model.busy || !hosts.contains { $0.state.isConnected })
      .accessibilityLabel(Text("Read again"))
    }
  }

  @ViewBuilder private var subtitle: some View {
    if app.hosts.count > 1 {
      PopButton {
        [.row(String(localized: "All computers"), icon: .layers, on: hostId == nil) { hostId = nil }, .line]
          + app.hosts.map { host in
            .row(
              host.displayName, art: HostIcon(host.info, size: 18),
              value: host.state.isConnected ? nil : String(localized: "Offline"), on: hostId == host.id
            ) { hostId = host.id }
          }
      } label: {
        line(chevron: true).contentShape(Rectangle().inset(by: -14))
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("usage-host")
    } else {
      line(chevron: false)
    }
  }

  private var customRange: String? {
    guard part == .stats, model.window == nil, case .custom(let from, let to) = model.range else { return nil }
    let calendar = UsageCalendar()
    return UsageFormat.range(DayRange(from: from, to: calendar.add(days: 1, to: to)), calendar: calendar)
  }

  private func line(chevron: Bool) -> some View {
    let range = customRange
    return HStack(spacing: 3) {
      if chevron {
        Text(verbatim: hosts.count == 1 && hostId != nil
          ? hosts.first?.displayName ?? "" : String(localized: "All computers"))
          .lineLimit(1).minimumScaleFactor(0.8).truncationMode(.middle)
        Image(icon: .chevronDown).font(.system(size: 11, weight: .semibold)).foregroundStyle(Palette.faint)
      }
      if let range {
        Text(verbatim: (chevron ? "· " : "") + range).lineLimit(1).minimumScaleFactor(0.7)
      }
      let prefix = chevron || range != nil ? "· " : ""
      if let at = model.readAt, model.showingSaved || (!model.busy && !model.loading) {
        let offline = !hosts.isEmpty && !hosts.contains(where: \.mayAnswer)
        let stamp = offline ? UsageFormat.lastRead(at, now: now, offline: true)
          : UsageFormat.agoShort(at.timeIntervalSince1970 * 1000, now: now)
        Text(verbatim: prefix + stamp).lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
      } else if model.busy || model.loading {
        Text(verbatim: prefix + String(localized: "Reading…")).fixedSize()
      }
    }
    .font(Typography.scaled(12.5, relativeTo: .caption, largest: 1.15)).foregroundStyle(Palette.ink3)
  }
}

/// Turns the read button while the page reads.
private struct UsageSpin: ViewModifier {
  let on: Bool

  func body(content: Content) -> some View {
    if on {
      content.phaseAnimator([0.0, 360.0]) {
        $0.rotationEffect(.degrees($1))
      } animation: { angle in
        angle == 0 ? nil : .linear(duration: 0.9)
      }
    } else {
      content
    }
  }
}
