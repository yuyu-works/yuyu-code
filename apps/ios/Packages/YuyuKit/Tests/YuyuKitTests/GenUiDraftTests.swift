import Foundation
import Testing

@testable import YuyuKit

@MainActor private final class FakeDraftScheduler: GenUiDraftScheduler {
  @MainActor private final class Entry: GenUiDraftTimer {
    let id: Int
    let fireAtMs: Int64
    let action: @MainActor @Sendable () -> Void
    var cancelled = false

    init(id: Int, fireAtMs: Int64, action: @escaping @MainActor @Sendable () -> Void) {
      self.id = id
      self.fireAtMs = fireAtMs
      self.action = action
    }

    func cancel() {
      cancelled = true
    }
  }

  private var nowMs: Int64 = 0
  private var nextId = 0
  private var entries: [Entry] = []

  func schedule(
    after delay: Duration, action: @escaping @MainActor @Sendable () -> Void
  ) -> any GenUiDraftTimer {
    nextId += 1
    let (seconds, attoseconds) = delay.components
    let delayMs = seconds * 1_000 + attoseconds / 1_000_000_000_000_000
    let entry = Entry(id: nextId, fireAtMs: nowMs + max(0, delayMs), action: action)
    entries.append(entry)
    return entry
  }

  func advance(by ms: Int64) {
    let target = nowMs + ms
    while true {
      entries.removeAll { $0.cancelled }
      guard
        let next = entries.filter({ $0.fireAtMs <= target }).min(by: {
          $0.fireAtMs == $1.fireAtMs ? $0.id < $1.id : $0.fireAtMs < $1.fireAtMs
        })
      else {
        break
      }
      entries.removeAll { $0.id == next.id }
      nowMs = next.fireAtMs
      next.action()
    }
    nowMs = target
  }
}

@MainActor private final class AsyncGate {
  private var continuation: CheckedContinuation<Void, Never>?
  private var opened = false

  func wait() async {
    if opened { return }
    await withCheckedContinuation { continuation in
      self.continuation = continuation
    }
  }

  func open() {
    opened = true
    let cont = continuation
    continuation = nil
    cont?.resume()
  }
}

@MainActor private final class SaveRecorder {
  var saved: [GenUiState] = []
  var nextError: (any Error)?
  var holdFirstGate: AsyncGate?

  func handler() -> GenUiDraftSave {
    { [self] state in
      self.saved.append(state)
      if self.saved.count == 1, let gate = self.holdFirstGate {
        await gate.wait()
      }
      if let error = self.nextError {
        throw error
      }
    }
  }
}

@MainActor private final class ChangeRecorder {
  var states: [GenUiState] = []

  func listener() -> GenUiDraftListener {
    { [self] state in
      self.states.append(state)
    }
  }
}

@MainActor private func yieldMain() async {
  for _ in 0..<5 {
    await Task.yield()
  }
}


private func draftTestSummary(
  _ id: String, task: String? = nil, origin: String = "user", archivedAt: Double? = nil
) throws -> SessionSummary {
  let json: JSONValue = [
    "id": .string(id), "agentId": "codex", "projectPath": "/tmp/project", "scratch": false,
    "title": .string(id), "status": "ready", "attention": "none", "permissionCount": 0,
    "createdAt": 1, "updatedAt": 2, "parentId": nil,
    "origin": task == nil ? .string(origin) : "task", "description": nil, "missing": false,
    "branch": nil, "pr": nil, "model": nil, "pinnedAt": nil,
    "archivedAt": archivedAt.map(JSONValue.double) ?? nil,
    "task": task.map { ["taskId": .string($0), "stepId": "build", "roundId": "r1"] } ?? nil,
  ]
  return try json.decode()
}

private func draftTestTaskSummary(_ id: String, archivedAt: Double? = nil) throws -> TaskSummary {
  let json: JSONValue = [
    "id": .string(id), "projectPath": "/tmp/project", "title": .string(id), "workflowId": "wf",
    "workflowName": "Workflow", "status": "done", "steps": [], "needsYou": false, "error": false,
    "running": false, "agents": [], "unread": false, "createdAt": 1, "updatedAt": 2,
    "archivedAt": archivedAt.map(JSONValue.double) ?? nil,
  ]
  return try json.decode()
}

