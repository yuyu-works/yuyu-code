import SwiftUI
import YuyuKit

/// The account overview, its ordered sections and the other sources on the same computers.
struct QuotaView: View {
  let board: QuotaBoard
  let hosts: [HostModel]
  /// No other computers are included in the selected scope.
  let oneHost: Bool
  @Binding var sort: QuotaSort
  @Binding var opened: String?
  let open: (QuotaCard) -> Void
  let retry: (QuotaCard) -> Void
  let reorder: ([String]) -> Void
  @Environment(AppModel.self) private var app
  @AppStorage(PlanLimitDisplayMode.storageKey) private var displayMode = PlanLimitDisplayMode.used

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if board.empty {
        nothing
      } else {
        if board.cards.isEmpty {
          tools(nil)
          (oneHost ? Text("No plan account is signed in on this computer.") : Text("No plan account is signed in."))
            .font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
            .padding(.bottom, 4)
        } else {
          accountList
        }
        if !board.sources.isEmpty || !board.money.isEmpty { others }
        note
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // MARK: Tools

  @Environment(\.usageScrollProxy) private var scroll
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var expanded = false
  @State private var highlight: String?
  @State private var frames = QuotaFrames()

  @ViewBuilder private func heading(_ section: QuotaBoardPlan.Section?) -> some View {
    if let section, section.id == .used || section.id == .usable {
      HStack(spacing: 5) {
        if section.id == .used { Text("Used up") } else { Text("Available", tableName: "Yuyu") }
        Text(verbatim: "\(section.ids.count)").fontWeight(.medium).foregroundStyle(Palette.faint)
      }
      .font(Typography.scaled(16, .semibold, relativeTo: .callout)).foregroundStyle(Palette.ink)
      .padding(.leading, 4)
      .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
  }

  private func tools(_ section: QuotaBoardPlan.Section?) -> some View {
    ViewThatFits(in: .horizontal) {
      if !typeSize.isAccessibilitySize {
        HStack(spacing: 10) {
          heading(section)
          Spacer(minLength: 0)
          order
          shares.frame(width: 114)
        }
      }
      VStack(alignment: .leading, spacing: 6) {
        heading(section)
        order
        shares
      }
    }
  }

  private var shares: some View {
    Segmented(selection: $displayMode, options: PlanLimitDisplayMode.allCases, height: 30) { Text($0.shortLabel.shown) }
      .accessibilityLabel(Text("Plan limit display"))
  }

  private var order: some View {
    PopButton {
      QuotaSort.allCases.filter { YuyuBrand.SUBSCRIPTION_DATES || $0 != .expiry }.map { each in
        .row(Self.name(each), icon: Self.icon(each), on: each == sort) { sort = each }
      }
    } label: {
      HStack(spacing: 4) {
        Image(icon: .sort).font(Typography.icon(16)).foregroundStyle(Palette.iconInk)
        Text(verbatim: Self.name(sort)).font(Typography.scaled(14, relativeTo: .subheadline)).lineLimit(1)
        Image(icon: .chevronDown).font(Typography.icon(13)).foregroundStyle(Palette.faint)
      }.frame(minHeight: 30).contentShape(Rectangle().inset(by: -5))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text("Order"))
    .accessibilityValue(Text(verbatim: Self.name(sort)))
    .accessibilityIdentifier("quota-sort")
  }

  static func name(_ sort: QuotaSort) -> String {
    switch sort {
    case .risk: String(localized: "Most at risk")
    case .reset: String(localized: "Soonest reset")
    case .name: String(localized: "Account name")
    case .custom: String(localized: "Custom order")
    case .expiry: String(localized: "Earliest expiry", table: "Yuyu")
    }
  }

  private static func icon(_ sort: QuotaSort) -> ImageResource {
    switch sort {
    case .risk: .alert
    case .reset: .clock
    case .name: .text
    case .custom: .drag
    case .expiry: .calendar
    }
  }

  // MARK: Accounts

  private var accountList: some View {
    let detail = board.cards.first { $0.id == opened }
    let cards = Dictionary(board.cards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let left = displayMode.showsRemaining
    let plan = QuotaBoardPlan(
      accounts: board.cards.map { .init(id: $0.id, risk: $0.risk, groups: $0.groups) }, sort: sort, left: left)
    return VStack(alignment: .leading, spacing: 10) {
      QuotaOverview(plan: plan, cards: cards, now: board.now, left: left) { id in
        if plan.sections.contains(where: { $0.id == .used && $0.ids.dropFirst(3).contains(id) }) {
          expanded = true
        }
        highlight = id
      }
      ForEach(plan.sections) { section in
        let titled = section.id != plan.sections.first?.id || section.id == .usable
        if section.id == plan.sections.last?.id {
          tools(titled ? section : nil).padding(.top, 12)
        } else if titled {
          heading(section).frame(minHeight: 30).padding(.top, 12)
        }
        let items = section.ids.compactMap { cards[$0] }
        if section.id == .need || section.id == .used {
          rows(items, plan: plan, fold: section.id == .used && items.count > 4)
        } else {
          grid(items, plan: plan)
        }
      }
    }
    .coordinateSpace(.named(QuotaReorder.space))
    .environment(\.quotaFrames, frames)
    .task(id: highlight) {
      guard let highlight else { return }
      await Task.yield()
      guard !Task.isCancelled else { return }
      withAnimation(still ? nil : .snappy) { scroll?.scrollTo(highlight, anchor: .center) }
      try? await Task.sleep(for: .seconds(1.2))
      if !Task.isCancelled { self.highlight = nil }
    }
    .onChange(of: detail?.id) { previous, id in
      if let previous, id == nil, opened == previous { opened = nil }
    }
    .drawer(isPresented: Binding(get: { detail != nil }, set: { if !$0 { opened = nil } })) {
      if let detail {
        QuotaAccountDrawer(
          card: detail, now: board.now, displayMode: displayMode, retry: { retry(detail) },
          statistics: {
            opened = nil
            open(detail)
          },
          settings: { host, agent in
            opened = nil
            app.open(.manage(host, .agent(agent)))
          }
        )
        .id(detail.id)
      }
    }
  }

  private func rows(_ cards: [QuotaCard], plan: QuotaBoardPlan, fold: Bool) -> some View {
    let shown = cards.prefix(fold && !expanded ? 3 : cards.count)
    return VStack(spacing: 0) {
      ForEach(shown) { card in
        if card.id != cards.first?.id { Divider() }
        if let item = plan.cards[card.id] {
          panel(card, item: item, row: true)
        }
      }
      if fold {
        Divider()
        Button {
          withAnimation(still ? nil : .snappy) { expanded.toggle() }
        } label: {
          HStack(spacing: 5) {
            if expanded { Text("Show less") } else { Text("\(cards.count - 3) more accounts", tableName: "Yuyu") }
            Image(icon: .chevronDown).rotationEffect(.degrees(expanded ? 180 : 0))
          }
          .font(Typography.scaled(14, .medium, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, minHeight: 42).contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
    }.padding(.horizontal, 16).padding(.vertical, 2).modifier(UsageSurface())
  }

  private func grid(_ cards: [QuotaCard], plan: QuotaBoardPlan) -> some View {
    let ids = cards.map(\.id)
    return QuotaGrid(single: board.cards.count <= 4 || typeSize.isAccessibilitySize) {
      ForEach(cards) { card in
        if let item = plan.cards[card.id] {
          let wide = if case .wide = item { true } else { false }
          panel(card, item: item, row: false)
            .modifier(QuotaReorder(id: card.id, ids: ids, on: sort == .custom, move: reorder))
            .layoutValue(key: QuotaSpan.self, value: wide)
        }
      }
    }
  }

  private func panel(_ card: QuotaCard, item: QuotaBoardPlan.Card, row: Bool) -> some View {
    QuotaPanel(
      card: card, plan: item, now: board.now, left: displayMode.showsRemaining, few: board.cards.count <= 4,
      row: row, show: { opened = card.id }, retry: { retry(card) }
    )
    .overlay {
      RoundedRectangle(cornerRadius: row ? 10 : 22).strokeBorder(Palette.primaryInk, lineWidth: 2)
        .opacity(highlight == card.id ? 1 : 0).allowsHitTesting(false)
    }
    .id(card.id)
  }

  // MARK: Other sources

  private var others: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Model providers").font(Typography.scaled(16, .semibold, relativeTo: .callout)).tracking(-0.32)
        .foregroundStyle(Palette.ink)
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, 2).padding(.top, 22).padding(.bottom, 10)
      QuotaColumns {
        ForEach(board.sources) { source in
          QuotaSourceView(source: source, now: board.now, displayMode: displayMode, opened: $opened)
        }
        ForEach(board.money) { card in
          QuotaMoneyView(card: card, now: board.now) { app.open(.manage(card.card.hostId, .agent(card.card.agentId))) }
        }
      }
    }
  }

  // MARK: Notes

  private var note: some View {
    let lead = sort == .custom ? String(localized: "Hold a card and drag it to set the order.") + " " : ""
    let rest =
      board.silent.isEmpty
      ? String(
        localized:
          "API-key and custom-provider agents have no plan and show only under Usage statistics.")
      : board.silent.count == 1
        ? String(
          localized:
            "\(board.silent[0]) doesn’t report plan quota; API-key and custom-provider agents have no plan and show only under Usage statistics."
        )
        : String(
          localized:
            "\(board.silent.formatted(.list(type: .and))) don’t report plan quota; API-key and custom-provider agents have no plan and show only under Usage statistics."
        )
    let estimate =
      YuyuBrand.SUBSCRIPTION_DATES
      ? " "
        + String(
          localized: "A date with ~ is estimated from the start date. Tap an account to change it.", table: "Yuyu")
      : ""
    return UsageEndNote(text: Text(verbatim: lead + rest + estimate))
  }

  @ViewBuilder private var nothing: some View {
    let live = hosts.filter { $0.state.isConnected }
    if board.summary == .reading {
      QuotaWaiting()
    } else if board.summary == .unread, let unread = live.first(where: { $0.gaps[.agents] != nil }) {
      ListGapNotice(unread, of: [.agents], named: hosts.count > 1)
    } else if !hosts.contains(where: { $0.known.contains(.agents) }) {
      UsageNothing(
        icon: .speed, title: Text("No computer is online"),
        note: Text("Plan quota shows here once one of them is back."))
    } else {
      UsageNothing(
        icon: .speed, title: Text("No subscription agents signed in yet"),
        note: Text(
          "Once signed in with a Claude, ChatGPT, or Google subscription, each account’s 5-hour and 7-day windows and reset times appear here. API-key agents are pay-as-you-go with no plan quota and show under Usage statistics."
        )
      ) {
        if let host = live.first {
          UsageAction(title: Text("Open agents")) { app.open(.manage(host.id, .agents)) }
        }
      }
    }
  }
}

/// Cards in one column, or two of about the same height where there is room.
struct QuotaColumns: Layout {
  var spacing: CGFloat = 10
  static let wide: CGFloat = 560

  struct Cache {
    var width: CGFloat = -1
    var heights: [CGFloat] = []
    var split = 0
  }

  func makeCache(subviews: Subviews) -> Cache { Cache() }

  func updateCache(_ cache: inout Cache, subviews: Subviews) { cache = Cache() }

  private func measure(_ width: CGFloat, _ subviews: Subviews, _ cache: inout Cache) {
    guard cache.width != width || cache.heights.count != subviews.count else { return }
    let two = width >= Self.wide && subviews.count > 1
    let column = two ? (width - spacing) / 2 : width
    cache.width = width
    cache.heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: column, height: nil)).height }
    guard two else {
      cache.split = subviews.count
      return
    }
    // The first cards stay on the left: the split that makes the taller column the shortest.
    cache.split =
      (1..<max(2, subviews.count)).min { a, b in
        max(tall(cache.heights[..<a]), tall(cache.heights[a...]))
          < max(tall(cache.heights[..<b]), tall(cache.heights[b...]))
      } ?? subviews.count
  }

