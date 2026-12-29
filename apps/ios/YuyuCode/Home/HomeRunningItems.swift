import YuyuKit

extension RunningNowItem {
  /// The same destination Overview opens, before Home hides computers or filters its rows.
  var homeItem: HomeRunning.Item {
    switch destination {
    case .task(let task): return .node("\(host.id)/\(task.id)")
    case .session(let summary, let bot):
      if let bot {
        let id = "\(bot.ref.hostId)/\(bot.ref.botId)"
        if summary.origin == .botMain {
          guard let chat = bot.chatId else { return .unlisted }
          return .chat(bot: id, id: chat)
        }
        return .work(bot: id, target: host.id, session: summary.id, title: title, updatedAt: updatedAt)
      }
      return .node("\(host.id)/\(summary.id)")
    case .botRequest(let home, let target, let bot, let session):
      return .work(bot: "\(home)/\(bot)", target: target, session: session, title: title, updatedAt: updatedAt)
    case .routineRun: return .unlisted
    }
  }
}

extension HomeRunning {
  @MainActor static func build(in app: AppModel, snapshot: HomeProjectsSnapshot, hosts: [HostModel]) -> (
    HomeRunning, [String: HomeDispatch]
  ) {
    let live = RunningNowItem.items(in: app).filter { $0.group == .running }
    let hostIds = Set(hosts.map(\.id))
    var nodes = Set(snapshot.allFlatEditableItems.lazy.flatMap(\.nodes).map(\.id))
    // A scoped-out target can own a dispatch too. Do not move it to the Bot just
    // because the user narrowed the list to the Bot's computer.
    for host in app.hosts where !hostIds.contains(host.id) {
      let rows = HomeProject.rows(for: host, shownBotIds: app.shownProjectBotIds)
      nodes.formUnion(rows.lazy.flatMap(\.nodes).map(\.id))
    }
    let running = HomeRunning(
      items: live.map(\.homeItem), away: live.count { $0.host.isCutOff }, hosts: Set(app.hosts.map(\.id)),
      bots: Set(app.hosts.flatMap { host in host.bots.map { "\(host.id)/\($0.id)" } }), nodes: nodes)
    return (running, HomeDispatch.collect(in: app, listed: nodes))
  }
}
