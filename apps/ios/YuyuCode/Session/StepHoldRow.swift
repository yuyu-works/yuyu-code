import SwiftUI
import YuyuKit

struct StepHoldControls: View {
  let step: StepSessionModel
  let shown: StepHoldTarget
  let generation: Int
  let returnToOrigin: (String) -> Void
  @State private var confirming = false

  private var host: HostModel { step.taskHost }

  var body: some View {
    let busy = step.holdActions.busy || step.task?.busy == true || host.stoppingWorkflows.contains(shown.taskId)
    StepHoldRow(
      state: shown.state, busy: busy, connected: host.state.isConnected, canKeepGoing: step.canKeepGoing,
      onKeepGoing: { submit(stop: false) },
      onStopWorkflow: {
        if case .talking = shown.state { confirming = true } else { submit(stop: true) }
      },
      onReturnToOrigin: {
        if !busy, host.welcomeGeneration == generation, step.hold == shown, let id = shown.origin {
          returnToOrigin(id)
        }
      }
    )
    .stopWorkflowAlert(
      isPresented: $confirming,
      prompt: step.view.map { WorkflowStopPrompt(view: $0, preferredStepId: shown.stepId) }
    ) { submit(stop: true) }
    .task(
      id:
        "\(host.id)/\(shown.origin ?? "")/\(host.state.isConnected)/\(shown.origin.flatMap { host.summary($0) } != nil)"
    ) {
      if let origin = shown.origin { await host.askForSession(origin) }
    }
    .onChange(of: shown) { confirming = false }
    .onChange(of: generation) { confirming = false }
  }

  private func submit(stop: Bool) {
    Task { await step.act(on: shown, stop: stop, generation: generation) }
  }
}

/// The row tucked behind `ComposerTray`'s upper edge (matching `ComposerQueue`'s single card)
/// when a workflow step is held by the user or its workflow has stopped.
///
/// Adapts via `ViewThatFits` without language checks: fits on one horizontal line when room allows,
/// wraps the buttons onto a second equal-width row when tighter (English, narrow widths, larger text),
/// and stacks buttons vertically at extreme Dynamic Type sizes so nothing truncates or overlaps.
struct StepHoldRow: View {
  let state: StepHoldBarState
  let busy: Bool
  let connected: Bool
  var canKeepGoing: Bool = true
  let onKeepGoing: () -> Void
  let onStopWorkflow: () -> Void
  let onReturnToOrigin: () -> Void

  private struct ActionItem: Identifiable {
    let id: String
    let title: String
    let primary: Bool
    let enabled: Bool
    let run: () -> Void
  }

  private var icon: ImageResource {
    switch state {
    case .stopped, .talking: .pauseCircle
    case .workflowStopped: .stopCircle
    }
  }

  private var prompt: String {
    switch state {
    case .stopped:
      String(localized: "Stop the whole workflow too?")
    case .talking(let stepName):
      String(localized: "\u{201C}\(stepName)\u{201D} is waiting for you")
    case .workflowStopped:
      String(localized: "Workflow stopped")
    }
  }

  private var actions: [ActionItem] {
    let keepGoingLabel = String(
      localized: LocalizedStringResource("workflow.hold.keepGoing", defaultValue: "Keep going"))
    let stopLabel = String(localized: "Stop workflow")
    let rpcEnabled = connected && !busy
    let keepGoingEnabled = rpcEnabled && canKeepGoing
    switch state {
    case .stopped:
      return [
        ActionItem(id: "go", title: keepGoingLabel, primary: false, enabled: keepGoingEnabled, run: onKeepGoing),
        ActionItem(id: "stop", title: stopLabel, primary: true, enabled: rpcEnabled, run: onStopWorkflow),
      ]
    case .talking:
      return [
        ActionItem(id: "stop", title: stopLabel, primary: false, enabled: rpcEnabled, run: onStopWorkflow),
        ActionItem(id: "go", title: keepGoingLabel, primary: true, enabled: keepGoingEnabled, run: onKeepGoing),
      ]
    case .workflowStopped(let canReturnToOrigin):
      guard canReturnToOrigin else { return [] }
      return [
        ActionItem(
          id: "origin",
          title: String(localized: "Back to the conversation"),
          primary: false,
          enabled: rpcEnabled,
          run: onReturnToOrigin
        )
      ]
    }
  }

  var body: some View {
    let tuck = CGFloat(ComposerQueueStackLayout.tuckHeight)
    let shape = UnevenRoundedRectangle(
      topLeadingRadius: 16,
      bottomLeadingRadius: 0,
      bottomTrailingRadius: 0,
      topTrailingRadius: 16,
      style: .continuous
    )
    ViewThatFits(in: .horizontal) {
      singleLineContent
      twoLineContent
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.bottom, tuck)
    .background(shape.fill(Palette.queueFront))
    .overlay(shape.strokeBorder(Palette.line, lineWidth: 0.5))
    .mask {
      VStack(spacing: 0) {
        Color.black
        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
          .frame(height: 8)
      }
    }
    .padding(.horizontal, CGFloat(ComposerQueueStackLayout.horizontalMargin))
    .padding(.bottom, -tuck)
    .accessibilityElement(children: .contain)
  }

