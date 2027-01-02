import SwiftUI
import YuyuKit

/// Shared sizes for Home headers, notices and the session picker.
enum HomeSize {
  static let row: CGFloat = 44
  static let part: CGFloat = 36
  static let edge: CGFloat = 16
  /// A project's or a computer's mark, 24 wide.
  static let mark: CGFloat = 24
  static let session: CGFloat = 50
  static let work: CGFloat = 77
}

/// The one mark at a row's end.
enum HomeRowEnd: Equatable {
  case none
  case waits
  case runs(live: Bool, step: String?)
  case counts(waiting: Bool, running: Int, live: Bool)
  case limitWait(String, spoken: String)
  case limitStopped
  case failed(Bool)
  case done
  case unread
  case time(String)
  case pull(PullRequestRef, unread: Bool)

  @MainActor
  static func of(_ node: HomeNode, run: RunLine?, rolledUp: Bool = true) -> HomeRowEnd {
    let waits = rolledUp ? node.needsYou : (node.ownWaits || node.askingSubagent != nil)
    if waits { return .waits }
    if let task = node.task, task.status == .running {
      if task.error { return .failed(false) }
      let step = task.at.map { _ in "\(task.workflowStepAt)/\(task.steps.count)" }
      if node.overviewRunning == true { return .runs(live: node.host.state.isConnected, step: step) }
      return .time(step ?? "")
    }
    let runs = rolledUp ? (HomeGroup(node) == .running) : (node.ownRuns || node.allSubagents.contains(where: \.working))
    if runs {
      return .runs(live: node.host.state.isConnected, step: run?.plan.map { "\($0.number)/\($0.total)" })
    }
    if let session = node.session, let limitState = limitEnd(for: session, host: node.host) {
      return limitState
    }
    switch node.session.flatMap(RowEnding.init) {
    case .limit?: return .failed(true)
    case .failed?: return .failed(false)
    default: break
    }
    let unseen = rolledUp ? node.core.hasUnread : node.unseen
    if let pull = node.session?.pr { return .pull(pull, unread: unseen) }
    if unseen { return .unread }
    return node.updatedAt > 0 ? .time(RelativeTime.brief(node.host.clock.local(node.updatedAt))) : .none
  }

  @MainActor
  static func of(_ child: HomeChild, host: HostModel, run: RunLine?) -> HomeRowEnd {
    if child.waits { return .waits }
    if case .step(let step, _) = child.kind, step.state == .needsYou { return .waits }
    if child.running {
      return .runs(live: host.state.isConnected, step: run?.plan.map { "\($0.number)/\($0.total)" })
    }
    if let session = child.session, let limitState = limitEnd(for: session, host: host) {
      return limitState
    }
    switch child.session.flatMap(RowEnding.init) {
    case .limit?: return .failed(true)
    case .failed?: return .failed(false)
    default: break
    }
    if case .step(let step, let session) = child.kind {
      switch step.state {
      case .error: return .failed(false)
      case .done:
        if session?.attention == .unread { return .unread }
        return .done
      default: break
      }
    }
    let unseen = child.session?.attention == .unread
    if let pull = child.session?.pr { return .pull(pull, unread: unseen) }
    if unseen { return .unread }
    return child.updatedAt > 0 ? .time(RelativeTime.brief(host.clock.local(child.updatedAt))) : .none
  }

  /// Quota-exhausted wait/stop badge for hosts reporting `lastTurn.continuesAt` (number or null).
  /// Older Yuyu hosts report a schedule without a per-agent policy. Keep their "Limit" label.
  @MainActor
  static func limitEnd(for session: SessionSummary, host: HostModel) -> HomeRowEnd? {
    guard host.supportsQuotaPolicy, !session.working,
      session.status == .ready || session.status == .closed,
      let turn = session.lastTurn,
      turn.isQuotaLimit,
      let schedule = turn.continueSchedule
    else { return nil }

    let now = Date.now.timeIntervalSince1970 * 1000
    switch schedule {
    case .at(let ms):
      let localMs = host.clock.local(ms)
      guard localMs > now else { return nil }
      let isToday = Calendar.current.isDateInToday(UsageFormat.date(localMs))
      let display: String =
        if isToday {
          String(localized: "Continues \(UsageFormat.clock(localMs))")
        } else {
          String(localized: "Continues on \(UsageFormat.resetShort(localMs))")
        }
      let fullTime = UsageFormat.reset(localMs)
      let spoken = String(localized: "Continues at \(fullTime)")
      return .limitWait(display, spoken: spoken)
    case .stopped:
      let resetsAt = turn.limit?.resetsAt ?? turn.retryAt
      if let resetsAt, host.clock.local(resetsAt) <= now { return nil }
      return .limitStopped
    }
  }
}

