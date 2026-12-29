import SwiftUI
import YuyuKit

extension TaskFlowLayout.Metrics {
  /// A chart on its own card of a workflow's page. With `ends` it starts at the conversation the
  /// workflow came from and leads back to it.
  static func page(ends: Bool) -> Self {
    var metrics = Self()
    metrics.wide = 242
    metrics.endWidth = 164
    metrics.rowGap = 26
    metrics.endGap = ends ? 18 : 26
    metrics.busGap = 48
    if ends { (metrics.endSize, metrics.endFoot) = (36, 0) }
    metrics.laneStart = 34
    (metrics.backOut, metrics.backIn) = (30, 20)
    metrics.laneLabel = 62
    metrics.outRoom = 88
    metrics.left = 24
    metrics.top = ends ? 74 : 20
    metrics.pad = 16
    return metrics
  }
}

/// The state shared by the overview's chart and its selected-step detail.
struct TaskStepFacts {
  let step: WorkflowStep
  let state: StepState
  let round: RoundView?
  let pick: StepPick?

  init?(_ view: TaskView, _ stepId: String) {
    guard let step = view.workflow.steps.first(where: { $0.id == stepId }) else { return nil }
    self.step = step
    state = view.steps.first { $0.id == stepId }?.state ?? .notReached
    let last = view.lastRound(of: stepId)
    round = last
    let current = last?.state == .stopped ? nil : last
    let waiting = view.waiting.first { $0.stepId == stepId }
    pick = current?.by ?? waiting?.pick?.by ?? view.pins[stepId] ?? last?.by
  }
}

/// A workflow's steps as a chart on a dotted card, from the conversation that started it down to
/// where its result goes: who does each and how it stands, with the arrows between them, those
/// back dashed at the side with how often they may be taken. As high as it is, since the page
/// scrolls; one wider than the page moves sideways, and a pinch sizes it. A step opens its
/// session, and one that has not started the choice of who does it.
struct TaskFlowchart: View {
  static let nodeHeight: CGFloat = 96

  let view: TaskView
  let steps: [WorkflowStepRow]
  let source: WorkflowSource
  var clock: (Date) -> Date = { $0 }
  let actions: TaskActions
  @State private var width: CGFloat = 0
  @State private var zoom: CGFloat = 1
  @State private var pinchFrom: CGFloat?

  var body: some View {
    let layout = TaskFlowLayout.of(view.workflow, metrics: .page(ends: source != .none)) { _ in Self.nodeHeight }
    let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
    let scale = (width > 0 ? min(1, max(0.8, width / layout.width)) : 1) * zoom
    let size = CGSize(width: layout.width * scale, height: layout.height * scale)
    // The steps stand in the middle, as far as the arrows beside them leave room.
    let middle = (layout.nodes.first.map { $0.x + $0.width / 2 } ?? 0) * scale
    let shift = min(max(0, width - size.width), max(0, width / 2 - middle))
    ScrollView(.horizontal) {
      TaskFlowCanvas(view: view, steps: steps, source: source, layout: layout, clock: clock, actions: actions)
        .scaleEffect(scale, anchor: .topLeading)
        .frame(width: size.width, height: size.height, alignment: .topLeading)
        .padding(.leading, shift)
        .frame(minWidth: width, alignment: .leading)
    }
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    .frame(height: size.height)
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: { next in
      if GeometrySafety.valueChangedMeaningfully(from: width, to: next) { width = next }
    }
    .simultaneousGesture(pinch)
    .background { DottedGround(step: 18, dot: 1.9, ground: .clear) }
    .clipShape(shape)
    .hairlineCard(radius: 20)
  }

  private var pinch: some Gesture {
    MagnifyGesture()
      .onChanged { value in
        if pinchFrom == nil { pinchFrom = zoom }
        zoom = min(1.5, max(0.45, (pinchFrom ?? zoom) * value.magnification))
      }
      .onEnded { _ in
        pinchFrom = nil
        if abs(zoom - 1) < 0.08 { withAnimation(.easeOut(duration: 0.15)) { zoom = 1 } }
      }
  }
}