  // MARK: Single-line layout

  private var singleLineContent: some View {
    let items = actions
    return HStack(spacing: 8) {
      Image(icon: icon)
        .font(Typography.icon(16))
        .foregroundStyle(Palette.ink2)
        .accessibilityHidden(true)
      Text(verbatim: prompt)
        .font(Typography.scaled(14, relativeTo: .subheadline))
        .tracking(-0.14)
        .foregroundStyle(Palette.ink)
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .accessibilitySortPriority(10)
      Spacer(minLength: 4)
      if !items.isEmpty {
        HStack(spacing: 2) {
          ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
            inlineButton(item)
              .accessibilitySortPriority(Double(items.count - index))
          }
        }
      }
    }
    .padding(.leading, 12)
    .padding(.trailing, items.isEmpty ? 12 : 6)
    .padding(.top, 2)
    .padding(.bottom, 2)
    .frame(minHeight: 48)
  }

  private func inlineButton(_ item: ActionItem) -> some View {
    Button(action: item.run) {
      Text(verbatim: item.title)
        .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
        .foregroundStyle(item.primary ? Palette.primaryInk : Palette.ink2)
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .padding(.horizontal, item.primary ? 10 : 9)
        .padding(.vertical, 5)
        .frame(minHeight: 30)
        .background(
          item.primary ? Palette.primaryBg : .clear,
          in: RoundedRectangle(cornerRadius: 9, style: .continuous)
        )
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(StepHoldButtonStyle())
    .disabled(!item.enabled)
  }

  // MARK: Two-line / stacked layout

  private var twoLineContent: some View {
    let items = actions
    return VStack(alignment: .leading, spacing: items.isEmpty ? 0 : 6) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Image(icon: icon)
          .font(Typography.icon(16))
          .foregroundStyle(Palette.ink2)
          .accessibilityHidden(true)
        Text(verbatim: prompt)
          .font(Typography.scaled(14, relativeTo: .subheadline))
          .tracking(-0.14)
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilitySortPriority(10)
      }
      if !items.isEmpty {
        ViewThatFits(in: .horizontal) {
          EqualWidthRowLayout(spacing: 8) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
              blockButton(item, singleLine: true)
                .accessibilitySortPriority(Double(items.count - index))
            }
          }
          VStack(spacing: 4) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
              blockButton(item, singleLine: false)
                .accessibilitySortPriority(Double(items.count - index))
            }
          }
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 11)
    .padding(.bottom, items.isEmpty ? 11 : 4)
  }

  private func blockButton(_ item: ActionItem, singleLine: Bool) -> some View {
    let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
    return Button(action: item.run) {
      Group {
        if singleLine {
          Text(verbatim: item.title)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        } else {
          Text(verbatim: item.title)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
      .foregroundStyle(item.primary ? Palette.primaryInk : Palette.ink)
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .frame(maxWidth: .infinity, minHeight: 34)
      .background {
        if item.primary {
          shape.fill(Palette.primaryBg)
        } else {
          Color.clear.raised(.control, in: shape)
        }
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(StepHoldButtonStyle())
    .disabled(!item.enabled)
  }
}

private struct StepHoldButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.72 : isEnabled ? 1 : 0.45)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

/// Lays out children in a horizontal row where every child gets an equal share of the available
/// width, and reports an ideal width equal to `maxChildIdealWidth * count + spacing * (count - 1)`
/// so `ViewThatFits(in: .horizontal)` cleanly rejects the row whenever any equal column would clip.
struct EqualWidthRowLayout: Layout {
  var spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard !subviews.isEmpty else { return .zero }
    let count = CGFloat(subviews.count)
    let gaps = spacing * max(0, count - 1)
    let idealSizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let maxIdealW = idealSizes.map { GeometrySafety.nonNegativeFinite($0.width) }.max() ?? 0
    if let proposedW = GeometrySafety.proposalWidth(proposal.width) {
      let itemW = max(0, (proposedW - gaps) / count)
      let maxH =
        subviews.map {
          GeometrySafety.nonNegativeFinite($0.sizeThatFits(ProposedViewSize(width: itemW, height: nil)).height)
        }.max() ?? 0
      return CGSize(width: proposedW, height: maxH)
    }
    let maxIdealH = idealSizes.map { GeometrySafety.nonNegativeFinite($0.height) }.max() ?? 0
    return CGSize(width: maxIdealW * count + gaps, height: maxIdealH)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard !subviews.isEmpty else { return }
    let count = CGFloat(subviews.count)
    let gaps = spacing * max(0, count - 1)
    let itemW = max(0, (GeometrySafety.nonNegativeFinite(bounds.width) - gaps) / count)
    let itemProposal = ProposedViewSize(width: itemW, height: GeometrySafety.nonNegativeFinite(bounds.height))
    var x = bounds.minX
    for subview in subviews {
      subview.place(at: CGPoint(x: x, y: bounds.midY), anchor: .leading, proposal: itemProposal)
      x += itemW + spacing
    }
  }
}