  private func tall(_ heights: ArraySlice<CGFloat>) -> CGFloat {
    heights.reduce(0, +) + spacing * CGFloat(max(0, heights.count - 1))
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
    let width = proposal.width ?? 360
    measure(width, subviews, &cache)
    let height = max(tall(cache.heights[..<cache.split]), tall(cache.heights[cache.split...]))
    return CGSize(width: width, height: height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
    measure(bounds.width, subviews, &cache)
    let two = cache.split < subviews.count
    let column = two ? (bounds.width - spacing) / 2 : bounds.width
    var y = [bounds.minY, bounds.minY]
    for (index, subview) in subviews.enumerated() {
      let side = index < cache.split ? 0 : 1
      let height = cache.heights[index]
      subview.place(
        at: CGPoint(x: bounds.minX + CGFloat(side) * (column + spacing), y: y[side]),
        proposal: ProposedViewSize(width: column, height: height))
      y[side] += height + spacing
    }
  }
}

/// In the custom order a card is held, lifts and moves the others aside.
private struct QuotaReorder: ViewModifier {
  let id: String
  let ids: [String]
  let on: Bool
  let move: ([String]) -> Void
  static let space = "quota-cards"

  @State private var frame = CGRect.zero
  @State private var held = false
  /// How far the lifted card is drawn from its own place.
  @State private var offset = CGSize.zero
  @State private var start: CGRect?
  @State private var origin = CGPoint.zero
  @State private var way = CGSize.zero
  @Environment(\.quotaFrames) private var frames

