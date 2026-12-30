import Foundation

/// Default debounce window before persisting local GenUI card edits to the host.
public let genUiDraftSaveDebounce: Duration = .milliseconds(400)

/// Maximum number of GenUI cards kept in memory across the app.
public let genUiMaxTrackedCards = 64

private let maxUnackedSaves = 32

/// Stable identity for an in-session GenUI card across hosts, sessions, and view lifecycles.
public struct GenUiDraftKey: Hashable, Sendable {
  public var hostId: String
  public var sessionId: String
  public var entryId: String

  public init(hostId: String, sessionId: String, entryId: String) {
    self.hostId = hostId
    self.sessionId = sessionId
    self.entryId = entryId
  }
}

/// Host persistence callback invoked by `GenUiDraftStore` to save a card's latest draft state.
public typealias GenUiDraftSave = @MainActor @Sendable (GenUiState) async throws -> Void

/// Listener notified whenever a card's reconciled draft state changes.
public typealias GenUiDraftListener = @MainActor @Sendable (GenUiState) -> Void

/// Handle that cancels a scheduled debounced save timer.
@MainActor public protocol GenUiDraftTimer: AnyObject {
  func cancel()
}

/// Timer factory for debounced GenUI saves; defaults to `Task.sleep`, injectable in tests.
@MainActor public protocol GenUiDraftScheduler: AnyObject {
  func schedule(after delay: Duration, action: @escaping @MainActor @Sendable () -> Void) -> any GenUiDraftTimer
}

@MainActor private final class TaskDraftTimer: GenUiDraftTimer {
  private var task: Task<Void, Never>?

  init(delay: Duration, action: @escaping @MainActor @Sendable () -> Void) {
    task = Task { @MainActor in
      do {
        try await Task.sleep(for: delay)
      } catch {
        return
      }
      guard !Task.isCancelled else { return }
      action()
    }
  }

  func cancel() {
    task?.cancel()
    task = nil
  }
}

/// Default `GenUiDraftScheduler` backed by structured `Task.sleep`.
@MainActor public final class TaskGenUiDraftScheduler: GenUiDraftScheduler {
  public nonisolated init() {}

  public func schedule(
    after delay: Duration, action: @escaping @MainActor @Sendable () -> Void
  ) -> any GenUiDraftTimer {
    TaskDraftTimer(delay: delay, action: action)
  }
}

private extension GenUiStatus {
  var isTerminal: Bool {
    self != .active && self != .waiting
  }
}

/// In-memory per-card GenUI draft coordinator shared across the app.
/// Preserves drafts across view disappear/reappear, debounces and serializes saves, reconciles
/// local save echoes against agent patches, and retries owed saves once a host reconnects.
@MainActor public final class GenUiDraftStore {
  fileprivate struct PendingSave: Sendable {
    var state: GenUiState
    var generation: Int
  }

  fileprivate struct InFlightSave: Sendable {
    var id: Int
    var generation: Int
    var epoch: Int
    var started: Bool
    var state: GenUiState
  }

  fileprivate struct UnackedSave: Sendable {
    var generation: Int
    var state: GenUiState
  }

  @MainActor fileprivate final class CardRecord {
    let key: GenUiDraftKey
    var draftState: GenUiState
    var lastRemoteState: GenUiState
    var status: GenUiStatus
    var localGeneration = 0
    var dirtyKeys: Set<String> = []
    var pendingSave: PendingSave?
    var owedSave = false
    var online: Bool
    var delay: Duration
    var timer: (any GenUiDraftTimer)?
    var queueTask: Task<Void, Never>?
    var inFlightSaves: [InFlightSave] = []
    var unackedSaves: [UnackedSave] = []
    var inTerminalAction = false
    var terminalSettled: Bool
    var epoch = 0
    var attachedCount = 0
    var removed = false
    var touchOrder = 0
    var lastSave: GenUiDraftSave?
    var listeners: [Int: GenUiDraftListener] = [:]

    init(
      key: GenUiDraftKey,
      initialState: GenUiState,
      status: GenUiStatus,
      delay: Duration,
      online: Bool,
      save: GenUiDraftSave?,
      touchOrder: Int
    ) {
      self.key = key
      self.draftState = initialState
      self.lastRemoteState = initialState
      self.status = status
      self.delay = delay
      self.online = online
      self.terminalSettled = status.isTerminal
      self.lastSave = save
      self.touchOrder = touchOrder
    }

    var hasUnsavedWork: Bool {
      owedSave || pendingSave != nil || !inFlightSaves.isEmpty
    }

    var isClean: Bool {
      !inTerminalAction
        && pendingSave == nil
        && inFlightSaves.isEmpty
        && unackedSaves.isEmpty
        && !owedSave
        && dirtyKeys.isEmpty
        && draftState == lastRemoteState
    }

    var hasInFlightCoveringLatest: Bool {
      inFlightSaves.contains {
        $0.generation >= localGeneration && ($0.started || $0.epoch == epoch)
      }
    }
  }

