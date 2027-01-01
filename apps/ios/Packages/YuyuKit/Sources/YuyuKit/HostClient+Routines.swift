import Foundation

extension HostClient {
  public func routines() async throws -> RoutineList { try await call("routines.list") }

  public func createRoutine(_ draft: RoutineDraft, requestId: String? = nil) async throws -> Routine {
    var params = try draft.json
    if let requestId, !requestId.isEmpty, case .object(var object) = params {
      object["requestId"] = .string(requestId)
      params = .object(object)
    }
    return try await call("routines.create", params)
  }

  public enum RoutineCopyStatus: Sendable {
    case disabled
    case mayBeEnabled
  }

  /// Older hosts ignore the initial switch. Keep their receipt visible even if the second write fails.
  public func duplicateRoutine(
    _ source: Routine, name: String, isolation: isolated (any Actor)? = #isolation,
    create: ((RoutineDraft) async throws -> Routine)? = nil,
    isCurrent: () -> Bool, apply: (Routine) -> Void
  ) async throws -> RoutineCopyStatus {
    let draft = source.duplicateDraft(name: name)
    let copy = if let create { try await create(draft) } else { try await createRoutine(draft) }
    guard !copy.id.isEmpty, copy.id != source.id else { return .mayBeEnabled }
    guard isCurrent() else { return copy.enabled ? .mayBeEnabled : .disabled }
    apply(copy)
    guard copy.enabled else { return .disabled }
    guard let updated = try? await updateRoutine(copy.id, [.enabled(false)]),
      updated.id == copy.id, isCurrent()
    else { return .mayBeEnabled }
    apply(updated)
    return updated.enabled ? .mayBeEnabled : .disabled
  }

  /// Changes are merged into one update, as the host applies them together.
  public func updateRoutine(_ routineId: String, _ changes: [RoutineChange]) async throws -> Routine {
    var merged: JSONObject = [:]
    for change in changes { merged.merge(try change.json) { _, new in new } }
    return try await call("routines.update", ["routineId": .string(routineId), "changes": .object(merged)])
  }

  public func deleteRoutine(_ routineId: String) async throws {
    try await send("routines.delete", ["routineId": .string(routineId)])
  }

  /// Fails with `busy` while the routine already has an active run.
  public func runNow(_ routineId: String) async throws -> RoutineRun {
    try await call("routines.runNow", ["routineId": .string(routineId)])
  }

  public func runs(_ routineId: String, before: Double? = nil) async throws -> RunPage {
    var params: JSONObject = ["routineId": .string(routineId)]
    if let before {
      if before.isFinite, before.rounded(.towardZero) == before,
        before >= Double(Int.min), before <= Double(Int.max)
      {
        params["before"] = .int(Int(before))
      } else {
        params["before"] = .double(before)
      }
    }
    return try await call("routines.runs", .object(params))
  }

  /// The routine's page is shown: its ended runs count as seen.
  public func markSeen(_ routineId: String) async throws {
    try await send("routines.markSeen", ["routineId": .string(routineId)])
  }

  /// Drops a queued run, or stops a working one as Stop does.
  public func cancelRun(_ runId: String) async throws {
    try await send("routines.cancelRun", ["runId": .string(runId)])
  }

  /// Confirms or declines a routine creation, update, deletion, or run confirmation card.
  public func answerRoutineChange(
    _ sessionId: String, entryId: String, decision: RoutineChangeEntry.Decision
  ) async throws {
    try await send(
      "routines.answerChange",
      ["sessionId": .string(sessionId), "entryId": .string(entryId), "decision": .string(decision.rawValue)])
  }
}
