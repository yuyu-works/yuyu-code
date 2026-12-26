import SwiftUI
import YuyuKit

/// Preserve the project's ordering within each section, counting work sessions inside a batch.
struct ProjectListSections {
  var waiting: [HomeRow] = []
  var running: [HomeRow] = []
  var rest: [ProjectSessionGroup] = []

  init(_ groups: [ProjectSessionGroup]) {
    for group in groups {
      var recent: [HomeRow] = []
      for row in group.rows {
        switch row.homeItem.state {
        case .wait: waiting.append(row)
        case .run: running.append(row)
        case .read, .new: recent.append(row)
        }
      }
      if !recent.isEmpty { rest.append(ProjectSessionGroup(kind: group.kind, rows: recent)) }
    }
  }
}

struct ProjectBotWorkRow: View {
  let host: HostModel
  let row: HomeRow
  let open: Bool
  let toggle: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let bot = row.botRef.flatMap { app.resolveBot(for: $0, fallbackHost: host)?.bot }
    let waiting = row.nodes.count { $0.needsYou }
    let running = row.homeItem.running
    let detail = HomeCardStatus.counts(
      running: running, waiting: waiting, total: Text("^[\(row.nodes.count) session](inflect: true)"))
    HomeCardStack(
      mark: bot.map { .avatar($0.avatar) } ?? .agent(nil), title: row.botName(in: app), detail: detail,
      end: waiting > 0 ? .waiting(waiting) : running > 0 ? .running(live: host.state.isConnected) : .none,
      dim: host.isOffline, open: toggle
    )
    .botWorkActions(row, on: host, open: open)
    .homeCardInsets()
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