  func body(content: Content) -> some View {
    content
      .onGeometryChange(for: CGRect.self) {
        $0.frame(in: .named(Self.space))
      } action: { next in
        frame = next
        frames.all[id] = next
        keep()
      }
      .shadow(color: .black.opacity(held ? 0.16 : 0), radius: 17, y: 12)
      .scaleEffect(held ? 1.015 : 1)
      .offset(held ? offset : .zero)
      .zIndex(held ? 1 : 0)
      .gesture(QuotaHold(on: on, follow: follow))
      .sensoryFeedback(.impact(weight: .light), trigger: held) { _, now in now }
      .accessibilityActions {
        if on, let index = ids.firstIndex(of: id) {
          if index > 0 { Button("Move up") { step(from: index, to: index - 1) } }
          if index < ids.count - 1 { Button("Move down") { step(from: index, to: index + 1) } }
        }
      }
  }

  /// Moves the card with the finger and swaps it with the one it passes.
  private func follow(_ hold: QuotaHold.Phase) {
    switch hold {
    case .lifted(let point):
      origin = CGPoint(x: frame.minX + point.x, y: frame.minY + point.y)
      start = frame
      withAnimation(.snappy(duration: 0.2)) { held = true }
    case .moved(let way):
      guard start != nil else { return }
      self.way = way
      keep()
      let at = CGPoint(x: origin.x + way.width, y: origin.y + way.height)
      guard let index = ids.firstIndex(of: id) else { return }
      for (other, key) in ids.enumerated() where key != id {
        guard let theirs = frames.all[key], theirs.contains(at) else { continue }
        let horizontal = abs(frame.minY - theirs.minY) < 1
        let passed =
          horizontal
          ? (other > index ? at.x > theirs.midX : at.x < theirs.midX)
          : (other > index ? at.y > theirs.midY : at.y < theirs.midY)
        if passed {
          step(from: index, to: other)
          break
        }
      }
    case .dropped:
      withAnimation(.snappy(duration: 0.25)) {
        held = false
        offset = .zero
      }
      start = nil
      way = .zero
    }
  }

  /// Keeps the held card under the finger, also after it took another card's place.
  private func keep() {
    guard let start else { return }
    offset = CGSize(
      width: start.midX + way.width - frame.midX, height: start.midY + way.height - frame.midY)
  }

  private func step(from index: Int, to other: Int) {
    var next = ids
    next.remove(at: index)
    next.insert(id, at: other)
    withAnimation(.snappy(duration: 0.25)) { move(next) }
  }
}

/// A card held for a moment and then dragged. A finger that moves at once scrolls the page.
private struct QuotaHold: UIGestureRecognizerRepresentable {
  enum Phase {
    case lifted(CGPoint)
    case moved(CGSize)
    case dropped
  }

  let on: Bool
  let follow: (Phase) -> Void

  final class Coordinator {
    var start = CGPoint.zero
  }

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

