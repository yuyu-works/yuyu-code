import SwiftUI
import YuyuKit

extension View {
  func sessionCardList() -> some View {
    listStyle(.plain)
      .environment(\.defaultMinListRowHeight, 1)
      .environment(\.defaultMinListHeaderHeight, 0)
      .listSectionSpacing(0)
      .scrollContentBackground(.hidden)
      .background {
        ZStack {
          Palette.desk
          ThemeBackgroundLayer(region: .window)
        }.ignoresSafeArea()
      }
      .scrollDismissesKeyboard(.immediately)
      .contentMargins(.top, 0, for: .scrollContent)
  }
}

extension HomeProjectSessionGroup.Kind {
  var sectionTitle: Text {
    switch self {
    case .pinned: Text("Pinned")
    case .today: Text("Today")
    case .yesterday: Text("Yesterday")
    case .thisWeek: Text("Earlier this week")
    case .month(let date):
      Calendar.current.isDate(date, equalTo: .now, toGranularity: .year)
        ? Text(date, format: .dateTime.month(.wide)) : Text(date, format: .dateTime.month(.wide).year())
    case .all: Text("Sessions")
    }
  }

  var startsClosed: Bool {
    switch self {
    case .thisWeek, .month: true
    default: false
    }
  }
}

/// Adjacent collapsed sections share a single card. Opening one separates the two runs.
struct SessionListFold {
  let open: Bool
  let joinedAbove: Bool
  let joinedBelow: Bool
  let toggle: () -> Void

  static func groups<Key: Hashable>(_ keys: [Key], expanded: Binding<Set<Key>>) -> [Key: Self] {
    groups(keys, opened: expanded.wrappedValue) { key in
      expanded.wrappedValue.formSymmetricDifference([key])
    }
  }

  static func groups<Key: Hashable>(
    _ keys: [Key], opened: Set<Key>, toggle: @escaping (Key) -> Void
  ) -> [Key: Self] {
    var result: [Key: Self] = [:]
    for (index, key) in keys.enumerated() {
      result[key] = Self(
        open: opened.contains(key),
        joinedAbove: index > 0 && !opened.contains(keys[index - 1]),
        joinedBelow: index + 1 < keys.count && !opened.contains(keys[index + 1])
      ) {
        toggle(key)
      }
    }
    return result
  }
}

/// A plain List pins the header as the cards scroll underneath. Older groups start as a single row.
struct SessionListSection<Rows: View>: View {
  let title: Text
  let count: Int
  var fold: SessionListFold?
  @ViewBuilder let rows: () -> Rows

  var body: some View {
    if count > 0 {
      if let fold, !fold.open {
        Button(action: fold.toggle) {
          heading
            .padding(.horizontal, 17).frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeTitlePressStyle(open: false))
        .accessibilityHint("Double-tap to expand")
        .homeTitleSurface(dim: false, open: false, joinedAbove: fold.joinedAbove, joinedBelow: fold.joinedBelow)
        .homeCardInsets(bottom: fold.joinedBelow ? 0 : 8)
        .plainRow()
      } else {
        Section {
          rows()
        } header: {
          Group {
            if let fold {
              Button(action: fold.toggle) { heading }
                .buttonStyle(.plain)
                .accessibilityHint("Double-tap to collapse")
            } else {
              heading
            }
          }
          .padding(.horizontal, 20)
          .padding(.top, 16).padding(.bottom, 8)
          .background(Palette.desk)
          .textCase(nil)
          .listRowInsets(EdgeInsets())
        }
        .listSectionSeparator(.hidden)
      }
    }
  }

  private var heading: some View {
    let closed = fold?.open == false
    return HStack(spacing: 7) {
      title.font(Typography.scaled(closed ? 16 : 15, .semibold, relativeTo: .subheadline))
        .foregroundStyle(closed ? Palette.ink : Palette.ink2)
      Text(count, format: .number)
        .font(Typography.scaled(15, relativeTo: .subheadline)).foregroundStyle(Palette.ink3).monospacedDigit()
      Spacer(minLength: 0)
      if let fold { HomeDisclosure(open: fold.open) }
    }
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }
}

struct SessionListSearch: View {
  /// Space below the search field when a card sits directly beneath it instead of a section header.
  static let cardGap: CGFloat = 10

  @Binding var query: String
  let prompt: Text
  var beforeCard = false
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 8) {
      Image(icon: .search).font(Typography.icon(17)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
      TextField(text: $query) { prompt.foregroundStyle(Palette.ink3) }
        .font(Typography.scaled(16, relativeTo: .callout))
        .foregroundStyle(Palette.ink)
        .submitLabel(.search)
        .focused($focused)
        .autocorrectionDisabled()
      if !query.isEmpty {
        Button {
          query = ""
        } label: {
          Image(icon: .xCircle).font(Typography.icon(17)).foregroundStyle(Palette.ink3)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear")
      }
    }
    .padding(.leading, 13).padding(.trailing, query.isEmpty ? 13 : 0)
    .frame(minHeight: 44)
    .hairlineCard(radius: 14)
    .contentShape(Rectangle())
    .onTapGesture { focused = true }
    .padding(.horizontal, 12)
    .padding(.bottom, beforeCard ? Self.cardGap : 0)
    .plainRow()
  }
}

