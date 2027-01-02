import SwiftUI
import YuyuKit

// A project's record: its workflows that were stopped, or whose result went back to the
// conversation they came from. They leave the list for a button in the project's row.

/// How many workflows a project's record holds, which opens it.
struct WorkflowRecordButton: View {
  let item: HomeProject
  @State private var open = false

  var body: some View {
    let count = item.workflowHistory.count
    Button {
      open = true
    } label: {
      HStack(spacing: 5) {
        Image(icon: .flow).font(Typography.icon(18))
        Text(count, format: .number).monospacedDigit()
          .font(Typography.scaled(15, relativeTo: .subheadline, largest: 1.3))
      }
      .foregroundStyle(Palette.ink2)
      .padding(.leading, 9).padding(.trailing, 10)
      .frame(minHeight: 32)
      .background(Palette.card, in: Capsule())
      .overlay { Capsule().strokeBorder(Palette.line, lineWidth: 0.5) }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .fixedSize()
    .accessibilityLabel(Text("Stopped and finished workflows, \(count)", tableName: "Yuyu"))
    .drawer(isPresented: $open) { WorkflowRecord(item: item) }
  }
}

/// What a project's record holds, the latest first. Each opens its own page.
struct WorkflowRecord: View {
  let item: HomeProject
  @Environment(AppModel.self) private var app
  @Environment(\.putAway) private var putAway

  private var host: HostModel { item.host }

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Stopped and finished workflows", tableName: "Yuyu"))
      LazyVStack(spacing: 8) {
        ForEach(item.workflowHistory) { task in
          Button {
            putAway()
            app.open(TaskRef(hostId: host.id, taskId: task.id))
          } label: {
            HomeCardLabel(
              mark: .workflow(task, on: host), title: Text(verbatim: task.title),
              detail: HomeCardDetail(text: line(task)), end: .opens
            )
            .homeCardSurface(dim: host.isOffline)
          }
          .buttonStyle(HomeCardPressStyle())
          .accessibilityElement(children: .combine)
        }
      }
      .padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 16)
    }
    .drawerHeight(.fit)
  }

  /// Such as: Stopped at step 2, Today 8:45, From Release notes.
  private func line(_ task: TaskSummary) -> Text {
    let source = task.from.flatMap { host.summary($0.sessionId)?.shownTitle }
    return HomeCardStatus.joined([
      Text(verbatim: WorkflowWords.ending(task)),
      Text(verbatim: WorkflowWords.moment(task.endedAt ?? task.updatedAt)),
      source.map { Text("From \($0)", tableName: "Yuyu") },
    ])
  }
}

/// Said once under a project: the stopped workflows that stood in its list in place of their
/// conversations are in the record.
struct WorkflowMovedNotice: View {
  let item: HomeProject
  /// 0 once it was read.
  @AppStorage(Self.key) private var since = Self.firstRun

  private static let key = "workflow.record.since"
  /// When the record first ran here. What is stopped later goes there before the user's eyes.
  private static let firstRun: Double = {
    let store = UserDefaults.standard
    if store.object(forKey: key) == nil { store.set(Date.now.timeIntervalSince1970 * 1000, forKey: key) }
    return store.double(forKey: key)
  }()

  /// Whether the user has dismissed the notice (`since == 0`), read without observing host summaries.
  static var isDismissed: Bool {
    (UserDefaults.standard.object(forKey: key) as? Double ?? firstRun) == 0
  }

  static func rowCount(for item: HomeProject) -> Int {
    let since = UserDefaults.standard.object(forKey: key) as? Double ?? firstRun
    return moved(in: item, since: since).isEmpty ? 0 : 1
  }

  private static func moved(in item: HomeProject, since: Double) -> [TaskSummary] {
    item.workflowHistory.filter { task in
      guard task.endedEarly, (task.endedAt ?? task.updatedAt) < since, let source = task.from?.sessionId else {
        return false
      }
      return item.host.summary(source) != nil && !item.host.isArchived(source)
    }
  }

  var body: some View {
    let moved = Self.moved(in: item, since: since)
    if !moved.isEmpty {
      let sources = Set(moved.compactMap(\.from?.sessionId))
      let only = sources.count == 1 ? sources.first.flatMap { item.host.summary($0)?.shownTitle } : nil
      HStack(spacing: 14) {
        VStack(alignment: .leading, spacing: 0) {
          Text("\(moved.count) stopped workflows moved to the record.", tableName: "Yuyu").lines(20, of: 14)
          if let only {
            Text("“\(only)” is back in its own place.", tableName: "Yuyu").lines(20, of: 14)
          } else {
            Text("Their conversations are back in their own places.", tableName: "Yuyu").lines(20, of: 14)
          }
        }
        .foregroundStyle(Palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        Button {
          withAnimation(.snappy(duration: 0.24)) { since = 0 }
        } label: {
          Text("Got it", tableName: "Yuyu").fontWeight(.medium).foregroundStyle(Palette.primaryInk)
            .padding(.horizontal, 14).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -14).padding(.vertical, -12)
      }
      .font(Typography.scaled(14, relativeTo: .subheadline))
      .padding(.horizontal, 16).padding(.vertical, 12)
      .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
      .homeCardInsets()
      .homeListRow()
    }
  }
}