/// The chart at its own size: arrows, their words, the steps and the two ends.
private struct TaskFlowCanvas: View {
  let view: TaskView
  let steps: [WorkflowStepRow]
  let source: WorkflowSource
  let layout: TaskFlowLayout
  let clock: (Date) -> Date
  let actions: TaskActions

  var body: some View {
    ZStack(alignment: .topLeading) {
      TaskFlowArrows(layout: layout, starts: source != .none)
      ForEach(layout.edges) { edge in
        TaskFlowLabel(
          view: view, edge: edge, several: layout.edges.count { !$0.back && $0.from == edge.from } > 1)
      }
      ForEach(layout.outs) { out in
        TaskFlowOut(view: view, out: out)
      }
      ForEach(layout.nodes, id: \.id) { node in
        if let index = steps.firstIndex(where: { $0.id == node.id }) {
          TaskFlowNode(row: steps[index], number: index + 1, clock: clock, tap: tap(steps[index]))
            .frame(width: node.width, height: node.height)
            .position(x: node.rect.midX, y: node.rect.midY)
            // Where the page scrolls to for this step; a placed view fills its parent.
            .background(alignment: .topLeading) {
              Color.clear.frame(width: 1, height: node.height).id(TaskFlowAnchor(step: node.id))
                .padding(.top, node.y)
            }
        }
      }
      if source != .none, let first = layout.nodes.first {
        TaskFlowPill(source: source, open: back) {
          switch source {
          case .missing: Text("No source recorded", tableName: "Yuyu")
          default: Text(verbatim: source.name)
          }
        } does: {
          if source != .missing { Text("starts it", tableName: "Yuyu") }
        }
        .position(x: first.rect.midX, y: 38)
      }
      ForEach(layout.ends, id: \.end) { end in
        Group {
          if source == .none {
            TaskFlowEnd(end: end.end, reached: view.end == end.end)
          } else if end.end == .done {
            goal
          } else {
            TaskFlowPill(icon: .minus) { Text("Ended early", tableName: "Yuyu") }
          }
        }
        .position(x: end.x, y: end.y)
      }
    }
    .frame(width: layout.width, height: layout.height, alignment: .topLeading)
  }

  /// Where the result goes: back to the conversation, while there is one to take it.
  @ViewBuilder private var goal: some View {
    if source.isLost {
      TaskFlowPill(icon: .check) { Text("All done", tableName: "Yuyu") }
    } else {
      TaskFlowPill(source: source, open: back) {
        Text(verbatim: source.name)
      } does: {
        if view.status == .done, case .here = source {
          Text("got the result", tableName: "Yuyu")
        } else {
          Text("gets the result", tableName: "Yuyu")
        }
      }
    }
  }

  private var back: (() -> Void)? {
    source.session.map { session in { actions.openSession(session.id) } }
  }

  private func tap(_ row: WorkflowStepRow) -> TaskFlowNode.Tap? {
    guard row.look != .unseen else { return nil }
    let round = view.lastRound(of: row.id)
    if let round, round.isNoteOnlyReview {
      // It handed in no document to open, so its review is answered in the dock.
      return .init(hint: Text("Opens the answer")) { actions.openReview(round.id) }
    }
    if let session = round?.sessionId {
      return .init(hint: Text("Opens the step's session")) { actions.openSession(session) }
    }
    return row.tap == .pick ? .init(hint: Text("Chooses who does it")) { actions.pick(row.id) } : nil
  }
}

/// A step's place in the chart, to scroll to.
struct TaskFlowAnchor: Hashable {
  let step: String
}

// MARK: Arrows

private struct TaskFlowArrows: View {
  let layout: TaskFlowLayout
  /// An arrow leads from the conversation into the first step.
  let starts: Bool

