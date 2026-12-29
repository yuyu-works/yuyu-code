import Foundation
import Observation
import SwiftUI
import YuyuKit

/// Outcome tone for completed rows on the Done tab.
enum InboxDoneOutcomeTone: Hashable, Sendable {
  case ok
  case danger
  case info
  case mute
}

/// Locally recorded completion of a blocking (`Needs you`) item answered during this app session
/// so the Done tab immediately shows answered permissions, questions, plans, and decisions alongside
/// host-persisted `agentInbox` completed items.
struct DoneBlockingRecord: Identifiable, Hashable, Sendable {
  let id: String
  let hostId: String
  let sessionId: String?
  let taskId: String?
  let botId: String?
  let agentId: String?
  let agentName: String
  let title: String
  let taskTitle: String
  let projectName: String
  let branch: String?
  let context: String?
  let tagLabel: String
  let tagTone: AgentInboxTone
  let outcomeLabel: String
  let outcomeTone: InboxDoneOutcomeTone
  let answeredAt: Double
}

/// Unified entry displayed on the Done tab: either a host-persisted `AgentInboxItem` (`status == .done`)
/// or a locally answered blocking request (`DoneBlockingRecord`).
enum InboxDoneEntry: Identifiable, Hashable {
  case message(ScopedAgentInboxItem)
  case blocking(DoneBlockingRecord)

  var id: String {
    switch self {
    case .message(let scoped): "msg:\(scoped.id)"
    case .blocking(let record): "blk:\(record.id)"
    }
  }

  var hostId: String {
    switch self {
    case .message(let scoped): scoped.hostId
    case .blocking(let record): record.hostId
    }
  }

  var doneAt: Double {
    switch self {
    case .message(let scoped): scoped.item.doneAt
    case .blocking(let record): record.answeredAt
    }
  }
}

