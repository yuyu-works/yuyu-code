import Observation
import SwiftUI
import YuyuKit

/// A task as its page shows it: the full view read from the host, kept current by `task.changed`
/// and read again after a reconnect or a return to the foreground; its step sessions read into
/// the host's lists, which leave them out.
@Observable
final class TaskPageModel {
  let host: HostModel
  let taskId: String
  private(set) var view: TaskView? {
    didSet { host.workflowSnapshots[taskId] = view }
  }
  /// Why the view could not be read, until a later read works.
  private(set) var failure: String?
  /// The host removed the task while the page showed it.
  private(set) var removed = false
  /// A request that answers with the task's view is on its way.
  private(set) var busy = false
  var actionError: String?

  init(host: HostModel, taskId: String) {
    self.host = host
    self.taskId = taskId
    view = host.workflowSnapshots[taskId]
  }

  /// The task's row, which the list keeps current, else the view's.
  var summary: TaskSummary? { removed ? nil : host.tasks[taskId] ?? view?.summary }

  func applyStepResponse(_ next: TaskView) {
    guard !removed, next.id == taskId, (view?.updatedAt ?? 0) <= next.updatedAt,
      (summary?.updatedAt ?? 0) <= next.updatedAt
    else { return }
    view = next
    host.applyTaskSummary(next.summary)
  }

  /// Reads the task, then follows its events and the connection while the page shows.
  func start() async {
    let events = host.events()
    let updates = host.updates()
    let retries = TaskViewRetryLoop()
    defer { retries.cancel() }
    await read()
    triggerMissingViewRetry(retries)
    async let changes: Void = follow(events, retries: retries)
    async let connection: Void = follow(updates, retries: retries)
    _ = await (changes, connection)
  }

  private func triggerMissingViewRetry(_ retries: TaskViewRetryLoop) {
    guard !removed, view == nil else {
      retries.cancel()
      return
    }
    guard host.state.isConnected else { return }
    retries.triggerIfNeeded(
      needsRetry: { [weak self] in
        guard let self else { return false }
        return !self.removed && self.view == nil
      },
      isConnected: { [weak self] in
        self?.host.state.isConnected == true
      },
      read: { [weak self] in
        await self?.read()
      })
  }

  private func follow(_ events: AsyncStream<JSONValue>, retries: TaskViewRetryLoop) async {
    for await json in events {
      receive(json)
      if removed || view != nil { retries.cancel() }
    }
  }

  private func follow(_ updates: AsyncStream<HostUpdate>, retries: TaskViewRetryLoop) async {
    for await update in updates {
      switch update {
      case .connected, .resumed, .foreground:
        retries.cancel()
        await read()
        triggerMissingViewRetry(retries)
      case .event: break
      }
    }
  }

  func read() async {
    guard !removed, host.state.isConnected else { return }
    do {
      let next = try await host.client.task(taskId)
      guard !removed else { return }
      view = next
      failure = nil
      await host.loadTaskSessions(taskId)
    } catch let error as HostRequestError where error.code == "not_found" {
      markRemoved()
    } catch {
      if view == nil { failure = error.localizedDescription }
    }
  }

  private func markRemoved() {
    // Keep the removed page under the worktree drawer until its receipt has been read.
    actionError = nil
    view = nil
    removed = true
  }

  private func receive(_ json: JSONValue) {
    guard !removed else { return }
    switch json["type"]?.stringValue {
    case "task.changed":
      guard let next = try? (json["task"] ?? .null).decode(as: TaskView.self), next.id == taskId else { return }
      let started = Set(next.rounds.compactMap(\.sessionId)).subtracting(view?.rounds.compactMap(\.sessionId) ?? [])
      view = next
      // A step that started has a session the lists do not have yet.
      if !started.isEmpty { Task { await host.loadTaskSessions(taskId) } }
    case "task.removed":
      if json["taskId"]?.stringValue == taskId { markRemoved() }
    default: break
    }
  }

