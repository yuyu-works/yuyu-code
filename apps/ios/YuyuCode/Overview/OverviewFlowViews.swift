import YuyuKit
import SwiftUI
import UIKit

// MARK: - Horizontal Mini & Expanded Workflow Flowchart (Overview List Rows)

/// Horizontal workflow flowchart drawn directly from `TaskSummary` (zero per-row `tasks.get` calls).
/// - When `task.edges` is present, renders real parallel lanes, joins, and dashed send-back arcs.
/// - When `task.edges` is `nil` (older hosts), renders steps sequentially with zero connectors.
struct OverviewMiniFlowchart: View {
  let task: TaskSummary
  let host: HostModel
  let mode: OverviewFlowSummaryLayout.Mode
  @State private var scrollPosition = ScrollPosition(edge: .leading)
  @State private var viewportWidth: CGFloat = 0
  @State private var userScrolled = false
  @State private var lastScrolledTarget: String?

  private var focusStepId: String? {
    task.steps.first(where: { $0.state == .needsYou })?.id
      ?? task.steps.first(where: { $0.state == .running })?.id
      ?? task.steps.first(where: { $0.state == .error })?.id
      ?? task.steps.last(where: { $0.state == .done })?.id
  }

  var body: some View {
    let layout = OverviewFlowSummaryLayout.of(
      task,
      mode: mode,
      roundLabel: { String(localized: "R\($0)") },
      waitingLabel: String(localized: "Needs review"),
      secondaryLabel: { expandedSecondaryText($0) }
    )
    let targetKey = "\(task.id)|\(mode == .expanded ? "e" : "c")|\(focusStepId ?? "")|\(Int(viewportWidth))"
    ScrollView(.horizontal, showsIndicators: false) {
      ZStack(alignment: .topLeading) {
        if layout.hasTopology {
          edgeCanvas(layout)
          ForEach(layout.edges.filter { $0.label != nil && $0.labelCenter != nil }) { edge in
            if let label = edge.label, let center = edge.labelCenter {
              Text(verbatim: label)
                .font(.system(size: 10.5, weight: edge.went ? .medium : .regular))
                .foregroundStyle(edge.went ? Palette.ink : Palette.ink3)
                .padding(.horizontal, 4)
                .background(Palette.app)
                .position(center)
            }
          }
        }

        ForEach(layout.nodes) { node in
          nodePill(node)
            .position(x: node.x + node.width / 2, y: node.y + node.height / 2)
        }
      }
      .frame(width: max(1, layout.width), height: max(1, layout.height), alignment: .topLeading)
      .padding(.vertical, 2)
    }
    .scrollPosition($scrollPosition)
    .onScrollPhaseChange { _, newPhase in
      if newPhase == .interacting {
        userScrolled = true
      }
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: { width in
      if width > 10, abs(width - viewportWidth) > 1 {
        viewportWidth = width
      }
    }
    .onChange(of: targetKey, initial: true) { _, key in
      guard !userScrolled, viewportWidth > 10, layout.width > viewportWidth else { return }
      guard lastScrolledTarget != key else { return }
      guard let focusId = focusStepId,
        let node = layout.nodes.first(where: { $0.id == focusId })
      else { return }
      let maxOffset = max(0, layout.width - viewportWidth)
      let desired = max(0, min(maxOffset, node.x + node.width / 2 - viewportWidth / 2))
      lastScrolledTarget = key
      if desired > 1 {
        scrollPosition.scrollTo(x: desired)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilitySummary)
  }

  private func edgeCanvas(_ layout: OverviewFlowSummaryLayout) -> some View {
    Canvas { context, _ in
      let quietColor = Palette.lineStrong
      let wentColor = Palette.ink3

      // Draw quiet edges before taken edges so active paths sit cleanly on top.
      let ordered = layout.edges.sorted { !$0.went && $1.went }
      for edge in ordered {
        guard edge.points.count >= 2 else { continue }
        let color = edge.went ? wentColor : quietColor
        let lineWidth: CGFloat = edge.went ? 1.45 : 1.2
        let style = StrokeStyle(
          lineWidth: lineWidth,
          lineCap: .round,
          lineJoin: .round,
          dash: edge.back ? [3.5, 3.5] : []
        )
        let path = orthogonalPath(edge.points, radius: mode == .compact ? 6 : 8)
        context.stroke(path, with: .color(color), style: style)

        if (mode == .expanded || edge.back), let tip = edge.points.last, edge.points.count >= 2 {
          let prev = edge.points[edge.points.count - 2]
          let angle = atan2(tip.y - prev.y, tip.x - prev.x)
          context.stroke(
            chevronHead(at: tip, angle: angle, size: mode == .compact ? 3.5 : 4.2),
            with: .color(color),
            style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
          )
        }
      }
    }
    .frame(width: max(1, layout.width), height: max(1, layout.height))
    .allowsHitTesting(false)
  }

  @ViewBuilder
  private func nodePill(_ node: OverviewFlowSummaryLayout.Node) -> some View {
    let step = node.step
    let shape = RoundedRectangle(cornerRadius: mode == .compact ? 7 : 10, style: .continuous)
    let isWaiting = step.state == .needsYou
    let isRunning = step.state == .running
    let isDone = step.state == .done
    let isTodo = step.state == .notReached || step.state == .waiting || step.state == .unknown

    let fill: Color =
      if isWaiting {
        Palette.attTint
      } else {
        Palette.card
      }

    let stroke: Color =
      if isWaiting {
        Palette.attDot.opacity(0.60)
      } else if isRunning {
        Palette.ink.opacity(0.46)
      } else if isTodo {
        Palette.ink.opacity(0.10)
      } else {
        Palette.ink.opacity(0.16)
      }

    let strokeWidth: CGFloat = (isWaiting || isRunning) ? 1.25 : 0.9

    if mode == .compact {
      HStack(spacing: 4) {
        if isDone {
          Image(icon: .check)
            .font(Typography.icon(10.5, .bold))
            .foregroundStyle(Palette.success)
        } else if isRunning {
          DotMatrix(size: 11, tint: Palette.ink2, live: true)
        } else if step.state == .error {
          Image(icon: .alert)
            .font(Typography.icon(11))
            .foregroundStyle(Palette.danger)
        }
        if !node.compactDot {
          Text(verbatim: step.shownName)
            .font(.system(size: 12, weight: (isWaiting || isRunning) ? .semibold : (isTodo ? .regular : .medium)))
            .foregroundStyle(isWaiting ? Palette.att : (isTodo ? Palette.ink3 : Palette.ink))
            .lineLimit(1)
          if isWaiting {
            Text("Needs review")
              .font(.system(size: 10.5, weight: .medium))
              .foregroundStyle(Palette.att)
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
          } else if step.rounds > 1 {
            Text("R\(step.rounds)")
              .font(.system(size: 10.5, weight: .medium))
              .foregroundStyle(Palette.ink2)
              .monospacedDigit()
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
          }
        }
      }
      .padding(.horizontal, node.compactDot ? 0 : 7)
      .frame(width: node.width, height: node.height)
      .background(fill, in: shape)
      .overlay(shape.strokeBorder(stroke, lineWidth: strokeWidth))
    } else {
      // Expanded Workflows filter card: name + round on line 1, agent mark + elapsed/status on line 2.
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 4) {
          if isDone {
            Image(icon: .check)
              .font(Typography.icon(10.5, .bold))
              .foregroundStyle(Palette.success)
          } else if isRunning {
            DotMatrix(size: 11, tint: Palette.ink2, live: true)
          }
          Text(verbatim: step.shownName)
            .font(.system(size: 12.5, weight: (isWaiting || isRunning) ? .semibold : .medium))
            .foregroundStyle(isWaiting ? Palette.att : (isTodo ? Palette.ink3 : Palette.ink))
            .lineLimit(1)
          if step.rounds > 1 {
            Text("R\(step.rounds)")
              .font(.system(size: 10.5))
              .foregroundStyle(Palette.ink3)
              .monospacedDigit()
              .lineLimit(1)
              .fixedSize(horizontal: true, vertical: false)
          }
        }
        if !isTodo || step.mode == "review" {
          HStack(spacing: 4) {
            if let agentId = step.agentId, !isTodo {
              AgentMark(agentId, size: 11)
            }
            Text(verbatim: expandedSecondaryText(step))
              .font(.system(size: 11))
              .foregroundStyle(isWaiting ? Palette.att : Palette.ink3)
              .lineLimit(1)
              .monospacedDigit()
          }
        }
      }
      .padding(.horizontal, 9)
      .frame(width: node.width, height: node.height, alignment: .leading)
      .background(fill, in: shape)
      .overlay(shape.strokeBorder(stroke, lineWidth: strokeWidth))
    }
  }