struct HomeRowEndView: View {
  let end: HomeRowEnd

  init(_ end: HomeRowEnd) { self.end = end }

  private var wraps: Bool {
    switch end {
    case .waits, .counts(waiting: true, running: _, live: _): true
    default: false
    }
  }

  var body: some View {
    Group {
      switch end {
      case .none: EmptyView()
      case .waits: Pill("Needs you", tone: .fox, lineLimit: 2, fixed: false)
      case .runs(let live, let step):
        HStack(spacing: 6) {
          if let step { Text(verbatim: step).foregroundStyle(Palette.ink3) }
          DotMatrix(phase: .chase, size: 14, tint: Palette.attDot, live: live).frame(width: 18)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Running")
        .accessibilityValue(Text(verbatim: step ?? ""))
      case .counts(let waiting, let running, let live):
        HStack(spacing: 5) {
          if waiting { WaitDot(size: 9, still: true).frame(width: 18).accessibilityLabel("Needs you") }
          if running > 0 {
            DotMatrix(size: 14, tint: Palette.attDot, live: live)
            Text(running, format: .number).fontWeight(.medium).foregroundStyle(Palette.ink2)
              .accessibilityLabel(Text("\(running) running"))
          }
        }
      case .limitWait(let text, let spoken):
        Text(verbatim: text)
          .foregroundStyle(Palette.ink2)
          .accessibilityLabel(Text(verbatim: spoken))
      case .limitStopped:
        Text(LocalizedStringResource("atLimit.home.stopped", defaultValue: "Stopped").shown)
          .fontWeight(.medium)
          .foregroundStyle(Palette.warning)
      case .failed(let limited):
        Text(limited ? "Limit" : "Failed").fontWeight(.medium).foregroundStyle(Palette.danger)
      case .done:
        Image(icon: .check)
          .font(Typography.icon(13, .semibold))
          .foregroundStyle(Palette.success)
          .frame(width: 18)
          .accessibilityLabel("Done")
      case .unread: unread
      case .time(let text): Text(verbatim: text).foregroundStyle(Palette.ink3)
      case .pull(let pull, let unseen):
        HStack(spacing: 6) {
          HStack(spacing: 3) {
            Image(icon: .pr).font(Typography.icon(15))
            Text(verbatim: String(pull.number))
          }
          .foregroundStyle(Self.color(pull.state))
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("Pull request #\(String(pull.number))")
          if unseen { unread }
        }
      }
    }
    .font(Typography.scaled(15, relativeTo: .subheadline))
    .monospacedDigit()
    .lineLimit(1)
    .fixedSize(horizontal: !wraps, vertical: true)
  }

  private var unread: some View {
    Circle().fill(Palette.control).frame(width: 8, height: 8).frame(width: 18).accessibilityLabel("Unread")
  }

  static func color(_ state: String) -> Color {
    switch state {
    case "merged": Palette.ghMerged
    case "closed": Palette.ghClosed
    case "draft": Palette.ghDraft
    default: Palette.ghOpen
    }
  }
}

extension RelativeTime {
  /// The shortest a row can say it: "Now", "4m", "3h", "2d", then the day.
  static func brief(_ ms: Double, now: Date = .now) -> String {
    guard ms.isFinite else { return "" }
    let date = Date(timeIntervalSince1970: ms / 1000)
    let seconds = now.timeIntervalSince(date)
    guard seconds.isFinite else { return "" }
    if seconds < 60 { return String(localized: "Now") }
    if seconds < 3600 { return String(localized: "\(Int(seconds / 60))m") }
    if seconds < 86_400 { return String(localized: "\(Int(seconds / 3600))h") }
    if seconds < 7 * 86_400 { return String(localized: "\(Int(seconds / 86_400))d") }
    return date.formatted(.dateTime.month(.abbreviated).day())
  }
}

/// A row of Home: its height, its indent, dimmed while its computer is away, and the wash under it
/// when it is the one open beside the list.
struct HomeRowFrame: ViewModifier {
  var height = HomeSize.row
  var leading = HomeSize.edge
  var trailing = HomeSize.edge
  var dim = false
  var selected = false