  func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
    let press = UILongPressGestureRecognizer()
    press.minimumPressDuration = 0.3
    press.isEnabled = on
    return press
  }

  func updateUIGestureRecognizer(_ press: UILongPressGestureRecognizer, context: Context) {
    if press.isEnabled != on { press.isEnabled = on }
  }

  func handleUIGestureRecognizerAction(_ press: UILongPressGestureRecognizer, context: Context) {
    // The window stays put while the card and the page move.
    let at = press.location(in: nil)
    switch press.state {
    case .began:
      context.coordinator.start = at
      follow(.lifted(context.converter.localLocation))
    case .changed:
      let start = context.coordinator.start
      follow(.moved(CGSize(width: at.x - start.x, height: at.y - start.y)))
    case .ended, .cancelled, .failed: follow(.dropped)
    default: break
    }
  }
}

/// Where the cards are, for the one that is dragged.
final class QuotaFrames {
  var all: [String: CGRect] = [:]
  nonisolated init() {}
}

extension EnvironmentValues {
  @Entry var quotaCurrencySymbols = UsageCurrencySymbols()
  @Entry var quotaFrames = QuotaFrames()
}

// MARK: A card

/// The ground of a card: the page's white with a hairline, a shade up in the dark.
struct QuotaGround: ViewModifier {
  var bottom: CGFloat = 6
  @Environment(\.colorScheme) private var scheme

  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
    content
      .padding(.horizontal, 14).padding(.bottom, bottom)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(scheme == .dark ? Palette.usageWell : Palette.app, in: shape)
      .overlay(shape.strokeBorder(Palette.line, lineWidth: 1))
  }
}

/// A card's title row: the mark, the name, the plan and where it is or what it opens.
private struct QuotaHead<Mark: View>: View {
  let name: String
  var tier: String?
  let trail: String
  var icon: ImageResource? = .chevronRight
  @ViewBuilder var mark: Mark
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    ViewThatFits(in: .horizontal) {
      if !typeSize.isAccessibilitySize {
        row(placed: true)
        row(placed: true).usageRoom(300)
      }
      VStack(alignment: .leading, spacing: 2) {
        row(placed: false)
        if typeSize.isAccessibilitySize, let tier { KindTag(Text(verbatim: tier)) }
        if !trail.isEmpty { place }
      }
      .padding(.vertical, 9)
    }
    .frame(minHeight: 50)
    .contentShape(Rectangle())
  }

  private var place: some View {
    Text(verbatim: trail).font(Typography.scaled(13.5, relativeTo: .footnote)).tracking(-0.14)
      .foregroundStyle(Palette.ink3).lineLimit(1)
  }

  private func row(placed: Bool) -> some View {
    HStack(spacing: 9) {
      mark
      Text(verbatim: name).contentTransition(.opacity).font(Typography.scaled(16, .semibold, relativeTo: .callout))
        .tracking(-0.32)
        .foregroundStyle(Palette.ink).lineLimit(placed ? 1 : nil).multilineTextAlignment(.leading).layoutPriority(1)
      if let tier, !typeSize.isAccessibilitySize {
        KindTag(Text(verbatim: tier)).layoutPriority(placed ? 0 : 2)
      }
      Spacer(minLength: 0)
      if placed { place }
      if let icon {
        Image(icon: icon).font(Typography.icon(icon == .drag ? 18 : 15, .medium)).foregroundStyle(Palette.faint)
          .padding(.leading, -4)
      }
    }
  }
}

extension PlanCard {
  @MainActor func lastRead(in app: AppModel, now: Double) -> String? {
    guard let readAt else { return nil }
    let offline = app.host(readOn ?? hostId)?.mayAnswer == false
    return UsageFormat.lastRead(UsageFormat.date(readAt), now: UsageFormat.date(now), offline: offline)
  }
}

