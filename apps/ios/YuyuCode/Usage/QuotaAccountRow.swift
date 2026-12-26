import SwiftUI
import YuyuKit

struct QuotaAccountRow: View {
  let card: QuotaCard
  let now: Double
  let displayMode: PlanLimitDisplayMode
  let custom: Bool
  let show: () -> Void
  let retry: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.quotaCurrencySymbols) private var symbols

  private var words: SubscriptionWords? {
    card.card.subscription.map { SubscriptionWords($0, now: UsageFormat.date(now)) }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button(action: show) {
        VStack(alignment: .leading, spacing: 8) {
          heading
          if !card.blocked {
            readings.padding(.leading, typeSize.isAccessibilitySize ? 0 : 32)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint(Text("Show account details", tableName: "Yuyu"))
      if card.risk != .other {
        QuotaAttention(card: card)
      }
      if !card.blocked, let failure = card.card.failure {
        QuotaFailureRow(failure: failure, card: card, now: now, retry: retry)
      }
    }
    .font(.footnote).foregroundStyle(Palette.ink).multilineTextAlignment(.leading)
    .padding(.vertical, 13)
  }

  private var heading: some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5))
      : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
    return layout {
      HStack(alignment: .top, spacing: 10) {
        AgentMark(card.card.agentId, size: 22)
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(verbatim: card.name).contentTransition(.opacity).font(.callout.weight(.semibold))
            if let tier = card.card.tier { KindTag(Text(verbatim: tier)) }
          }
          Text(verbatim: card.card.hostNames.joined(separator: " · ")).foregroundStyle(Palette.ink3)
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
      HStack(alignment: .top, spacing: 6) {
        VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
          if let badge = SubscriptionWords.badge(card.risk, left: words?.left) {
            SubscriptionBadge(text: badge, stopped: card.risk == .stopped)
            if let stopped = words?.plan.stopped {
              Text("Detected \(UsageFormat.day(stopped.at))", tableName: "Yuyu").foregroundStyle(Palette.ink3)
            } else if let words, card.risk == .soon {
              Text(verbatim: words.date).foregroundStyle(Palette.ink3)
            }
          } else if let words {
            Text(verbatim: words.title).foregroundStyle(words.plan.date == nil ? Palette.primaryInk : Palette.ink)
            if let asOf = words.plan.date?.asOf {
              Text("As of \(SubscriptionWords.display(asOf))", tableName: "Yuyu").foregroundStyle(Palette.ink3)
            } else if words.plan.date?.source == "user" {
              Text(verbatim: [words.source, words.remaining].compactMap { $0 }.joined(separator: " · "))
                .foregroundStyle(Palette.ink3)
            } else if let remaining = words.remaining {
              Text(verbatim: remaining).foregroundStyle(Palette.ink3)
            } else if words.plan.date == nil {
              Text(verbatim: words.source).foregroundStyle(Palette.ink3)
            }
          }
        }
        Image(icon: custom ? .drag : .chevronRight).foregroundStyle(Palette.faint).accessibilityHidden(true)
      }
    }
  }

  private func share(_ window: QuotaWindow) -> String {
    "\(displayMode.shownPercent(usedPercent: window.percent, reached: window.reached))%"
  }

  @ViewBuilder private var readings: some View {
    if card.card.state == .reading, card.windows.isEmpty {
      Text("Reading…")
      QuotaPulses()
    } else if card.card.state == .notYet {
      Text("No plan usage reported yet. It will appear after this agent sends its next request.")
        .foregroundStyle(Palette.ink3)
    } else {
      VStack(alignment: .leading, spacing: 8) {
        if let first = card.groups.first {
          if card.groups.count > 1 || first.kind != .plan {
            Text(verbatim: QuotaCardView.name(first.kind)).foregroundStyle(Palette.ink3)
          }
          let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 16))
          layout {
            ForEach(first.windows.prefix(2)) { window in
              VStack(alignment: .leading, spacing: 5) {
                HStack {
                  Text(verbatim: QuotaWindowRow.name(window.limit))
                  Spacer(minLength: 2)
                  Text(verbatim: share(window)).fontWeight(.semibold)
                }
                QuotaBar(window: window, left: displayMode.showsRemaining)
                Text(verbatim: QuotaWindowRow.status(window, now: now, symbols: symbols))
                  .foregroundStyle(
                    window.tone == .bad ? Palette.usageBad : window.tone == .warn ? Palette.usageWarn : Palette.ink3)
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
          }
        }
        ForEach(Array(card.groups.enumerated()), id: \.offset) { index, group in
          let others = group.windows.dropFirst(index == 0 ? 2 : 0)
          if !others.isEmpty {
            let amounts = others.map { QuotaWindowRow.name($0.limit) + " " + share($0) }
            Text(verbatim: ([QuotaCardView.name(group.kind)] + amounts).joined(separator: "  "))
          }
        }
      }.monospacedDigit().opacity(card.card.state == .failed ? 0.42 : 1)
    }
    if let resets = card.card.resets {
      if resets.count > 0 { Text("\(resets.count) resets") }
      if let at = resets.each?.compactMap(\.until).min() {
        Text("Earliest expires \(UsageFormat.monthDayTime(at))")
      } else if let error = resets.error {
        Text(verbatim: QuotaCardView.resetsError(error))
      }
    }
    ForEach(Array(card.shownBalances(now: now).enumerated()), id: \.offset) { _, balance in
      Text(
        verbatim: balance.localizedLabel() + " "
          + UsageFormat.balance(balance.amount, balance.currency, symbols: symbols))
    }
    if card.windows.contains(where: \.covered) { Text("Used-up windows draw from credits first") }
  }
}