  private let scheduler: any GenUiDraftScheduler
  private let maxTrackedCards: Int
  private var cards: [GenUiDraftKey: CardRecord] = [:]
  private var offlineHosts: Set<String> = []
  private var nextTaskId = 0
  private var nextHandleId = 0
  private var nextTouch = 0

  public init(
    scheduler: any GenUiDraftScheduler = TaskGenUiDraftScheduler(),
    maxTrackedCards: Int = genUiMaxTrackedCards
  ) {
    self.scheduler = scheduler
    self.maxTrackedCards = max(1, maxTrackedCards)
  }

  /// Whether a save error means the card is permanently gone or already settled on the host.
  public static func isPermanentSaveFailure(_ error: any Error) -> Bool {
    guard let hostError = error as? HostRequestError else { return false }
    return hostError.isRequestGone
      || hostError.code == "not_found"
      || hostError.reason == "already_answered"
      || hostError.reason == "submitted"
      || hostError.reason == "dismissed"
  }

  /// Number of cards currently held in memory.
  public var trackedCount: Int { cards.count }

  /// Returns the latest in-memory draft for `key` without creating or mutating an entry.
  public func currentDraft(for key: GenUiDraftKey) -> GenUiState? {
    cards[key]?.draftState
  }

  /// Whether `key` has already settled locally or remotely and must not accept further edits.
  public func isTerminalSettled(for key: GenUiDraftKey) -> Bool {
    guard let record = cards[key] else { return false }
    return record.terminalSettled || record.status.isTerminal
  }

  /// Whether `key` has a scheduled debounced save or an in-flight save RPC.
  public func hasPendingOrInFlight(for key: GenUiDraftKey) -> Bool {
    guard let record = cards[key] else { return false }
    return record.pendingSave != nil || !record.inFlightSaves.isEmpty
  }

  /// Whether `key` owes a retry save after an offline edit or transient save failure.
  public func hasOwedSave(for key: GenUiDraftKey) -> Bool {
    cards[key]?.owedSave == true
  }

  /// Opens or reconnects a view handle bound to `key`.
  public func open(
    key: GenUiDraftKey,
    initialState: GenUiState,
    status: GenUiStatus,
    delay: Duration = genUiDraftSaveDebounce,
    online: Bool = true,
    save: GenUiDraftSave? = nil,
    onChange: GenUiDraftListener? = nil
  ) -> GenUiDraftSession {
    nextHandleId += 1
    let handleId = nextHandleId
    let effectiveOnline = offlineHosts.contains(key.hostId) ? false : online

    let record: CardRecord
    let isExisting: Bool
    if let existing = cards[key] {
      record = existing
      isExisting = true
      record.delay = delay
      if let save { record.lastSave = save }
      record.online = effectiveOnline
      touch(record)
    } else {
      nextTouch += 1
      record = CardRecord(
        key: key,
        initialState: initialState,
        status: status,
        delay: delay,
        online: effectiveOnline,
        save: save,
        touchOrder: nextTouch
      )
      cards[key] = record
      isExisting = false
      evictOverflow(keeping: key)
    }

    let session = GenUiDraftSession(
      store: self,
      record: record,
      handleId: handleId,
      save: save,
      onChange: onChange
    )
    if isExisting {
      _ = syncRemote(record, remoteState: initialState, status: status)
    }
    return session
  }

  /// Updates connectivity for every tracked card belonging to `hostId`.
  /// Returning online immediately flushes each card that owes a save once with its latest draft.
  public func setHostOnline(_ hostId: String, online: Bool) {
    if online {
      offlineHosts.remove(hostId)
    } else {
      offlineHosts.insert(hostId)
    }
    let matching = cards.values.filter { $0.key.hostId == hostId }
    for record in matching {
      setOnline(record, online: online, preferredSave: nil)
    }
  }

  /// Immediately dispatches pending debounced saves across all hosts (e.g. when backgrounding).
  public func flushAll() {
    for record in Array(cards.values) {
      _ = dispatchFlush(record, allowOwedWithoutPending: false, preferredSave: nil)
    }
  }

