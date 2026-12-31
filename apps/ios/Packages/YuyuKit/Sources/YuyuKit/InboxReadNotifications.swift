import Foundation

/// Identified messages match exactly. Legacy notifications need a confirmed read cutoff for their session.
public struct InboxReadNotifications: Sendable {
  fileprivate var items: [String: Set<String>] = [:]
  fileprivate var legacyThrough: [String: Date] = [:]
  fileprivate var batchThrough: Date?

  public var isEmpty: Bool { items.isEmpty }

  public static func message(_ item: AgentInboxItem) -> Self {
    Self(items: [item.sessionId: [item.id]])
  }

  public static func batch(through: Date, items: [String: Set<String>]) -> Self {
    Self(items: items, legacyThrough: items.mapValues { _ in through }, batchThrough: through)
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
    guard let cutoff = legacyThrough[session] else { return false }
    return deliveredAt <= cutoff
  }

  /// A withdrawal carries a tag but no message ID. Only a unique match is unambiguous on cold wake.
  public static func withdrawnIdentifiers(
    tag: String, signingId: String, delivered: [(identifier: String, notice: PushNotice?)], known: Self?
  ) -> [String] {
    let matches = delivered.filter { entry in
      guard let notice = entry.notice else { return entry.identifier == tag }
      return notice.host == signingId && (entry.identifier == tag || notice.tag == tag)
    }
    if matches.count == 1, let only = matches.first, only.notice?.keepsAnswerFeedback != true {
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

extension AgentInboxReducerState {
  /// Session attention still covers ordinary turns. Inbox alerts use confirmed reads and their timestamps.
  public func usesSessionAttention(hostId: String, sessionId: String) -> Bool {
    loadedHosts.contains(hostId) && !items.values.contains { $0.hostId == hostId && $0.item.sessionId == sessionId }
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
  public func canClearNotification(_ notice: PushNotice, hostId: String) -> Bool {
    guard let session = notice.sessionId else { return false }
    if let id = notice.inboxItemId { return isConfirmedRead(hostId: hostId, sessionId: session, itemId: id) }
    return isSessionRead(hostId: hostId, sessionId: session)
  }

  public mutating func notificationsForRead(
    hostId: String, item: AgentInboxItem, through: Date?, senderReadThrough: Date? = nil
  ) -> InboxReadNotifications? {
    guard !item.unread, isConfirmedRead(hostId: hostId, sessionId: item.sessionId, itemId: item.id) else { return nil }
    var read = InboxReadNotifications.message(item)
    read.batchThrough = senderReadThrough
    guard let through else { return read }
    if !loadedHosts.contains(hostId) {
      readsBeforeFirstList[hostId, default: [:]][item.sessionId] = through
    } else if isSessionRead(hostId: hostId, sessionId: item.sessionId) {
      read.legacyThrough[item.sessionId] = through
    }
    return read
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

  /// A full list can recover missed receipts. Only a transition to read can retire a legacy notice.
  public func confirmedNotifications(
    hostId: String, since previous: Self? = nil, through: Date = .now
  ) -> InboxReadNotifications {
    var read = InboxReadNotifications()
    var outstanding: Set<String> = []
    for scoped in items.values where scoped.hostId == hostId {
      let item = scoped.item
      if hasOutstandingRead(scoped) {
        outstanding.insert(item.sessionId)
        continue
      }
      read.items[item.sessionId, default: []].insert(item.id)
      if let cutoff = previous?.notificationCutoff(hostId: hostId, item: item, through: through)
        ?? previous?.readsBeforeFirstList[hostId]?[item.sessionId]
      {
        read.legacyThrough[item.sessionId] = max(cutoff, read.legacyThrough[item.sessionId] ?? cutoff)
      }
    }
    for session in outstanding { read.legacyThrough[session] = nil }
    return read
  }
}
