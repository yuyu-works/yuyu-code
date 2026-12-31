import Foundation

/// A session-only notification can be attributed to a group read, never to one message.
public enum InboxReadNotifications: Sendable {
  case item(sessionId: String, id: String)
  case batch(through: Date, items: [String: Set<String>])

  public static func message(_ item: AgentInboxItem) -> Self {
    .item(sessionId: item.sessionId, id: item.id)
  }

  public func includes(_ notice: PushNotice, signingId: String, deliveredAt: Date) -> Bool {
    guard notice.host == signingId, !notice.keepsAnswerFeedback, let session = notice.sessionId else { return false }
    switch notice.kind {
    case .turnEnded, .error, .routineEnded: break
    case .permission, .routinePaused, .planLimit, .subscriptionExpiry, .deviceRequest, .deviceJoined: return false
    }
    switch self {
    case .item(let sessionId, let id):
      return session == sessionId && notice.inboxItemId == id
    case .batch(let through, let items):
      guard deliveredAt <= through, let ids = items[session] else { return false }
      return notice.inboxItemId.map { ids.contains($0) } ?? true
    }
  }
}
