public extension TaskSummary {
  func inWorkflowHistory(_ sessions: [String: SessionSummary]) -> Bool {
    if status == .cancelled || status == .dropped { return true }
    guard status == .done, endedAt != nil, let id = from?.sessionId, sessions[id] != nil else { return false }
    return !HomeTreeBuilder.isArchived(id, summaries: sessions)
  }

  var currentWorkflowStep: TaskStepSummary? {
    steps.first { [.running, .needsYou, .error].contains($0.state) } ?? steps.dropFirst(max(0, (at ?? 1) - 1)).first
  }

  func canStopImmediately(outputs: [TaskDeliveryEntry.Deliverable]?) -> Bool {
    status == .running && (at ?? 1) == 1 && outputs?.isEmpty == true
      && !steps.contains { $0.state == .done || $0.rounds > 1 }
  }
}

public enum WorkflowPlacement {
  public static func latest(_ tasks: [String: TaskSummary], source: String) -> TaskSummary? {
    tasks.values.filter { $0.from?.sessionId == source && $0.status == .running && $0.archivedAt == nil }
      .max { $0.createdAt < $1.createdAt }
  }

  static func paired<Row>(_ rows: [Row], id: (Row) -> String, task: (Row) -> TaskSummary?) -> [Row] {
    let ids = Set(rows.map(id))
    var after: [String: [Row]] = [:]
    var moved = Set<String>()
    for row in rows {
      guard let run = task(row), run.status == .running, let source = run.from?.sessionId, source != id(row),
        ids.contains(source)
      else { continue }
      after[source, default: []].append(row)
      moved.insert(id(row))
    }
    return rows.flatMap { row in moved.contains(id(row)) ? [] : [row] + (after[id(row)] ?? []) }
  }
}
