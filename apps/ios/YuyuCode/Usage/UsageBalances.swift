import SwiftUI
import YuyuKit

struct UsageBalances {
  struct Entry: Identifiable {
    let card: UsageBalanceAccounts.Card
    let host: HostModel
    let hostLabel: String?
    var id: String { card.id }
    var provider: HostModelProvider { card.source.provider }
    var actionProvider: HostModelProvider { card.target.provider }
    var reading: UsagePageRules.Money { card.reading }
    var agents: [String] { card.agents }
  }

  let entries: [String: Entry]
  let page: UsagePageRules.BalancePage
  let accountCount: Int
  let codes: [String]

  init(_ hosts: [HostModel]) {
    var sources: [UsageBalanceAccounts.Source] = []
    for host in hosts where !host.providers.isEmpty {
      let agents = host.setUpAgents
      for provider in host.providers where !provider.isLocal {
        let bound = agents.filter {
          AgentProviderRouting.isOn(provider, for: $0.id, in: host.agentProviders[$0.id])
        }
        sources.append(
          .init(
            hostId: host.id, provider: provider, online: host.state.isConnected, agents: bound.map(\.id)))
      }
    }
    let result = UsageBalanceAccounts(sources)
    let byID = Dictionary(hosts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var entries: [String: Entry] = [:]
    for card in result.cards {
      guard let host = byID[card.target.hostId] else { continue }
      let label = card.showHost ? byID[card.source.hostId]?.displayName : nil
      entries[card.id] = Entry(card: card, host: host, hostLabel: label)
    }
    self.entries = entries
    page = result.page
    accountCount = result.accountCount
    codes =
      result.cards.compactMap(\.reading.currency)
      + result.cards.flatMap { $0.source.provider.balance?.parts?.map(\.currency) ?? [] }
  }
}

struct UsageBalanceSection: View {
  let balances: UsageBalances
  @Binding var selected: UsageBalances.Entry?
  let mixed: Bool
  let spending: UsageSpending?
  let statistics: () -> Void
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.dynamicTypeSize) private var type
  @State private var width: CGFloat = 360