  private func expandedSecondaryText(_ step: TaskStepSummary) -> String {
    if step.state == .needsYou { return String(localized: "Needs review") }
    if step.state == .notReached || step.state == .waiting {
      return step.mode == "review" ? String(localized: "Review") : ""
    }
    if let start = step.effectiveRoundStartedAt {
      let end = step.endedAt ?? host.clock.hostMs()
      let ms = max(1000, end - start)
      return InboxTimeFormat.duration(ms)
    }
    return step.state == .running ? String(localized: "Working") : String(localized: "Done")
  }

  private var accessibilitySummary: String {
    let done = task.steps.count { $0.state == .done }
    let waiting = task.steps.filter { $0.state == .needsYou }.map(\.shownName)
    if !waiting.isEmpty {
      return String(
        localized:
          "Workflow \(task.shownWorkflowName), \(done) of \(task.steps.count) done, waiting on \(waiting.joined(separator: ", "))"
      )
    }
    return String(localized: "Workflow \(task.shownWorkflowName), \(done) of \(task.steps.count) steps done")
  }
}

// MARK: - Vertical Interactive Flowchart (Overview Workflow Detail Page)

/// Vertical workflow flowchart aligned with `Tasks/TaskFlowchart.swift` (using the same
/// `TaskFlowLayout` engine and dotted canvas). Tapping any step selects it with a blue focus ring
/// so the detail card right underneath updates to show that step's status, review, or deliverables.
struct OverviewVerticalFlowchart: View {
  let view: TaskView
  let host: HostModel
  @Binding var selectedStepId: String?
  @State private var measuredWidth: CGFloat = 353

