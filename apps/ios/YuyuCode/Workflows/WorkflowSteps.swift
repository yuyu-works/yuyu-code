import SwiftUI
import YuyuKit

/// A workflow at a glance: its steps from left to right on the flowchart's dotted ground, who does
/// each over its name. Steps that run at the same time share a place. What sends work back shows
/// once it runs.
struct WorkflowSteps: View {
  let workflow: Workflow
  /// The agent that goes on with the first step.
  let agentId: String
  @Environment(\.dynamicTypeSize) private var type

  private struct Place {
    var steps: [(index: Int, step: WorkflowStep)] = []
  }

  private var places: [Place] {
    let rows = TaskFlowLayout.rows(workflow)
    var out = Array(repeating: Place(), count: (rows.values.max() ?? -1) + 1)
    for (index, step) in workflow.steps.enumerated() { out[rows[step.id] ?? 0].steps.append((index, step)) }
    return out
  }

  var body: some View {
    let places = places
    let across = max(1, min(type.isAccessibilitySize ? 2 : 4, places.count))
    VStack(spacing: 14) {
      ForEach(Array(stride(from: 0, to: places.count, by: across)), id: \.self) { start in
        HStack(alignment: .top, spacing: 0) {
          ForEach(start..<start + across, id: \.self) { at in
            if at > start { arrow.opacity(at < places.count ? 1 : 0) }
            Group {
              if at < places.count { place(places[at]) } else { Color.clear.frame(height: 1) }
            }
            .frame(maxWidth: .infinity)
            .overlay(alignment: .topTrailing) {
              // Goes on in the next line, cut short by the edge.
              if at == start + across - 1, at + 1 < places.count { arrow.offset(x: 18) }
            }
          }
        }
      }
    }
    .padding(EdgeInsets(top: 14, leading: 12, bottom: 12, trailing: 12))
    .background { DottedGround(ground: Palette.codeBlock) }
    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityElement(children: .combine)
  }

  private var arrow: some View { WorkflowArrow(weight: 1).frame(height: Typography.iconSpace(30)) }

  private func place(_ place: Place) -> some View {
    VStack(spacing: 10) {
      ForEach(place.steps, id: \.step.id) { index, step in
        VStack(spacing: 7) {
          WorkflowTile(side: 30, raised: true) {
            if step.by == .you {
              Image(icon: .user).font(Typography.icon(15)).foregroundStyle(Palette.ink2)
            } else if index == 0 {
              AgentMark(agentId, size: 15)
            } else {
              AutoSpark(size: 15)
            }
          }
          Text(verbatim: workflow.shownName(step.id))
            .threadFont(13.5, .medium, relativeTo: .footnote)
            .foregroundStyle(Palette.ink)
            .lineLimit(2)
            .minimumScaleFactor(0.85)
            .multilineTextAlignment(.center)
            .lines(18, of: 13.5)
        }
      }
    }
  }
}

/// A forward arrow between two steps: a short, quiet line with a head that stands out from it.
struct WorkflowArrow: View {
  var weight: CGFloat = 1.5

  var body: some View {
    Canvas { context, size in
      let y = size.height / 2
      var line = Path()
      line.move(to: CGPoint(x: 0, y: y))
      line.addLine(to: CGPoint(x: size.width - 0.5, y: y))
      context.stroke(line, with: .color(Palette.lineStrong), lineWidth: weight)
      var head = Path()
      head.move(to: CGPoint(x: size.width - 4.5, y: y - 4.5))
      head.addLine(to: CGPoint(x: size.width - 0.5, y: y))
      head.addLine(to: CGPoint(x: size.width - 4.5, y: y + 4.5))
      context.stroke(head, with: .color(Palette.faint), lineWidth: weight)
    }
    .frame(width: 18, height: 12)
    .accessibilityHidden(true)
  }
}
