/// Board rows derived from one host and its current thread. The parent's turn can finish first.
public struct SessionBoardWork {
  public let runningAgents: [SessionSummary]
  public let waitingAgents: [SessionSummary]
  public let endedAgents: [SessionSummary]
  /// Every open task, including passive services that can still be inspected and stopped.
  public let boardTasks: [BackgroundTask]
  public let runningTasks: [BackgroundTask]
  public let finishedTasks: [BackgroundTask]
  public enum Status: Sendable { case live, updating, connecting, lost }
  public let status: Status
  public var live: Bool { status == .live }
  public let taskCount: Int
  public let agentCount: Int
  public let unnamed: Bool
  public var hasWork: Bool { lastCount > 0 || unnamed }
  public var hasHiddenRows: Bool { !live && (hasWork || !waitingAgents.isEmpty || !boardTasks.isEmpty) }
  public var lastCount: Int { agentCount + taskCount }
  public var runningCount: Int { live ? lastCount : 0 }

  /// A detail page can read output or offer actions only from the current snapshot.
  public func liveTask(_ id: String) -> BackgroundTask? {
    guard live else { return nil }
    return boardTasks.first { $0.id == id } ?? finishedTasks.first { $0.id == id }
  }

  public init(
    id: String, summaries: [String: SessionSummary], index: HomeTreeIndex,
    tasks: [BackgroundTask], connected: Bool, connecting: Bool = false,
    loaded: Bool = true, listCached: Bool = false, listGap: Bool = false, sessionCached: Bool = false,
    retryingSnapshot: Bool = false, sessionMatches: Bool = true,
    hasSwarm: Bool = false, swarmMembers: [SwarmMember] = [],
    watched: Bool = true, needsRead: Bool = false, awaitingSnapshot: Bool = false
  ) {
    self.init(
      id: id, summary: { summaries[$0] }, index: index, tasks: tasks,
      connected: connected, connecting: connecting, loaded: loaded, listCached: listCached,
      listGap: listGap, sessionCached: sessionCached, retryingSnapshot: retryingSnapshot,
      sessionMatches: sessionMatches, hasSwarm: hasSwarm, swarmMembers: swarmMembers,
      watched: watched, needsRead: needsRead, awaitingSnapshot: awaitingSnapshot)
  }

  public init(
    id: String, summary: (String) -> SessionSummary?, index: HomeTreeIndex,
    tasks: [BackgroundTask], connected: Bool, connecting: Bool = false,
    loaded: Bool = true, listCached: Bool = false, listGap: Bool = false, sessionCached: Bool = false,
    retryingSnapshot: Bool = false, sessionMatches: Bool = true,
    hasSwarm: Bool = false, swarmMembers: [SwarmMember] = [],
    watched: Bool = true, needsRead: Bool = false, awaitingSnapshot: Bool = false
  ) {
    if !connected {
      status = connecting ? .connecting : .lost
    } else if !loaded || listCached || listGap || sessionCached || retryingSnapshot || !sessionMatches
      || !watched || needsRead || awaitingSnapshot
    {
      status = .updating
    } else {
      status = .live
    }
    var seen: Set<String> = [id]
    var parents = [id]
    var active: [SessionSummary] = []
    var waiting: [SessionSummary] = []
    var ended: [SessionSummary] = []
    var approvals: Set<String> = []
    while let parent = parents.popLast() {
      for childId in index.agents[parent] ?? [] {
        guard seen.insert(childId).inserted, let child = summary(childId), child.prepared == nil else { continue }
        parents.append(child.id)
        // Keep approvals and history on their own parent's board.
        if child.status == .awaitingPermission || child.attention == .permission || child.permissionCount > 0 {
          approvals.insert(child.id)
          if parent == id { waiting.append(child) }
        } else if child.status == .running || child.status == .starting {
          active.append(child)
        } else if parent == id {
          ended.append(child)
        }
      }
    }
    waitingAgents = waiting
    endedAgents = ended.sorted { $0.updatedAt > $1.updatedAt }
    let latest = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, next in next }).values
    let own = summary(id)
    let still = own?.stillRunning
    // The host reports the larger of two counts. Only the tree includes waiting agents.
    let workers = swarmMembers.count { member in
      member.role != .coordinator && member.state == .working && !approvals.contains(member.sessionId ?? "")
    }
    func count(_ value: Int?) -> Int { min(1_000_000, max(0, value ?? 0)) }
    let reported = count(still?.subagents)
    // Older hosts omit the field. Sub-agent roots never report their own totals.
    let agents =
      still == nil || own?.origin == .subagent
      ? active.count : max(reported - approvals.count, min(reported, workers))
    // If the host counts fewer workers, the flags cannot tell which rows are stale.
    runningAgents = active.count <= agents ? active : []
    agentCount = agents
    boardTasks = latest.filter { $0.status == .running }.sorted { $0.startedAt > $1.startedAt }
    var scheduled = 0
    var monitors = 0
    runningTasks = boardTasks.filter { task in
      let mode = task.schedule?["mode"]?.stringValue
      if mode == "timer" || mode == "cron" {
        scheduled += 1
      } else if task.kind == "monitor" {
        monitors += 1
      } else if task.schedule == nil && (task.daemon == true || (hasSwarm && agents == 0 && task.kind == "shell")) {
        return false
      }
      return true
    }
    // Older hosts count workflows as commands. Never make up rows or actions for summary-only work.
    let commands = runningTasks.count - scheduled - monitors
    taskCount =
      max(commands, count(still?.commands) + count(still?.workflows))
      + max(monitors, count(still?.monitors)) + max(scheduled, count(still?.scheduled))
    unnamed = taskCount == 0 && agents == 0 && still?.unnamed == true
    finishedTasks = latest.filter { $0.status != .running }.sorted { ($0.endedAt ?? 0) > ($1.endedAt ?? 0) }
  }
}