  var body: some View {
    let availW = max(280, measuredWidth - 16)
    let metrics = TaskFlowLayout.Metrics.adaptive(
      forAvailableWidth: availW,
      workflow: view.workflow,
      edgeLabel: edgeLabelText
    )
    let layout = TaskFlowLayout.of(view.workflow, metrics: metrics, edgeLabel: edgeLabelText) { _ in 38 }
    let scale = max(0.68, min(1.0, availW / max(1, layout.width)))
    let scaledW = layout.width * scale
    let scaledH = layout.height * scale
    let hideNarrowAgents = layout.nodes.contains { $0.width < 130 }

    ScrollView(.horizontal, showsIndicators: false) {
      ZStack(alignment: .topLeading) {
        verticalArrows(layout)
        ForEach(layout.edges) { edge in
          verticalLabel(edge, several: layout.edges.count { !$0.back && $0.from == edge.from } > 1)
        }
        ForEach(layout.outs) { out in
          verticalOutStub(out)
        }
        ForEach(layout.nodes, id: \.id) { node in
          verticalNode(node, hideNarrowAgents: hideNarrowAgents)
            .position(x: node.x + node.width / 2, y: node.y + node.height / 2)
        }
        ForEach(layout.ends, id: \.end) { end in
          verticalEndCircle(end: end.end, reached: view.end == end.end)
            .position(x: end.x, y: end.y)
        }
      }
      .frame(width: layout.width, height: layout.height, alignment: .topLeading)
      .scaleEffect(scale, anchor: .topLeading)
      .frame(width: scaledW, height: scaledH, alignment: .topLeading)
      .frame(minWidth: availW, alignment: .center)
      .padding(.horizontal, 8)
      .padding(.vertical, 8)
    }
    .frame(maxWidth: .infinity)
    .frame(height: max(190, scaledH + 18))
    .onGeometryChange(for: CGFloat.self) { proxy in
      proxy.size.width
    } action: { _, width in
      if width > 0 { measuredWidth = width }
    }
    .background {
      ZStack {
        Palette.codeBlock
        OverviewDottedGround()
      }
    }
    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
  }

  private func takenArrows(_ edge: TaskFlowLayout.Edge) -> [ArrowView] {
    let names = edge.outcomes.isEmpty ? [""] : edge.outcomes
    return view.arrows.filter { $0.from == edge.from && names.contains($0.outcome) }
  }

  private func isTaken(_ edge: TaskFlowLayout.Edge) -> Bool {
    takenArrows(edge).contains { $0.taken > 0 }
  }