  /// Async version of `flushAll()` that awaits all dispatched or in-flight saves.
  public func flushAllAsync() async {
    let tasks = Array(cards.values).compactMap {
      dispatchFlush($0, allowOwedWithoutPending: false, preferredSave: nil)
    }
    for task in tasks { await task.value }
  }

  /// Immediately retries owed saves for `hostId` and awaits completion.
  public func flushHostAsync(_ hostId: String) async {
    offlineHosts.remove(hostId)
    let matching = cards.values.filter { $0.key.hostId == hostId }
    var tasks: [Task<Void, Never>] = []
    for record in matching {
      record.online = true
      if let task = dispatchFlush(record, allowOwedWithoutPending: true, preferredSave: nil) {
        tasks.append(task)
      }
    }
    for task in tasks { await task.value }
  }

  /// Begins a terminal action (`submit` or `dismiss`) directly by key (e.g. keyboard shortcut).
  public func beginTerminalAction(for key: GenUiDraftKey) {
    guard let record = cards[key] else { return }
    beginTerminalAction(record)
  }

  /// Ends a terminal action (`submit` or `dismiss`) directly by key.
  public func endTerminalAction(for key: GenUiDraftKey, succeeded: Bool) {
    guard let record = cards[key] else { return }
    endTerminalAction(record, succeeded: succeeded)
  }

  /// Ends a terminal action from its optional RPC error: success or a permanent host rejection
  /// (`already_answered`, `submitted`, `dismissed`, `not_found`) settles the card without pushing
  /// a stale draft over the host's result; transient errors keep the draft retryable.
  public func endTerminalAction(for key: GenUiDraftKey, error: (any Error)?) {
    guard let record = cards[key] else { return }
    let settled: Bool
    if let error {
      settled = Self.isPermanentSaveFailure(error)
    } else {
      settled = true
    }
    endTerminalAction(record, succeeded: settled)
  }

  /// Clears all drafts belonging to a removed computer.
  public func removeHost(_ hostId: String) {
    offlineHosts.remove(hostId)
    let keys = cards.keys.filter { $0.hostId == hostId }
    for key in keys { discardRecord(key) }
  }

  /// Clears all drafts belonging to deleted sessions on `hostId`.
  public func removeSessions(_ sessionIds: Set<String>, hostId: String) {
    guard !sessionIds.isEmpty else { return }
    let keys = cards.keys.filter { $0.hostId == hostId && sessionIds.contains($0.sessionId) }
    for key in keys { discardRecord(key) }
  }

  /// Clears drafts for task-step sessions removed from `cache` relative to `before`, leaving
  /// archived, regular, active, and temporarily unreadable tasks' sessions intact.
  @discardableResult
  public func removeTaskStepSessionsDeleted(
    in cache: HostCache, since before: [String: SessionSummary], hostId: String
  ) -> Set<String> {
    let deleted = cache.deletedTaskStepSessions(since: before)
    removeSessions(deleted, hostId: hostId)
    return deleted
  }

  /// Settles a locally initiated task deletion on `cache` and clears drafts for the deleted
  /// task-step sessions under `hostId` once the host confirms deletion.
  @discardableResult
  public func settleDeleteTask(
    _ taskId: String, at token: Double, deleted: Bool, in cache: inout HostCache, hostId: String
  ) -> Set<String> {
    let deletedStepIds = cache.deleteTaskSettled(taskId, at: token, deleted: deleted)
    if deleted {
      removeSessions(deletedStepIds, hostId: hostId)
    }
    return deleted ? deletedStepIds : []
  }

  /// Clears all drafts (e.g. when switching server instances).
  public func clearAll() {
    offlineHosts.removeAll()
    for key in Array(cards.keys) { discardRecord(key) }
  }

  // MARK: - Internal Record Operations

  private func touch(_ record: CardRecord) {
    nextTouch += 1
    record.touchOrder = nextTouch
  }

  private func clearTimer(_ record: CardRecord) {
    record.timer?.cancel()
    record.timer = nil
  }

  private func discardRecord(_ key: GenUiDraftKey) {
    guard let record = cards.removeValue(forKey: key) else { return }
    record.removed = true
    record.epoch += 1
    clearTimer(record)
    record.pendingSave = nil
    record.owedSave = false
    record.dirtyKeys.removeAll()
    record.unackedSaves.removeAll()
    record.listeners.removeAll()
  }

