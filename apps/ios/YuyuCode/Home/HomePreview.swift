import YuyuKit

struct HomeLimits: Equatable {
  let maximum: Int
  let short: Int
}

/// Keep both presentations on the board. A fold only selects one, without rereading the host.
/// Each block goes where its most pressing row belongs, and is shown or put away whole.
struct HomePreview<Row: Identifiable & Equatable>: Equatable where Row.ID == String {
  let plan: HomeListPlan
  /// The first row of each block, which names it in the plan.
  let rows: [String: Row]
  let order: [String]
  let waiting: Int
  /// What a block holds after its first row.
  private let below: [String: [Row]]

  init(
    _ blocks: [[Row]], kind: HomeListPlan.Kind, limits: HomeLimits, previous: [String] = [],
    item: (Row) -> HomeListPlan.Item
  ) {
    let named = Dictionary(
      blocks.compactMap { block in block.first.map { ($0.id, block) } }, uniquingKeysWith: { first, _ in first })
    rows = named.compactMapValues(\.first)
    below = named.compactMapValues { $0.count > 1 ? Array($0.dropFirst()) : nil }
    let items = blocks.compactMap { HomeListPlan.Item($0.map(item)) }
    waiting = items.count { $0.state == .wait }
    let fixed = kind == .bot ? 1 : 0
    let rest = items.dropFirst(fixed)
    let ranks = Dictionary(uniqueKeysWithValues: previous.enumerated().map { ($1, $0) })
    var ordered = Array(items.prefix(fixed))
    for state in [HomeListPlan.State.wait, .run, .new, .read] {
      var group = rest.filter { $0.state == state }
      // Streaming changes updatedAt. Keep existing peers in place and append newcomers.
      if !ranks.isEmpty && state != .read {
        group.sort { (ranks[$0.id] ?? Int.max) < (ranks[$1.id] ?? Int.max) }
      }
      ordered.append(contentsOf: group)
    }
    order = ordered.map(\.id)
    plan = HomeListPlan(kind: kind, items: ordered, max: limits.maximum, short: limits.short)
  }

  func shown(shortened: Bool) -> [Row] {
    let ids = shortened ? plan.short ?? plan.full : plan.full
    return ids.flatMap { id in [rows[id]].compactMap(\.self) + (below[id] ?? []) }
  }

  func stack(shortened: Bool) -> HomeListPlan.Stack? {
    shortened && plan.canShorten ? plan.shortStack : plan.fullStack
  }
}

extension HomeListPlan.Item {
  /// Rows that stand as one, by the most pressing of them.
  init?(_ block: [Self]) {
    guard let first = block.first else { return nil }
    let state = [HomeListPlan.State.wait, .run, .new].first { state in block.contains { $0.state == state } }
    self.init(id: first.id, state: state ?? .read, running: block.reduce(0) { $0 + $1.running })
  }
}

extension [HomeRow] {
  /// Each row with the workflows that run from it right below.
  var blocks: [[HomeRow]] {
    WorkflowPlacement.blocks(
      self, id: { $0.botId == nil ? $0.nodes.first?.parentId ?? $0.id : $0.id }, task: { $0.nodes.first?.task })
  }
}

extension HomeRow {
  var homeItem: HomeListPlan.Item {
    let running = nodes.count { HomeGroup($0) == .running }
    let state: HomeListPlan.State =
      if nodes.contains(where: \.needsYou) { .wait } else if running > 0 {
        .run
      } else if nodes.contains(where: \.unseen) { .new } else { .read }
    return HomeListPlan.Item(id: id, state: state, running: running)
  }
}

extension BotChat {
  func homeItem(on host: HostModel) -> HomeListPlan.Item {
    let session = sessionId.flatMap { host.summary($0) }
    let state: HomeListPlan.State =
      if let session, OverviewRunningNowLogic.sessionWaits(session) {
        .wait
      } else if let session, OverviewRunningNowLogic.sessionWorks(session) {
        .run
      } else if session?.attention == .unread { .new } else { .read }
    return HomeListPlan.Item(id: id, state: state)
  }
}