  private func backUses(from: String, outcomes: [String]) -> (taken: Int, limit: Int) {
    let names = outcomes.isEmpty ? [""] : outcomes
    let arrow = view.arrows.first { $0.from == from && names.contains($0.outcome) }
    let step = view.workflow.steps.first { $0.id == from }
    let limit =
      arrow?.limit ?? step?.outcomes.first { outcomes.contains($0.name) }?.limit ?? view.workflow.sendBackLimit
    return (arrow?.taken ?? 0, limit)
  }

  private func backUses(_ edge: TaskFlowLayout.Edge) -> (taken: Int, limit: Int) {
    backUses(from: edge.from, outcomes: edge.outcomes)
  }

  private func edgeLabelText(from: String, outcomes: [String], back: Bool) -> String {
    let name = outcomes.formatted(.list(type: .or).locale(ShownLanguage.locale))
    if back {
      let uses = backUses(from: from, outcomes: outcomes)
      return uses.taken > 0 ? "\(name) \(uses.taken)/\(uses.limit)" : name
    }
    return name
  }

  private func verticalArrows(_ layout: TaskFlowLayout) -> some View {
    let ordered = layout.edges.sorted { !isTaken($0) && isTaken($1) }
    return Canvas { context, _ in
      for edge in ordered {
        var pts = edge.points
        guard let last = pts.popLast(), let before = pts.last else { continue }
        let dx = last.x - before.x
        let dy = last.y - before.y
        let len = max(1, hypot(dx, dy))
        let tip = CGPoint(x: last.x - dx / len, y: last.y - dy / len)
        pts.append(tip)

        let taken = isTaken(edge)
        let color: Color = taken ? (edge.back ? Palette.warning : Palette.control) : Palette.lineStrong
        let width: CGFloat = taken && !edge.back ? 1.6 : 1.25
        let style = StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: edge.back ? [4, 3] : [])
        context.stroke(orthogonalPath(pts, radius: edge.back ? 10 : 8), with: .color(color), style: style)
        context.stroke(
          chevronHead(at: tip, angle: atan2(dy, dx), size: 4.5),
          with: .color(color),
          style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
        )
        if edge.join, !edge.back, pts.count > 2 {
          let bus = pts[pts.count - 2]
          let dot = CGPoint(x: tip.x, y: bus.y + (tip.y - bus.y) * 0.35)
          context.fill(
            Path(ellipseIn: CGRect(x: dot.x - 3.5, y: dot.y - 3.5, width: 7, height: 7)), with: .color(color))
        }
      }
      for out in layout.outs {
        var stub = Path()
        stub.move(to: out.start)
        stub.addLine(to: CGPoint(x: out.center.x - TaskFlowLayout.endSize / 2, y: out.center.y))
        context.stroke(stub, with: .color(Palette.lineStrong), style: StrokeStyle(lineWidth: 1.25, dash: [4, 3]))
      }
    }
    .frame(width: layout.width, height: layout.height)
    .allowsHitTesting(false)
  }

  @ViewBuilder
  private func verticalLabel(_ edge: TaskFlowLayout.Edge, several: Bool) -> some View {
    if edge.back || several {
      let labelText = edgeLabelText(from: edge.from, outcomes: edge.outcomes, back: edge.back)
      if edge.back {
        let uses = backUses(edge)
        Text(verbatim: labelText)
          .font(.system(size: 10, weight: uses.taken > 0 ? .medium : .regular))
          .foregroundStyle(uses.taken >= uses.limit ? Palette.warning : (uses.taken > 0 ? Palette.ink2 : Palette.ink3))
          .monospacedDigit()
          .lineLimit(1)
          .fixedSize()
          .frame(width: edge.labelFrame.width, alignment: edge.rightLane ? .leading : .trailing)
          .position(x: edge.labelFrame.midX, y: edge.labelFrame.midY)
      } else {
        Text(verbatim: labelText)
          .font(.system(size: 10.5, weight: .medium))
          .foregroundStyle(isTaken(edge) ? Palette.ink2 : Palette.ink3)
          .lineLimit(1)
          .padding(.horizontal, 6)
          .frame(height: 17)
          .background(Palette.card, in: Capsule())
          .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
          .fixedSize()
          .position(x: edge.labelFrame.midX, y: edge.labelFrame.midY)
      }
    }
  }

  private func verticalOutStub(_ out: TaskFlowLayout.Out) -> some View {
    let size = TaskFlowLayout.endSize
    return ZStack(alignment: .topLeading) {
      Text(verbatim: out.outcomes.formatted(.list(type: .or).locale(ShownLanguage.locale)))
        .font(.system(size: 11))
        .foregroundStyle(Palette.ink3)
        .lineLimit(1)
        .fixedSize()
        .offset(x: out.start.x + 6, y: out.start.y - 22)
      verticalEndCircle(end: out.end, reached: view.end == out.end)
        .offset(x: out.center.x - size / 2, y: out.center.y - size / 2)
    }
  }

  private func verticalEndCircle(end: TaskEnd, reached: Bool) -> some View {
    ZStack {
      if reached {
        Circle().fill(end == .done ? Palette.success : Palette.ink3)
      } else {
        Circle().fill(Palette.card)
        Circle().strokeBorder(Palette.lineStrong, lineWidth: 1.5)
      }
      Image(icon: end == .done ? .check : .minus)
        .font(Typography.icon(13))
        .foregroundStyle(reached ? Palette.card : Palette.ink3)
    }
    .frame(width: TaskFlowLayout.endSize, height: TaskFlowLayout.endSize)
    .accessibilityLabel(Text(TaskWords.ended(end == .done ? .done : .dropped)))
  }

  @ViewBuilder
  private func verticalNode(_ node: TaskFlowLayout.Node, hideNarrowAgents: Bool) -> some View {
    if let facts = TaskStepFacts(view, node.id) {
      let selected = selectedStepId == node.id
      let shape = RoundedRectangle(cornerRadius: 11, style: .continuous)
      let isWaiting = facts.state == .needsYou
      let isRunning = facts.state == .running
      let isDone = facts.state == .done
      let isIdle = facts.state == .notReached && facts.round == nil
      let stepName = TaskWords.step(view, node.id)
      let hasLeading = isDone || isRunning || facts.state == .error
      let roundNum = (facts.round?.n ?? 0) > 1 ? facts.round?.n : nil
      let nameWeight: UIFont.Weight = (isWaiting || isRunning) ? .semibold : .medium
      let showRound =
        roundNum.map {
          stepNameFitsWithRound(
            stepName, weight: nameWeight, hasLeading: hasLeading, roundText: "R\($0)", boxWidth: node.width)
        } ?? false
      let showTrailingMark =
        !(hideNarrowAgents && node.width < 130)
        && stepNameFitsWithTrailingMark(
          stepName, weight: nameWeight, hasLeading: hasLeading, roundText: showRound ? roundNum.map { "R\($0)" } : nil,
          boxWidth: node.width)

      let bg: Color = isWaiting ? Palette.attTint : Palette.card
      let border: Color =
        if isWaiting {
          Palette.attDot
        } else if isRunning {
          Palette.ink.opacity(0.46)
        } else if facts.state == .error {
          Palette.dangerStrong
        } else {
          Palette.line
        }

      Button {
        withAnimation(.snappy(duration: 0.18)) {
          selectedStepId = node.id
        }
      } label: {
        HStack(spacing: 4) {
          if isDone {
            Image(icon: .check)
              .font(Typography.icon(11, .bold))
              .foregroundStyle(Palette.success)
          } else if isRunning {
            DotMatrix(size: 10, tint: Palette.ink2, live: true)
          } else if facts.state == .error {
            Image(icon: .alert)
              .font(Typography.icon(12))
              .foregroundStyle(Palette.dangerStrong)
          }

          Text(stepName)
            .font(.system(size: 12.5, weight: (isWaiting || isRunning) ? .semibold : .medium))
            .foregroundStyle(isWaiting ? Palette.att : (isIdle ? Palette.ink3 : Palette.ink))
            .lineLimit(1)

          if showRound, let r = roundNum {
            Text(verbatim: "R\(r)")
              .font(.system(size: 10.5, weight: .medium))
              .foregroundStyle(Palette.ink3)
              .monospacedDigit()
              .lineLimit(1)
              .fixedSize()
          }

          if showTrailingMark {
            Spacer(minLength: 2)

            if facts.step.by == .you || (isIdle && facts.step.youReview) {
              Image(icon: .user)
                .font(Typography.icon(12))
                .foregroundStyle(isWaiting ? Palette.att : Palette.ink3)
            } else if let pick = facts.pick {
              AgentMark(pick.agentId, size: 13)
            }
          } else {
            Spacer(minLength: 0)
          }
        }
        .padding(.horizontal, showTrailingMark ? 8 : 7)
        .frame(width: node.width, height: node.height)
        .background(bg, in: shape)
        .overlay(shape.strokeBorder(border, lineWidth: (isWaiting || isRunning) ? 1.4 : 0.75))
        .overlay {
          if selected {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .strokeBorder(Palette.control, lineWidth: 2)
              .padding(-3.5)
          }
        }
        .shadow(color: Palette.ink.opacity(0.05), radius: 1.5, y: 1)
        .contentShape(shape)
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(selected ? .isSelected : [])
    }
  }

  /// Keeps the full step name readable first: if showing the compact round tag (`R2`) would
  /// force the step name to truncate in a tight 3-column box, drop `R2` here (the step card below
  /// always displays the round number).
  private func stepNameFitsWithRound(
    _ name: String,
    weight: UIFont.Weight,
    hasLeading: Bool,
    roundText: String,
    boxWidth: CGFloat
  ) -> Bool {
    let nameW = measuredTextWidth(name, size: 12.5, weight: weight)
    let roundW = measuredTextWidth(roundText, size: 10.5, weight: .medium)
    let leadingW: CGFloat = hasLeading ? 15 : 0
    let paddingW: CGFloat = 14
    return paddingW + leadingW + nameW + 4 + roundW + 4 <= boxWidth
  }

  /// Drops the trailing agent/user icon first when a box is too tight so the step name stays readable
  /// without unnecessary truncation; the selected step detail panel below always names the agent.
  private func stepNameFitsWithTrailingMark(
    _ name: String,
    weight: UIFont.Weight,
    hasLeading: Bool,
    roundText: String?,
    boxWidth: CGFloat
  ) -> Bool {
    let nameW = measuredTextWidth(name, size: 12.5, weight: weight)
    let leadingW: CGFloat = hasLeading ? 15 : 0
    let roundW: CGFloat = roundText.map { 4 + measuredTextWidth($0, size: 10.5, weight: .medium) } ?? 0
    let trailingW: CGFloat = 19
    let paddingW: CGFloat = 16
    return paddingW + leadingW + nameW + roundW + trailingW + 2 <= boxWidth
  }

  private func measuredTextWidth(_ text: String, size: CGFloat, weight: UIFont.Weight) -> CGFloat {
    ceil((text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size, weight: weight)]).width)
  }
}