  var body: some View {
    let color = GraphicsContext.Shading.color(Palette.faint.opacity(0.62))
    let line = StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round)
    let back = StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round, dash: [4, 5])
    Canvas { context, _ in
      func arrow(_ points: [CGPoint], back isBack: Bool = false) {
        guard points.count > 1 else { return }
        var points = points
        let (last, before) = (points[points.count - 1], points[points.count - 2])
        let (dx, dy) = (last.x - before.x, last.y - before.y)
        let length = max(1, hypot(dx, dy))
        // The head stops just short of the card it points at.
        let tip = CGPoint(x: last.x - 2 * dx / length, y: last.y - 2 * dy / length)
        points[points.count - 1] = tip
        context.stroke(Self.path(points, radius: 10), with: color, style: isBack ? back : line)
        context.stroke(Self.head(at: tip, angle: atan2(dy, dx)), with: color, style: line)
      }
      if starts, let first = layout.nodes.first {
        arrow([CGPoint(x: first.rect.midX, y: 56), CGPoint(x: first.rect.midX, y: first.y)])
      }
      for edge in layout.edges { arrow(edge.points, back: edge.back) }
      for out in layout.outs {
        var stub = Path()
        stub.move(to: out.start)
        stub.addLine(to: CGPoint(x: out.center.x - TaskFlowLayout.endSize / 2, y: out.center.y))
        context.stroke(stub, with: color, style: back)
      }
    }
    .frame(width: layout.width, height: layout.height)
    .accessibilityHidden(true)
  }

  /// Down, across and down, with rounded corners.
  nonisolated static func path(_ points: [CGPoint], radius: CGFloat) -> Path {
    var kept: [CGPoint] = []
    for point in points where kept.last != point { kept.append(point) }
    var path = Path()
    guard let first = kept.first else { return path }
    path.move(to: first)
    for index in kept.indices.dropFirst() {
      let point = kept[index]
      if index < kept.count - 1 {
        let next = kept[index + 1]
        let previous = kept[index - 1]
        let room = min(hypot(point.x - previous.x, point.y - previous.y), hypot(next.x - point.x, next.y - point.y))
        path.addArc(tangent1End: point, tangent2End: next, radius: min(radius, room / 2))
      } else {
        path.addLine(to: point)
      }
    }
    return path
  }

  nonisolated static func head(at tip: CGPoint, angle: CGFloat) -> Path {
    var head = Path()
    head.move(to: CGPoint(x: -5.5, y: -4.5))
    head.addLine(to: .zero)
    head.addLine(to: CGPoint(x: -5.5, y: 4.5))
    return head.applying(CGAffineTransform(translationX: tip.x, y: tip.y).rotated(by: angle))
  }
}

/// An arrow's words. An arrow back says its outcome and how often it may be taken, amber once that
/// is used up: on its lane when that has its side to itself, else beside it. A step with more than
/// one way forward names each way.
private struct TaskFlowLabel: View {
  let view: TaskView
  let edge: TaskFlowLayout.Edge
  /// One of several arrows forward out of its step.
  let several: Bool

  private var name: String {
    edge.outcomes.map { TaskWords.outcome(view, edge.from, $0) }
      .formatted(.list(type: .or).locale(ShownLanguage.locale))
  }

  /// How often an arrow back was taken, and how often it may be.
  private var uses: (taken: Int, limit: Int) {
    let names = edge.outcomes.isEmpty ? [""] : edge.outcomes
    let arrow = view.arrows.first { $0.from == edge.from && names.contains($0.outcome) }
    let step = view.workflow.steps.first { $0.id == edge.from }
    let limit =
      arrow?.limit ?? step?.outcomes.first { edge.outcomes.contains($0.name) }?.limit ?? view.workflow.sendBackLimit
    return (arrow?.taken ?? 0, limit)
  }

  var body: some View {
    if edge.back {
      back
    } else if several {
      Text(verbatim: name)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .padding(.horizontal, 7)
        .frame(height: 19)
        .frame(maxWidth: 140)
        .fixedSize()
        .background(Palette.card, in: Capsule())
        .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
        .position(edge.label)
    }
  }