  private func evictOverflow(keeping keep: GenUiDraftKey?) {
    guard cards.count > maxTrackedCards else { return }
    // Pass 1: evict oldest detached cards that do not owe a save.
    evictMatching(keeping: keep) { $0.attachedCount == 0 && !$0.hasUnsavedWork }
    guard cards.count > maxTrackedCards else { return }
    // Pass 2: evict oldest detached cards even if owed.
    evictMatching(keeping: keep) { $0.attachedCount == 0 }
    guard cards.count > maxTrackedCards else { return }
    // Pass 3: still cap total entries if many cards stay attached simultaneously.
    evictMatching(keeping: keep) { !$0.hasUnsavedWork }
    guard cards.count > maxTrackedCards else { return }
    evictMatching(keeping: keep) { _ in true }
  }

  private func evictMatching(keeping keep: GenUiDraftKey?, where predicate: (CardRecord) -> Bool) {
    let candidates = cards.values
      .filter { $0.key != keep && predicate($0) }
      .sorted { $0.touchOrder < $1.touchOrder }
    for candidate in candidates {
      guard cards.count > maxTrackedCards else { break }
      discardRecord(candidate.key)
    }
  }

  private func notifyListeners(_ record: CardRecord) {
    let snapshot = record.draftState
    for listener in record.listeners.values {
      listener(snapshot)
    }
  }

  private func armTimer(_ record: CardRecord, preferredSave: GenUiDraftSave?) {
    clearTimer(record)
    let delay = record.delay
    record.timer = scheduler.schedule(after: delay) { [weak self, weak record] in
      guard let self, let record, !record.removed else { return }
      record.timer = nil
      _ = self.dispatchFlush(record, allowOwedWithoutPending: false, preferredSave: preferredSave)
    }
  }

  fileprivate func commitLocalEdit(
    _ record: CardRecord,
    nextState: GenUiState,
    changedKeys: [String]?,
    preferredSave: GenUiDraftSave?
  ) -> GenUiState? {
    guard !record.removed, !record.inTerminalAction, !record.terminalSettled, !record.status.isTerminal else {
      return nil
    }
    if nextState == record.draftState { return nil }

    if let changedKeys {
      for key in changedKeys { record.dirtyKeys.insert(key) }
    } else {
      diffDirtyKeys(from: record.draftState, to: nextState, into: &record.dirtyKeys)
    }

    record.localGeneration += 1
    record.draftState = nextState
    if let preferredSave { record.lastSave = preferredSave }
    touch(record)

    if record.online, (preferredSave ?? record.lastSave) != nil {
      record.pendingSave = PendingSave(state: nextState, generation: record.localGeneration)
      armTimer(record, preferredSave: preferredSave)
    } else {
      clearTimer(record)
      record.pendingSave = nil
      record.owedSave = true
    }

    notifyListeners(record)
    return nextState
  }

  fileprivate func syncSubmittedDraft(
    _ record: CardRecord, submittedState: GenUiState
  ) -> GenUiState? {
    guard !record.removed, !record.inTerminalAction, !record.terminalSettled, !record.status.isTerminal else {
      return nil
    }
    if submittedState == record.draftState {
      return record.draftState
    }
    diffDirtyKeys(from: record.draftState, to: submittedState, into: &record.dirtyKeys)
    record.localGeneration += 1
    record.draftState = submittedState
    touch(record)
    notifyListeners(record)
    return submittedState
  }

  fileprivate func setOnline(_ record: CardRecord, online: Bool, preferredSave: GenUiDraftSave?) {
    guard !record.removed else { return }
    let wasOnline = record.online
    record.online = online
    if let preferredSave { record.lastSave = preferredSave }

    if !online {
      if record.pendingSave != nil {
        clearTimer(record)
        record.pendingSave = nil
        if !record.inTerminalAction && !record.terminalSettled && !record.status.isTerminal {
          record.owedSave = true
        }
      }
      return
    }

    if !wasOnline || (record.owedSave && record.timer == nil && !record.hasInFlightCoveringLatest) {
      if record.owedSave && record.timer == nil && !record.hasInFlightCoveringLatest {
        _ = dispatchFlush(record, allowOwedWithoutPending: true, preferredSave: preferredSave)
      }
    }
  }