private struct QuotaAttention: View {
  let card: QuotaCard
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var signingIn = false

  var body: some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
      : AnyLayout(HStackLayout(spacing: 12))
    layout {
      Group {
        switch card.risk {
        case .login: Text("Sign-in expired; sign in again")
        case .soon: Text("New sessions can’t start after that.", tableName: "Yuyu")
        case .stopped: Text("Not renewed or payment failed. New sessions can’t start.", tableName: "Yuyu")
        case .other: EmptyView()
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
      if card.risk == .login, let place = card.card.expired, let host = app.host(place.hostId),
        let item = host.agents.first(where: { $0.id == place.agentId })
      {
        signInButton(item, host: host)
      } else {
        SubscriptionWebsite(agentId: card.card.agentId).buttonStyle(.bordered)
      }
    }.font(.footnote).foregroundStyle(Palette.ink2)
  }

  private func signInButton(_ original: AgentStatus, host: HostModel) -> some View {
    var item = original
    if card.card.namesHidden { item.name = card.name }
    return Button {
      signingIn = true
    } label: {
      Text("Sign in again", tableName: "Yuyu")
    }
    .buttonStyle(.primary(.small)).disabled(!host.state.isConnected)
    .drawer(isPresented: $signingIn) { AgentSignInDrawer(host: host, agent: item) }
  }
}

struct QuotaAccountDrawer: View {
  let card: QuotaCard
  let now: Double
  let displayMode: PlanLimitDisplayMode
  let retry: () -> Void
  let statistics: () -> Void
  let settings: (String, String) -> Void
  @Environment(AppModel.self) private var app
  @State private var spending: QuotaCard?
  @State private var result: String?

  private var place: PlanCard.Place? {
    card.card.places.first { $0.subscription?.stopped != nil } ?? card.card.expired
      ?? card.card.places.first { $0.subscription != nil } ?? card.card.places.first
  }

  private func manage() {
    if let place { settings(place.hostId, place.agentId) }
  }

  var body: some View {
    VStack(spacing: 0) {
      UsageDrawerHead(title: Text(verbatim: card.name)) {
        Button(action: retry) { Image(systemName: "arrow.clockwise") }.accessibilityLabel(Text("Refresh"))
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack {
            AgentMark(card.card.agentId, size: 22)
            Text(verbatim: ([card.card.email].compactMap { $0 } + card.card.hostNames).joined(separator: " · "))
              .font(.footnote).foregroundStyle(Palette.ink3)
            if let tier = card.card.tier { KindTag(Text(verbatim: tier)) }
          }
          if card.risk == .login {
            QuotaAttention(card: card)
          } else if let plan = card.card.subscription, let place, let host = app.host(place.hostId),
            let agent = host.agents.first(where: { $0.id == place.agentId && $0.subscription != nil })
          {
            SubscriptionSection(host: host, agent: agent, plan: plan, changeAccount: manage)
              .id(agent.accountIdentity).padding(14)
              .background(Palette.card, in: RoundedRectangle(cornerRadius: 18))
          }
          if !card.blocked || card.card.readAt != nil || card.card.resets != nil || !card.card.balances.isEmpty {
            QuotaCardView(
              card: card, now: now, displayMode: displayMode, place: "", custom: false, opened: .constant(nil),
              open: statistics, retry: retry, spend: { spending = card }, detailed: true)
          }
          if let result { Text(verbatim: result).font(.footnote) }
          VStack(alignment: .leading) {
            Button(action: statistics) {
              Label {
                Text("View usage for this account", tableName: "Yuyu")
              } icon: {
                Image(systemName: "chart.xyaxis.line")
              }
              .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading).contentShape(Rectangle())
            }
            Divider()
            Button(action: manage) {
              Label {
                Text("Account settings", tableName: "Yuyu")
              } icon: {
                Image(icon: .settings)
              }
              .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading).contentShape(Rectangle())
            }
          }.buttonStyle(.plain).padding(14).background(Palette.card, in: RoundedRectangle(cornerRadius: 18))
        }.padding(16)
      }
    }
    .drawerHeight(.half(690))
    .drawer(item: $spending) { item in UsageResetDrawer(card: item) { result = $0 } }
  }
}
