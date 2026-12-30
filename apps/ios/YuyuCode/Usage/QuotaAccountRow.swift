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
    VStack(alignment: .leading, spacing: 10) {
      Button(action: show) {
        VStack(alignment: .leading, spacing: 10) {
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
        QuotaAttention(card: card).padding(.leading, typeSize.isAccessibilitySize ? 0 : 32)
      }
      if !card.blocked, let failure = card.card.failure {
        QuotaFailureRow(failure: failure, card: card, now: now, retry: retry)
      }
    }
    .font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink).multilineTextAlignment(.leading)
    .padding(.vertical, 10)
  }

  private var heading: some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5))
      : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
    return layout {
      HStack(alignment: .top, spacing: 10) {
        AgentMark(card.card.agentId, size: 22)
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 6) {
            Text(verbatim: card.heading).contentTransition(.opacity).font(
              Typography.scaled(16, .semibold, relativeTo: .callout)
            ).tracking(-0.3).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            if let tier = card.card.tier { KindTag(Text(verbatim: tier)) }
          }.frame(minHeight: 22)
          Text(verbatim: card.card.hostNames.joined(separator: " · ")).foregroundStyle(Palette.ink3)
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
      HStack(alignment: .top, spacing: 6) {
        VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 1) {
          if let badge = SubscriptionWords.badge(card.risk, left: words?.left) {
            SubscriptionBadge(text: badge, stopped: card.risk == .stopped)
            if let stopped = words?.plan.stopped {
              let day =
                Calendar.current.isDateInYesterday(UsageFormat.date(stopped.at))
                ? String(localized: "yesterday") : UsageFormat.day(stopped.at)
              Text("Detected \(day)", tableName: "Yuyu").foregroundStyle(Palette.ink3)
            } else if let words, card.risk == .soon {
              Text(verbatim: words.date).foregroundStyle(Palette.ink3)
            }
          } else if let words {
            Text(verbatim: words.title).font(Typography.scaled(13.5, relativeTo: .footnote)).frame(minHeight: 22)
              .foregroundStyle(words.plan.date == nil ? Palette.primaryInk : Palette.ink)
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
        Image(icon: custom ? .drag : .chevronRight).font(Typography.icon(12)).frame(height: 22).foregroundStyle(
          Palette.faint
        ).accessibilityHidden(true)
      }.layoutPriority(1)
    }
  }

  private func share(_ window: QuotaWindow) -> String {
    "\(displayMode.shownPercent(usedPercent: window.percent, reached: window.reached))%"
  }

  private func otherGroupLine(_ kind: QuotaGroup.Kind, windows: some Sequence<QuotaWindow>) -> AttributedString {
    var line = AttributedString(QuotaCardView.name(kind))
    for window in windows {
      line += AttributedString("  \(QuotaWindowRow.name(window.limit)) ")
      var value = AttributedString(share(window))
      if window.tone == .bad {
        value.foregroundColor = Palette.usageBad
      } else if window.tone == .warn {
        value.foregroundColor = Palette.usageWarn
      }
      line += value
    }
    return line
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
                  Text(verbatim: share(window)).font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
                }
                QuotaBar(window: window, left: displayMode.showsRemaining)
                Text(verbatim: QuotaWindowRow.status(window, now: now, symbols: symbols))
                  .font(Typography.scaled(12.5, relativeTo: .caption))
                  .foregroundStyle(
                    window.tone == .bad ? Palette.usageBad : window.tone == .warn ? Palette.usageWarn : Palette.ink3)
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
          }
        }
        ForEach(Array(card.groups.enumerated()), id: \.offset) { index, group in
          let others = group.windows.dropFirst(index == 0 ? 2 : 0)
          if !others.isEmpty {
            Text(otherGroupLine(group.kind, windows: others))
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
        case .login: Text("Sign-in expired. Plan and quota unavailable.", tableName: "Yuyu")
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
        SubscriptionWebsite(agentId: card.card.agentId).buttonStyle(.secondary(.small, pill: true))
      }
    }.font(Typography.scaled(13.5, relativeTo: .footnote)).lineSpacing(2).foregroundStyle(Palette.ink2)
  }

  private func signInButton(_ original: AgentStatus, host: HostModel) -> some View {
    var item = original
    if card.card.namesHidden { item.name = card.name }
    return Button {
      signingIn = true
    } label: {
      Text("Sign in again", tableName: "Yuyu")
    }
    .buttonStyle(.primary(.small, pill: true)).disabled(!host.state.isConnected)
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

  private var heading: some View {
    HStack(spacing: 6) {
      GlassButton(.close, label: "Close", action: putAway)
      VStack(spacing: 2) {
        HStack(spacing: 7) {
          AgentMark(card.card.agentId, size: 20)
          Text(verbatim: card.heading)
            .font(Typography.scaled(17, .semibold, relativeTo: .headline))
            .lineLimit(2).truncationMode(.middle)
          if let tier = card.card.tier { KindTag(Text(verbatim: tier)) }
        }
        Text(verbatim: ([card.card.email].compactMap { $0 } + card.card.hostNames).joined(separator: " · "))
          .font(Typography.scaled(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink3)
          .lineLimit(2).truncationMode(.middle)
      }
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      GlassButton(.refresh, label: "Refresh", action: retry)
    }.padding(.horizontal, 16).padding(.top, 18).padding(.bottom, 10)
  }

  private func link(_ icon: ImageResource, _ title: Text, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(icon: icon).font(Typography.icon(20)).foregroundStyle(Palette.iconInk).accessibilityHidden(true)
        title.font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.ink)
        Spacer(minLength: 0)
        Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      }
      .padding(.vertical, 9).frame(minHeight: 50).contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  var body: some View {
    VStack(spacing: 0) {
      heading
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if card.risk == .login {
            QuotaAttention(card: card)
          } else if let plan = card.card.subscription, let place, let host = app.host(place.hostId),
            let agent = host.agents.first(where: { $0.id == place.agentId && $0.subscription != nil })
          {
            SubscriptionSection(host: host, agent: agent, plan: plan, inDrawer: true, changeAccount: manage)
              .id(agent.accountIdentity).padding(.horizontal, 14)
              .background(Palette.card).clipShape(RoundedRectangle(cornerRadius: 18))
          }
          if !card.blocked || card.card.readAt != nil || card.card.resets != nil || !card.card.balances.isEmpty {
            QuotaCardView(
              card: card, now: now, displayMode: displayMode, place: "", custom: false, opened: .constant(nil),
              open: statistics, retry: retry, spend: { spending = card }, detailed: true)
          }
          if let result { Text(verbatim: result).font(Typography.scaled(13, relativeTo: .footnote)) }
          VStack(spacing: 0) {
            link(.chartLine, Text("View usage for this account", tableName: "Yuyu"), action: statistics)
            Divider().padding(.leading, 32)
            link(.settings, Text("Account settings", tableName: "Yuyu"), action: manage)
          }.padding(.horizontal, 14).background(Palette.card, in: RoundedRectangle(cornerRadius: 18))
        }.padding(.horizontal, 16).padding(.bottom, 16)
      }
    }
    .drawerHeight(.half(card.risk == .stopped ? 474 : 690, tall: 900))
    .drawer(item: $spending) { item in UsageResetDrawer(card: item) { result = $0 } }
  }
}