  private var title: UsagePageRules.BalanceTitle { balances.page.title }
  private var order: UsagePageRules.BalanceOrder { balances.page.order }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if mixed {
        sectionTitle(Text("Model providers"), Text("Pay as you go", tableName: "Yuyu"))
      } else {
        heading
        recentCost
      }
      providerCards
      unavailable
      if !mixed { explanation }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
  }

  private func sectionTitle(_ title: Text, _ note: Text) -> some View {
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
    return layout {
      title.font(Typography.scaled(16, .semibold, relativeTo: .headline))
        .frame(maxWidth: .infinity, alignment: .leading)
      note.font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
    }.padding(.horizontal, 4).padding(.top, mixed && order.cards.isEmpty ? 0 : 20)
  }

  @ViewBuilder private var recentCost: some View {
    if title.kind == "metered", let spending,
      let amount = UsageWords.costSummary(spending.month, symbols: symbols)
    {
      let layout = type >= .xxLarge
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
        : AnyLayout(HStackLayout(alignment: .bottom, spacing: 20))
      Button(action: statistics) {
        VStack(spacing: 0) {
          layout {
            VStack(alignment: .leading, spacing: 0) {
              Text("Est. cost in the last 30 days", tableName: "Yuyu")
                .font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
              UsageNumber.text(amount, 30)
            }.layoutPriority(1)
            if !spending.dailyCosts.isEmpty {
              dailyBars(spending.dailyCosts)
                .frame(maxWidth: 240).frame(height: 44).accessibilityHidden(true)
            }
          }.frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 14)
          Palette.lineSubtle.frame(height: 0.5)
          HStack {
            Text("View usage statistics", tableName: "Yuyu")
              .font(Typography.scaled(15, relativeTo: .body))
            Spacer()
            Image(icon: .chevronRight).font(Typography.icon(14))
          }.foregroundStyle(UsageStyle.blue).frame(minHeight: 46).padding(.horizontal, 18)
        }.usageSurface(20)
      }.buttonStyle(.plain)
    }
  }

  private func dailyBars(_ values: [Double]) -> some View {
    Canvas { context, size in
      guard let high = values.max(), high > 0 else { return }
      let step = size.width / CGFloat(values.count)
      let bar = max(1, step * 0.7)
      for (i, value) in values.enumerated() where value > 0 {
        let height = max(1, size.height * (value / high))
        let x = step * (CGFloat(i) + 0.5) - bar / 2
        let rect = CGRect(x: x, y: size.height - height, width: bar, height: height)
        let ink = i == values.count - 1 ? UsageStyle.blue : UsageStyle.quiet
        context.fill(Path(roundedRect: rect, cornerRadius: 1.5), with: .color(ink))
      }
    }
  }

  @ViewBuilder private var providerCards: some View {
    if !order.cards.isEmpty {
      let columns = type.isAccessibilitySize ? 1 : max(2, Int((width + 10) / 190))
      QuotaTileGrid(columns: columns) {
        ForEach(order.cards, id: \.self) { id in
          if let item = balances.entries[id] {
            UsageBalanceCard(item: item, blind: false, compact: width < 360, selected: $selected)
          }
        }
      }
    }
  }

  @ViewBuilder private var unavailable: some View {
    if !order.none.isEmpty {
      let name: Text = title.kind == "metered"
        ? Text("Check balances on the website", tableName: "Yuyu") : Text("Balance unavailable", tableName: "Yuyu")
      sectionTitle(name, Text("No balance API", tableName: "Yuyu"))
      LazyVStack(spacing: 0) {
        ForEach(order.none, id: \.self) { id in
          if let item = balances.entries[id] {
            if id != order.none.first { Palette.lineSubtle.frame(height: 0.5) }
            UsageBalanceCard(item: item, blind: true, compact: false, selected: $selected)
          }
        }
      }.padding(.horizontal, 15).usageSurface(20)
    }
  }

  private var explanation: some View {
    let text: Text = title.kind == "metered"
      ? Text("There’s no reset time. Providers with a balance API show their balances here.", tableName: "Yuyu")
      : Text("Pay as you go, with no plan or reset time. Tap refresh to read balances from providers.", tableName: "Yuyu")
    return text.font(Typography.scaled(12.5, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
      .padding(.horizontal, 4).padding(.top, 8)
  }

  private var heading: some View {
    VStack(alignment: .leading, spacing: 2) {
      headline.font(Typography.scaled(28, .semibold, relativeTo: .title)).tracking(-0.9)
      if !note.isEmpty {
        Text(verbatim: note).font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
      }
    }.padding(.horizontal, 4).padding(.top, 10).padding(.bottom, 6)
      .accessibilityElement(children: .combine)
  }

  private var headline: Text {
    switch title.kind {
    case "need":
      return Text("\(UsageNumber.text(String(balances.page.needs), 28)) providers need attention", tableName: "Yuyu")
    case "sum", "keys":
      let items = (title.sums ?? []).map { UsageFormat.money($0.amount, $0.currency, symbols: symbols) }
      let primary = UsageNumber.text(items.first ?? "", 27)
      guard items.count > 1 else { return primary }
      let more = " + " + items.dropFirst().joined(separator: " + ")
      return primary + UsageNumber.text(more, 19).foregroundStyle(Palette.ink2)
    case "reading": return Text("Reading…")
    case "failed": return Text("Couldn’t read balance", tableName: "Yuyu")
    case "unlimited": return Text("Unlimited", tableName: "Yuyu")
    default: return Text("Pay as you go", tableName: "Yuyu")
    }
  }

  private var note: String {
    if title.kind == "metered" { return String(localized: "No plan limit", table: "Yuyu") }
    var items: [String] = []
    if title.kind == "sum" || title.kind == "keys" {
      items.append(String(localized: "Across \(balances.accountCount) accounts", table: "Yuyu"))
      let codes = Set((title.sums ?? []).map(\.currency))
      let costs = (spending?.week ?? []).compactMap { item -> String? in
        guard codes.contains(item.currency), let cost = item.parts.cost, cost > 0 else { return nil }
        return UsageFormat.cost(cost / 7, item.currency, symbols: symbols)
      }
      if !costs.isEmpty {
        let daily = costs.joined(separator: " + ")
        items.append(String(localized: "\(daily) per day over the last 7 days", table: "Yuyu"))
      }
    }
    if let out = title.out, out > 0 { items.append(String(localized: "\(out) depleted", table: "Yuyu")) }
    if let key = title.key, key > 0 { items.append(String(localized: "\(key) invalid keys", table: "Yuyu")) }
    if title.failed > 0 { items.append(String(localized: "\(title.failed) failed to load", table: "Yuyu")) }
    if title.kind == "need" {
      return items.joined(separator: ShownLanguage.locale.language.languageCode == "zh" ? "，" : ", ")
    }
    return items.joined(separator: " · ")
  }
}

private struct UsageBalanceCard: View {
  let item: UsageBalances.Entry
  let blind: Bool
  let compact: Bool
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.openURL) private var openURL
  @Binding var selected: UsageBalances.Entry?
  @State private var busy = false
  @State private var error = false

  private var reading: UsagePageRules.Money { item.reading }
  private var online: Bool { item.host.state.isConnected }
  private var code: String { reading.currency ?? item.provider.currency ?? "USD" }

  var body: some View {
    Group {
      if blind {
        websiteRow
      } else {
        VStack(alignment: .leading, spacing: 0) {
          name.frame(minHeight: 20)
          content.frame(maxWidth: .infinity, minHeight: 62, alignment: .leading).padding(.top, 12)
          Spacer(minLength: 12)
          footer.frame(minHeight: 17)
        }
        .padding(.horizontal, compact ? 12 : 14).padding(.vertical, 13)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).usageSurface()
      }
    }
    .font(Typography.scaled(compact ? 12 : 12.5, relativeTo: .footnote))
  }

  private var name: some View {
    Button(action: settings) {
      HStack(spacing: blind ? 10 : 7) {
        ProviderMark(provider: item.provider, size: blind ? 22 : 18)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: item.provider.name)
            .font(Typography.scaled(blind ? 15.5 : compact ? 13.5 : 14.5, blind ? .regular : .semibold, relativeTo: .body))
          if let host = item.hostLabel {
            Text(verbatim: host).font(Typography.facts).foregroundStyle(Palette.ink3)
          }
        }
        Spacer(minLength: 0)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  private var websiteRow: some View {
    let layout = type >= .xxLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: 10))
    return layout {
      name
      HStack(spacing: 10) {
        agentMarks
        if online && item.actionProvider.presetId != nil {
          Button(action: visit) {
            HStack(spacing: 3) {
              Text("Check website", tableName: "Yuyu")
              Image(icon: .external).font(Typography.icon(14))
            }
          }
        } else {
          Button(action: settings) { Text("Provider settings", tableName: "Yuyu") }
        }
      }
      .font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(UsageStyle.blue)
      .buttonStyle(.plain).frame(minHeight: 34)
    }.padding(.vertical, 6).frame(minHeight: 52)
  }

  @ViewBuilder private var content: some View {
    if reading.kind == "quota", let percent = reading.percent, let limit = reading.limit {
      keyRing(percent, limit)
    } else if reading.kind == "key" {
      message(Text("Invalid API key", tableName: "Yuyu"),
        Text("\(item.provider.name) doesn’t recognize this key", tableName: "Yuyu"), ink: Palette.usageWarn)
    } else if reading.kind == "unlimited" {
      message(Text("Unlimited", tableName: "Yuyu"), Text("This key has no spending limit", tableName: "Yuyu"))
    } else if reading.kind == "unread" || (reading.kind == "failed" && reading.old == nil) {
      Text("No reading", tableName: "Yuyu").foregroundStyle(Palette.ink3)
    } else if let amount = reading.amount ?? reading.old {
      balance(amount).opacity(reading.kind == "failed" ? 0.42 : 1)
    }
  }

  private func message(_ text: Text, _ caption: Text, ink: Color = Palette.ink) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      text.font(Typography.scaled(compact ? 18.5 : 20, .semibold, relativeTo: .title3)).foregroundStyle(ink)
      caption.foregroundStyle(Palette.ink3)
    }
  }

  private func keyRing(_ percent: Int, _ limit: Double) -> some View {
    let color = reading.out ? Palette.limitBad : reading.tone == "warn" ? Palette.limitWarn : Palette.limitOk
    let amount = symbols.amount(limit, code, digits: limit.rounded() == limit ? 0 : 2)
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
      : AnyLayout(HStackLayout(spacing: compact ? 8 : 13))
    return layout {
      QuotaRing(progress: Double(percent) / 100, elapsed: 0, ink: color, weight: 6)
        .frame(width: 62, height: 62)
      VStack(spacing: 4) {
        if reading.out {
          Text("Used up").foregroundStyle(Palette.usageBad)
        } else {
          amountLine(String(localized: "Used", table: "Yuyu"), "\(percent)%")
        }
        amountLine(String(localized: "Limit", table: "Yuyu"), amount)
      }
    }
  }

  private func balance(_ amount: Double) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      UsageNumber.text(money(amount), compact ? 24 : 27).foregroundStyle(reading.out ? Palette.usageBad : Palette.ink)
      if reading.out {
        Text("Used up. Messages will fail.", tableName: "Yuyu").foregroundStyle(Palette.ink3)
      } else if let parts = item.provider.balance?.parts, !parts.isEmpty {
        ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
          amountLine(label(part), UsageFormat.money(part.amount, part.currency, symbols: symbols), detail: true)
        }
      } else {
        Text("Remaining balance", tableName: "Yuyu").foregroundStyle(Palette.ink3)
      }
    }
  }

  private func amountLine(_ label: String, _ amount: String, detail: Bool = false) -> some View {
    let size: CGFloat = detail ? 13 : 14
    let title = Text(verbatim: label).foregroundStyle(Palette.ink3)
    let value = UsageNumber.text(amount, size).foregroundStyle(detail ? Palette.ink2 : Palette.ink)
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 3) {
        title
        Spacer(minLength: 0)
        value
      }
      VStack(alignment: .leading, spacing: 1) {
        title
        value
      }
    }.font(Typography.scaled(size, relativeTo: .subheadline))
  }

  private func label(_ part: ProviderBalancePart) -> String {
    switch part.kind {
    case "granted": String(localized: "Granted", table: "Yuyu")
    case "topped_up": String(localized: "Top-ups", table: "Yuyu")
    default: part.label ?? part.kind
    }
  }

  private func money(_ value: Double) -> String { UsageFormat.money(value, code, symbols: symbols) }

  private var agentMarks: some View {
    HStack(spacing: 5) {
      ForEach(item.agents.prefix(3), id: \.self) { id in AgentMark(id, size: 15) }
    }
  }

  @ViewBuilder private var footer: some View {
    if !online {
      Text("Offline").foregroundStyle(Palette.ink3)
    } else if reading.out {
      Button(action: visit) { Text("Top up", tableName: "Yuyu") }.buttonStyle(QuotaPill(expand: true))
    } else if reading.kind == "key" {
      Button(action: settings) { Text("Replace API key", tableName: "Yuyu") }.buttonStyle(QuotaPill(expand: true))
    } else if reading.kind == "failed" || reading.kind == "unread" {
      retryRow
    } else {
      HStack(spacing: 3) {
        if let left = reading.left {
          Text("\(money(left)) left", tableName: "Yuyu")
            .foregroundStyle(reading.tone == "warn" ? Palette.usageWarn : Palette.ink2)
        } else if item.agents.isEmpty {
          Text("No agents use it yet", tableName: "Yuyu").foregroundStyle(Palette.ink3)
        } else {
          Text("Used by \(item.agents.count) agents", tableName: "Yuyu").foregroundStyle(Palette.ink3)
        }
        Spacer(minLength: 0)
        agentMarks
      }
    }
  }

  private var retryRow: some View {
    let layout = type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
      : AnyLayout(HStackLayout(spacing: 5))
    return layout {
      if reading.kind == "failed" || error {
        VStack(alignment: .leading, spacing: 1) {
          Text("Read failed", tableName: "Yuyu").foregroundStyle(Palette.usageBad)
          if let at = reading.at, at.isFinite, at > 0, reading.old != nil {
            Text("Reading from \(UsageFormat.agoShort(at, now: .now))", tableName: "Yuyu")
              .font(Typography.scaled(12, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      Button {
        Task { await retry() }
      } label: {
        if busy { ProgressView() } else { Text("Retry") }
      }.buttonStyle(QuotaPill()).disabled(busy)
    }
  }

  private func visit() {
    Task {
      guard let id = item.actionProvider.presetId,
        let state = try? await item.host.client.providerPresets(),
        let preset = state.presets.first(where: { $0.id == id }),
        let link = preset.dashboardUrl ?? preset.keyUrl,
        let url = URL(string: link), url.scheme == "https", url.host != nil, url.user == nil, url.password == nil
      else { settings(); return }
      openURL(url)
    }
  }

  private func settings() { selected = item }

  private func retry() async {
    busy = true
    defer { busy = false }
    do {
      _ = try await item.host.client.refreshProviderBalance(item.actionProvider.id)
      await item.host.refreshProviders()
      error = false
    } catch { self.error = true }
  }
}

struct BalanceDestination: ViewModifier {
  @Binding var selected: UsageBalances.Entry?
  @State private var bindings: [String: AgentProvidersConfig]?

  func body(content: Content) -> some View {
    let showingProvider: Binding<Bool> = Binding(get: { selected != nil }, set: { if !$0 { selected = nil } })
    return content.navigationDestination(isPresented: showingProvider) {
      if let item = selected {
        ModelProviderDetailPage(
          host: item.host, provider: item.actionProvider, bindings: $bindings,
          onChanged: { _ in Task { await item.host.refreshProviders() } },
          onRemoved: { _ in Task { await item.host.refreshProviders() } }
        )
        .onAppear { bindings = item.host.agentProviders }
      }
    }
  }
}