struct SessionListBar: View {
  let title: Text
  let agent: String?
  let enabled: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        if let agent { AgentMark(agent, size: 21).accessibilityHidden(true) }
        title
          .font(Typography.scaled(16, relativeTo: .callout))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 8)
        Image(icon: .newSession).font(Typography.icon(19)).foregroundStyle(Palette.ink2)
      }
      .padding(.horizontal, 18)
      .frame(minHeight: 54)
      .contentShape(Capsule())
      .yuyuGlass(in: Capsule(), interactive: true, fallback: .tray)
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
    .opacity(enabled ? 1 : 0.5)
    .padding(.horizontal, 20)
    .padding(.bottom, 4)
  }
}

struct SessionListOffline: View {
  let host: HostModel

  var body: some View {
    Text("\(host.displayName) is offline · Read-only until reconnected")
      .font(Typography.facts).foregroundStyle(Palette.ink2)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 20).padding(.vertical, 8).plainRow()
  }
}

/// Let a cached session open offline without offering actions that need the computer.
struct SessionListNode: View {
  let node: HomeNode
  let run: RunLine?
  var project: String?
  var showsBotAvatar = true
  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  private var selected: Bool {
    guard splitCanDockColumns else { return false }
    switch node.kind {
    case .session(let summary):
      let ref = SessionRef(hostId: node.host.id, sessionId: summary.id)
      return app.selection == ref || app.paths[.home]?.first == .session(ref)
    case .task(let task):
      return app.selection == nil && app.paths[.home]?.first == .task(TaskRef(hostId: node.host.id, taskId: task.id))
    }
  }

  var body: some View {
    if node.host.state.isConnected {
      if !showsBotAvatar, let session = node.session {
        HomeSessionRow(host: node.host, summary: session, hasKids: !node.children.isEmpty, ownsButtons: true) {
          HomeFamilyCard(node: dispatchLabel(session), run: run, pinned: false, computer: project, selected: selected)
        }
        .dustAnchor(key: DustKey.session(hostId: node.host.id, sessionId: session.id), background: Palette.app)
        .homeCardInsets().plainRow()
      } else {
        HomeNodeRow(node: node, run: run, computer: project, selected: selected)
      }
    } else {
      Button {
        switch node.kind {
        case .session(let summary):
          app.open(SessionRef(hostId: node.host.id, sessionId: summary.id), regular: splitCanDockColumns)
        case .task(let task):
          app.open(TaskRef(hostId: node.host.id, taskId: task.id))
        }
      } label: {
        let status = HomeCardStatus(node: node, run: run)
        HomeCard(
          mark: showsBotAvatar ? node.cardMark(in: app) : .agent(node.cardAgent(in: app)),
          title: Text(verbatim: node.title),
          detail: HomeCardStatus.joined([status.detail, project.map { Text(verbatim: $0) }]),
          end: status.end, unread: status.unread, selected: selected, dim: true)
      }
      .buttonStyle(HomeCardPressStyle())
      .homeCardInsets().plainRow()
    }
  }

  /// The page already names the Bot. Keep the original session for menus and swipe actions.
  private func dispatchLabel(_ session: SessionSummary) -> HomeNode {
    var label = session
    label.agentId = node.cardAgent(in: app) ?? session.agentId
    label.bot = nil
    var card = HomeNode(host: node.host, kind: .session(label), children: node.children, subagents: node.subagents)
    card.overviewRunning = node.overviewRunning
    return card
  }
}

/// What has left a list, such as its archived sessions, a tap away at its end.
struct SessionListMore: View {
  let icon: ImageResource
  let title: Text
  let count: Int
  /// Keeps its distance from the list; the second of two does not.
  var apart = true
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(icon: icon).font(Typography.icon(18)).foregroundStyle(Palette.iconInk).frame(width: 30)
        title.font(Typography.body).foregroundStyle(Palette.ink)
        Spacer(minLength: 8)
        Text(count, format: .number).font(Typography.facts).foregroundStyle(Palette.ink3).monospacedDigit()
        Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(.tertiary)
      }
      .padding(.leading, 17).padding(.trailing, 15)
      .frame(minHeight: 54)
      .homeCardSurface()
      .contentShape(Rectangle())
    }
    .buttonStyle(HomeCardPressStyle())
    .homeCardInsets()
    .padding(.top, apart ? 10 : 0)
  }
}
