import SwiftUI
import YuyuKit

/// A project on Home: its folder, its name, what goes on in it while it is folded, and the
/// chevron. A tap unfolds its sessions; one without any opens its page.
struct HomeProjectRow: View {
  let item: HomeProject
  let open: Bool
  /// In the flat list, the computer it is on.
  var place: String?
  var dragging = false
  var joinedAbove = false
  var joinedBelow = false
  let toggle: () -> Void
  @Environment(AppModel.self) private var app
  @State private var removing = false
  @State private var archiving = false
  @State private var editing = false

  private var host: HostModel { item.host }

  var body: some View {
    let empty = item.nodes.isEmpty
    HStack(spacing: 0) {
      Button {
        if empty { item.openProjectPage(in: app) } else { toggle() }
      } label: {
        HomeFolderTitle(
          title: item.name, count: item.sessionCount, open: open,
          counts: HomeTitleCounts(
            waiting: item.treeWaitingCount, running: item.treeRunningCount, live: host.state.isConnected),
          pinned: item.isPinned, computer: place
        ) { icon }
        .padding(.leading, 12).padding(.trailing, 4)
      }
      .buttonStyle(HomeTitlePressStyle(open: open))
      .accessibilityElement(children: .combine)
      .accessibilityHint(empty ? Text("") : open ? Text("Double-tap to collapse") : Text("Double-tap to expand"))
      if !item.workflowHistory.isEmpty {
        WorkflowRecordButton(item: item).padding(.leading, 4).padding(.trailing, 6)
      }
    }
    .homeRowAdd(
      Text("Start a new session in \(item.project?.name ?? String(localized: "No project"))", tableName: "Yuyu"),
      enabled: item.canStartSession
    ) {
      item.startNewSession(in: app)
    }
    .homeTitleSurface(dim: host.isOffline, open: open, joinedAbove: joinedAbove, joinedBelow: joinedBelow)
    .contentShape(open ? [] : .contextMenuPreview, homeCardOutline(joinedAbove: joinedAbove, joinedBelow: joinedBelow))
    .contextMenu {
      HomeProjectContextMenu(
        item: item, includeOpenProject: true, onEditProject: { editing = true },
        onRequestArchive: { archiving = true }, onRequestRemove: { removing = true })
    }
    .homeCardInsets(bottom: open || joinedBelow ? 0 : 8)
    .opacity(dragging ? 0.6 : 1)
    .swipeActions(edge: .leading) {
      if host.state.isConnected && item.hasUnread {
        HomeSwipeButton(.read) { item.markAllRead() }
      }
    }
    .removeProjectConfirmation($removing, host: host, project: item.project) { item.removeProject() }
    .alert(Text("Archive \u{201C}\(item.project?.name ?? "")\u{201D}?"), isPresented: $archiving) {
      Button("Archive", role: .destructive) { item.archiveProject() }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Its sessions are archived and hidden from Home. The folder on \(host.displayName) stays.")
    }
    .sheet(isPresented: $editing) {
      if let project = item.project { EditProjectSheet(host: host, project: project) }
    }
  }

  @ViewBuilder private var icon: some View {
    if let project = item.project {
      ProjectIconMark(
        icon: project.icon, size: 30, fallback: .folder(repo: project.isRepository), dynamicType: false)
    } else {
      Image(icon: .folder).font(Typography.icon(30)).foregroundStyle(Palette.ink2)
    }
  }

}

/// Positions supported by the shared session tree connectors.
enum HomeNodePlace {
  case top, project, underBot
}

struct HomeNodeRow: View {
  let node: HomeNode
  let run: RunLine?
  var runs: RunLines?
  var searchExpansion: Binding<Bool>? = nil
  var pinned = false
  /// In a list of several computers' rows, the one it is on.
  var computer: String?
  var selected = false

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var regular
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var host: HostModel { node.host }

  var body: some View {
    Group {
      switch node.kind {
      case .session(let summary):
        HomeSessionRow(host: host, summary: summary, hasKids: !node.children.isEmpty, ownsButtons: true) { label }
          .dustAnchor(key: DustKey.session(hostId: host.id, sessionId: summary.id), background: Palette.app)
      case .task(let task):
        HomeTaskRow(host: host, task: task, ownsButtons: true) { label }
          .dustAnchor(key: DustKey.task(hostId: host.id, taskId: task.id), background: Palette.app)
      }
    }
    .homeCardInsets(bottom: 0)
    .homeListRow()

    // Reserve the card gap outside the swipe cell so iOS centers swipe actions and their hit areas on the card.
    Color.clear.frame(height: 8)
      .allowsHitTesting(false).selectionDisabled().accessibilityHidden(true)
      .homeListRow()
  }

  @ViewBuilder private var label: some View {
    if let summary = node.session, !node.children.isEmpty, host.swarmSidebarMembers(for: summary).isEmpty {
      tree(summary)
    } else {
      HomeFamilyCard(node: node, run: run, pinned: pinned, computer: computer, selected: selected)
    }
  }

