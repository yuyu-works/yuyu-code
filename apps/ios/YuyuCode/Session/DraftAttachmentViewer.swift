import Foundation
import Synchronization
import YuyuKit

/// Holds in-memory draft image bytes only while a full-screen viewer presentation is alive.
nonisolated enum DraftPreviewBytes {
  private static let active = Mutex<[UUID: [UUID: Data]]>([:])

  static func register(_ bytesByDraftId: [UUID: Data]) -> UUID {
    let token = UUID()
    guard !bytesByDraftId.isEmpty else { return token }
    active.withLock { $0[token] = bytesByDraftId }
    return token
  }

  static func release(_ token: UUID) {
    active.withLock { _ = $0.removeValue(forKey: token) }
  }

  static func data(for draftId: UUID) -> Data? {
    active.withLock { sessions in
      for bytes in sessions.values {
        if let found = bytes[draftId] { return found }
      }
      return nil
    }
  }
}

/// Releases registered draft image bytes automatically when the viewer presentation is dismissed.
nonisolated final class DraftPreviewLease: Sendable {
  let token: UUID

  init(bytesByDraftId: [UUID: Data]) {
    self.token = DraftPreviewBytes.register(bytesByDraftId)
  }

  deinit {
    DraftPreviewBytes.release(token)
  }
}

/// Full-screen viewer presentation payload for unsent composer image attachments.
struct DraftImagePresentation: Identifiable {
  let id = UUID()
  let host: HostModel
  let target: MediaTarget
  let lease: DraftPreviewLease
}

/// Bridges composer `DraftAttachments` to `YuyuKit.DraftAttachmentPreview` and `MediaViewer`.
@MainActor enum DraftAttachmentViewer {
  static func previewInput(for attachment: DraftAttachment) -> DraftAttachmentPreviewInput {
    let kind: DraftAttachmentPreviewInput.Kind =
      switch attachment.kind {
      case .image: .image
      case .file: .file
      case .folder: .folder
      case .text: .text
      }
    return DraftAttachmentPreviewInput(
      id: attachment.id,
      name: attachment.name,
      kind: kind,
      isMention: attachment.mention != nil,
      isFailed: attachment.failure != nil,
      hasLocalImageBytes: attachment.previewData != nil,
      thumbDataURL: attachment.thumbDataURL ?? attachment.record?.thumb,
      recordId: attachment.record?.id,
      recordBlob: attachment.record?.blob)
  }

  static func previewItem(for attachment: DraftAttachment, sessionId: String? = nil) -> MediaItem? {
    DraftAttachmentPreview.item(for: previewInput(for: attachment), sessionId: sessionId)
      .map(MediaItem.init(draftPreview:))
  }

  static func presentation(
    from attachments: DraftAttachments,
    tapped draftId: UUID,
    sessionId: String? = nil
  ) -> DraftImagePresentation? {
    guard let host = attachments.host else { return nil }
    let inputs = attachments.items.map(previewInput(for:))
    guard let selection = DraftAttachmentPreview.selection(from: inputs, tapped: draftId, sessionId: sessionId) else {
      return nil
    }
    var localBytes: [UUID: Data] = [:]
    let itemsById = Dictionary(uniqueKeysWithValues: attachments.items.map { ($0.id, $0) })
    for entry in selection.items {
      if case .local(let id) = entry.source, let bytes = itemsById[id]?.previewData {
        localBytes[id] = bytes
      }
    }
    let lease = DraftPreviewLease(bytesByDraftId: localBytes)
    let mediaItems = selection.items.map(MediaItem.init(draftPreview:))
    return DraftImagePresentation(
      host: host,
      target: MediaTarget(items: mediaItems, index: selection.startIndex),
      lease: lease)
  }
}
