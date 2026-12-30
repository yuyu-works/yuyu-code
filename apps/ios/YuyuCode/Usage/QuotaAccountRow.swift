import SwiftUI
import YuyuKit

struct QuotaAttention: View {
  let card: QuotaCard
  var compact = false
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var signingIn = false

  var body: some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
      : AnyLayout(HStackLayout(spacing: 12))
    layout {
      if !compact {
        Group {
          switch card.risk {
          case .login: Text("Sign-in expired. Plan and quota unavailable.", tableName: "Yuyu")
          case .soon: Text("New sessions can’t start after that.", tableName: "Yuyu")
          case .stopped: Text("Not renewed or payment failed. New sessions can’t start.", tableName: "Yuyu")
          case .other: EmptyView()
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      if card.risk == .login, let place = card.card.expired ?? card.card.places.first,
        let host = app.host(place.hostId),
        let item = host.agents.first(where: { $0.id == place.agentId })
      {
        signInButton(item, host: host)
      } else if compact, let url = SubscriptionWebsite.url(for: card.card.agentId), card.risk != .login {
        Link(destination: url) { Text("Open website", tableName: "Yuyu") }.buttonStyle(.secondary(.small, pill: true))
      } else if compact {
        Button {
          app.open(.manage(card.card.hostId, .agent(card.card.agentId)))
        } label: {
          Text("Account settings", tableName: "Yuyu")
        }.buttonStyle(.secondary(.small, pill: true))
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
