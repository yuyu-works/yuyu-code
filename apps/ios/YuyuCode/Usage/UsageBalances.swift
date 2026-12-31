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
        Text("Model providers").font(.headline).padding(.top, 14)
      } else {
        heading.padding(.vertical, 10)
      }
      recentCost
      providerCards
      unavailable
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      width = $0
    }
  }

  @ViewBuilder private var recentCost: some View {
    if !mixed && title.kind == "metered", let spending,
      let amount = UsageWords.costSummary(spending.month, symbols: symbols)
    {
      Button(action: statistics) {
        HStack {
          Text("Est. cost in the last 30 days", tableName: "Yuyu").font(Typography.facts)
          Spacer(minLength: 4)
          UsageNumber.text(amount, 20).lineLimit(1).minimumScaleFactor(0.6)
          Image(icon: .chevronRight)
        }.padding(16).usageSurface()
      }.buttonStyle(.plain)
    }
  }

  @ViewBuilder private var providerCards: some View {
    if !order.cards.isEmpty {
      let count: Int = type.isAccessibilitySize ? 1 : max(2, Int((width + 10) / 190))
      LazyVGrid(
        columns: Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: count), spacing: 10
      ) {
        ForEach(order.cards, id: \.self) { id in
          if let item = balances.entries[id] { UsageBalanceCard(item: item, blind: false, selected: $selected) }
        }
      }
    }
  }

  @ViewBuilder private var unavailable: some View {
    if !order.none.isEmpty {
      Text("Balance unavailable", tableName: "Yuyu").font(.headline).padding(.top, 10)
      LazyVStack(spacing: 0) {
        ForEach(order.none, id: \.self) { id in
          if let item = balances.entries[id] {
            if id != order.none.first { Divider() }
            UsageBalanceCard(item: item, blind: true, selected: $selected)
          }
        }
      }.padding(.horizontal, 14).usageSurface()
    }
  }

  private var heading: some View {
    VStack(alignment: .leading, spacing: 5) {
      headline.font(Typography.scaled(23, .semibold, relativeTo: .title2)).lineLimit(1).minimumScaleFactor(0.55)
      if !note.isEmpty {
        Text(verbatim: note).font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }.accessibilityElement(children: .combine)
  }

  private var headline: Text {
    switch title.kind {
    case "need":
      return Text("\(UsageNumber.text(String(balances.page.needs), 26)) providers need attention", tableName: "Yuyu")
    case "sum", "keys":
      let items = (title.sums ?? []).map { UsageFormat.money($0.amount, $0.currency, symbols: symbols) }
      return UsageNumber.text(items.joined(separator: " + "), 27)
    case "reading": return Text("Reading…")
    case "failed": return Text("Couldn’t read balance", tableName: "Yuyu")
    case "unlimited": return Text("Unlimited", tableName: "Yuyu")
    default: return Text("Pay as you go", tableName: "Yuyu")
    }
  }

  private var note: String {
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
    return items.joined(separator: " · ")
  }
}