  func body(content: Content) -> some View {
    content
      .frame(maxWidth: .infinity, alignment: .leading)
      .frame(minHeight: height)
      .padding(.leading, leading)
      .padding(.trailing, trailing)
      .grayscale(dim ? 1 : 0)
      .opacity(dim ? 0.62 : 1)
      .homeRowSelection(selected)
      .contentShape(Rectangle())
  }
}

extension View {
  func homeRowSelection(_ selected: Bool) -> some View {
    background {
      if selected {
        RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Palette.selected).padding(.horizontal, 6)
      }
    }
  }

  func homeRow(
    _ height: CGFloat = HomeSize.row, leading: CGFloat = HomeSize.edge, trailing: CGFloat = HomeSize.edge,
    dim: Bool = false, selected: Bool = false
  ) -> some View {
    modifier(HomeRowFrame(height: height, leading: leading, trailing: trailing, dim: dim, selected: selected))
  }
}

/// A computer's heading, which stays at the top while its rows scroll. A tap folds the computer
/// away, and then it says what waits and what runs there.
struct HomeComputerHeader: View {
  let host: HostModel
  let folded: Bool
  let first: Bool
  let waiting: Int
  let running: Int
  /// Its state stands in a row of its own under the heading, which then folds nothing.
  var stateBelow = false
  /// True when the enclosing section header attaches a native `UIContextMenuInteraction`.
  var hasHeaderContextMenu = false
  let toggle: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    HStack(spacing: 0) {
      Button(action: toggle) {
        HomeDeviceTitle(
          name: host.displayName, connection: connection, open: !folded,
          counts: HomeTitleCounts(waiting: waiting, running: running, live: host.state.isConnected)
        )
        .padding(.trailing, 6)
      }
      .buttonStyle(HomeTitlePressStyle())
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      .accessibilityHint(
        stateBelow
          ? Text(verbatim: "") : folded ? Text("Double-tap to expand") : Text("Double-tap to collapse"))
      if !host.isOffline {
        PopButton(items: { HomeAdd.items(on: host, app: app, named: true) }) {
          PlusLabel.home(height: HomeSize.row)
        }
        .buttonStyle(.plain)
        .padding(.trailing, 4)
        .disabled(!host.state.isConnected)
        .accessibilityLabel("Add to \(host.displayName)")
      }
    }
    .padding(.leading, 24).padding(.trailing, host.isOffline ? 24 : 12)
    .grayscale(host.isOffline ? 1 : 0).opacity(host.isOffline ? 0.62 : 1)
    .contextMenu {
      Button {
        app.pickComputer(host.id)
      } label: {
        Label("Show only \(host.displayName)", image: .filter)
      }
      Button {
        app.open(.host(host.id))
      } label: {
        Label("Open \(host.displayName)", image: .laptop)
      }
    }
    .padding(.top, first ? 0 : 14)
  }

  private var connection: Text {
    if stateBelow || host.signal == .failed { return Text(verbatim: "") }
    if case .hostOffline(let since?) = host.state {
      return HomeCardStatus.joined([Text("Offline"), HomeCardStatus.time(since.timeIntervalSince1970 * 1000)])
    }
    return Text(verbatim: host.compactHeaderConnection())
      .foregroundStyle(host.state == .reconnecting ? Palette.warning : Palette.ink3)
  }
}

/// Home's Pinned section heading: matches `HomeComputerHeader` in by-computer mode and
/// `HomePartHeader` in flat / single-computer mode, with item count and fold state.
struct HomePinnedHeader: View {
  let count: Int
  let folded: Bool
  let byComputer: Bool
  let waiting: Int
  let running: Int
  let toggle: () -> Void