  @ViewBuilder private var back: some View {
    let uses = uses
    let used = uses.taken >= uses.limit
    let count = uses.taken == 0 ? Text("up to \(uses.limit)") : Text("\(uses.taken) of \(uses.limit) used")
    let ink = used ? Palette.warning : Palette.ink2
    if let width = edge.laneLabel {
      VStack(spacing: 2) {
        if !name.isEmpty { Text(verbatim: name).lineLimit(2).minimumScaleFactor(0.85) }
        count.lineLimit(1).minimumScaleFactor(0.8)
      }
      .font(.system(size: 12))
      .lineSpacing(2)
      .multilineTextAlignment(.center)
      .monospacedDigit()
      .foregroundStyle(ink)
      .padding(.vertical, 3)
      .frame(width: width)
      .background(used ? Palette.warningTint : Palette.card, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      .position(edge.label)
    } else {
      let width = TaskFlowLayout.backLabelWidth
      let away = TaskFlowLayout.backLabelGap + width / 2
      let side = edge.rightLane ? Alignment.leading : .trailing
      Group {
        if edge.labelCompact {
          let times = "\(uses.taken)/\(uses.limit)"
          Text(verbatim: name.isEmpty ? times : uses.taken > 0 ? "\(name) (\(times))" : name)
        } else {
          VStack(alignment: side.horizontal, spacing: 1) {
            if !name.isEmpty { Text(verbatim: name) }
            count
          }
        }
      }
      .lineLimit(1)
      .font(.system(size: 12))
      .monospacedDigit()
      .foregroundStyle(ink)
      .fixedSize(horizontal: false, vertical: true)
      .frame(width: width, alignment: side)
      .position(x: edge.label.x + (edge.rightLane ? away : -away), y: edge.label.y)
    }
  }
}

// MARK: Ends

/// An end of the chart: the conversation with what it does there, or how the workflow ends.
private struct TaskFlowPill<Name: View, Does: View>: View {
  var icon: ImageResource?
  var source: WorkflowSource?
  var open: (() -> Void)?
  @ViewBuilder let name: Name
  @ViewBuilder let does: Does

  var body: some View {
    if let open {
      Button(action: open) { face }.buttonStyle(.plain)
        .accessibilityHint(Text("Opens the conversation it started from"))
    } else {
      face.accessibilityElement(children: .combine)
    }
  }

  private var face: some View {
    HStack(spacing: 7) {
      if let icon {
        Image(icon: icon).font(.system(size: 15)).foregroundStyle(Palette.ink2)
      } else if let source {
        WorkflowSourceMark(source: source, size: 16).foregroundStyle(Palette.ink2)
      }
      name.font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.ink)
      does.font(.system(size: 13.5)).foregroundStyle(Palette.ink3).fixedSize()
    }
    .lineLimit(1)
    .padding(.leading, 13)
    .padding(.trailing, 15)
    .frame(height: 36)
    .raised(.card, in: Capsule())
    .contentShape(Capsule())
    .frame(maxWidth: 262)
  }
}

extension TaskFlowPill where Does == EmptyView {
  init(icon: ImageResource, @ViewBuilder name: () -> Name) {
    self.icon = icon
    self.name = name()
    does = EmptyView()
  }
}

/// Where a workflow that came from no conversation ends: a ring with its word under it, filled
/// once it got there.
private struct TaskFlowEnd: View {
  let end: TaskEnd
  let reached: Bool

  var body: some View {
    TaskEndCircle(end: end, reached: reached)
      .overlay(alignment: .bottom) {
        TaskEndWord(end: end).fixedSize().offset(y: 19)
      }
      .accessibilityElement(children: .combine)
  }
}

private struct TaskEndWord: View {
  let end: TaskEnd

  var body: some View {
    (end == .done ? Text("All done", tableName: "Yuyu") : Text("Ended early", tableName: "Yuyu"))
      .font(.system(size: 12))
      .foregroundStyle(Palette.ink3)
      .lineLimit(1)
  }
}

private struct TaskEndCircle: View {
  let end: TaskEnd
  let reached: Bool

  var body: some View {
    ZStack {
      if reached {
        Circle().fill(end == .done ? Palette.ok : Palette.ink3)
      } else {
        Color.clear.raised(.card, in: Circle())
      }
      Image(icon: end == .done ? .check : .minus)
        .font(.system(size: 14))
        .foregroundStyle(reached ? .white : Palette.ink3)
    }
    .frame(width: TaskFlowLayout.endSize, height: TaskFlowLayout.endSize)
  }
}

/// An outcome that ends the workflow early: its name over the stub, then the end's ring and word.
private struct TaskFlowOut: View {
  let view: TaskView
  let out: TaskFlowLayout.Out

