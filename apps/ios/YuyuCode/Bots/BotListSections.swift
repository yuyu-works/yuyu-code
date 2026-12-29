import SwiftUI
import YuyuKit

/// Keep active rows in the order supplied by the host. Only finished rows sort by time.
struct BotListSections<Element: Identifiable, Content: View>: View {
  struct SectionKey: Hashable {
    let host: String
    let path: String?
    let name: String
  }

  enum Group: Hashable {
    case main, waiting, running, day(HomeProjectSessionGroup.Kind), project(SectionKey)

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
  }

  @State private var opened: Set<Group> = []
  let expanded: Bool
  let groups: [Group]
  let rows: [Group: [Element]]
  let content: (Element) -> Content

  init(
    _ items: [Element], expanded: Bool, main: Element.ID? = nil,
    status: (Element) -> (waiting: Bool, running: Bool, time: Double),
    project: ((Element) -> SectionKey)? = nil,
    @ViewBuilder content: @escaping (Element) -> Content
  ) {
    self.expanded = expanded
    self.content = content
    let now = Date.now
    let calendar = Calendar.current
    var rows: [Group: [Element]] = [:]
    var groups: [Group] = [.main, .waiting, .running]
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
      let group: Group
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

  var body: some View {
    let folds = SessionListFold.groups(groups.filter(\.closed), expanded: $opened)
    let firstProject = groups.first {
      if case .project = $0 { return true }; return false
    }
    ForEach(groups, id: \.self) { group in
      let entries = rows[group] ?? []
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
