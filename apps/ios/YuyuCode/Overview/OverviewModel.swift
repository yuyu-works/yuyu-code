import SwiftUI
import YuyuKit

/// Navigation payload pushed when tapping any row in the Inbox list (or selected in iPad Column 3).
enum InboxDetailRoute: Hashable {
  case message(hostId: String, itemId: String)
  case doneBlocking(id: String)
}

/// A row's state on Home / Overview summaries (retained for Home greeting ready count & totals).
enum OverviewState: CaseIterable, Hashable {
  case ready, you, running, stopped

  var title: LocalizedStringKey {
    switch self {
    case .ready: "Ready to deliver"
    case .you: "Needs you"
    case .running: "Running"
    case .stopped: "Stopped"
    }
  }

  var color: Color {
    switch self {
    case .ready: Palette.ok
    case .you: TaskInk.amber
    case .running: Palette.attDot
    case .stopped: Palette.dangerStrong
    }
  }
}

/// A task or top-level session tracked across paired hosts (used by Home greeting & Running now).
struct OverviewRow: Identifiable {
  let node: HomeNode
  let state: OverviewState

  var id: String { node.id }
  var host: HostModel { node.host }
  var updatedAt: Double { node.updatedAt }

  static func state(_ node: HomeNode) -> OverviewState? {
    switch node.kind {
    case .task(let task):
      if task.archivedAt != nil { return nil }
      if task.status != .running { return task.unread ? .ready : nil }
      if task.error { return .stopped }
      if node.needsYou { return .you }
      return .running
    case .session(let summary):
      if node.needsYou { return .you }
      if summary.attention == .error || summary.status == .failed { return .stopped }
      if case .limit? = RowEnding(summary) { return .stopped }
      if case .failed? = RowEnding(summary) { return .stopped }
      if node.running || summary.status == .starting { return .running }
      let unread =
        summary.attention == .unread || node.children.contains { $0.session?.attention == .unread }
      return unread ? .ready : nil
    }
  }

  static func rows(_ hosts: [HostModel]) -> [OverviewRow] {
    let order = OverviewState.allCases
    return hosts.flatMap { host in
      host.homeTree.compactMap { node in state(node).map { OverviewRow(node: node, state: $0) } }
    }
    .sorted { a, b in
      let (x, y) = (order.firstIndex(of: a.state) ?? 0, order.firstIndex(of: b.state) ?? 0)
      return x != y ? x < y : a.updatedAt > b.updatedAt
    }
  }

  static func key(_ rows: [OverviewRow]) -> String {
    rows.map { "\($0.id)/\($0.updatedAt)/\($0.host.state.isConnected)" }.joined(separator: ",")
  }
}

/// Cached session outputs & task views read on demand for Inbox task cards and last agent messages.
@Observable
final class OverviewReads {
  private var outputs: [String: (updatedAt: Double, value: SessionOutputs)] = [:]
  let views = TaskViews()

  func outputs(hostId: String, sessionId: String) -> SessionOutputs? {
    outputs["\(hostId)/\(sessionId)"]?.value
  }

  func reply(hostId: String, sessionId: String) -> String? {
    let raw = outputs["\(hostId)/\(sessionId)"]?.value.reply?.trimmingCharacters(in: .whitespacesAndNewlines)
    return raw?.isEmpty == false ? raw : nil
  }

  func refresh(hosts: [HostModel], rows: [OverviewRow]) async {
    await views.refresh(rows.map(\.node).filter(\.isTask))
    let targets: [(key: String, client: HostClient, sessionId: String, updatedAt: Double)] = rows.compactMap { row in
      guard let summary = row.node.session, row.host.state.isConnected else { return nil }
      let key = "\(row.host.id)/\(summary.id)"
      guard outputs[key]?.updatedAt != summary.updatedAt else { return nil }
      return (key, row.host.client, summary.id, summary.updatedAt)
    }
    guard !targets.isEmpty else { return }
    var fetched: [String: (updatedAt: Double, value: SessionOutputs)] = [:]
    await withTaskGroup(of: (String, Double, SessionOutputs)?.self) { group in
      for target in targets {
        group.addTask {
          guard let read = try? await target.client.sessionOutputs(target.sessionId) else { return nil }
          return (target.key, target.updatedAt, read)
        }
      }
      for await result in group {
        if let (key, updatedAt, read) = result { fetched[key] = (updatedAt, read) }
      }
    }
    guard !fetched.isEmpty else { return }
    var next = outputs
    for (key, entry) in fetched { next[key] = entry }
    if next.count > 200 {
      let kept = Set(rows.compactMap { row in row.node.session.map { "\(row.host.id)/\($0.id)" } })
      next = next.filter { kept.contains($0.key) }
    }
    outputs = next
  }

