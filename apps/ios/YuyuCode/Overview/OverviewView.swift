import YuyuKit
import SwiftUI

// MARK: - Overview / Inbox Tab Root & Thumb-Reachable Bottom Switch

/// Root container for the second tab: switches between Overview and Inbox behind the thumb-reachable
/// segmented control sitting directly above the bottom tab bar. Inbox's screen remains untouched.
struct OverviewTabRootView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    Group {
      switch app.overviewStore.side {
      case .overview:
        OverviewView()
      case .inbox:
        InboxView()
      }
    }
    .overlay(alignment: .bottom) {
      // Progressive ground fade under the floating Overview/Inbox switch & tab bar so scrolled
      // rows softly dissolve instead of bleeding text behind the translucent glass capsule.
      LinearGradient(
        stops: [
          .init(color: Palette.app.opacity(0), location: 0),
          .init(color: Palette.app.opacity(0.84), location: 0.28),
          .init(color: Palette.app.opacity(0.98), location: 0.56),
          .init(color: Palette.app, location: 1),
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .frame(height: 172)
      .ignoresSafeArea(.container, edges: .bottom)
      .allowsHitTesting(false)
    }
  }
}

/// Thumb-reachable bottom bar mounted over the tab bar on the Overview/Inbox tab:
/// - Normal mode: sliding `Overview | Inbox` segmented switch with waiting or unread count.
/// - Edit mode (Overview): floating `Stop N` / `Archive M` batch toolbar.
struct OverviewBottomAccessory: View {
  var inline = false
  @Environment(AppModel.self) private var app
  @Namespace private var slideNamespace

  var body: some View {
    let store = app.overviewStore
    if store.side == .overview && store.editing {
      batchBar
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
    } else {
      segmentedSwitch
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
    }
  }

  private var segmentedSwitch: some View {
    let store = app.overviewStore
    let waitingCount = store.waitingEntries(in: app).count + (app.teamInstancesEnabled ? app.teams.waiting.count : 0)
    let unreadCount = app.agentInbox.unreadOpenMessagesCount

    return HStack(spacing: 0) {
      segmentButton(
        title: String(localized: "Overview"),
        selected: store.side == .overview,
        badgeCount: 0
      ) {
        withAnimation(.snappy(duration: 0.28)) {
          store.side = .overview
        }
      }

      segmentButton(
        title: String(localized: "Inbox"),
        selected: store.side == .inbox,
        badgeCount: waitingCount > 0 ? waitingCount : unreadCount,
        waiting: waitingCount > 0
      ) {
        withAnimation(.snappy(duration: 0.28)) {
          store.side = .inbox
        }
      }
    }
    .padding(4)
    .frame(minHeight: inline ? 40 : 50)
  }

  private func segmentButton(
    title: String,
    selected: Bool,
    badgeCount: Int,
    waiting: Bool = false,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 6) {
        Text(verbatim: title)
          .font(.system(size: inline ? 14.5 : 16, weight: selected ? .semibold : .medium))
          .foregroundStyle(selected ? Palette.ink : Palette.ink2)
          .lineLimit(1)
          .minimumScaleFactor(0.78)

        if badgeCount > 0 {
          Text(verbatim: "\(badgeCount)")
            .font(.system(size: 12, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(waiting ? Palette.att : Palette.primaryInk)
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(waiting ? Palette.attTint : Palette.primaryBg, in: Capsule())
        }
      }
      .frame(maxWidth: .infinity, minHeight: inline ? 32 : 44)
      .background {
        if selected {
          Capsule()
            .fill(Palette.selected)
            .matchedGeometryEffect(id: "overviewSwitchThumb", in: slideNamespace)
        }
      }
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? [.isSelected] : [])
  }

  private var batchBar: some View {
    let store = app.overviewStore
    let projected = store.allItems(in: app)
    let all = projected.active + projected.idle
    let selectedItems = all.filter { store.selectedIds.contains($0.id) }
    let stopCount = selectedItems.count(where: \.canStop)
    let archCount = selectedItems.count(where: \.canArchive)

    return HStack(spacing: 8) {
      Button {
        store.requestBatchStop(selected: selectedItems)
      } label: {
        HStack(spacing: 6) {
          Image(icon: .stopCircle).font(Typography.icon(16, .medium))
          Text(stopCount > 0 ? String(localized: "Stop \(stopCount)") : String(localized: "Stop"))
            .font(Typography.scaled(15, .semibold, relativeTo: .subheadline, maximumPointSize: 18))
            .monospacedDigit()
            .lineLimit(1)
        }
        .foregroundStyle(Palette.danger)
        .frame(maxWidth: .infinity, minHeight: inline ? 34 : 44)
        .background(Palette.dangerTint, in: Capsule())
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .disabled(stopCount == 0 || store.batchBusy)
      .opacity(stopCount == 0 ? 0.38 : 1)

      Button {
        store.executeBatchArchive(selectedItems, in: app)
      } label: {
        HStack(spacing: 6) {
          Image(icon: .archive).font(Typography.icon(16, .medium))
          Text(archCount > 0 ? String(localized: "Archive \(archCount)") : String(localized: "Archive"))
            .font(Typography.scaled(15, .semibold, relativeTo: .subheadline, maximumPointSize: 18))
            .monospacedDigit()
            .lineLimit(1)
        }
        .foregroundStyle(Palette.ink)
        .frame(maxWidth: .infinity, minHeight: inline ? 34 : 44)
        .background(Palette.selected, in: Capsule())
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .disabled(archCount == 0 || store.batchBusy)
      .opacity(archCount == 0 ? 0.38 : 1)
    }
    .padding(5)
    .frame(minHeight: inline ? 42 : 52)
  }
}

/// Standalone glass capsule host used on iOS 18–26.0 and split barless layouts where `TabView` has
/// no native `tabViewBottomAccessory`.
struct OverviewBottomAccessoryButton: View {
  var body: some View {
    let shape = Capsule()
    OverviewBottomAccessory(inline: false)
      .yuyuGlass(in: shape, interactive: true, fallback: .tray)
  }
}

// MARK: - Overview Screen

private extension InboxSenderThread {
  /// The sender may post again between displaying a row and opening it.
  var overviewMessageRoute: AppRoute {
    .inboxDetail(.message(hostId: hostId, itemId: latest.id, sessionId: latest.sessionId))
  }
}

/// Main Overview list: kind filter pills, "While you were away" summary card, project-grouped active
/// work across all paired computers (workflows with inline horizontal flowcharts, sessions, Bots,
/// routines), swipe & context menu actions, and system-style batch Edit Mode.
struct OverviewView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.inSplitList) private var inSplitList
  @Environment(\.scenePhase) private var phase