struct QuotaCardView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.quotaCurrencySymbols) private var currencySymbols
  let card: QuotaCard
  let now: Double
  let displayMode: PlanLimitDisplayMode
  let place: String
  let custom: Bool
  @Binding var opened: String?
  let open: () -> Void
  let retry: () -> Void
  let spend: () -> Void
  var detailed = false

  private var failed: Bool { card.card.state == .failed }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !detailed {
        Button(action: open) {
          QuotaHead(name: card.heading, tier: card.card.tier, trail: place, icon: custom ? .drag : .chevronRight) {
            AgentMark(card.card.agentId, size: 22)
          }
        }
        .buttonStyle(.plain)
        .accessibilityHint(Text("Shows this account’s statistics"))
      }
      if detailed && card.blocked {
        if let last = card.card.lastRead(in: app, now: now) {
          let readings = card.windows.map { window in
            let percent = displayMode.shownPercent(usedPercent: window.percent)
            return "\(QuotaWindowRow.name(window.limit)) \(displayMode.spokenPercent(percent))"
          }
          Text(verbatim: ([last] + readings).joined(separator: " · "))
            .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
            .lineSpacing(2).fixedSize(horizontal: false, vertical: true)
        }
      } else {
        readings
      }
      if let resets = card.card.resets { resetsRow(resets) }
      ForEach(Array(card.shownBalances(now: now).enumerated()), id: \.offset) { _, credits in creditsRow(credits) }
    }
    .padding(.top, detailed ? 14 : 0)
    .modifier(QuotaGround())
  }

  @ViewBuilder private var readings: some View {
    switch card.card.state {
    case .reading where card.windows.isEmpty: QuotaPulses()
    case .notYet:
      Text("No plan usage reported yet. It will appear after this agent sends its next request.")
        .font(Typography.scaled(14, relativeTo: .subheadline)).lineSpacing(3.3).foregroundStyle(Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, 12)
    default: windows
    }
    if let failure = card.card.failure, failed {
      QuotaFailureRow(failure: failure, card: card, now: now, retry: retry, inDrawer: detailed)
    }
  }

  private var headed: Bool { card.groups.count > 1 || card.groups.first?.kind != .plan }

  private var windows: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(card.groups.enumerated()), id: \.offset) { index, group in
        if headed {
          Text(verbatim: Self.name(group.kind)).font(Typography.scaled(13, .medium, relativeTo: .footnote))
            .tracking(-0.13).foregroundStyle(Palette.ink3)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, index == 0 ? -2 : 6)
        }
        ForEach(group.windows) { window in
          QuotaWindowRow(
            window: window, scope: headed ? Self.name(group.kind) : nil, now: now, displayMode: displayMode,
            open: detailed ? .constant(true) : binding(window), detailed: detailed
          )
          .opacity(failed ? 0.42 : 1)
        }
      }
    }
    .padding(.top, headed ? 0 : -5)
  }

  private func binding(_ window: QuotaWindow) -> Binding<Bool> {
    let key = "\(card.id)/\(window.id)"
    return Binding(get: { opened == key }, set: { opened = $0 ? key : nil })
  }

  static func name(_ kind: QuotaGroup.Kind) -> String {
    switch kind {
    case .plan: String(localized: "All models")
    case .models(let name): name
    case .extraUsage: String(localized: "Extra usage")
    }
  }

  // MARK: Under the windows

  @ViewBuilder private func resetsRow(_ resets: AccountResets) -> some View {
    if resets.count > 0 {
      let until = resets.each?.compactMap(\.until).min()
      QuotaLine(
        title: Text("\(resets.count) resets"),
        note: until.map { at in
          resets.count > 1
            ? Text("Earliest expires \(UsageFormat.monthDayTime(at))") : Text("Expires \(UsageFormat.monthDayTime(at))")
        } ?? resets.error.map { Text(verbatim: Self.resetsError($0)) }
      ) {
        if resets.spendable { QuotaButton("Use one…", action: spend) }
      }
    } else if let error = resets.error {
      QuotaLine(title: Text(verbatim: Self.resetsError(error)), note: nil) { EmptyView() }
    }
  }

  static func resetsError(_ code: String) -> String {
    switch code {
    case "sign-in-expired": String(localized: "Sign in again to read its resets")
    case "details": String(localized: "Couldn’t read when they expire")
    default: String(localized: "Couldn’t read its resets")
    }
  }

  private func creditsRow(_ credits: ProviderBalance) -> some View {
    let label = credits.localizedLabel()
    let showLabel = !label.isEmpty && (card.card.balances.count > 1 || credits.label != "Balance")
    let noteParts = [showLabel ? label : nil, credits.expiryNote(now: now)].compactMap { $0 }
    return QuotaLine(
      title: Text(verbatim: UsageFormat.balance(credits.amount, credits.currency, symbols: currencySymbols)),
      note: noteParts.isEmpty
        ? Text("Used-up windows draw from credits first")
        : Text(verbatim: noteParts.joined(separator: " · "))
    ) { EmptyView() }
  }
}

struct QuotaFailureRow: View {
  let failure: PlanCard.Failure
  let card: QuotaCard
  let now: Double
  let retry: () -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.putAway) private var putAway
  var inDrawer = false
  var compact = false

  private func manage(_ host: String, _ agent: String) {
    if inDrawer { putAway() }
    app.open(.manage(host, .agent(agent)))
  }

  var body: some View {
    let last = card.card.lastRead(in: app, now: now)
    if compact {
      VStack(alignment: .leading, spacing: 4) {
        Text(failure.text).foregroundStyle(Palette.usageBad)
        if let last { Text(verbatim: last) }
        action
      }
    } else {
      QuotaLine(
        title: Text(failure.text).foregroundStyle(Palette.usageBad),
        note: last.map { Text(verbatim: $0) }
      ) { action }
    }
  }

  @ViewBuilder private var action: some View {
    switch failure {
    case .signIn(let hostId, let agentId):
      QuotaButton("Sign in") { manage(hostId, agentId) }
    case .verify:
      QuotaButton("Open agent") { manage(card.card.hostId, card.card.agentId) }
    case .network, .other: QuotaButton("Retry", action: retry)
    }
  }
}

/// What a card holds under its windows, over a hairline.
private struct QuotaLine<Trail: View>: View {
  let title: Text
  let note: Text?
  var bare = false
  @ViewBuilder var trail: Trail
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
    layout {
      VStack(alignment: .leading, spacing: 0) {
        title.font(Typography.scaled(15, .medium, relativeTo: .subheadline)).tracking(-0.22)
          .foregroundStyle(Palette.ink)
        if let note {
          note.font(Typography.facts).tracking(-0.13).foregroundStyle(Palette.ink3)
        }
      }
      .monospacedDigit()
      .frame(maxWidth: .infinity, alignment: .leading)
      .fixedSize(horizontal: false, vertical: true)
      trail
    }
    .padding(.vertical, 7)
    .frame(minHeight: 52)
    .overlay(alignment: .top) { if !bare { Rectangle().fill(Palette.line).frame(height: 0.5) } }
    .padding(.top, bare ? -9 : 2)
  }
}

private struct QuotaButton: View {
  let title: LocalizedStringKey
  let action: () -> Void

  init(_ title: LocalizedStringKey, action: @escaping () -> Void) {
    self.title = title
    self.action = action
  }