  /// Runs a request that answers with the task's view and shows that view; false when it failed,
  /// with why in `actionError`.
  @discardableResult
  func run(_ request: @escaping (HostClient) async throws -> TaskView) async -> Bool {
    guard host.state.isConnected else { return false }
    busy = true
    defer { busy = false }
    do {
      let next = try await request(host.client)
      guard !removed else { return false }
      view = next
      host.applyTaskSummary(next.summary)
      return true
    } catch {
      actionError = host.words(for: error)
      return false
    }
  }

  func update(
    title: String? = nil,
    pinned: Bool? = nil,
    pinScope: PinScope? = nil,
    archived: Bool? = nil,
    unread: Bool? = nil
  ) async {
    let id = taskId
    let supportsSidebar = host.supportsSidebarPins
    await run {
      try await $0.updateTask(
        id, title: title, pinned: pinned, pinScope: pinScope, archived: archived, unread: unread,
        sidebarPins: supportsSidebar)
    }
  }

  /// Deletes an ended task with its steps' sessions; true once it is gone.
  func delete() async -> Bool {
    do {
      try await host.client.deleteTask(taskId)
      removed = true
      return true
    } catch {
      actionError = host.words(for: error)
      return false
    }
  }

  /// The question about removing a worktree the ended task left on disk.
  func removal(of kept: TaskKeptWorktree, done: @escaping (String) -> Void) -> WorktreeQuestion {
    let (host, id) = (host, taskId)
    return WorktreeQuestion(
      title: Text("Delete the worktree of \(kept.branch)?"), path: kept.path, branch: nil,
      base: view?.branch, host: host,
      removal: WorktreeRemoval {
        try await host.client.inspectTaskWorktree(taskId: id, lane: kept.lane)
      } remove: { [weak self] shown in
        let listed = host.tasks[id] != nil
        let result = try await host.client.removeTaskWorktree(taskId: id, lane: kept.lane, inspected: shown)
        let gone = self?.removed == true || (listed && host.tasks[id] == nil)
        if let next = result.currentTask(removedLocally: gone) {
          self?.view = next
        } else {
          if result.taskRemoved == true && !gone { host.applyTaskRemoval(id) }
          self?.markRemoved()
        }
        let left = result.kept ?? []
        // Only close the worktree's terminals after the host confirms the worktree was removed.
        if left.isEmpty {
          await host.endTerminals(in: kept.path)
        }
        return WorktreeRemoved(
          text: left.isEmpty
            ? String(localized: "Removed the worktree of \(kept.branch)")
            : String(localized: "Part of the worktree of \(kept.branch) was kept"),
          kept: TaskWords.holds(left), saved: result.saved ?? [])
      } createBranch: { path, name in
        _ = try await host.client.gitSwitchBranch(path, branch: name, create: true)
      }, done: done)
  }

  /// Who does a step for this task only; nil goes back to Auto.
  func pin(_ stepId: String, _ pick: StepPick?) async -> Bool {
    let id = taskId
    return await run { try await $0.pinStep(taskId: id, stepId: stepId, pick: pick) }
  }

  @discardableResult
  func stepChanged(_ current: TaskView? = nil) async -> Bool {
    guard !removed, view != nil else { return false }
    let generation = host.welcomeGeneration
    do {
      let next: TaskView
      if let current { next = current } else { next = try await host.client.task(taskId) }
      guard !Task.isCancelled, !removed, generation == host.welcomeGeneration, next.id == taskId else { return false }
      applyStepResponse(next)
      actionError = String(localized: "This step has changed")
    } catch {
      guard !Task.isCancelled, !removed, generation == host.welcomeGeneration else { return false }
      if (error as? HostRequestError)?.code == "not_found" {
        markRemoved()
      } else {
        actionError = host.words(for: error)
      }
    }
    return false
  }

