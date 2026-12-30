import YuyuKit
import SwiftUI

/// Where the request bar goes: the tab bar's own accessory on iOS 26.1 and later, which can be
/// turned off while nothing waits; above the tab bar on each tab root before that.
enum RequestBarPlace {
  static var inTabBar: Bool {
    if #available(iOS 26.1, *) { true } else { false }
  }
}

/// What the request bar says: whose requests wait, how many and their names; in the tab bar's row,
/// the count alone. Non-blocking messages live in Inbox.
struct RequestBarLabel: View {
  let items: [NeedItem]
  /// Squeezed into the tab bar's row once the tab bar is minimized.
  var inline = false
  /// How many times their size the words grow at most, where the bar cannot grow with them.
  var largest: CGFloat?
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let teamWaiting = app.teams.waiting
    let waitingCount = items.count + teamWaiting.count
    HStack(spacing: 10) {
      if !items.isEmpty {
        HStack(spacing: -7) {
          ForEach(faces) { item in
            NeedMark(item: item, bot: item.bot(in: app), size: 17, bare: true)
              .frame(width: 25, height: 25)
              .background(Palette.card, in: Circle())
              .overlay(Circle().strokeBorder(Palette.line, lineWidth: 0.5))
          }
        }
      } else if !teamWaiting.isEmpty {
        Image(icon: .users).font(Typography.icon(17)).foregroundStyle(Palette.ink2)
      }
      VStack(alignment: .leading, spacing: 0) {
        Text("\(waitingCount) need you")
          .foregroundStyle(Palette.att)
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline, largest: largest))
        // The bar's height is the system's, so the largest text sizes keep the count alone.
        if !inline, !type.isAccessibilitySize {
          second.font(Typography.scaled(12, relativeTo: .caption, largest: largest)).foregroundStyle(Palette.ink3)
        }
      }
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
      if !inline {
        Image(icon: items.isEmpty ? .chevronRight : .chevronUp).font(Typography.icon(13)).foregroundStyle(Palette.faint)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityHint(Text("Shows the requests"))
  }

  /// Up to three of those who ask, each once.
  private var faces: [NeedItem] {
    var seen: Set<String> = []
    return Array(
      items.filter { item in
        let key =
          item.bot(in: app).map { "\($0.ref.hostId)/\($0.ref.botId)" } ?? item.agentIds.first ?? item.id
        return seen.insert(key).inserted
      }.prefix(3))
  }

  private var second: Text {
    let teamWaiting = app.teams.waiting
    if items.isEmpty, let first = teamWaiting.first, teamWaiting.count == 1 {
      return Text(verbatim: "\(first.team.title) · \(first.team.task(for: first.device))")
    }
    if let item = items.first, items.count == 1, teamWaiting.isEmpty {
      return Text(
        "\(Text(verbatim: item.name(in: app))) · \(item.line(app.requests.asks, view: app.requests.view(item), mono: 11.5, largest: largest))"
      )
    }
    return Text(verbatim: names(", "))
  }

  /// Who asks, each once; another Bot by its own name where its job asks in a Bot's chat.
  private func names(_ separator: String) -> String {
    var seen: Set<String> = []
    let all = items.map { $0.askerName(app.requests.asks) ?? $0.name(in: app) } + app.teams.waiting.map(\.team.title)
    return all
      .filter { seen.insert($0).inserted }
      .joined(separator: separator)
  }
}

extension AppModel {
  /// Whether the floating request bar shows: hidden on the Overview/Inbox tab to avoid duplication,
  /// and shown elsewhere for pending requests and team tasks.
  fileprivate var barShows: Bool {
    section != .inbox && (requests.digest(in: self).any || !teams.waiting.isEmpty)
  }

  /// Whether the tab bar's bottom accessory slot is active (Overview/Inbox switcher/batch bar, or RequestBar).
  fileprivate var bottomAccessoryShows: Bool {
    section == .inbox || barShows
  }

  fileprivate func openBar(_ items: [NeedItem]) {
    if !items.isEmpty {
      openNeeds()
    } else if !teams.waiting.isEmpty {
      section = .inbox
      overviewStore.side = .inbox
    }
  }
}

/// The request bar on glass; a tap opens the drawer that answers them.
struct RequestBarButton: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let items = app.requests.standing(in: app)
    let shape = Capsule()
    Button {
      app.openBar(items)
    } label: {
      RequestBarLabel(items: items)
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .contentShape(shape)
    }
    .buttonStyle(.plain)
    .yuyuGlass(in: shape, interactive: true, fallback: .tray)
  }
}

/// The request bar over the bottom of a tab's root while something waits, where the tab bar has no
/// accessory to hold it. It covers the list rather than moving it.
private struct RequestBarInset: ViewModifier {
  let on: Bool
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    let showOverviewBar = on && app.section == .inbox
    let showRequests = on && app.barShows
    content
      .safeAreaInset(edge: .bottom, spacing: 0) {
        VStack(spacing: 0) {
          if showOverviewBar {
            OverviewBottomAccessoryButton()
              .frame(maxWidth: 560)
              .padding(.horizontal, 12)
              .padding(.bottom, 8)
              .frame(maxWidth: .infinity)
          } else if showRequests {
            RequestBarButton()
              .frame(maxWidth: 560)
              .padding(.horizontal, 8)
              .padding(.bottom, 8)
              .frame(maxWidth: .infinity)
              .transition(.move(edge: .bottom).combined(with: .opacity))
          }
        }
        .animation(.snappy, value: showRequests)
      }
      .ignoresSafeArea(.keyboard, edges: .bottom)
  }
}

/// The request bar (or Overview/Inbox switch & batch toolbar on the Overview tab) in the tab bar's
/// accessory on iOS 26.1+.
private struct RequestBarAccessory: ViewModifier {
  let on: Bool
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    if #available(iOS 26.1, *) {
      // Because `NavigationStack` wraps `TabView`, pushed screens already cover the tab bar and
      // its accessory. Keeping the accessory enabled lets it slide back with the Tab Dock from
      // frame 0 during interactive swipe-back instead of snapping in on release.
      let shown = on && app.bottomAccessoryShows
      content.tabViewBottomAccessory(isEnabled: shown) { AccessoryRequestBar() }
    } else {
      content
    }
  }
}

/// The accessory's content: Overview/Inbox switch (or Edit Mode batch bar) on the Overview tab,
/// or the floating request bar on other tabs.
@available(iOS 26.0, *)
private struct AccessoryRequestBar: View {
  @Environment(AppModel.self) private var app
  @Environment(\.tabViewBottomAccessoryPlacement) private var placement

  var body: some View {
    let inline = placement == .inline
    if app.section == .inbox {
      OverviewBottomAccessory(inline: inline)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      let items = app.requests.standing(in: app)
      Button {
        app.openBar(items)
      } label: {
        RequestBarLabel(items: items, inline: inline, largest: 1.15)
          .padding(.horizontal, inline ? 10 : 14)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
  }
}

extension View {
  /// The request bar over the bottom of this tab root; `on` is false where the tab bar holds it.
  func requestBarInset(_ on: Bool = true) -> some View {
    modifier(RequestBarInset(on: on))
  }

  /// The request bar in this tab view's bottom accessory, where the system has one that turns off.
  func requestBarAccessory(_ on: Bool = true) -> some View {
    modifier(RequestBarAccessory(on: on))
  }
}