  var body: some View {
    Button(title, action: action).buttonStyle(.secondary(.small, pill: true)).fixedSize()
  }
}

// MARK: A window

/// A window: its length, what it does next and its share over a bar as wide as the card, with
/// where its time stands marked on it. A tap says when it resets and where it heads.
struct QuotaWindowRow: View {
  @Environment(\.quotaCurrencySymbols) private var currencySymbols
  let window: QuotaWindow
  let scope: String?
  let now: Double
  let displayMode: PlanLimitDisplayMode
  @Binding var open: Bool
  var detailed = false
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.dynamicTypeSize) private var typeSize

  private var left: Bool { displayMode.showsRemaining }
  private var idle: Bool { window.tone == .idle }
  private var share: Int { displayMode.shownPercent(usedPercent: window.percent, reached: window.reached) }

  var body: some View {
    if detailed {
      line
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
          Text(verbatim: [scope, Self.name(window.limit)].compactMap(\.self).joined(separator: ", "))
        )
        .accessibilityValue(Text(verbatim: spoken))
    } else {
      interactive
    }
  }

  private var line: some View {
    VStack(alignment: .leading, spacing: 6) {
      head
      QuotaBar(window: window, left: left)
      if open, !idle { details.padding(.top, 6) }
    }
    .padding(.top, 7).padding(.bottom, 11)
    .contentShape(Rectangle())
  }

  private var interactive: some View {
    Button {
      guard !idle else { return }
      withAnimation(still ? nil : .snappy(duration: 0.25)) { open.toggle() }
    } label: {
      line
    }
    .buttonStyle(.plain)
    .sensoryFeedback(.selection, trigger: open)
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isButton)
    .accessibilityLabel(Text(verbatim: [scope, Self.name(window.limit)].compactMap(\.self).joined(separator: ", ")))
    .accessibilityValue(Text(verbatim: spoken))
    .accessibilityIdentifier("quota-window-\(window.id)")
  }

  private var spoken: String {
    var parts = [displayMode.spokenPercent(share), Self.status(window, now: now, symbols: currencySymbols)]
    if open {
      if let pace { parts.append(pace) }
      if let resetsAt = window.resetsAt { parts.append(String(localized: "resets \(Self.moment(resetsAt, now: now))")) }
    }
    return parts.joined(separator: ", ")
  }

  @ViewBuilder private var head: some View {
    let status = Text(verbatim: Self.status(window, now: now, symbols: currencySymbols))
      .font(Typography.scaled(13.5, relativeTo: .footnote)).foregroundStyle(statusInk)
    let name = Text(verbatim: Self.name(window.limit))
    let percent = Text(verbatim: "\(share)%").fontWeight(idle ? .regular : .semibold)
      .foregroundStyle(idle ? Palette.faint : Palette.ink)
    let line = HStack(alignment: .firstTextBaseline, spacing: 0) {
      name.lineLimit(1).layoutPriority(1)
      Spacer(minLength: 8)
      status.lineLimit(1).minimumScaleFactor(0.75)
      percent.lineLimit(1).fixedSize().padding(.leading, 6).frame(minWidth: 53, alignment: .trailing)
    }
    .frame(minHeight: 22)
    ViewThatFits(in: .horizontal) {
      if !typeSize.isAccessibilitySize {
        line
        line.usageRoom(300)
      }
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline) {
          name
          Spacer(minLength: 8)
          percent.fixedSize()
        }
        status
      }
      .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
    }
    .font(Typography.scaled(15, relativeTo: .subheadline)).tracking(-0.22).monospacedDigit()
    .foregroundStyle(Palette.ink)
  }

  private var statusInk: Color {
    if idle { return Palette.faint }
    switch window.status {
    case .covered: return Palette.usageWarn
    case .back: return Palette.usageBad
    case .runsOut: return window.tone == .bad ? Palette.usageBad : Palette.usageWarn
    case .amount where window.reached: return Palette.usageBad
    default: return Palette.ink3
    }
  }

  private var details: some View {
    ViewThatFits(in: .horizontal) {
      if !typeSize.isAccessibilitySize {
        HStack(alignment: .top, spacing: 0) { facts }.lineLimit(1).minimumScaleFactor(0.75).usageRoom(278)
      }
      VStack(alignment: .leading, spacing: 8) { facts }.multilineTextAlignment(.leading)
    }
    .padding(.horizontal, 11).padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }

  @ViewBuilder private var facts: some View {
    if let passed = window.passed {
      detail(
        left ? Text("Window left") : Text("Window elapsed"), "\(Int(((left ? 1 - passed : passed) * 100).rounded()))%"
      )
      Spacer(minLength: 7)
    }
    if let pace {
      detail(Text("At this pace"), pace, ink: window.runsOutAt == nil ? Palette.ink : statusInk)
      Spacer(minLength: 7)
    }
    if let resetsAt = window.resetsAt, resetsAt > now {
      detail(Text("Resets"), Self.moment(resetsAt, now: now))
    }
  }

  private func detail(_ name: Text, _ value: String, ink: Color = Palette.ink) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      name.font(Typography.scaled(12, relativeTo: .caption)).foregroundStyle(Palette.ink3)
      Text(verbatim: value).font(Typography.scaled(13, .medium, relativeTo: .footnote)).tracking(-0.2)
        .foregroundStyle(ink).monospacedDigit()
    }
  }

  private var pace: String? {
    guard !window.reached, window.limit.amount == nil else { return nil }
    if let at = window.runsOutAt { return String(localized: "Runs out ~\(Self.short(at, now: now))") }
    guard let projected = window.projected, projected >= 0.5 else { return nil }
    return String(localized: "~\(Int(projected.rounded()))% used at reset")
  }

  // MARK: Words

  private static var month: String {
    String(localized: LocalizedStringResource("Plan window: Month", defaultValue: "Month"))
  }

  /// A window's length as its row is named: "7 days", "5 hours", "Month"; one of unknown length
  /// keeps its agent's own name.
  static func name(_ limit: PlanLimit) -> String {
    if limit.isExtraUsage { return month }
    guard let length = limit.length, length >= 60_000 else {
      return limit.label.components(separatedBy: " · ").first { !$0.isEmpty } ?? limit.label
    }
    let minutes = Int(length / 60_000)
    switch minutes {
    case 30 * 1440: return month
    case 365 * 1440: return String(localized: "Year")
    case let n where n % 1440 == 0: return String(localized: "\(n / 1440) days")
    case let n where n % 60 == 0: return String(localized: "\(n / 60) hours")
    default: return String(localized: "\(minutes) min")
    }
  }

  static func status(_ window: QuotaWindow, now: Double, symbols: UsageCurrencySymbols) -> String {
    switch window.status {
    case .idle: String(localized: "Not started")
    case .covered(let credits): credits ? String(localized: "Using credits") : String(localized: "Using extra usage")
    case .amount(let amount): Self.amount(amount, symbols: symbols)
    case .back(let at?): String(localized: "Back in \(UsageFormat.left(at - now))")
    case .back: String(localized: "Used up")
    case .runsOut(let at): String(localized: "Est. runs out in \(UsageFormat.left(at - now))")
    case .resets(let at): String(localized: "Resets in \(UsageFormat.left(at - now))")
    case .none: ""
    }
  }

  /// "$12.40 / $50", "120 / 500 credits".
  private static func amount(_ amount: PlanLimit.Amount, symbols: UsageCurrencySymbols) -> String {
    let unit = amount.unit.trimmingCharacters(in: .whitespaces)
    let code = unit.uppercased()
    if code.count == 3, Locale.commonISOCurrencyCodes.contains(code) {
      func money(_ value: Double) -> String {
        symbols.amount(value, code, digits: value == value.rounded() ? 0 : 2)
      }
      return "\(money(amount.used)) / \(money(amount.total))"
    }
    // An account may count its budget in tokens, which then reads in this device's token unit.
    let number =
      unit.localizedCaseInsensitiveContains("token")
      ? { TokenUnitStore.shared.unit.text($0, followingLanguage: UsageFormat.whole) } : UsageFormat.whole
    let numbers = "\(number(amount.used)) / \(number(amount.total))"
    return unit.isEmpty ? numbers : "\(numbers) \(unit)"
  }

  /// "Today 11:20", "Thu 3:56".
  private static func short(_ at: Double, now: Double) -> String {
    let date = UsageFormat.date(at)
    if Calendar.current.isDate(date, inSameDayAs: UsageFormat.date(now)) {
      return String(localized: "today \(UsageFormat.clock(at))")
    }
    return at - now < 6 * 86_400_000
      ? date.formatted(.dateTime.weekday(.abbreviated).hour().minute()) : UsageFormat.day(at)
  }

  /// "Today 11:20", "Dec 24, 21:00".
  private static func moment(_ at: Double, now: Double) -> String {
    Calendar.current.isDate(UsageFormat.date(at), inSameDayAs: UsageFormat.date(now))
      ? String(localized: "Today \(UsageFormat.clock(at))") : UsageFormat.monthDayTime(at)
  }
}

