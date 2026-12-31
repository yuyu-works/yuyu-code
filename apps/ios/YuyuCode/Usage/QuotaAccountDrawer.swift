import SwiftUI
import YuyuKit

struct QuotaAccountDrawer: View {
  let card: QuotaCard
  let now: Double
  @Binding var displayMode: PlanLimitDisplayMode
  let retry: () -> Void
  let statistics: () -> Void
  let settings: (String, String) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.putAway) private var putAway
  @State private var spending: QuotaCard?
  @State private var result: String?

  private var place: PlanCard.Place? {
    card.card.places.first { $0.subscription?.stopped != nil } ?? card.card.expired
      ?? card.card.places.first { $0.subscription != nil } ?? card.card.places.first
  }

  private func manage() {
    if let place { settings(place.hostId, place.agentId) }
  }

  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.quotaCurrencySymbols) private var symbols
  @State private var summaryHeight: CGFloat = 380
  @State private var infoHeight: CGFloat = 150
  @State private var exact = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        summary
        subscription
        extras
      }
      .padding(16)
    }
    .foregroundStyle(Palette.ink)
    .drawerHeight(.half(min(900, summaryHeight + infoHeight + 78), tall: 900),
      fill: Palette.app, cornerRadius: 32, handleTop: 7)
    .drawer(item: $spending) { item in UsageResetDrawer(card: item) { result = $0 } }
  }

  private var summary: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 9) {
        AgentMark(card.card.agentId, size: 26)
        Text(verbatim: card.heading).font(Typography.scaled(20, .semibold, relativeTo: .title3))
          .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        if let tier = card.card.tier {
          Text(verbatim: tier).font(Typography.scaled(14, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
        }
        Spacer(minLength: 0)
        Button(action: putAway) {
          Image(icon: .close).font(Typography.icon(18)).foregroundStyle(Palette.ink2)
            .frame(width: 40, height: 40).background(Palette.subtle, in: Circle())
        }.buttonStyle(.plain).accessibilityLabel("Close")
      }
      let layout = type.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
        : AnyLayout(HStackLayout(spacing: 26))
      layout {
        QuotaRingStack(card: card, mode: displayMode, size: 128)
        VStack(alignment: .leading, spacing: 6) {
          status
        }.font(Typography.scaled(15, .medium, relativeTo: .body)).fixedSize(horizontal: false, vertical: true)
      }
      .padding(.horizontal, 10).padding(.top, 20).padding(.bottom, 22)
      if hasWindows {
        windowCard
      }
    }
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { summaryHeight = $0 }
  }

  private var hasWindows: Bool {
    !card.blocked && card.card.state != .notYet && !card.windows.isEmpty
  }

  private var figureInk: Color {
    guard let window = card.statusWindow else { return Palette.ink }
    return window.reached ? Palette.usageBad : window.quotaInk
  }

  private func reading(_ window: UsagePageRules.Window) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(alignment: .firstTextBaseline, spacing: 8) { figure(window, ink: figureInk) }
      VStack(alignment: .leading, spacing: 3) { figure(window, ink: figureInk) }
    }
  }

  @ViewBuilder private var status: some View {
    if card.blocked {
      Text(card.risk == .stopped ? "Subscription stopped" : "Sign-in expired", tableName: "Yuyu")
        .foregroundStyle(card.risk == .stopped ? Palette.usageBad : Palette.usageWarn)
      if let stopped = card.card.subscription?.stopped {
        Text("Ended \(UsageFormat.day(stopped.at))", tableName: "Yuyu")
          .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
      QuotaAttention(card: card, compact: true)
    } else if let failure = card.card.failure {
      if let window = card.account.lineWindow { reading(window).opacity(0.42) }
      Text("Read failed", tableName: "Yuyu").foregroundStyle(Palette.usageBad).accessibilityLabel(Text(failure.text))
      if let at = card.card.readAt {
        Text("Reading from \(UsageFormat.agoShort(at, now: UsageFormat.date(now)))", tableName: "Yuyu")
          .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
      QuotaFailureRow(failure: failure, card: card, now: now, retry: retry, compact: true, inDrawer: true, actionOnly: true)
    } else if card.card.state == .reading {
      Text("Reading…")
    } else if card.card.state == .notYet {
      Text("Quota appears after first use", tableName: "Yuyu")
    } else if let window = card.account.lineWindow {
      reading(window)
      if let text = card.quotaStatus(now: now, symbols: symbols) {
        Text(verbatim: text).foregroundStyle(window.covered ? Palette.usageWarn : figureInk)
      }
      if let at = window.resetsAt, at > now {
        Text(verbatim: moment(at)).font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      }
    } else if let first = card.windows.first {
      QuotaWindowRow.statusText(first, now: now, symbols: symbols, size: 15)
    } else {
      Text("Couldn’t read plan usage").foregroundStyle(Palette.usageBad)
    }
  }

  @ViewBuilder private func figure(_ window: UsagePageRules.Window, ink: Color) -> some View {
    if window.reached {
      Text("Used up").font(Typography.scaled(24, .semibold, relativeTo: .title2)).foregroundStyle(ink)
    } else {
      let value = displayMode.showsRemaining ? 100 - window.percent : window.percent
      HStack(alignment: .firstTextBaseline, spacing: 0) {
        UsageNumber.text(String(value), 46)
        UsageNumber.text("%", 24)
      }.foregroundStyle(ink)
    }
    Text(verbatim: window.name).font(Typography.scaled(15, relativeTo: .body)).foregroundStyle(Palette.ink3)
  }

  private func moment(_ at: Double) -> String {
    UsageFormat.date(at).formatted(.dateTime.month(.abbreviated).day().weekday(.abbreviated).hour().minute())
  }

  private var windowCard: some View {
    Button { exact.toggle() } label: {
      VStack(spacing: 0) {
        ForEach(Array(card.groups.enumerated()), id: \.offset) { index, group in
          ForEach(group.windows) { window in
            if index > 0 || window.id != group.windows.first?.id { Divider() }
            windowRow(group.kind, window)
          }
        }
      }
      .padding(.horizontal, 16).contentShape(Rectangle())
      .opacity(card.card.state == .failed ? 0.42 : 1)
    }.buttonStyle(.plain).quotaSurface()
    .accessibilityHint(Text(exact ? "Show time until reset" : "Show exact reset times", tableName: "Yuyu"))
  }

  private func windowRow(_ group: QuotaGroup.Kind, _ window: QuotaWindow) -> some View {
    let prefix = group == .plan ? "" : QuotaCardView.name(group) + " "
    let name = prefix + QuotaWindowRow.name(window.limit)
    let at = window.resetsAt.flatMap { $0 > now ? $0 : nil }
    let status = QuotaWindowRow.status(window, now: now, symbols: symbols)
    let relative = at.map { String(localized: "Resets in \(UsageFormat.left($0 - now))") }
      ?? status
    let stamp = at.map(moment)
    let reset = exact ? stamp ?? relative : relative
    let note = window.limit.amount != nil && reset != status ? status + " · " + reset : reset
    let share = displayMode.shownPercent(usedPercent: window.percent, reached: window.reached)
    let used = window.reached
    let spoken = displayMode.spokenPercent(share)
    let extra = status == relative || status.isEmpty ? nil : status
    let label = [name, relative, stamp, spoken, extra].compactMap { $0 }.joined(separator: ", ")
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 8))
    return layout {
      Text(verbatim: name).font(Typography.scaled(15.5, relativeTo: .body))
      if !type.isAccessibilitySize { Spacer(minLength: 0) }
      let info: Text = if case .amount = window.status {
        UsageNumber.inline(status, in: note, 14)
      } else {
        Text(verbatim: note)
      }
      info.font(Typography.scaled(14, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      Group {
        if used { Text("Used up").font(Typography.scaled(16, .semibold, relativeTo: .body)) }
        else { UsageNumber.text("\(share)%", 16) }
      }.foregroundStyle(used ? Palette.usageBad : window.quotaInk)
        .frame(minWidth: 54, alignment: .trailing).layoutPriority(1)
    }
    .padding(.vertical, 7).frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: label))
  }

  @ViewBuilder private var subscription: some View {
    let info = QuotaAccountInfo(card: card, now: now, height: $infoHeight)
    if YuyuBrand.SUBSCRIPTION_DATES, card.risk != .login, let plan = card.card.subscription,
      let place, let host = app.host(place.hostId),
      let agent = host.agents.first(where: { $0.id == place.agentId && $0.subscription != nil })
    {
      SubscriptionSection(host: host, agent: agent, plan: plan, overview: info, changeAccount: manage)
        .id(agent.accountIdentity)
    } else {
      info
    }
  }

  private var windowNote: some View {
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
      : AnyLayout(HStackLayout(spacing: 8))
    let explanation: Text = displayMode.showsRemaining
      ? Text("At 0% left, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.")
      : Text("At 100%, sessions on this account wait for the window to reset; you can switch one to another agent and carry on. Routines pause before then and run after it.")
    return VStack(alignment: .leading, spacing: 8) {
      layout {
        Text("Usage windows", tableName: "Yuyu").quotaSectionHeading()
        if !type.isAccessibilitySize { Spacer(minLength: 0) }
        Segmented(selection: $displayMode, options: PlanLimitDisplayMode.allCases, small: true) { mode in
          Text(verbatim: String(shown: mode.shortLabel)).font(Typography.scaled(13, relativeTo: .footnote))
        }.fixedSize(horizontal: !type.isAccessibilitySize, vertical: true)
      }
      explanation.font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
        .padding(.horizontal, 4)
    }
  }

  @ViewBuilder private var extras: some View {
    if hasWindows { windowNote }
    QuotaCardView(card: card, now: now, spend: { spending = card })
    if let result { Text(verbatim: result).font(Typography.scaled(13, relativeTo: .footnote)) }
    VStack(spacing: 0) {
      link(Text("View usage for this account", tableName: "Yuyu"), action: statistics)
      Divider()
      link(Text("Account settings", tableName: "Yuyu"), action: manage)
      Divider()
      Button(action: retry) {
        HStack {
          Text("Read again")
          Spacer()
          if card.card.state == .reading { ProgressView() }
          else if let at = card.card.readAt {
            Text("Last \(UsageFormat.clock(at))")
              .font(Typography.scaled(14, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          }
        }.frame(minHeight: 50).contentShape(Rectangle())
      }.disabled(card.card.state == .reading)
    }.buttonStyle(.plain).padding(.horizontal, 16).quotaSurface()
    if !card.card.places.isEmpty {
      Text("Used on").quotaSectionHeading()
      VStack(spacing: 0) {
        ForEach(Array(card.card.places.enumerated()), id: \.offset) { index, place in
          if index > 0 { Divider() }
          link(Text(verbatim: place.hostName)) { settings(place.hostId, place.agentId) }
        }
      }.padding(.horizontal, 16).quotaSurface()
    }
  }

  private func link(_ title: Text, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        title.font(Typography.scaled(15.5, relativeTo: .body))
        Spacer(minLength: 0)
        Image(icon: .chevronRight).font(Typography.icon(15)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      }.frame(minHeight: 50).contentShape(Rectangle())
    }.buttonStyle(.plain)
  }
}

