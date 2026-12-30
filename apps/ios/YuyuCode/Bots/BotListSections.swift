import SwiftUI
import YuyuKit

nonisolated enum BotListGroup: Hashable, Sendable {
  nonisolated struct SectionKey: Hashable, Sendable {
    let host: String
    let path: String?
    let name: String
  }

  case main, waiting, running, day(HomeProjectSessionGroup.Kind), project(SectionKey)
}

extension BotListGroup {
  var title: Text {
    switch self {
    case .main: Text("Main chat")
    case .waiting: Text("Needs you").foregroundStyle(Palette.att)
    case .running: Text("Running")
    case .day(let kind): kind.sectionTitle
    case .project(let key): Text(verbatim: key.name)
    }
  }

  var closed: Bool {
    switch self {
    case .day(let kind): kind.startsClosed
    case .project: true
    default: false
    }
  }

  var slotKind: SessionListGroupKind {
    switch self {
    case .day(let kind): kind.startsClosed ? .closedDate : .open
    case .project: .closedProject
    case .main, .waiting, .running: .open
    }
  }
}

/// Groups Bot list rows once so the enclosing List can size the search gap and decide the initial
/// open section from the exact same ordering it renders.
struct BotListPlan<Element: Identifiable> {
  let groups: [BotListGroup]
  let rows: [BotListGroup: [Element]]

  init(
    _ items: [Element],
    main: Element.ID? = nil,
    status: (Element) -> (waiting: Bool, running: Bool, time: Double),
    project: ((Element) -> BotListGroup.SectionKey)? = nil
  ) {
    let now = Date.now
    let calendar = Calendar.current
    var rows: [BotListGroup: [Element]] = [:]
    var groups: [BotListGroup] = [.main, .waiting, .running]
    var rest: [(Element, Double)] = []
    for item in items {
      if item.id == main {
        rows[.main] = [item]
        continue
      }
      let state = status(item)
      if state.waiting {
        rows[.waiting, default: []].append(item)
      } else if state.running {
        rows[.running, default: []].append(item)
      } else {
        rest.append((item, state.time))
      }
    }
    for (item, time) in rest.sorted(by: { $0.1 > $1.1 }) {
      let day = HomeProjectSessionOrder.day(time, now: now, calendar: calendar)
      let group: BotListGroup
      if let project, day != .today {
        group = .project(project(item))
      } else {
        group = .day(day)
      }
      if rows[group] == nil { groups.append(group) }
      rows[group, default: []].append(item)
    }
    self.rows = rows
    self.groups = groups.filter { rows[$0] != nil }
  }

  var slots: [SessionListGroupSlot<BotListGroup>] {
    groups.map { SessionListGroupSlot(key: $0, kind: $0.slotKind) }
  }

  /// True when the very first view `BotListSections` draws is a card (a bare main chat or a
  /// collapsed date card) rather than a section header or the "By project" heading.
  func startsWithCard(open: Set<BotListGroup>, expanded: Bool) -> Bool {
    guard let first = groups.first else { return false }
    switch first {
    case .main:
      return true
    case .day(let kind):
      return !expanded && kind.startsClosed && !open.contains(first)
    case .waiting, .running, .project:
      return false
    }
  }
}

/// Keep active rows in the order supplied by the host. Only finished rows sort by time.
struct BotListSections<Element: Identifiable, Content: View>: View {
  typealias SectionKey = BotListGroup.SectionKey
  typealias Group = BotListGroup

  let plan: BotListPlan<Element>
  let expanded: Bool
  let openGroups: Set<BotListGroup>
  let toggle: (BotListGroup) -> Void
  let content: (Element) -> Content

  init(
    plan: BotListPlan<Element>,
    expanded: Bool,
    openGroups: Set<BotListGroup>,
    toggle: @escaping (BotListGroup) -> Void,
    @ViewBuilder content: @escaping (Element) -> Content
  ) {
    self.plan = plan
    self.expanded = expanded
    self.openGroups = openGroups
    self.toggle = toggle
    self.content = content
  }

  var body: some View {
    let folds = SessionListFold.groups(plan.groups.filter(\.closed), opened: openGroups, toggle: toggle)
    let firstProject = plan.groups.first {
      if case .project = $0 { return true }; return false
    }
    ForEach(plan.groups, id: \.self) { group in
      let entries = plan.rows[group] ?? []
      if group == .main {
        ForEach(entries, content: content)
      } else {
        if group == firstProject {
          Text("By project", tableName: "Yuyu")
            .font(Typography.scaled(15, .semibold, relativeTo: .subheadline)).foregroundStyle(Palette.ink2)
            .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 8).plainRow()
        }
        SessionListSection(
          title: group.title, count: entries.count, fold: expanded ? nil : folds[group]
        ) {
          ForEach(entries, content: content)
        }
      }
    }
  }
}

struct BotListTitle: View {
  let item: HostBot
  var project: String?

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 6) {
        BotAvatarView(
          avatar: item.bot.avatar, size: 20, host: item.host, botId: item.bot.id, fallbackName: item.bot.name,
          showStatusDot: false, quiet: true
        ).accessibilityHidden(true)
        Group {
          if project != nil {
            Text("Dispatched by \(item.bot.name)", tableName: "Yuyu")
          } else {
            Text(verbatim: item.bot.name)
          }
        }.font(Typography.scaled(17, .semibold, relativeTo: .body, maximumPointSize: 19))
      }
      Text(verbatim: project ?? item.host.displayName)
        .font(Typography.scaled(13, relativeTo: .footnote, maximumPointSize: 15))
        .foregroundStyle(Palette.ink3)
    }
    .lineLimit(1).accessibilityElement(children: .combine)
  }
}

struct BotListNewChat: View {
  let item: HostBot
  var enabled = true
  var start: (() -> Void)?
  @Environment(AppModel.self) private var app
  @State private var creating = false

  var body: some View {
    SessionListBar(
      title: Text("New chat with \(item.bot.name)", tableName: "Yuyu"), agent: item.bot.agentId,
      enabled: enabled && item.host.state.isConnected && !creating
    ) {
      if let start {
        start()
      } else {
        creating = true
        Task {
          await item.startNewChat(in: app)
          creating = false
        }
      }
    }
  }
}

struct BotListPick<Content: View>: View {
  let id: String
  @Binding var chosen: Set<String>
  @ViewBuilder let content: () -> Content

  var body: some View {
    let on = chosen.contains(id)
    Button {
      if on { chosen.remove(id) } else { chosen.insert(id) }
    } label: {
      HStack(spacing: 0) {
        ZStack {
          if on {
            Circle().fill(Palette.control)
            Image(icon: .check).font(Typography.icon(13, .bold)).foregroundStyle(Palette.onFill)
          } else {
            Circle().strokeBorder(Palette.faint, lineWidth: 1.4)
          }
        }
        .frame(width: 22, height: 22).padding(.leading, 13).accessibilityHidden(true)
        content()
      }
      .homeCardSurface(selected: on)
    }
    .buttonStyle(HomeCardPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}