/// The share used or left, over the part of the window's time that has passed, with a tick where
/// it stands.
struct QuotaBar: View {
  let window: QuotaWindow
  let left: Bool
  var shown: Int? = nil
  var height: CGFloat = 6
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    GeometryReader { proxy in
      let width = GeometrySafety.nonNegativeFinite(proxy.size.width)
      let percent = window.reached ? 100 : window.percent
      let share = CGFloat(shown ?? (left ? 100 - percent : percent)) / 100
      let time = window.passed.map { CGFloat(left ? 1 - $0 : $0) }
      ZStack(alignment: .leading) {
        Capsule().fill(Palette.ink.opacity(0.08))
        if window.showsTime, let time {
          Capsule().fill(Palette.ink.opacity(0.13)).frame(width: width * time)
        }
        Capsule().fill(Palette.quota(window.tone)).frame(width: width * share)
          .animation(.easeOut(duration: 0.3), value: share)
      }
      .overlay(alignment: .leading) {
        if window.showsTime, let time {
          RoundedRectangle(cornerRadius: 1).fill(Palette.ink.mix(with: Palette.app, by: 0.38))
            .frame(width: 2, height: 12)
            .background {
              RoundedRectangle(cornerRadius: 2.5).fill(scheme == .dark ? Palette.usageWell : Palette.app).padding(-1.5)
            }
            .offset(x: min(width - 2, max(0, width * time - 1)))
        }
      }
    }
    .frame(height: height)
    .accessibilityHidden(true)
  }
}

/// The rows of a card whose first reading is under way.
struct QuotaPulses: View {
  var body: some View {
    VStack(spacing: 0) {
      ForEach([90, 60], id: \.self) { width in
        HStack {
          UsagePulse(width: 44)
          Spacer(minLength: 0)
          UsagePulse(width: CGFloat(width))
        }
        .padding(.top, 10)
        UsagePulse(height: 6, radius: 3).padding(.top, 9).padding(.bottom, 16)
      }
    }
    .accessibilityElement()
    .accessibilityLabel(Text("Reading…"))
  }
}

