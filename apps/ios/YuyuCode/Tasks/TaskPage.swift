import SwiftUI
import YuyuKit

/// How a workflow stands, as the card at the top of its page says it: what it does, large enough
/// to read at a glance, between a word before it and a line under it.
struct WorkflowStand {
  enum Tone { case plain, waits, stuck }

  let small: Text
  var tone = Tone.plain
  let big: String
  /// How far it is, "Step 2 of 4".
  let place: String
  /// What there is to say beside that.
  var note: String?
  /// Since when it runs, said in place of a note.
  var since: Double?

  init(_ task: TaskSummary, view: TaskView?, source: WorkflowSource, away: Bool) {
    let ended = task.endedAt ?? view?.rounds.compactMap(\.endedAt).max()
    let step = WorkflowWords.current(task, of: view)
    let at = String(localized: "Step \(task.workflowStepAt) of \(task.steps.count)")
    switch task.status {
    case .running, .unknown:
      (big, place) = (step, at)
      if away {
        small = Text("Working before it went offline", tableName: "Yuyu")
        note = String(localized: "Progress unknown for now", table: "Yuyu")
      } else {
        small = task.error ? Text("Stuck") : task.needsYou ? Text("Needs you") : Text("Working on", tableName: "Yuyu")
        tone = task.error ? .stuck : task.needsYou ? .waits : .plain
        since = task.createdAt
      }
    case .cancelled, .dropped:
      small =
        task.status == .cancelled
        ? Text("Stopped at", tableName: "Yuyu") : Text("Ended early at", tableName: "Yuyu")
      (big, place) = (step, at)
      let kept = view?.deliverables?.isEmpty == false || task.steps.contains { $0.state == .done }
      note =
        task.status == .cancelled && kept
        ? String(localized: "everything made is kept", table: "Yuyu") : ended.map { WorkflowWords.moment($0) }
    case .done:
      place = String(localized: "\(task.steps.count) steps")
      if let ended {
        small = Text("Done, took", tableName: "Yuyu")
        big = WorkflowWords.took(ended - task.createdAt)
      } else {
        small = Text("Workflow", tableName: "Yuyu")
        big = String(localized: "All done", table: "Yuyu")
      }
      note =
        switch source {
        case .here: String(localized: "back in the original conversation", table: "Yuyu")
        case .archived, .deleted, .missing: String(localized: "the result stays here for now", table: "Yuyu")
        case .none, .away, .checking, .unknown: ended.map { WorkflowWords.moment($0) }
        }
    }
  }
}