  @discardableResult
  fileprivate func dispatchFlush(
    _ record: CardRecord,
    allowOwedWithoutPending: Bool,
    preferredSave: GenUiDraftSave?
  ) -> Task<Void, Never>? {
    clearTimer(record)
    guard !record.removed, !record.inTerminalAction, !record.terminalSettled, !record.status.isTerminal else {
      return nil
    }

    let hadPending = record.pendingSave != nil
    let owedUncovered = allowOwedWithoutPending && record.owedSave && !record.hasInFlightCoveringLatest
    guard hadPending || owedUncovered else {
      return record.inFlightSaves.isEmpty ? nil : record.queueTask
    }

    let handler = preferredSave ?? record.lastSave
    guard let handler, record.online else {
      if hadPending {
        record.pendingSave = nil
        record.owedSave = true
      }
      return record.inFlightSaves.isEmpty ? nil : record.queueTask
    }

    let sendState = record.pendingSave?.state ?? record.draftState
    let sendGen = record.pendingSave?.generation ?? record.localGeneration
    record.pendingSave = nil
    record.lastSave = handler

    nextTaskId += 1
    let taskId = nextTaskId
    let taskEpoch = record.epoch

    // Record synchronously so remounts or remote updates before the task runs see this save.
    record.inFlightSaves.append(
      InFlightSave(
        id: taskId, generation: sendGen, epoch: taskEpoch, started: false, state: sendState))
    record.unackedSaves.append(UnackedSave(generation: sendGen, state: sendState))
    if record.unackedSaves.count > maxUnackedSaves {
      record.unackedSaves.removeFirst(record.unackedSaves.count - maxUnackedSaves)
    }
    touch(record)

    let priorTask = record.queueTask
    let task = Task { @MainActor [weak self, weak record] in
      await priorTask?.value
      guard let self, let record else { return }
      await self.executeSave(
        record: record,
        taskId: taskId,
        taskEpoch: taskEpoch,
        sendGen: sendGen,
        sendState: sendState,
        handler: handler
      )
    }
    record.queueTask = task
    return task
  }

  private func executeSave(
    record: CardRecord,
    taskId: Int,
    taskEpoch: Int,
    sendGen: Int,
    sendState: GenUiState,
    handler: GenUiDraftSave
  ) async {
    defer {
      record.inFlightSaves.removeAll { $0.id == taskId }
      if record.attachedCount == 0 && (record.terminalSettled || record.isClean) {
        cards.removeValue(forKey: record.key)
      }
    }

    guard !record.removed,
      taskEpoch == record.epoch,
      !record.inTerminalAction,
      !record.terminalSettled,
      !record.status.isTerminal
    else {
      removeUnacked(record, generation: sendGen)
      return
    }

    guard record.online else {
      removeUnacked(record, generation: sendGen)
      record.owedSave = true
      return
    }

    if let idx = record.inFlightSaves.firstIndex(where: { $0.id == taskId }) {
      record.inFlightSaves[idx].started = true
    }

    do {
      try await handler(sendState)
      if record.localGeneration == sendGen && record.pendingSave == nil {
        record.owedSave = false
      }
    } catch {
      removeUnacked(record, generation: sendGen)
      if Self.isPermanentSaveFailure(error) {
        record.owedSave = false
        record.pendingSave = nil
        clearTimer(record)
        record.dirtyKeys.removeAll()
      } else if !record.removed,
        !record.inTerminalAction,
        !record.terminalSettled,
        !record.status.isTerminal
      {
        record.owedSave = true
      }
    }
  }