  @State private var renamingItem: OverviewWorkItem?
  @State private var renameDraft = ""
  @State private var deletingItem: OverviewWorkItem?

  var body: some View {
    let store = app.overviewStore
    let projected = store.allItems(in: app)
    let counts = store.kindCounts(active: projected.active)
    let groups = store.groups(active: projected.active, kind: store.kind)
    let idleItems = store.kind == .session ? projected.idle : []
    let visibleIds = groups.flatMap { $0.items.map(\.id) } + idleItems.map(\.id)
    let isEmpty = groups.isEmpty && idleItems.isEmpty
    let awayCard = store.kind == .all && !store.editing ? awayCardSection : nil

    List {
      TabTitle(Text("Overview"))
        .plainRow()

      if !projected.active.isEmpty || store.kind != .all {
        OverviewKindFilterBar(counts: counts, selected: Binding(get: { store.kind }, set: { store.kind = $0 }))
          .plainRow()
      }

      if let awayCard {
        awayCard.plainRow()
      }

      ForEach(groups) { group in
        let isFolded = store.foldedGroups.contains(group.id)
        OverviewProjectHeader(
          group: group,
          folded: isFolded,
          onToggle: {
            withAnimation(.snappy(duration: 0.22)) {
              store.toggleFold(group.id)
            }
          }
        )
        .plainRow()

        if !isFolded {
          ForEach(group.items) { item in
            workRow(item, expandedFlow: store.kind == .workflow)
              .plainRow()
          }
        }
      }

      if !idleItems.isEmpty {
        HStack(spacing: 7) {
          Text("Quiet sessions")
            .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink)
          Text(verbatim: "\(idleItems.count)")
            .font(Typography.scaled(14, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .monospacedDigit()
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 44)
        .plainRow()

        ForEach(idleItems) { item in
          workRow(item, expandedFlow: false)
            .plainRow()
        }
      }

      if store.kind == .all && projected.quietProjects > 0 && !isEmpty {
        Button {
          withAnimation(.snappy(duration: 0.2)) {
            store.kind = .session
          }
        } label: {
          HStack(spacing: 6) {
            Text(
              projected.quietProjects == 1
                ? String(localized: "1 other project is quiet")
                : String(localized: "\(projected.quietProjects) other projects are quiet")
            )
            .font(Typography.scaled(14.5, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3)
            Spacer(minLength: 0)
            Image(icon: .chevronRight)
              .font(Typography.icon(14))
              .foregroundStyle(Palette.ink3)
          }
          .padding(.horizontal, 16)
          .frame(minHeight: 48)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        .plainRow()
      }
    }
    .environment(\.defaultMinListHeaderHeight, 0)
    .plainList()
    .listSectionSpacing(0)
    .contentMargins(.top, 0, for: .scrollContent)
    .contentMargins(.bottom, 96, for: .scrollContent)
    .yuyuScrollEdgeSoftBottom()
    .overlay {
      if isEmpty && awayCard == nil {
        OverviewEmptyState(kind: store.kind) {
          if store.kind == .all {
            app.startNewSession()
          } else {
            store.kind = .all
          }
        }
      }
    }
    .modifier(OverviewTopBarModifier(editing: store.editing, visibleIds: visibleIds))
    .refreshable {
      await app.agentInbox.refresh(hosts: app.hosts)
      for host in app.hosts where host.state.isConnected {
        await app.requests.routines.load(host)
      }
    }
    .task(id: refreshKey) {
      guard phase == .active, app.tabRootShows else { return }
      await app.agentInbox.refresh(hosts: app.hosts)
    }
    // Single workflow stop confirmation (stopping a workflow ends it permanently).
    .alert(
      stopWorkflowAlertTitle,
      isPresented: Binding(
        get: { store.pendingStopWorkflow != nil },
        set: { if !$0 { store.pendingStopWorkflow = nil } }
      ),
      presenting: store.pendingStopWorkflow
    ) { item in
      Button("Keep going", role: .cancel) {}
      Button("Stop", role: .destructive) {
        store.confirmStopWorkflow(item, in: app)
      }
    } message: { _ in
      Text("Running steps will stop and cannot be resumed. Step sessions, worktrees, and branches are kept.")
    }
    // Batch stop confirmation.
    .alert(
      batchStopAlertTitle,
      isPresented: Binding(
        get: { store.pendingBatchStop != nil },
        set: { if !$0 { store.pendingBatchStop = nil } }
      ),
      presenting: store.pendingBatchStop
    ) { items in
      Button("Keep going", role: .cancel) {}
      Button("Stop", role: .destructive) {
        store.executeBatchStop(items, in: app)
      }
    } message: { _ in
      Text(
        "Stopped sessions can be resumed later, while stopped workflows end permanently. Sessions, worktrees, and branches are kept."
      )
    }
    // Batch partial failure alert listing each failed item.
    .alert(
      "Some items could not be updated",
      isPresented: Binding(
        get: { store.batchFailure != nil },
        set: { if !$0 { store.batchFailure = nil } }
      ),
      presenting: store.batchFailure
    ) { _ in
      Button("OK", role: .cancel) {}
    } message: { summary in
      let lines = summary.failures.map { "\($0.title): \($0.reason)" }.joined(separator: "\n")
      if summary.succeeded > 0 {
        Text("\(summary.succeeded) updated. Failed:\n\(lines)")
      } else {
        Text(verbatim: lines)
      }
    }
    // Rename alert.
    .alert(
      "Rename",
      isPresented: Binding(
        get: { renamingItem != nil },
        set: { if !$0 { renamingItem = nil } }
      )
    ) {
      TextField("Name", text: $renameDraft)
      Button("Cancel", role: .cancel) { renamingItem = nil }
      Button("Save") {
        if let item = renamingItem, app.host(item.host.id) === item.host, item.canRename {
          store.renameItem(item, to: renameDraft)
        }
        renamingItem = nil
      }
    }
    // Delete confirmation alert.
    .alert(
      deletingItem.map { String(localized: "Delete \u{201C}\($0.title)\u{201D}?") } ?? String(localized: "Delete?"),
      isPresented: Binding(
        get: { deletingItem != nil },
        set: { if !$0 { deletingItem = nil } }
      ),
      presenting: deletingItem
    ) { item in
      Button("Cancel", role: .cancel) {}
      Button("Delete", role: .destructive) {
        guard app.host(item.host.id) === item.host, item.canDelete else { return }
        store.deleteItem(item, in: app)
      }
    } message: { _ in
      Text("This removes it from the computer and cannot be undone.")
    }
  }

  private var refreshKey: String {
    let connected = app.hosts.filter { $0.state.isConnected }.map(\.id).joined(separator: ",")
    return "\(phase == .active && app.tabRootShows)|\(connected)"
  }

  private var stopWorkflowAlertTitle: String {
    guard let item = app.overviewStore.pendingStopWorkflow else { return String(localized: "Stop workflow?") }
    return String(localized: "Stop \u{201C}\(item.title)\u{201D}?")
  }

  private var batchStopAlertTitle: String {
    let count = app.overviewStore.pendingBatchStop?.count ?? 0
    return count == 1 ? String(localized: "Stop 1 item?") : String(localized: "Stop these \(count) items?")
  }

  // MARK: - While you were away

  private var awayCardSection: OverviewAwayCard? {
    let store = app.overviewStore
    guard let durationMs = store.awayTracker.awayDurationMs else { return nil }
    let waitingEntries = store.waitingEntries(in: app)
    let sinceMs = store.awayTracker.awaySinceMs ?? 0
    let summaries = app.agentInbox.senderThreads().compactMap { thread -> InboxSenderThread? in
      guard thread.hasUnread, let unread = thread.allItems.first(where: {
        $0.unread && ($0.createdAt >= sinceMs || $0.autoArchiveSummary == true)
      }) else { return nil }
      var summary = thread
      summary.latest = unread
      summary.earlier = thread.allItems.filter { $0.id != unread.id }
      return summary
    }
    let waitingIds = waitingEntries.map(\.id)
    let summaryIds = summaries.map { "\($0.hostId)/\($0.latest.id)" }

    guard let batchKey = store.awayTracker.activeBatchKey(waitingIds: waitingIds, summaryIds: summaryIds)
    else { return nil }
    return OverviewAwayCard(
      durationMs: durationMs,
      waitingEntries: waitingEntries,
      summaries: Array(summaries.prefix(3)),
      onDismiss: {
        withAnimation(.snappy(duration: 0.24)) {
          store.dismissAway(batchKey: batchKey)
        }
      },
      onReviewWaiting: {
        store.reviewQueueSheet = true
      },
      onOpenSummary: { thread in
        let route: AppRoute = thread.overviewMessageRoute
        if inSplitList { app.openInPlace(route) } else { app.open(route) }
      }
    )
  }

  // MARK: - Row Builder

  private func workRow(_ item: OverviewWorkItem, expandedFlow: Bool) -> some View {
    let store = app.overviewStore
    let isSelected = store.selectedIds.contains(item.id)
    let isSubExpanded = store.expandedSubSessionParents.contains(item.id)

    return OverviewWorkRow(
      item: item,
      editing: store.editing,
      selected: isSelected,
      expandedFlow: expandedFlow,
      subSessionsExpanded: isSubExpanded,
      onTap: {
        if store.editing {
          store.toggleSelection(item.id)
        } else {
          openItem(item)
        }
      },
      onToggleSubSessions: {
        withAnimation(.snappy(duration: 0.22)) {
          store.toggleSubSessions(item.id)
        }
      },
      onOpenSubSession: { sub in
        let route: AppRoute = .overviewDetail(.session(hostId: item.host.id, sessionId: sub.id))
        if inSplitList { app.openInPlace(route) } else { app.open(route) }
      },
      onResume: {
        store.resumeItem(item, in: app)
      }
    )
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if !store.editing {
        if item.canStop {
          SwipeButton(title: Text("Stop"), icon: .stopCircle, color: Palette.dangerStrong) {
            store.stopItem(item, in: app)
          }
        } else if item.canArchive {
          SwipeButton(title: Text("Archive"), icon: .archive, color: Palette.ink2) {
            store.archiveItem(item, in: app)
          }
        }
        if item.canResume {
          SwipeButton(title: Text("Resume"), icon: .play, color: Palette.control) {
            store.resumeItem(item, in: app)
          }
        }
      }
    }
    .contextMenu {
      if !store.editing {
        Button {
          openDirect(item)
        } label: {
          Label {
            if item.inboxHandOff != nil {
              Text("Open message")
            } else if item.task != nil {
              Text("Open task")
            } else if item.routine != nil {
              Text("Open routine")
            } else {
              Text("Open session")
            }
          } icon: {
            Image(icon: .openLink)
          }
        }
        if item.routine == nil && item.inboxHandOff == nil {
          if item.canPin {
            Button {
              store.pinItem(item, in: app)
            } label: {
              Label("Pin", image: .pin)
            }
            .disabled(!item.host.state.isConnected)
          }
          Button {
            store.toggleUnread(item)
          } label: {
            Label {
              item.unread ? Text("Mark as read") : Text("Mark as unread")
            } icon: {
              Image(icon: item.unread ? .circle : .mailOpen)
            }
          }
          if item.canRename {
            Button {
              renameDraft = item.title
              renamingItem = item
            } label: {
              Label("Rename…", image: .rename)
            }
          }
        }
        if item.canCreateSubSession, let summary = item.session {
          Button {
            app.open(.newSubSession(SessionRef(hostId: item.host.id, sessionId: summary.id)))
          } label: {
            Label("New sub-session", image: .subsession)
          }
        }
        if item.canResume || item.canStop || item.canArchive || item.canDelete { Divider() }
        if item.canResume {
          Button {
            store.resumeItem(item, in: app)
          } label: {
            Label("Resume", image: .play)
          }
        }
        if item.canStop {
          Button(role: .destructive) {
            store.stopItem(item, in: app)
          } label: {
            Label {
              item.task != nil ? Text("Stop workflow…") : Text("Stop")
            } icon: {
              Image(icon: .stopCircle)
            }
          }
          .destructiveMenuIcon()
        } else {
          if item.canArchive {
            Button {
              store.archiveItem(item, in: app)
            } label: {
              Label("Archive", image: .archive)
            }
          }
          if item.canDelete {
            Button(role: .destructive) {
              deletingItem = item
            } label: {
              Label("Delete…", image: .trash)
            }
            .destructiveMenuIcon()
          }
        }
      }
    }
  }

  private func openItem(_ item: OverviewWorkItem) {
    let route: AppRoute
    if let thread = item.inboxHandOff {
      route = thread.overviewMessageRoute
    } else if let detail = item.detailRoute {
      route = .overviewDetail(detail)
    } else {
      return
    }
    if inSplitList {
      app.openInPlace(route)
    } else {
      app.open(route)
    }
  }

  private func openDirect(_ item: OverviewWorkItem) {
    switch item.payload {
    case .workflow(let task):
      app.open(TaskRef(hostId: item.host.id, taskId: task.id))
    case .session(let summary, _, _, _):
      app.open(SessionRef(hostId: item.host.id, sessionId: summary.id), regular: inSplitList)
    case .routine(let routine):
      app.open(.routine(hostId: item.host.id, routineId: routine.id))
    case .inboxHandOff(let thread):
      let route: AppRoute = thread.overviewMessageRoute
      if inSplitList { app.openInPlace(route) } else { app.open(route) }
    }
  }
}

// MARK: - Top Bar (Normal + System Edit Mode)

private struct OverviewTopBarModifier: ViewModifier {
  let editing: Bool
  let visibleIds: [String]
  @Environment(AppModel.self) private var app

  func body(content: Content) -> some View {
    if editing {
      content
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
          editTopBar
        }
        .ignoresSafeArea(.keyboard, edges: .bottom)
    } else {
      content.tabTopBar(search: .app) {
        Button {
          withAnimation(.snappy(duration: 0.22)) {
            app.overviewStore.enterEditMode()
          }
        } label: {
          Text("Select")
            .font(Typography.scaled(15.5, .medium, relativeTo: .callout, maximumPointSize: 18))
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 15)
            .frame(minHeight: 40)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .yuyuGlass(in: Capsule(), interactive: true)
      }
    }
  }

  private var editTopBar: some View {
    let store = app.overviewStore
    let allSelected = !visibleIds.isEmpty && Set(visibleIds).isSubset(of: store.selectedIds)
    let count = store.selectedIds.count

    return ZStack {
      Text(count > 0 ? String(localized: "\(count) selected") : String(localized: "Select"))
        .font(Typography.scaled(17, .semibold, relativeTo: .headline, maximumPointSize: 20))
        .foregroundStyle(Palette.ink)
        .monospacedDigit()

      HStack {
        Button {
          store.toggleSelectAll(visibleIds: visibleIds)
        } label: {
          Text(allSelected ? "Deselect all" : "Select all")
            .font(Typography.scaled(15.5, .medium, relativeTo: .callout, maximumPointSize: 18))
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 15)
            .frame(minHeight: 40)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .yuyuGlass(in: Capsule(), interactive: true)

        Spacer(minLength: 0)

        Button {
          withAnimation(.snappy(duration: 0.22)) {
            store.exitEditMode()
          }
        } label: {
          Text("Done")
            .font(Typography.scaled(15.5, .semibold, relativeTo: .callout, maximumPointSize: 18))
            .foregroundStyle(Palette.primaryInk)
            .padding(.horizontal, 16)
            .frame(minHeight: 40)
            .background(Palette.primaryBg, in: Capsule())
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .padding(.horizontal, 16)
    .frame(maxWidth: .infinity)
    .frame(height: 52)
    .background(Palette.app.ignoresSafeArea(edges: .top))
  }
}

// MARK: - Horizontal Kind Filter Bar

private struct OverviewKindFilterBar: View {
  let counts: [OverviewKind: Int]
  @Binding var selected: OverviewKind

  var body: some View {
    let visibleKinds = OverviewKind.allCases.filter { $0 == .all || (counts[$0] ?? 0) > 0 }
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 7) {
        ForEach(visibleKinds) { kind in
          let isSelected = selected == kind
          let count = counts[kind] ?? 0
          Button {
            withAnimation(.snappy(duration: 0.2)) {
              selected = kind
            }
          } label: {
            HStack(spacing: 5) {
              Text(kindTitle(kind))
                .font(Typography.scaled(14.5, isSelected ? .semibold : .medium, relativeTo: .subheadline))
              if count > 0 {
                Text(verbatim: "\(count)")
                  .font(Typography.scaled(13, relativeTo: .caption))
                  .monospacedDigit()
              }
            }
            .foregroundStyle(isSelected ? Palette.onFill : Palette.ink2)
            .padding(.horizontal, 13)
            .padding(.vertical, 7)
            .frame(minHeight: 34)
            .background(isSelected ? Palette.inkFill : Palette.hover, in: Capsule())
            .frame(minHeight: 44)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(isSelected ? .isSelected : [])
        }
      }
      .padding(.horizontal, 16)
    }
    .padding(.bottom, 4)
  }

  private func kindTitle(_ kind: OverviewKind) -> LocalizedStringKey {
    switch kind {
    case .all: "All"
    case .workflow: "Workflows"
    case .session: "Sessions"
    case .bot: "Bots"
    case .routine: "Routines"
    }
  }
}

// MARK: - While You Were Away Card

private struct OverviewAwayCard: View {
  let durationMs: Double
  let waitingEntries: [OverviewWaitingEntry]
  let summaries: [InboxSenderThread]
  let onDismiss: () -> Void
  let onReviewWaiting: () -> Void
  let onOpenSummary: (InboxSenderThread) -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Text("While you were away")
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
        Text(verbatim: InboxTimeFormat.duration(durationMs))
          .font(Typography.scaled(13.5, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .monospacedDigit()
        Spacer(minLength: 4)
        Button(action: onDismiss) {
          HStack(spacing: 4) {
            Image(icon: .check).font(Typography.icon(14, .semibold))
            Text("Got it")
              .font(Typography.scaled(14, .medium, relativeTo: .footnote))
          }
          .foregroundStyle(Palette.ink2)
          .frame(minHeight: 44)
          .padding(.horizontal, 8)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
      .padding(.leading, 15)
      .padding(.trailing, 8)

      if !waitingEntries.isEmpty {
        Rectangle().fill(Palette.lineSubtle).frame(height: 0.5)
        Button(action: onReviewWaiting) {
          HStack(spacing: 11) {
            Image(icon: .userCheck)
              .font(Typography.icon(19))
              .foregroundStyle(Palette.att)
              .frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
              Text(
                waitingEntries.count == 1
                  ? String(localized: "1 item needs you")
                  : String(localized: "\(waitingEntries.count) items need you")
              )
              .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink)
              Text(verbatim: waitingEntries.map(\.title).joined(separator: ", "))
                .font(Typography.scaled(13.5, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Text("Review")
              .font(Typography.scaled(13, .semibold, relativeTo: .caption))
              .foregroundStyle(Palette.primaryInk)
              .padding(.horizontal, 11)
              .padding(.vertical, 6)
              .background(Palette.primaryBg, in: Capsule())
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 10)
          .frame(minHeight: 56)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
      }

      ForEach(summaries) { thread in
        let info = InboxSenderInfo.resolve(thread: thread, in: app)
        let kind = thread.latest.kind
        let isFailed = kind == .failed
        let isHandOff = kind == .handOff
        Rectangle().fill(Palette.lineSubtle).frame(height: 0.5)
        Button {
          onOpenSummary(thread)
        } label: {
          HStack(spacing: 11) {
            if isFailed {
              Image(icon: .alert)
                .font(Typography.icon(18, .semibold))
                .foregroundStyle(Palette.dangerStrong)
                .frame(width: 24)
            } else if isHandOff {
              Image(icon: .userCheck)
                .font(Typography.icon(18, .semibold))
                .foregroundStyle(Palette.att)
                .frame(width: 24)
            } else if kind == .defaultChosen {
              Image(icon: .info)
                .font(Typography.icon(18, .semibold))
                .foregroundStyle(Palette.control)
                .frame(width: 24)
            } else {
              Image(icon: .check)
                .font(Typography.icon(18, .semibold))
                .foregroundStyle(Palette.success)
                .frame(width: 24)
            }
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: thread.latest.title)
                .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
                .foregroundStyle(isFailed ? Palette.danger : Palette.ink)
                .lineLimit(1)
              Text(verbatim: info.subtitle.isEmpty ? info.name : "\(info.name), \(info.subtitle)")
                .font(Typography.scaled(13.5, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            OverviewUnreadTag()
            Image(icon: .chevronRight)
              .font(Typography.icon(14))
              .foregroundStyle(Palette.ink3)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 10)
          .frame(minHeight: 56)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
      }
    }
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .strokeBorder(Palette.line, lineWidth: 0.75)
    )
    .padding(.horizontal, 16)
    .padding(.top, 4)
    .padding(.bottom, 12)
  }
}

// MARK: - Project Section Header & Work Row

private struct OverviewProjectHeader: View {
  let group: OverviewProjectGroup
  let folded: Bool
  let onToggle: () -> Void

  var body: some View {
    Button(action: onToggle) {
      HStack(spacing: 7) {
        Text(verbatim: group.name)
          .font(Typography.scaled(15, .semibold, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        Text(verbatim: "\(group.items.count)")
          .font(Typography.scaled(14, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .monospacedDigit()
        Spacer(minLength: 6)
        if folded {
          if group.waitingCount > 0 {
            Text("\(group.waitingCount) need you")
              .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
              .foregroundStyle(Palette.att)
              .padding(.horizontal, 8)
              .frame(height: 22)
              .background(Palette.attTint, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
          }
          if group.runningCount > 0 {
            Text("\(group.runningCount) running")
              .font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.ink3)
          }
        }
        Image(icon: .chevronDown)
          .font(Typography.icon(14))
          .foregroundStyle(Palette.ink3)
          .rotationEffect(.degrees(folded ? -90 : 0))
      }
      .padding(.horizontal, 16)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(.isHeader)
  }
}

private struct OverviewWorkRow: View {
  let item: OverviewWorkItem
  let editing: Bool
  let selected: Bool
  let expandedFlow: Bool
  let subSessionsExpanded: Bool
  let onTap: () -> Void
  let onToggleSubSessions: () -> Void
  let onOpenSubSession: (SessionSummary) -> Void
  let onResume: () -> Void

  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let timestamp = item.host.clock.local(item.updatedAt)

    VStack(alignment: .leading, spacing: 0) {
      Button(action: onTap) {
        HStack(alignment: .top, spacing: 12) {
          leadingMark
            .frame(width: 24, height: 22)
            .padding(.top, 1)

          VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .center, spacing: 7) {
              Text(verbatim: item.title)
                .font(Typography.scaled(16.5, .semibold, relativeTo: .body))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)

              if let bot = item.bot {
                BotAvatarView(
                  avatar: bot.avatar,
                  size: 19,
                  host: item.host,
                  botId: bot.id,
                  fallbackName: item.botName ?? bot.name
                )
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
              }

              if let task = item.task {
                HStack(spacing: 3) {
                  Image(icon: .workflow).font(Typography.icon(11))
                  Text(verbatim: task.shownWorkflowName)
                    .font(Typography.scaled(11.5, .medium, relativeTo: .caption2))
                    .lineLimit(1)
                }
                .foregroundStyle(Palette.ink2)
                .padding(.horizontal, 6)
                .frame(height: 20)
                .background(Palette.hover, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
              }

              if !item.subSessions.isEmpty && !editing {
                Button(action: onToggleSubSessions) {
                  HStack(spacing: 3) {
                    Text(
                      item.subSessions.count == 1
                        ? String(localized: "1 sub-session")
                        : String(localized: "\(item.subSessions.count) sub-sessions")
                    )
                    .font(Typography.scaled(12, relativeTo: .caption2))
                    Image(icon: .chevronDown)
                      .font(Typography.icon(10.5))
                      .rotationEffect(.degrees(subSessionsExpanded ? 180 : 0))
                  }
                  .foregroundStyle(Palette.ink2)
                  .padding(.horizontal, 7)
                  .frame(height: 22)
                  .background(Palette.hover, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                }
                .buttonStyle(.plain)
              }

              Spacer(minLength: 4)

              TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(verbatim: InboxTimeFormat.listTime(timestamp, now: context.date))
                  .font(Typography.scaled(13.5, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink3)
                  .monospacedDigit()
                  .fixedSize()
              }
            }

            HStack(alignment: .center, spacing: 7) {
              let running = item.bucket == .running && item.session != nil
              Group {
                if running {
                  HomeCardDetail.activity(item.activityLine)
                } else {
                  Text(verbatim: item.activityLine).lineLimit(type.isAccessibilitySize ? 2 : 1)
                }
              }
              .font(Typography.scaled(14.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink2)
              .frame(maxWidth: .infinity, alignment: .leading)

              if let progress = item.stepProgress {
                Text(verbatim: "\(progress.current)/\(progress.total)")
                  .font(Typography.scaled(13, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink3)
                  .monospacedDigit()
                  .fixedSize()
              }

              if !editing {
                trailingIndicator
              }
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .frame(minHeight: 64, alignment: .topLeading)
        .background(selected ? Palette.controlTint : Color.clear)
        .contentShape(Rectangle())
      }
      .buttonStyle(RowPressStyle())

      if let task = item.task, !task.steps.isEmpty {
        OverviewMiniFlowchart(
          task: task,
          host: item.host,
          mode: expandedFlow ? .expanded : .compact
        )
        .padding(.leading, expandedFlow ? 16 : 52)
        .padding(.trailing, 16)
        .padding(.bottom, 10)
        .background(selected ? Palette.controlTint : Color.clear)
        .onTapGesture(perform: onTap)
      }

      if subSessionsExpanded && !item.subSessions.isEmpty {
        VStack(spacing: 0) {
          ForEach(item.subSessions) { sub in
            Button {
              onOpenSubSession(sub)
            } label: {
              HStack(spacing: 8) {
                AgentMark(sub.agentId, size: 15)
                Text(verbatim: sub.shownTitle)
                  .font(Typography.scaled(14, relativeTo: .subheadline))
                  .foregroundStyle(Palette.ink)
                  .lineLimit(1)
                  .frame(maxWidth: .infinity, alignment: .leading)
                if sub.waits {
                  Text("Needs you")
                    .font(Typography.scaled(12, .semibold, relativeTo: .caption))
                    .foregroundStyle(Palette.att)
                } else if sub.working {
                  Text("Running")
                    .font(Typography.scaled(13, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink3)
                } else {
                  Text("Done")
                    .font(Typography.scaled(13, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink3)
                }
              }
              .padding(.leading, 12)
              .padding(.trailing, 16)
              .frame(minHeight: 40)
              .contentShape(Rectangle())
            }
            .buttonStyle(RowPressStyle())
          }
        }
        .overlay(alignment: .leading) {
          Rectangle()
            .fill(Palette.line)
            .frame(width: 1.5)
        }
        .padding(.leading, 52)
        .padding(.bottom, 6)
      }
    }
  }

  @ViewBuilder
  private var leadingMark: some View {
    if editing {
      ZStack {
        Circle()
          .fill(selected ? Palette.primaryBg : Color.clear)
        Circle()
          .strokeBorder(selected ? Palette.control : Palette.lineStrong, lineWidth: 1.75)
        if selected {
          Image(icon: .check)
            .font(Typography.icon(12, .bold))
            .foregroundStyle(Palette.primaryInk)
        }
      }
      .frame(width: 22, height: 22)
    } else if item.bucket == .doneUnread {
      Image(icon: .check)
        .font(Typography.icon(19, .semibold))
        .foregroundStyle(Palette.primaryInk)
    } else if let task = item.task {
      TaskRing(
        states: task.steps.isEmpty ? [item.bucket == .waiting ? .needsYou : .running] : task.steps.map(\.state),
        ended: task.status != .running,
        size: 20,
        line: 2.4
      )
    } else if item.bucket == .stopped {
      Image(icon: .pause)
        .font(Typography.icon(18))
        .foregroundStyle(Palette.ink3)
    } else if let progress = item.stepProgress {
      OverviewProgressRing(
        done: progress.current - 1,
        total: progress.total,
        waiting: item.bucket == .waiting
      )
    } else if item.bucket == .running {
      DotMatrix(size: 14, tint: Palette.ink2, live: item.host.state.isConnected)
    } else if item.routine != nil {
      Image(icon: .alert)
        .font(Typography.icon(19))
        .foregroundStyle(Palette.att)
    } else if item.bucket == .waiting {
      Image(icon: .userCheck)
        .font(Typography.icon(19))
        .foregroundStyle(Palette.att)
    } else if let session = item.session {
      AgentMark(session.agentId, size: 19)
    } else {
      Image(icon: .clock)
        .font(Typography.icon(18))
        .foregroundStyle(Palette.ink3)
    }
  }

  @ViewBuilder
  private var trailingIndicator: some View {
    if item.bucket == .waiting {
      Text("Needs you")
        .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
        .foregroundStyle(Palette.att)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Palette.attTint, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        .fixedSize()
    } else if item.isStoppedWorkflow {
      Text("Stopped")
        .font(Typography.scaled(13, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)
        .fixedSize()
    } else if item.canResume {
      Button(action: onResume) {
        Text("Resume")
          .font(Typography.scaled(13, .semibold, relativeTo: .caption))
          .foregroundStyle(Palette.primaryInk)
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
          .background(Palette.primaryBg, in: Capsule())
          .frame(minHeight: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .fixedSize()
    } else if item.bucket == .doneUnread && item.unread {
      OverviewUnreadTag()
    }
  }
}

private struct OverviewUnreadTag: View {
  var body: some View {
    Text("Unread")
      .font(Typography.scaled(12.5, .semibold, relativeTo: .caption))
      .foregroundStyle(Palette.primaryInk)
      .padding(.horizontal, 8)
      .padding(.vertical, 3)
      .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      .fixedSize()
  }
}

private struct OverviewProgressRing: View {
  let done: Int
  let total: Int
  let waiting: Bool

  var body: some View {
    let fraction = max(0.08, min(1, CGFloat(max(done, 0)) / CGFloat(max(total, 1))))
    ZStack {
      Circle()
        .stroke(Palette.lineStrong.opacity(0.65), lineWidth: 2.6)
      Circle()
        .trim(from: 0, to: fraction)
        .stroke(waiting ? Palette.att : Palette.ink2, style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
        .rotationEffect(.degrees(-90))
    }
    .frame(width: 20, height: 20)
  }
}

// MARK: - Empty State

private struct OverviewEmptyState: View {
  let kind: OverviewKind
  let action: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      Image(icon: .overview)
        .font(Typography.icon(28))
        .foregroundStyle(Palette.ink3)
      Text(kind == .all ? "Nothing running or waiting" : "Nothing in this view")
        .font(Typography.scaled(19, .semibold, relativeTo: .title3))
        .foregroundStyle(Palette.ink)
        .padding(.top, 12)
      Text("Active sessions, workflows, Bot tasks, and routines appear here as soon as they start.")
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink2)
        .lineSpacing(3)
        .multilineTextAlignment(.center)
        .padding(.top, 5)
      Button(kind == .all ? "New session" : "Show all", action: action)
        .buttonStyle(.primary)
        .padding(.top, 18)
    }
    .padding(.horizontal, 44)
    .padding(.bottom, 76)
    .frame(maxWidth: 420)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

// MARK: - Unified Step-by-Step Waiting Review Drawer ("Review" from While You Were Away)

extension NeedItem {
  /// In-place changes can leave the host, session and request IDs unchanged.
  func reviewKey(in store: RequestStore) -> String {
    let key = answersId(store.view(self))
    guard let request = ask(store.asks) else { return key }
    return "\(key)\t\(request.scrollKey)"
  }
}

/// One approval policy for the Overview detail, the review queue and the request bar.
struct OverviewRequestBody: View {
  let item: NeedItem
  var openBelow = false
  let open: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let store = app.requests
    let view = store.view(item)
    if let request = item.ask(store.asks), needsFullReview(request) {
      AskCard(icon: request.icon, title: item.line(store.asks, view: view), risk: request.risk)
      OpenCapsule(title: Text("Review"), action: open)
    } else {
      NeedBody(item: item, asks: store.asks, view: view, openBelow: openBelow, open: open)
        .disabled(!item.host.state.isConnected || app.lock.locked || app.lock.unlocking)
    }
  }

  private func needsFullReview(_ request: OpenRequest) -> Bool {
    // yuyu: These are full request cards. RequestCard checks folded content and limits
    // destructive and must-ask permissions to one use, even when shortcuts are unavailable.
    switch request {
    case .plan(let tool), .questions(let tool):
      return AskedSubject(tool).isCut
    default:
      return request.isMissing
    }
  }
}

/// Steps through every waiting item across all computers (both blocking requests and
/// waiting Inbox hand-offs) starting from item 1, automatically advancing to the next item once the
/// current one is answered and dismissing cleanly when none remain.
struct OverviewWaitingReviewDrawer: View {
  @Environment(AppModel.self) private var app
  @Environment(\.putAway) private var putAway
  @Environment(\.openURL) private var openURL
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var shownId: String?
  @State private var chosenId: String?
  @State private var place = 0
  @State private var forward = true

  var body: some View {
    let entries = app.overviewStore.waitingEntries(in: app).flatMap(\.reviewPages)
    let index = entries.firstIndex { $0.id == shownId } ?? min(place, max(entries.count - 1, 0))
    let entry = entries.indices.contains(index) ? entries[index] : nil
    let primaryNeed = entry?.primaryNeed
    let answersId = primaryNeed.map { $0.reviewKey(in: app.requests) }

    VStack(spacing: 0) {
      DrawerBar(title: entries.count > 1 ? Text("\(index + 1) of \(entries.count)") : Text("Needs you")) {
        if entries.count > 1 {
          GlassButton(.chevronRight, label: "Shows the next request") {
            turn(1, in: entries, from: index)
          }
        }
      }

      if let toast = app.toast, toast.id == app.requests.goneNote {
        Banner(icon: .info) { Text(verbatim: toast.message).fixedSize(horizontal: false, vertical: true) }
          .padding(.horizontal, 20)
          .padding(.bottom, 10)
          .transition(.opacity)
      }

      VStack(spacing: 0) {
        if let entry {
          entryPage(entry)
            .id(entry.id)
            .transition(
              reduceMotion
                ? .identity
                : .asymmetric(
                  insertion: .move(edge: forward ? .trailing : .leading).combined(with: .opacity),
                  removal: .opacity
                )
            )
        }
      }
      .padding(.horizontal, 20)
      .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: entry?.id)
      .holdsAnswers(
        answersId,
        chosen: chosenId,
        answeredHere: { app.requests.asks.answeredHere(itemId: $0, now: answersId.map { [$0] } ?? []) }
      ) {
        primaryNeed.map { InboxCopy.blockingTitle(for: $0, asks: app.requests.asks, view: app.requests.view($0)) }
      }
      .simultaneousGesture(swipe(in: entries, from: index), including: entries.count > 1 ? .all : .subviews)
    }
    .padding(.bottom, 6)
    .drawerHeight(.fit, fill: Palette.panel)
    .yuyuProtectedSurface()
    .onChange(of: entries.map(\.id), initial: true) { _, ids in
      guard !ids.isEmpty else {
        putAway()
        return
      }
      if let shownId, ids.contains(shownId) {
        place = ids.firstIndex(of: shownId) ?? place
      } else {
        // The shown item was answered: advance automatically to the next waiting item.
        let next = min(place, ids.count - 1)
        forward = true
        shownId = ids[next]
        place = next
      }
    }
    .onChange(of: app.navigationMarker) { old, now in
      if old != now { putAway() }
    }
  }

  private func open(_ item: NeedItem) {
    putAway()
    item.open(in: app, regular: app.usesSplitSelection)
  }

  @ViewBuilder
  private func entryPage(_ entry: OverviewWaitingEntry) -> some View {
    switch entry.kind {
    case .need(let items):
      if let item = items.first {
        let store = app.requests
        let view = store.view(item)
        VStack(alignment: .leading, spacing: 8) {
          Button {
            open(item)
          } label: {
            NeedHead(item: item, open: true, asks: store.asks, view: view)
          }
          .buttonStyle(.plain)
          .accessibilityHint(Text("Opens the session"))
          OverviewRequestBody(item: item) { open(item) }
        }
      }

    case .handOff(let thread):
      handOffPage(thread, entryId: entry.id)
        .holdsAnswers(ofCards: [thread.latest.answerKey(hostId: thread.hostId)], asks: app.requests.asks)
    }
  }

  private func open(_ thread: InboxSenderThread) {
    putAway()
    if app.usesSplitSelection {
      app.openInPlace(thread.overviewMessageRoute)
    } else {
      app.open(thread.overviewMessageRoute)
    }
  }

  private func handOffPage(_ thread: InboxSenderThread, entryId: String) -> some View {
    let info = InboxSenderInfo.resolve(thread: thread, in: app)
    let item = thread.latest
    let route = InboxDetailRoute.message(hostId: thread.hostId, itemId: item.id)
    let draft = app.agentInbox[draft: route]

    return VStack(alignment: .leading, spacing: 12) {
      Button {
        open(thread)
      } label: {
        HStack(spacing: 10) {
          AgentMark(info.agentId ?? "", size: 20)
          VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: info.name)
              .font(Typography.scaled(15.5, .semibold, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            if !info.subtitle.isEmpty {
              Text(verbatim: info.subtitle)
                .font(Typography.scaled(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
            }
          }
          Spacer(minLength: 0)
          Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      VStack(alignment: .leading, spacing: 8) {
        Text(verbatim: item.title)
          .font(Typography.scaled(17, .semibold, relativeTo: .headline))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)

        if let context = item.context, !context.isEmpty {
          Text(verbatim: context)
            .font(Typography.scaled(14.5, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
        }

        if let link = item.link, let url = InboxAttachmentResolver.safeExternalURL(link.url) {
          Button {
            openURL(url)
          } label: {
            HStack(spacing: 8) {
              Image(icon: .globe).font(Typography.icon(15)).foregroundStyle(Palette.control)
              Text(verbatim: link.label)
                .font(Typography.scaled(14, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.control)
                .lineLimit(1)
              Spacer(minLength: 0)
              Image(icon: .external).font(Typography.icon(13)).foregroundStyle(Palette.ink3)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
          .buttonStyle(.plain)
        }
      }
      .padding(14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))

      if let error = app.agentInbox.error(for: "\(thread.hostId)/\(item.id)") {
        Banner(tone: .bad, icon: .alert) { Text(verbatim: error).fixedSize(horizontal: false, vertical: true) }
      }

      // Never approve an unseen choice, suggestion or attachment from the compact card.
      if let host = info.host, canReplyInline(item: item, draft: draft) {
        handOffReply(host: host, thread: thread, entryId: entryId, route: route, draft: draft)
      } else {
        OpenCapsule(title: Text("Review")) { open(thread) }
      }
    }
  }

  private func canReplyInline(item: AgentInboxItem, draft: InboxReplyDraft) -> Bool {
    item.kind == .handOff && item.status == .open && item.autoArchiveSummary != true
      && (item.renderKind == .question || item.renderKind == .report)
      && item.options?.isEmpty != false && item.facts?.isEmpty != false && item.artifacts?.isEmpty != false
      && item.notDone?.isEmpty != false
      && (item.link == nil || InboxAttachmentResolver.safeExternalURL(item.link?.url) != nil)
      && draft.selectedOptionId == nil && draft.suggestion == nil
  }

  private func handOffReply(
    host: HostModel, thread: InboxSenderThread, entryId: String, route: InboxDetailRoute, draft: InboxReplyDraft
  ) -> some View {
    let item = thread.latest
    let inbox = app.agentInbox
    let generation = host.welcomeGeneration
    let sending = inbox.isSending(hostId: thread.hostId, itemId: item.id)
    let text = Binding(
      get: { inbox[draft: route].text },
      set: { value in
        guard app.host(thread.hostId) === host, !app.lock.locked else { return }
        inbox[draft: route].text = value
      }
    )
    return HStack(spacing: 8) {
      TextField("Reply…", text: text)
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .background(Palette.card, in: Capsule())
        .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.75))

      Button {
        Task { @MainActor in
          guard !app.lock.locked, !app.lock.unlocking, shownId == entryId,
            app.host(thread.hostId) === host, host.state.isConnected, host.welcomeGeneration == generation,
            !inbox.isSending(hostId: thread.hostId, itemId: item.id), !inbox.isArchived(item, on: host),
            inbox[draft: route] == draft,
            let current = app.overviewStore.waitingEntries(in: app).first(where: { $0.id == entryId }),
            current.handOffThread?.latest.answerTarget == item.answerTarget
          else { return }
          if draft.hasNote {
            await inbox.sendReply(host: host, thread: thread, draft: draft)
          } else {
            let submission = AgentInboxHandOffSubmission.resolve(
              item: item, selectedOption: draft.activeOption(for: item))
            await inbox.answer(
              host: host, item: item, answer: submission.answer, draft: draft, label: String(localized: "Done"))
          }
        }
      } label: {
        (draft.hasNote ? Text("Send") : Text("Done"))
          .font(Typography.scaled(15, .semibold, relativeTo: .callout))
          .foregroundStyle(Palette.primaryInk)
          .padding(.horizontal, 16)
          .frame(minHeight: 44)
          .background(Palette.primaryBg, in: Capsule())
      }
      .buttonStyle(.plain)
      .disabled(!host.state.isConnected || sending || inbox.isArchived(item, on: host))
    }
    .id(route)
    .disabled(app.lock.locked || app.lock.unlocking)
    .padding(.bottom, 6)
  }

  private func turn(_ delta: Int, in entries: [OverviewWaitingEntry], from index: Int) {
    guard !entries.isEmpty else { return }
    let next = (index + delta + entries.count) % entries.count
    forward = delta > 0
    shownId = entries[next].id
    chosenId = entries[next].primaryNeed.map { $0.reviewKey(in: app.requests) }
    place = next
  }

  private func swipe(in entries: [OverviewWaitingEntry], from index: Int) -> some Gesture {
    DragGesture(minimumDistance: 24).onEnded { value in
      guard abs(value.translation.width) > abs(value.translation.height) * 1.5 else { return }
      let delta = value.translation.width < 0 ? 1 : -1
      guard entries.indices.contains(index + delta) else { return }
      turn(delta, in: entries, from: index)
    }
  }
}