  /// Answers the step `need` waits at; false when nothing went, with why in `actionError`.
  @discardableResult
  private func settle(
    _ matches: (TaskNeed) -> Bool, expected: TaskView? = nil, _ request: @escaping (HostClient) async throws -> TaskView
  ) async -> Bool {
    // A second tap comes after the step stopped waiting, or finds its answer on the way.
    guard !removed, let shown = view else { return false }
    guard let need = TaskDock.needs(shown).first(where: matches) else { return await stepChanged() }
    let result = await host.send(
      taskId, host.stepKey(taskId, need), expected: expected ?? shown,
      onRefresh: { next in
        if let next { self.applyStepResponse(next) } else { self.markRemoved() }
      }, request)
    guard !removed else { return false }
    switch result {
    case .sent(let next):
      view = next
      return true
    case .handled(let next):
      return await stepChanged(next)
    case .failed(let words):
      actionError = words
    case .ignored: break
    }
    return false
  }

  @discardableResult
  func review(_ roundId: String, approve: Bool, note: String?) async -> Bool {
    if approve {
      guard await AppLock.mayAllow() else { return false }
      if let view,
        !view.needs.contains(where: {
          if case .review(_, let openRoundId) = $0 { return openRoundId == roundId }
          return false
        })
      {
        return await stepChanged()
      }
    }
    let id = taskId
    return await settle({ if case .review(_, roundId) = $0 { true } else { false } }) {
      try await $0.reviewRound(taskId: id, roundId: roundId, approve: approve, note: note)
    }
  }

  @discardableResult
  func answer(_ roundId: String, outcome: String, note: String?) async -> Bool {
    guard await AppLock.mayAllow() else { return false }
    if let view,
      !view.needs.contains(where: {
        if case .person(_, let openRoundId) = $0 { return openRoundId == roundId }
        return false
      })
    {
      return await stepChanged()
    }
    let id = taskId
    return await settle({ if case .person(_, roundId) = $0 { true } else { false } }) {
      try await $0.answerStep(taskId: id, roundId: roundId, outcome: outcome, note: note)
    }
  }

  @discardableResult
  func retry(_ stepId: String, need: TaskNeed, shown: TaskView, draft: String) async -> Bool {
    let id = taskId
    guard stepId == need.stepId, let current = view else { return false }
    guard current.matchesRetry(shown, need) else { return await stepChanged() }
    guard (host.taskDrafts[host.stepKey(id, need)] ?? "") == draft else { return false }
    return await settle({ $0 == need }, expected: shown) { [self] client in
      guard view?.matchesRetry(shown, need) == true else { throw StaleTaskAnswer() }
      return try await client.retryStep(taskId: id, stepId: stepId, note: draft.noteValue)
    }
  }

  /// Runs `recovery` for the need it was offered on, named by its key.
  @discardableResult
  func recover(_ recovery: TaskRecovery, _ need: TaskNeed, note: String?) async -> Bool {
    let id = taskId
    guard need.recovery(hostVersion: host.info.version) == recovery, await AppLock.mayAllow() else { return false }
    return await settle({ $0 == need }) { client in
      switch (recovery, need) {
      case (.extendRounds, _), (.extendMinutes, _):
        return try await client.extendCircuitBreaker(taskId: id, by: recovery, note: note)
      // The computer's request takes no note; its Retry does the same thing and takes one.
      case (.allowSendBack, .stuck(let step, _, _, _)):
        return note == nil
          ? try await client.extendSendBackLimit(taskId: id, stepId: step)
          : try await client.retryStep(taskId: id, stepId: step, note: note)
      default:
        return try await client.task(id)
      }
    }
  }

  func addNote(_ text: String, requestId: String) async throws {
    busy = true
    defer { busy = false }
    let next = try await host.client.addTaskNote(taskId, text: text, requestId: requestId)
    if !removed { view = next }
  }
}

extension String {
  /// The text a note field holds, or nil when it holds only spaces.
  var noteValue: String? {
    let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
}