  fileprivate func syncRemote(
    _ record: CardRecord, remoteState: GenUiState, status: GenUiStatus
  ) -> GenUiState? {
    guard !record.removed else { return nil }

    // Never allow a late pre-submit/non-terminal echo to reopen or revert a settled card.
    if record.terminalSettled && !status.isTerminal {
      return nil
    }

    record.status = status
    if status.isTerminal {
      record.terminalSettled = true
      record.epoch += 1
      clearTimer(record)
      record.pendingSave = nil
      record.owedSave = false
      record.dirtyKeys.removeAll()
      record.unackedSaves.removeAll()
      let prevDraftState = record.draftState
      record.lastRemoteState = remoteState
      if remoteState == prevDraftState { return nil }
      record.draftState = remoteState
      notifyListeners(record)
      return remoteState
    }

    if remoteState == record.lastRemoteState {
      return nil
    }

    let prevRemoteState = record.lastRemoteState
    let prevDraftState = record.draftState
    record.lastRemoteState = remoteState

    // 1. Absorb FIFO echoes of our own earlier local saves without clobbering newer edits.
    if let echoIndex = record.unackedSaves.firstIndex(where: { $0.state == remoteState }) {
      let matched = record.unackedSaves[echoIndex]
      record.unackedSaves.removeFirst(echoIndex + 1)
      if matched.generation >= record.localGeneration
        && record.pendingSave == nil
        && !record.owedSave
      {
        record.dirtyKeys.removeAll()
      }
      return nil
    }

    // 2. Genuine external update (e.g. agent patchState or another device).
    let hasUnsyncedLocal =
      record.pendingSave != nil
      || !record.inFlightSaves.isEmpty
      || record.owedSave
      || (!record.dirtyKeys.isEmpty && !record.unackedSaves.isEmpty)

    if !hasUnsyncedLocal {
      record.dirtyKeys.removeAll()
      record.unackedSaves.removeAll()
      record.owedSave = false
      record.draftState = remoteState
      if remoteState == prevDraftState { return nil }
      notifyListeners(record)
      return remoteState
    }

    // Merge remote patch with active local edits: preserve dirty fields whose remote value still
    // matches our previous baseline or an unacked local save, while accepting genuine agent edits.
    var merged = remoteState
    var preservedLocalKey = false
    for key in Array(record.dirtyKeys) {
      let remoteVal = remoteState[key]
      let sameAsPrevRemote = remoteVal == prevRemoteState[key]
      let sameAsOwnSave = record.unackedSaves.contains { $0.state[key] == remoteVal }
      if sameAsPrevRemote || sameAsOwnSave {
        if let localVal = record.draftState[key] {
          merged[key] = localVal
        } else {
          merged.removeValue(forKey: key)
        }
        if merged[key] != remoteVal {
          preservedLocalKey = true
        } else {
          record.dirtyKeys.remove(key)
        }
      } else {
        record.dirtyKeys.remove(key)
      }
    }

    record.draftState = merged

    if !preservedLocalKey && merged == remoteState {
      clearTimer(record)
      record.pendingSave = nil
      record.owedSave = false
      if record.inFlightSaves.isEmpty {
        record.unackedSaves.removeAll()
      }
    } else if let pending = record.pendingSave {
      record.pendingSave = PendingSave(state: merged, generation: pending.generation)
    } else if preservedLocalKey {
      record.localGeneration += 1
      record.owedSave = true
      if record.online, record.lastSave != nil {
        record.pendingSave = PendingSave(state: merged, generation: record.localGeneration)
        armTimer(record, preferredSave: record.lastSave)
      }
    } else if record.inFlightSaves.isEmpty && record.dirtyKeys.isEmpty {
      record.unackedSaves.removeAll()
    }

    if merged == prevDraftState { return nil }
    notifyListeners(record)
    return merged
  }

  fileprivate func beginTerminalAction(_ record: CardRecord) {
    guard !record.removed else { return }
    record.epoch += 1
    clearTimer(record)
    record.pendingSave = nil
    record.inTerminalAction = true
  }

  fileprivate func endTerminalAction(
    _ record: CardRecord, succeeded: Bool, preferredSave: GenUiDraftSave? = nil
  ) {
    guard !record.removed else { return }
    record.inTerminalAction = false
    if let preferredSave { record.lastSave = preferredSave }
    if succeeded {
      record.terminalSettled = true
      record.epoch += 1
      clearTimer(record)
      record.pendingSave = nil
      record.owedSave = false
      record.dirtyKeys.removeAll()
      record.unackedSaves.removeAll()
      if record.attachedCount == 0 {
        cards.removeValue(forKey: record.key)
      }
      return
    }
    if record.terminalSettled || record.status.isTerminal {
      if record.attachedCount == 0 {
        cards.removeValue(forKey: record.key)
      }
      return
    }
    if record.draftState != record.lastRemoteState && !record.hasInFlightCoveringLatest {
      record.owedSave = true
      if record.online && record.timer == nil && (preferredSave ?? record.lastSave) != nil {
        _ = dispatchFlush(record, allowOwedWithoutPending: true, preferredSave: preferredSave)
      }
    } else if record.attachedCount == 0 && record.isClean {
      cards.removeValue(forKey: record.key)
    }
  }

  fileprivate func attach(
    _ record: CardRecord, handleId: Int, listener: GenUiDraftListener?, preferredSave: GenUiDraftSave?
  ) {
    guard !record.removed else { return }
    if cards[record.key] == nil {
      cards[record.key] = record
    }
    record.attachedCount += 1
    if let preferredSave { record.lastSave = preferredSave }
    if let listener { record.listeners[handleId] = listener }
    touch(record)
    if record.online && record.owedSave && record.timer == nil && !record.hasInFlightCoveringLatest {
      _ = dispatchFlush(record, allowOwedWithoutPending: true, preferredSave: preferredSave)
    }
  }

