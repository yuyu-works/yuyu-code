import SwiftUI
import YuyuKit

/// The unlisted work of a Bot belongs in its last stack, never a second stack underneath.
struct HomeDispatch: Equatable {
  var count = 0
  var waiting = 0
  var fresh = 0
  var agents: [String?] = []
  var names: [String] = []

  mutating func add(_ title: String, agent: String?, waits: Bool, unread: Bool) {
    count += 1
    if waits { waiting += 1 } else if unread { fresh += 1 }
    if agents.count < 4 { agents.append(agent) }
    if names.count < 3 { names.append(title) }
  }

  static func collect(in app: AppModel, listed: Set<String>) -> [String: HomeDispatch] {
    var result: [String: HomeDispatch] = [:]
    var seen = listed
    for home in app.hosts {
      for job in home.botRequests where job.archivedAt == nil {
        guard let target = app.host(job.targetHostId ?? home.id) else { continue }
        let session = job.sessionId.flatMap { target.summary($0) }
        if let id = job.sessionId {
          guard seen.insert("\(target.id)/\(id)").inserted, session?.archivedAt == nil else { continue }
        } else if job.status.isTerminal {
          continue
        }
        let waits = job.isAwaitingApproval || session.map(OverviewRunningNowLogic.sessionWaits) == true
        result["\(home.id)/\(job.botId)", default: HomeDispatch()].add(
          job.title, agent: session?.agentId ?? job.agentId, waits: waits, unread: session?.attention == .unread)
      }
    }
    for host in app.hosts {
      for summary in host.summaries.values
      where summary.isBotWork && summary.archivedAt == nil && summary.parentId == nil {
        guard let ref = summary.bot, !seen.contains("\(host.id)/\(summary.id)") else { continue }
        let home = ref.homeHostId ?? host.id
        result["\(home)/\(ref.botId)", default: HomeDispatch()].add(
          summary.shownTitle, agent: summary.agentId,
          waits: OverviewRunningNowLogic.sessionWaits(summary), unread: summary.attention == .unread)
      }
    }
    return result
  }
}

struct HomePreviewTail<Row: Identifiable & Equatable>: View where Row.ID == String {
  let preview: HomePreview<Row>
  let title: Text
  let shortened: Bool
  let dim: Bool
  var dispatch = HomeDispatch()
  var workRunning = 0
  var leading: () -> Int = { 0 }
  let agent: (Row) -> String?
  let name: (Row) -> String
  let toggle: () -> Void
  let open: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var motion = HomeFoldMotion()

  var body: some View {
    let stack = preview.stack(shortened: shortened)
    let changeLength: () -> Void = {
      motion.revealHeading(rows: leading() + preview.shown(shortened: shortened).count, reduceMotion: reduceMotion)
      toggle()
    }
    if stack != nil || dispatch.count > 0 {
      let marks = (stack?.marks ?? []).map { preview.rows[$0].flatMap(agent) } + dispatch.agents
      let workOnly = stack == nil
      HomeCardStack(
        mark: .grid(marks), title: workOnly ? Text("\(dispatch.count) dispatched sessions", tableName: "Yuyu") : title,
        detail: detail(stack), dim: dim, shortened: shortened && preview.plan.canShorten,
        toggle: preview.plan.canShorten ? changeLength : nil, open: open
      )
      .homeCardPile().homeCardInsets(bottom: 13)
      .background(HomeTailAnchor(motion: motion))
      .transition(HomeTailTransition()).zIndex(-1).homeListRow()
    } else if preview.plan.canShorten {
      HomeShowFewer(action: changeLength).homeCardInsets(bottom: 0)
        .background(HomeTailAnchor(motion: motion))
        .transition(.identity).zIndex(-1).homeListRow()
    }
  }

  private func detail(_ stack: HomeListPlan.Stack?) -> Text {
    let running = (stack?.running ?? 0) + workRunning
    let waiting = (stack?.waiting ?? 0) + dispatch.waiting
    let fresh = (stack?.fresh ?? 0) + dispatch.fresh
    if running + waiting + fresh == 0 {
      let names = (stack?.names ?? []).compactMap { preview.rows[$0].map(name) } + dispatch.names
      return Text(verbatim: names.prefix(3).joined(separator: " · "))
    }
    return HomeCardStatus.joined([
      running > 0
        ? (stack == nil ? Text("\(running) running") : Text("\(running) more running", tableName: "Yuyu"))
          .foregroundStyle(Palette.ink).fontWeight(.medium) : nil,
      waiting > 0 ? Text("\(waiting) need you").foregroundStyle(Palette.att) : nil,
      fresh > 0 ? Text("\(fresh) new", tableName: "Yuyu") : nil,
    ])
  }
}
