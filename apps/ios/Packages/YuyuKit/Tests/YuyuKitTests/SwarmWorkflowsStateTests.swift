import Testing

@testable import YuyuKit

@Suite struct SwarmApprovalOpenResolutionTests {
  private func waitingTask(member: String, sessionId: String, entryId: String) -> SwarmLaneTask {
    SwarmLaneTask(
      id: "ask-\(sessionId)-\(entryId)",
      agentId: member,
      title: "Approval for \(member)",
      status: .waiting,
      start: 1000,
      end: nil,
      approval: SwarmPendingApproval(
        memberName: member,
        sessionId: sessionId,
        entryId: entryId,
        requestId: entryId == "pending" ? nil : "req-\(entryId)",
        title: "Approval for \(member)",
        requestedAt: 1000))
  }

  @Test func neverFallsBackToAnotherMembersWaitingApproval() {
    let workerATask = waitingTask(member: "worker-a", sessionId: "sess-a", entryId: "perm-a")

    // Worker B's approval is not loaded yet while Worker A is waiting: must wait, never open Worker A.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b",
        loaded: false
      ) == .wait)

    // Snapshot loaded and Worker B is no longer waiting: must clear, never open Worker A.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b",
        loaded: true
      ) == .clear)
  }

  @Test func matchesExactEntryAndWaitsOnPlaceholderForSpecificEntryId() {
    let workerATask = waitingTask(member: "worker-a", sessionId: "sess-a", entryId: "perm-a")
    let workerBPending = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "pending")
    let workerBExact = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "perm-b1")
    let workerBDifferent = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "perm-b2")

    // Only placeholder loaded so far for Worker B while requesting specific perm-b1: wait for details.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBPending],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b1",
        loaded: true
      ) == .wait)

    // Exact match opens Worker B's task.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBExact],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b1",
        loaded: true
      ) == .open(taskId: workerBExact.id))

    // Worker B's perm-b1 was answered and replaced by a different approval perm-b2: do not open wrong request.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBDifferent],
        requestedSessionId: "sess-b",
        requestedEntryId: "perm-b1",
        loaded: true
      ) == .clear)
  }

  @Test func pendingOrNilRequestedEntryOpensOnlyThatMembersTask() {
    let workerATask = waitingTask(member: "worker-a", sessionId: "sess-a", entryId: "perm-a")
    let workerBPending = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "pending")
    let workerBReal = waitingTask(member: "worker-b", sessionId: "sess-b", entryId: "perm-b1")

    // Tapping Worker B's placeholder opens Worker B's real task once loaded.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBReal],
        requestedSessionId: "sess-b",
        requestedEntryId: "pending",
        loaded: true
      ) == .open(taskId: workerBReal.id))

    // If only Worker B's placeholder exists, opens Worker B's placeholder.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBPending],
        requestedSessionId: "sess-b",
        requestedEntryId: "pending",
        loaded: true
      ) == .open(taskId: workerBPending.id))

    // If Worker B has no waiting task, tapping Worker B's placeholder still never opens Worker A.
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: "pending",
        loaded: true
      ) == .clear)

    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask, workerBReal],
        requestedSessionId: "sess-b",
        requestedEntryId: nil,
        loaded: true
      ) == .open(taskId: workerBReal.id))
    #expect(
      resolveSwarmApprovalOpenTarget(
        tasks: [workerATask],
        requestedSessionId: "sess-b",
        requestedEntryId: nil,
        loaded: true
      ) == .clear)
  }
}
