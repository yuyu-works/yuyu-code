import SwiftUI
import YuyuKit

/// The second line and the trailing indicator always come from the same state.
struct HomeCardStatus {
  var detail: Text
  var end: HomeCardEnd
  var unread: Bool

  static func joined(_ parts: [Text?]) -> Text {
    let words = parts.compactMap { $0 }
    guard let first = words.first else { return Text(verbatim: "") }
    return words.dropFirst().reduce(first) { Text("\($0) · \($1)") }
  }

  static func activity(running: Int, waiting: Int) -> Text? {
    guard running > 0 || waiting > 0 else { return nil }
    return joined([
      running > 0 ? Text("\(running) running").fontWeight(.medium).foregroundStyle(Palette.ink) : nil,
      waiting > 0 ? Text("\(waiting) need you").foregroundStyle(Palette.att) : nil,
    ])
  }

  static func time(_ ms: Double) -> Text {
    let date = Date(timeIntervalSince1970: ms / 1000)
    if Date.now.timeIntervalSince(date) < 60 { return Text("Now") }
    return Text(verbatim: date.formatted(.relative(presentation: .numeric, unitsStyle: .wide)))
  }

  init(
    summary: SessionSummary?, task: TaskSummary? = nil, run: RunLine? = nil, waiting: Int, running: Bool,
    unread: Bool, live: Bool, updatedAt: Double
  ) {
    self.unread = unread
    let step = task?.steps.first { $0.state == .running || $0.state == .needsYou || $0.state == .error }
    let activity = summary?.activity?.shownText ?? summary?.plan?.current?.text ?? step?.name
    let note = activity.map { Text(verbatim: $0) }
    if waiting > 0 {
      let label =
        summary?.status == .awaitingPermission ? Text("Awaiting approval", tableName: "Yuyu") : Text("Needs you")
      detail = Self.joined([label.foregroundStyle(Palette.att).fontWeight(.medium), note])
      end = .waiting(waiting)
    } else if running {
      let plan = run?.plan ?? summary.flatMap { RunLine(summary: $0).plan }
      let progress = plan.map { Text(verbatim: "\($0.number)/\($0.total)") }
      detail = Self.joined([Text("Running").foregroundStyle(Palette.ink).fontWeight(.medium), note, progress])
      end = .running(live: live)
    } else {
      end = unread ? .unread : .none
      if let summary, let ending = RowEnding(summary) {
        switch ending {
        case .failed(let reason):
          detail = Self.joined([
            Text("Something went wrong", tableName: "Yuyu").foregroundStyle(Palette.dangerStrong),
            reason.map { Text(verbatim: $0) },
          ])
        default:
          detail = Self.joined([ending.line, ending.time(now: .now)])
        }
      } else if task?.error == true {
        detail = Self.joined([
          Text("Something went wrong", tableName: "Yuyu").foregroundStyle(Palette.dangerStrong), note,
        ])
      } else {
        detail = Self.joined([unread ? Text("Finished", tableName: "Yuyu") : nil, Self.time(updatedAt)])
      }
    }
  }

  init(chat: BotChat, summary: SessionSummary?, live: Bool) {
    let waits = summary.map(OverviewRunningNowLogic.sessionWaits) == true
    self.init(
      summary: summary, waiting: waits ? max(1, summary?.permissionCount ?? 0) : 0,
      running: summary.map(OverviewRunningNowLogic.sessionWorks) == true, unread: summary?.attention == .unread,
      live: live, updatedAt: summary?.updatedAt ?? chat.updatedAt)
  }

  init(node: HomeNode, run: RunLine?) {
    self.init(
      summary: node.session, task: node.task, run: run, waiting: node.needsYou ? max(1, node.requests) : 0,
      running: HomeGroup(node) == .running, unread: node.unseen, live: node.host.state.isConnected,
      updatedAt: node.updatedAt)
  }
}

extension HomeNode {
  func cardAgent(in app: AppModel) -> String? {
    if let task { return task.agents.first }
    if let agent = session?.agentId, !agent.isEmpty { return agent }
    return session?.bot.flatMap { app.resolveBot(for: $0, fallbackHost: host)?.bot.agentId }
  }

  func cardMark(in app: AppModel) -> HomeCardMark {
    if let task { return .workflow(task.steps.map(\.state)) }
    let avatar =
      session?.isBotWork == true
      ? session?.bot.flatMap { app.resolveBot(for: $0, fallbackHost: host)?.bot.avatar } : nil
    return .agent(cardAgent(in: app), bot: avatar)
  }
}

extension BotChat {
  func homeMark(in bot: BotView, summary: SessionSummary?) -> HomeCardMark {
    let id = summary?.agentId
    return .agent(id?.isEmpty == false ? id : bot.agentId, channel: channel?.channelKey)
  }
}