private struct UsageBalanceCard: View {
  let item: UsageBalances.Entry
  let blind: Bool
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
        HStack(spacing: 6) {
          name
          website
        }.frame(minHeight: 48)
      } else {
        VStack(alignment: .leading, spacing: 7) {
          name
          content.frame(maxWidth: .infinity, minHeight: 76, alignment: .leading)
          footer
        }.padding(.horizontal, 14).padding(.vertical, 13)
          .frame(maxWidth: .infinity, minHeight: 164, alignment: .topLeading).usageSurface()
      }
    }
    .font(Typography.scaled(12.5, relativeTo: .footnote))
  }

  private var name: some View {
    Button(action: settings) {
      HStack(spacing: 5) {
        ProviderMark(provider: item.provider, size: 18)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: item.provider.name).font(Typography.scaled(14, .semibold, relativeTo: .body))
          if let host = item.hostLabel {
            Text(verbatim: host).font(Typography.facts).foregroundStyle(Palette.ink3)
          }
        }.lineLimit(1).truncationMode(.middle).minimumScaleFactor(0.7)
        Spacer(minLength: 0)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  @ViewBuilder private var content: some View {
    if reading.kind == "quota", let percent = reading.percent, let limit = reading.limit, let left = reading.left {
      HStack(spacing: 7) {
        let color = reading.out ? Palette.usageBad : reading.tone == "warn" ? Palette.usageWarn : Palette.limitOk
        QuotaRing(progress: Double(percent) / 100, elapsed: 0, ink: color, weight: 5)
          .frame(width: 54, height: 54)
          .overlay { UsageNumber.text(String(percent) + "%", 14).foregroundStyle(color) }
        VStack(alignment: .leading, spacing: 4) {
          Text("Limit \(money(limit))", tableName: "Yuyu")
          Text("\(money(left)) left")
        }.lineLimit(1).minimumScaleFactor(0.6)
      }
    } else if reading.kind == "key" {
      Text("Invalid API key", tableName: "Yuyu").font(.headline).foregroundStyle(Palette.usageBad)
    } else if reading.kind == "unlimited" {
      Text("Unlimited", tableName: "Yuyu").font(.headline)
    } else if reading.kind == "unread" {
      Text("No reading", tableName: "Yuyu").foregroundStyle(Palette.ink3)
    } else {
      VStack(alignment: .leading, spacing: 3) {
        if let amount = reading.amount ?? reading.old {
          UsageNumber.text(money(amount), 27).foregroundStyle(reading.out ? Palette.usageBad : Palette.ink)
            .opacity(reading.kind == "failed" ? 0.4 : 1).lineLimit(1).minimumScaleFactor(0.55)
        }
        if reading.kind == "failed" {
          Text("Couldn’t read balance", tableName: "Yuyu").foregroundStyle(Palette.usageBad)
          if let at = reading.at, reading.old != nil { Text(verbatim: UsageFormat.ago(at, now: .now)) }
        } else if reading.out {
          Text("Messages will fail", tableName: "Yuyu").foregroundStyle(Palette.usageBad)
        } else if let parts = item.provider.balance?.parts, !parts.isEmpty {
          ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
            HStack(spacing: 3) {
              Text(verbatim: label(part)).foregroundStyle(Palette.ink3)
              Spacer(minLength: 0)
              UsageNumber.text(UsageFormat.money(part.amount, part.currency, symbols: symbols), 13)
            }.lineLimit(1).minimumScaleFactor(0.65)
          }
        } else {
          Text("Remaining balance", tableName: "Yuyu").foregroundStyle(Palette.ink3)
        }
      }
    }
  }

  private func label(_ part: ProviderBalancePart) -> String {
    switch part.kind {
    case "granted": String(localized: "Granted", table: "Yuyu")
    case "topped_up": String(localized: "Top-ups", table: "Yuyu")
    default: part.label ?? part.kind
    }
  }

  private func money(_ value: Double) -> String { UsageFormat.money(value, code, symbols: symbols) }

  @ViewBuilder private var footer: some View {
    if !online {
      Text("Offline").foregroundStyle(Palette.ink3)
    } else if reading.out {
      website
    } else if reading.kind == "key" {
      Button(String(localized: "Replace API key", table: "Yuyu"), action: settings)
    } else if reading.kind == "failed" || reading.kind == "unread" {
      HStack {
        Button("Retry") { Task { await retry() } }.disabled(busy)
        if busy { ProgressView() }
        if error { Text("Couldn’t read balance", tableName: "Yuyu").foregroundStyle(Palette.usageBad) }
      }
    } else {
      HStack(spacing: 3) {
        ForEach(item.agents.prefix(3), id: \.self) { id in AgentMark(id, size: 14) }
        Text("Used by \(item.agents.count) agents", tableName: "Yuyu").foregroundStyle(Palette.ink3)
      }.lineLimit(1).minimumScaleFactor(0.65)
    }
  }

  private var website: some View {
    Button {
      Task {
        guard let id = item.actionProvider.presetId,
          let state = try? await item.host.client.providerPresets(),
          let link = state.presets.first(where: { $0.id == id })?.dashboardUrl,
          let url = URL(string: link), url.scheme == "https", url.host != nil, url.user == nil, url.password == nil
        else { settings(); return }
        openURL(url)
      }
    } label: {
      Text(reading.out ? "Top up" : "Check website", tableName: "Yuyu").foregroundStyle(UsageStyle.blue)
    }.disabled(!online)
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