/// A workflow's page: its name and where it came from, what is missing of that conversation, how
/// it stands, then its steps as cards or as a chart. The summary every list holds is enough to
/// draw it, so it shows at once and also while its computer is away.
struct TaskPage<Details: View, Chart: View, Extra: View>: View {
  let task: TaskSummary
  let origin: Text
  /// Holds what was asked, for a workflow no conversation tells that of.
  var request: TaskView?
  var away = false
  var lack: WorkflowLack?
  /// What helps with that is under way.
  var mending = false
  let stand: WorkflowStand
  let steps: [WorkflowStepRow]
  /// Where its arrows go is known, so there is a chart.
  var charted = true
  @Binding var chart: Bool
  @Binding var unfolded: String?
  /// This device's time on the host's clock.
  var clock: (Date) -> Date = { $0 }
  /// Nil once it ended and while it cannot be reached.
  var stop: (() -> Void)?
  /// It was asked to stop and has not answered.
  var stopping = false
  var mend: () -> Void = {}
  var pick: (String) -> Void = { _ in }
  var open: (WorkflowStepRow.Output) -> Void = { _ in }
  @ViewBuilder let details: (WorkflowStepRow) -> Details
  @ViewBuilder let canvas: Chart
  @ViewBuilder let extra: Extra
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      head
      if let request { WorkflowRequest(view: request) }
      Group {
        if let lack { WorkflowNotice(lack: lack, busy: mending, act: mend).padding(.bottom, 10) }
        status
        if charted {
          Segmented(selection: $chart, options: [false, true], round: true, track: Palette.selected) { chart in
            chart ? Text("Flowchart") : Text("Timeline")
          }
          .padding(.top, 18)
        }
        Group {
          if chart, charted {
            canvas
          } else {
            VStack(spacing: 8) { ForEach(steps, content: card) }
          }
        }
        .padding(.top, 16)
      }
      .padding(.horizontal, 12)
      extra
    }
    .frame(maxWidth: 720)
    .frame(maxWidth: .infinity)
  }

  private var head: some View {
    HStack(spacing: 14) {
      WorkflowTile(side: 56, raised: true) {
        TaskRing(states: task.ringStates(away: away), ended: task.endedEarly, size: 25.5, line: 3)
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: task.title)
          .font(Typography.scaled(22, .bold, relativeTo: .title2))
          .foregroundStyle(Palette.ink)
          .lineLimit(type.isAccessibilitySize ? nil : 4)
          .lines(29, of: 22)
          .accessibilityAddTraits(.isHeader)
        origin
          .font(Typography.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .monospacedDigit()
          .lineLimit(type.isAccessibilitySize ? nil : 2)
          .lines(20, of: 14.5)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(EdgeInsets(top: 4, leading: 20, bottom: 18, trailing: 20))
  }

  private var status: some View {
    let row =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
    return row {
      VStack(alignment: .leading, spacing: 0) {
        stand.small
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(stand.tone == .waits ? Palette.att : stand.tone == .stuck ? Palette.danger : Palette.ink3)
          .lines(18, of: 13)
        Text(verbatim: stand.big)
          .font(Typography.scaled(30, .semibold, relativeTo: .title))
          .foregroundStyle(Palette.ink)
          .lineLimit(2)
          .minimumScaleFactor(0.7)
          .lines(38, of: 30)
        TimelineView(.periodic(from: .now, by: 30)) { context in
          let note = stand.since.map { WorkflowWords.since($0, now: clock(context.date)) } ?? stand.note
          Text(verbatim: [stand.place, note].compactMap(\.self).joined(separator: " \u{00B7} "))
        }
        .font(Typography.scaled(14.5, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink2)
        .lines(20, of: 14.5)
      }
      .monospacedDigit()
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      if let stop {
        Button(action: stop) { Text("Stop").padding(.horizontal, 3) }
          .buttonStyle(YuyuButtonStyle(kind: .quiet, size: .thread, pill: true))
          .disabled(stopping)
          .accessibilityLabel(Text("Stop workflow", tableName: "Yuyu"))
      }
    }
    .padding(EdgeInsets(top: 14, leading: 18, bottom: 15, trailing: 16))
    .hairlineCard(radius: 24)
  }

  private func card(_ row: WorkflowStepRow) -> some View {
    let shown = unfolded == row.id && row.tap == .unfold
    return WorkflowStepCard(row: row, unfolded: shown, clock: clock) {
      if row.tap == .pick { return pick(row.id) }
      withAnimation(reduceMotion ? nil : .snappy(duration: 0.28)) { unfolded = shown ? nil : row.id }
    } open: {
      open($0)
    } details: {
      details(row)
    }
  }
}

extension WorkflowSource {
  /// Where a workflow came from and when it started, under its name.
  func origin(_ task: TaskSummary, view: TaskView?) -> Text {
    let time = TaskTime.clock(task.createdAt)
    if let session {
      return Text("From \(session.shownTitle) \u{00B7} \(time)", tableName: "Yuyu")
    }
    let words =
      switch self {
      case .missing: Text("No source recorded", tableName: "Yuyu")
      case .deleted: Text("Original conversation deleted", tableName: "Yuyu")
      default: Text(verbatim: TaskWords.workflow(view, task))
      }
    return Text("\(words) \u{00B7} \(time)")
  }
}

/// What was asked, for a workflow that came from no conversation: folded until it is read.
struct WorkflowRequest: View {
  let view: TaskView
  @State private var expanded = false
  @State private var whole: CGFloat = 0

  private let folded: CGFloat = 132

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      MarkdownText(
        markdown: view.text, font: Typography.scaled(15, relativeTo: .subheadline),
        projectPath: view.worktreePath ?? view.projectPath, selectsText: false
      )
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        whole = $0
      }
      .frame(maxHeight: expanded ? nil : folded, alignment: .top)
      .clipped()
      if !expanded && whole > folded + 2 {
        Button("Show more") { withAnimation(.snappy) { expanded = true } }
          .buttonStyle(WorkflowTextButtonStyle())
          .padding(.vertical, -8)
      }
      if let pace { TaskChip(text: pace, icon: .speed).padding(.top, 2) }
    }
    .padding(EdgeInsets(top: 13, leading: 16, bottom: 14, trailing: 16))
    .frame(maxWidth: .infinity, alignment: .leading)
    .hairlineCard(radius: 20)
    .padding(EdgeInsets(top: 0, leading: 12, bottom: 10, trailing: 12))
  }

  private var pace: Text? {
    switch view.pace {
    case .quick: Text("Quick")
    case .balanced: Text("Balanced")
    case .thorough: Text("Thorough")
    case nil: nil
    }
  }
}
