/// Board rows derived from one host and its current thread. The parent's turn can finish first.
public struct SessionBoardWork {
  public let runningAgents: [SessionSummary]
  public let waitingAgents: [SessionSummary]
  public let endedAgents: [SessionSummary]
  public let runningTasks: [BackgroundTask]
  public let finishedTasks: [BackgroundTask]
  public let live: Bool
  public var lastCount: Int { runningAgents.count + runningTasks.count }
  public var runningCount: Int { live ? lastCount : 0 }

  public init(
    id: String, summaries: [String: SessionSummary], index: HomeTreeIndex,
    tasks: [BackgroundTask], live: Bool, hasSwarm: Bool = false
  ) {
    self.live = live
    var seen: Set<String> = [id]
    var parents = [id]
    var active: [SessionSummary] = []
    var waiting: [SessionSummary] = []
    var ended: [SessionSummary] = []
    while let parent = parents.popLast() {
      for childId in index.agents[parent] ?? [] {
        guard seen.insert(childId).inserted, let child = summaries[childId], child.prepared == nil else { continue }
        parents.append(child.id)
        // Keep approvals and history on their own parent's board.
        if child.status == .awaitingPermission || child.attention == .permission || child.permissionCount > 0 {
          if parent == id { waiting.append(child) }
        } else if child.status == .running || child.status == .starting {
          active.append(child)
        } else if parent == id {
          ended.append(child)
        }
      }
    }
    runningAgents = active
    waitingAgents = waiting
    endedAgents = ended.sorted { $0.updatedAt > $1.updatedAt }
    let latest = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, next in next }).values
    runningTasks = latest.filter { task in
      guard task.status == .running else { return false }
      if task.schedule != nil { return true }
      if task.daemon == true && task.kind != "monitor" { return false }
      return !(hasSwarm && active.isEmpty && task.kind == "shell")
    }.sorted { $0.startedAt > $1.startedAt }
    finishedTasks = latest.filter { $0.status != .running }.sorted { ($0.endedAt ?? 0) > ($1.endedAt ?? 0) }
  }
}
