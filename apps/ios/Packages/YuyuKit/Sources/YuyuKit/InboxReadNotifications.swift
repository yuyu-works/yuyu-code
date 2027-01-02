import Foundation

/// Identified messages match exactly. Only unnumbered routine alerts use a session cutoff.
public struct InboxReadNotifications: Equatable, Sendable {
  fileprivate var items: [String: Set<String>] = [:]
  fileprivate var routineThrough: [String: Date] = [:]
  fileprivate var batchThrough: Date?

  public var isEmpty: Bool { items.isEmpty && routineThrough.isEmpty }

  public static func message(_ item: AgentInboxItem) -> Self {
    Self(items: [item.sessionId: [item.id]])
  }

  public static func batch(through: Date, items: [String: Set<String>]) -> Self {
    Self(items: items, routineThrough: items.mapValues { _ in through }, batchThrough: through)
  }

  public func includes(_ notice: PushNotice, signingId: String, deliveredAt: Date) -> Bool {
    guard notice.host == signingId, !notice.keepsAnswerFeedback, let session = notice.sessionId else { return false }
    switch notice.kind {
    case .turnEnded, .error, .routineEnded: break
    case .permission, .routinePaused, .planLimit, .subscriptionExpiry, .deviceRequest, .deviceJoined: return false
    }
    if let id = notice.inboxItemId {
      if let batchThrough, deliveredAt > batchThrough { return false }
      return items[session]?.contains(id) == true
    }
    guard notice.kind == .routineEnded, let cutoff = routineThrough[session] else { return false }
    return deliveredAt <= cutoff
  }

  /// Numbered withdrawals select one message. Older computers identify a notification by tag.
  public static func withdrawnIdentifiers(
    tag: String, signingId: String, delivered: [(identifier: String, notice: PushNotice?)], known: Self?,
    inboxItemId: String? = nil
  ) -> [String] {
    let matches = delivered.filter { entry in
      guard let notice = entry.notice else { return entry.identifier == tag }
      return notice.host == signingId && (entry.identifier == tag || notice.tag == tag)
    }
    if let inboxItemId {
      return matches.filter { $0.notice?.inboxItemId == inboxItemId && $0.notice?.keepsAnswerFeedback != true }
        .map(\.identifier)
    }
    // Feedback about an answer stays and does not count. Beside it, only a lone request may go.
    let others = matches.filter { $0.notice?.keepsAnswerFeedback != true }
    if others.count == 1, let only = others.first, matches.count == 1 || only.notice?.isUnnumberedRequest == true {
      return [only.identifier]
    }
    guard let known else { return [] }
    return matches.compactMap { entry in
      guard let notice = entry.notice, notice.inboxItemId != nil,
        known.includes(notice, signingId: signingId, deliveredAt: .now)
      else { return nil }
      return entry.identifier
    }
  }
}

extension PushNotice {
  fileprivate var isUnnumberedRequest: Bool {
    kind == .permission && requestId?.isEmpty == false && inboxItemId == nil
  }
}

extension AgentInboxReducerState {
  /// Keep cached cards and pending actions visible, but wait for this connection's full list.
  public mutating func beginFullReload(hostId: String) {
    loadedHosts.remove(hostId)
  }

  struct PendingItemAction: Equatable, Sendable {
    let token = UUID()
    let through: Date
  }

  /// A later or archive can follow a read whose own receipt is still in flight.
  @discardableResult
  public mutating func stageItemAction(hostId: String, item: AgentInboxItem, through: Date = .now) -> UUID? {
    let scoped = ScopedAgentInboxItem(hostId: hostId, item: item)
    guard let current = items[scoped.id], !isSending(hostId: hostId, itemId: item.id) else { return nil }
    let action = PendingItemAction(through: through)
    pendingItemActions[scoped.id] = action
    if current.item.unread && !item.unread { markRead(current, through: through) }
    items[scoped.id] = scoped
    return action.token
  }

  public mutating func finishItemAction(hostId: String, itemId: String, token: UUID) {
    let key = "\(hostId)/\(itemId)"
    if pendingItemActions[key]?.token == token { pendingItemActions[key] = nil }
  }