@Suite @MainActor struct GenUiDraftTests {
  @Test func ignoresStaleLocalEchoAfterNewerEditsAndSavesLatest() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "e1")
    let firstGate = AsyncGate()
    let recorder = SaveRecorder()
    recorder.holdFirstGate = firstGate

    let session = store.open(
      key: key,
      initialState: ["text": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    session.attach()

    // Type "ab" and wait 400 ms so save #1 starts with a delayed host reply.
    session.editField("text", value: .string("ab"))
    scheduler.advance(by: 400)
    await yieldMain()
    #expect(recorder.saved == [["text": .string("ab")]])

    // Continue typing "abc" while save #1 is still in flight.
    session.editField("text", value: .string("abc"))
    #expect(session.currentDraft() == ["text": .string("abc")])

    // Delayed echo for "ab" arrives: draft must stay "abc".
    firstGate.open()
    await yieldMain()
    #expect(session.syncRemote(["text": .string("ab")], status: .waiting) == nil)
    #expect(session.currentDraft() == ["text": .string("abc")])

    // Save #2 persists "abc" once its debounce expires.
    scheduler.advance(by: 400)
    await session.flushIfScheduled()
    #expect(recorder.saved == [["text": .string("ab")], ["text": .string("abc")]])
    #expect(session.syncRemote(["text": .string("abc")], status: .waiting) == nil)
    #expect(session.currentDraft() == ["text": .string("abc")])
    session.dispose()
  }

  @Test func mergesAgentPatchOnOtherFieldAndAcceptsAgentOverwriteAfterSaveSettled() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "e2")
    let firstGate = AsyncGate()
    let recorder = SaveRecorder()
    recorder.holdFirstGate = firstGate

    let session = store.open(
      key: key,
      initialState: ["text": .string(""), "progress": .number(0)],
      status: .active,
      save: recorder.handler()
    )
    session.attach()

    // Save #1 sends text="ab"; user keeps typing "abc" while save #1 is in flight.
    session.editField("text", value: .string("ab"))
    scheduler.advance(by: 400)
    await yieldMain()
    session.editField("text", value: .string("abc"))

    // Agent patches `progress` while remote still echoes our earlier text="ab": both sides survive.
    let merged = session.syncRemote(
      ["text": .string("ab"), "progress": .number(80)], status: .active)
    #expect(merged == ["text": .string("abc"), "progress": .number(80)])
    #expect(session.currentDraft() == ["text": .string("abc"), "progress": .number(80)])

    // Save #2 carries both our latest "abc" and the agent's progress=80.
    firstGate.open()
    scheduler.advance(by: 400)
    await session.flushIfScheduled()
    #expect(
      recorder.saved == [
        ["text": .string("ab"), "progress": .number(0)],
        ["text": .string("abc"), "progress": .number(80)],
      ])
    #expect(
      session.syncRemote(["text": .string("abc"), "progress": .number(80)], status: .active) == nil)

    // Once our edit is already saved, an agent update to the same field wins.
    let agentUpdated = session.syncRemote(
      ["text": .string("from-agent"), "progress": .number(80)], status: .active)
    #expect(agentUpdated == ["text": .string("from-agent"), "progress": .number(80)])
    #expect(session.currentDraft() == ["text": .string("from-agent"), "progress": .number(80)])
    session.dispose()
  }

  @Test func flushesImmediatelyOnLeaveOrBackgroundBeforeDebounceAndRestoresLatestDraft() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "e3")
    let gate = AsyncGate()
    let recorder = SaveRecorder()
    recorder.holdFirstGate = gate

    let first = store.open(
      key: key,
      initialState: ["text": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    first.attach()

    first.editField("text", value: .string("typed"))
    scheduler.advance(by: 100)
    #expect(recorder.saved.isEmpty)

    // Leaving 100 ms after typing flushes right away instead of dropping the edit.
    first.dispose()
    #expect(store.hasPendingOrInFlight(for: key))
    await yieldMain()
    #expect(recorder.saved == [["text": .string("typed")]])

    // Coming back before the host echoes still displays the latest draft rather than stale entry.state.
    let reopened = store.open(
      key: key,
      initialState: ["text": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    reopened.attach()
    #expect(reopened.currentDraft() == ["text": .string("typed")])

    gate.open()
    await reopened.flushIfScheduled()
    #expect(!store.hasPendingOrInFlight(for: key))

    // Background flush also sends an edit 100 ms after typing.
    reopened.editField("text", value: .string("typed more"))
    scheduler.advance(by: 100)
    await store.flushAllAsync()
    #expect(recorder.saved == [["text": .string("typed")], ["text": .string("typed more")]])
    reopened.dispose()
  }

  @Test func retriesOwedSaveOnceOnReconnectWithLatestDraftAndSkipsWhenClean() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "e4")
    let recorder = SaveRecorder()
    recorder.nextError = HostRequestError(code: "offline", message: "Connection lost")

    let session = store.open(
      key: key,
      initialState: ["text": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    session.attach()

    // Save fails transiently while dropping offline: draft stays intact and is marked owed.
    session.editField("text", value: .string("first"))
    scheduler.advance(by: 400)
    await session.flushIfScheduled()
    #expect(recorder.saved == [["text": .string("first")]])
    #expect(session.currentDraft() == ["text": .string("first")])
    #expect(store.hasOwedSave(for: key))

    // While offline, newer edits update the draft without attempting doomed RPCs.
    store.setHostOnline("h1", online: false)
    session.editField("text", value: .string("latest"))
    scheduler.advance(by: 1_000)
    await yieldMain()
    #expect(recorder.saved == [["text": .string("first")]])
    #expect(session.currentDraft() == ["text": .string("latest")])

    // Even after leaving the screen, reconnecting retries only once with the latest draft.
    session.dispose()
    recorder.nextError = nil
    store.setHostOnline("h1", online: true)
    await yieldMain()
    await store.flushHostAsync("h1")
    #expect(recorder.saved == [["text": .string("first")], ["text": .string("latest")]])
    #expect(!store.hasOwedSave(for: key))

    // Subsequent reconnects do not send anything when nothing is owed.
    store.setHostOnline("h1", online: false)
    store.setHostOnline("h1", online: true)
    await store.flushHostAsync("h1")
    #expect(recorder.saved.count == 2)
  }

  @Test func stopsRetryingWhenHostReportsNotFoundOrAlreadySettled() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "e5")
    let recorder = SaveRecorder()
    recorder.nextError = HostRequestError(code: "not_found", message: "Card no longer exists")

    let session = store.open(
      key: key,
      initialState: ["text": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    session.attach()

    session.editField("text", value: .string("draft"))
    scheduler.advance(by: 400)
    await session.flushIfScheduled()
    #expect(recorder.saved.count == 1)
    #expect(!store.hasOwedSave(for: key))

    // Reconnecting must not retry a permanently gone card.
    store.setHostOnline("h1", online: false)
    store.setHostOnline("h1", online: true)
    await store.flushHostAsync("h1")
    #expect(recorder.saved.count == 1)
    session.dispose()
  }

  @Test func preservesDraftOnFailedSubmitAndIgnoresLateEchoAfterSuccessfulSubmit() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "e6")
    let recorder = SaveRecorder()

    let session = store.open(
      key: key,
      initialState: ["answer": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    session.attach()

    // Edit and immediately submit: pending debounced save is cancelled.
    session.editField("answer", value: .string("yes"))
    session.beginTerminalAction()
    scheduler.advance(by: 800)
    await yieldMain()
    #expect(recorder.saved.isEmpty)

    // Submit fails: card stays editable and keeps the draft.
    session.endTerminalAction(succeeded: false)
    #expect(!session.isTerminalSettled)
    #expect(session.currentDraft() == ["answer": .string("yes")])
    #expect(
      session.editField("answer", value: .string("yes, confirmed"))
        == ["answer": .string("yes, confirmed")])

    // Submit succeeds: card locks out edits and trailing saves.
    session.beginTerminalAction()
    session.endTerminalAction(succeeded: true)
    #expect(session.isTerminalSettled)
    #expect(session.editField("answer", value: .string("after")) == nil)

    // Late non-terminal echo arriving after submit must not reopen the card or revert its state.
    #expect(session.syncRemote(["answer": .string("yes")], status: .waiting) == nil)
    #expect(session.isTerminalSettled)
    #expect(session.currentDraft() == ["answer": .string("yes, confirmed")])
    #expect(session.editField("answer", value: .string("still ignored")) == nil)

    // Final authoritative submitted update is accepted cleanly.
    #expect(
      session.syncRemote(["answer": .string("yes, confirmed")], status: .submitted) == nil)
    session.dispose()
    scheduler.advance(by: 800)
    await yieldMain()
    #expect(recorder.saved.isEmpty)
  }

  @Test func sharesDraftAcrossHtmlPatchAndReset() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let recorder = SaveRecorder()

    let htmlKey = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "html-1")
    let htmlSession = store.open(
      key: htmlKey,
      initialState: ["a": .string("1"), "b": .string("2")],
      status: .active,
      save: recorder.handler()
    )
    htmlSession.attach()

    // HTML partial patch updates only touched keys and schedules save.
    #expect(
      htmlSession.patchState(["b": .string("3")]) == ["a": .string("1"), "b": .string("3")])
    scheduler.advance(by: 400)
    await htmlSession.flushIfScheduled()
    #expect(recorder.saved == [["a": .string("1"), "b": .string("3")]])
    _ = htmlSession.syncRemote(["a": .string("1"), "b": .string("3")], status: .active)

    // Reset goes through the same draft and persists back to initialState.
    #expect(
      htmlSession.replaceState(["a": .string("1"), "b": .string("2")])
        == ["a": .string("1"), "b": .string("2")])
    scheduler.advance(by: 400)
    await htmlSession.flushIfScheduled()
    #expect(
      recorder.saved == [
        ["a": .string("1"), "b": .string("3")],
        ["a": .string("1"), "b": .string("2")],
      ])
    htmlSession.dispose()
  }

  @Test func evictsNonOwedCardsFirstAndClearsOnLifecycleEvents() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler, maxTrackedCards: 3)

    // Card 1 owes a save offline.
    let owedKey = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "owed")
    let owed = store.open(
      key: owedKey,
      initialState: ["v": .string("")],
      status: .active,
      online: false,
      save: { _ in }
    )
    owed.attach()
    owed.editField("v", value: .string("keep-me"))
    owed.dispose()

    // Cards 2 and 3 finished saving (not owed, still kept because echo has not arrived yet).
    let saved1Key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "saved-1")
    let saved1 = store.open(
      key: saved1Key, initialState: ["v": .string("")], status: .active, save: { _ in })
    saved1.attach()
    saved1.editField("v", value: .string("c1"))
    scheduler.advance(by: 400)
    await saved1.flushIfScheduled()
    saved1.dispose()

    let saved2Key = GenUiDraftKey(hostId: "h1", sessionId: "s2", entryId: "saved-2")
    let saved2 = store.open(
      key: saved2Key, initialState: ["v": .string("")], status: .active, save: { _ in })
    saved2.attach()
    saved2.editField("v", value: .string("c2"))
    scheduler.advance(by: 400)
    await saved2.flushIfScheduled()
    saved2.dispose()

    // Opening a 4th card evicts saved-1 (oldest non-owed), never the owed card.
    let fourthKey = GenUiDraftKey(hostId: "h2", sessionId: "s3", entryId: "fourth")
    let fourth = store.open(
      key: fourthKey, initialState: ["v": .string("")], status: .active, save: { _ in })
    fourth.attach()
    fourth.editField("v", value: .string("c4"))
    scheduler.advance(by: 400)
    await fourth.flushIfScheduled()
    fourth.dispose()

    #expect(store.trackedCount == 3)
    #expect(store.currentDraft(for: owedKey) == ["v": .string("keep-me")])
    #expect(store.currentDraft(for: saved1Key) == nil)
    #expect(store.currentDraft(for: saved2Key) == ["v": .string("c2")])
    #expect(store.currentDraft(for: fourthKey) == ["v": .string("c4")])

    // Session deletion, host removal, and server instance switch clear drafts cleanly.
    store.removeSessions(["s1"], hostId: "h1")
    #expect(store.currentDraft(for: owedKey) == nil)

    store.removeHost("h1")
    #expect(store.currentDraft(for: saved2Key) == nil)
    #expect(store.currentDraft(for: fourthKey) == ["v": .string("c4")])

    store.clearAll()
    #expect(store.trackedCount == 0)
  }

  @Test func recoversInterruptedDraftOnFailedTerminalActionOnlineAndOffline() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)

    // 1. Online: cancelling a pending save for submit and failing flushes the draft right away.
    let onlineKey = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "failed-online")
    let onlineRecorder = SaveRecorder()
    let onlineSession = store.open(
      key: onlineKey,
      initialState: ["answer": .string("")],
      status: .waiting,
      save: onlineRecorder.handler()
    )
    onlineSession.attach()
    onlineSession.editField("answer", value: .string("draft-online"))
    onlineSession.beginTerminalAction()
    scheduler.advance(by: 800)
    await yieldMain()
    #expect(onlineRecorder.saved.isEmpty)

    onlineSession.endTerminalAction(succeeded: false)
    await onlineSession.flushIfScheduled()
    await yieldMain()
    #expect(onlineRecorder.saved == [["answer": .string("draft-online")]])
    #expect(!store.hasOwedSave(for: onlineKey))
    onlineSession.dispose()

    // 2. Offline: failed submit/dismiss marks the draft owed and retries once on reconnect.
    let offlineKey = GenUiDraftKey(hostId: "h2", sessionId: "s1", entryId: "failed-offline")
    let offlineRecorder = SaveRecorder()
    let offlineSession = store.open(
      key: offlineKey,
      initialState: ["answer": .string("")],
      status: .waiting,
      save: offlineRecorder.handler()
    )
    offlineSession.attach()
    offlineSession.editField("answer", value: .string("draft-offline"))
    offlineSession.beginTerminalAction()
    store.setHostOnline("h2", online: false)
    offlineSession.endTerminalAction(succeeded: false)
    #expect(store.hasOwedSave(for: offlineKey))
    scheduler.advance(by: 800)
    await yieldMain()
    #expect(offlineRecorder.saved.isEmpty)

    store.setHostOnline("h2", online: true)
    await store.flushHostAsync("h2")
    #expect(offlineRecorder.saved == [["answer": .string("draft-offline")]])
    #expect(!store.hasOwedSave(for: offlineKey))
    offlineSession.dispose()

    // 3. Active in-flight save already started covering latest generation is not duplicated.
    let inFlightKey = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "failed-inflight")
    let gate = AsyncGate()
    let inFlightRecorder = SaveRecorder()
    inFlightRecorder.holdFirstGate = gate
    let inFlightSession = store.open(
      key: inFlightKey,
      initialState: ["answer": .string("")],
      status: .waiting,
      save: inFlightRecorder.handler()
    )
    inFlightSession.attach()
    inFlightSession.editField("answer", value: .string("in-flight"))
    scheduler.advance(by: 400)
    await yieldMain()
    #expect(inFlightRecorder.saved == [["answer": .string("in-flight")]])

    inFlightSession.beginTerminalAction()
    inFlightSession.endTerminalAction(succeeded: false)
    gate.open()
    await inFlightSession.flushIfScheduled()
    await yieldMain()
    #expect(inFlightRecorder.saved == [["answer": .string("in-flight")]])
    inFlightSession.dispose()
  }

  @Test func keepsCleanRecordAliveWhenLeavingDuringTerminalAction() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let key = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "clean-leave")
    let recorder = SaveRecorder()

    // Save and echo so the card is completely clean before submitting.
    let session = store.open(
      key: key,
      initialState: ["answer": .string("")],
      status: .waiting,
      save: recorder.handler()
    )
    session.attach()
    session.editField("answer", value: .string("ready"))
    scheduler.advance(by: 400)
    await session.flushIfScheduled()
    _ = session.syncRemote(["answer": .string("ready")], status: .waiting)

    // Tapping Submit and immediately navigating away must keep the record while inTerminalAction.
    session.beginTerminalAction()
    session.dispose()
    #expect(store.currentDraft(for: key) == ["answer": .string("ready")])

    // Re-entering before submit finishes shares the record so completion locks it cleanly.
    let reopened = store.open(
      key: key,
      initialState: ["answer": .string("ready")],
      status: .waiting,
      save: recorder.handler()
    )
    reopened.attach()
    store.endTerminalAction(for: key, succeeded: true)
    #expect(reopened.isTerminalSettled)
    #expect(store.isTerminalSettled(for: key))
    #expect(reopened.editField("answer", value: .string("duplicate")) == nil)
    reopened.dispose()

    // A clean detached card whose terminal action fails is pruned once inTerminalAction clears.
    let failKey = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "clean-leave-fail")
    let failSession = store.open(
      key: failKey,
      initialState: ["answer": .string("ok")],
      status: .waiting,
      save: recorder.handler()
    )
    failSession.attach()
    failSession.beginTerminalAction()
    failSession.dispose()
    #expect(store.currentDraft(for: failKey) == ["answer": .string("ok")])
    store.endTerminalAction(for: failKey, succeeded: false)
    #expect(store.currentDraft(for: failKey) == nil)
  }

  @Test func preservesCustomHtmlSubmittedStateOnFailureLocksOnSuccessAndRespectsHostSettlement()
    async
  {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)

    // 1. HTML submit(action, { state }) writes custom state into draft BEFORE sending, retains it
    // and marks owed on transient failure, re-submits the latest user-visible state, and locks on
    // success without reverting on late non-terminal echoes.
    let key1 = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "html-submit-retry")
    let recorder1 = SaveRecorder()
    let observed1 = ChangeRecorder()
    let session1 = store.open(
      key: key1,
      initialState: ["answer": .string("old")],
      status: .waiting,
      save: recorder1.handler(),
      onChange: observed1.listener()
    )
    session1.attach()

    let firstPayload = session1.prepareSubmit(customState: ["answer": .string("custom-html")])
    #expect(firstPayload == ["answer": .string("custom-html")])
    #expect(session1.currentDraft() == ["answer": .string("custom-html")])
    #expect(store.currentDraft(for: key1) == ["answer": .string("custom-html")])
    #expect(observed1.states.last == ["answer": .string("custom-html")])
    scheduler.advance(by: 800)
    await yieldMain()
    #expect(recorder1.saved.isEmpty)

    // Transient submit failure while offline preserves the custom state and marks it owed.
    store.setHostOnline("h1", online: false)
    session1.endTerminalAction(error: HostRequestError(code: "offline", message: "Lost connection"))
    #expect(!session1.isTerminalSettled)
    #expect(session1.currentDraft() == ["answer": .string("custom-html")])
    #expect(store.hasOwedSave(for: key1))
    #expect(recorder1.saved.isEmpty)

    // Returning online flushes the preserved custom draft once.
    store.setHostOnline("h1", online: true)
    await store.flushHostAsync("h1")
    #expect(recorder1.saved == [["answer": .string("custom-html")]])
    #expect(!store.hasOwedSave(for: key1))

    // User edits again after the failed submit; retrying without customState sends the latest state.
    #expect(
      session1.patchState(["answer": .string("custom-edited")])
        == ["answer": .string("custom-edited")])
    let retryPayload = session1.prepareSubmit(customState: nil)
    #expect(retryPayload == ["answer": .string("custom-edited")])

    // Submit succeeds: card locks out edits/resubmits and ignores stale non-terminal echoes.
    session1.endTerminalAction(error: nil)
    #expect(session1.isTerminalSettled)
    #expect(session1.prepareSubmit(customState: ["answer": .string("again")]) == nil)
    #expect(session1.editField("answer", value: .string("after")) == nil)
    #expect(session1.syncRemote(["answer": .string("old")], status: .waiting) == nil)
    #expect(session1.currentDraft() == ["answer": .string("custom-edited")])
    session1.dispose()

    // 2. Host already submitted on another device: permanent rejection locks without firing a
    // stray saveState, and host's authoritative submitted state wins even if equal to initial state.
    let key2 = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "html-already-settled")
    let recorder2 = SaveRecorder()
    let observed2 = ChangeRecorder()
    let session2 = store.open(
      key: key2,
      initialState: ["answer": .string("host-initial")],
      status: .waiting,
      save: recorder2.handler(),
      onChange: observed2.listener()
    )
    session2.attach()

    let payload2 = session2.prepareSubmit(customState: ["answer": .string("local-unsent")])
    #expect(payload2 == ["answer": .string("local-unsent")])

    session2.endTerminalAction(
      error: HostRequestError(
        code: "not_found", message: "Already answered", reason: "already_answered"))
    await store.flushHostAsync("h1")
    scheduler.advance(by: 800)
    await yieldMain()
    #expect(session2.isTerminalSettled)
    #expect(!store.hasOwedSave(for: key2))
    #expect(recorder2.saved.isEmpty)

    let settledRemote = session2.syncRemote(
      ["answer": .string("host-initial")], status: .submitted)
    #expect(settledRemote == ["answer": .string("host-initial")])
    #expect(session2.currentDraft() == ["answer": .string("host-initial")])
    #expect(observed2.states.last == ["answer": .string("host-initial")])
    #expect(session2.prepareSubmit(customState: ["answer": .string("overwrite")]) == nil)
    session2.dispose()
  }

  @Test func switchesCardsThroughBindingFlushesPreviousAttachesNewAndIgnoresLateCallbacks() async {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)
    let binding = GenUiDraftBinding()
    let observed = ChangeRecorder()

    let keyA = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "card-a")
    let keyB = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "card-b")
    let keyC = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "card-c")
    let keyD = GenUiDraftKey(hostId: "h1", sessionId: "s1", entryId: "card-d")
    let recorderA = SaveRecorder()
    let recorderB = SaveRecorder()
    let recorderC = SaveRecorder()
    let recorderD = SaveRecorder()

    // Bind card A and leave an unsaved debounced edit open.
    let sessionA = binding.bind(
      store: store,
      key: keyA,
      initialState: ["text": .string("")],
      status: .waiting,
      online: true,
      save: recorderA.handler(),
      onChange: observed.listener()
    )
    let versionA = binding.bindingVersion
    sessionA.editField("text", value: .string("draft-a"))
    scheduler.advance(by: 100)
    #expect(recorderA.saved.isEmpty)

    // Switch directly to card B without unbind/onAppear: card A flushes immediately, card B attaches.
    observed.states.removeAll()
    let sessionB = binding.bind(
      store: store,
      key: keyB,
      initialState: ["text": .string("init-b")],
      status: .waiting,
      online: true,
      save: recorderB.handler(),
      onChange: observed.listener()
    )
    await yieldMain()
    #expect(recorderA.saved == [["text": .string("draft-a")]])
    #expect(!binding.isCurrent(version: versionA, key: keyA))
    #expect(binding.isCurrent(version: binding.bindingVersion, key: keyB))

    // Card B receives onChange callbacks immediately after switching.
    #expect(
      sessionB.syncRemote(["text": .string("agent-b")], status: .waiting)
        == ["text": .string("agent-b")])
    #expect(observed.states == [["text": .string("agent-b")]])

    // Late updates targeting card A must never leak into card B's listener.
    let lateHandleA = store.open(
      key: keyA,
      initialState: ["text": .string("draft-a")],
      status: .waiting,
      save: recorderA.handler()
    )
    _ = lateHandleA.syncRemote(["text": .string("late-a")], status: .waiting)
    #expect(observed.states == [["text": .string("agent-b")]])

    // Leaving after editing card B flushes card B even though onAppear never re-fired for it.
    sessionB.editField("text", value: .string("draft-b"))
    scheduler.advance(by: 100)
    #expect(recorderB.saved.isEmpty)
    binding.unbind(flush: true)
    #expect(store.hasPendingOrInFlight(for: keyB))
    await yieldMain()
    #expect(recorderB.saved == [["text": .string("draft-b")]])

    // Switching away from a card with an owed online save flushes that owed save before attaching next.
    recorderC.nextError = HostRequestError(code: "timeout", message: "Temporary timeout")
    let sessionC = binding.bind(
      store: store,
      key: keyC,
      initialState: ["text": .string("")],
      status: .waiting,
      online: true,
      save: recorderC.handler(),
      onChange: observed.listener()
    )
    sessionC.editField("text", value: .string("owed-c"))
    scheduler.advance(by: 400)
    await sessionC.flushIfScheduled()
    #expect(recorderC.saved == [["text": .string("owed-c")]])
    #expect(store.hasOwedSave(for: keyC))

    recorderC.nextError = nil
    _ = binding.bind(
      store: store,
      key: keyD,
      initialState: ["text": .string("init-d")],
      status: .waiting,
      online: true,
      save: recorderD.handler(),
      onChange: observed.listener()
    )
    await yieldMain()
    #expect(recorderC.saved == [["text": .string("owed-c")], ["text": .string("owed-c")]])
    #expect(!store.hasOwedSave(for: keyC))
    binding.unbind(flush: true)
  }

  @Test func removesOnlyDeletedTaskStepDraftsWhilePreservingArchivedAndUnreadableTasks() throws {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)

    var cache = HostCache()
    cache.load(
      sessions: [try draftTestSummary("user-archived", archivedAt: 100)],
      projects: [], agents: [], agentOptions: []
    )
    cache.load(tasks: [
      try draftTestTaskSummary("t-deleted"),
      try draftTestTaskSummary("t-archived", archivedAt: 100),
      try draftTestTaskSummary("t-unreadable-known"),
    ])
    cache.add(sessions: [
      try draftTestSummary("step-deleted", task: "t-deleted"),
      try draftTestSummary("step-archived", task: "t-archived"),
      try draftTestSummary("step-unreadable-known", task: "t-unreadable-known"),
      try draftTestSummary("step-unreadable-new", task: "t-unreadable-new"),
    ])

    func seedDraft(hostId: String, sessionId: String) -> GenUiDraftKey {
      let key = GenUiDraftKey(hostId: hostId, sessionId: sessionId, entryId: "card-1")
      let session = store.open(
        key: key,
        initialState: ["v": .string("")],
        status: .waiting,
        online: false,
        save: { _ in }
      )
      session.attach()
      session.editField("v", value: .string(sessionId))
      session.dispose()
      return key
    }

    let deletedKey = seedDraft(hostId: "h1", sessionId: "step-deleted")
    let otherHostDeletedKey = seedDraft(hostId: "h2", sessionId: "step-deleted")
    let archivedTaskKey = seedDraft(hostId: "h1", sessionId: "step-archived")
    let unreadableKnownKey = seedDraft(hostId: "h1", sessionId: "step-unreadable-known")
    let unreadableNewKey = seedDraft(hostId: "h1", sessionId: "step-unreadable-new")
    let archivedUserKey = seedDraft(hostId: "h1", sessionId: "user-archived")

    // Host returns archived task + two unreadable tasks (one known, one not yet in cache.tasks),
    // and omits `t-deleted`: only `step-deleted` on host h1 is cleared.
    let archivedJson = try JSONValue(encoding: try draftTestTaskSummary("t-archived", archivedAt: 100))
    let partialItems = try HostItems<TaskSummary>(
      .array([
        archivedJson,
        .object(["id": "t-unreadable-known", "title": .int(123)]),
        .object(["id": "t-unreadable-new", "title": .int(456)]),
      ]),
      id: "id"
    )
    let beforeTasks = cache.summaries
    cache.load(tasks: partialItems)
    let deletedByTasks = store.removeTaskStepSessionsDeleted(
      in: cache, since: beforeTasks, hostId: "h1")

    #expect(deletedByTasks == ["step-deleted"])
    #expect(store.currentDraft(for: deletedKey) == nil)
    #expect(store.currentDraft(for: otherHostDeletedKey) == ["v": .string("step-deleted")])
    #expect(store.currentDraft(for: archivedTaskKey) == ["v": .string("step-archived")])
    #expect(store.currentDraft(for: unreadableKnownKey) == ["v": .string("step-unreadable-known")])
    #expect(store.currentDraft(for: unreadableNewKey) == ["v": .string("step-unreadable-new")])
    #expect(store.currentDraft(for: archivedUserKey) == ["v": .string("user-archived")])

    // If any unread task lacks even a readable `id`, no task-step drafts may be dropped.
    let unidentifiedItems = try HostItems<TaskSummary>(
      .array([
        try JSONValue(encoding: try draftTestTaskSummary("t-other")),
        .object(["title": .int(999)]),
      ]),
      id: "id"
    )
    #expect(unidentifiedItems.hasUnidentifiedUnread)
    let beforeUnidentified = cache.summaries
    cache.load(tasks: unidentifiedItems)
    let deletedByUnidentified = store.removeTaskStepSessionsDeleted(
      in: cache, since: beforeUnidentified, hostId: "h1")
    #expect(deletedByUnidentified.isEmpty)
    #expect(store.currentDraft(for: archivedTaskKey) == ["v": .string("step-archived")])
    #expect(store.currentDraft(for: unreadableKnownKey) == ["v": .string("step-unreadable-known")])

    // Live `task.removed` event drops only that task's step sessions and clears their drafts.
    let beforeEvent = cache.summaries
    cache.apply(.taskRemoved(taskId: "t-archived"))
    let deletedByEvent = store.removeTaskStepSessionsDeleted(
      in: cache, since: beforeEvent, hostId: "h1")
    #expect(deletedByEvent == ["step-archived"])
    #expect(store.currentDraft(for: archivedTaskKey) == nil)
    #expect(store.currentDraft(for: archivedUserKey) == ["v": .string("user-archived")])
  }

  @Test func clearsTaskStepDraftsUnderHostIdWhenLocalTaskDeleteSettles() throws {
    let scheduler = FakeDraftScheduler()
    let store = GenUiDraftStore(scheduler: scheduler)

    var cache = HostCache()
    cache.load(
      sessions: [try draftTestSummary("user-keep")],
      projects: [], agents: [], agentOptions: []
    )
    cache.load(tasks: [
      try draftTestTaskSummary("t-local"),
      try draftTestTaskSummary("t-hold"),
      try draftTestTaskSummary("t-keep"),
    ])
    cache.add(sessions: [
      try draftTestSummary("step-local", task: "t-local"),
      try draftTestSummary("step-hold", task: "t-hold"),
      try draftTestSummary("step-keep", task: "t-keep"),
    ])

    func seedDraft(hostId: String, sessionId: String) -> GenUiDraftKey {
      let key = GenUiDraftKey(hostId: hostId, sessionId: sessionId, entryId: "card-1")
      let session = store.open(
        key: key,
        initialState: ["v": .string("")],
        status: .waiting,
        online: false,
        save: { _ in }
      )
      session.attach()
      session.editField("v", value: .string(sessionId))
      session.dispose()
      return key
    }

    let stepLocalH1 = seedDraft(hostId: "h1", sessionId: "step-local")
    let stepLocalH2 = seedDraft(hostId: "h2", sessionId: "step-local")
    let stepHoldH1 = seedDraft(hostId: "h1", sessionId: "step-hold")
    let stepKeepH1 = seedDraft(hostId: "h1", sessionId: "step-keep")
    let userKeepH1 = seedDraft(hostId: "h1", sessionId: "user-keep")

    // Rejected delete restores the task and leaves all drafts intact.
    _ = cache.deleteTaskNow("t-local", at: 100)
    let clearedOnFail = store.settleDeleteTask(
      "t-local", at: 100, deleted: false, in: &cache, hostId: "h1")
    #expect(clearedOnFail.isEmpty)
    #expect(cache.tasks["t-local"] != nil)
    #expect(cache.summaries["step-local"] != nil)
    #expect(store.currentDraft(for: stepLocalH1) == ["v": .string("step-local")])

    // Confirmed delete clears only step-local under host h1 (distinct from taskId "t-local"),
    // leaving other hosts, other tasks, and other sessions intact.
    _ = cache.deleteTaskNow("t-local", at: 200)
    let clearedOnConfirm = store.settleDeleteTask(
      "t-local", at: 200, deleted: true, in: &cache, hostId: "h1")
    #expect(clearedOnConfirm == ["step-local"])
    #expect(store.currentDraft(for: stepLocalH1) == nil)
    #expect(store.currentDraft(for: stepLocalH2) == ["v": .string("step-local")])
    #expect(store.currentDraft(for: stepKeepH1) == ["v": .string("step-keep")])
    #expect(store.currentDraft(for: userKeepH1) == ["v": .string("user-keep")])

    // Confirmed delete while dust animation is still holding also clears its step draft under h1.
    _ = cache.holdDeleteTask("t-hold", at: 300)
    let clearedWhileHolding = store.settleDeleteTask(
      "t-hold", at: 300, deleted: true, in: &cache, hostId: "h1")
    #expect(clearedWhileHolding == ["step-hold"])
    #expect(store.currentDraft(for: stepHoldH1) == nil)
    #expect(store.currentDraft(for: stepKeepH1) == ["v": .string("step-keep")])
    #expect(store.currentDraft(for: userKeepH1) == ["v": .string("user-keep")])
  }
}