/// Plan quota before any computer said which agents it has.
struct QuotaWaiting: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 9) {
        UsagePulse(width: 22, height: 22, radius: 11)
        UsagePulse(width: 96, height: 14)
      }
      .frame(minHeight: 50)
      QuotaPulses()
    }
    .modifier(QuotaGround())
  }
}

// MARK: Beside the agents

/// A provider or a plugin with plan windows or money of its own.
private struct QuotaSourceView: View {
  @Environment(\.quotaCurrencySymbols) private var currencySymbols
  let source: QuotaSource
  let now: Double
  let displayMode: PlanLimitDisplayMode
  @Binding var opened: String?
  @Environment(AppModel.self) private var app

  private var card: ExternalQuotas.Card { source.card }

  var body: some View {
    let groups = card.limits.quotaGroups(now: now)
    let headed = groups.count > 1 || groups.first.map { $0.kind != .plan } ?? false
    VStack(alignment: .leading, spacing: 0) {
      Button {
        if let route = source.route { app.open(route) }
      } label: {
        QuotaHead(
          name: card.title, tier: card.tier, trail: source.twin ? source.hostName : source.route == nil ? "" : manage,
          icon: source.route == nil ? nil : .chevronRight
        ) { mark }
      }
      .buttonStyle(.plain)
      .disabled(source.route == nil)
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(groups.enumerated()), id: \.offset) { index, group in
          if headed {
            Text(verbatim: QuotaCardView.name(group.kind))
              .font(Typography.scaled(13, .medium, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
              .padding(.top, index == 0 ? -2 : 6)
          }
          ForEach(group.windows) { window in
            QuotaWindowRow(
              window: window, scope: headed ? QuotaCardView.name(group.kind) : nil, now: now,
              displayMode: displayMode, open: binding(window))
          }
        }
      }
      .padding(.top, headed || groups.isEmpty ? 0 : -5)
      .opacity(card.state == "ready" ? 1 : 0.42)
      ForEach(Array(card.balances.enumerated()), id: \.offset) { index, balance in
        let label = balance.localizedLabel()
        let base = label.isEmpty ? ProviderBalance.localizedLabel("Prepaid balance") : label
        let note = balance.expiryNote(now: now).map { "\(base) · \($0)" } ?? base
        QuotaLine(
          title: Text("\(UsageFormat.balance(balance.amount, balance.currency, symbols: currencySymbols)) left"),
          note: Text(verbatim: note),
          bare: groups.isEmpty && index == 0
        ) { EmptyView() }
      }
      if card.state == "error" {
        QuotaLine(
          title: Text("Couldn’t read plan usage").foregroundStyle(Palette.usageBad),
          note: card.observedAt.map {
            let host = app.host(source.hostId)
            let at = UsageFormat.date(host?.clock.local($0) ?? $0)
            return Text(
              verbatim: UsageFormat.lastRead(at, now: UsageFormat.date(now), offline: host?.mayAnswer == false))
          },
          bare: groups.isEmpty && card.balances.isEmpty
        ) {
          QuotaButton("Retry") {
            Task { await QuotaSources.shared.read(app.hosts.filter { $0.id == source.hostId }, again: true) }
          }
        }
      }
      if let key = source.ringKey {
        QuotaLine(
          title: Text("Include in main ring"), note: Text("Count it in Plan quota")
        ) {
          Toggle(
            "Include in main ring",
            isOn: Binding(
              get: { QuotaSources.shared.ring.contains(key) }, set: { QuotaSources.shared.setRing(key, $0) })
          )
          .toggleStyle(SoftToggleStyle()).labelsHidden()
        }
      }
    }
    .padding(.horizontal, 14).padding(.bottom, 6).modifier(UsageSurface())
  }

  private var manage: String { String(localized: "Manage") }

  @ViewBuilder private var mark: some View {
    if let brand = card.brand, AgentMark.hasMark(brand) {
      AgentMark(brand, size: 21)
    } else {
      Image(icon: card.sourceKind == "plugin" ? .plug : .serverStack).font(Typography.icon(21))
        .foregroundStyle(Palette.iconInk)
    }
  }

  private func binding(_ window: QuotaWindow) -> Binding<Bool> {
    let key = "\(source.id)/\(window.id)"
    return Binding(get: { opened == key }, set: { opened = $0 ? key : nil })
  }
}

/// An account or a provider that reports only the money left with it.
private struct QuotaMoneyView: View {
  @Environment(\.quotaCurrencySymbols) private var currencySymbols
  let card: QuotaCard
  let now: Double
  let open: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button(action: open) {
        QuotaHead(name: card.heading, trail: String(localized: "Manage")) { AgentMark(card.card.agentId, size: 21) }
      }
      .buttonStyle(.plain)
      ForEach(Array(card.card.balances.enumerated()), id: \.offset) { index, balance in
        let label = balance.localizedLabel()
        let base = label.isEmpty ? ProviderBalance.localizedLabel("Prepaid balance") : label
        let note = balance.expiryNote(now: now).map { "\(base) · \($0)" } ?? base
        QuotaLine(
          title: Text("\(UsageFormat.balance(balance.amount, balance.currency, symbols: currencySymbols)) left"),
          note: Text(verbatim: note), bare: index == 0
        ) { EmptyView() }
      }
    }
    .padding(.horizontal, 14).padding(.bottom, 6).modifier(UsageSurface())
  }
}
