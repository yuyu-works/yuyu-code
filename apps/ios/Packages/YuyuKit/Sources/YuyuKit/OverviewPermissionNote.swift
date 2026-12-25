import Foundation

/// Whether resolving one permission request should clear its pending follow-up note.
public func shouldClearPendingOverviewPermissionNote(
  pendingPermissionRequestId: String?,
  resolvedPermissionRequestId: String
) -> Bool {
  pendingPermissionRequestId == resolvedPermissionRequestId
}

/// Whether the detail page should dismiss once a blocking action or pending-note dismissal finishes.
public func shouldDismissOverviewDetail(
  hasRemainingItems: Bool,
  hasPendingPermissionNote: Bool,
  embedded: Bool
) -> Bool {
  !hasRemainingItems && !hasPendingPermissionNote && !embedded
}

private actor OverviewPermissionNoteDeliveryState {
  private var itemId: String?
  private var delivered = false

  func currentItemId() -> String? { itemId }
  func isDelivered() -> Bool { delivered }
  func keep(_ itemId: String) { self.itemId = itemId }
  func markDelivered() { delivered = true }
}

/// Where a follow-up note goes after its permission answer has been accepted.
public enum OverviewPermissionNoteAction: Equatable, Sendable {
  /// Try to add the note to the turn that the permission answer just resumed.
  case steer
  /// Stop the active turn and send the note immediately after a rejection.
  case sendNow
}

/// Splits a note between the permission answer and a separate session message.
public struct OverviewPermissionAnswerPlan: Equatable, Sendable {
  public let responseNote: String?
  public let followUpNote: String?
  public let followUpAction: OverviewPermissionNoteAction?

  public init(option: PendingPermission.Option, note: String?) {
    let trimmed = note?.trimmingCharacters(in: .whitespacesAndNewlines)
    let nonempty = trimmed.flatMap { $0.isEmpty ? nil : $0 }
    if option.note == true {
      responseNote = nonempty
      followUpNote = nil
      followUpAction = nil
    } else {
      responseNote = nil
      followUpNote = nonempty
      followUpAction = nonempty == nil ? nil : (option.kind.allows ? .steer : .sendNow)
    }
  }
}

/// Delivers a note separately from an overview permission answer.
///
/// The request id makes retrying safe when the queue request succeeded but its response was lost.
public struct OverviewPermissionNoteSender: Equatable, Sendable {
  public let sessionId: String
  public let text: String
  public let action: OverviewPermissionNoteAction
  public let requestId: String
  private let deliveryState = OverviewPermissionNoteDeliveryState()

  public init(sessionId: String, text: String, action: OverviewPermissionNoteAction, requestId: String) {
    self.sessionId = sessionId
    self.text = text
    self.action = action
    self.requestId = requestId
  }

  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.sessionId == rhs.sessionId && lhs.text == rhs.text && lhs.action == rhs.action && lhs.requestId == rhs.requestId
  }

  public func send(using client: HostClient) async throws {
    if await deliveryState.isDelivered() { return }
    let itemId: String
    if let pendingItemId = await deliveryState.currentItemId() {
      itemId = pendingItemId
    } else {
      guard
        let queuedItemId = try await client.queue(
          sessionId,
          content: [.text(text)],
          requestId: requestId
        )
      else {
        await deliveryState.markDelivered()
        return
      }
      itemId = queuedItemId
      await deliveryState.keep(queuedItemId)
    }

    do {
      switch action {
      case .steer:
        try await client.steer(sessionId, itemId: itemId)
      case .sendNow:
        try await client.sendNow(sessionId, itemId: itemId)
      }
      await deliveryState.markDelivered()
    } catch let error as HostRequestError {
      if error.code == "not_found" {
        await deliveryState.markDelivered()
        return
      }
      if action == .steer && ["busy", "restricted"].contains(error.code) {
        // Leave it queued. A restricted agent cannot be steered, and busy can mean its turn just ended.
        await deliveryState.markDelivered()
        return
      }
      throw error
    }
  }
}