  /// Ensures one specific session's outputs are loaded when opening its Inbox reading detail page.
  func loadSessionOutputs(host: HostModel, sessionId: String, updatedAt: Double) async {
    guard host.state.isConnected else { return }
    let key = "\(host.id)/\(sessionId)"
    if outputs[key]?.updatedAt == updatedAt { return }
    guard let read = try? await host.client.sessionOutputs(sessionId) else { return }
    outputs[key] = (updatedAt, read)
  }

  /// Ensures one specific task's full view is loaded when opening its Inbox reading detail page.
  func loadTaskView(host: HostModel, taskId: String) async {
    guard host.state.isConnected else { return }
    if let task = host.tasks[taskId] {
      let node = HomeNode(host: host, kind: .task(task), children: [], subagents: [])
      await views.refresh([node])
    }
  }
}

/// One live item shown in the Inbox **Running now** sheet (`Needs you` first, then `Running`).
struct RunningNowItem: Identifiable {
  enum Destination {
    case task(TaskSummary)
    case session(SessionSummary, bot: NeedBot?)
    case botRequest(homeHostId: String, targetHostId: String, botId: String, sessionId: String?)
    case routineRun(RoutineRunRef, routineId: String)
  }

  let id: String
  let host: HostModel
  let botHost: HostModel?
  let group: InboxOrdering.RunningNowGroup
  let title: String
  let subtitleSubject: String
  let agentId: String?
  let bot: BotView?
  let botFallbackName: String?
  let ringStates: [StepState]
  let stepProgressText: String?
  let updatedAt: Double
  let destination: Destination

