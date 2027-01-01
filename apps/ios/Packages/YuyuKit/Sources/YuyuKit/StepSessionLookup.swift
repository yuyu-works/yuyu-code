import Observation

public struct StepSessionLookup {
  private var connection: Int?
  // A task checked only by project gets one more read when it names this session.
  private var checked: [String: Bool] = [:]

  mutating func candidates(
    _ tasks: [String: TaskSummary], session: String, project: String?, generation: Int?
  ) -> [String] {
    if connection != generation {
      connection = generation
      checked.removeAll()
    }
    guard generation != nil else { return [] }
    var matches: [TaskSummary] = []
    var others: [TaskSummary] = []
    for task in tasks.values where checked[task.id] != true {
      if task.steps.contains(where: { $0.sessionIds.contains(session) }) {
        matches.append(task)
        checked[task.id] = true
      } else if checked[task.id] == nil && (project == nil || task.projectPath == project) {
        others.append(task)
        checked[task.id] = false
      }
    }
    func newest(_ a: TaskSummary, _ b: TaskSummary) -> Bool { a.updatedAt > b.updatedAt }
    return (matches.sorted(by: newest) + others.sorted(by: newest)).map(\.id)
  }

  @MainActor
  public static func find(
    session: String, project: String?, tasks: () -> [String: TaskSummary], generation: () -> Int?,
    reference: () -> SessionTaskRef?, load: @MainActor (String) async -> Void
  ) async -> SessionTaskRef? {
    var lookup = StepSessionLookup()
    let (changes, wake) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    defer { wake.finish() }
    wake.yield(())
    for await _ in changes {
      guard !Task.isCancelled else { break }
      // Subscribe before the first suspension so a list arriving during a read is not missed.
      let (ref, connection, list) = withObservationTracking {
        (reference(), generation(), tasks())
      } onChange: { wake.yield(()) }
      if let ref { return ref }
      for id in lookup.candidates(list, session: session, project: project, generation: connection) {
        guard !Task.isCancelled, generation() == connection else { break }
        await load(id)
        guard !Task.isCancelled else { return nil }
        if let ref = reference() { return ref }
      }
    }
    return nil
  }
}