extension Text {
  func quotaSectionHeading() -> some View {
    font(Typography.scaled(17, .semibold, relativeTo: .headline)).accessibilityAddTraits(.isHeader)
      .padding(.leading, 4).padding(.top, 4)
  }
}

struct QuotaAccountInfo: View {
  let card: QuotaCard
  let now: Double
  @Binding var height: CGFloat
  var edit: (() -> Void)?
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    VStack(spacing: 0) {
      if YuyuBrand.SUBSCRIPTION_DATES, let plan = card.card.subscription {
        let words = SubscriptionWords(plan, now: UsageFormat.date(now))
        Button { edit?() } label: {
          row(Text("Subscription", tableName: "Yuyu"), arrow: edit != nil) {
            Text(verbatim: words.title).font(Typography.scaled(14.5, .medium, relativeTo: .body)).foregroundStyle(Palette.ink)
            if let remaining = words.remaining { Text(verbatim: remaining) }
          }
        }.disabled(edit == nil)
        Divider()
      }
      row(Text("Computer")) {
        let separator = ShownLanguage.locale.language.languageCode == "zh" ? "、" : ", "
        Text(verbatim: card.card.hostNames.joined(separator: separator))
      }
      if let url = SubscriptionWebsite.url(for: card.card.agentId) {
        Divider()
        Link(destination: url) {
          row(Text("Website"), arrow: true) { Text("Open") }
        }
      }
    }
    .buttonStyle(.plain).padding(.horizontal, 16).quotaSurface()
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
  }

  private func row(_ title: Text, arrow: Bool = false, @ViewBuilder value: () -> some View) -> some View {
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 6))
    return layout {
      title.font(Typography.scaled(15.5, relativeTo: .body)).foregroundStyle(Palette.ink)
      if !type.isAccessibilitySize { Spacer(minLength: 0) }
      value()
      if arrow { Image(icon: .chevronRight).font(Typography.icon(15)).accessibilityHidden(true) }
    }
    .font(Typography.scaled(14, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
    .padding(.vertical, 6).frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true).contentShape(Rectangle())
  }
}