  /// The live change can confirm an action before its request returns.
  public mutating func applyHostEvent(
    hostId: String, event: AgentInboxChangedEvent, through: Date = .now
  ) -> InboxReadNotifications? {
    let batch = event.allRead == true ? notificationsForMarkAllRead(hostId: hostId, through: through) : nil
    let cutoff = event.item.flatMap { notificationCutoff(hostId: hostId, item: $0, through: through) }
    let senderRead = event.item.flatMap { pendingReadDates(hostId: hostId, item: $0)?.sender }
    if applyEvent(hostId: hostId, event: event), let batch {
      return deferRoutinesUntilListed(batch, hostId: hostId)
    }
    guard let item = event.item else { return nil }
    return notificationsForRead(hostId: hostId, item: item, through: cutoff, senderReadThrough: senderRead)
  }

  private func isSessionRead(hostId: String, sessionId: String) -> Bool {
    loadedHosts.contains(hostId)
      && !items.values.contains { $0.hostId == hostId && $0.item.sessionId == sessionId && hasOutstandingRead($0) }
  }

  private func isConfirmedRead(hostId: String, sessionId: String, itemId: String) -> Bool {
    guard let current = items["\(hostId)/\(itemId)"], current.item.sessionId == sessionId else { return false }
    return !hasOutstandingRead(current)
  }

  /// Recheck after awaiting Notification Center. A new message or a manual unread wins.
  public func canClearNotification(
    _ notice: PushNotice, hostId: String, attention: SessionAttention? = nil, deletedSessions: Set<String> = []
  ) -> Bool {
    guard !notice.keepsAnswerFeedback, let session = notice.sessionId else { return false }
    if let id = notice.inboxItemId { return isConfirmedRead(hostId: hostId, sessionId: session, itemId: id) }
    if notice.kind == .routineEnded { return isSessionRead(hostId: hostId, sessionId: session) }
    guard notice.kind == .turnEnded || notice.kind == .error else { return false }
    if let attention { return attention == .none }
    return deletedSessions.contains(session)
  }

  public mutating func notificationsForRead(
    hostId: String, item: AgentInboxItem, through: Date?, senderReadThrough: Date? = nil
  ) -> InboxReadNotifications? {
    guard !item.unread, isConfirmedRead(hostId: hostId, sessionId: item.sessionId, itemId: item.id) else { return nil }
    var read = InboxReadNotifications.message(item)
    read.batchThrough = senderReadThrough
    if let through, !loadedHosts.contains(hostId) || isSessionRead(hostId: hostId, sessionId: item.sessionId) {
      read.routineThrough[item.sessionId] = through
    }
    return deferRoutinesUntilListed(read, hostId: hostId)
  }

  /// Only confirmed actions enter the queue. Numbered alerts can be settled immediately.
  public mutating func deferRoutinesUntilListed(_ read: InboxReadNotifications, hostId: String) -> InboxReadNotifications {
    guard !loadedHosts.contains(hostId), !read.routineThrough.isEmpty else { return read }
    readsBeforeFirstList[hostId, default: [:]].merge(read.routineThrough, uniquingKeysWith: max)
    var immediate = read
    immediate.routineThrough = [:]
    return immediate
  }

  /// Capture before applying the read. A batch also confirms earlier optimistic single reads.
  public func notificationsForMarkAllRead(hostId: String, through: Date) -> InboxReadNotifications {
    var ids: [String: Set<String>] = [:]
    for scoped in items.values where scoped.hostId == hostId {
      guard hasOutstandingRead(scoped) else { continue }
      ids[scoped.item.sessionId, default: []].insert(scoped.item.id)
    }
    return .batch(through: through, items: ids)
  }

  /// A refresh only settles earlier actions. A withdrawal can query all known IDs.
  public func confirmedNotifications(hostId: String, since previous: Self? = nil) -> InboxReadNotifications {
    var read = InboxReadNotifications()
    if loadedHosts.contains(hostId) { read.routineThrough = previous?.readsBeforeFirstList[hostId] ?? [:] }
    var outstanding: Set<String> = []
    for scoped in items.values where scoped.hostId == hostId {
      let item = scoped.item
      if hasOutstandingRead(scoped) {
        outstanding.insert(item.sessionId)
        continue
      }
      if let previous {
        guard previous.pendingItemActions[scoped.id] == nil,
          let cutoff = previous.pendingReadDates(hostId: hostId, item: item)?.through
        else { continue }
        read.routineThrough[item.sessionId] = max(cutoff, read.routineThrough[item.sessionId] ?? cutoff)
      }
      read.items[item.sessionId, default: []].insert(item.id)
    }
    for session in outstanding { read.routineThrough[session] = nil }
    return read
  }
}