  private func tree(_ summary: SessionSummary) -> some View {
    let children = node.children
    let expanded = searchExpansion?.wrappedValue ?? app.folds.isOpen(node)
    let status = HomeCardStatus(node: node, run: run, decides: node.onlyDecides(in: app))
    let waiting = children.count(where: \.waits)
    let running = children.count(where: \.running)
    let childStatus: Text? =
      if !node.ownWaits && waiting > 0 {
        Text("\(waiting) sub-sessions need you", tableName: "Yuyu").foregroundStyle(Palette.att)
      } else if !expanded && !node.needsYou && node.core.hasFailedDescendant {
        Text("Failed").foregroundStyle(Palette.danger)
      } else if !node.ownWaits && !node.ownRuns && running > 0 {
        Text("\(running) sub-sessions running", tableName: "Yuyu").foregroundStyle(Palette.ink)
      } else {
        nil
      }
    let tag = HomeCardTag(title: Text("\(children.count) sub-sessions"), expanded: expanded) {
      withAnimation(reduceMotion ? nil : .homeFold) {
        if let searchExpansion {
          searchExpansion.wrappedValue = !expanded
        } else {
          app.folds.set(node, open: !expanded)
        }
      }
    }
    let muted = NotificationsModel.shared.states[host.id]?.choices.muted.contains(summary.id) == true
    let name = Text(verbatim: node.title)
    let metrics = SessionTreeMetrics.sessionList
    func isSelected(_ child: HomeChild) -> Bool {
      guard regular, let id = child.sessionId else { return false }
      let other = child.step?.hostId ?? node.task?.otherHost(of: id)
      guard let target = app.stepHost(otherHostId: other, from: host) else { return false }
      let ref = SessionRef(hostId: target.id, sessionId: id)
      return app.selection == ref || app.paths[.home]?.first == .session(ref)
    }
    return VStack(spacing: 0) {
      HomeCardLabel(
        mark: node.cardMark(in: app), title: muted ? Text("\(name) \(Image(icon: .bellOff))") : name,
        detail: status.line(
          replacing: childStatus,
          context: [
            pinned ? (node.scratch ? Text("No project") : Text(verbatim: host.projectName(node.projectPath))) : nil,
            computer.map { Text(verbatim: $0) },
          ]), end: status.end, unread: expanded ? status.unread : node.core.hasUnread,
        tag: tag,
        open: { app.open(SessionRef(hostId: host.id, sessionId: summary.id), regular: regular) }
      )
      .sessionTreeStub(expanded, metrics: metrics)
      if expanded {
        ForEach(Array(children.enumerated()), id: \.element.id) { index, child in
          HomeChildRow(
            node: node, child: child, place: SessionTreePlace(children, index), metrics: metrics,
            run: child.session.flatMap { runs?.line(host, $0) ?? RunLine(summary: $0) },
            selected: isSelected(child))
        }
        if !node.allSubagents.isEmpty {
          SubagentBadge(host: host, session: summary, subagents: node.allSubagents)
        }
      }
    }
    .homeCardSurface(selected: selected || (!expanded && children.contains(where: isSelected)), dim: host.isOffline)
  }
}

/// The compact label used by the session picker.
struct HomeNodeLabel: View {
  let node: HomeNode
  let run: RunLine?
  var counts = true

  private var host: HostModel { node.host }

  var body: some View {
    HStack(spacing: 9) {
      mark.frame(width: 18)
      HStack(spacing: 6) {
        Text(verbatim: node.title).font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.ink)
          .lineLimit(1)
        if muted {
          Image(icon: .bellOff).font(Typography.icon(13)).foregroundStyle(Palette.faint)
            .accessibilityLabel("Notifications muted")
        }
      }
      Spacer(minLength: 8)
      if counts, let session = node.session {
        SubagentBadge(host: host, session: session, subagents: node.allSubagents).fixedSize()
      }
      HomeRowEndView(HomeRowEnd.of(node, run: run))
    }
  }

  @ViewBuilder private var mark: some View {
    switch node.kind {
    case .session(let summary):
      if summary.isBotWork, let ref = summary.bot {
        BotWorkMark(ref: ref, host: host)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text("From \(ref.botName ?? String(localized: "a Bot"))"))
      } else {
        AgentMark(summary.agentId, size: 17)
      }
    case .task(let task): TaskRing(task: task, size: 17, line: 2.2)
    }
  }

  private var muted: Bool {
    guard let id = node.session?.id else { return false }
    return NotificationsModel.shared.states[host.id]?.choices.muted.contains(id) == true
  }
}

/// The first actions and loading placeholders align with the session cards.
private struct HomeEntryCard<Mark: View, Content: View>: View {
  var loading = false
  @ViewBuilder let mark: () -> Mark
  @ViewBuilder let content: () -> Content

  var body: some View {
    HStack(spacing: 12) {
      mark()
        .frame(width: 40, height: 40)
        .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityHidden(true)
      content()
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      if !loading {
        Image(icon: .plus).font(Typography.icon(17)).foregroundStyle(Palette.control)
          .frame(width: 20).accessibilityHidden(true)
      }
    }
    .padding(.leading, 13).padding(.trailing, 16).padding(.vertical, 10)
    .frame(minHeight: 66)
    .contentShape(Rectangle())
    .homeCardSurface()
  }
}

