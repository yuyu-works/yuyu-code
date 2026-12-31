import Foundation
import Observation
import SwiftUI
import YuyuKit

/// One confirmed reply to an individual Inbox message.
struct InboxSentReply: Equatable, Hashable, Identifiable, Sendable {
  let id: UUID
  let text: String
  let at: Double
}

/// Multi-host reactive store for non-blocking `agentInbox` messages, sender grouping, mute/remove
/// actions, and local reply state.
@Observable
@MainActor
final class AgentInboxStore {
  let deferrals = InboxDeferralClock { delay, wake in
    let task = Task { @MainActor in
      do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
      guard !Task.isCancelled else { return }
      wake()
    }
    return { task.cancel() }
  }
  private(set) var state = AgentInboxReducerState() {
    didSet { deferrals.update(state) }
  }
  @ObservationIgnored private var foregroundTask: Task<Void, Never>?

  init() {
    foregroundTask = Task { [weak self] in
      for await _ in NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification) {
        guard let self else { return }
        deferrals.reschedule()
      }
    }
  }

  deinit { foregroundTask?.cancel() }

  /// Per-message or per-sender inline error when an RPC fails.
  private(set) var errors: [String: String] = [:]
  /// A sender can have several open hand-offs. Replies belong to the exact message answered.
  private(set) var sentReplies: [String: [InboxSentReply]] = [:]

  /// Owning app model used to resolve archived sessions and workflow tasks for Inbox visibility.
  @ObservationIgnored weak var app: AppModel?

  /// yuyu: Answering can dismiss the detail page. Keep any unsent note with its original message.
  private var drafts: [InboxDetailRoute: InboxReplyDraft] = [:]
  /// Single-item status actions (`later`, `archive`, `reopen`) currently in flight.
  private var pendingItemActions: [String: UUID] = [:]

  subscript(draft route: InboxDetailRoute) -> InboxReplyDraft {
    get { drafts[route] ?? InboxReplyDraft() }
    set {
      let empty = newValue.text.isEmpty && newValue.suggestion == nil && newValue.selectedOptionId == nil
      drafts[route] = empty ? nil : newValue
    }
  }

  /// Hosts currently syncing `agentInbox.list`, avoiding redundant duplicate calls.
  @ObservationIgnored private var loadingHosts: [String: (request: UUID, generation: Int, task: Task<Void, Never>)] = [:]
  @ObservationIgnored private var lastRemovals: [String: AgentInboxRemoveSenderResult] = [:]

  private func owns(_ host: HostModel) -> Bool {
    guard let app, app.pairedBotHomeHost(host.id) === host else { return false }
    return !host.belongsElsewhere(signedIn: app.account.signedInId.value)
  }

  private func isSessionArchived(hostId: String, sessionId: String) -> Bool {
    app?.host(hostId)?.isArchived(sessionId) ?? false
  }

  private func isTaskArchived(hostId: String, taskId: String) -> Bool {
    app?.host(hostId)?.tasks[taskId]?.archivedAt != nil
  }

  private func taskIdForSession(hostId: String, sessionId: String) -> String? {
    app?.host(hostId)?.summary(sessionId)?.task?.taskId
  }

  // MARK: - Queries

  func openMessages(nowMs: Double = Date.now.timeIntervalSince1970 * 1000) -> [ScopedAgentInboxItem] {
    state.openItems(nowMs: nowMs)
  }

  var unreadOpenMessagesCount: Int {
    state.unreadOpenCount
  }

  /// All visible Inbox rows, one per sender across all computers, newest first.
  func senderThreads() -> [InboxSenderThread] {
    state.senderThreads(
      isSessionArchived: isSessionArchived,
      isTaskArchived: isTaskArchived,
      taskIdForSession: taskIdForSession
    )
  }

  func senderThread(hostId: String, sender: AgentInboxSender) -> InboxSenderThread? {
    state.senderThread(
      hostId: hostId,
      sender: sender,
      isSessionArchived: isSessionArchived,
      isTaskArchived: isTaskArchived,
      taskIdForSession: taskIdForSession
    )
  }

  /// When the newest reply on this thread left this device, in ms of its clock; nil without one.
  func lastReplySentAt(for thread: InboxSenderThread) -> Double? {
    sentReplies["\(thread.hostId)/\(thread.latest.id)"]?.map(\.at).max()
  }

  /// Inbox tab dot: orange when an unmuted hand-off waits, blue when unread, else none.
  var tabDot: InboxTabDot {
    state.tabDot(
      nowMs: deferrals.nowMs,
      isSessionArchived: isSessionArchived,
      isTaskArchived: isTaskArchived,
      taskIdForSession: taskIdForSession
    )
  }

  /// Replies sent by the user after the thread's latest message was created (combines persisted
  /// `done.answer` text or picked option with any in-session follow-up replies).
  func replies(for thread: InboxSenderThread) -> [String] {
    var out: [String] = []
    if let text = thread.latest.replyText(for: thread.latest.done?.answer) { out.append(text) }
    let local = (sentReplies["\(thread.hostId)/\(thread.latest.id)"] ?? []).map(\.text)
    for text in local where out.last != text {
      out.append(text)
    }
    return out
  }

  func item(hostId: String, itemId: String) -> ScopedAgentInboxItem? {
    state.items["\(hostId)/\(itemId)"]
  }

  func error(for scopedId: String) -> String? {
    errors[scopedId]
  }

  /// Drops a message's error once it no longer holds, as when its computer is back.
  func forgetError(for scopedId: String) {
    errors[scopedId] = nil
  }

  // MARK: - Sync & Live Events

  func applyEvent(hostId: String, event: AgentInboxChangedEvent) {
    let batch = event.allRead == true ? state.notificationsForMarkAllRead(hostId: hostId, through: .now) : nil
    let readWholeHost = state.applyEvent(hostId: hostId, event: event)
    if let item = event.item, !item.unread {
      Task { await NotificationsModel.shared.clearMessageNotifications(hostId: hostId, sessionId: item.sessionId) }
    } else if readWholeHost, let batch {
      Task { await NotificationsModel.shared.clearMessageNotifications(hostId: hostId, matching: batch) }
    }
    // Sender removal emits removedId for each message. Keep drafts through Undo until unpairing.
    if let itemId = event.removedId {
      sentReplies["\(hostId)/\(itemId)"] = nil
    }
  }

  func clearPendingReads(hostId: String) {
    loadingHosts.removeValue(forKey: hostId)?.task.cancel()
    state.clearPendingReads(hostId: hostId)
  }

  func removeHost(_ hostId: String) {
    loadingHosts.removeValue(forKey: hostId)?.task.cancel()
    lastRemovals = lastRemovals.filter { !$0.key.hasPrefix("\(hostId)/") }
    state.removeHost(hostId)
    pendingItemActions = pendingItemActions.filter { !$0.key.hasPrefix("\(hostId)/") }
    errors = errors.filter { !$0.key.hasPrefix("\(hostId)/") }
    sentReplies = sentReplies.filter { !$0.key.hasPrefix("\(hostId)/") }
    drafts = drafts.filter { route, _ in
      guard case .message(let owner, _, _) = route else { return false }
      return owner != hostId
    }
  }

  /// A quiet resume can reconnect without a full reload.
  func refreshDeferredReads(on host: HostModel) {
    guard state.hasDeferredReads(hostId: host.id) else { return }
    _ = requestRefresh(on: host)
  }

  /// Overview, Inbox and reconnects all need the same full list, including finished messages.
  func refresh(hosts: [HostModel]) async {
    let reads = hosts.compactMap { requestRefresh(on: $0) }
    for read in reads { await read.value }
  }

  /// Closing the view that started a shared request must not cancel a reconnect waiting on it.
  private func requestRefresh(on host: HostModel) -> Task<Void, Never>? {
    let id = host.id
    guard owns(host), host.state.isConnected else { return nil }
    if let loading = loadingHosts[id] {
      if loading.generation == host.welcomeGeneration { return loading.task }
      loading.task.cancel()
    }
    let request = UUID()
    let task = Task { await refresh(host: host, request: request) }
    loadingHosts[id] = (request, host.welcomeGeneration, task)
    return task
  }

  private func refresh(host: HostModel, request: UUID) async {
    let id = host.id
    defer {
      if loadingHosts[id]?.request == request { loadingHosts[id] = nil }
    }
    while !Task.isCancelled, loadingHosts[id]?.request == request, owns(host), host.state.isConnected {
      let generation = host.welcomeGeneration
      loadingHosts[id]?.generation = generation
      let start = state
      let response = try? await host.client.agentInboxListResponse(status: .all, finished: true)
      guard !Task.isCancelled, loadingHosts[id]?.request == request, owns(host), host.state.isConnected else { return }
      if host.welcomeGeneration != generation { continue }
      guard let response else { return }
      state.applyRefresh(hostId: id, response: response, since: start)
      // Never replay a batch. Only the original unread versions confirmed by this list qualify.
      for item in state.takeDeferredReads(hostId: id) { sendRead(host: host, item: item, unread: false) }
      return
    }
  }

  // MARK: - Read State Actions

  func markAllReadHosts(in threads: [InboxSenderThread]) -> [HostModel] {
    guard let app, !app.lock.locked else { return [] }
    let unread = Set(threads.compactMap { thread in
      thread.latest.unread || thread.earlier.contains(where: \.unread) ? thread.hostId : nil
    })
    return app.hosts.filter { host in
      unread.contains(host.id) && host.state.isConnected && owns(host) && state.pendingMarkAllRead(hostId: host.id) == nil
    }
  }

  func cancelMarkAllRead(hostId: String) {
    state.cancelMarkAllRead(hostId: hostId)
  }

  func markAllReadAnswered(hostId: String, mark: UUID) {
    guard state.pendingMarkAllRead(hostId: hostId) == mark else { return }
    state.markAllReadAnswered(hostId: hostId, mark: mark)
  }

  func markAllRead() {
    guard let app else { return }
    let owner = app.account.pairingAccount
    let through = Date.now
    for host in markAllReadHosts(in: senderThreads()) {
      let id = host.id
      let generation = host.welcomeGeneration
      let batch = state.notificationsForMarkAllRead(hostId: id, through: through)
      guard let token = state.beginMarkAllRead(hostId: id) else { continue }
      Task { @MainActor in
        @MainActor func current() -> Bool {
          owner.isCurrent && app.account.pairingAccount === owner && owns(host) && host.state.isConnected
            && host.welcomeGeneration == generation && state.pendingMarkAllRead(hostId: id) == token
        }
        var result: (count: Int, marked: Bool)?
        if !app.lock.locked && current() { result = try? await host.client.agentInboxMarkAllRead(mark: token) }
        guard current() else {
          if state.pendingMarkAllRead(hostId: id) == token { state.cancelMarkAllRead(hostId: id) }
          return
        }
        if state.finishMarkAllRead(hostId: id, token: token, count: result?.count, marked: result?.marked == true) {
          await NotificationsModel.shared.clearMessageNotifications(hostId: id, matching: batch)
        }
      }
    }
  }

  private func retryRead(after error: any Error) -> Bool {
    guard let failure = error as? HostRequestError else { return error is URLError || error is CancellationError }
    return failure.isConnectionLost || failure.code == "timeout"
  }

  func markRead(host: HostModel, item: AgentInboxItem, unread: Bool = false) {
    let snapshot = ScopedAgentInboxItem(hostId: host.id, item: item)
    guard owns(host), item.unread != unread, state.items[snapshot.id] == snapshot else { return }
    errors[snapshot.id] = nil
    if unread {
      guard host.state.isConnected else {
        errors[snapshot.id] = host.words(for: HostRequestError(code: "offline", message: ""))
        return
      }
      var changed = item
      changed.unread = true
      state.finishRead(ScopedAgentInboxItem(hostId: host.id, item: changed))
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: changed))
    } else {
      state.markRead(snapshot)
    }
    sendRead(host: host, item: item, unread: unread)
  }

  private func sendRead(host: HostModel, item: AgentInboxItem, unread: Bool) {
    let snapshot = ScopedAgentInboxItem(hostId: host.id, item: item)
    guard host.state.isConnected else {
      state.deferRead(snapshot)
      return
    }
    let generation = host.welcomeGeneration
    let token = state.pendingReadToken(for: snapshot)
    var optimistic = item
    optimistic.unread = unread
    @MainActor func current() -> Bool {
      owns(host) && state.items[snapshot.id]?.item == optimistic
        && (unread || (token != nil && state.pendingReadToken(for: snapshot) == token))
    }
    Task { @MainActor in
      guard current() else { return }
      do {
        guard host.state.isConnected, host.welcomeGeneration == generation else { throw CancellationError() }
        let updated = try await host.client.agentInboxMarkRead(id: item.id, unread: unread)
        guard current(), updated.id == item.id else { return }
        guard host.welcomeGeneration == generation else { throw CancellationError() }
        state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: updated))
        if !unread {
          await NotificationsModel.shared.clearMessageNotifications(hostId: host.id, sessionId: item.sessionId)
        }
      } catch {
        guard current() else { return }
        if let err = error as? HostRequestError, err.isUnsupportedMethod || err.code == "not_found" {
          state.finishRead(snapshot)
          return
        }
        if unread {
          state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: item))
        } else if retryRead(after: error) || host.welcomeGeneration != generation {
          state.deferRead(snapshot)
          if host.welcomeGeneration != generation { refreshDeferredReads(on: host) }
          return
        } else if !state.restoreUnread(snapshot) {
          return
        }
        errors[snapshot.id] = host.words(for: error)
      }
    }
  }

  /// Marks every visible unread message of a sender as read, or marks its newest visible message unread.
  func markSenderRead(host: HostModel, sender: AgentInboxSender, unread: Bool = false) {
    guard let thread = senderThread(hostId: host.id, sender: sender) else { return }
    if unread {
      markRead(host: host, item: thread.latest, unread: true)
      return
    }
    for item in thread.allItems where item.unread {
      markRead(host: host, item: item, unread: false)
    }
  }

  // MARK: - Sender Actions (Mute / Remove / Restore)

  @discardableResult
  func setMuted(host: HostModel, sender: AgentInboxSender, muted: Bool) async -> Bool {
    let key = ScopedInboxSender(hostId: host.id, sender: sender).id
    errors[key] = nil
    guard owns(host), state.supportsSenderActions(on: host.id) else { return false }
    let previous = state.isMuted(hostId: host.id, sender: sender)
    guard previous != muted else { return true }
    state.setMuted(hostId: host.id, sender: sender, muted: muted)
    guard host.state.isConnected else {
      state.setMuted(hostId: host.id, sender: sender, muted: previous)
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
      return false
    }
    do {
      let updated = try await host.client.agentInboxMute(sender: sender, muted: muted)
      guard owns(host) else { return false }
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(muted: updated))
      return true
    } catch {
      guard owns(host) else { return false }
      state.setMuted(hostId: host.id, sender: sender, muted: previous)
      errors[key] = host.words(for: error)
      return false
    }
  }

  /// Only the messages shown for this sender can be removed from this view.
  func removeSender(host: HostModel, thread: InboxSenderThread) async -> AgentInboxRemoveSenderResult? {
    let sender = thread.sender
    let key = thread.id
    errors[key] = nil
    guard owns(host), host.id == thread.hostId, app?.lock.locked == false,
      let current = senderThread(hostId: host.id, sender: sender), current.supportsSenderActions,
      current.allItems.map(\.answerTarget) == thread.allItems.map(\.answerTarget),
      !current.allItems.contains(where: { isSending(hostId: host.id, itemId: $0.id) })
    else { return nil }
    lastRemovals[key] = nil
    let snapshot = state.removeSender(hostId: host.id, sender: sender)
    guard host.state.isConnected else {
      state.restoreItems(hostId: host.id, items: snapshot)
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
      return nil
    }
    do {
      let result = try await host.client.agentInboxRemoveSender(sender)
      guard owns(host) else { return nil }
      let removed = Set(result.removedIds)
      state.restoreItems(hostId: host.id, items: snapshot.filter { !removed.contains($0.id) })
      guard !removed.isEmpty else { return nil }
      lastRemovals[key] = result
      return result
    } catch {
      guard owns(host) else { return nil }
      state.restoreItems(hostId: host.id, items: snapshot)
      errors[key] = host.words(for: error)
      return nil
    }
  }

  /// Restores a recently removed sender's messages (Undo action).
  @discardableResult
  func restoreSender(
    host: HostModel, sender: AgentInboxSender, removal: AgentInboxRemoveSenderResult
  ) async -> Bool {
    let key = ScopedInboxSender(hostId: host.id, sender: sender).id
    errors[key] = nil
    // Restore only after confirmation. A failed Undo must never remove a newer message.
    guard owns(host), app?.lock.locked == false, state.supportsSenderActions(on: host.id),
      lastRemovals[key] == removal, host.clock.local(removal.undoUntil) > Date.now.timeIntervalSince1970 * 1000
    else { return false }
    lastRemovals[key] = nil
    guard host.state.isConnected else {
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
      return false
    }
    do {
      let restored = try await host.client.agentInboxRestoreSender(sender)
      guard owns(host) else { return false }
      let removed = Set(removal.removedIds)
      let matching = restored.filter { removed.contains($0.id) && $0.resolvedSender == sender }
      state.restoreItems(hostId: host.id, items: matching)
      return !matching.isEmpty
    } catch {
      guard owns(host) else { return false }
      errors[key] = host.words(for: error)
      return false
    }
  }

  // MARK: - Reply & Message Actions

  func isSending(hostId: String, itemId: String) -> Bool {
    state.isSending(hostId: hostId, itemId: itemId) || pendingItemActions["\(hostId)/\(itemId)"] != nil
  }

  /// Defers an open message for an hour (`agentInbox.later`), leaving any unsent draft intact.
  @discardableResult
  func later(host: HostModel, item: AgentInboxItem) async -> Bool {
    await updateSingleItem(host: host, item: item, expectedStatus: .open, clearNotifications: true) { previous in
      var optimistic = previous
      optimistic.unread = false
      optimistic.laterAt = Date.now.timeIntervalSince1970 * 1000 + 60 * 60_000
      return optimistic
    } request: {
      try await host.client.agentInboxLater(id: item.id)
    }
  }

  /// Archives a single open message (`agentInbox.archive`), leaving any unsent draft intact.
  @discardableResult
  func archive(host: HostModel, item: AgentInboxItem) async -> Bool {
    await updateSingleItem(
      host: host, item: item, expectedStatus: .open, clearNotifications: true, requireArchivedResult: true
    ) { previous in
      var optimistic = previous
      optimistic.status = .done
      optimistic.unread = false
      optimistic.laterAt = nil
      optimistic.done = AgentInboxDone(
        answer: .archive,
        at: Date.now.timeIntervalSince1970 * 1000,
        label: "Archived",
        outcome: ["Archived"],
        artifacts: previous.artifacts?.isEmpty == false ? previous.artifacts : nil
      )
      return optimistic
    } request: {
      try await host.client.agentInboxArchive(id: item.id)
    }
  }

  /// Reopens a completed message back to open status (`agentInbox.reopen`), leaving drafts intact.
  @discardableResult
  func reopen(host: HostModel, item: AgentInboxItem) async -> Bool {
    await updateSingleItem(host: host, item: item, expectedStatus: .done, clearNotifications: false) { previous in
      var optimistic = previous
      optimistic.status = .open
      optimistic.done = nil
      optimistic.laterAt = nil
      return optimistic
    } request: {
      try await host.client.agentInboxReopen(id: item.id)
    }
  }

  private func updateSingleItem(
    host: HostModel,
    item: AgentInboxItem,
    expectedStatus: AgentInboxStatus,
    clearNotifications: Bool,
    requireArchivedResult: Bool = false,
    makeOptimistic: (AgentInboxItem) -> AgentInboxItem,
    request: @MainActor () async throws -> AgentInboxItem
  ) async -> Bool {
    let key = "\(host.id)/\(item.id)"
    errors[key] = nil
    guard owns(host), app?.lock.locked == false, !isSending(hostId: host.id, itemId: item.id),
      let previous = state.items[key]?.item, previous.id == item.id,
      previous.status == expectedStatus, previous.answerTarget == item.answerTarget,
      previous.autoArchiveSummary != true, !isArchived(previous, on: host)
    else { return false }
    guard host.state.isConnected else {
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
        ?? String(localized: "Computer is offline")
      return false
    }
    let token = UUID()
    pendingItemActions[key] = token
    defer {
      if pendingItemActions[key] == token { pendingItemActions[key] = nil }
    }
    let optimistic = makeOptimistic(previous)
    state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: optimistic))
    do {
      let updated = try await request()
      guard owns(host) else { return false }
      guard updated.id == item.id else {
        _ = state.replaceItem(hostId: host.id, expected: optimistic, with: previous)
        return false
      }
      if !state.replaceItem(hostId: host.id, expected: optimistic, with: updated) {
        _ = state.replaceItem(hostId: host.id, expected: previous, with: updated)
      }
      if requireArchivedResult, updated.status != .done || (updated.done != nil && !updated.isArchivedInInbox) {
        return false
      }
      if clearNotifications {
        await NotificationsModel.shared.clearMessageNotifications(hostId: host.id, sessionId: item.sessionId)
      }
      return true
    } catch {
      guard owns(host) else { return false }
      _ = state.replaceItem(hostId: host.id, expected: optimistic, with: previous)
      errors[key] = host.words(for: error)
      if let err = error as? HostRequestError, err.answeredAlready || err.code == "not_found" {
        await refresh(hosts: [host])
      }
      return false
    }
  }

  private func beginReply(host: HostModel, item: AgentInboxItem, draft: InboxReplyDraft) -> UUID? {
    guard owns(host), app?.lock.locked == false, !isArchived(item, on: host),
      !isSending(hostId: host.id, itemId: item.id),
      self[draft: .message(hostId: host.id, itemId: item.id)] == draft
    else { return nil }
    let key = "\(host.id)/\(item.id)"
    guard host.state.isConnected else {
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
        ?? String(localized: "Computer is offline")
      return nil
    }
    guard let token = state.beginReply(hostId: host.id, item: item) else { return nil }
    errors[key] = nil
    return token
  }

  /// A reply to an open item may consist of just the selected option. A follow-up to a
  /// completed message is an ordinary text prompt. Restoring an archived session is explicit.
  @discardableResult
  func sendReply(
    host: HostModel,
    thread: InboxSenderThread,
    draft: InboxReplyDraft
  ) async -> Bool {
    let item = thread.latest
    let trimmed = draft.reply.trimmingCharacters(in: .whitespacesAndNewlines)
    let answer = AgentInboxAnswer.reply(
      option: draft.activeOption(for: item)?.id, text: trimmed.isEmpty ? nil : trimmed)
    guard thread.hostId == host.id, let text = item.replyText(for: answer) else { return false }
    let key = "\(host.id)/\(item.id)"
    let entry = InboxSentReply(id: UUID(), text: text, at: Date.now.timeIntervalSince1970 * 1000)
    if item.status == .open {
      guard await self.answer(host: host, item: item, answer: answer, draft: draft), owns(host) else { return false }
      sentReplies[key, default: []].append(entry)
      return true
    }
    guard !trimmed.isEmpty, let token = beginReply(host: host, item: item, draft: draft) else { return false }
    defer { state.finishReply(hostId: host.id, itemId: item.id, token: token) }
    do {
      _ = try await host.client.queue(item.sessionId, content: [.text(trimmed)], requestId: entry.id.uuidString)
      guard owns(host), state.isCurrentReply(hostId: host.id, itemId: item.id, token: token),
        state.items[key]?.item.answerTarget == item.answerTarget
      else { return false }
      sentReplies[key, default: []].append(entry)
      self[draft: .message(hostId: host.id, itemId: item.id)].didSend(answer, snapshot: draft)
      return true
    } catch {
      guard owns(host), state.isCurrentReply(hostId: host.id, itemId: item.id, token: token) else { return false }
      errors[key] = host.words(for: error)
      return false
    }
  }

  func isArchived(_ item: AgentInboxItem, on host: HostModel) -> Bool {
    let summary = host.summary(item.sessionId)
    let taskId = item.taskId ?? summary?.task?.taskId
    return item.isArchivedInInbox || InboxArchiveState.isSessionArchived(summary: summary, item: item)
      || host.isArchived(item.sessionId) || host.archivedProject(for: summary) != nil
      || taskId.flatMap { host.tasks[$0]?.archivedAt } != nil
  }

  /// Submits an answer immediately (no 1.2s undo hold on mobile). Returns true on success.
  @discardableResult
  func answer(
    host: HostModel,
    item: AgentInboxItem,
    answer: AgentInboxAnswer,
    draft: InboxReplyDraft,
    label: String? = nil
  ) async -> Bool {
    let key = "\(host.id)/\(item.id)"
    guard let previous = state.items[key]?.item, previous.status == .open,
      let token = beginReply(host: host, item: item, draft: draft)
    else { return false }
    defer { state.finishReply(hostId: host.id, itemId: item.id, token: token) }
    // Keep the review drawer on this question until a host event or the RPC confirms completion.
    do {
      let updated = try await host.client.agentInboxAnswer(id: item.id, answer: answer, label: label)
      guard owns(host),
        state.settleAnswer(hostId: host.id, token: token, submitted: previous, answer: answer, result: updated)
      else { return false }
      self[draft: .message(hostId: host.id, itemId: item.id)].didSend(answer, snapshot: draft)
      await NotificationsModel.shared.clearMessageNotifications(hostId: host.id, sessionId: item.sessionId)
      return true
    } catch {
      guard owns(host), state.isCurrentReply(hostId: host.id, itemId: item.id, token: token),
        state.items[key]?.item.answerTarget == item.answerTarget
      else { return false }
      errors[key] = host.words(for: error)
      if let err = error as? HostRequestError, err.answeredAlready || err.code == "not_found" {
        await refresh(hosts: [host])
      }
      return false
    }
  }

  #if DEBUG
    func seedSentReplyForGallery(hostId: String, sender: AgentInboxSender, text: String, at: Double) {
      guard let thread = senderThread(hostId: hostId, sender: sender) else { return }
      let key = "\(hostId)/\(thread.latest.id)"
      sentReplies[key] = [InboxSentReply(id: UUID(), text: text, at: at)]
    }
  #endif
}
