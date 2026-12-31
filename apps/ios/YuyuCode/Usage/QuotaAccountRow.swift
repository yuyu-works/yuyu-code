import SwiftUI
import YuyuKit

struct QuotaAccountRow: View {
  let card: QuotaCard
  let now: Double
  let displayMode: PlanLimitDisplayMode
  let custom: Bool
  let show: () -> Void
  let retry: () -> Void
  let large: Bool
  let width: CGFloat
  @Environment(\.quotaCurrencySymbols) private var symbols
  @Environment(\.dynamicTypeSize) private var type

  private var narrow: Bool { !large && width < 360 }
  private var tierBelow: Bool { !large && width < 378 }
  private var muted: Bool { card.blocked || card.card.state == .notYet }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button(action: show) {
        VStack(alignment: .leading, spacing: large ? 14 : 12) {
          header
          QuotaRings(card: card, now: now, mode: displayMode, size: large ? 104 : narrow ? 54 : 62)
          if !card.blocked && card.card.failure == nil {
            footer.frame(maxHeight: .infinity, alignment: .bottomLeading)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(.bottom, card.blocked || card.card.failure != nil ? 12 : 0)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint(Text("Show account details", tableName: "Yuyu"))
      if card.blocked {
        QuotaAttention(card: card, compact: true, expand: true)
      } else if let failure = card.card.failure {
        QuotaFailureRow(failure: failure, card: card, now: now, retry: retry, compact: true)
      }
    }
    .font(Typography.scaled(narrow ? 12 : 12.5, relativeTo: .footnote)).foregroundStyle(Palette.ink)
    .multilineTextAlignment(.leading).tracking(narrow ? -0.2 : -0.1)
    .padding(.horizontal, large ? 18 : narrow ? 12 : 14)
    .padding(.top, large ? 16 : narrow ? 12 : 13)
    .padding(.bottom, large ? 14 : narrow ? 12 : 13)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .quotaSurface()
  }

  private var header: some View {
    HStack(spacing: large ? 9 : narrow ? 6 : 7) {
      AgentMark(card.card.agentId, size: large ? 21 : 18)
        .grayscale(muted ? 1 : 0).opacity(muted ? 0.45 : 1)
      Text(verbatim: card.name)
        .font(Typography.scaled(large ? 17 : narrow ? 13.5 : 14.5, .semibold, relativeTo: .body))
        .tracking(large ? -0.35 : narrow ? -0.4 : -0.25)
        .lineLimit(type >= .xxLarge ? nil : 1).truncationMode(.middle)
        .frame(maxWidth: .infinity, alignment: .leading)
      if !tierBelow, let tier = card.card.tier {
        Text(verbatim: tier).font(Typography.scaled(large ? 13 : 12, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
      }
      if custom { Image(icon: .drag).foregroundStyle(Palette.faint) }
    }.frame(minHeight: large ? 24 : 20)
  }

  private var footer: some View {
    let words = card.card.subscription.map { SubscriptionWords($0, now: UsageFormat.date(now)) }
    let label = SubscriptionWords.badge(card.risk, left: words?.left) ?? words?.title
    let date = [tierBelow ? card.card.tier : nil, label].compactMap { $0 }.joined(separator: " · ")
    return VStack(alignment: .leading, spacing: 0) {
      if card.card.state == .reading {
        Text("Reading…", tableName: "Yuyu").frame(minHeight: 17)
      } else if card.card.state == .notYet {
        Text("Not reported yet", tableName: "Yuyu").frame(minHeight: 17)
      } else if !large, let status = card.quotaStatus(now: now, symbols: symbols) {
        Text(verbatim: status).foregroundStyle(statusInk).frame(minHeight: 17)
      }
      if !date.isEmpty {
        if large {
          Rectangle().fill(Palette.line).frame(height: 0.5).padding(.bottom, 12)
          HStack {
            Text(verbatim: date).font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(card.risk == .soon ? Palette.usageWarn : Palette.ink2)
            Spacer(minLength: 4)
            if card.risk == .other, let remaining = words?.remaining {
              Text(verbatim: remaining).font(Typography.scaled(13, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
            }
          }
        } else {
          Text(verbatim: date).foregroundStyle(card.risk == .soon ? Palette.usageWarn : Palette.ink3)
            .frame(minHeight: 17)
        }
      }
      if let balance = card.credits {
        let amount = UsageFormat.balance(balance.amount, balance.currency, symbols: symbols)
        UsageNumber.inline(amount, in: balance.localizedLabel() + " " + amount, narrow ? 12 : 12.5)
      } else if let resets = card.card.resets, resets.count > 0 {
        Text("\(resets.count) resets")
      }
    }
    .foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
  }

  private var statusInk: Color {
    switch card.account.line.kind {
    case "back": Palette.usageBad
    case "early", "covered": Palette.usageWarn
    default: Palette.ink2
    }
  }
}

extension QuotaCard {
  /// Preserve the source group when two windows have the same localized name.
  var statusWindow: QuotaWindow? {
    guard let target = account.lineWindow else { return nil }
    for (source, group) in zip(account.groups, groups) where source.kind != "extra" {
      if let index = source.windows.firstIndex(of: target) { return group.windows[index] }
    }
    return nil
  }

  func quotaStatus(now: Double, symbols: UsageCurrencySymbols = .init()) -> String? {
    let line = account.line
    guard line.window != nil else { return nil }
    if let at = line.at {
      let time = UsageFormat.left(max(0, at - now))
      switch line.kind {
      case "early": return String(localized: "Est. runs out in \(time)")
      case "back": return String(localized: "Back in \(time)")
      case "reset": return String(localized: "Resets in \(time)")
      default: break
      }
    }
    guard let window = statusWindow else { return nil }
    return QuotaWindowRow.status(window, now: now, symbols: symbols)
  }
}

struct QuotaPill: ButtonStyle {
  var expand = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote)).foregroundStyle(Palette.ink)
      .tracking(-0.15).multilineTextAlignment(.center)
      .padding(.horizontal, 15).padding(.vertical, 4)
      .frame(maxWidth: expand ? .infinity : nil, minHeight: 34)
      .background(Palette.lineSubtle, in: RoundedRectangle(cornerRadius: 17))
      .opacity(configuration.isPressed ? 0.6 : 1)
  }
}

struct QuotaAttention: View {
  let card: QuotaCard
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize
  var compact = false
  var expand = false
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
      if card.risk == .login, let place = card.card.expired, let host = app.host(place.hostId),
        let item = host.agents.first(where: { $0.id == place.agentId })
      {
        if compact {
          signInButton(item, host: host).buttonStyle(QuotaPill(expand: expand))
        } else {
          signInButton(item, host: host).buttonStyle(.primary(.small, pill: true))
        }
      } else if compact, let url = SubscriptionWebsite.url(for: card.card.agentId) {
        Link(destination: url) { Text("Open website", tableName: "Yuyu") }.buttonStyle(QuotaPill(expand: expand))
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
    .disabled(!host.state.isConnected)
    .drawer(isPresented: $signingIn) { AgentSignInDrawer(host: host, agent: item) }
  }
}
