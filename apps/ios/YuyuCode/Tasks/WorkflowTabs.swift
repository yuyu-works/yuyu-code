import SwiftUI
import YuyuKit

/// The two halves in the bar of a conversation and of the workflow it started, the conversation on
/// the left. A tap on one goes there and stops nothing; the half that is open carries its page's
/// menu, as the title in its place did.
struct WorkflowTabs: View {
  enum Half { case source, workflow }

  let task: TaskSummary
  let source: WorkflowSource
  var away = false
  /// The half that is open.
  let at: Half
  /// The other half is a page of its own, rather than another face of this one.
  var leaves = true
  /// How wide the bar lets them be. They fill a phone's, and take what they need of a wider one.
  let room: CGFloat
  var menu: (() -> [PopItem])?
  let go: () -> Void
  /// The pill goes ahead of the page it leads to.
  @State private var left = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var pill: Half { left ? (at == .source ? .workflow : .source) : at }

  var body: some View {
    Halves(at: pill == .source ? 0 : 1) {
      Capsule().fill(Palette.selected)
      half(.source)
      half(.workflow)
    }
    .padding(4)
    .frame(idealWidth: room < 380 ? room : nil, maxWidth: min(room, 380))
    .yuyuGlass(in: Capsule())
    .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.86), value: pill)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("Conversation and workflow", tableName: "Yuyu"))
  }

  @ViewBuilder private func half(_ half: Half) -> some View {
    let on = pill == half
    Group {
      if half == at, let menu {
        PopButton(items: menu) { label(half, on: on) }
          .accessibilityHint(half == .source ? Text("Opens the session menu") : Text("Opens the task menu"))
      } else {
        Button {
          guard half != at else { return }
          if leaves { leave() }
          go()
        } label: {
          label(half, on: on)
        }
      }
    }
    .buttonStyle(.plain)
    .accessibilityLabel(half == .source ? Text(verbatim: source.name) : spoken)
    .accessibilityAddTraits(half == at ? [.isButton, .isSelected] : .isButton)
  }

  private func leave() {
    left = true
    Task {
      // The other page is over this one by now, or never came.
      try? await Task.sleep(for: .seconds(0.7))
      left = false
    }
  }

  private func label(_ half: Half, on: Bool) -> some View {
    HStack(spacing: 6) {
      switch half {
      case .source:
        WorkflowSourceMark(source: source, size: 16, faded: !on)
        Text(verbatim: source.name).truncationMode(.tail)
      case .workflow:
        TaskRing(states: task.ringStates(away: away), ended: task.endedEarly, size: 14, line: 2)
          .frame(width: 16, height: 16)
        ViewThatFits(in: .horizontal) {
          title.monospacedDigit()
          Text("Workflow", tableName: "Yuyu").fixedSize()
        }
      }
    }
    .lineLimit(1)
    .font(Typography.scaled(15, on ? .semibold : .medium, relativeTo: .subheadline, largest: 1.2))
    .foregroundStyle(on ? Palette.ink : Palette.ink2)
    .padding(.horizontal, 11)
    .frame(maxWidth: .infinity, minHeight: 36)
    .contentShape(Rectangle().inset(by: -4))
  }

  private var title: Text {
    switch task.status {
    case .done: Text("Workflow", tableName: "Yuyu")
    case .cancelled, .dropped: Text("Workflow tab, stopped", tableName: "Yuyu")
    case .running, .unknown: Text("Workflow \(task.workflowStepAt)/\(task.steps.count)", tableName: "Yuyu")
    }
  }

  /// The name with what its ring only shows.
  private var spoken: Text {
    if away || task.status != .running { return title }
    if task.error { return Text("\(title), \(Text("Stuck"))") }
    return task.needsYou ? Text("\(title), \(Text("Needs you"))") : title
  }
}

/// The mark of the conversation a workflow started from: its agent's, or what became of it.
struct WorkflowSourceMark: View {
  let source: WorkflowSource
  var size: CGFloat = 16
  /// The agent's mark goes gray; what became of the conversation stays as clear as the name.
  var faded = false

  var body: some View {
    if let icon = source.icon {
      // A navigation bar draws its symbols a size larger than asked for.
      Image(icon: icon).font(Typography.icon(size + 1)).imageScale(.medium)
    } else if let agent = source.session?.agentId, !agent.isEmpty {
      AgentMark(agent, size: size).grayscale(faded ? 1 : 0).opacity(faded ? 0.6 : 1)
    }
  }
}

/// Two halves side by side over the pill behind the open one. Room left over is shared; when there
/// is too little, the conversation's name gives way, and the workflow's count, which its ring shows
/// too, once less than four characters or so would be left of the name.
private struct Halves: Layout {
  /// 0 with the pill on the first half, 1 on the second.
  var at: CGFloat

  var animatableData: CGFloat {
    get { at }
    set { at = newValue }
  }

  private func widths(in total: CGFloat?, _ subviews: Subviews) -> (CGFloat, CGFloat) {
    let first = subviews[1].sizeThatFits(.unspecified).width
    var second = subviews[2].sizeThatFits(.unspecified).width
    guard let total, total.isFinite else { return (first, second) }
    if total - second < min(first, 104) { second = subviews[2].sizeThatFits(.zero).width }
    let spare = total - first - second
    if spare >= 0 { return (first + spare / 2, second + spare / 2) }
    let kept = min(second, total * 0.7)
    return (total - kept, kept)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let (first, second) = widths(in: proposal.width, subviews)
    let height = subviews.dropFirst().map { $0.sizeThatFits(.unspecified).height }.max() ?? 0
    return CGSize(width: first + second, height: height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let (first, second) = widths(in: bounds.width, subviews)
    func place(_ index: Int, x: CGFloat, width: CGFloat) {
      subviews[index].place(
        at: CGPoint(x: bounds.minX + x, y: bounds.minY),
        proposal: ProposedViewSize(width: width, height: bounds.height))
    }
    place(0, x: first * at, width: first + (second - first) * at)
    place(1, x: 0, width: first)
    place(2, x: first, width: second)
  }
}
