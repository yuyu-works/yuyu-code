import SwiftUI
import YuyuKit

/// Preserve the project's ordering within each section, counting work sessions inside a batch. A
/// workflow and its conversation share the section of the more pressing one, but in an order set by
/// hand.
struct ProjectListSections {
  var waiting: [HomeRow] = []
  var running: [HomeRow] = []
  var rest: [ProjectSessionGroup] = []

  init(_ groups: [ProjectSessionGroup], byHand: Bool) {
    for group in groups {
      var recent: [HomeRow] = []
      for block in byHand ? group.rows.map({ [$0] }) : group.rows.blocks {
        switch HomeListPlan.Item(block.map(\.homeItem))?.state {
        case .wait: waiting += block
        case .run: running += block
        case .read, .new, nil: recent += block
        }
      }
      if !recent.isEmpty { rest.append(ProjectSessionGroup(kind: group.kind, rows: recent)) }
    }
  }
}

/// A shortcut at the top of a project's page.
struct ProjectToolTile: View {
  let icon: ImageResource
  let title: Text
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      VStack(spacing: 6) {
        Image(icon: icon).font(Typography.icon(20)).foregroundStyle(Palette.ink)
        title.font(Typography.scaled(12.5, .medium, relativeTo: .caption)).foregroundStyle(Palette.ink2)
          .lineLimit(1).minimumScaleFactor(0.8)
      }
      .frame(maxWidth: .infinity, minHeight: 66)
      .homeCardSurface()
      .contentShape(Rectangle())
    }
    .buttonStyle(PressScale(scale: 0.97))
  }
}