  var body: some View {
    Button(action: toggle) {
      HStack(spacing: byComputer ? 10 : 8) {
        if byComputer {
          Image(icon: .pin).font(Typography.icon(18)).frame(width: HomeSize.mark)
          Text("Pinned").font(Typography.scaled(16, .semibold, relativeTo: .callout))
        } else {
          Text("Pinned").font(Typography.scaled(15, .medium, relativeTo: .subheadline))
        }
        Text(count, format: .number)
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .monospacedDigit()
          .foregroundStyle(Palette.faint)
        Spacer(minLength: 8)
        if folded {
          HStack(spacing: 5) {
            if waiting > 0 {
              Text("Needs you")
              Text(waiting, format: .number)
            }
            if running > 0 {
              Text("Running")
                .padding(.leading, waiting > 0 ? 6 : 0)
              Text(running, format: .number)
            }
          }
          .font(Typography.scaled(15, relativeTo: .subheadline)).monospacedDigit().foregroundStyle(Palette.ink2)
          .padding(.trailing, 6)
          Image(icon: .chevronRight).font(Typography.icon(13)).foregroundStyle(Palette.faint).frame(width: 18)
        }
      }
      .foregroundStyle(byComputer ? Palette.ink : Palette.ink3)
      .frame(minHeight: byComputer ? HomeSize.row : HomeSize.part)
      .padding(.horizontal, HomeSize.edge)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
    .accessibilityHint(folded ? Text("Double-tap to expand") : Text("Double-tap to collapse"))
  }
}

/// A part's heading in a list without computer headings, such as Bots or Projects, with what adds
/// to it on the computer shown, or on one of several.
struct HomePartHeader: View {
  let title: Text
  var counts: HomeTitleCounts?
  var hosts: [HostModel] = []
  var add: (HostModel) -> Void = { _ in }

  var body: some View {
    HStack(spacing: 8) {
      title.font(Typography.scaled(22, .bold, relativeTo: .title2)).foregroundStyle(Palette.ink)
        .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 8)
      counts
      if !hosts.isEmpty {
        PopButton(
          items: {
            hosts.map { host in
              .row(host.displayName, art: HostIcon(host.info, size: 16, relativeTo: .callout)) { add(host) }
            }
          },
          primary: hosts.count == 1 ? { add(hosts[0]) } : nil
        ) {
          PlusLabel.home(height: HomeSize.part)
        }
        .buttonStyle(.plain)
        .padding(.trailing, 4)
        .accessibilityLabel(Text("Add"))
      }
    }
    .frame(minHeight: 50)
    .padding(.leading, 24).padding(.trailing, 12)
  }
}

/// What a computer's plus offers.
enum HomeAdd {
  static func items(on host: HostModel, app: AppModel, named: Bool) -> [PopItem] {
    var items: [PopItem] = named ? [.head(String(localized: "On \(host.displayName)"))] : []
    items.append(
      .row(String(localized: "New Bot…"), icon: .bot) { app.open(.newBot(NewBotRoute(hostId: host.id))) })
    items.append(
      .row(String(localized: "Open project…"), icon: .folderAdd) {
        app.addingProject = AddProjectTarget(hostId: host.id)
      })
    return items
  }
}

/// Opening a project on a computer, over the page in front.
struct AddProjectTarget: Identifiable, Hashable {
  let hostId: String
  var id: String { hostId }
}

/// A line above the list that says what is in the way or what the list is narrowed to.
struct HomeNotice: View {
  let icon: ImageResource
  let text: Text
  var subtitle: Text?
  var note: Text?
  var button: (title: Text, action: () -> Void)?
  /// What the button asked for is under way.
  var busy = false
  var lines: Int? = 1

