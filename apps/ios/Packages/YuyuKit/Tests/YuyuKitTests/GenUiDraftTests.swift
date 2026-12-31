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

@MainActor private func yieldMain() async {
  for _ in 0..<5 {
    await Task.yield()
  }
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
}
