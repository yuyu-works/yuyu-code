import SwiftUI
import YuyuKit

/// The second line and the trailing indicator always come from the same state.
struct HomeCardStatus {
  private var detail: Text
  private var preview: Text?
  private var progress: String?
  var end: HomeCardEnd
  var unread: Bool

  func line(replacing: Text? = nil, context: [Text?] = []) -> HomeCardDetail {
    HomeCardDetail(
      text: Self.joined([replacing ?? preview ?? detail] + context),
      original: Self.joined([replacing ?? detail] + context),
      progress: replacing == nil ? progress : nil, running: end.isRunning)
  }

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

  private static func strong(_ text: Text, _ color: Color = Palette.ink) -> Text {
    text.fontWeight(.medium).foregroundStyle(color)
  }

  init(
    summary: SessionSummary?, run: RunLine? = nil, waiting: Int, running: Bool, unread: Bool, live: Bool,
    updatedAt: Double
  ) {
    self.unread = unread
    if waiting > 0 || running {
      let note = summary?.activity?.shownText ?? summary?.plan?.current?.text
      let prefix: Text
      if waiting > 0 {
        let label =
          summary?.status == .awaitingPermission ? Text("Awaiting approval", tableName: "Yuyu") : Text("Needs you")
        prefix = Self.strong(label, Palette.att)
        end = .waiting(waiting)
      } else {
        prefix = Self.strong(Text("Running"))
        progress = (run?.plan ?? summary.flatMap { RunLine(summary: $0).plan })?.counter
        end = .running(live: live)
      }
      detail = Self.joined([prefix, note.map { Text(verbatim: $0) }])
      if let note {
        preview = Self.joined([prefix, Text(verbatim: homeCommand(note))])
      }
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

  /// `decides` when all that waits is a workflow its agent suggests, which is chosen, not approved.
  init(node: HomeNode, run: RunLine?, decides: Bool = false) {
    let waiting = node.needsYou ? max(1, node.requests) : 0
    let running = HomeGroup(node) == .running
    if let task = node.task {
      self.init(workflow: task, of: node, waiting: waiting)
      return
    }
    self.init(
      summary: node.session, run: run, waiting: waiting, running: running, unread: node.unseen,
      live: node.host.state.isConnected, updatedAt: node.updatedAt)
    if waiting > 0 {
      guard decides else { return }
      preview = nil
      detail = Self.joined([
        Self.strong(Text("Needs your decision", tableName: "Yuyu"), Palette.att),
        Text("Start a workflow?", tableName: "Yuyu"),
      ])
    } else if !running, let ended = node.core.endedWorkflow {
      let how =
        switch ended.status {
        case .done: Self.strong(Text("Workflow returned a result", tableName: "Yuyu"))
        case .dropped: Text("Workflow ended early", tableName: "Yuyu")
        default: Text("Workflow stopped", tableName: "Yuyu")
        }
      detail = Self.joined([how, Self.time(ended.endedAt ?? ended.updatedAt)])
    }
  }

  /// A workflow's own row, which outlives the workflow only while its result cannot go back.
  private init(workflow task: TaskSummary, of node: HomeNode, waiting: Int) {
    let host = node.host
    let ended = Self.time(task.endedAt ?? task.updatedAt)
    unread = node.unseen
    end = waiting > 0 ? .waiting(waiting) : unread ? .unread : .none
    if task.status == .done {
      let kept = Text("the result stays here for now", tableName: "Yuyu")
      detail = Self.joined([
        Self.strong(Text(verbatim: WorkflowWords.ending(task))), task.from == nil ? ended : kept,
      ])
    } else if task.status != .running {
      detail = Self.joined([Text(verbatim: WorkflowWords.ending(task)), ended])
    } else if host.isCutOff {
      end = .none
      detail = Self.joined([
        Text("Progress unknown for now", tableName: "Yuyu"),
        host.offlineSince.map { Self.time($0.timeIntervalSince1970 * 1000) },
      ])
    } else {
      let asking = node.children.lazy.filter(\.waits).compactMap(\.step).first
      let step = (asking ?? task.currentWorkflowStep).map { Text(verbatim: $0.name) }
      if task.error, asking == nil {
        detail = Self.joined([Self.strong(Text("Stuck"), Palette.dangerStrong), step])
      } else if waiting > 0 {
        detail = Self.joined([Self.strong(Text("Needs you"), Palette.att), step])
      } else {
        detail = Self.joined([Self.strong(Text("Running")), step])
        end = .running(live: host.state.isConnected)
      }
    }
  }
}

extension PlanStep {
  var counter: String { "\(number)/\(total)" }
}

extension HomeChild {
  /// The step a workflow's row stands for.
  var step: TaskStepSummary? { if case .step(let step, _) = kind { step } else { nil } }
}

extension HomeNode {
  /// All it waits for is an answer to a workflow its agent suggests.
  func onlyDecides(in app: AppModel) -> Bool {
    guard let session, ownWaits else { return false }
    let asks = app.requests.asks
    let suggested = asks.suggestions(for: host, session.id)
    return !suggested.isEmpty && suggested.allSatisfy { $0.purpose != .save }
      && asks.asks(for: host, session.id).isEmpty
  }

  func cardAgent(in app: AppModel) -> String? {
    if let task { return task.agents.first }
    if let agent = session?.agentId, !agent.isEmpty { return agent }
    return session?.bot.flatMap { app.resolveBot(for: $0, fallbackHost: host)?.bot.agentId }
  }

  func cardMark(in app: AppModel) -> HomeCardMark {
    if let task { return .workflow(task, on: host) }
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
