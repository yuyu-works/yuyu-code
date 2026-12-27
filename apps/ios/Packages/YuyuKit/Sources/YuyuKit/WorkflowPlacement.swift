/// Where a workflow goes in Home. It belongs to the conversation its record names, never to one
/// with the same title, and it is worked out again from what the host says each time.
extension TaskSummary {
  /// It ended while the conversation it came from was in the archive, out of its reach.
  fileprivate func waitsToReturn(archivedAt: Double?) -> Bool {
    guard status == .done, let archivedAt else { return false }
    return (endedAt ?? 0) > archivedAt
  }

  /// Whether its row has moved into the project's record: it was stopped, or its result went back.
  public func inWorkflowHistory(_ sessions: [String: SessionSummary]) -> Bool {
    if status == .cancelled || status == .dropped { return true }
    guard status == .done, endedAt != nil, let id = from?.sessionId, sessions[id] != nil else { return false }
    return !waitsToReturn(archivedAt: HomeTreeBuilder.archivedAt(id, summaries: sessions))
  }

  /// Whether its end is still the last thing that happened in the conversation it came from, whose
  /// own time the host moves on a moment later.
  func endedLast(in source: SessionSummary) -> Bool {
    status != .running && source.updatedAt <= (endedAt ?? updatedAt) + 5_000
  }

  /// The step at work, or the one it stopped at.
  public var currentWorkflowStep: TaskStepSummary? {
    steps.first { [.running, .needsYou, .error].contains($0.state) } ?? steps.dropFirst(max(0, (at ?? 1) - 1)).first
  }
}

extension TaskView {
  /// Nothing was made yet, so a tap by mistake stops without a question. Unknown outputs ask.
  public var canStopImmediately: Bool {
    guard summary.status == .running, (summary.at ?? 1) == 1, deliverables?.isEmpty == true else { return false }
    if summary.steps.contains(where: { $0.state == .done || $0.rounds > 1 }) { return false }
    return !needs.contains { if case .review = $0 { true } else { false } }
  }
}

public enum WorkflowPlacement {
  /// The latest workflow that goes with a conversation: one at work, or, with the conversation
  /// archived, one whose result waits until it is taken out.
  public static func latest(_ tasks: [String: TaskSummary], source: String, archivedAt: Double? = nil) -> TaskSummary? {
    tasks.values
      .filter {
        $0.from?.sessionId == source && $0.archivedAt == nil
          && ($0.status == .running || $0.waitsToReturn(archivedAt: archivedAt))
      }
      .max { ($0.status == .running ? 1 : 0, $0.createdAt) < ($1.status == .running ? 1 : 0, $1.createdAt) }
  }

  /// Each row with the running workflows started from it right below, as one block that is placed,
  /// shown and put away together. A workflow whose conversation is not among the rows stands alone.
  public static func blocks<Row>(_ rows: [Row], id: (Row) -> String, task: (Row) -> TaskSummary?) -> [[Row]] {
    let ids = Set(rows.map(id))
    var below: [String: [Row]] = [:]
    var moved = Set<String>()
    for row in rows {
      guard let run = task(row), run.status == .running, let source = run.from?.sessionId, source != id(row),
        ids.contains(source)
      else { continue }
      below[source, default: []].append(row)
      moved.insert(id(row))
    }
    return rows.compactMap { row in moved.contains(id(row)) ? nil : [row] + (below[id(row)] ?? []) }
  }
}