private struct OverviewDottedGround: View {
  var body: some View {
    Canvas { context, size in
      guard size.width > 0, size.height > 0 else { return }
      var path = Path()
      let step: CGFloat = 16
      var y: CGFloat = 6
      while y < size.height {
        var x: CGFloat = 6
        while x < size.width {
          path.addEllipse(in: CGRect(x: x, y: y, width: 1.6, height: 1.6))
          x += step
        }
        y += step
      }
      context.fill(path, with: .color(Palette.lineStrong.opacity(0.75)))
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

// MARK: - Shared Geometry Helpers

private func orthogonalPath(_ points: [CGPoint], radius: CGFloat) -> Path {
  var kept: [CGPoint] = []
  for p in points where kept.last != p { kept.append(p) }
  var path = Path()
  guard let first = kept.first else { return path }
  path.move(to: first)
  for i in kept.indices.dropFirst() {
    let pt = kept[i]
    if i < kept.count - 1 {
      let prev = kept[i - 1]
      let next = kept[i + 1]
      let room = min(hypot(pt.x - prev.x, pt.y - prev.y), hypot(next.x - pt.x, next.y - pt.y))
      path.addArc(tangent1End: pt, tangent2End: next, radius: min(radius, room / 2))
    } else {
      path.addLine(to: pt)
    }
  }
  return path
}

private func chevronHead(at tip: CGPoint, angle: CGFloat, size: CGFloat) -> Path {
  var head = Path()
  head.move(to: CGPoint(x: -size, y: -size))
  head.addLine(to: .zero)
  head.addLine(to: CGPoint(x: -size, y: size))
  return head.applying(CGAffineTransform(translationX: tip.x, y: tip.y).rotated(by: angle))
}