  /// Projects active Bot dispatches, workflow tasks, active top-level/waiting sessions, and running
  /// routine runs across all hosts, ordered `Needs you`, `Running`, then `Paused`.
  @MainActor
  static func items(in app: AppModel) -> [RunningNowItem] {
    var out: [RunningNowItem] = []
    var seenSessions: Set<RunningNowSessionKey> = []
    var cachedSnapshots: [BotHomeHostSnapshot]?
    func snapshots() -> [BotHomeHostSnapshot] {
      if let cachedSnapshots { return cachedSnapshots }
      let built = app.botHomeHostSnapshots()
      cachedSnapshots = built
      return built
    }

    // A pending escalation belongs to the Bot chat. Reserve its work session before
    // any computer can contribute an older running dispatch for the same target.
    for host in app.hosts {
      for request in host.botRequests where request.isAwaitingApproval {
        if let key = OverviewRunningNowLogic.botDispatchSessionKey(request: request, homeHostId: host.id) {
          seenSessions.insert(key)
        }
      }
    }

    // 1. Active Bot dispatches (running / received, unarchived; queued excluded) deduplicated by
    // (targetHostId ?? homeHostId, sessionId) so the dispatched work session is not counted twice.
    for homeHost in app.hosts {
      for req in homeHost.botRequests {
        let targetHostId = OverviewRunningNowLogic.botDispatchTargetHostId(request: req, homeHostId: homeHost.id)
        let targetHost = app.host(targetHostId)
        let sessionKey = OverviewRunningNowLogic.botDispatchSessionKey(request: req, homeHostId: homeHost.id)
        // An escalation is answered in the Bot chat. Do not pick its work session
        // up again as an unclaimed, Bot-handled permission.
        if req.isAwaitingApproval, let sessionKey {
          seenSessions.insert(sessionKey)
          continue
        }
        let targetSummary = sessionKey.flatMap { targetHost?.summary($0.sessionId) }
        guard let group = OverviewRunningNowLogic.botDispatchGroup(request: req, targetSession: targetSummary) else {
          continue
        }
        if let sessionKey {
          guard seenSessions.insert(sessionKey).inserted else { continue }
        }
        let pairedHome = homeHost.isPairedBotHomeHost ? homeHost : nil
        let bot = pairedHome?.bot(req.botId)
        let displayHost = targetHost ?? homeHost
        let title = req.title.isEmpty ? (bot?.name ?? String(localized: "Bot")) : req.title
        let subject =
          if !req.projectName.isEmpty {
            req.projectName
          } else if !req.projectPath.isEmpty {
            displayHost.projectName(req.projectPath)
          } else {
            bot?.name ?? String(localized: "Bot")
          }
        let waiting = group == .needsYou
        let (ring, stepText): ([StepState], String?) =
          targetSummary.map { Self.sessionProgress(summary: $0, waiting: waiting) }
          ?? ([waiting ? .needsYou : .running], nil)
        out.append(
          RunningNowItem(
            id: "botreq:\(homeHost.id)/\(req.id)",
            host: displayHost,
            botHost: pairedHome,
            group: group,
            title: title,
            subtitleSubject: subject,
            agentId: req.agentId,
            bot: bot,
            botFallbackName: bot?.name,
            ringStates: ring,
            stepProgressText: group == .running ? stepText : nil,
            updatedAt: req.updatedAt,
            destination: .botRequest(
              homeHostId: homeHost.id,
              targetHostId: targetHostId,
              botId: req.botId,
              sessionId: req.sessionId
            )
          )
        )
      }
    }

    for host in app.hosts {
      // 2. Active workflow tasks & top-level sessions from Home's tree.
      for node in host.homeTree {
        switch node.kind {
        case .task(let task):
          guard let group = OverviewRunningNowLogic.taskGroup(task: task, nodeNeedsYou: node.needsYou) else {
            continue
          }
          for step in task.steps {
            if let sid = step.sessionId, !sid.isEmpty {
              seenSessions.insert(RunningNowSessionKey(hostId: host.id, sessionId: sid))
            }
          }
          let stepStates = task.steps.map(\.state)
          let activeAgent =
            task.steps.first { $0.state == .needsYou || $0.state == .error }?.agentId
            ?? task.steps.first { $0.state == .running }?.agentId
            ?? task.steps.compactMap(\.agentId).first
          let fallbackRing: StepState =
            switch group {
            case .needsYou: .needsYou
            case .running: .running
            case .paused: .error
            }
          let stepText: String? = {
            guard !task.steps.isEmpty else { return nil }
            let current = task.at ?? min(task.steps.count, task.steps.count { $0.state == .done } + 1)
            return "\(current)/\(task.steps.count)"
          }()
          out.append(
            RunningNowItem(
              id: "task:\(host.id)/\(task.id)",
              host: host,
              botHost: nil,
              group: group,
              title: task.title,
              subtitleSubject: host.projectName(task.projectPath),
              agentId: activeAgent,
              bot: nil,
              botFallbackName: nil,
              ringStates: stepStates.isEmpty ? [fallbackRing] : stepStates,
              stepProgressText: group == .running ? stepText : nil,
              updatedAt: task.updatedAt,
              destination: .task(task)
            )
          )

        case .session(let summary):
          guard
            let group = OverviewRunningNowLogic.sessionGroup(
              summary, nodeNeedsYou: node.needsYou, nodeRunning: OverviewRunningNowLogic.nodeWorks(node.core)
            )
          else { continue }
          let ref = RunningNowSessionKey(hostId: host.id, sessionId: summary.id)
          guard seenSessions.insert(ref).inserted else { continue }
          let waiting = group == .needsYou
          let botInfo = Self.resolveBot(for: summary, on: host, in: app, snapshotsProvider: snapshots)
          let (ring, stepText) = Self.sessionProgress(summary: summary, waiting: waiting)
          let subject =
            botInfo?.name
            ?? (summary.scratch ? String(localized: "No project") : host.projectName(summary.projectPath))
          out.append(
            RunningNowItem(
              id: "session:\(host.id)/\(summary.id)",
              host: host,
              botHost: botInfo.flatMap { app.pairedBotHomeHost($0.ref.hostId) },
              group: group,
              title: summary.shownTitle,
              subtitleSubject: subject,
              agentId: summary.agentId,
              bot: botInfo?.bot,
              botFallbackName: botInfo?.name,
              ringStates: ring,
              stepProgressText: group == .running ? stepText : nil,
              updatedAt: summary.updatedAt,
              destination: .session(summary, bot: botInfo)
            )
          )
        }
      }

      // 3. Waiting or running Bot sessions not in Home's project tree (botMain and unclaimed botWork).
      for summary in host.summaries.values {
        guard summary.archivedAt == nil, summary.origin == .botMain || summary.origin == .botWork else { continue }
        guard let group = OverviewRunningNowLogic.sessionGroup(summary) else { continue }
        let ref = RunningNowSessionKey(hostId: host.id, sessionId: summary.id)
        guard seenSessions.insert(ref).inserted else { continue }
        let botInfo = Self.resolveBot(for: summary, on: host, in: app, snapshotsProvider: snapshots)
        if summary.origin == .botMain, let bot = botInfo?.bot, bot.chat(forSessionId: summary.id)?.archived == true {
          continue
        }
        let waiting = group == .needsYou
        let (ring, stepText) = Self.sessionProgress(summary: summary, waiting: waiting)
        out.append(
          RunningNowItem(
            id: "bot:\(host.id)/\(summary.id)",
            host: host,
            botHost: botInfo.flatMap { app.pairedBotHomeHost($0.ref.hostId) },
            group: group,
            title: summary.shownTitle,
            subtitleSubject: botInfo?.name ?? String(localized: "Bot"),
            agentId: summary.agentId,
            bot: botInfo?.bot,
            botFallbackName: botInfo?.name,
            ringStates: ring,
            stepProgressText: group == .running ? stepText : nil,
            updatedAt: summary.updatedAt,
            destination: .session(summary, bot: botInfo)
          )
        )
      }

      // 4. Running or waiting routine runs whose session isn't already represented.
      for routine in app.requests.routines.lists[host.id]?.routines ?? [] {
        guard let run = routine.activeRun, run.status == .starting || run.status == .running else { continue }
        if let sid = run.sessionId, !sid.isEmpty,
          !seenSessions.insert(RunningNowSessionKey(hostId: host.id, sessionId: sid)).inserted
        {
          continue
        }
        let session = run.sessionId.flatMap { host.summary($0) }
        let waiting = session.map(OverviewRunningNowLogic.sessionWaits) == true
        if !waiting, let session, session.work.isBackground, !OverviewRunningNowLogic.sessionWorks(session) { continue }
        let group: InboxOrdering.RunningNowGroup = waiting ? .needsYou : .running
        let subject = routine.projectPath.map { host.projectName($0) } ?? String(localized: "Routine")
        let runRef = RoutineRunRef(host: host, routine: routine, run: run, sessionId: run.sessionId ?? "")
        out.append(
          RunningNowItem(
            id: "routine:\(host.id)/\(routine.id)/\(run.id)",
            host: host,
            botHost: nil,
            group: group,
            title: routine.name.isEmpty ? String(localized: "Routine") : routine.name,
            subtitleSubject: subject,
            agentId: routine.agentId,
            bot: nil,
            botFallbackName: nil,
            ringStates: [waiting ? .needsYou : .running],
            stepProgressText: nil,
            updatedAt: max(run.startedAt ?? 0, routine.updatedAt),
            destination: .routineRun(runRef, routineId: routine.id)
          )
        )
      }
    }

    return InboxOrdering.sortRunningNow(out, group: \.group, updatedAt: \.updatedAt, id: \.id)
  }