  var body: some View {
    let size = TaskFlowLayout.endSize
    ZStack(alignment: .topLeading) {
      Text(
        verbatim: out.outcomes.map { TaskWords.outcome(view, out.from, $0) }
          .formatted(.list(type: .or).locale(ShownLanguage.locale))
      )
      .font(.system(size: 12))
      .foregroundStyle(Palette.ink2)
      .lineLimit(2)
      .multilineTextAlignment(.leading)
      .frame(width: 80, height: 34, alignment: .bottomLeading)
      .offset(x: out.start.x + 7, y: out.start.y - 38)
      TaskEndCircle(end: out.end, reached: view.end == out.end && isLast)
        .offset(x: out.center.x - size / 2, y: out.center.y - size / 2)
      TaskEndWord(end: out.end)
        .frame(width: 80)
        .offset(x: out.center.x - 40, y: out.center.y + size / 2 + 4)
    }
    .accessibilityElement(children: .combine)
  }

  /// The workflow ended through this step's outcome.
  private var isLast: Bool {
    view.rounds.last { $0.endedAt != nil }.map { $0.stepId == out.from && out.outcomes.contains($0.outcome ?? "") }
      ?? false
  }
}

// MARK: Steps

private struct TaskFlowNode: View {
  struct Tap {
    let hint: Text
    let act: () -> Void
  }

  let row: WorkflowStepRow
  let number: Int
  let clock: (Date) -> Date
  let tap: Tap?

  var body: some View {
    if let tap {
      Button(action: tap.act) { card }.buttonStyle(.plain).accessibilityHint(tap.hint)
    } else {
      card
    }
  }

  private var card: some View {
    let shape = RoundedRectangle(cornerRadius: 15, style: .continuous)
    let ahead = row.look == .ahead
    return HStack(alignment: .top, spacing: 11) {
      StepWhoMark(who: row.who, size: 15, faded: ahead)
        .frame(width: 28, height: 28)
        .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: "\(String(format: "%02d", number)) \(row.name)")
          .font(.system(size: 15, weight: ahead ? .medium : .semibold))
          .foregroundStyle(ahead ? Palette.ink3 : Palette.ink)
          .frame(height: 24)
        Text(verbatim: under)
          .font(.system(size: 13))
          .foregroundStyle(Palette.ink3)
          .frame(height: 18)
        tag.padding(.top, 5)
      }
      .monospacedDigit()
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(12)
    .frame(maxHeight: .infinity, alignment: .top)
    .raised(.card, in: shape)
    .overlay {
      if !ahead, row.look != .done { shape.inset(by: -1).strokeBorder(Palette.control, lineWidth: 2) }
    }
    .contentShape(shape)
    .accessibilityElement(children: .combine)
  }

  private var under: String {
    let round = row.round > 1 ? String(localized: "Round \(row.round)") : nil
    return [row.agent, round].compactMap(\.self).joined(separator: " \u{00B7} ")
  }

  @ViewBuilder private var tag: some View {
    switch row.look {
    case .done:
      label(Palette.success, on: Palette.successTint) {
        Image(icon: .check).font(.system(size: 12, weight: .semibold))
        if let start = row.startedAt, let end = row.endedAt { Text(verbatim: WorkflowWords.took(end - start)) }
      }
    case .now:
      label {
        DotMatrix(size: 12)
        TimelineView(.periodic(from: .now, by: 30)) { context in
          Text(verbatim: WorkflowWords.since(row.startedAt, now: clock(context.date)))
        }
      }
    case .waits: label(Palette.att, on: Palette.attTint) { Text("Needs you") }
    case .stuck: label(Palette.danger, on: Palette.dangerTint) { Text("Stuck") }
    case .unseen: label { Text("Progress unknown", tableName: "Yuyu") }
    case .cut: label { Text("Stopped here", tableName: "Yuyu") }
    case .ahead: label { Text("Not started", tableName: "Yuyu").fontWeight(.regular) }
    }
  }

  private func label<Words: View>(
    _ ink: Color = Palette.ink2, on ground: Color = Palette.subtle, @ViewBuilder words: () -> Words
  ) -> some View {
    HStack(spacing: 4) { words() }
      .font(.system(size: 12, weight: .semibold))
      .foregroundStyle(ink)
      .padding(.horizontal, 8)
      .frame(height: 22)
      .background(ground, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      .fixedSize()
  }
}
