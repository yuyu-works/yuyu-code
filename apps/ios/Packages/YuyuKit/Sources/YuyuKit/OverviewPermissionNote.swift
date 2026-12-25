import Foundation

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

  public init(sessionId: String, text: String, action: OverviewPermissionNoteAction, requestId: String) {
    self.sessionId = sessionId
    self.text = text
    self.action = action
    self.requestId = requestId
  }

  public func send(using client: HostClient) async throws {
    guard
      let itemId = try await client.queue(
        sessionId,
        content: [.text(text)],
        requestId: requestId
      )
    else { return }

    do {
      switch action {
      case .steer:
        try await client.steer(sessionId, itemId: itemId)
      case .sendNow:
        try await client.sendNow(sessionId, itemId: itemId)
      }
    } catch let error as HostRequestError where action == .steer && ["busy", "restricted"].contains(error.code) {
      // Leave it queued. A restricted agent cannot be steered, and busy can mean its turn just ended.
    }
  }
}