  fileprivate func detach(
    _ record: CardRecord,
    handleId: Int,
    flush: Bool,
    flushOwed: Bool = false,
    preferredSave: GenUiDraftSave?
  ) {
    record.attachedCount = max(0, record.attachedCount - 1)
    record.listeners.removeValue(forKey: handleId)
    guard !record.removed, record.attachedCount == 0 else { return }

    if flush {
      _ = dispatchFlush(record, allowOwedWithoutPending: flushOwed, preferredSave: preferredSave)
    } else {
      clearTimer(record)
      record.pendingSave = nil
    }

    if record.terminalSettled || record.isClean {
      cards.removeValue(forKey: record.key)
    } else {
      evictOverflow(keeping: nil)
    }
  }

  private func removeUnacked(_ record: CardRecord, generation: Int) {
    if let idx = record.unackedSaves.firstIndex(where: { $0.generation == generation }) {
      record.unackedSaves.remove(at: idx)
    }
  }

  private func diffDirtyKeys(from prev: GenUiState, to next: GenUiState, into target: inout Set<String>) {
    for key in prev.keys where prev[key] != next[key] {
      target.insert(key)
    }
    for key in next.keys where prev[key] != next[key] {
      target.insert(key)
    }
  }
}

/// Per-view handle into `GenUiDraftStore` bound to a single card's `GenUiDraftKey`.
@MainActor public final class GenUiDraftSession {
  public let key: GenUiDraftKey
  private unowned let store: GenUiDraftStore
  private let record: GenUiDraftStore.CardRecord
  private let handleId: Int
  private var save: GenUiDraftSave?
  private let listener: GenUiDraftListener?
  private var attached = false

  fileprivate init(
    store: GenUiDraftStore,
    record: GenUiDraftStore.CardRecord,
    handleId: Int,
    save: GenUiDraftSave?,
    onChange: GenUiDraftListener?
  ) {
    self.key = record.key
    self.store = store
    self.record = record
    self.handleId = handleId
    self.save = save
    self.listener = onChange
  }

  /// Whether this card has already settled locally or remotely.
  public var isTerminalSettled: Bool {
    record.terminalSettled || record.status.isTerminal
  }

  /// Returns the latest local/in-flight draft state for this card.
  public func currentDraft() -> GenUiState {
    record.draftState
  }

  /// Updates the host persistence callback used for subsequent saves.
  public func setSave(_ nextSave: GenUiDraftSave?) {
    save = nextSave
    if let nextSave { record.lastSave = nextSave }
  }

  /// Updates connectivity for this card, flushing an owed save once when returning online.
  public func setOnline(_ online: Bool) {
    store.setOnline(record, online: online, preferredSave: save)
  }

  /// Applies a single-field user edit and schedules a debounced save.
  @discardableResult
  public func editField(_ fieldKey: String, value: GenUiValue) -> GenUiState? {
    var next = record.draftState
    next[fieldKey] = value
    return store.commitLocalEdit(record, nextState: next, changedKeys: [fieldKey], preferredSave: save)
  }

  /// Applies a partial state patch (e.g. from an HTML card) and schedules a debounced save.
  @discardableResult
  public func patchState(_ patch: GenUiState) -> GenUiState? {
    guard !patch.isEmpty else { return nil }
    var next = record.draftState
    for (fieldKey, value) in patch { next[fieldKey] = value }
    return store.commitLocalEdit(
      record, nextState: next, changedKeys: Array(patch.keys), preferredSave: save)
  }

  /// Replaces the full draft state (e.g. Reset) and schedules a debounced save.
  @discardableResult
  public func replaceState(_ nextState: GenUiState) -> GenUiState? {
    store.commitLocalEdit(record, nextState: nextState, changedKeys: nil, preferredSave: save)
  }

  /// Syncs a custom submit state (e.g. HTML `submit(action, { state })`) into the draft before
  /// sending the submit RPC, without scheduling a competing debounced save timer.
  @discardableResult
  public func syncSubmittedDraft(_ submittedState: GenUiState) -> GenUiState? {
    store.syncSubmittedDraft(record, submittedState: submittedState)
  }

  /// Prepares a submit snapshot: records any custom `submittedState` into the draft before sending,
  /// cancels pending debounced saves, and returns the exact state to transmit (or `nil` if the card
  /// is already settled or has a terminal action in flight).
  public func prepareSubmit(customState: GenUiState? = nil) -> GenUiState? {
    guard !record.removed, !record.inTerminalAction, !record.terminalSettled, !record.status.isTerminal else {
      return nil
    }
    if let customState {
      _ = store.syncSubmittedDraft(record, submittedState: customState)
    }
    let snapshot = record.draftState
    store.beginTerminalAction(record)
    return snapshot
  }