  @MainActor
  private static func resolveBot(
    for summary: SessionSummary,
    on host: HostModel,
    in app: AppModel,
    snapshotsProvider: () -> [BotHomeHostSnapshot]
  ) -> NeedBot? {
    guard summary.origin == .botMain || summary.origin == .botWork, let ref = summary.bot else { return nil }
    let homeId = app.resolveBotHomeHost(for: ref, on: host.id, snapshotsProvider: snapshotsProvider)
    let bot = app.pairedBotHomeHost(homeId)?.bot(ref.botId)
    let name = bot?.name ?? ref.botName ?? String(localized: "Bot")
    let chatId = summary.origin == .botMain ? bot?.chat(forSessionId: summary.id)?.id : nil
    return NeedBot(ref: BotRef(hostId: homeId, botId: ref.botId), bot: bot, name: name, chatId: chatId)
  }

  private static func sessionProgress(summary: SessionSummary, waiting: Bool) -> ([StepState], String?) {
    if let plan = summary.plan, plan.total > 0 {
      let currentIdx = plan.current?.index ?? min(plan.done, plan.total - 1)
      let states: [StepState] = (0..<plan.total).map { idx in
        if idx < plan.done { return .done }
        if idx == currentIdx { return waiting ? .needsYou : .running }
        return .notReached
      }
      let stepNum = min(plan.total, max(plan.done + (plan.done < plan.total ? 1 : 0), currentIdx + 1))
      return (states, "\(stepNum)/\(plan.total)")
    }
    return ([waiting ? .needsYou : .running], nil)
  }

  @MainActor
  func open(in app: AppModel, regular: Bool) {
    switch destination {
    case .task(let task):
      app.open(TaskRef(hostId: host.id, taskId: task.id))
    case .session(let summary, let bot):
      if summary.origin == .botMain, let bot, app.pairedBotHomeHost(bot.ref.hostId) != nil {
        if let chatId = bot.chatId {
          app.open(.botChat(BotChatRoute(hostId: bot.ref.hostId, botId: bot.ref.botId, chatId: chatId)))
        } else {
          app.open(bot.ref)
        }
      } else {
        app.open(SessionRef(hostId: host.id, sessionId: summary.id), regular: regular)
      }
    case .botRequest(let homeHostId, let targetHostId, let botId, let sessionId):
      if let sessionId, !sessionId.isEmpty, app.host(targetHostId) != nil {
        app.open(SessionRef(hostId: targetHostId, sessionId: sessionId), regular: regular)
      } else if app.pairedBotHomeHost(homeHostId) != nil {
        app.open(BotRef(hostId: homeHostId, botId: botId))
      }
    case .routineRun(let ref, let routineId):
      if !ref.sessionId.isEmpty {
        app.open(.routineRun(ref))
      } else {
        app.open(.routine(hostId: ref.hostId, routineId: routineId))
      }
    }
  }
}