/// The way to the rest of a project's sessions or a Bot's chats.
struct HomeMoreRow: View {
  let count: Int
  let dim: Bool
  var hiddenRunningCount = 0
  let open: () -> Void

  @ViewBuilder private var title: some View {
    if hiddenRunningCount > 0 {
      Text("All \(count) · \(hiddenRunningCount) more running", tableName: "Yuyu")
        .multilineTextAlignment(.leading)
        .lineLimit(nil)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 4)
    } else {
      Text("All \(count)")
    }
  }

  var body: some View {
    Button(action: open) {
      HStack(spacing: 9) {
        Image(icon: .more).font(Typography.icon(17)).foregroundStyle(Palette.ink3).frame(width: 18)
        title.font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.ink3)
          .monospacedDigit()
        Spacer(minLength: 8)
        Image(icon: .chevronRight).font(Typography.icon(13)).foregroundStyle(Palette.faint).frame(width: 18)
      }
      .homeRow(leading: HomeSize.session, dim: dim)
    }
    .buttonStyle(RowPressStyle())
  }
}

/// Where the first Bot of a computer is made.
struct HomeFirstBotRow: View {
  let host: HostModel
  @Environment(AppModel.self) private var app

  var body: some View {
    Button {
      app.open(.newBot(NewBotRoute(hostId: host.id)))
    } label: {
      HomeEntryCard {
        BotAvatarView(avatar: .preset(preset: .fox, palette: .fox), size: 40, showStatusDot: false)
      } content: {
        VStack(alignment: .leading, spacing: 2) {
          Text("Create your first Bot").font(Typography.scaled(17, .semibold, relativeTo: .body))
            .foregroundStyle(Palette.ink)
          Text("A role and a memory of its own").font(Typography.scaled(15, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink2)
        }
      }
    }
    .buttonStyle(HomeCardPressStyle())
    .homeCardInsets()
  }
}

/// Where the first project of a computer is opened.
struct HomeFirstProjectRow: View {
  let host: HostModel
  @Environment(AppModel.self) private var app

  var body: some View {
    Button {
      app.addingProject = AddProjectTarget(hostId: host.id)
    } label: {
      HomeEntryCard {
        Image(icon: .folderAdd).font(Typography.icon(22)).foregroundStyle(Palette.ink2)
      } content: {
        Text("Open a project on this computer").font(Typography.scaled(17, relativeTo: .body))
          .foregroundStyle(Palette.ink)
      }
    }
    .buttonStyle(HomeCardPressStyle())
    .homeCardInsets()
  }
}

/// The list's shape while a computer sends it the first time.
struct HomeLoading: View {
  var body: some View {
    Group {
      bar(146, height: 18)
        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
        .padding(.leading, 24)
      ForEach(0..<5, id: \.self) { index in
        HomeEntryCard(loading: true) {
          Color.clear
        } content: {
          VStack(alignment: .leading, spacing: 8) {
            bar([150, 210, 180, 120, 170][index], height: 13)
            bar(index.isMultiple(of: 2) ? 92 : 126, height: 11)
          }
        }
        .homeCardInsets()
      }
    }
    .homeListRow()
    .accessibilityHidden(true)
  }

  private func bar(_ width: CGFloat, height: CGFloat) -> some View {
    Capsule().fill(Palette.selected).frame(maxWidth: width).frame(height: height)
  }
}

/// Home before any computer is paired: the one thing to do.
struct HomeNoComputer: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    // At the largest text sizes, under the notice, the page is taller than the screen.
    GeometryReader { proxy in
      ScrollView {
        page.frame(maxWidth: .infinity, minHeight: proxy.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .background(Palette.app)
  }

  private var page: some View {
    VStack(spacing: 0) {
      FoxMark(size: 60, relativeTo: .largeTitle)
      Text("Connect your computer").font(Typography.scaled(20, .semibold, relativeTo: .title3))
        .foregroundStyle(Palette.ink).padding(.top, 16)
      Text("Agents run on your computer. Open Kettu there, then scan the code it shows.")
        .font(Typography.scaled(15, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
        .multilineTextAlignment(.center).padding(.top, 4)
      Button {
        app.pairing = PairingStart()
      } label: {
        Label("Scan the code", image: .scan)
      }
      .buttonStyle(.primary(.large, fill: true))
      .padding(.top, 20)
      Button("Other ways to connect") { app.open(.addComputer) }
        .font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.control)
        .buttonStyle(.plain).frame(minHeight: 44).padding(.top, 6)
      if app.teamInstancesEnabled && app.teams.all.isEmpty {
        Button {
          app.openInvite()
        } label: {
          Text("Join with invite link…", tableName: "Yuyu")
        }
        .font(Typography.scaled(16, relativeTo: .callout)).foregroundStyle(Palette.control)
        .buttonStyle(.plain).frame(minHeight: 44)
      }
    }
    .padding(.horizontal, 44)
    .frame(maxWidth: 480)
  }
}