  /// Reconciles an incoming remote `entry.state` and `entry.status` from the host.
  @discardableResult
  public func syncRemote(_ remoteState: GenUiState, status: GenUiStatus) -> GenUiState? {
    store.syncRemote(record, remoteState: remoteState, status: status)
  }

  /// Immediately sends any pending debounced edit and awaits in-flight saves.
  public func flushIfScheduled() async {
    if let task = store.dispatchFlush(record, allowOwedWithoutPending: false, preferredSave: save) {
      await task.value
    }
  }

  /// Immediately retries any owed save (or pending debounced edit) and awaits completion.
  public func flushIfOwed() async {
    if let task = store.dispatchFlush(record, allowOwedWithoutPending: true, preferredSave: save) {
      await task.value
    }
  }

  /// Cancels pending debounced saves while `submit` or `dismiss` is in flight.
  public func beginTerminalAction() {
    store.beginTerminalAction(record)
  }

  /// Finalizes a `submit` or `dismiss` attempt; locks out trailing saves and stale echoes on success.
  public func endTerminalAction(succeeded: Bool) {
    store.endTerminalAction(record, succeeded: succeeded, preferredSave: save)
  }

  /// Finalizes a `submit` or `dismiss` attempt from its optional RPC error, settling on success or
  /// permanent host rejection while keeping transient failures retryable.
  public func endTerminalAction(error: (any Error)?) {
    let settled: Bool
    if let error {
      settled = GenUiDraftStore.isPermanentSaveFailure(error)
    } else {
      settled = true
    }
    store.endTerminalAction(record, succeeded: settled, preferredSave: save)
  }

  /// Marks this view handle active.
  public func attach() {
    guard !attached else { return }
    attached = true
    store.attach(record, handleId: handleId, listener: listener, preferredSave: save)
  }

  /// Detaches this view handle and flushes pending edits when the last mounted view disappears.
  public func dispose(flush: Bool = true) {
    guard attached else { return }
    attached = false
    store.detach(record, handleId: handleId, flush: flush, preferredSave: save)
  }

  fileprivate func disposeForSwitch() {
    guard attached else { return }
    attached = false
    store.detach(
      record, handleId: handleId, flush: true, flushOwed: true, preferredSave: save)
  }
}

/// Coordinates a view's active `GenUiDraftSession` across card switches (`GenUiDraftKey` changes)
/// without relying on `onAppear` re-firing. Always flushes pending and owed edits on the previous
/// card before attaching the new one, registers a stale-guarded `onChange` listener, and exposes an
/// incrementing binding version so late async completions from a prior card are ignored.
@MainActor public final class GenUiDraftBinding {
  public private(set) var session: GenUiDraftSession?
  public private(set) var bindingVersion = 0

  public nonisolated init() {}

  /// Ensures `session` is open and attached for `key`, switching cards cleanly when `key` changes.
  @discardableResult
  public func bind(
    store: GenUiDraftStore,
    key: GenUiDraftKey,
    initialState: GenUiState,
    status: GenUiStatus,
    delay: Duration = genUiDraftSaveDebounce,
    online: Bool = true,
    save: GenUiDraftSave? = nil,
    onChange: GenUiDraftListener? = nil
  ) -> GenUiDraftSession {
    if let existing = session, existing.key == key {
      existing.setSave(save)
      existing.setOnline(online)
      existing.attach()
      return existing
    }

    if let previous = session {
      previous.disposeForSwitch()
      session = nil
    }

    bindingVersion += 1
    let version = bindingVersion
    let opened = store.open(
      key: key,
      initialState: initialState,
      status: status,
      delay: delay,
      online: online,
      save: save,
      onChange: { [weak self] nextState in
        guard let self, self.bindingVersion == version, self.session?.key == key else { return }
        onChange?(nextState)
      }
    )
    session = opened
    opened.attach()
    return opened
  }

  /// Whether a previously captured `(version, key)` still refers to the currently bound card.
  public func isCurrent(version: Int, key: GenUiDraftKey) -> Bool {
    bindingVersion == version && session?.key == key
  }

  /// Detaches and flushes the currently bound card (e.g. when the view disappears).
  public func unbind(flush: Bool = true) {
    bindingVersion += 1
    session?.dispose(flush: flush)
    session = nil
  }
}