/// One reply sent by the user from the Inbox detail page, shown under the message until a newer
/// message arrives from that sender.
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
  private(set) var state = AgentInboxReducerState()
  /// Blocking items answered during this app session, retained for legacy compatibility.
  private(set) var doneBlocking: [DoneBlockingRecord] = []
  /// Per-message or per-sender inline error when an RPC fails.
  private(set) var errors: [String: String] = [:]
  /// Replies sent from the Inbox page keyed by `ScopedInboxSender.id`, kept until a newer message arrives.
  private(set) var sentReplies: [String: [InboxSentReply]] = [:]

  /// Owning app model used to resolve archived sessions and workflow tasks for Inbox visibility.
  @ObservationIgnored weak var app: AppModel?

  /// yuyu: Answering can dismiss the detail page. Keep any unsent note with its original message.
  private var drafts: [InboxDetailRoute: InboxReplyDraft] = [:]

  subscript(draft route: InboxDetailRoute) -> InboxReplyDraft {
    get { drafts[route] ?? InboxReplyDraft() }
    set {
      let empty = newValue.text.isEmpty && newValue.suggestion == nil && newValue.selectedOptionId == nil
      drafts[route] = empty ? nil : newValue
    }
  }

  /// Hosts currently syncing `agentInbox.list`, avoiding redundant duplicate calls.
  @ObservationIgnored private var loadingHosts: Set<String> = []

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

  /// Inbox tab dot: orange when an unmuted hand-off waits, blue when unread, else none.
  var tabDot: InboxTabDot {
    state.tabDot(
      isSessionArchived: isSessionArchived,
      isTaskArchived: isTaskArchived,
      taskIdForSession: taskIdForSession
    )
  }

  /// Replies sent by the user after the thread's latest message was created (combines persisted
  /// `done.answer` reply text with any in-session follow-up replies).
  func replies(for thread: InboxSenderThread) -> [String] {
    var out: [String] = []
    if case .reply(_, let text)? = thread.latest.done?.answer {
      let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !trimmed.isEmpty { out.append(trimmed) }
    }
    let local = (sentReplies[thread.id] ?? [])
      .filter { $0.at >= thread.latest.createdAt }
      .map(\.text)
    for text in local where out.last != text {
      out.append(text)
    }
    return out
  }

  func item(hostId: String, itemId: String) -> ScopedAgentInboxItem? {
    state.items["\(hostId)/\(itemId)"]
  }

  func doneBlockingRecord(id: String) -> DoneBlockingRecord? {
    doneBlocking.first { $0.id == id }
  }

  /// All Done entries (both `agentInbox` done messages and locally answered blocking items),
  /// sorted newest first and bucketed into calendar days (`Today`, `Yesterday`, earlier days).
  func doneDaySections(now: Date = .now, calendar: Calendar = .current) -> [InboxDoneDaySection<InboxDoneEntry>] {
    let entries: [InboxDoneEntry] =
      state.doneItems().map(InboxDoneEntry.message) + doneBlocking.map(InboxDoneEntry.blocking)
    return InboxOrdering.groupDoneByDay(
      entries,
      doneAt: \.doneAt,
      id: \.id,
      now: now,
      calendar: calendar
    )
  }

  func error(for scopedId: String) -> String? {
    errors[scopedId]
  }

  // MARK: - Sync & Live Events

  func applyList(hostId: String, items: [AgentInboxItem], muted: [AgentInboxSender]? = nil) {
    state.applyList(hostId: hostId, items: items, muted: muted)
    guard let host = app?.host(hostId) else { return }
    // Never replay "mark all": the computer may have received new messages while offline.
    for item in state.takeDeferredReads(hostId: hostId) { sendRead(host: host, item: item, unread: false) }
  }

  func applyEvent(hostId: String, event: AgentInboxChangedEvent) {
    state.applyEvent(hostId: hostId, event: event)
    if let item = event.item, !item.unread {
      Task { await NotificationsModel.shared.clearMessageNotifications(hostId: hostId, sessionId: item.sessionId) }
    } else if event.allRead == true {
      Task { await NotificationsModel.shared.clearMessageNotifications(hostId: hostId, sessionId: nil) }
    }
    if let itemId = event.removedId {
      drafts[.message(hostId: hostId, itemId: itemId)] = nil
    }
  }

  func clearPendingReads(hostId: String) { state.clearPendingReads(hostId: hostId) }

  func removeHost(_ hostId: String) {
    state.removeHost(hostId)
    doneBlocking.removeAll { $0.hostId == hostId }
    errors = errors.filter { !$0.key.hasPrefix("\(hostId)/") }
    sentReplies = sentReplies.filter { !$0.key.hasPrefix("\(hostId)/") }
    drafts = drafts.filter { route, _ in
      guard case .message(let owner, _) = route else { return false }
      return owner != hostId
    }
  }

  /// Refreshes `agentInbox.list` across all connected hosts concurrently (with `finished: true`).
  /// Older hosts that do not support `agentInbox.list` degrade silently to empty lists.
  func refresh(hosts: [HostModel]) async {
    let connected = hosts.filter { $0.state.isConnected && !loadingHosts.contains($0.id) }
    guard !connected.isEmpty else { return }
    for host in connected { loadingHosts.insert(host.id) }
    defer {
      for host in connected { loadingHosts.remove(host.id) }
    }
    await withTaskGroup(of: (String, AgentInboxListResponse?).self) { group in
      for host in connected {
        let hostId = host.id
        let client = host.client
        group.addTask {
          let response = try? await client.agentInboxListResponse(status: .all, finished: true)
          return (hostId, response)
        }
      }
      for await (hostId, response) in group {
        if let response, let source = connected.first(where: { $0.id == hostId }), app?.host(hostId) === source {
          applyList(hostId: hostId, items: response.items, muted: response.muted)
        }
      }
    }
  }

  // MARK: - Blocking Item Local Helpers

  func recordDoneBlocking(_ record: DoneBlockingRecord) {
    doneBlocking.removeAll { $0.id == record.id }
    doneBlocking.insert(record, at: 0)
    if doneBlocking.count > 200 {
      doneBlocking = Array(doneBlocking.prefix(200))
    }
  }

  // MARK: - Read State Actions

  private func retryRead(after error: any Error) -> Bool {
    guard let failure = error as? HostRequestError else { return error is URLError || error is CancellationError }
    return failure.isConnectionLost || failure.code == "timeout"
  }

  func markRead(host: HostModel, item: AgentInboxItem, unread: Bool = false) {
    guard item.unread != unread else { return }
    let key = "\(host.id)/\(item.id)"
    guard state.items[key]?.item == item else { return }
    errors[key] = nil
    if unread {
      guard host.state.isConnected else {
        errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
        return
      }
      var changed = item
      changed.unread = true
      state.finishRead(ScopedAgentInboxItem(hostId: host.id, item: changed))
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: changed))
    } else {
      state.markRead(ScopedAgentInboxItem(hostId: host.id, item: item))
    }
    sendRead(host: host, item: item, unread: unread)
  }

  private func sendRead(host: HostModel, item: AgentInboxItem, unread: Bool) {
    let snapshot = ScopedAgentInboxItem(hostId: host.id, item: item)
    let key = snapshot.id
    guard host.state.isConnected else {
      state.deferRead(snapshot)
      return
    }
    var optimistic = item
    optimistic.unread = unread
    Task { @MainActor in
      guard app?.host(host.id) === host, state.items[key]?.item == optimistic else { return }
      do {
        let updated = try await host.client.agentInboxMarkRead(id: item.id, unread: unread)
        guard app?.host(host.id) === host, state.items[key]?.item == optimistic else { return }
        state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: updated))
        if !unread {
          await NotificationsModel.shared.clearMessageNotifications(hostId: host.id, sessionId: item.sessionId)
        }
      } catch let err as HostRequestError where err.isUnsupportedMethod || err.code == "not_found" {
        if app?.host(host.id) === host { state.finishRead(snapshot) }
      } catch {
        guard app?.host(host.id) === host, state.items[key]?.item == optimistic else { return }
        if unread {
          state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: item))
        } else if retryRead(after: error) {
          state.deferRead(snapshot)
          return
        } else if !state.restoreUnread(snapshot) {
          return
        }
        errors[key] = host.words(for: error)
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

  func markAllRead(hosts: [HostModel]) {
    let unreadSnapshots = Dictionary(grouping: state.unreadItems(), by: \.hostId)
    let affected = state.markAllRead()
    guard !affected.isEmpty else { return }
    let hostsById = Dictionary(hosts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var toCall: [(hostId: String, client: HostClient)] = []
    for hostId in affected {
      guard let host = hostsById[hostId], app?.host(hostId) === host else { continue }
      errors[hostId] = nil
      guard host.state.isConnected else {
        for scoped in unreadSnapshots[hostId] ?? [] { state.deferRead(scoped) }
        continue
      }
      toCall.append((hostId, host.client))
    }
    guard !toCall.isEmpty else { return }
    Task { @MainActor in
      await withTaskGroup(of: (String, (any Error)?).self) { group in
        for entry in toCall {
          let hostId = entry.hostId
          guard let host = hostsById[hostId], app?.host(hostId) === host else { continue }
          let client = entry.client
          group.addTask {
            do {
              _ = try await client.agentInboxMarkAllRead()
              return (hostId, nil)
            } catch let err as HostRequestError where err.isUnsupportedMethod {
              return (hostId, nil)
            } catch {
              return (hostId, error)
            }
          }
        }
        for await (hostId, error) in group {
          guard let host = hostsById[hostId], app?.host(hostId) === host else { continue }
          if let error {
            if retryRead(after: error) {
              for scoped in unreadSnapshots[hostId] ?? [] { state.deferRead(scoped) }
              continue
            }
            var restored = false
            for scoped in unreadSnapshots[hostId] ?? [] {
              if state.restoreUnread(scoped) { restored = true }
            }
            if restored { errors[hostId] = host.words(for: error) }
          } else {
            for scoped in unreadSnapshots[hostId] ?? [] { state.finishRead(scoped) }
            await NotificationsModel.shared.clearMessageNotifications(hostId: hostId, sessionId: nil)
          }
        }
      }
    }
  }

  // MARK: - Sender Actions (Mute / Remove / Restore)

  @discardableResult
  func setMuted(host: HostModel, sender: AgentInboxSender, muted: Bool) async -> Bool {
    let key = ScopedInboxSender(hostId: host.id, sender: sender).id
    errors[key] = nil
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
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(muted: updated))
      return true
    } catch {
      state.setMuted(hostId: host.id, sender: sender, muted: previous)
      errors[key] = host.words(for: error)
      return false
    }
  }

  /// Removes a sender from Inbox on the host, returning the removed items snapshot for Undo.
  func removeSender(host: HostModel, sender: AgentInboxSender) async -> [AgentInboxItem]? {
    let key = ScopedInboxSender(hostId: host.id, sender: sender).id
    errors[key] = nil
    let snapshot = state.removeSender(hostId: host.id, sender: sender)
    guard host.state.isConnected else {
      state.restoreItems(hostId: host.id, items: snapshot)
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
      return nil
    }
    do {
      _ = try await host.client.agentInboxRemoveSender(sender)
      return snapshot
    } catch {
      state.restoreItems(hostId: host.id, items: snapshot)
      errors[key] = host.words(for: error)
      return nil
    }
  }

  /// Restores a recently removed sender's messages (Undo action).
  @discardableResult
  func restoreSender(host: HostModel, sender: AgentInboxSender, fallbackItems: [AgentInboxItem]) async -> Bool {
    let key = ScopedInboxSender(hostId: host.id, sender: sender).id
    errors[key] = nil
    state.restoreItems(hostId: host.id, items: fallbackItems)
    guard host.state.isConnected else {
      state.removeSender(hostId: host.id, sender: sender)
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
      return false
    }
    do {
      let restored = try await host.client.agentInboxRestoreSender(sender)
      state.restoreItems(hostId: host.id, items: restored.isEmpty ? fallbackItems : restored)
      return true
    } catch {
      state.removeSender(hostId: host.id, sender: sender)
      errors[key] = host.words(for: error)
      return false
    }
  }

  // MARK: - Reply & Message Actions

  /// Sends a reply from the Inbox message page into the session. Uses `agentInbox.answer` for open
  /// items and falls back to `sessions.queue` when the newest item was already answered/done.
  @discardableResult
  func sendReply(
    host: HostModel,
    thread: InboxSenderThread,
    draft: InboxReplyDraft
  ) async -> Bool {
    let trimmed = draft.reply.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return false }
    let key = "\(host.id)/\(thread.latest.id)"
    errors[key] = nil
    let entry = InboxSentReply(id: UUID(), text: trimmed, at: Date.now.timeIntervalSince1970 * 1000)
    sentReplies[thread.id, default: []].append(entry)
    if thread.latest.status == .open {
      let ok = await answer(
        host: host,
        item: thread.latest,
        answer: .reply(option: draft.activeOption(for: thread.latest)?.id, text: trimmed),
        draft: draft
      )
      if !ok {
        sentReplies[thread.id]?.removeAll { $0.id == entry.id }
      }
      return ok
    }
    guard host.state.isConnected else {
      sentReplies[thread.id]?.removeAll { $0.id == entry.id }
      errors[key] = host.words(for: HostRequestError(code: "offline", message: ""))
      return false
    }
    do {
      _ = try await host.client.queue(
        thread.latest.sessionId,
        content: [.text(trimmed)],
        requestId: UUID().uuidString
      )
      self[draft: .message(hostId: host.id, itemId: thread.latest.id)].didSend(
        .reply(option: nil, text: trimmed), snapshot: draft
      )
      return true
    } catch {
      sentReplies[thread.id]?.removeAll { $0.id == entry.id }
      errors[key] = host.words(for: error)
      return false
    }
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
    guard let previous = state.items[key]?.item, previous.status == .open, previous.options == item.options else {
      return false
    }
    errors[key] = nil
    var optimistic = previous
    optimistic.status = .done
    optimistic.unread = false
    optimistic.laterAt = nil
    optimistic.done = AgentInboxDone(
      answer: answer,
      at: Date.now.timeIntervalSince1970 * 1000,
      label: label
    )
    state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: optimistic))
    do {
      let updated = try await host.client.agentInboxAnswer(id: item.id, answer: answer, label: label)
      guard state.settleAnswer(hostId: host.id, optimistic: optimistic, result: updated) else { return false }
      if updated.done?.answer == answer {
        self[draft: .message(hostId: host.id, itemId: item.id)].didSend(answer, snapshot: draft)
      }
      await NotificationsModel.shared.clearMessageNotifications(hostId: host.id, sessionId: item.sessionId)
      return true
    } catch let err as HostRequestError where err.answeredAlready || err.code == "not_found" {
      return state.items[key]?.item.status == .done
    } catch {
      guard state.settleAnswer(hostId: host.id, optimistic: optimistic, result: previous) else { return false }
      errors[key] = host.words(for: error)
      return false
    }
  }

  /// Archives an open message immediately without notifying the session.
  @discardableResult
  func archive(host: HostModel, item: AgentInboxItem) async -> Bool {
    let key = "\(host.id)/\(item.id)"
    errors[key] = nil
    let previous = item
    var optimistic = item
    optimistic.status = .done
    optimistic.unread = false
    optimistic.laterAt = nil
    optimistic.done = AgentInboxDone(
      answer: .archive,
      at: Date.now.timeIntervalSince1970 * 1000,
      label: "Archived",
      outcome: ["Archived"]
    )
    state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: optimistic))
    do {
      let updated = try await host.client.agentInboxArchive(id: item.id)
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: updated))
      return true
    } catch let err as HostRequestError where err.answeredAlready || err.code == "not_found" {
      return true
    } catch {
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: previous))
      errors[key] = host.words(for: error)
      return false
    }
  }

  /// Defers an open message to the end of the Messages list via `agentInbox.later`.
  @discardableResult
  func later(host: HostModel, item: AgentInboxItem) async -> Bool {
    let key = "\(host.id)/\(item.id)"
    errors[key] = nil
    let previous = item
    var optimistic = item
    optimistic.unread = false
    optimistic.laterAt = Date.now.timeIntervalSince1970 * 1000 + 60 * 60_000
    state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: optimistic))
    do {
      let updated = try await host.client.agentInboxLater(id: item.id)
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: updated))
      return true
    } catch let err as HostRequestError where err.code == "not_found" {
      return true
    } catch {
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: previous))
      errors[key] = host.words(for: error)
      return false
    }
  }

  /// Reopens a completed message back to the Open Messages list via `agentInbox.reopen`.
  @discardableResult
  func reopen(host: HostModel, item: AgentInboxItem) async -> Bool {
    let key = "\(host.id)/\(item.id)"
    errors[key] = nil
    let previous = item
    var optimistic = item
    optimistic.status = .open
    optimistic.done = nil
    optimistic.laterAt = nil
    state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: optimistic))
    do {
      let updated = try await host.client.agentInboxReopen(id: item.id)
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: updated))
      return true
    } catch {
      state.applyEvent(hostId: host.id, event: AgentInboxChangedEvent(item: previous))
      errors[key] = host.words(for: error)
      return false
    }
  }

  #if DEBUG
    func seedDoneBlockingForGallery(_ records: [DoneBlockingRecord]) {
      doneBlocking = records
    }

    func seedSentReplyForGallery(hostId: String, sender: AgentInboxSender, text: String, at: Double) {
      let key = ScopedInboxSender(hostId: hostId, sender: sender).id
      sentReplies[key] = [InboxSentReply(id: UUID(), text: text, at: at)]
    }
  #endif
}