  var body: some View {
    HStack(alignment: subtitle == nil ? .center : .top, spacing: 10) {
      Image(icon: icon).font(Typography.icon(18)).frame(width: HomeSize.mark)
        .padding(.top, subtitle == nil ? 0 : 2)
      if let subtitle {
        VStack(alignment: .leading, spacing: 3) {
          text.font(Typography.scaled(15, .medium, relativeTo: .subheadline))
            .lineLimit(lines)
            .fixedSize(horizontal: false, vertical: true)
          subtitle.font(Typography.scaled(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .lineLimit(nil)
            .fixedSize(horizontal: false, vertical: true)
        }
      } else {
        text.font(Typography.scaled(15, .medium, relativeTo: .subheadline)).lineLimit(lines)
      }
      Spacer(minLength: 8)
      if let note { note.font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1) }
      if let button {
        Button(action: button.action) { button.title }.buttonStyle(.secondary(.small))
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: false)
          .opacity(busy ? 0 : 1)
          .disabled(busy)
          .overlay { if busy { ProgressView().controlSize(.small).accessibilityHidden(true) } }
      }
    }
    .padding(.vertical, subtitle == nil ? 0 : 8)
    .foregroundStyle(Palette.ink2)
    .homeRow()
  }
}

/// A computer that could not be reached and whose lists this device never had: its heading, and
/// under it how it stands, in the picker's words, with Retry.
struct HomeMissedComputer: View {
  let host: HostModel
  let first: Bool

  var body: some View {
    HomeComputerHeader(host: host, folded: false, first: first, waiting: 0, running: 0, stateBelow: true) {}
      .homeListRow()
    HomeNotice(
      icon: .wifiOff, text: Text("Can't connect to this computer", tableName: "Yuyu"),
      subtitle: host.directOnlyUnreachableShortHint.map { Text(verbatim: $0) },
      note: host.isDirectOnlyUnreachable ? nil : Text(verbatim: host.pickerConnection()),
      button: (Text("Retry"), { host.retry() }),
      lines: 4
    )
    .homeCardSurface().homeCardInsets()
    .homeListRow()
  }
}

/// Which of a connected computer's lists could not be read, with Retry.
struct ListGapNotice: View {
  let host: HostModel
  let missing: String
  /// Says which computer it is, where the place does not.
  var named = false
  let lines: Int?

  /// Nil when nothing is missing, or nothing of the `lists` asked about.
  init?(_ host: HostModel, of lists: Set<HostList> = Set(HostList.allCases), named: Bool = false, lines: Int? = 4) {
    guard let missing = host.missing(of: lists) else { return nil }
    self.host = host
    self.missing = missing
    self.named = named
    self.lines = lines
  }

  var body: some View {
    HomeNotice(
      icon: .alert,
      text: named ? Text("Couldn't load \(missing) from \(host.displayName)") : Text("Couldn't load \(missing)"),
      button: (Text("Retry"), { host.retry() }), busy: host.readingLists, lines: lines)
  }
}

extension HostModel {
  /// The lists this connection could not read, as they stand in "Couldn't load …".
  func missing(of lists: Set<HostList> = Set(HostList.allCases)) -> String? {
    guard state.isConnected, !gaps.isEmpty else { return nil }
    // The whole ones first, so "some" is only of what follows it.
    let names = [HostListGap.whole, .part].flatMap { gap in
      HostList.allCases.filter { list in
        // Without the agents, their options are no loss of their own.
        lists.contains(list) && gaps[list] == gap && !(list == .agentOptions && gaps[.agents] == .whole)
      }.map { $0.name(gap) }
    }
    return names.isEmpty ? nil : names.formatted(.list(type: .and))
  }
}

extension HostList {
  fileprivate func name(_ gap: HostListGap) -> String {
    switch (self, gap) {
    case (.sessions, .whole): String(localized: "sessions")
    case (.sessions, .part): String(localized: "some sessions")
    case (.projects, .whole): String(localized: "projects")
    case (.projects, .part): String(localized: "some projects")
    case (.agents, .whole): String(localized: "agents")
    case (.agents, .part): String(localized: "some agents")
    case (.agentOptions, .whole): String(localized: "agent options")
    case (.agentOptions, .part): String(localized: "some agent options")
    case (.tasks, .whole): String(localized: "tasks")
    case (.tasks, .part): String(localized: "some tasks")
    case (.bots, _): String(localized: "Bots")
    }
  }
}
